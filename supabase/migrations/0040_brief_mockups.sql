-- Briefs with robot-made mockups (plan 2026-12-16-brief-mockups). This file grows over several tasks; each task adds its
-- own section below.
--
-- Task M1: the draft writes a deck for the designed pages.
-- brief_drafts.deck (jsonb, null on drafts made before): the brief cut into short pieces for the designed PDF (headline,
-- pitch, why, success, goals, notNow, failure, steps, screens); the shape and limits are checked in briefDraft.ts
-- (checkDeck), the database only requires a JSON object.
-- finish_brief_draft(..., p_deck): as 0032, and stores the deck (default null, so a call with the 0032 arguments still works).

alter table public.brief_drafts
  add column deck jsonb check (deck is null or jsonb_typeof(deck) = 'object');

drop function public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb);
create function public.finish_brief_draft(p_id bigint, p_ok boolean, p_brief text, p_plan text, p_fit text, p_fit_note text,
  p_title text, p_model text, p_error text, p_estimate_hours int default null, p_suggestions jsonb default null,
  p_deck jsonb default null) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  d brief_drafts%rowtype;
  o orders%rowtype;
begin
  select * into d from brief_drafts where id = p_id;
  if not found then return 'already'; end if;
  select * into o from orders where id = d.order_id for update;
  select * into d from brief_drafts where id = p_id;
  if d.status <> 'running' then return 'already'; end if;
  if p_ok then
    update brief_drafts set status = 'ready', brief_md = p_brief, build_plan = p_plan, fit = p_fit, fit_note = p_fit_note,
      title = p_title, model = p_model, error_code = null, finished_at = now(), estimate_hours = p_estimate_hours,
      suggestions = p_suggestions, deck = p_deck
    where id = p_id;
    insert into order_events(order_id, kind, detail)
    values (d.order_id, 'draft_ready', jsonb_build_object('draft', p_id, 'n', d.n, 'fit', p_fit, 'model', p_model));
  else
    update brief_drafts set status = 'failed', model = p_model, error_code = p_error, finished_at = now() where id = p_id;
    insert into order_events(order_id, kind, detail)
    values (d.order_id, 'draft_failed', jsonb_build_object('draft', p_id, 'n', d.n, 'error', p_error, 'model', p_model));
  end if;
  if draft_alert_due(d.order_id, d.created_at) then return 'alert'; end if;
  return 'quiet';
end $$;

revoke all on function
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb, jsonb)
  to service_role;

