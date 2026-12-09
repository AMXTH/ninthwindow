-- Plan 3a-1 Task 1: the build robot's database side. A `builds` row is one run of the studio robot on an order
-- (sketch / build / round / handover). The state functions below are the only writers: each takes `for update` on the
-- order row, checks the stage, changes state and writes an order_events row, like the claims in 0006.

-- Order columns. build_due_at is the 48-hour delivery promise. ADD COLUMN ... GENERATED ... STORED fills the value
-- for rows that already exist when the migration runs, so no backfill is needed. A plain `timestamptz + interval` is
-- only STABLE (day and month intervals depend on the session time zone), which Postgres refuses in a generated column;
-- the arithmetic is done on a UTC timestamp, where it is immutable. For a 48-hour interval the result is the same.
alter table public.orders
  add column app_slug text unique,
  add column build_plan text,
  add column preview_url text,
  add column app_url text,
  add column build_due_at timestamptz generated always as (((approved_at at time zone 'UTC') + interval '48 hours') at time zone 'UTC') stored;

-- Hours after approval at which the hourly job starts a build by itself. Null turns auto-build off.
alter table public.settings
  add column auto_build_hours int default 6 check (auto_build_hours between 1 and 47);

create table public.builds (
  id bigserial primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  kind text check (kind in ('sketch','build','round','handover')),
  from_stage text not null,
  started_by text check (started_by in ('owner','auto')),
  status text not null default 'starting' check (status in ('starting','running','ok','failed','stopped')),
  run_id bigint,
  note text,
  preview_url text,
  commit_sha text,
  summary text,
  started_at timestamptz default now(),
  finished_at timestamptz
);
-- One open build per order, enforced by the database.
create unique index builds_one_open_per_order on public.builds(order_id) where status in ('starting', 'running');
alter table public.builds enable row level security;
-- no policies: only service_role (which bypasses RLS) reads or writes builds. anon/authenticated get no grants (0011 only
-- grants service_role).

-- nw- plus 10 letters a-z, retried until no order has it.
create function public.new_slug() returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v text;
begin
  loop
    v := 'nw-' || (select string_agg(chr(97 + floor(random() * 26)::int), '') from generate_series(1, 10));
    exit when not exists (select 1 from orders where app_slug = v);
  end loop;
  return v;
end $$;

