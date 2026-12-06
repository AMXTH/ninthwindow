-- Task 11: the order carries the client's answers (including answers.ref_links, their link references), and a
-- reference photo can really be removed from a draft.

alter table public.orders add column answers jsonb;

-- Same as 0005 except that the insert also copies drafts.answers into orders.answers.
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
                       answers)
    values (p_session_id, p_draft, p_token_hash, p_email, p_first_name, p_plan, p_tier, p_fee, p_total, p_hold,
            'fee_paid', p_customer, p_fee_intent, p_payment_method, d.summary, coalesce(d.uploads, '[]'::jsonb), d.source,
            coalesce(d.answers, '{}'::jsonb))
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

-- grants are kept by create or replace; restated so this file reads on its own
revoke all on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_order_from_checkout(text, text, uuid, text, text, int, int, int, text, text, text, text, text, text)
  to service_role;

-- Atomically removes one reference photo path from a draft's server-owned uploads list. Only a path that is in that
-- draft's list AND lies under drafts/<draftId>/ is removed. Returns true when it was removed. The edge function
-- (upload-remove) deletes the storage object afterwards.
create function public.remove_upload(p_draft uuid, p_path text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  d drafts%rowtype;
  kept jsonb;
begin
  if p_path is null or left(p_path, length('drafts/' || p_draft || '/')) <> 'drafts/' || p_draft || '/' then
    return false;
  end if;
  select * into d from drafts where id = p_draft for update;
  if not found or jsonb_typeof(d.uploads) is distinct from 'array' then return false; end if;
  select coalesce(jsonb_agg(e order by n), '[]'::jsonb) into kept
    from jsonb_array_elements(d.uploads) with ordinality as t(e, n)
    where e->>'path' is distinct from p_path;
  if jsonb_array_length(kept) = jsonb_array_length(d.uploads) then return false; end if;
  update drafts set uploads = kept, updated_at = now() where id = p_draft;
  return true;
end $$;
revoke all on function public.remove_upload(uuid, text) from public, anon, authenticated;
grant execute on function public.remove_upload(uuid, text) to service_role;
