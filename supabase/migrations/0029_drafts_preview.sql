-- Plan 3a-3 Task 1: auto-drafted briefs, example briefs, the Clickable preview add-on and sketch builds. Every state move
-- locks the order row (`for update`) and writes order_events, as 0021 and 0023 do. Event details carry ids, counts and
-- reason codes only, never draft or client text.
--
-- queue_brief_draft(order, note): one row (outcome, draft_id).
--   'queued'      a new draft (n = 1, 2, ...), status queued, with a draft_queued event (redraft: note given);
--   'busy'        an automatic call (note null) when draft 1 exists answers with draft 1 (Stripe's second delivery);
--                 a Redraft while a draft is queued or running answers with that draft;
--   'limit'       5 drafts already; 'wrong_stage' not submitted or brief; 'not_found'.
-- claim_brief_draft(id): queued -> running, attempts + 1, started_at. False otherwise. A queued draft nobody needs any
--   more (the order left submitted and brief, i.e. declined or closed, or a brief was sent since it was queued) is
--   failed instead (error_code not_needed, a draft_failed event) and not claimed.
-- finish_brief_draft(id, ok, ...): running -> ready (the draft stored) or failed (the error code), with draft_ready /
--   draft_failed. 'alert' when the order is still at submitted or brief and no brief was sent since the draft was
--   queued; 'quiet' otherwise (Review Focus 4); 'already' when the draft is not running.
-- stale_brief_drafts(): drafts queued or running for over 15 minutes (since started_at, or created_at if never
--   claimed). A draft is re-kicked at most once, whatever its attempts: the first stale sighting puts it back to queued
--   with started_at now (so the next call skips it for 15 minutes), rekicks = 1, and returns it (failed false) for the
--   hourly job to kick again. A second stale sighting (rekicks >= 1, or attempts >= 2) fails it with error_code 'stale'
--   and a draft_failed event and returns it with failed true (nothing to kick, the owner hears). So a kick that never
--   claims (missing secret, bad deploy) still ends in a failed draft after one re-kick. A stale draft nobody needs any
--   more (as claim_brief_draft) is failed with error_code not_needed, never re-kicked, and returned failed, no alert.
-- set_brief_example(brief, on): briefs.example on or off, with a brief_example event. False for an unknown brief or one
--   with no Markdown (a PDF-only brief).
-- example_briefs(limit): the example briefs' Markdown with their order's build plan ('' when none) and first name (for
--   brief-draft to strip; never sent to Claude), newest first.
-- send_brief(..., p_draft): as 0016, and records the draft the brief came from (only a draft of the same order).
-- start_build 'sketch': stage submitted or brief, add_preview, a build plan, fewer than 3 sketch builds -> 'started'
--   (stage unchanged, app_slug set once); else 'wrong_stage' / 'no_preview' / 'no_plan' / 'limit' (busy as for
--   every kind). Other kinds as 0023.
-- finish_build of a sketch: ok -> 'sketch_ready' (orders.sketch_url, sketch_ok event); failed -> 'reverted'
--   (sketch_failed event); the stage never moves; 'already' when the order has left submitted and brief.
-- set_preview_refund(order, state): 'owed' only from none, with add_preview, and no sketch sent with a brief;
--   'refunded' only from 'owed'. True when it moved, with a preview_refund event.
-- claim_decline, close_for_client, close_brief_only: as before, and queue the Cloudflare clean-up (reason 'declined')
--   when the order has a slug (R6: a sketch gives a brief-stage order a slug).
-- create_order_from_checkout(..., p_preview): as 0015, and add_preview = p_preview > 0.
-- cleanups_due(), claim_cleanup(id): as 0025, but a slug whose order has a build starting or running is neither due
--   nor claimable (a sketch running past a decline would otherwise re-create what the clean-up deleted).
-- auto_build_candidates(): as 0021, but a sketch is not a build: an approved order whose only builds are sketches is
--   still auto-built (Task 7).

-- The preview add-on: bought at checkout (add_preview), the latest ok sketch, and the $20 refund when the brief went out
-- without one (owed, then refunded by hand in Stripe).
alter table public.orders
  add column add_preview boolean not null default false,
  add column sketch_url text,
  add column preview_refund text check (preview_refund in ('owed', 'refunded'));

-- The preview price, 2000 cents in both tiers (not credited to the plan), checked like the rest of the prices: a whole,
-- non-negative number of cents in each tier.
update public.settings set prices = jsonb_set(jsonb_set(prices, '{founding,preview}', '2000'), '{standard,preview}', '2000')
where id = 1;
alter table public.settings add constraint settings_prices_preview check (
  case when jsonb_typeof(prices #> '{founding,preview}') = 'number' and jsonb_typeof(prices #> '{standard,preview}') = 'number'
    then (prices #>> '{founding,preview}')::numeric >= 0 and (prices #>> '{founding,preview}')::numeric % 1 = 0
     and (prices #>> '{standard,preview}')::numeric >= 0 and (prices #>> '{standard,preview}')::numeric % 1 = 0
    else false end);

-- R6: declined orders' Cloudflare projects are cleaned up too.
alter table public.studio_cleanups drop constraint studio_cleanups_reason_check;
alter table public.studio_cleanups add constraint studio_cleanups_reason_check
  check (reason in ('deleted', 'refunded', 'expired', 'declined'));

-- One Claude draft of an order's brief and build plan. n counts the order's drafts (at most 5); n = 1 is the automatic
-- one, so a repeated Stripe delivery cannot queue a second. Lengths: the brief within MAX_BRIEF_CHARS (60,000), the build
-- plan within 20,000, the Redraft note within 500.
create table public.brief_drafts (
  id bigserial primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  n int not null check (n between 1 and 5),
  status text not null default 'queued' check (status in ('queued', 'running', 'ready', 'failed')),
  brief_md text check (length(brief_md) <= 60000),
  build_plan text check (length(build_plan) <= 20000),
  fit text check (fit in ('fits', 'trimmed')),
  fit_note text,
  title text,
  owner_note text check (length(owner_note) <= 500),
  model text,
  error_code text,
  attempts int not null default 0,
  rekicks int not null default 0,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  unique (order_id, n)
);
alter table public.brief_drafts enable row level security;
-- no policies: only service_role reads or writes brief_drafts.
revoke all on public.brief_drafts from anon, authenticated;
revoke all on sequence public.brief_drafts_id_seq from anon, authenticated;

-- Each sent brief records the draft it came from (null when pasted or typed), and whether the owner made it an example.
alter table public.briefs
  add column draft_id bigint references public.brief_drafts(id) on delete set null,
  add column example boolean not null default false;

create function public.queue_brief_draft(p_order uuid, p_note text) returns table(outcome text, draft_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_id bigint;
  v_n int;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'not_found'::text, null::bigint; return; end if;
  if o.stage not in ('submitted', 'brief') then return query select 'wrong_stage'::text, null::bigint; return; end if;
  if p_note is null then
    select d.id into v_id from brief_drafts d where d.order_id = p_order and d.n = 1;
    if v_id is not null then return query select 'busy'::text, v_id; return; end if;
  end if;
  select d.id into v_id from brief_drafts d where d.order_id = p_order and d.status in ('queued', 'running') order by d.n limit 1;
  if v_id is not null then return query select 'busy'::text, v_id; return; end if;
  select coalesce(max(d.n), 0) + 1 into v_n from brief_drafts d where d.order_id = p_order;
  if v_n > 5 then return query select 'limit'::text, null::bigint; return; end if;
  insert into brief_drafts(order_id, n, owner_note) values (p_order, v_n, p_note) returning id into v_id;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'draft_queued', jsonb_build_object('draft', v_id, 'n', v_n, 'redraft', p_note is not null));
  return query select 'queued'::text, v_id;
end $$;

create function public.claim_brief_draft(p_id bigint) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_order uuid;
begin
  select order_id into v_order from brief_drafts where id = p_id;
  if not found then return false; end if;
  perform 1 from orders where id = v_order for update;
  -- a draft nobody needs any more (declined or closed, or a brief sent since it was queued) is failed, never claimed
  update brief_drafts d set status = 'failed', error_code = 'not_needed', finished_at = now()
  where d.id = p_id and d.status = 'queued' and not draft_alert_due(d.order_id, d.created_at);
  if found then
    insert into order_events(order_id, kind, detail)
    values (v_order, 'draft_failed', (select jsonb_build_object('draft', x.id, 'n', x.n, 'error', 'not_needed', 'model', x.model)
      from brief_drafts x where x.id = p_id));
    return false;
  end if;
  update brief_drafts set status = 'running', attempts = attempts + 1, started_at = now()
  where id = p_id and status = 'queued';
  if not found then return false; end if;
  insert into order_events(order_id, kind, detail)
  values (v_order, 'draft_started', jsonb_build_object('draft', p_id, 'attempt', (select attempts from brief_drafts where id = p_id)));
  return true;
end $$;

-- The one rule for ringing draft_ready / draft_failed: the order still waits for a brief (stage submitted or brief) and no
-- brief was sent since the draft was created. finish_brief_draft and stale_brief_drafts both ask here.
create function public.draft_alert_due(p_order uuid, p_draft_created timestamptz) returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
  select exists (select 1 from orders o where o.id = p_order and o.stage in ('submitted', 'brief'))
    and not exists (select 1 from briefs b where b.order_id = p_order and b.created_at >= p_draft_created)
$$;

create function public.finish_brief_draft(p_id bigint, p_ok boolean, p_brief text, p_plan text, p_fit text, p_fit_note text,
  p_title text, p_model text, p_error text) returns text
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
      title = p_title, model = p_model, error_code = null, finished_at = now()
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

create function public.stale_brief_drafts() returns table(id bigint, order_id uuid, attempts int, failed boolean, alert boolean)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  r record;
  d brief_drafts%rowtype;
begin
  for r in
    select x.id as did, x.order_id as oid from brief_drafts x
    where x.status in ('queued', 'running') and coalesce(x.started_at, x.created_at) < now() - interval '15 minutes'
    order by x.id
  loop
    perform 1 from orders where orders.id = r.oid for update;
    -- re-check under the lock: the draft may have finished meanwhile
    select * into d from brief_drafts x where x.id = r.did;
    if d.status not in ('queued', 'running') or coalesce(d.started_at, d.created_at) >= now() - interval '15 minutes' then
      continue;
    end if;
    if not draft_alert_due(d.order_id, d.created_at) then
      -- nobody needs it any more (declined or closed, or a brief sent since it was queued): failed, not re-kicked, no alert
      update brief_drafts set status = 'failed', error_code = 'not_needed', finished_at = now() where brief_drafts.id = d.id;
      insert into order_events(order_id, kind, detail)
      values (d.order_id, 'draft_failed', jsonb_build_object('draft', d.id, 'n', d.n, 'error', 'not_needed', 'model', d.model));
      return query select d.id, d.order_id, d.attempts, true, false;
      continue;
    end if;
    if d.rekicks >= 1 or d.attempts >= 2 then
      update brief_drafts set status = 'failed', error_code = 'stale', finished_at = now() where brief_drafts.id = d.id;
      insert into order_events(order_id, kind, detail)
      values (d.order_id, 'draft_failed', jsonb_build_object('draft', d.id, 'n', d.n, 'error', 'stale', 'model', d.model));
    else
      update brief_drafts set status = 'queued', started_at = now(), rekicks = rekicks + 1 where brief_drafts.id = d.id;
      insert into order_events(order_id, kind, detail)
      values (d.order_id, 'draft_retry', jsonb_build_object('draft', d.id, 'n', d.n, 'attempts', d.attempts, 'from', d.status));
    end if;
    -- alert: only for a draft this call just failed, by the same rule as finish_brief_draft
    return query select d.id, d.order_id, d.attempts, (d.rekicks >= 1 or d.attempts >= 2),
      (d.rekicks >= 1 or d.attempts >= 2) and draft_alert_due(d.order_id, d.created_at);
  end loop;
end $$;

create function public.set_brief_example(p_brief bigint, p_on boolean) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  b briefs%rowtype;
begin
  select * into b from briefs where id = p_brief;
  if not found or b.markdown is null then return false; end if;
  perform 1 from orders where id = b.order_id for update;
  update briefs set example = p_on where id = p_brief;
  insert into order_events(order_id, kind, detail)
  values (b.order_id, 'brief_example', jsonb_build_object('version', b.version, 'on', p_on));
  return true;
end $$;

-- The example's own first name comes back too, so brief-draft can strip it from the example before Claude sees it.
create function public.example_briefs(p_limit int) returns table(markdown text, build_plan text, first_name text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select b.markdown, coalesce(o.build_plan, ''), o.first_name from briefs b join orders o on o.id = b.order_id
  where b.example and b.markdown is not null
  order by b.created_at desc, b.id desc
  limit greatest(p_limit, 0)
$$;

create function public.set_preview_refund(p_order uuid, p_state text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found then return false; end if;
  if p_state = 'owed' then
    -- a sketch counts as sent once a brief went out while it was there; then the $20 is kept
    if not o.add_preview or o.preview_refund is not null or (o.sketch_url is not null and o.brief_version > 0) then
      return false;
    end if;
  elsif p_state = 'refunded' then
    if o.preview_refund is distinct from 'owed' then return false; end if;
  else
    return false;
  end if;
  update orders set preview_refund = p_state where id = p_order;
  insert into order_events(order_id, kind, detail) values (p_order, 'preview_refund', jsonb_build_object('state', p_state));
  return true;
end $$;

-- send_brief (0016) with the draft the brief came from. Outcomes unchanged.
drop function public.send_brief(uuid, int, text, text, boolean);
create function public.send_brief(p_order uuid, p_expected_version int, p_markdown text, p_pdf_path text, p_force boolean,
  p_draft bigint default null)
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
  insert into briefs(order_id, version, markdown, pdf_path, counted, draft_id)
  values (p_order, v_version, p_markdown, p_pdf_path, v_counted, v_draft);
  update orders set stage = 'brief', brief_path = p_pdf_path, brief_version = v_version, brief_changes = v_changes
  where id = p_order;

  if o.brief_version = 0 then
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_sent', jsonb_build_object(
      'version', v_version, 'from_stage', o.stage, 'pdf_only', p_markdown is null, 'draft', v_draft));
    return query select 'sent'::text, v_version, v_changes;
  else
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_updated', jsonb_build_object(
      'version', v_version, 'changes', v_changes, 'counted', v_counted, 'extra', v_extra, 'pdf_only', p_markdown is null,
      'draft', v_draft));
    return query select 'updated'::text, v_version, v_changes;
  end if;
end $$;

-- start_build (0023) with the sketch branch.
create or replace function public.start_build(p_order uuid, p_kind text, p_by text, p_note text)
returns table(outcome text, build_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_id bigint;
  v_rounds bigint[] := '{}';
  v_purpose text;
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

  insert into builds(order_id, kind, from_stage, started_by, note, round_ids, purpose)
  values (p_order, p_kind, o.stage, p_by, p_note, v_rounds, v_purpose) returning id into v_id;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_started', jsonb_build_object('build', v_id, 'kind', p_kind, 'by', p_by, 'purpose', v_purpose,
    'rounds', to_jsonb(v_rounds)));
  return query select 'started'::text, v_id;
end $$;

-- finish_build (0023) with the sketch: the stage never moves; ok sets sketch_url.
create or replace function public.finish_build(p_build bigint, p_ok boolean, p_preview text, p_commit text, p_summary text)
returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  b builds%rowtype;
  o orders%rowtype;
  v_ok boolean;
begin
  select * into b from builds where id = p_build;
  if not found then return 'already'; end if;
  select * into o from orders where id = b.order_id for update;
  select * into b from builds where id = p_build;
  if b.status not in ('starting', 'running') then return 'already'; end if;

  v_ok := case when b.kind = 'sketch' then o.stage in ('submitted', 'brief')
               when b.kind = 'build' then o.stage = 'building'
               when b.kind = 'deliver' and b.purpose = 'first' then o.stage = 'testing'
               else o.stage = 'delivered' end;
  if not v_ok then
    update builds set status = 'failed', commit_sha = p_commit, summary = 'stage_changed', finished_at = now()
    where id = p_build;
    insert into order_events(order_id, kind, detail)
    values (b.order_id, 'build_dropped', jsonb_build_object('build', p_build, 'kind', b.kind, 'reason', 'stage_changed',
      'stage', o.stage));
    return 'already';
  end if;

  if not p_ok then
    update builds set status = 'failed', commit_sha = p_commit, summary = p_summary, finished_at = now() where id = p_build;
    if b.kind = 'build' then
      update orders set stage = b.from_stage where id = b.order_id;
    elsif b.kind = 'round' then
      update rounds set status = 'queued' where id = any(b.round_ids) and status = 'building';
      perform plan_clock(b.order_id);
    end if;
    insert into order_events(order_id, kind, detail)
    values (b.order_id, case when b.kind = 'sketch' then 'sketch_failed' else 'build_failed' end,
      jsonb_build_object('build', p_build, 'kind', b.kind, 'summary', p_summary));
    return 'reverted';
  end if;

  update builds set status = 'ok', preview_url = p_preview, commit_sha = p_commit, summary = p_summary,
    finished_at = now() where id = p_build;
  insert into order_events(order_id, kind, detail)
  values (b.order_id, case when b.kind = 'sketch' then 'sketch_ok' else 'build_ok' end,
    jsonb_build_object('build', p_build, 'kind', b.kind, 'purpose', b.purpose, 'preview_url', p_preview, 'commit', p_commit));

  if b.kind = 'sketch' then
    update orders set sketch_url = p_preview where id = b.order_id;
    return 'sketch_ready';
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

-- claim_decline (0006), close_for_client and close_brief_only (0018), each queueing the clean-up of a slug (R6).
create or replace function public.claim_decline(p_order uuid) returns table(new_state text, intent text, attempt bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_to text;
  v_attempt bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then return; end if;
  if o.stage = 'declined' and o.payment_state = 'releasing' and o.hold_intent is not null then
    insert into order_events(order_id, kind, detail) values (p_order, 'release_retry', '{}'::jsonb)
    returning id into v_attempt;
    return query select 'releasing'::text, o.hold_intent, v_attempt;
    return;
  end if;
  if o.stage <> 'brief' or coalesce(o.payment_state in ('capturing', 'releasing', 'captured'), false) then
    return;
  end if;
  v_to := case
    when o.hold_intent is not null and o.payment_state in ('fee_paid', 'hold_pending', 'held', 'hold_failed') then 'releasing'
    when o.payment_state = 'hold_expired' then 'hold_expired'
    else 'released' end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  if o.app_slug is not null then perform queue_cleanup(o.app_slug, 'declined'); end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'order_declined', jsonb_build_object('from_stage', 'brief', 'from', o.payment_state, 'to', v_to))
  returning id into v_attempt;
  return query select v_to, case when v_to = 'releasing' then o.hold_intent end, v_attempt;
end $$;

create or replace function public.close_brief_only(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_to text;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'brief' or o.second_chance_until is null or o.second_chance_until >= now()
     or coalesce(o.payment_state not in ('hold_expired', 'hold_failed'), true) then
    return false;
  end if;
  v_to := case when o.payment_state = 'hold_failed' then 'released' else o.payment_state end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  if o.app_slug is not null then perform queue_cleanup(o.app_slug, 'declined'); end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'brief_only', jsonb_build_object('via', 'hourly', 'from', o.payment_state, 'to', v_to));
  return true;
end $$;

create or replace function public.close_for_client(p_order uuid) returns table(new_state text, intent text, attempt bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_to text;
  v_attempt bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then return; end if;
  if o.stage = 'declined' and o.payment_state = 'releasing' and o.hold_intent is not null then
    insert into order_events(order_id, kind, detail) values (p_order, 'release_retry', '{}'::jsonb)
    returning id into v_attempt;
    return query select 'releasing'::text, o.hold_intent, v_attempt;
    return;
  end if;
  if o.stage <> 'brief' or coalesce(o.payment_state in ('capturing', 'releasing', 'captured'), false) then
    return;
  end if;
  v_to := case
    when o.hold_intent is not null and o.payment_state in ('fee_paid', 'hold_pending', 'held', 'hold_failed') then 'releasing'
    when o.payment_state = 'hold_expired' then 'hold_expired'
    else 'released' end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  if o.app_slug is not null then perform queue_cleanup(o.app_slug, 'declined'); end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'order_closed_by_owner', jsonb_build_object('from_stage', o.stage, 'from', o.payment_state, 'to', v_to))
  returning id into v_attempt;
  if o.payment_state = 'hold_expired' or (o.payment_state = 'hold_failed' and o.second_chance_used) then
    insert into order_events(order_id, kind, detail)
    values (p_order, 'brief_only', jsonb_build_object('via', 'owner', 'from', o.payment_state, 'to', v_to));
  end if;
  return query select v_to, case when v_to = 'releasing' then o.hold_intent end, v_attempt;
end $$;

-- create_order_from_checkout (0015) with the preview price paid (0 without the add-on).
drop function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text);
create function public.create_order_from_checkout(
  p_event_id text, p_session_id text, p_draft uuid, p_plan text, p_tier text,
  p_fee int, p_total int, p_hold int, p_email text, p_first_name text, p_token_hash text,
  p_customer text, p_fee_intent text, p_payment_method text, p_preview int default 0)
