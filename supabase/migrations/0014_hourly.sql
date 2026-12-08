-- Plan 2, task 3: what the hourly job looks for, and R5.
--
-- 1. briefs_due_soon(p_hours): paid orders still at stage 'submitted' whose brief is due (created_at + brief_hours)
--    within p_hours from now, or is already late.
-- 2. holds_ending_soon(): held orders at stage submitted/brief whose hold ends within 24 hours. `final` is true when
--    the brief has been sent (stage 'brief'): the client has only to approve, and the hold is about to lapse.
-- 3. alertable_events(p_since): order events the owner must hear about, with the order's number and plan.
-- 4. R5: flag_stuck_orders flags 'hold_orphaned' only for events of the last 8 days. Stripe voids an uncaptured
--    authorization after about 7 days, so an older orphaned hold has released itself.
-- All are read-only, security invoker, service_role only.

create function public.briefs_due_soon(p_hours int) returns table(id uuid, number int, plan text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select o.id, o.number, o.plan
  from orders o, settings s
  where s.id = 1
    and o.stage = 'submitted' and o.payment_state is not null
    and o.created_at + make_interval(hours => s.brief_hours) < now() + make_interval(hours => p_hours)
  order by o.number
$$;

create function public.holds_ending_soon() returns table(id uuid, number int, plan text, hold_expires_at timestamptz, final boolean)
language sql stable security invoker set search_path = public, pg_temp as $$
  select o.id, o.number, o.plan, o.hold_expires_at, o.stage = 'brief'
  from orders o
  where o.payment_state = 'held' and o.stage in ('submitted', 'brief')
    and o.hold_expires_at > now() and o.hold_expires_at <= now() + interval '24 hours'
  order by o.number
$$;

create function public.alertable_events(p_since timestamptz)
returns table(event_id bigint, order_id uuid, number int, plan text, kind text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select e.id, e.order_id, o.number, o.plan, e.kind
  from order_events e left join orders o on o.id = e.order_id
  where e.at >= p_since
    and e.kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned', 'checkout_rejected', 'duplicate_payment',
                   'release_failed', 'release_failed_captured', 'capture_unexpected', 'hold_needs_owner')
  order by e.id
$$;

revoke all on function public.briefs_due_soon(int), public.holds_ending_soon(), public.alertable_events(timestamptz)
  from public, anon, authenticated;
grant execute on function public.briefs_due_soon(int), public.holds_ending_soon(), public.alertable_events(timestamptz)
  to service_role;

-- R5. Same body as 0013 except the hold_orphaned branch; create or replace keeps the grants.
create or replace function public.flag_stuck_orders() returns table(number int, reason text)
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
    union all
    select o.id, o.number, 'hold_orphaned', 'stuck_hold_orphaned', o.payment_state, o.created_at
    from orders o
    where exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'hold_orphaned'
                  and e.detail->>'cancelled' = 'false' and e.at > now() - interval '8 days')
  ), written as (
    insert into order_events(order_id, kind, detail)
    select c.id, c.kind, jsonb_build_object('payment_state', c.payment_state, 'created_at', c.created_at)
    from candidates c
    on conflict (order_id, kind, ((timezone('UTC', at))::date))
      where kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned')
    do nothing
    returning order_id, kind
  )
  select c.number, c.reason from written w join candidates c on c.id = w.order_id and c.kind = w.kind
  order by c.number, c.reason;
end $$;
