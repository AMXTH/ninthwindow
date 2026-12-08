-- Plan 2, final review fixes (I-2, I-4).
--
-- 1. I-4: holds_ending_soon.final is true only when the client has used all 3 brief changes (spec §12): the
--    hold-ending alert says "final brief, not approved" for those orders only, not for every order at stage brief.
-- 2. I-2: stuck alerts repeat once a UTC day until the order is no longer stuck or the owner taps Done (spec §12).
--    alertable_events now returns repeat_of, and for the daily stuck kinds (stuck_fee_paid, stuck_order_email,
--    stuck_hold_orphaned) lists an event only when
--      - the owner has not dismissed (Done) an alert raised from an event of the same order and kind,
--      - no newer event of the same order and kind stands for it, and
--      - it has not been repeated already (owner_alert_repeated with detail.event = its id).
--    repeat_of is the order's open alert for that kind raised from an earlier event (null when the event has its
--    own alert, or there is none): the hourly job sends that alert again instead of adding a second row.
--    The other kinds are listed as before (one alert per event).
-- 3. repeat_owner_alert(p_alert, p_event): marks an open alert unsent (attempts back to 0) and records
--    owner_alert_repeated { alert, event }; returns the alert, or nothing when it is dismissed or unknown, or that event
--    was already repeated.
-- Read functions are stable; all are security invoker, search_path public, pg_temp, service_role only.

create or replace function public.holds_ending_soon() returns table(id uuid, number int, plan text, hold_expires_at timestamptz, final boolean)
language sql stable security invoker set search_path = public, pg_temp as $$
  select o.id, o.number, o.plan, o.hold_expires_at, o.stage = 'brief' and o.brief_changes >= 3
  from orders o
  where o.payment_state = 'held' and o.stage in ('submitted', 'brief')
    and o.hold_expires_at > now() and o.hold_expires_at <= now() + interval '24 hours'
  order by o.number
$$;

-- The return type changes (repeat_of), so the function is dropped and made again, with its grants.
drop function public.alertable_events(timestamptz);

create function public.alertable_events(p_since timestamptz)
returns table(event_id bigint, order_id uuid, number int, plan text, kind text, repeat_of bigint)
language sql stable security invoker set search_path = public, pg_temp as $$
  with daily_alerts as (
    -- alerts raised from a daily stuck event (dedupe key event:<id>), with that event's order and kind
    select a.id, a.dismissed_at, s.id as event_id, s.order_id, s.kind
    from owner_alerts a
    join order_events s on s.id = case when a.dedupe_key ~ '^event:[0-9]{1,18}$' then substr(a.dedupe_key, 7)::bigint end
    where s.kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned')
  )
  select e.id, e.order_id, o.number, o.plan, e.kind,
    case when e.kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned')
              and not exists (select 1 from daily_alerts d where d.event_id = e.id)
         then (select max(d.id) from daily_alerts d where d.order_id = e.order_id and d.kind = e.kind and d.dismissed_at is null)
    end
  from order_events e left join orders o on o.id = e.order_id
  where e.at >= p_since
    and e.kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned', 'checkout_rejected', 'duplicate_payment',
                   'release_failed', 'release_failed_captured', 'capture_unexpected', 'hold_needs_owner')
    and not (e.kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned') and (
      exists (select 1 from daily_alerts d where d.order_id = e.order_id and d.kind = e.kind and d.dismissed_at is not null)
      or exists (select 1 from order_events n where n.order_id = e.order_id and n.kind = e.kind and n.at > e.at)
      or exists (select 1 from order_events r where r.order_id = e.order_id and r.kind = 'owner_alert_repeated'
                 and r.detail->>'event' = e.id::text)))
  order by e.id
$$;

create function public.repeat_owner_alert(p_alert bigint, p_event bigint) returns setof public.owner_alerts
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_order uuid;
begin
  select a.order_id into v_order from owner_alerts a where a.id = p_alert and a.dismissed_at is null for update;
  if not found then return; end if;
  if exists (select 1 from order_events e where e.order_id is not distinct from v_order and e.kind = 'owner_alert_repeated'
             and e.detail->>'event' = p_event::text) then
    return;
  end if;
  insert into order_events(order_id, kind, detail)
  values (v_order, 'owner_alert_repeated', jsonb_build_object('alert', p_alert, 'event', p_event));
  return query update owner_alerts set sent_at = null, send_attempts = 0 where id = p_alert returning *;
end $$;

revoke all on function public.alertable_events(timestamptz), public.repeat_owner_alert(bigint, bigint) from public, anon, authenticated;
grant execute on function public.alertable_events(timestamptz), public.repeat_owner_alert(bigint, bigint) to service_role;