-- Starts a build. One row (outcome, build_id):
--   'started'     stage -> 'building', build row written (from_stage = the stage it was in), app_slug set once;
--   'not_found'; 'wrong_stage' (kind 'build' runs from 'approved', or from 'testing' = Send back);
--   'no_plan'     build_plan is blank;  'busy' a build is already open on the order.
create function public.start_build(p_order uuid, p_kind text, p_by text, p_note text)
returns table(outcome text, build_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_id bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'not_found'::text, null::bigint; return; end if;
  if exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return query select 'busy'::text, null::bigint; return;
  end if;
  if p_kind = 'build' and o.stage not in ('approved', 'testing') then
    return query select 'wrong_stage'::text, null::bigint; return;
  end if;
  if p_kind = 'build' and btrim(coalesce(o.build_plan, '')) = '' then
    return query select 'no_plan'::text, null::bigint; return;
  end if;
  update orders set stage = 'building', app_slug = coalesce(app_slug, new_slug()) where id = p_order;
  insert into builds(order_id, kind, from_stage, started_by, note)
  values (p_order, p_kind, o.stage, p_by, p_note) returning id into v_id;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_started', jsonb_build_object('build', v_id, 'kind', p_kind, 'by', p_by));
  return query select 'started'::text, v_id;
end $$;

-- starting -> running, with the GitHub run id. False for any other status.
create function public.build_run_started(p_build bigint, p_run bigint) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_order uuid;
  v_n int;
begin
  select order_id into v_order from builds where id = p_build;
  if v_order is null then return false; end if;
  perform 1 from orders where id = v_order for update;
  update builds set status = 'running', run_id = p_run where id = p_build and status = 'starting';
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

-- Closes an open build. 'testing' (ok: preview_url set, stage testing), 'reverted' (failed: stage back to from_stage),
-- or 'already' when the build is not open (finished, stopped, failed as stale): nothing is changed then.
create function public.finish_build(p_build bigint, p_ok boolean, p_preview text, p_commit text, p_summary text)
returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  b builds%rowtype;
begin
  select * into b from builds where id = p_build;
  if not found then return 'already'; end if;
  perform 1 from orders where id = b.order_id for update;
  select * into b from builds where id = p_build;
  if b.status not in ('starting', 'running') then return 'already'; end if;
  if p_ok then
    update builds set status = 'ok', preview_url = p_preview, commit_sha = p_commit, summary = p_summary,
      finished_at = now() where id = p_build;
    update orders set stage = 'testing', preview_url = p_preview where id = b.order_id;
    insert into order_events(order_id, kind, detail)
    values (b.order_id, 'build_ok', jsonb_build_object('build', p_build, 'preview_url', p_preview, 'commit', p_commit));
    return 'testing';
  end if;
  update builds set status = 'failed', commit_sha = p_commit, summary = p_summary, finished_at = now() where id = p_build;
  update orders set stage = b.from_stage where id = b.order_id;
  insert into order_events(order_id, kind, detail)
  values (b.order_id, 'build_failed', jsonb_build_object('build', p_build, 'summary', p_summary));
  return 'reverted';
end $$;

-- The owner's Stop: the open build -> 'stopped', stage back to from_stage. ('stopped', run id) or ('none', null).
create function public.stop_build(p_order uuid) returns table(outcome text, run_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  b builds%rowtype;
begin
  perform 1 from orders where id = p_order for update;
  select * into b from builds where order_id = p_order and status in ('starting', 'running');
  if not found then return query select 'none'::text, null::bigint; return; end if;
  update builds set status = 'stopped', finished_at = now() where id = b.id;
  update orders set stage = b.from_stage where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_stopped', jsonb_build_object('build', b.id));
  return query select 'stopped'::text, b.run_id;
end $$;

-- Open builds started more than p_hours ago (no report came back) are finished as failed with summary 'no_report'.
create function public.fail_stale_builds(p_hours int)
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
    if exists (select 1 from builds b where b.id = r.bid and b.status in ('starting', 'running')) then
      perform finish_build(r.bid, false, null, null, 'no_report');
      return query select o.id, r.bid, o.number, o.plan from orders o where o.id = r.oid;
    end if;
  end loop;
end $$;

-- Approved orders the hourly job should start building by itself: settings.auto_build_hours (not null) after approval,
-- and no build of any kind yet (an earlier stopped or failed build means the owner took over).
create function public.auto_build_candidates()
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
      and not exists (select 1 from builds b where b.order_id = o.id)
    order by o.approved_at;
end $$;

-- Saves the build plan text while it can still matter: submitted, brief, approved, testing. False at other stages.
create function public.set_build_plan(p_order uuid, p_text text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage not in ('submitted', 'brief', 'approved', 'testing') then return false; end if;
  update orders set build_plan = p_text where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_plan_saved', jsonb_build_object('length', coalesce(length(p_text), 0)));
  return true;
end $$;

revoke all on function public.new_slug(), public.start_build(uuid, text, text, text), public.build_run_started(bigint, bigint),
  public.finish_build(bigint, boolean, text, text, text), public.stop_build(uuid), public.fail_stale_builds(int),
  public.auto_build_candidates(), public.set_build_plan(uuid, text) from public, anon, authenticated;
grant execute on function public.new_slug(), public.start_build(uuid, text, text, text), public.build_run_started(bigint, bigint),
  public.finish_build(bigint, boolean, text, text, text), public.stop_build(uuid), public.fail_stale_builds(int),
  public.auto_build_candidates(), public.set_build_plan(uuid, text) to service_role;
