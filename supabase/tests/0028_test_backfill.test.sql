-- 0028: old Stripe test-mode orders (session id cs_test_...) are marked test; live ones and ones with no session are not
begin;
select plan(8);

insert into orders(id, token_hash, stage, payment_state, stripe_session_id, test) values
  ('00000000-0000-0000-0000-0000000028a1', 'h28a', 'delivered', 'captured', 'cs_test_28a', false),
  ('00000000-0000-0000-0000-0000000028a2', 'h28b', 'delivered', 'captured', 'cs_live_28b', false),
  ('00000000-0000-0000-0000-0000000028a3', 'h28c', 'submitted', null, null, false),
  ('00000000-0000-0000-0000-0000000028a4', 'h28d', 'delivered', 'captured', 'cs_test_28d', true),
  ('00000000-0000-0000-0000-0000000028a5', 'h28e', 'delivered', 'captured', 'cs_other_cs_test_28e', false),
  ('00000000-0000-0000-0000-0000000028a6', 'h28f', 'delivered', 'captured', 'csXtestX28f', false);

-- the migration's statement, run again over rows made after it ran at migration time
with marked as (
  update public.orders set test = true where not test and stripe_session_id like 'cs\_test\_%' returning id
)
insert into public.order_events(order_id, kind, detail) select id, 'test_order', '{}'::jsonb from marked;

select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a1'), true, 'an old cs_test_ order is marked test');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a2'), false, 'a cs_live_ order stays live');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a3'), false, 'an order with no session stays live');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a4'), true, 'an order already marked stays marked');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a5'), false, 'only an id that starts with cs_test_ counts');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000028a1' and kind = 'test_order'), 1, 'a marked order gets one test_order event');
select is((select count(*)::int from order_events where order_id in ('00000000-0000-0000-0000-0000000028a2', '00000000-0000-0000-0000-0000000028a3', '00000000-0000-0000-0000-0000000028a4', '00000000-0000-0000-0000-0000000028a5') and kind = 'test_order'), 0, 'orders left alone get no event');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a6'), false, 'an underscore is not a wildcard: csXtestX is not a test id');

select * from finish();
rollback;