-- Task M2: mockup builds in the database.
-- A mockup is a studio robot run of kind 'mockup' (the sketch run cut down to still screens) for one brief draft: the
-- robot builds the screens, captures 2-3 of them and prints the designed brief (pages 1-5) to PDF; the results are
-- stored on that draft. A mockup never moves the order's stage and never deploys (it is not a build: like a sketch, it
-- never counts as a first build or stops the auto-build).
-- builds.draft_id: the draft a mockup is for (only mockups have one; null again if the draft is ever deleted).
-- brief_drafts.mockup_status: none (never started), running, ready, failed; mockup_build_id: the draft's latest mockup
--   run; mockup_pdf_path / mockup_shots: objects in the private `brief-mockups` bucket under
--   '<orderId>/d<draftId>-b<buildId>/' (brief.pdf, shot-1..3.png); mockup_theme: the colours and font the robot used
--   (checked by checkTheme in mockup.ts before it is stored).
-- start_build(..., p_draft) 'mockup': stage submitted (else wrong_stage), plan basic, the $39 start (else wrong_plan: page 6
--   offers the $39 version, so another plan's brief always goes plain), p_draft the order's newest draft, ready, with a
--   deck (else no_draft), fewer than 8 mockup builds of the order (else limit) -> started: app_slug set once, the draft
--   running with this build (its earlier results cleared). busy and not_found as for every kind. Other kinds as 0029.
-- finish_build(..., p_pdf, p_shots, p_theme) of a mockup: only the build's own draft changes, and only while this build
--   is still its latest run. ok -> 'mockup_ready' (the draft ready with the paths and theme, a mockup_ok event); failed ->
--   'reverted' (the draft failed, mockup_failed); the stage never moves. As for a sketch, the report is dropped
--   ('already', build_dropped, and the draft failed) when the order has left submitted and brief. Other kinds as 0029.
-- stop_build: as 0023, and a stopped mockup's draft is failed (it would otherwise read "running" for ever).
-- mockup_due(): the orders the 10-minute job should start a mockup for (order_id, number, draft_id, due_at: the draft's
--   auto-send time, finished_at + settings.brief_auto_hours, as brief_auto_due): stage submitted, plan basic,
--   paid as brief_auto_due (held, hold_failed, hold_expired), the newest draft ready with a deck and mockup_status none,
--   no build starting or running, fewer than 8 mockup builds. Oldest draft first.
-- auto_build_candidates(): as 0029, and a mockup is not a build either.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('brief-mockups', 'brief-mockups', false, 20971520, array['application/pdf', 'image/png'])
on conflict (id) do update set public = false;

alter table public.builds drop constraint builds_kind_check;
alter table public.builds
  add constraint builds_kind_check check (kind in ('sketch','build','round','handover','deliver','mockup')),
  add column draft_id bigint references public.brief_drafts(id) on delete set null,
  add constraint builds_draft_mockup_only check (draft_id is null or kind = 'mockup');

alter table public.brief_drafts
  add column mockup_status text not null default 'none' check (mockup_status in ('none', 'running', 'ready', 'failed')),
  add column mockup_build_id bigint,
  add column mockup_pdf_path text,
  add column mockup_shots text[],
  add column mockup_theme jsonb check (mockup_theme is null or jsonb_typeof(mockup_theme) = 'object');

-- start_build (0029) with the mockup branch and p_draft.
drop function public.start_build(uuid, text, text, text);
create function public.start_build(p_order uuid, p_kind text, p_by text, p_note text, p_draft bigint default null)
returns table(outcome text, build_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_id bigint;
  v_rounds bigint[] := '{}';
  v_purpose text;
  v_newest brief_drafts%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'not_found'::text, null::bigint; return; end if;
  if exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return query select 'busy'::text, null::bigint; return;
  end if;
  -- Cancel and refund is in flight (0025): the order is frozen, so the hourly auto-build cannot open a build under it
  if o.payment_state = 'refunding' then
    return query select 'busy'::text, null::bigint; return;
  end if;

  if p_kind = 'build' then
    if o.stage not in ('approved', 'testing') then return query select 'wrong_stage'::text, null::bigint; return; end if;
    if btrim(coalesce(o.build_plan, '')) = '' then return query select 'no_plan'::text, null::bigint; return; end if;
    update orders set stage = 'building', app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'sketch' then
    if o.stage not in ('submitted', 'brief') then return query select 'wrong_stage'::text, null::bigint; return; end if;
    if not o.add_preview then return query select 'no_preview'::text, null::bigint; return; end if;
    if btrim(coalesce(o.build_plan, '')) = '' then return query select 'no_plan'::text, null::bigint; return; end if;
    if (select count(*) from builds b where b.order_id = p_order and b.kind = 'sketch') >= 3 then
      return query select 'limit'::text, null::bigint; return;
    end if;
    update orders set app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'mockup' then
    if o.stage <> 'submitted' then return query select 'wrong_stage'::text, null::bigint; return; end if;
    -- mockups only for the $39 start: page 6 offers the $39 version, so another plan's brief always goes plain
    if o.plan is distinct from 'basic' then return query select 'wrong_plan'::text, null::bigint; return; end if;
    select * into v_newest from brief_drafts d where d.order_id = p_order order by d.n desc limit 1;
    if p_draft is null or v_newest.id is distinct from p_draft or v_newest.status <> 'ready' or v_newest.deck is null then
      return query select 'no_draft'::text, null::bigint; return;
    end if;
    if (select count(*) from builds b where b.order_id = p_order and b.kind = 'mockup') >= 8 then
      return query select 'limit'::text, null::bigint; return;
    end if;
    update orders set app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'round' then
    if o.stage <> 'delivered' or o.handover_ready_at is not null then
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;
    select coalesce(array_agg(r.id order by r.number), '{}') into v_rounds
    from rounds r where r.order_id = p_order and r.status in ('queued', 'testing');
    if cardinality(v_rounds) = 0 then return query select 'no_rounds'::text, null::bigint; return; end if;
    update rounds set status = 'building' where id = any(v_rounds);
    perform plan_clock(p_order);

  elsif p_kind = 'deliver' then
    if o.stage = 'testing' then
      v_purpose := 'first';
    elsif o.stage = 'delivered' then
      select coalesce(array_agg(r.id order by r.number), '{}') into v_rounds
      from rounds r where r.order_id = p_order and r.status = 'testing';
      if cardinality(v_rounds) > 0 then
        v_purpose := 'rounds';
      elsif o.handover_ready_at is not null and o.handover_sent_at is null then
        v_purpose := 'final';
      else
        return query select 'nothing_to_deliver'::text, null::bigint; return;
      end if;
    else
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;

  elsif p_kind = 'handover' then
    -- once the handover is ready it is not rebuilt (a repeat tap or a stale hourly list must not reset the auto-send clock)
    if o.stage <> 'delivered' or o.handover_ready_at is not null then
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;
    if exists (select 1 from rounds r where r.order_id = p_order and r.status in ('queued', 'building', 'testing')) then
      return query select 'rounds_open'::text, null::bigint; return;
    end if;
    update orders set closing_at = coalesce(closing_at, now()) where id = p_order;

  else
    return query select 'wrong_stage'::text, null::bigint; return;
  end if;

  insert into builds(order_id, kind, from_stage, started_by, note, round_ids, purpose, draft_id)
  values (p_order, p_kind, o.stage, p_by, p_note, v_rounds, v_purpose, case when p_kind = 'mockup' then p_draft end)
  returning id into v_id;
  if p_kind = 'mockup' then
    update brief_drafts set mockup_status = 'running', mockup_build_id = v_id, mockup_pdf_path = null, mockup_shots = null,
      mockup_theme = null
    where id = p_draft;
  end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_started', jsonb_build_object('build', v_id, 'kind', p_kind, 'by', p_by, 'purpose', v_purpose,
    'rounds', to_jsonb(v_rounds)) || case when p_kind = 'mockup' then jsonb_build_object('draft', p_draft) else '{}'::jsonb end);
  return query select 'started'::text, v_id;
