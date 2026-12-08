-- Plan 2, task 7: optional order-update texts. The client may give a mobile number and consent at checkout; both ride
-- on the draft and are copied onto the order. Nothing is sent until the owner turns settings.sms_enabled on.
--
-- 1. phone, sms_consent_at, sms_consent_version on drafts and orders; sms_opted_out_at on orders.
-- 2. create_order_from_checkout copies the three draft columns onto the order (otherwise the same as 0008).
-- 3. mark_sms_opted_out: the client replied STOP (Twilio error 21610); recorded once, with an order event.

alter table public.drafts
  add column phone text,
  add column sms_consent_at timestamptz,
  add column sms_consent_version text;
alter table public.orders
  add column phone text,
  add column sms_consent_at timestamptz,
  add column sms_consent_version text,
  add column sms_opted_out_at timestamptz;

create or replace function public.create_order_from_checkout(
  p_event_id text, p_session_id text, p_draft uuid, p_plan text, p_tier text,
  p_fee int, p_total int, p_hold int, p_email text, p_first_name text, p_token_hash text,
  p_customer text, p_fee_intent text, p_payment_method text)
returns table(order_id uuid, created boolean, outcome text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_id uuid;
  d drafts%rowtype;
  v_count int;
  v_limit int;
  v_expected text;
  v_session text;
begin
  insert into stripe_events(id, type) values (p_event_id, 'checkout.session.completed') on conflict (id) do nothing;

  for attempt in 1 .. 2 loop
    -- Lock first: serialises every delivery for one draft. A concurrent delivery waits here and, once the first
    -- commits, its statements below see that order (read committed), so the same session is 'existing', not 'duplicate'.
    perform 1 from drafts where id = p_draft for update;

    select o.id into v_id from orders o where o.stripe_session_id = p_session_id;
    if v_id is not null then
      return query select v_id, false, 'existing'::text;
      return;
    end if;

    select o.id, o.stripe_session_id into v_id, v_session from orders o where o.draft_id = p_draft;
    if v_id is not null and v_session = p_session_id then
      return query select v_id, false, 'existing'::text;
      return;
    end if;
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
                       hold_cents, payment_state, stripe_customer, fee_intent, stripe_payment_method, summary, uploads, source,
                       answers, phone, sms_consent_at, sms_consent_version)
    values (p_session_id, p_draft, p_token_hash, p_email, p_first_name, p_plan, p_tier, p_fee, p_total, p_hold,
            'fee_paid', p_customer, p_fee_intent, p_payment_method, d.summary, coalesce(d.uploads, '[]'::jsonb), d.source,
            coalesce(d.answers, '{}'::jsonb), d.phone, d.sms_consent_at, d.sms_consent_version)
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

revoke all on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  to service_role;

-- Records that the client opted out. True the first time; false when already opted out or unknown. No phone in the event.
create function public.mark_sms_opted_out(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update orders set sms_opted_out_at = now() where id = p_order and sms_opted_out_at is null;
  if not found then return false; end if;
  insert into order_events(order_id, kind, detail) values (p_order, 'sms_opt_out_recorded', '{}'::jsonb);
  return true;
end $$;
revoke all on function public.mark_sms_opted_out(uuid) from public, anon, authenticated;
grant execute on function public.mark_sms_opted_out(uuid) to service_role;
