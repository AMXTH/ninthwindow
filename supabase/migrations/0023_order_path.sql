-- Plan 3a-2 Task 5: the order path past Approved. Builds of every kind (build / round / deliver / handover), the
-- plan's clock, rounds of changes and the handover. Ruling R3: the order stays `delivered` while rounds come and go
-- and through the handover; `building` is used only by the first build and Send backs before the first delivery.
-- Rounds have their own status; the handover is orders.closing_at -> handover_ready_at -> handover_sent_at, and the
-- final deliver (Send to client) moves delivered -> complete. Every function locks the order row (`for update`) and
-- writes order_events, as 0021 does.

-- The handover zips: private, no storage policies (service role and signed URLs only, like `briefs`).
insert into storage.buckets (id, name, public) values ('handovers', 'handovers', false)
on conflict (id) do update set public = false;

-- delivered_at: the first delivery. plan_ends_at: the plan's end, moved later by paused time (plan_clock).
-- rounds_max: lifetime rounds (Starter 3, 2 weeks 14, null for 30 days); rounds_per_day: per ET day (30 days: 3).
-- paused_at: set while any round is queued, building or testing. closing_at: the job is closing (Close job, I'm happy,
-- the plan's end, or the handover build's start); handover_ready_at / handover_sent_at / handover_zip_path: the
-- checked handover; hosted_until: 30 days after the handover is sent.
alter table public.orders
  add column delivered_at timestamptz,
  add column plan_ends_at timestamptz,
  add column rounds_max int,
  add column rounds_per_day int,
  add column paused_at timestamptz,
  add column closing_at timestamptz,
  add column handover_ready_at timestamptz,
  add column handover_sent_at timestamptz,
  add column handover_zip_path text,
  add column hosted_until timestamptz;

-- Hours after Handover ready at which the hourly job sends the handover by itself (a reminder goes 1 hour before),
-- and an optional block for the handover email.
alter table public.settings
  add column handover_auto_hours int not null default 6 check (handover_auto_hours between 1 and 47),
  add column handover_extra text not null default '' check (length(handover_extra) <= 2000);

-- Rounds of changes. One row per round a client sends (Task 6 writes them); the order stays `delivered`.
create table public.rounds (
  id bigserial primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  number int not null,
  status text not null default 'queued' check (status in ('queued','building','testing','delivered','returned')),
  sent_at timestamptz not null default now(),
  due_at timestamptz,
  delivered_at timestamptz,
  counted boolean not null default true,
  raw_words text,
  unique (order_id, number)
);
alter table public.rounds enable row level security;
-- no policies: only service_role reads or writes rounds.
revoke all on public.rounds from anon, authenticated;
revoke all on sequence public.rounds_id_seq from anon, authenticated;

-- Builds: a `deliver` kind (redeploys a tested version, R4), the rounds a round/deliver build covers, and what a
-- deliver build is for: the first delivery, rounds, or the final (handover) version. purpose is set on deliver only.
alter table public.builds drop constraint builds_kind_check;
alter table public.builds
  add constraint builds_kind_check check (kind in ('sketch','build','round','handover','deliver')),
  add column round_ids bigint[] not null default '{}',
  add column purpose text check (purpose in ('first','rounds','handover','final')),
  add constraint builds_purpose_deliver_only check ((kind = 'deliver') = (purpose is not null));

-- The plan's clock (internal; the caller holds the order lock). Paused while any round is queued, building or
-- testing; when none is, the paused time is added to plan_ends_at, so the client never loses time waiting for us.
-- Called by every function that changes a round's status.
create function public.plan_clock(p_order uuid) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  perform 1 from orders where id = p_order for update;
  if exists (select 1 from rounds r where r.order_id = p_order and r.status in ('queued', 'building', 'testing')) then
    update orders set paused_at = coalesce(paused_at, now()) where id = p_order;
  else
    update orders set plan_ends_at = plan_ends_at + (now() - paused_at), paused_at = null
    where id = p_order and paused_at is not null;
  end if;
end $$;

