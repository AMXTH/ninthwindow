-- Plan 2, task 13 (spec §13): one client-confirmed second chance when a card hold lapses, then a brief-only close.
--
-- orders.second_chance_until: the end of the 3-day window to confirm the card again (null until it opens; it opens once).
-- orders.second_chance_used:  the client started the one new hold (hold-confirm made its PaymentIntent).
--
-- 1. open_second_chance(order): stage brief, payment_state hold_expired and the window never opened -> until = now() + 3
--    days, event hold_lapsed_notified; returns until. Null otherwise (so a second hold that also runs out, or a webhook
--    retry, opens nothing).
-- 2. start_second_chance_hold(order, intent): inside the window, unused, still hold_expired at stage brief -> used,
--    hold_intent = the new (unconfirmed) PaymentIntent, payment_state hold_failed, event second_chance_hold. The client's
--    existing Confirm your card flow then finishes it (the webhook moves hold_failed -> held).
-- 3. close_brief_only(order): stage brief, the window passed, payment_state hold_expired or hold_failed -> stage declined,
--    event brief_only. hold_expired stays (no money moves); hold_failed becomes released (the caller cancelled the
--    unconfirmed intent first).
-- 4. lapsed_second_chances(): the orders close_brief_only would close now, including a second hold that also ran out
--    (used, hold_expired, window passed).
-- 5. close_for_client (0017) again, now also writing brief_only when the owner closes an order whose hold ran out
--    (hold_expired), or one whose second-chance hold the client never confirmed (hold_failed with the chance used), so it
--    counts in the brief-only rate. Otherwise unchanged.

alter table public.orders
  add column second_chance_until timestamptz,
  add column second_chance_used boolean not null default false;

create function public.open_second_chance(p_order uuid) returns timestamptz
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_until timestamptz := now() + interval '3 days';
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'brief' or o.payment_state is distinct from 'hold_expired' or o.second_chance_until is not null then
    return null;
  end if;
  update orders set second_chance_until = v_until where id = p_order;
  insert into order_events(order_id, kind, detail) values (p_order, 'hold_lapsed_notified', jsonb_build_object('until', v_until));
  return v_until;
end $$;

create function public.start_second_chance_hold(p_order uuid, p_intent text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  if p_intent is null or p_intent = '' then return false; end if;
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'brief' or o.payment_state is distinct from 'hold_expired' or o.second_chance_used
     or o.second_chance_until is null or now() >= o.second_chance_until then
    return false;
  end if;
  update orders set second_chance_used = true, hold_intent = p_intent, payment_state = 'hold_failed' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'second_chance_hold', jsonb_build_object('intent', p_intent, 'from', o.payment_state, 'to', 'hold_failed'));
  return true;
end $$;

create function public.close_brief_only(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_to text;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'brief' or o.second_chance_until is null or o.second_chance_until >= now()
     or coalesce(o.payment_state not in ('hold_expired', 'hold_failed'), true) then
    return false;
  end if;
  v_to := case when o.payment_state = 'hold_failed' then 'released' else o.payment_state end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'brief_only', jsonb_build_object('via', 'hourly', 'from', o.payment_state, 'to', v_to));
  return true;
end $$;

create function public.lapsed_second_chances() returns table(id uuid, number int, plan text, hold_intent text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select o.id, o.number, o.plan, o.hold_intent from orders o
  where o.stage = 'brief' and o.second_chance_until < now() and o.payment_state in ('hold_expired', 'hold_failed')
  order by o.number
$$;

create or replace function public.close_for_client(p_order uuid) returns table(new_state text, intent text, attempt bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_to text;
  v_attempt bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then return; end if;
  if o.stage = 'declined' and o.payment_state = 'releasing' and o.hold_intent is not null then
    insert into order_events(order_id, kind, detail) values (p_order, 'release_retry', '{}'::jsonb)
    returning id into v_attempt;
    return query select 'releasing'::text, o.hold_intent, v_attempt;
    return;
  end if;
  if o.stage <> 'brief' or coalesce(o.payment_state in ('capturing', 'releasing', 'captured'), false) then
    return;
  end if;
  v_to := case
    when o.hold_intent is not null and o.payment_state in ('fee_paid', 'hold_pending', 'held', 'hold_failed') then 'releasing'
    when o.payment_state = 'hold_expired' then 'hold_expired'
    else 'released' end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'order_closed_by_owner', jsonb_build_object('from_stage', o.stage, 'from', o.payment_state, 'to', v_to))
  returning id into v_attempt;
  if o.payment_state = 'hold_expired' or (o.payment_state = 'hold_failed' and o.second_chance_used) then
    insert into order_events(order_id, kind, detail)
    values (p_order, 'brief_only', jsonb_build_object('via', 'owner', 'from', o.payment_state, 'to', v_to));
  end if;
  return query select v_to, case when v_to = 'releasing' then o.hold_intent end, v_attempt;
end $$;

revoke all on function public.open_second_chance(uuid), public.start_second_chance_hold(uuid, text), public.close_brief_only(uuid),
  public.lapsed_second_chances(), public.close_for_client(uuid) from public, anon, authenticated;
grant execute on function public.open_second_chance(uuid), public.start_second_chance_hold(uuid, text), public.close_brief_only(uuid),
  public.lapsed_second_chances(), public.close_for_client(uuid) to service_role;
