begin;
select plan(34);

-- a: briefed order with an active hold; b: briefed order for decline tests; c: still 'submitted'
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent, hold_expires_at) values
  ('00000000-0000-0000-0000-00000000000a', 'ha', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_a', now() + interval '3 days'),
  ('00000000-0000-0000-0000-00000000000b', 'hb', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_b', now() + interval '3 days'),
  ('00000000-0000-0000-0000-00000000000c', 'hc', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', 'pi_c', now() + interval '3 days');

-- payment_state CHECK takes the transitional states and still refuses unknown ones
select lives_ok($$update orders set payment_state = 'releasing' where id = '00000000-0000-0000-0000-00000000000c'$$, 'releasing allowed');
select lives_ok($$update orders set payment_state = 'held' where id = '00000000-0000-0000-0000-00000000000c'$$, 'reset');
select throws_ok($$update orders set payment_state = 'bogus' where id = '00000000-0000-0000-0000-00000000000c'$$, '23514', null, 'unknown state refused');

-- double approve claims once
select is(claim_approve('00000000-0000-0000-0000-00000000000a'), 'claimed', 'first approve claims');
select is((select payment_state from orders where id = '00000000-0000-0000-0000-00000000000a'), 'capturing', 'now capturing');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000000a'), 'brief', 'stage still brief while capturing');
select is(claim_approve('00000000-0000-0000-0000-00000000000a'), 'in_progress', 'second approve does not claim');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'capture_started'), 1,
  'one capture_started');
select is(claim_decline('00000000-0000-0000-0000-00000000000a'), null, 'decline cannot claim while capturing');

-- completing the approval
select is(complete_approve('00000000-0000-0000-0000-00000000000a', '{"intent":"pi_a"}'), true, 'complete applies');
select is((select (stage, payment_state, approved_at is not null)::text from orders where id = '00000000-0000-0000-0000-00000000000a'),
  '(approved,captured,t)', 'approved, captured, approved_at set');
select is((select detail->>'to' from order_events where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'approved'), 'captured',
  'approved event');
select is(complete_approve('00000000-0000-0000-0000-00000000000a', '{}'), false, 'complete is guarded');
select is(claim_approve('00000000-0000-0000-0000-00000000000a'), 'wrong_stage', 'approve after approval: wrong_stage');
select is(claim_decline('00000000-0000-0000-0000-00000000000a'), null, 'decline after approval claims nothing');

-- a failed capture reverts to held with set_payment_state, stage stays brief, and can be claimed again
update orders set stage = 'brief', payment_state = 'held' where id = '00000000-0000-0000-0000-00000000000a';
select is(claim_approve('00000000-0000-0000-0000-00000000000a'), 'claimed', 'claimed again');
select is(set_payment_state('00000000-0000-0000-0000-00000000000a', array['capturing'], 'held', 'capture_failed', '{}', null, null), true,
  'capture failure reverts to held');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-00000000000a'), '(brief,held)', 'brief/held again');

-- a stale capturing claim (claimant crashed) is taken over after 5 minutes
update orders set payment_state = 'capturing' where id = '00000000-0000-0000-0000-00000000000a';
select is(claim_approve('00000000-0000-0000-0000-00000000000a'), 'in_progress', 'a fresh capturing claim is in progress');
update order_events set at = now() - interval '6 minutes' where order_id = '00000000-0000-0000-0000-00000000000a' and kind = 'capture_started';
select is(claim_approve('00000000-0000-0000-0000-00000000000a'), 'claimed', 'stale capturing claim taken over');

-- decline then approve gives wrong_stage (the function answers 409)
select is(claim_decline('00000000-0000-0000-0000-00000000000b'), 'releasing', 'decline claims, hold to cancel');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-00000000000b'), '(declined,releasing)',
  'declined/releasing before the cancel');
select is(claim_approve('00000000-0000-0000-0000-00000000000b'), 'wrong_stage', 'approve after decline: wrong_stage');
select is(claim_decline('00000000-0000-0000-0000-00000000000b'), null, 'second decline claims nothing');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000000b' and kind = 'order_declined'), 1,
  'one order_declined');
select is(set_payment_state('00000000-0000-0000-0000-00000000000b', array['releasing'], 'released', 'hold_released', '{}', null, null), true,
  'releasing -> released');

-- not briefed yet / no active hold
select is(claim_approve('00000000-0000-0000-0000-00000000000c'), 'wrong_stage', 'submitted: wrong_stage');
select is(claim_decline('00000000-0000-0000-0000-00000000000c'), null, 'submitted: decline claims nothing');
update orders set stage = 'brief', hold_expires_at = now() - interval '1 minute' where id = '00000000-0000-0000-0000-00000000000c';
select is(claim_approve('00000000-0000-0000-0000-00000000000c'), 'hold_not_active', 'hold past hold_expires_at cannot be captured');
update orders set payment_state = 'hold_expired' where id = '00000000-0000-0000-0000-00000000000c';
select is(claim_approve('00000000-0000-0000-0000-00000000000c'), 'hold_not_active', 'hold_expired: hold_not_active');
select is(claim_decline('00000000-0000-0000-0000-00000000000c'), 'hold_expired', 'declining an expired hold keeps hold_expired');
select is(claim_approve(gen_random_uuid()), 'not_found', 'unknown order');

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

select * from finish();
rollback;
