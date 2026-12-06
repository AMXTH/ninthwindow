-- Final review fix wave (I-2, T7, T9).
--
-- 1. flag_stuck_orders(): the daily job's net for orders the webhook could not finish. It writes one owner event per
--    order, reason and UTC day, and returns what it wrote, so the job can email the owner:
--      stuck_fee_paid     the fee is paid but the order is still in fee_paid (no hold) an hour after it was made;
--      stuck_order_email  the order_received email has not been sent an hour after the order was made (a lasting
--                         Resend problem, e.g. a permanent 4xx). Reported for 7 days, beyond Stripe's 3-day retries.
-- 2. The draft grace period goes from 1 day to 4 days, longer than Stripe's 3-day webhook retry window, so a Checkout
--    Session that completed near a draft's expiry still finds its draft (expired_drafts, delete_expired_draft).

create unique index order_events_stuck_daily on public.order_events (order_id, kind, ((timezone('UTC', at))::date))
  where kind in ('stuck_fee_paid', 'stuck_order_email');

create function public.flag_stuck_orders() returns table(number int, reason text)
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  return query
  with candidates as (
    select o.id, o.number, 'fee_paid'::text as reason, 'stuck_fee_paid'::text as kind, o.payment_state, o.created_at
    from orders o
    where o.payment_state = 'fee_paid' and o.created_at < now() - interval '1 hour'
    union all
    select o.id, o.number, 'order_email', 'stuck_order_email', o.payment_state, o.created_at
    from orders o
    where o.client_email is not null
      and o.created_at < now() - interval '1 hour' and o.created_at > now() - interval '7 days'
      and not exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'email_order_received'
                      and e.detail ? 'sent_at')
  ), written as (
    insert into order_events(order_id, kind, detail)
    select c.id, c.kind, jsonb_build_object('payment_state', c.payment_state, 'created_at', c.created_at)
    from candidates c
    on conflict (order_id, kind, ((timezone('UTC', at))::date)) where kind in ('stuck_fee_paid', 'stuck_order_email')
    do nothing
    returning order_id, kind
  )
  select c.number, c.reason from written w join candidates c on c.id = w.order_id and c.kind = w.kind
  order by c.number, c.reason;
end $$;

revoke all on function public.flag_stuck_orders() from public, anon, authenticated;
grant execute on function public.flag_stuck_orders() to service_role;

-- T9: same bodies as 0007 with a 4-day grace. CREATE OR REPLACE keeps the owner and the 0007 grants.
create or replace function public.expired_drafts() returns setof uuid
language sql stable security invoker set search_path = public, pg_temp as $$
  select d.id from drafts d
  where d.expires_at < now() - interval '4 days'
    and not exists (select 1 from orders o where o.draft_id = d.id)
  order by d.expires_at limit 500
$$;

create or replace function public.delete_expired_draft(p_draft uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_n int;
begin
  delete from drafts d where d.id = p_draft and d.expires_at < now() - interval '4 days'
    and not exists (select 1 from orders o where o.draft_id = d.id);
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;
