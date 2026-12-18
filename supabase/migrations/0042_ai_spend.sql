-- 0042: AI spend warnings (owner, 2026-12-18). The Anthropic Console account hit its monthly spend limit with no
-- warning, and drafts then failed. We keep our own estimate of what we spend on Claude, so the hourly job can warn at
-- 75% and 90% of the owner's limit, and the Floor can show the month so far.
--
-- 1. ai_spend: one row per priced Claude call (brief drafts 'draft', notes tidies 'tidy', other callers 'other') and per
--    robot run reported by the studio ('robot', ref the build id). Costs in US dollars, our own estimate from the token
--    counts (the robot's from Claude Code's total_cost_usd). Server only: RLS on, no policies.
-- 2. settings.ai_monthly_limit_usd: the owner's copy of the Console's monthly spend limit, whole dollars 1 to 10000;
--    null (the default) turns the advance warnings off.
-- 3. ai_spend_month(): the sum for the current UTC calendar month (Anthropic resets the limit at 00:00 UTC on the 1st).

create table public.ai_spend (
  id bigserial primary key,
  at timestamptz not null default now(),
  source text not null check (source in ('robot', 'draft', 'tidy', 'other')),
  ref text check (ref is null or length(ref) between 1 and 80),
  model text check (model is null or length(model) between 1 and 80),
  cost_usd numeric(10, 4) not null check (cost_usd >= 0 and cost_usd <= 100)
);
create index ai_spend_at_idx on public.ai_spend (at);
alter table public.ai_spend enable row level security;
-- no policies: only service_role reads or writes ai_spend.
revoke all on public.ai_spend from anon, authenticated;
revoke all on sequence public.ai_spend_id_seq from anon, authenticated;
grant select, insert, update, delete on public.ai_spend to service_role;
grant usage, select, update on sequence public.ai_spend_id_seq to service_role;

alter table public.settings
  add column ai_monthly_limit_usd numeric(10, 2)
    check (ai_monthly_limit_usd is null or (ai_monthly_limit_usd between 1 and 10000 and ai_monthly_limit_usd = trunc(ai_monthly_limit_usd)));

-- What ai_spend holds for the current UTC calendar month (0 when nothing), by the database clock.
create function public.ai_spend_month() returns numeric
language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(sum(cost_usd), 0)::numeric from ai_spend
  where at >= (date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')
$$;

revoke all on function public.ai_spend_month() from public, anon, authenticated;
grant execute on function public.ai_spend_month() to service_role;
