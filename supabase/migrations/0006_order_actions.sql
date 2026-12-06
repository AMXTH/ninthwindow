-- Task 8: the client's approve / decline on the order page, as atomic claims (row lock + guarded update + event row).
-- The edge functions never read-then-write: each step is one of these functions or set_payment_state (0005).

-- Transitional payment states: 'capturing' while order-approve's capture is in flight, 'releasing' after a decline
-- until the hold PaymentIntent is cancelled. The Stripe webhook ignores both (payment_intent.canceled finishes
-- releasing -> released on a declined order).
alter table public.orders drop constraint orders_payment_state_check;
alter table public.orders add constraint orders_payment_state_check check (payment_state in
  ('fee_paid','hold_pending','held','hold_failed','capturing','captured','releasing','released','hold_expired'));

-- order-approve step 1. Locks the order and returns:
--   'claimed'         stage 'brief', payment_state 'held', a hold intent and an unexpired hold: now 'capturing',
--                     with a capture_started event. Also a 'capturing' claim whose capture_started is older than
--                     5 minutes (the claimant crashed); the capture is safe to repeat under its Idempotency-Key.
--   'in_progress'     another approve is capturing right now;
--   'wrong_stage'     stage is not 'brief' (already approved, declined, not yet briefed);
--   'hold_not_active' no active hold to capture (hold_failed, hold_expired, released, past hold_expires_at ...);
--   'not_found'.
create function public.claim_approve(p_order uuid) returns text
language plpgsql set search_path = public as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found then return 'not_found'; end if;
  if o.stage <> 'brief' then return 'wrong_stage'; end if;
  if o.payment_state = 'capturing' then
    if exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'capture_started'
               and e.at > now() - interval '5 minutes') then
      return 'in_progress';
    end if;
  elsif o.payment_state is distinct from 'held' or o.hold_intent is null
        or (o.hold_expires_at is not null and o.hold_expires_at <= now()) then
    return 'hold_not_active';
  end if;
  update orders set payment_state = 'capturing' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'capture_started', jsonb_build_object('from', o.payment_state, 'to', 'capturing'));
  return 'claimed';
end $$;

-- order-approve step 3, after Stripe captured: capturing -> captured, stage brief -> approved, approved_at, `approved`
-- event. False (nothing written) unless the order is still brief/capturing.
create function public.complete_approve(p_order uuid, p_detail jsonb) returns boolean
language plpgsql set search_path = public as $$
declare
  v_n int;
begin
  update orders set stage = 'approved', payment_state = 'captured', approved_at = now()
  where id = p_order and stage = 'brief' and payment_state = 'capturing';
  get diagnostics v_n = row_count;
  if v_n = 0 then return false; end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'approved', coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('from', 'capturing', 'to', 'captured'));
  return true;
end $$;
-- A failed capture is reverted with set_payment_state(order, '{capturing}', 'held' | 'hold_expired', 'capture_failed', ...),
-- which leaves the stage at 'brief'.

-- order-decline step 1, BEFORE the hold is cancelled. Locks the order; only from stage 'brief' and not while an
-- approval is capturing. Sets stage 'declined' and payment_state:
--   'releasing'    there is a hold intent that may still hold money (fee_paid, hold_pending, held, hold_failed);
--   'hold_expired' the hold already expired (kept as is);
--   'released'     nothing to cancel.
-- Writes order_declined and returns the new payment_state, or null when nothing was claimed.
create function public.claim_decline(p_order uuid) returns text
language plpgsql set search_path = public as $$
declare
  o orders%rowtype;
  v_to text;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'brief' or coalesce(o.payment_state in ('capturing', 'releasing', 'captured'), false) then
    return null;
  end if;
  v_to := case
    when o.hold_intent is not null and o.payment_state in ('fee_paid', 'hold_pending', 'held', 'hold_failed') then 'releasing'
    when o.payment_state = 'hold_expired' then 'hold_expired'
    else 'released' end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'order_declined', jsonb_build_object('from_stage', 'brief', 'from', o.payment_state, 'to', v_to));
  return v_to;
end $$;

revoke all on function public.claim_approve(uuid), public.complete_approve(uuid, jsonb), public.claim_decline(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_approve(uuid), public.complete_approve(uuid, jsonb), public.claim_decline(uuid)
  to service_role;
