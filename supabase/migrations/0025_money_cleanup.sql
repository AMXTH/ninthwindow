-- Plan 3a-2 Task 7: test orders, Cancel and refund, Delete test order, and the studio clean-ups queue (Plan 3 design §7,
-- 3a-2 design §8 "Cloudflare clean-up stays in GitHub"). Every order change locks the order row (`for update`) and
-- writes order_events, as 0021 and 0023 do.

-- orders.test: a Stripe test-mode order (the webhook records `not livemode` from now on; older orders stay false and
-- the owner clears old test orders in SQL). payment_state gains 'refunding' (Cancel and refund in flight) and
-- 'refunded'.
alter table public.orders add column test boolean not null default false;
alter table public.orders drop constraint orders_payment_state_check;
alter table public.orders add constraint orders_payment_state_check check (payment_state in
  ('fee_paid','held','hold_failed','capturing','captured','releasing','released','hold_expired','refunding','refunded'));

-- The Cloudflare projects to remove, by the studio `cleanup` job (GitHub). No order FK: the order may be gone (a
-- deleted test order). One row per slug; queueing a slug again re-opens a finished row.
create table public.studio_cleanups (
  id bigserial primary key,
  slug text not null unique check (slug ~ '^nw-[a-z]{10}$'),
  reason text not null check (reason in ('deleted', 'refunded', 'expired')),
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  tried_at timestamptz
);
alter table public.studio_cleanups enable row level security;
-- no policies: only service_role reads or writes studio_cleanups.
revoke all on public.studio_cleanups from anon, authenticated;
revoke all on sequence public.studio_cleanups_id_seq from anon, authenticated;

-- Queues a slug for clean-up (internal; callers hold the order lock where there is an order). A pending or running row
-- is left as it is; a done or failed one is queued again with the new reason and its tries reset.
create function public.queue_cleanup(p_slug text, p_reason text) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  insert into studio_cleanups(slug, reason) values (p_slug, p_reason)
  on conflict (slug) do update set reason = excluded.reason, status = 'pending', attempts = 0, tried_at = null, created_at = now()
    where studio_cleanups.status in ('done', 'failed');
end $$;

-- The webhook's checkout.session.completed with livemode false: the order is a Stripe test order. True when it was
-- marked now; false when it already was, or the order is unknown.
create function public.mark_test_order(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  perform 1 from orders where id = p_order for update;
  update orders set test = true where id = p_order and not test;
  if not found then return false; end if;
  insert into order_events(order_id, kind, detail) values (p_order, 'test_order', '{}'::jsonb);
  return true;
end $$;

-- Cancel and refund, step 1, BEFORE Stripe refunds (the owner only; for an app that can't be built). One row
-- (outcome, hold_intent, fee_intent, attempt):
--   'busy'        any build is open on the order (Stop it first; checked first, so a building order answers busy);
--   'wrong_stage' unknown order, or not approved/testing, or already delivered once (delivered_at);
--   'not_paid'    payment_state is not captured (nothing to refund);
--   'claimed'     captured -> refunding, with a refund_started event; or already refunding (an earlier try did not
--                 finish), with a refund_retry event. The intents are for the Stripe refunds (the fee only when the
--                 owner ticks "refund the brief fee too"). attempt is this try's number (the order's refund_started and
--                 refund_retry events, this one included: 1, 2, ...), for a fresh Stripe idempotency key per try; null
--                 on a refusal.
-- A Stripe failure leaves the order 'refunding' and the edge function raises refund_needed; the owner retries (claim
-- answers 'claimed' again, with refund_retry). While refunding, start_build answers 'busy' for every kind.
create function public.claim_cancel_refund(p_order uuid) returns table(outcome text, hold_intent text, fee_intent text, attempt int)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'wrong_stage'::text, null::text, null::text, null::int; return; end if;
  if exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return query select 'busy'::text, null::text, null::text, null::int; return;
  end if;
  if o.stage not in ('approved', 'testing') or o.delivered_at is not null then
    return query select 'wrong_stage'::text, null::text, null::text, null::int; return;
  end if;
  if o.payment_state = 'captured' then
    update orders set payment_state = 'refunding' where id = p_order;
    insert into order_events(order_id, kind, detail)
    values (p_order, 'refund_started', jsonb_build_object('from', 'captured', 'to', 'refunding'));
  elsif o.payment_state = 'refunding' then
    insert into order_events(order_id, kind, detail) values (p_order, 'refund_retry', '{}'::jsonb);
  else
    return query select 'not_paid'::text, null::text, null::text, null::int; return;
  end if;
  return query select 'claimed'::text, o.hold_intent, o.fee_intent,
    (select count(*)::int from order_events e where e.order_id = p_order and e.kind in ('refund_started', 'refund_retry'));
end $$;

-- Cancel and refund, step 2, once Stripe refunded: stage 'declined', payment_state 'refunded', a cancel_refund event
-- {fee_too}, and the app's slug (if a build ever ran) queued for clean-up ('refunded'). A build started while the refund
-- was in flight is stopped (start_build refuses a refunding order, so this is only a safety net): its report is then
-- dropped by finish_build. False unless the order is refunding, at stage approved or testing, with delivered_at null;
-- a refusal for the stage or delivery writes a cancel_refund_refused event (the order is left refunding, for the owner).
create function public.complete_cancel_refund(p_order uuid, p_fee_too boolean) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_build bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.payment_state is distinct from 'refunding' then return false; end if;
  if o.stage not in ('approved', 'testing') or o.delivered_at is not null then
    insert into order_events(order_id, kind, detail)
    values (p_order, 'cancel_refund_refused', jsonb_build_object('stage', o.stage, 'delivered', o.delivered_at is not null));
    return false;
  end if;
  for v_build in
    update builds set status = 'stopped', finished_at = now()
    where order_id = p_order and status in ('starting', 'running') returning id
  loop
    insert into order_events(order_id, kind, detail)
    values (p_order, 'build_stopped', jsonb_build_object('build', v_build, 'reason', 'cancel_refund'));
  end loop;
  update orders set stage = 'declined', payment_state = 'refunded' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'cancel_refund', jsonb_build_object('fee_too', coalesce(p_fee_too, false)));
  if o.app_slug is not null then perform queue_cleanup(o.app_slug, 'refunded'); end if;
  return true;
