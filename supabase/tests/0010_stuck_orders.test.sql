begin;
select plan(16);

-- orders: o1 paid 2 h ago with no hold and no order email; o2 paid 30 min ago (too young); o3 held 2 h ago with its
-- order email sent; o4 held 2 h ago whose order email is still unsent (claimed only); o5 held 2 h ago, no email address;
-- o6 fee_paid 10 days ago (still flagged: no hold, whatever its age), order email sent
insert into orders(id, number, token_hash, client_email, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, created_at) values
  ('00000000-0000-0000-0000-0000000010a1', 2001, 'h1', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-0000000010a2', 2002, 'h2', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid', now() - interval '30 minutes'),
  ('00000000-0000-0000-0000-0000000010a3', 2003, 'h3', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-0000000010a4', 2004, 'h4', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-0000000010a5', 2005, 'h5', null, 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-0000000010a6', 2006, 'h6', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid', now() - interval '10 days');
insert into order_events(order_id, kind, detail) values
  ('00000000-0000-0000-0000-0000000010a3', 'email_order_received', jsonb_build_object('sent_at', now())),
  ('00000000-0000-0000-0000-0000000010a4', 'email_order_received', '{}'),
  ('00000000-0000-0000-0000-0000000010a6', 'email_order_received', jsonb_build_object('sent_at', now()));

select is((select array_agg(number || ':' || reason order by number, reason) from flag_stuck_orders()),
  array['2001:fee_paid', '2001:order_email', '2004:order_email', '2006:fee_paid'],
  'fee_paid over an hour, and an order email unsent over an hour, are flagged');
select is((select count(*)::int from order_events where kind = 'stuck_fee_paid'), 2, 'stuck_fee_paid events written');
select is((select count(*)::int from order_events where kind = 'stuck_order_email'), 2, 'stuck_order_email events written');
select is((select detail->>'payment_state' from order_events where kind = 'stuck_fee_paid' and order_id = '00000000-0000-0000-0000-0000000010a1'),
  'fee_paid', 'the event says the state');
select is((select count(*)::int from flag_stuck_orders()), 0, 'a second run the same UTC day flags nothing');
select throws_ok($$insert into order_events(order_id, kind) values ('00000000-0000-0000-0000-0000000010a1', 'stuck_fee_paid')$$,
  '23505', null, 'the unique index refuses a second stuck_fee_paid the same UTC day');
update order_events set at = at - interval '1 day' where kind in ('stuck_fee_paid', 'stuck_order_email');
select is((select count(*)::int from flag_stuck_orders()), 4, 'the next UTC day flags them again');
-- an order email unsent for over a week is no longer reported (Stripe stopped retrying days ago; the owner was told)
update orders set created_at = now() - interval '8 days' where id = '00000000-0000-0000-0000-0000000010a4';
update order_events set at = at - interval '1 day' where kind in ('stuck_fee_paid', 'stuck_order_email');
select is((select array_agg(number || ':' || reason order by number, reason) from flag_stuck_orders()),
  array['2001:fee_paid', '2001:order_email', '2006:fee_paid'], 'order email reported for a week only');

-- T9: the draft grace period is 4 days (Stripe retries a webhook for up to 3 days)
insert into drafts(id, resume_hash, created_at, expires_at) values
  ('00000000-0000-0000-0000-0000000010d1', 'hd1', now() - interval '10 days', now() - interval '3 days'),
  ('00000000-0000-0000-0000-0000000010d2', 'hd2', now() - interval '12 days', now() - interval '5 days');
select is(array(select expired_drafts()), array['00000000-0000-0000-0000-0000000010d2'::uuid], 'only drafts expired over 4 days ago are listed');
select is(delete_expired_draft('00000000-0000-0000-0000-0000000010d1'), false, 'a draft expired 3 days ago is kept');
select is(delete_expired_draft('00000000-0000-0000-0000-0000000010d2'), true, 'a draft expired 5 days ago is deleted');

-- grants and settings
select ok(has_function_privilege('service_role', 'flag_stuck_orders()', 'execute'), 'service_role may flag');
select ok(not has_function_privilege('anon', 'flag_stuck_orders()', 'execute')
  and not has_function_privilege('authenticated', 'flag_stuck_orders()', 'execute'), 'API roles may not');
select ok(not has_function_privilege('anon', 'expired_drafts()', 'execute') and has_function_privilege('service_role', 'expired_drafts()', 'execute'),
  'replaced expired_drafts keeps its grants');
select ok(not has_function_privilege('anon', 'delete_expired_draft(uuid)', 'execute')
  and has_function_privilege('service_role', 'delete_expired_draft(uuid)', 'execute'), 'replaced delete_expired_draft keeps its grants');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('flag_stuck_orders', 'expired_drafts', 'delete_expired_draft')
           and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 3, 'security invoker, search_path public, pg_temp');

select * from finish();
rollback;
