-- Plan 4a final fix: the brief auto-send starts at deploy, never for drafts that were ready before it.
--
-- 1. settings.brief_auto_since (timestamptz, not null, default now()): the moment this migration was applied. The
--    existing settings row takes that moment too.
-- 2. brief_auto_due() as 0031, and it now lists only drafts whose finished_at is at or after settings.brief_auto_since.
--    Without this, every paid order still waiting for its first brief with a draft finished more than 3 hours before
--    the deploy was auto-sent within 10 minutes of it. Those briefs are sent by hand (docs/setup-studio.md, Plan 4a).
--    Same signature, outcomes and grants.

-- 1
alter table public.settings add column brief_auto_since timestamptz not null default now();

-- 2
create or replace function public.brief_auto_due()
returns table(order_id uuid, number int, plan text, draft_id bigint, finished_at timestamptz, due_at timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan, d.id, d.finished_at, d.finished_at + make_interval(hours => s.brief_auto_hours)
    from orders o
    join settings s on s.id = 1
    join lateral (select x.* from brief_drafts x where x.order_id = o.id order by x.n desc limit 1) d on true
    where o.stage = 'submitted'
      and o.payment_state in ('held', 'hold_failed', 'hold_expired')
      and d.status = 'ready' and d.finished_at is not null
      and d.finished_at >= s.brief_auto_since
      and not exists (select 1 from briefs b where b.order_id = o.id and b.created_at >= d.created_at)
      and not (o.add_preview and o.sketch_url is null and o.preview_refund is null)
      and d.finished_at + make_interval(hours => s.brief_auto_hours) - interval '2 hours' <= now()
    order by d.finished_at + make_interval(hours => s.brief_auto_hours), o.number;
end $$;

revoke all on function public.brief_auto_due() from public, anon, authenticated;
grant execute on function public.brief_auto_due() to service_role;
