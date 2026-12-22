-- The Floor's Plan tab: the owner's business plan as nine windows of steps, with their ticks, notes and dates. The plan's
-- words are never in this (public) repo: they come from plan/plan.json in the private notes repo, through owner-plan.
-- Everything is service_role only.
create table public.plan (
  id smallint primary key default 1 check (id = 1),
  doc jsonb not null check (jsonb_typeof(doc) = 'object'),
  updated_at timestamptz not null default now()
);
-- The owner's own switch on a step; without one the plan's state counts. d done, p in motion, o to do, l later.
create table public.plan_ticks (
  item text primary key check (item ~ '^[a-z0-9-]{1,40}$'),
  state text not null check (state in ('d', 'p', 'o', 'l')),
  at timestamptz not null default now()
);
create table public.plan_notes (
  id uuid primary key,
  win text check (win ~ '^[a-z0-9-]{1,40}$'),
  pri smallint not null default 1 check (pri between 0 and 2),
  raw text not null check (length(raw) between 1 and 24000),
  title text check (length(title) between 1 and 120),
  points jsonb not null default '[]' check (jsonb_typeof(points) = 'array'),
  asks jsonb not null default '[]' check (jsonb_typeof(asks) = 'array'),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.plan_dates (
  id uuid primary key,
  title text not null check (length(title) between 1 and 120),
  on_date date not null,
  created_at timestamptz not null default now()
);
alter table public.plan enable row level security;
alter table public.plan_ticks enable row level security;
alter table public.plan_notes enable row level security;
alter table public.plan_dates enable row level security;
revoke all on public.plan, public.plan_ticks, public.plan_notes, public.plan_dates from public, anon, authenticated;
grant select, insert, update, delete on public.plan, public.plan_ticks, public.plan_notes, public.plan_dates to service_role;

-- Every step of a plan, with its state.
create function public.plan_items(p_doc jsonb) returns table(item text, state text)
language sql immutable security invoker set search_path = public, pg_temp as $$
  select i ->> 'id', i ->> 'state' from jsonb_path_query(p_doc, 'lax $.windows[*].items[*]') i
$$;

-- Saves a new plan and settles the owner's ticks against it. A tick goes when the new plan says the same, when the plan
-- changed that step's state since the last one (the newer word wins), or when the step is gone. Every other tick stays, so a
-- plan written before the owner's last tap never undoes it.
create function public.save_plan(p_doc jsonb) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_old jsonb;
begin
  insert into plan(id, doc) values (1, '{}') on conflict (id) do nothing;
  select doc into v_old from plan where id = 1 for update;
  delete from plan_ticks t where not exists (
    select 1 from plan_items(p_doc) n where n.item = t.item and n.state <> t.state
      and n.state = coalesce((select o.state from plan_items(v_old) o where o.item = t.item limit 1), n.state));
  update plan set doc = p_doc, updated_at = now() where id = 1;
end $$;

revoke all on function public.plan_items(jsonb), public.save_plan(jsonb) from public, anon, authenticated;
grant execute on function public.plan_items(jsonb), public.save_plan(jsonb) to service_role;