end $$;

-- Dismisses the open alert with this dedupe key (e.g. refund_needed:<order>, the one Cancel and refund raises, leaving
-- the order's other refund_needed alerts, such as event:<n> for a duplicate payment, open), with an
-- owner_alerts_dismissed event when it has an order. False when no open alert has the key.
create function public.dismiss_alert_by_key(p_key text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_id bigint;
  v_order uuid;
begin
  update owner_alerts set dismissed_at = now() where dedupe_key = p_key and dismissed_at is null
  returning id, order_id into v_id, v_order;
  if not found then return false; end if;
  if v_order is not null then
    insert into order_events(order_id, kind, detail) values (v_order, 'owner_alerts_dismissed', jsonb_build_object('count', 1, 'alert', v_id));
  end if;
  return true;
end $$;

-- Delete test order (the owner, typing the order number). One row (outcome, slug):
--   'not_found'; 'not_test' (a live order is never deleted); 'busy' (a build is starting or running: Stop it first, so
--   its deploy cannot land after the clean-up); 'deleted': settings.paid_orders_count lowered by one when
--   the order counted (payment_state not null, as create_order_from_checkout counts it), never below 0; its slug queued
--   for clean-up ('deleted'); the order deleted with everything that cascades from it (events, alerts, briefs, builds,
--   rounds, notes, keys). A test_order_deleted event with no order keeps the record. The caller removes the storage
--   objects (uploads, briefs, note photos, handover zips) before this call.
create function public.delete_test_order(p_order uuid) returns table(outcome text, slug text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_counted boolean;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'not_found'::text, null::text; return; end if;
  if not o.test then return query select 'not_test'::text, null::text; return; end if;
  if exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return query select 'busy'::text, null::text; return;
  end if;
  v_counted := o.payment_state is not null;
  if v_counted then
    update settings set paid_orders_count = greatest(paid_orders_count - 1, 0) where id = 1;
  end if;
  if o.app_slug is not null then perform queue_cleanup(o.app_slug, 'deleted'); end if;
  delete from orders where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (null, 'test_order_deleted', jsonb_build_object('number', o.number, 'slug', o.app_slug, 'counted', v_counted));
  return query select 'deleted'::text, o.app_slug;
end $$;

-- Clean-ups the daily job should dispatch: pending, or failed fewer than 5 times and last tried over an hour ago; a
-- running one last tried over an hour ago (the dispatch died before finish_cleanup) counts as failed.
create function public.cleanups_due()
returns table(id bigint, slug text, reason text, status text, attempts int, created_at timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select c.id, c.slug, c.reason, c.status, c.attempts, c.created_at from studio_cleanups c
    where c.status = 'pending'
       or (c.status in ('failed', 'running') and c.attempts < 5 and c.tried_at < now() - interval '1 hour')
    order by c.id;
end $$;

-- Claims a clean-up before dispatching it: pending, or failed fewer than 5 times, or running fewer than 5 times and
-- last tried over an hour ago (stuck) -> running, one more try, tried now. False otherwise (running recently, done,
-- five tries, unknown).
create function public.claim_cleanup(p_id bigint) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update studio_cleanups set status = 'running', attempts = attempts + 1, tried_at = now()
  where id = p_id and (status = 'pending' or (status = 'failed' and attempts < 5)
    or (status = 'running' and attempts < 5 and tried_at < now() - interval '1 hour'));
  return found;
end $$;

-- Records the dispatch: running -> done (p_ok) or failed. False when the clean-up is not running.
create function public.finish_cleanup(p_id bigint, p_ok boolean) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update studio_cleanups set status = case when p_ok then 'done' else 'failed' end
  where id = p_id and status = 'running';
  return found;
end $$;

revoke all on function public.queue_cleanup(text, text), public.mark_test_order(uuid), public.claim_cancel_refund(uuid),
  public.complete_cancel_refund(uuid, boolean), public.delete_test_order(uuid), public.cleanups_due(),
  public.claim_cleanup(bigint), public.finish_cleanup(bigint, boolean), public.dismiss_alert_by_key(text) from public, anon, authenticated;
grant execute on function public.queue_cleanup(text, text), public.mark_test_order(uuid), public.claim_cancel_refund(uuid),
  public.complete_cancel_refund(uuid, boolean), public.delete_test_order(uuid), public.cleanups_due(),
  public.claim_cleanup(bigint), public.finish_cleanup(bigint, boolean), public.dismiss_alert_by_key(text) to service_role;
