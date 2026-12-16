-- Owner, 2026-12-16: the first brief auto-send reminder comes 1 hour before (was 2 hours); the 30-minute one stays.
-- brief_auto_due() (as 0035) now lists an order from 1 hour before its auto-send, so the 10-minute job rings
-- brief_auto_soon:1h:<draft> at due - 1 h. Signature, security and grants unchanged.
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
      and d.finished_at + make_interval(hours => s.brief_auto_hours) - interval '1 hour' <= now()
    order by d.finished_at + make_interval(hours => s.brief_auto_hours), o.number;
end $$;
revoke all on function public.brief_auto_due() from public, anon, authenticated;
grant execute on function public.brief_auto_due() to service_role;
