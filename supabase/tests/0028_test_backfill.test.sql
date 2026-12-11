-- 0028: old Stripe test-mode orders (session id cs_test_...) are marked test; live ones and ones with no session are not
begin;
select plan(5);

insert into orders(id, token_hash, stage, payment_state, stripe_session_id, test) values
  ('00000000-0000-0000-0000-0000000028a1', 'h28a', 'delivered', 'captured', 'cs_test_28a', false),
  ('00000000-0000-0000-0000-0000000028a2', 'h28b', 'delivered', 'captured', 'cs_live_28b', false),
  ('00000000-0000-0000-0000-0000000028a3', 'h28c', 'submitted', null, null, false),
  ('00000000-0000-0000-0000-0000000028a4', 'h28d', 'delivered', 'captured', 'cs_test_28d', true),
  ('00000000-0000-0000-0000-0000000028a5', 'h28e', 'delivered', 'captured', 'cs_other_cs_test_28e', false);

-- the migration's statement, run again over rows made after it ran at migration time
update public.orders set test = true where not test and stripe_session_id like 'cs_test_%';

select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a1'), true, 'an old cs_test_ order is marked test');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a2'), false, 'a cs_live_ order stays live');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a3'), false, 'an order with no session stays live');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a4'), true, 'an order already marked stays marked');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000028a5'), false, 'only an id that starts with cs_test_ counts');

select * from finish();
rollback;