-- Starts a build of one kind. One row (outcome, build_id):
--   'started'; 'not_found'; 'busy' (a build is already open on the order, or its payment_state is 'refunding': Cancel and
--   refund is in flight, so no build of any kind starts); 'wrong_stage';
--   build:    from approved or testing (Send back); 'no_plan' when build_plan is blank; stage -> building.
--   round:    from delivered, until the handover is ready. Takes every queued round and every round in testing (a
--             round's Send back), 'no_rounds' when there is none; those rounds -> building; stage unchanged.
--   deliver:  testing -> purpose 'first'; delivered with rounds in testing -> 'rounds' (those rounds); delivered with
--             the handover ready and not sent -> 'final'; otherwise 'nothing_to_deliver'. Stage unchanged.
--   handover: from delivered while the handover is not ready ('wrong_stage' after), 'rounds_open' while any round is queued, building or testing; sets closing_at.
--   sketch:   'wrong_stage' (3a-3).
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

-- Closes an open build. Results:
--   ok:     build -> 'testing' (stage testing, preview_url); round -> 'round_testing' (its rounds testing, preview_url);
--           deliver first -> 'delivered' (stage delivered, delivered_at, app_url, plan_ends_at and round limits from
--           the plan); deliver rounds -> 'round_delivered' (its rounds delivered); handover -> 'handover_ready'
--           (handover_ready_at, handover_zip_path = '<slug>/handover-b<build id>.zip' in the `handovers` bucket);
--           deliver final -> 'complete' (stage complete, handover_sent_at, hosted_until 30 days on).
--   failed: 'reverted': build -> stage back to from_stage; round -> its rounds back to queued; deliver and handover
--           change nothing but the build row.
--   'already' when the build is not open, and (stage guard, Review Focus 4) when the order is no longer at the stage
--   the build needs (build: building; deliver first: testing; round, deliver rounds/final, handover: delivered): the
--   build is then marked failed with summary 'stage_changed' and nothing else changes.
-- Plan rules: starter 72 hours, 3 rounds; two_weeks 14 days, 14 rounds; thirty_days 30 days, 3 rounds per ET day.
-- An order with no plan gets the Starter rules (the smallest).
create or replace function public.finish_build(p_build bigint, p_ok boolean, p_preview text, p_commit text, p_summary text)
returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  b builds%rowtype;
  o orders%rowtype;
  v_need text;
begin
  select * into b from builds where id = p_build;
  if not found then return 'already'; end if;
  select * into o from orders where id = b.order_id for update;
  select * into b from builds where id = p_build;
  if b.status not in ('starting', 'running') then return 'already'; end if;

  v_need := case when b.kind = 'build' then 'building'
                 when b.kind = 'deliver' and b.purpose = 'first' then 'testing'
                 else 'delivered' end;
  if o.stage <> v_need then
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
    values (b.order_id, 'build_failed', jsonb_build_object('build', p_build, 'kind', b.kind, 'summary', p_summary));
    return 'reverted';
  end if;

  update builds set status = 'ok', preview_url = p_preview, commit_sha = p_commit, summary = p_summary,
    finished_at = now() where id = p_build;
  insert into order_events(order_id, kind, detail)
  values (b.order_id, 'build_ok', jsonb_build_object('build', p_build, 'kind', b.kind, 'purpose', b.purpose,
    'preview_url', p_preview, 'commit', p_commit));

  if b.kind = 'build' then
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
  return 'already'; -- a kind with no finish (sketch, 3a-3): unreachable, start_build refuses it
end $$;

-- The owner's Stop: the open build -> 'stopped'. A first build or Send back returns the stage to from_stage; a round
-- build returns its rounds to queued; deliver and handover change nothing else. ('stopped', run id) or ('none', null).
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
  end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_stopped', jsonb_build_object('build', b.id, 'kind', b.kind));
  return query select 'stopped'::text, b.run_id;
end $$;

-- Saves the build plan text while it can still matter: submitted, brief, approved, testing. Null or blank clears it.
-- False at other stages.
create or replace function public.set_build_plan(p_order uuid, p_text text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v text := case when btrim(coalesce(p_text, '')) = '' then null else p_text end;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage not in ('submitted', 'brief', 'approved', 'testing') then return false; end if;
  update orders set build_plan = v where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_plan_saved', jsonb_build_object('length', coalesce(length(v), 0)));
  return true;
end $$;

-- Close job (owner), I'm happy: finish my app (client): the job is closing. No new rounds are taken; rounds already
-- sent are still built and delivered, then the hourly job starts the handover. 'closing', 'already' (closing_at was
-- set), or 'wrong_stage' (not delivered, or unknown order).
create function public.close_job(p_order uuid, p_by text) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'delivered' then return 'wrong_stage'; end if;
  if o.closing_at is not null then return 'already'; end if;
  update orders set closing_at = now() where id = p_order;
  insert into order_events(order_id, kind, detail) values (p_order, 'job_closing', jsonb_build_object('by', p_by));
  return 'closing';
end $$;

-- Delivered orders whose handover the hourly job should start: closing (or the plan has ended and its clock is not
-- paused), no open build, no open round, handover not made yet. An order whose earlier handover build failed or was
-- stopped is left to the owner (the owner restarts it from the Floor), so a failing handover is not retried every hour.
create function public.handover_candidates() returns table(order_id uuid, number int, plan text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan from orders o
    where o.stage = 'delivered'
      and (o.closing_at is not null or (o.plan_ends_at <= now() and o.paused_at is null))
      and o.handover_ready_at is null
      and not exists (select 1 from builds b where b.order_id = o.id and b.status in ('starting', 'running'))
      and not exists (select 1 from builds b where b.order_id = o.id and b.kind = 'handover' and b.status in ('failed', 'stopped'))
      and not exists (select 1 from rounds r where r.order_id = o.id and r.status in ('queued', 'building', 'testing'))
    order by coalesce(o.closing_at, o.plan_ends_at);
end $$;

-- Handovers ready and not sent, with no open build, settings.handover_auto_hours after Handover ready (send), or one
-- hour before that (remind).
create function public.handover_send_due() returns table(order_id uuid, number int, plan text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan from orders o, settings s
    where s.id = 1 and o.stage = 'delivered' and o.handover_ready_at is not null and o.handover_sent_at is null
      and o.handover_ready_at + make_interval(hours => s.handover_auto_hours) <= now()
      and not exists (select 1 from builds b where b.order_id = o.id and b.status in ('starting', 'running'))
      -- a failed Send to client is retried by the owner, not by the hourly job (no hourly retry or alert loop)
      and not exists (select 1 from builds b where b.order_id = o.id and b.kind = 'deliver' and b.purpose = 'final'
        and b.status = 'failed' and b.started_at > o.handover_ready_at)
    order by o.handover_ready_at;
end $$;

create function public.handover_remind_due() returns table(order_id uuid, number int, plan text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan from orders o, settings s
    where s.id = 1 and o.stage = 'delivered' and o.handover_ready_at is not null and o.handover_sent_at is null
      and o.handover_ready_at + make_interval(hours => s.handover_auto_hours - 1) <= now()
      and not exists (select 1 from builds b where b.order_id = o.id and b.status in ('starting', 'running'))
      -- a failed Send to client is retried by the owner, not by the hourly job (no hourly retry or alert loop)
      and not exists (select 1 from builds b where b.order_id = o.id and b.kind = 'deliver' and b.purpose = 'final'
        and b.status = 'failed' and b.started_at > o.handover_ready_at)
    order by o.handover_ready_at;
end $$;

-- Open builds started more than p_hours ago (no report came back) are finished as failed with summary 'no_report'.
-- Only an order whose build was reverted (finish_build 'reverted') is returned, for the hourly build_failed alert; a
-- build dropped by the stage guard (the order was cancelled or moved on: 'already') is failed quietly.
create or replace function public.fail_stale_builds(p_hours int)
returns table(order_id uuid, build_id bigint, number int, plan text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  r record;
begin
  for r in
    select b.id as bid, b.order_id as oid from builds b
    where b.status in ('starting', 'running') and b.started_at < now() - make_interval(hours => p_hours)
    order by b.id
  loop
    perform 1 from orders where id = r.oid for update;
    -- re-check under the lock: a report may have landed meanwhile
    if exists (select 1 from builds b where b.id = r.bid and b.status in ('starting', 'running'))
       and finish_build(r.bid, false, null, null, 'no_report') = 'reverted' then
      return query select o.id, r.bid, o.number, o.plan from orders o where o.id = r.oid;
    end if;
  end loop;
end $$;

revoke all on function public.plan_clock(uuid), public.close_job(uuid, text), public.handover_candidates(),
  public.handover_send_due(), public.handover_remind_due() from public, anon, authenticated;
grant execute on function public.plan_clock(uuid), public.close_job(uuid, text), public.handover_candidates(),
  public.handover_send_due(), public.handover_remind_due() to service_role;