returns table(order_id uuid, created boolean, outcome text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_id uuid;
  d drafts%rowtype;
  v_count int;
  v_limit int;
  v_expected text;
  v_session text;
begin
  insert into stripe_events(id, type) values (p_event_id, 'checkout.session.completed') on conflict (id) do nothing;

  for attempt in 1 .. 2 loop
    -- Lock first: serialises every delivery for one draft. A concurrent delivery waits here and, once the first
    -- commits, its statements below see that order (read committed), so the same session is 'existing', not 'duplicate'.
    perform 1 from drafts where id = p_draft for update;

    select o.id into v_id from orders o where o.stripe_session_id = p_session_id;
    if v_id is not null then
      return query select v_id, false, 'existing'::text;
      return;
    end if;

    select o.id, o.stripe_session_id into v_id, v_session from orders o where o.draft_id = p_draft;
    if v_id is not null and v_session = p_session_id then
      return query select v_id, false, 'existing'::text;
      return;
    end if;
    if v_id is not null then
      if not exists (select 1 from order_events e where e.order_id = v_id and e.kind = 'duplicate_payment'
                     and e.detail->>'session' = p_session_id) then
        insert into order_events(order_id, kind, detail) values (v_id, 'duplicate_payment', jsonb_build_object(
          'session', p_session_id, 'fee_intent', p_fee_intent, 'fee_cents', p_fee, 'stripe_event', p_event_id));
      end if;
      return query select v_id, false, 'duplicate'::text;
      return;
    end if;

    select * into d from drafts where id = p_draft;
    if not found then
      if not exists (select 1 from order_events e where e.order_id is null and e.kind = 'checkout_rejected'
                     and e.detail->>'session' = p_session_id) then
        insert into order_events(order_id, kind, detail) values (null, 'checkout_rejected', jsonb_build_object(
          'session', p_session_id, 'reason', 'draft_missing', 'draft_id', p_draft, 'fee_intent', p_fee_intent,
          'stripe_event', p_event_id));
      end if;
      return query select null::uuid, false, 'rejected'::text;
      return;
    end if;

    insert into orders(stripe_session_id, draft_id, token_hash, client_email, first_name, plan, tier, fee_cents, total_cents,
                       hold_cents, payment_state, stripe_customer, fee_intent, stripe_payment_method, summary, uploads, source,
                       answers, phone, sms_consent_at, sms_consent_version, add_preview)
    values (p_session_id, p_draft, p_token_hash, p_email, p_first_name, p_plan, p_tier, p_fee, p_total, p_hold,
            'fee_paid', p_customer, p_fee_intent, p_payment_method, d.summary, coalesce(d.uploads, '[]'::jsonb), d.source,
            coalesce(d.answers, '{}'::jsonb), d.phone, d.sms_consent_at, d.sms_consent_version, coalesce(p_preview, 0) > 0)
    on conflict do nothing
    returning id into v_id;
    exit when v_id is not null;
    -- lost a race on stripe_session_id or draft_id: loop once more to classify it
  end loop;
  if v_id is null then raise exception 'order_conflict'; end if;

  v_count := claim_paid_order();
  select founding_limit into v_limit from settings where id = 1;
  v_expected := case when v_count <= v_limit then 'founding' else 'standard' end;

  insert into order_events(order_id, kind, detail) values (v_id, 'order_created', jsonb_build_object(
    'payment_state', 'fee_paid', 'plan', p_plan, 'tier', p_tier, 'fee_cents', p_fee, 'hold_cents', p_hold,
    'preview_cents', coalesce(p_preview, 0), 'paid_orders_count', v_count, 'stripe_event', p_event_id));
  if v_expected <> p_tier then
    insert into order_events(order_id, kind, detail) values (v_id, 'tier_mismatch', jsonb_build_object(
      'charged_tier', p_tier, 'count_tier', v_expected, 'paid_orders_count', v_count, 'founding_limit', v_limit));
  end if;
  delete from drafts where id = p_draft;

  return query select v_id, true, 'created'::text;
end $$;

-- cleanups_due and claim_cleanup (0025), now skipping a slug whose order has a build starting or running: a sketch of a
-- declined order still running would re-create the Pages project and commit the app after the clean-up deleted them.
-- The clean-up waits for the build to finish (finish_build drops a declined order's sketch), then runs.
create or replace function public.cleanups_due()
returns table(id bigint, slug text, reason text, status text, attempts int, created_at timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select c.id, c.slug, c.reason, c.status, c.attempts, c.created_at from studio_cleanups c
    where (c.status = 'pending'
       or (c.status in ('failed', 'running') and c.attempts < 5 and c.tried_at < now() - interval '1 hour'))
      and not exists (select 1 from orders o join builds b on b.order_id = o.id
        where o.app_slug = c.slug and b.status in ('starting', 'running'))
    order by c.id;
end $$;

create or replace function public.claim_cleanup(p_id bigint) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update studio_cleanups c set status = 'running', attempts = c.attempts + 1, tried_at = now()
  where c.id = p_id and (c.status = 'pending' or (c.status = 'failed' and c.attempts < 5)
    or (c.status = 'running' and c.attempts < 5 and c.tried_at < now() - interval '1 hour'))
    and not exists (select 1 from orders o join builds b on b.order_id = o.id
      where o.app_slug = c.slug and b.status in ('starting', 'running'));
  return found;
end $$;

-- A sketch (the Clickable preview) is not a build (spec §5): it never stops the auto-build of an approved order.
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
      and not exists (select 1 from builds b where b.order_id = o.id and b.kind <> 'sketch')
    order by o.approved_at;
end $$;

revoke all on function public.queue_brief_draft(uuid, text), public.claim_brief_draft(bigint),
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text), public.stale_brief_drafts(),
  public.draft_alert_due(uuid, timestamptz),
  public.set_brief_example(bigint, boolean), public.example_briefs(int), public.set_preview_refund(uuid, text),
  public.send_brief(uuid, int, text, text, boolean, bigint),
  public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text, int),
  public.auto_build_candidates(), public.cleanups_due(), public.claim_cleanup(bigint)
  from public, anon, authenticated;
grant execute on function public.queue_brief_draft(uuid, text), public.claim_brief_draft(bigint),
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text), public.stale_brief_drafts(),
  public.draft_alert_due(uuid, timestamptz),
  public.set_brief_example(bigint, boolean), public.example_briefs(int), public.set_preview_refund(uuid, text),
  public.send_brief(uuid, int, text, text, boolean, bigint),
  public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text, int),
  public.auto_build_candidates(), public.cleanups_due(), public.claim_cleanup(bigint)
  to service_role;
