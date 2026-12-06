begin;
select plan(48);

-- order numbers start at 1001
select is((select start_value from pg_sequences where schemaname = 'public' and sequencename = 'orders_number_seq'), 1001::bigint,
  'orders.number sequence starts at 1001');

-- a: briefed order with an active hold; b: briefed order for decline tests; c: still 'submitted'
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent, hold_expires_at) values
  ('00000000-0000-0000-0000-00000000000a', 'ha', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_a', now() + interval '3 days'),
  ('00000000-0000-0000-0000-00000000000b', 'hb', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_b', now() + interval '3 days'),
  ('00000000-0000-0000-0000-00000000000c', 'hc', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', 'pi_c', now() + interval '3 days');
select ok((select min(number) from orders where token_hash in ('ha', 'hb', 'hc')) >= 1001, 'new orders are numbered from 1001');

-- payment_state CHECK takes the transitional states and still refuses unknown ones
select lives_ok($$update orders set payment_state = 'releasing' where id = '00000000-0000-0000-0000-00000000000c'$$, 'releasing allowed');
select lives_ok($$update orders set payment_state = 'held' where id = '00000000-0000-0000-0000-00000000000c'$$, 'reset');
select throws_ok($$update orders set payment_state = 'bogus' where id = '00000000-0000-0000-0000-00000000000c'$$, '23514', null, 'unknown state refused');

-- double approve claims once; the claim returns the locked intent and the capture_started event id as attempt
create temp table c1 as select * from claim_approve('00000000-0000-0000-0000-00000000000a');
select is((select (outcome, intent)::text from c1), '(claimed,pi_a)', 'first approve claims and returns the hold intent');
select is((select attempt from c1), (select id from order_events where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'capture_started'),
  'attempt is the capture_started event id');
select is((select payment_state from orders where id = '00000000-0000-0000-0000-00000000000a'), 'capturing', 'now capturing');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000000a'), 'brief', 'stage still brief while capturing');
select is((select (outcome, intent, attempt)::text from claim_approve('00000000-0000-0000-0000-00000000000a')), '(in_progress,,)',
  'second approve does not claim');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'capture_started'), 1,
  'one capture_started');
select is((select count(*)::int from claim_decline('00000000-0000-0000-0000-00000000000a')), 0, 'decline cannot claim while capturing');

-- completing the approval
select is(complete_approve('00000000-0000-0000-0000-00000000000a', '{"intent":"pi_a"}'), true, 'complete applies');
select is((select (stage, payment_state, approved_at is not null)::text from orders where id = '00000000-0000-0000-0000-00000000000a'),
  '(approved,captured,t)', 'approved, captured, approved_at set');
select is((select detail->>'from' from order_events where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'approved'), 'capturing',
  'approved event');
select is(complete_approve('00000000-0000-0000-0000-00000000000a', '{}'), false, 'complete is guarded');
select is((select outcome from claim_approve('00000000-0000-0000-0000-00000000000a')), 'wrong_stage', 'approve after approval: wrong_stage');
select is((select count(*)::int from claim_decline('00000000-0000-0000-0000-00000000000a')), 0, 'decline after approval claims nothing');

-- a failed capture reverts to held (stage brief); the next claim is a new attempt
update orders set stage = 'brief', payment_state = 'held' where id = '00000000-0000-0000-0000-00000000000a';
create temp table c2 as select * from claim_approve('00000000-0000-0000-0000-00000000000a');
select is((select outcome from c2), 'claimed', 'claimed again');
select ok((select attempt from c2) > (select attempt from c1), 'a new claim gets a new attempt id');
select is(set_payment_state('00000000-0000-0000-0000-00000000000a', array['capturing'], 'held', 'capture_failed', '{}', null, null), true,
  'capture failure reverts to held');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-00000000000a'), '(brief,held)', 'brief/held again');

-- a stale capturing claim (claimant crashed or outcome unknown) is taken over after 5 minutes, with a new attempt
update orders set payment_state = 'capturing' where id = '00000000-0000-0000-0000-00000000000a';
select is((select outcome from claim_approve('00000000-0000-0000-0000-00000000000a')), 'in_progress', 'a fresh capturing claim is in progress');
update order_events set at = now() - interval '6 minutes' where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'capture_started';
create temp table c3 as select * from claim_approve('00000000-0000-0000-0000-00000000000a');
select is((select (outcome, intent)::text from c3), '(claimed,pi_a)', 'stale capturing claim taken over');
select ok((select attempt from c3) > (select attempt from c2), 'the takeover gets a new attempt id');

-- payment_intent.succeeded path: complete_approve also settles an order reverted to held at stage brief
update orders set payment_state = 'held' where id = '00000000-0000-0000-0000-00000000000a';
select is(complete_approve('00000000-0000-0000-0000-00000000000a', '{"via":"webhook"}'), true, 'held at brief completes');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-00000000000a'), '(approved,captured)', 'approved');

-- a capture the client never started (e.g. made in the Stripe dashboard) is not an approval
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent, hold_expires_at) values
  ('00000000-0000-0000-0000-00000000000d', 'hd', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_d', now() + interval '3 days');
select is(complete_approve('00000000-0000-0000-0000-00000000000d', '{"via":"webhook"}'), false, 'held without capture_started does not complete');
select is((select (stage, payment_state, approved_at)::text from orders where id = '00000000-0000-0000-0000-00000000000d'), '(brief,held,)',
  'stage, state and approved_at unchanged');

-- decline then approve gives wrong_stage (the function answers 409)
create temp table d1 as select * from claim_decline('00000000-0000-0000-0000-00000000000b');
select is((select (new_state, intent)::text from d1), '(releasing,pi_b)', 'decline claims and returns the hold to cancel');
select is((select attempt from d1), (select id from order_events where order_id = '00000000-0000-0000-0000-00000000000b' and kind = 'order_declined'),
  'attempt is the order_declined event id');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-00000000000b'), '(declined,releasing)',
  'declined/releasing before the cancel');
