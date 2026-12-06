-- Task 7: order creation from a paid Checkout Session, in one transaction.
alter table public.orders
  add column stripe_session_id text unique,
  add column stripe_payment_method text,
  -- No FK: the draft is deleted when the order is created, the id stays to catch a second payment for it.
  add column draft_id uuid unique,
  add constraint orders_plan_check check (plan in ('starter','two_weeks','thirty_days')),
  add constraint orders_tier_check check (tier in ('founding','standard')),
  add constraint orders_amounts_check check (fee_cents >= 0 and hold_cents > 0 and total_cents = fee_cents + hold_cents);
create unique index orders_hold_intent_key on public.orders(hold_intent) where hold_intent is not null;
create index order_events_order_kind on public.order_events(order_id, kind);
-- At most one email_* claim per order and kind (see claim_order_email).
create unique index order_events_email_once on public.order_events(order_id, kind) where kind like 'email\_%';

-- Set when every step of the event is finished. A row without it means a retry must redo the
-- (idempotent) steps, so a crash after the first commit never swallows the event.
alter table public.stripe_events add column processed_at timestamptz;

-- Creates the order for a paid Checkout Session. In ONE transaction it records the Stripe event id and then:
--   * outcome 'existing'  - an order for this session exists: returned with created=false (retries, repeat events);
--   * outcome 'duplicate' - an order for this DRAFT exists under another session (the client paid twice):
--                           no new order, no claim; one duplicate_payment event on the existing order for a manual refund;
--   * outcome 'rejected'  - no draft and no order (draft deleted before payment): no order, no claim; one
--                           checkout_rejected event (order_id null) for a manual refund;
--   * outcome 'created'   - inserts the order, claims a paid-order slot, writes order_created (+ tier_mismatch when
--                           the claimed count disagrees with the charged tier, which is kept) and deletes the draft.
create function public.create_order_from_checkout(
  p_event_id text, p_session_id text, p_draft uuid, p_plan text, p_tier text,
  p_fee int, p_total int, p_hold int, p_email text, p_first_name text, p_token_hash text,
  p_customer text, p_fee_intent text, p_payment_method text)
returns table(order_id uuid, created boolean, outcome text)
language plpgsql set search_path = public as $$
#variable_conflict use_column
declare
  v_id uuid;
  d drafts%rowtype;
  v_count int;
  v_limit int;
  v_expected text;
begin
  insert into stripe_events(id, type) values (p_event_id, 'checkout.session.completed') on conflict (id) do nothing;

  for attempt in 1 .. 2 loop
    select o.id into v_id from orders o where o.stripe_session_id = p_session_id;
    if v_id is not null then
      return query select v_id, false, 'existing'::text;
      return;
    end if;

    -- Serialises payments for one draft: a concurrent second session waits here, then sees the first order.
    perform 1 from drafts where id = p_draft for update;

    select o.id into v_id from orders o where o.draft_id = p_draft;
    if v_id is not null then
      if not exists (select 1 from order_events e where e.order_id = v_id and e.kind = 'duplicate_payment'
                     and e.detail->>'session' = p_session_id) then
        insert into order_events(order_id, kind, detail) values (v_id, 'duplicate_payment', jsonb_build_object(
          'session', p_session_id, 'fee_intent', p_fee_intent, 'fee_cents', p_fee, 'stripe_event', p_event_id));
      end if;
      return query select v_id, false, 'duplicate'::text;
      return;
    end if;

    select * into d from drafts where id = p_draft;
    if not found then
      if not exists (select 1 from order_events e where e.order_id is null and e.kind = 'checkout_rejected'
                     and e.detail->>'session' = p_session_id) then
        insert into order_events(order_id, kind, detail) values (null, 'checkout_rejected', jsonb_build_object(
          'session', p_session_id, 'reason', 'draft_missing', 'draft_id', p_draft, 'fee_intent', p_fee_intent,
          'stripe_event', p_event_id));
      end if;
      return query select null::uuid, false, 'rejected'::text;
      return;
    end if;

    insert into orders(stripe_session_id, draft_id, token_hash, client_email, first_name, plan, tier, fee_cents, total_cents,
                       hold_cents, payment_state, stripe_customer, fee_intent, stripe_payment_method, summary, uploads, source)
    values (p_session_id, p_draft, p_token_hash, p_email, p_first_name, p_plan, p_tier, p_fee, p_total, p_hold,
            'fee_paid', p_customer, p_fee_intent, p_payment_method, d.summary, coalesce(d.uploads, '[]'::jsonb), d.source)
    on conflict do nothing
    returning id into v_id;
    exit when v_id is not null;
    -- lost a race on stripe_session_id or draft_id: loop once more to classify it
  end loop;
  if v_id is null then raise exception 'order_conflict'; end if;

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
  delete from drafts where id = p_draft;

  return query select v_id, true, 'created'::text;
end $$;

-- Claims the right to send one email (kind email_*) for an order: true only for the first caller.
-- The webhook claims, sends, and releases the claim if the send fails, so concurrent deliveries cannot both send.
create function public.claim_order_email(p_order uuid, p_kind text) returns boolean
language plpgsql set search_path = public as $$
declare
  v_n int;
begin
  if p_kind not like 'email\_%' then raise exception 'not_an_email_kind'; end if;
  insert into order_events(order_id, kind, detail) values (p_order, p_kind, '{}'::jsonb)
  on conflict (order_id, kind) where kind like 'email\_%' do nothing;
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

create function public.release_order_email(p_order uuid, p_kind text) returns void
language sql set search_path = public as $$
  delete from order_events where order_id = p_order and kind = p_kind and kind like 'email\_%';
$$;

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
revoke all on function public.claim_order_email(uuid, text), public.release_order_email(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_order_email(uuid, text), public.release_order_email(uuid, text) to service_role;
grant execute on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  to service_role;
grant execute on function public.set_payment_state(uuid, text[], text, text, jsonb, text, timestamptz) to service_role;