end $$;

-- finish_build (0029) with the mockup branch and p_pdf, p_shots, p_theme (default null, so the 0029 arguments still work).
drop function public.finish_build(bigint, boolean, text, text, text);
create function public.finish_build(p_build bigint, p_ok boolean, p_preview text, p_commit text, p_summary text,
  p_pdf text default null, p_shots text[] default null, p_theme jsonb default null)
returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  b builds%rowtype;
  o orders%rowtype;
  v_ok boolean;
  v_draft jsonb;
begin
  select * into b from builds where id = p_build;
  if not found then return 'already'; end if;
  select * into o from orders where id = b.order_id for update;
  select * into b from builds where id = p_build;
  if b.status not in ('starting', 'running') then return 'already'; end if;
  v_draft := case when b.kind = 'mockup' then jsonb_build_object('draft', b.draft_id) else '{}'::jsonb end;

  v_ok := case when b.kind in ('sketch', 'mockup') then o.stage in ('submitted', 'brief')
               when b.kind = 'build' then o.stage = 'building'
               when b.kind = 'deliver' and b.purpose = 'first' then o.stage = 'testing'
               else o.stage = 'delivered' end;
  if not v_ok then
    update builds set status = 'failed', commit_sha = p_commit, summary = 'stage_changed', finished_at = now()
    where id = p_build;
    if b.kind = 'mockup' then
      update brief_drafts set mockup_status = 'failed' where id = b.draft_id and mockup_build_id = p_build;
    end if;
    insert into order_events(order_id, kind, detail)
    values (b.order_id, 'build_dropped', jsonb_build_object('build', p_build, 'kind', b.kind, 'reason', 'stage_changed',
      'stage', o.stage) || v_draft);
    return 'already';
  end if;

  if not p_ok then
    update builds set status = 'failed', commit_sha = p_commit, summary = p_summary, finished_at = now() where id = p_build;
    if b.kind = 'build' then
      update orders set stage = b.from_stage where id = b.order_id;
    elsif b.kind = 'round' then
      update rounds set status = 'queued' where id = any(b.round_ids) and status = 'building';
      perform plan_clock(b.order_id);
    elsif b.kind = 'mockup' then
      update brief_drafts set mockup_status = 'failed' where id = b.draft_id and mockup_build_id = p_build;
    end if;
    insert into order_events(order_id, kind, detail)
    values (b.order_id, case when b.kind = 'sketch' then 'sketch_failed' when b.kind = 'mockup' then 'mockup_failed'
      else 'build_failed' end,
      jsonb_build_object('build', p_build, 'kind', b.kind, 'summary', p_summary) || v_draft);
    return 'reverted';
  end if;

  update builds set status = 'ok', preview_url = p_preview, commit_sha = p_commit, summary = p_summary,
    finished_at = now() where id = p_build;
  insert into order_events(order_id, kind, detail)
  values (b.order_id, case when b.kind = 'sketch' then 'sketch_ok' when b.kind = 'mockup' then 'mockup_ok' else 'build_ok' end,
    jsonb_build_object('build', p_build, 'kind', b.kind, 'purpose', b.purpose, 'preview_url', p_preview, 'commit', p_commit)
    || case when b.kind = 'mockup' then v_draft || jsonb_build_object('shots', coalesce(cardinality(p_shots), 0))
       else '{}'::jsonb end);

  if b.kind = 'sketch' then
    update orders set sketch_url = p_preview where id = b.order_id;
    return 'sketch_ready';
  elsif b.kind = 'mockup' then
    update brief_drafts set mockup_status = 'ready', mockup_pdf_path = p_pdf, mockup_shots = p_shots, mockup_theme = p_theme
    where id = b.draft_id and mockup_build_id = p_build;
    return 'mockup_ready';
  elsif b.kind = 'build' then
    update orders set stage = 'testing', preview_url = p_preview where id = b.order_id;
    return 'testing';
  elsif b.kind = 'round' then
    update rounds set status = 'testing' where id = any(b.round_ids) and status = 'building';
    update orders set preview_url = p_preview where id = b.order_id;
    perform plan_clock(b.order_id);
    return 'round_testing';
  elsif b.kind = 'handover' then
    update orders set handover_ready_at = now(), handover_zip_path = o.app_slug || '/handover-b' || p_build || '.zip'
    where id = b.order_id;
    return 'handover_ready';
  elsif b.kind = 'deliver' and b.purpose = 'first' then
    update orders set stage = 'delivered', delivered_at = coalesce(delivered_at, now()),
      app_url = 'https://' || app_slug || '.pages.dev',
      plan_ends_at = now() + case plan when 'two_weeks' then interval '14 days' when 'thirty_days' then interval '30 days'
                                       else interval '72 hours' end,
      rounds_max = case plan when 'two_weeks' then 14 when 'thirty_days' then null else 3 end,
      rounds_per_day = case plan when 'thirty_days' then 3 else null end
    where id = b.order_id;
    return 'delivered';
  elsif b.kind = 'deliver' and b.purpose = 'rounds' then
    update rounds set status = 'delivered', delivered_at = now() where id = any(b.round_ids) and status = 'testing';
    perform plan_clock(b.order_id);
    return 'round_delivered';
  elsif b.kind = 'deliver' and b.purpose = 'final' then
    update orders set stage = 'complete', handover_sent_at = now(), hosted_until = now() + interval '30 days'
    where id = b.order_id;
    insert into order_events(order_id, kind, detail) values (b.order_id, 'handover_sent', jsonb_build_object('build', p_build));
    return 'complete';
  end if;
  return 'already';