select is((select outcome from claim_approve('00000000-0000-0000-0000-00000000000b')), 'wrong_stage', 'approve after decline: wrong_stage');
select is(complete_approve('00000000-0000-0000-0000-00000000000b', '{}'), false, 'a declined order is never completed');
-- a repeated decline while releasing is a retry with a new attempt
create temp table d2 as select * from claim_decline('00000000-0000-0000-0000-00000000000b');
select is((select (new_state, intent)::text from d2), '(releasing,pi_b)', 'retry claimed');
select ok((select attempt from d2) > (select attempt from d1), 'the retry gets a new attempt id');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000000b' and kind = 'order_declined'), 1,
  'one order_declined');
select is(set_payment_state('00000000-0000-0000-0000-00000000000b', array['releasing'], 'released', 'hold_released', '{}', null, null), true,
  'releasing -> released');
select is((select count(*)::int from claim_decline('00000000-0000-0000-0000-00000000000b')), 0, 'a released order claims nothing');

-- not briefed yet / no active hold
select is((select outcome from claim_approve('00000000-0000-0000-0000-00000000000c')), 'wrong_stage', 'submitted: wrong_stage');
select is((select count(*)::int from claim_decline('00000000-0000-0000-0000-00000000000c')), 0, 'submitted: decline claims nothing');
update orders set stage = 'brief', hold_expires_at = now() - interval '1 minute' where id = '00000000-0000-0000-0000-00000000000c';
select is((select outcome from claim_approve('00000000-0000-0000-0000-00000000000c')), 'hold_not_active', 'hold past hold_expires_at cannot be captured');
update orders set payment_state = 'hold_expired' where id = '00000000-0000-0000-0000-00000000000c';
select is((select outcome from claim_approve('00000000-0000-0000-0000-00000000000c')), 'hold_not_active', 'hold_expired: hold_not_active');
select is((select (new_state, intent)::text from claim_decline('00000000-0000-0000-0000-00000000000c')), '(hold_expired,)',
  'declining an expired hold keeps hold_expired, nothing to cancel');
select is((select outcome from claim_approve(gen_random_uuid())), 'not_found', 'unknown order');

-- grants: service_role only
select ok(has_function_privilege('service_role', 'claim_approve(uuid)', 'execute')
  and has_function_privilege('service_role', 'complete_approve(uuid,jsonb)', 'execute')
  and has_function_privilege('service_role', 'claim_decline(uuid)', 'execute'), 'service_role may execute');
select ok(not has_function_privilege('anon', 'claim_approve(uuid)', 'execute')
  and not has_function_privilege('anon', 'complete_approve(uuid,jsonb)', 'execute')
  and not has_function_privilege('anon', 'claim_decline(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'claim_approve(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'complete_approve(uuid,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'claim_decline(uuid)', 'execute')
  and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                  where p.proname in ('claim_approve', 'complete_approve', 'claim_decline') and a.grantee = 0),
  'no execute for anon, authenticated or public');

-- every 0005/0006 function is SECURITY INVOKER with search_path pinned to public, pg_temp
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('create_order_from_checkout', 'claim_order_email', 'mark_order_email_sent',
             'release_order_email', 'set_payment_state', 'claim_approve', 'complete_approve', 'claim_decline')
             and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 8,
  '0005/0006 functions: security invoker, search_path public, pg_temp');

select * from finish();
rollback;
