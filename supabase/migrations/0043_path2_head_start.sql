-- 0043: Full version: the robot's head start (owner, 2026-12-18). When the client pays the first half of the full
-- (Path 2) version, work starts at once: the robot builds the full version, and the owner reviews it before the halfway
-- check. Nothing goes to the client by itself: no auto-send, no auto handover.
--
-- A head start is a builds row of kind 'build' with from_stage 'full_build' (no new kind: the studio robot builds it as
-- any build, into its own b<id> preview). It never moves the order's stage and never touches orders.preview_url.
--
-- start_build(order, 'build', by, note) at stage full_build: the order's path2 job in_progress (else wrong_stage), a
--   build plan (else no_plan), and at most one head start by 'auto' (the webhook: a retried event never starts a
--   second) or three in all by 'owner' (the Floor's Robot head start, also after a failed one; else limit). started:
--   app_slug set once, the stage stays full_build, build_started with head_start: true. busy, not_found and the
--   refunding freeze as every kind. Every other kind and stage as 0040.
-- finish_build of a head start: kept while the order is at full_build or complete (the client stopped: the owner sends
--   them what's built); any other stage drops it as 0040 (build_dropped). Failed: 'reverted', the stage unchanged.
--   Ok: 'full_ready' (the build's preview_url and summary stored, build_ok with head_start: true); nothing else
--   changes. Every event of a head start carries head_start: true. Every other kind as 0040.
-- stop_build: unchanged (its stage put-back only matches stage building, so a stopped head start leaves full_build).
-- auto_build_candidates, handover_candidates and handover_send_due: unchanged; they only look at approved and delivered
--   orders, so a head start is never auto-built again, delivered or handed over by the hourly job.

create or replace function public.start_build(p_order uuid, p_kind text, p_by text, p_note text, p_draft bigint default null)
returns table(outcome text, build_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_id bigint;
  v_rounds bigint[] := '{}';
  v_purpose text;
  v_newest brief_drafts%rowtype;
  v_head boolean := false;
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

  if p_kind = 'build' and o.stage = 'full_build' then
    -- the robot's head start on the full version: the job in progress (its first half paid); the stage stays full_build
    if not exists (select 1 from path2_jobs j where j.order_id = p_order and j.state = 'in_progress') then
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;
    if btrim(coalesce(o.build_plan, '')) = '' then return query select 'no_plan'::text, null::bigint; return; end if;
    -- one by 'auto' (a retried webhook never starts a second), three in all with the owner's
    if (select count(*) from builds b where b.order_id = p_order and b.kind = 'build' and b.from_stage = 'full_build')
       >= (array[1, 3])[(p_by <> 'auto')::int + 1] then
      return query select 'limit'::text, null::bigint; return;
    end if;
    v_head := true;
    update orders set app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'build' then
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
    'rounds', to_jsonb(v_rounds)) || case when p_kind = 'mockup' then jsonb_build_object('draft', p_draft) else '{}'::jsonb end
    || case when v_head then jsonb_build_object('head_start', true) else '{}'::jsonb end);
  return query select 'started'::text, v_id;
end $$;

create or replace function public.finish_build(p_build bigint, p_ok boolean, p_preview text, p_commit text, p_summary text,
  p_pdf text default null, p_shots text[] default null, p_theme jsonb default null)
returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  b builds%rowtype;
  o orders%rowtype;
  v_ok boolean;
  v_draft jsonb;
  v_head boolean;
begin
  select * into b from builds where id = p_build;
  if not found then return 'already'; end if;
  select * into o from orders where id = b.order_id for update;
  select * into b from builds where id = p_build;
  if b.status not in ('starting', 'running') then return 'already'; end if;
  v_draft := case when b.kind = 'mockup' then jsonb_build_object('draft', b.draft_id) else '{}'::jsonb end;
  v_head := b.kind = 'build' and b.from_stage = 'full_build';
  if v_head then v_draft := jsonb_build_object('head_start', true); end if;

  v_ok := case when b.kind in ('sketch', 'mockup') then o.stage in ('submitted', 'brief')
               -- a head start is kept after the client stops (stage complete): the owner sends them what's built
               when v_head then o.stage in ('full_build', 'complete')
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
    if b.kind = 'build' and not v_head then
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
       else v_draft end);

  -- the head start: only the build row changes (its preview_url); the order and the job stay as they are
  if v_head then return 'full_ready'; end if;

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
