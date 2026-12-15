-- Plan 4a Task 1: the $39 basic plan, 24-hour briefs, the Path 2 (full version) settings and jobs.
--
-- orders.plan accepts 'basic' (the old plans stay valid so existing orders keep working); orders.stage gains 'full_build'
-- (a client who chose the full version). settings.prices: the brief fee is 1500 and plans.basic 3900 in both tiers.
-- settings.brief_hours is 24 (it was 72). The Path 2 owner settings sit on the same settings row as brief_hours.
-- path2_jobs holds the frozen quote, the queue state and the two half payments, one row per order.
--
-- choose_full(order): the client picks the full version. Locks the order (and the settings row, so two orders choosing at
-- once cannot both take the last slot). Stage 'brief' with a path2_jobs row in 'offered' -> stage 'full_build', job state
-- 'queued' when the jobs in progress (awaiting_first, in_progress, awaiting_second) are at or over path2_slots, else
-- 'awaiting_first'; returns the new state with a full_chosen event. Already 'full_build' -> the current state, nothing
-- written (a double tap). Any other stage -> 'wrong_stage'; stage 'brief' with no offered job -> 'no_offer'.

-- Plans and stages.
alter table public.orders drop constraint orders_plan_check;
alter table public.orders add constraint orders_plan_check check (plan in ('starter', 'two_weeks', 'thirty_days', 'basic'));
alter table public.orders drop constraint orders_stage_check;
alter table public.orders add constraint orders_stage_check check (stage in
  ('submitted', 'brief', 'approved', 'building', 'testing', 'delivered', 'complete', 'declined', 'full_build'));

-- Prices: one start price, $39 = $15 brief fee + $24 hold, in both tiers.
update public.settings set prices = jsonb_set(jsonb_set(jsonb_set(jsonb_set(prices,
  '{founding,plans,basic}', '3900'), '{standard,plans,basic}', '3900'),
  '{founding,fee}', '1500'), '{standard,fee}', '1500')
where id = 1;
alter table public.settings add constraint settings_prices_basic check (
  case when jsonb_typeof(prices #> '{founding,plans,basic}') = 'number' and jsonb_typeof(prices #> '{standard,plans,basic}') = 'number'
    then (prices #>> '{founding,plans,basic}')::numeric >= 0 and (prices #>> '{founding,plans,basic}')::numeric % 1 = 0
     and (prices #>> '{standard,plans,basic}')::numeric >= 0 and (prices #>> '{standard,plans,basic}')::numeric % 1 = 0
    else false end);

-- The brief promise is 24 hours.
alter table public.settings alter column brief_hours set default 24;
update public.settings set brief_hours = 24 where id = 1;

-- Path 2 owner settings.
alter table public.settings
  add column path2_rate_cents int not null default 4000 check (path2_rate_cents between 1000 and 50000),
  add column path2_margin_pct int not null default 15 check (path2_margin_pct between 0 and 100),
  add column path2_slots int not null default 2 check (path2_slots between 1 and 5),
  add column path2_weekly_hours int not null default 15 check (path2_weekly_hours between 1 and 60),
  add column path2_paused boolean not null default false;

-- One Path 2 job per order: the quote frozen at Send brief, the queue state, the two half payments.
create table public.path2_jobs (
  id bigserial primary key,
  order_id uuid not null unique references public.orders(id) on delete cascade,
  brief_id bigint references public.briefs(id),
  quote jsonb not null,
  state text not null check (state in
    ('offered', 'queued', 'awaiting_first', 'in_progress', 'awaiting_second', 'complete', 'cancelled')),
  eta date,
  first_session text,
  second_session text,
  first_paid_at timestamptz,
  second_paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.path2_jobs enable row level security;
-- no policies: only service_role reads or writes path2_jobs.
revoke all on public.path2_jobs from anon, authenticated;
revoke all on sequence public.path2_jobs_id_seq from anon, authenticated;

create function public.choose_full(p_order uuid) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  j path2_jobs%rowtype;
  v_slots int;
  v_busy int;
  v_state text;
begin
  select * into o from orders where id = p_order for update;
  if not found then return 'no_offer'; end if;
  if o.stage = 'full_build' then
    select * into j from path2_jobs where order_id = p_order;
    if found then return j.state; end if;
    return 'wrong_stage';
  end if;
  if o.stage <> 'brief' then return 'wrong_stage'; end if;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found or j.state <> 'offered' then return 'no_offer'; end if;
  -- serialise the slot count across orders
  select path2_slots into v_slots from settings where id = 1 for update;
  select count(*) into v_busy from path2_jobs where state in ('awaiting_first', 'in_progress', 'awaiting_second');
  v_state := case when v_busy >= coalesce(v_slots, 2) then 'queued' else 'awaiting_first' end;
  update path2_jobs set state = v_state, updated_at = now() where id = j.id;
  update orders set stage = 'full_build' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'full_chosen', jsonb_build_object('job', j.id, 'state', v_state));
  return v_state;
end $$;

revoke all on function public.choose_full(uuid) from public, anon, authenticated;
grant execute on function public.choose_full(uuid) to service_role;
