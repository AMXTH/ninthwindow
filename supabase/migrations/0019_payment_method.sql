-- Plan 2 task 14: a client who finishes a failed hold with another card (Stripe.js, then amount_capturable_updated) has
-- a new saved payment method. set_payment_state gains p_payment_method so the webhook can keep orders.stripe_payment_method
-- current (a later hold-confirm or second chance then uses the card the client last confirmed, not a stale one).
-- Same guard and the same order_events row as before; a null leaves the stored method alone.
drop function public.set_payment_state(uuid, text[], text, text, jsonb, text, timestamptz);

create function public.set_payment_state(
  p_order uuid, p_from text[], p_to text, p_kind text, p_detail jsonb,
  p_hold_intent text default null, p_hold_expires_at timestamptz default null, p_payment_method text default null)
returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_from text;
begin
  select payment_state into v_from from orders where id = p_order for update;
  if v_from is null or not (v_from = any(p_from)) then return false; end if;
  update orders set payment_state = p_to,
    hold_intent = coalesce(p_hold_intent, hold_intent),
    hold_expires_at = coalesce(p_hold_expires_at, hold_expires_at),
    stripe_payment_method = coalesce(p_payment_method, stripe_payment_method)
  where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, p_kind, coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('from', v_from, 'to', p_to));
  return true;
end $$;

revoke all on function public.set_payment_state(uuid, text[], text, text, jsonb, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.set_payment_state(uuid, text[], text, text, jsonb, text, timestamptz, text) to service_role;
