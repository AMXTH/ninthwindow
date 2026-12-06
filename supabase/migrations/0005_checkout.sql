-- Task 7: order creation from a paid Checkout Session, in one transaction.
alter table public.orders
  add column stripe_session_id text unique,
  add column stripe_payment_method text,
  add constraint orders_plan_check check (plan in ('starter','two_weeks','thirty_days')),
  add constraint orders_tier_check check (tier in ('founding','standard')),
  add constraint orders_amounts_check check (fee_cents >= 0 and hold_cents > 0 and total_cents = fee_cents + hold_cents);
create unique index orders_hold_intent_key on public.orders(hold_intent) where hold_intent is not null;
create index order_events_order_kind on public.order_events(order_id, kind);

-- Set when every step of the event is finished. A row without it means a retry must redo the
-- (idempotent) steps, so a crash after the first commit never swallows the event.
alter table public.stripe_events add column processed_at timestamptz;

-- Creates the order for a paid Checkout Session. In ONE transaction it records the Stripe event id,
-- inserts the order (unique stripe_session_id: a repeat returns the existing order with created=false),
-- claims a paid-order slot, writes order_events (order_created, tier_mismatch, draft_missing) and
-- deletes the draft. The metadata tier (what the client was quoted and charged) is kept; when the
-- claimed count disagrees with it a tier_mismatch event is written for the owner.
create function public.create_order_from_checkout(
  p_event_id text, p_session_id text, p_draft uuid, p_plan text, p_tier text,
  p_fee int, p_total int, p_hold int, p_email text, p_first_name text, p_token_hash text,
  p_customer text, p_fee_intent text, p_payment_method text)
returns table(order_id uuid, created boolean)
language plpgsql set search_path = public as $$
#variable_conflict use_column
declare
  v_id uuid;
  d drafts%rowtype;
  v_has_draft boolean;
  v_count int;
  v_limit int;
  v_expected text;
begin
  insert into stripe_events(id, type) values (p_event_id, 'checkout.session.completed') on conflict (id) do nothing;

  select o.id into v_id from orders o where o.stripe_session_id = p_session_id;
  if v_id is not null then
    return query select v_id, false;
    return;
  end if;

  select * into d from drafts where id = p_draft for update;
  v_has_draft := found;

  insert into orders(stripe_session_id, token_hash, client_email, first_name, plan, tier, fee_cents, total_cents, hold_cents,
                     payment_state, stripe_customer, fee_intent, stripe_payment_method, summary, uploads, source)
  values (p_session_id, p_token_hash, p_email, p_first_name, p_plan, p_tier, p_fee, p_total, p_hold,
          'fee_paid', p_customer, p_fee_intent, p_payment_method,
          case when v_has_draft then d.summary end,
          case when v_has_draft then d.uploads else '[]'::jsonb end,
          case when v_has_draft then d.source end)
  on conflict (stripe_session_id) do nothing
  returning id into v_id;

  if v_id is null then -- a concurrent delivery won the insert
    select o.id into v_id from orders o where o.stripe_session_id = p_session_id;
    return query select v_id, false;
    return;
  end if;

  v_count := claim_paid_order();
  select founding_limit into v_limit from settings where id = 1;
  v_expected := case when v_count <= v_limit then 'founding' else 'standard' end;

  insert into order_events(order_id, kind, detail) values (v_id, 'order_created', jsonb_build_object(
    'payment_state', 'fee_paid', 'plan', p_plan, 'tier', p_tier, 'fee_cents', p_fee, 'hold_cents', p_hold,
    'paid_orders_count', v_count, 'stripe_event', p_event_id));
  if v_expected <> p_tier then
    insert into order_events(order_id, kind, detail) values (v_id, 'tier_mismatch', jsonb_build_object(
      'charged_tier', p_tier, 'count_tier', v_expected, 'paid_orders_count', v_count, 'founding_limit', v_limit));
  end if;
  if v_has_draft then
    delete from drafts where id = p_draft;
  else
    insert into order_events(order_id, kind, detail) values (v_id, 'draft_missing', jsonb_build_object('draft_id', p_draft));
  end if;

  return query select v_id, true;
end $$;

-- Guarded payment_state transition plus its order_events row, atomically. Returns false (and writes
-- nothing) when the order's current state is not in p_from, so repeated webhook steps are no-ops.
create function public.set_payment_state(
  p_order uuid, p_from text[], p_to text, p_kind text, p_detail jsonb,
  p_hold_intent text default null, p_hold_expires_at timestamptz default null)
returns boolean
language plpgsql set search_path = public as $$
declare
  v_from text;
begin
  select payment_state into v_from from orders where id = p_order for update;
  if v_from is null or not (v_from = any(p_from)) then return false; end if;
  update orders set payment_state = p_to,
    hold_intent = coalesce(p_hold_intent, hold_intent),
    hold_expires_at = coalesce(p_hold_expires_at, hold_expires_at)
  where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, p_kind, coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('from', v_from, 'to', p_to));
  return true;
end $$;

revoke all on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.set_payment_state(uuid, text[], text, text, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  to service_role;
grant execute on function public.set_payment_state(uuid, text[], text, text, jsonb, text, timestamptz) to service_role;
