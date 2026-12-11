-- 0028: orders.test (0025) defaults to false, so a Stripe test-mode order made before 0025 was never marked and could
-- not be deleted with Delete test order (issue #39). Stripe test-mode Checkout session ids start with cs_test_
-- (live ones with cs_live_), so mark the old ones now. New orders are marked by the webhook (mark_test_order).
-- Each order marked gets a test_order event, as mark_test_order writes.
with marked as (
  update public.orders set test = true where not test and stripe_session_id like 'cs\_test\_%' returning id
)
insert into public.order_events(order_id, kind, detail) select id, 'test_order', '{}'::jsonb from marked;