end $$;

-- stop_build (0023): a stopped mockup's draft is failed too.
create or replace function public.stop_build(p_order uuid) returns table(outcome text, run_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  b builds%rowtype;
begin
  perform 1 from orders where id = p_order for update;
  select * into b from builds where order_id = p_order and status in ('starting', 'running');
  if not found then return query select 'none'::text, null::bigint; return; end if;
  update builds set status = 'stopped', finished_at = now() where id = b.id;
  if b.kind = 'build' then
    update orders set stage = b.from_stage where id = p_order and stage = 'building';
  elsif b.kind = 'round' then
    update rounds set status = 'queued' where id = any(b.round_ids) and status = 'building';
    perform plan_clock(p_order);
  elsif b.kind = 'mockup' then
    update brief_drafts set mockup_status = 'failed' where id = b.draft_id and mockup_build_id = b.id;
  end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_stopped', jsonb_build_object('build', b.id, 'kind', b.kind));
  return query select 'stopped'::text, b.run_id;
end $$;

create function public.mockup_due() returns table(order_id uuid, number int, draft_id bigint, due_at timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, d.id, d.finished_at + make_interval(hours => s.brief_auto_hours)
    from orders o
    join settings s on s.id = 1
    join lateral (select x.* from brief_drafts x where x.order_id = o.id order by x.n desc limit 1) d on true
    where o.stage = 'submitted'
      and o.plan = 'basic'
      and o.payment_state in ('held', 'hold_failed', 'hold_expired')
      and d.status = 'ready' and d.deck is not null and d.mockup_status = 'none'
      and not exists (select 1 from builds b where b.order_id = o.id and b.status in ('starting', 'running'))
      and (select count(*) from builds b where b.order_id = o.id and b.kind = 'mockup') < 8
    order by d.finished_at, o.number;
end $$;

-- auto_build_candidates (0029): neither a sketch nor a mockup is a build.
create or replace function public.auto_build_candidates()
returns table(order_id uuid, number int, plan text, has_plan boolean)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan, btrim(coalesce(o.build_plan, '')) <> ''
    from orders o, settings s
    where s.id = 1 and s.auto_build_hours is not null
      and o.stage = 'approved'
      and o.approved_at + make_interval(hours => s.auto_build_hours) <= now()
      and not exists (select 1 from builds b where b.order_id = o.id and b.kind not in ('sketch', 'mockup'))
    order by o.approved_at;
end $$;

revoke all on function public.start_build(uuid, text, text, text, bigint),
  public.finish_build(bigint, boolean, text, text, text, text, text[], jsonb), public.mockup_due()
  from public, anon, authenticated;
grant execute on function public.start_build(uuid, text, text, text, bigint),
  public.finish_build(bigint, boolean, text, text, text, text, text[], jsonb), public.mockup_due()
  to service_role;

-- Task M5: send the designed PDF.
-- briefs.designed: the version went out as the designed PDF (the robot's pages 1-5 for its draft, with page 6, Your
--   options, joined on at send time); false for a plain or uploaded PDF and for every brief sent before.
-- briefs.mockup_shots: the draft's shots shown with a designed brief (paths in the private `brief-mockups` bucket, at
--   most 3); null otherwise.
-- send_brief(..., p_designed, p_mockup_shots): as 0031, and records both on the new version's row (the shots only when
--   designed; defaults false and
--   null, so a call with the 0031 arguments still works). Outcomes, the row lock, the events and the grants unchanged.

