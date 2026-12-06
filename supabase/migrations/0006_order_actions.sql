-- Task 8: the client's approve / decline on the order page, as atomic claims (row lock + guarded update + event row).
-- The edge functions never read-then-write: each step is one of these functions or set_payment_state (0005).

-- Human order numbers start at 1001 (controller ruling).
alter sequence public.orders_number_seq start with 1001 restart with 1001;

-- Transitional payment states: 'capturing' while order-approve's capture is in flight (or its outcome is unknown),
-- 'releasing' after a decline until the hold PaymentIntent is cancelled. amount_capturable_updated ignores both;
-- payment_intent.canceled finishes releasing -> released on a declined order and ends capturing as hold_expired (a
-- cancelled intent was never captured); payment_intent.succeeded finishes capturing -> captured.
alter table public.orders drop constraint orders_payment_state_check;
alter table public.orders add constraint orders_payment_state_check check (payment_state in
  ('fee_paid','hold_pending','held','hold_failed','capturing','captured','releasing','released','hold_expired'));

-- order-approve step 1. Locks the order and returns one row (outcome, intent, attempt):
--   'claimed'         stage 'brief', payment_state 'held', a hold intent and an unexpired hold: now 'capturing',
--                     with a capture_started event. Also a 'capturing' claim whose last capture_started is older than
--                     5 minutes (the claimant crashed or the outcome was unknown) is taken over.
--                     intent = the hold PaymentIntent locked here; attempt = the capture_started event id, so every
--                     claim (and takeover) gets its own Stripe Idempotency-Key capture-<intent>-<attempt>.
--   'in_progress'     another approve is capturing right now;
--   'wrong_stage'     stage is not 'brief' (already approved, declined, not yet briefed);
--   'hold_not_active' no active hold to capture (hold_failed, hold_expired, released, past hold_expires_at ...);
--   'not_found'.
create function public.claim_approve(p_order uuid) returns table(outcome text, intent text, attempt bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_attempt bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'not_found'::text, null::text, null::bigint; return; end if;
  if o.stage <> 'brief' then return query select 'wrong_stage'::text, null::text, null::bigint; return; end if;
  if o.payment_state = 'capturing' then
    if exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'capture_started'
               and e.at > now() - interval '5 minutes') then
      return query select 'in_progress'::text, null::text, null::bigint; return;
    end if;
  elsif o.payment_state is distinct from 'held' or o.hold_intent is null
        or (o.hold_expires_at is not null and o.hold_expires_at <= now()) then
    return query select 'hold_not_active'::text, null::text, null::bigint; return;
  end if;
  update orders set payment_state = 'capturing' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'capture_started', jsonb_build_object('from', o.payment_state, 'to', 'capturing'))
  returning id into v_attempt;
  return query select 'claimed'::text, o.hold_intent, v_attempt;
end $$;

-- Finishes an approval once Stripe captured the hold: stage brief + payment_state capturing (order-approve) or held
-- (payment_intent.succeeded for a capture whose answer was lost and the order reverted) -> stage 'approved',
-- payment_state 'captured', approved_at, `approved` event. From 'held' only when the client started an approval
-- (a capture_started event exists): a capture made elsewhere (e.g. the Stripe dashboard) is not the client's approval,
-- so the caller alerts the owner instead. False (nothing written) from any other state.
create function public.complete_approve(p_order uuid, p_detail jsonb) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'brief' or o.payment_state is null or o.payment_state not in ('capturing', 'held') then
    return false;
  end if;
  if o.payment_state = 'held' and not exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'capture_started') then
    return false;
  end if;
  update orders set stage = 'approved', payment_state = 'captured', approved_at = now() where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'approved', coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('from', o.payment_state, 'to', 'captured'));
  return true;
end $$;
-- A capture that Stripe answered with a known, not-succeeded status is reverted with
-- set_payment_state(order, '{capturing}', 'held' | 'hold_expired', 'capture_failed', ...), which leaves the stage 'brief'.
-- An unknown outcome leaves the order 'capturing' (no decline possible) until a takeover or a webhook settles it:
-- payment_intent.succeeded completes it, payment_intent.canceled (never captured) moves it to 'hold_expired'.

-- order-decline step 1, BEFORE the hold is cancelled. Locks the order. Returns one row (new_state, intent, attempt),
-- or no row when nothing was claimed (not 'brief', or an approval is capturing):
--   from stage 'brief': stage -> 'declined', payment_state ->
--     'releasing'    there is a hold intent that may still hold money (fee_paid, hold_pending, held, hold_failed);
--     'hold_expired' the hold already expired (kept as is);
--     'released'     nothing to cancel;
--   with an order_declined event;
--   already 'declined' + 'releasing' (an earlier cancel failed): a retry, with a release_retry event.
-- intent is the hold PaymentIntent locked here; attempt is the event id, so every try gets its own Stripe
-- Idempotency-Key cancel-<intent>-<attempt>.
create function public.claim_decline(p_order uuid) returns table(new_state text, intent text, attempt bigint)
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
  values (p_order, 'order_declined', jsonb_build_object('from_stage', 'brief', 'from', o.payment_state, 'to', v_to))
  returning id into v_attempt;
  return query select v_to, case when v_to = 'releasing' then o.hold_intent end, v_attempt;
end $$;

revoke all on function public.claim_approve(uuid), public.complete_approve(uuid, jsonb), public.claim_decline(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_approve(uuid), public.complete_approve(uuid, jsonb), public.claim_decline(uuid)
  to service_role;
