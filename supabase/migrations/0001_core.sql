-- NinthWindow core schema. All access is via edge functions using the service role.
create extension if not exists pgcrypto;

create table public.settings (
  id int primary key default 1 check (id = 1),
  prices jsonb not null,
  founding_limit int not null default 20,
  brief_hours int not null default 72,
  draft_days int not null default 7,
  paid_orders_count int not null default 0
);

create table public.drafts (
  id uuid primary key default gen_random_uuid(),
  resume_hash text unique,
  email text,
  answers jsonb not null default '{}',
  uploads jsonb not null default '[]',
  summary jsonb,
  rewrite_rounds int not null default 0,
  plan text,
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reminded_at timestamptz,
  expires_at timestamptz not null default now() + interval '7 days'
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  number serial unique,
  token_hash text unique,
  client_email text,
  first_name text,
  plan text,
  tier text,
  fee_cents int,
  total_cents int,
  hold_cents int,
  stage text not null default 'submitted' check (stage in
    ('submitted','brief','approved','building','testing','delivered','complete','declined')),
  payment_state text check (payment_state in
    ('fee_paid','hold_pending','held','hold_failed','captured','released','hold_expired')),
  stripe_customer text,
  fee_intent text,
  hold_intent text,
  hold_expires_at timestamptz,
  summary jsonb,
  uploads jsonb,
  brief_path text,
  source text,
  created_at timestamptz not null default now(),
  approved_at timestamptz
);

create table public.order_events (
  id bigserial primary key,
  order_id uuid references public.orders(id) on delete cascade,
  kind text not null,
  detail jsonb,
  at timestamptz not null default now()
);

create table public.stripe_events (
  id text primary key,
  type text,
  received_at timestamptz not null default now()
);

create table public.rate_hits (
  key text not null,
  window_start timestamptz not null,
  count int not null default 0,
  primary key (key, window_start)
);

-- Anonymous funnel counts only: no IP, email or token.
create table public.visits (
  id bigserial primary key,
  kind text not null check (kind in ('open','start','save','summary','checkout','paid')),
  source text,
  at timestamptz not null default now()
);

-- Lockdown: RLS on, no policies (deny all); no grants to API roles.
alter table public.settings enable row level security;
alter table public.drafts enable row level security;
alter table public.orders enable row level security;
alter table public.order_events enable row level security;
alter table public.stripe_events enable row level security;
alter table public.rate_hits enable row level security;
alter table public.visits enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

insert into public.settings (id, prices) values (1, '{
  "founding": {"fee": 1500, "plans": {"starter": 4900, "two_weeks": 9900, "thirty_days": 14900}},
  "standard": {"fee": 1900, "plans": {"starter": 7900, "two_weeks": 14900, "thirty_days": 19900}},
  "foundingLimit": 20
}'::jsonb);

create function public.next_tier() returns text
language sql stable set search_path = public as $$
  select case when paid_orders_count < founding_limit then 'founding' else 'standard' end
  from settings where id = 1
$$;

-- Atomic single-statement increment; safe under concurrency.
create function public.claim_paid_order() returns int
language sql set search_path = public as $$
  update settings set paid_orders_count = paid_orders_count + 1
  where id = 1 returning paid_orders_count
$$;

revoke all on function public.next_tier(), public.claim_paid_order() from public, anon, authenticated;
grant execute on function public.next_tier(), public.claim_paid_order() to service_role;

insert into storage.buckets (id, name, public) values ('uploads','uploads',false), ('briefs','briefs',false)
on conflict (id) do update set public = false;