alter table public.briefs
  add column designed boolean not null default false,
  add column mockup_shots text[] check (mockup_shots is null or cardinality(mockup_shots) <= 3);

drop function public.send_brief(uuid, int, text, text, boolean, bigint, boolean);
create function public.send_brief(p_order uuid, p_expected_version int, p_markdown text, p_pdf_path text, p_force boolean,
  p_draft bigint default null, p_auto boolean default false, p_designed boolean default false, p_mockup_shots text[] default null)
returns table(outcome text, version int, changes int)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_version int;
  v_changes int;
  v_counted boolean := false;
  v_extra boolean := false;
  v_draft bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then
    return query select 'not_found'::text, null::int, null::int;
    return;
  end if;
  if o.brief_version <> p_expected_version then
    return query select 'stale'::text, o.brief_version, o.brief_changes;
    return;
  end if;
  if o.stage not in ('submitted', 'brief') then
    return query select 'wrong_stage'::text, o.brief_version, o.brief_changes;
    return;
  end if;
  if o.payment_state is null or o.payment_state not in ('held', 'hold_failed', 'hold_expired') then
    return query select 'not_paid'::text, o.brief_version, o.brief_changes;
    return;
  end if;

  v_version := o.brief_version + 1;
  v_changes := o.brief_changes;
  if o.brief_version > 0 then
    if o.brief_changes < 3 then
      v_changes := o.brief_changes + 1;
      v_counted := true;
    elsif p_force then
      v_extra := true;
    else
      return query select 'limit'::text, o.brief_version, o.brief_changes;
      return;
    end if;
  end if;

  select d.id into v_draft from brief_drafts d where d.id = p_draft and d.order_id = p_order;
  insert into briefs(order_id, version, markdown, pdf_path, counted, draft_id, designed, mockup_shots)
  values (p_order, v_version, p_markdown, p_pdf_path, v_counted, v_draft, coalesce(p_designed, false),
    case when p_designed then p_mockup_shots end);
  update orders set stage = 'brief', brief_path = p_pdf_path, brief_version = v_version, brief_changes = v_changes
  where id = p_order;

  if o.brief_version = 0 then
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_sent', jsonb_build_object(
      'version', v_version, 'from_stage', o.stage, 'pdf_only', p_markdown is null, 'draft', v_draft,
      'auto', coalesce(p_auto, false)));
    return query select 'sent'::text, v_version, v_changes;
  else
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_updated', jsonb_build_object(
      'version', v_version, 'changes', v_changes, 'counted', v_counted, 'extra', v_extra, 'pdf_only', p_markdown is null,
      'draft', v_draft, 'auto', coalesce(p_auto, false)));
    return query select 'updated'::text, v_version, v_changes;
  end if;
end $$;

revoke all on function public.send_brief(uuid, int, text, text, boolean, bigint, boolean, boolean, text[])
  from public, anon, authenticated;
grant execute on function public.send_brief(uuid, int, text, text, boolean, bigint, boolean, boolean, text[])
  to service_role;
