begin;
select plan(52);

insert into drafts(id, resume_hash, answers, uploads, summary, source, expires_at) values
  ('00000000-0000-0000-0000-0000000000d1', 'd1', '{}', '[{"path":"drafts/00000000-0000-0000-0000-0000000000d1/0.jpg"}]',
   '{"cards":[{"key":"purpose","title":"P","text":"T"}]}', 'eight-windows', now() + interval '1 day');

-- first delivery creates the order
create temp table r1 as select * from create_order_from_checkout('evt_1', 'cs_1', '00000000-0000-0000-0000-0000000000d1',
  'two_weeks', 'founding', 1500, 9900, 8400, 'a@b.co', 'Ann', 'hash1', 'cus_1', 'pi_fee_1', 'pm_1');
select is((select (created, outcome)::text from r1), '(t,created)', 'first call creates the order');
select is((select draft_id from orders where stripe_session_id = 'cs_1'), '00000000-0000-0000-0000-0000000000d1'::uuid, 'draft id kept on the order');
select is((select count(*)::int from orders where stripe_session_id = 'cs_1'), 1, 'one order');
select is((select paid_orders_count from settings), 1, 'claimed once');
select ok(exists(select 1 from stripe_events where id = 'evt_1'), 'stripe event recorded in the same call');
select is((select processed_at from stripe_events where id = 'evt_1'), null, 'event not marked processed yet');
select is((select payment_state from orders where stripe_session_id = 'cs_1'), 'fee_paid', 'payment_state fee_paid');
select is((select summary->'cards'->0->>'key' from orders where stripe_session_id = 'cs_1'), 'purpose', 'summary copied');
select is((select uploads->0->>'path' from orders where stripe_session_id = 'cs_1'),
  'drafts/00000000-0000-0000-0000-0000000000d1/0.jpg', 'uploads copied');
select is((select source from orders where stripe_session_id = 'cs_1'), 'eight-windows', 'source copied');
select is((select (fee_cents, total_cents, hold_cents, tier, plan, token_hash, stripe_payment_method, fee_intent, stripe_customer)::text
  from orders where stripe_session_id = 'cs_1'), '(1500,9900,8400,founding,two_weeks,hash1,pm_1,pi_fee_1,cus_1)', 'amounts and ids stored');
select is((select count(*)::int from drafts where id = '00000000-0000-0000-0000-0000000000d1'), 0, 'draft deleted');
select is((select count(*)::int from order_events e join r1 on e.order_id = r1.order_id where kind = 'order_created'), 1, 'order_created event');
select is((select count(*)::int from order_events where kind = 'tier_mismatch'), 0, 'no tier mismatch');

-- second call (same session, retry or second event) is a no-op that returns the same order
create temp table r2 as select * from create_order_from_checkout('evt_2', 'cs_1', '00000000-0000-0000-0000-0000000000d1',
  'two_weeks', 'founding', 1500, 9900, 8400, 'a@b.co', 'Ann', 'hash2', 'cus_1', 'pi_fee_1', 'pm_1');
select is((select (created, outcome)::text from r2), '(f,existing)', 'second call created=false, existing');
select is((select order_id from r2), (select order_id from r1), 'second call returns the same order');
select is((select count(*)::int from orders), 1, 'still one order');
select is((select paid_orders_count from settings), 1, 'still claimed once');
select is((select token_hash from orders), 'hash1', 'token hash unchanged');
-- same session after an order exists for the draft (what a delivery that waited on the draft lock sees): existing, never duplicate
select is((select outcome from create_order_from_checkout('evt_1b', 'cs_1', '00000000-0000-0000-0000-0000000000d1',
  'two_weeks', 'founding', 1500, 9900, 8400, 'a@b.co', 'Ann', 'hash9', 'cus_1', 'pi_fee_1', 'pm_1')), 'existing', 'same session is existing, not duplicate');
select is((select count(*)::int from order_events where kind = 'duplicate_payment'), 0, 'no duplicate_payment for the same session');

-- a second paid session for the same (now deleted) draft: no new order, no claim, one duplicate_payment event
create temp table rd as select * from create_order_from_checkout('evt_d', 'cs_dup', '00000000-0000-0000-0000-0000000000d1',
  'two_weeks', 'founding', 1500, 9900, 8400, 'a@b.co', 'Ann', 'hashd', 'cus_1', 'pi_fee_d', 'pm_1');
select is((select (order_id = (select order_id from r1), created, outcome)::text from rd), '(t,f,duplicate)', 'duplicate payment detected');
select is((select count(*)::int from orders), 1, 'no order for the duplicate payment');
select is((select paid_orders_count from settings), 1, 'duplicate payment claims nothing');
select is((select detail->>'session' from order_events where kind = 'duplicate_payment'), 'cs_dup', 'duplicate_payment names the session');
select lives_ok($$select create_order_from_checkout('evt_d2', 'cs_dup', '00000000-0000-0000-0000-0000000000d1',
  'two_weeks', 'founding', 1500, 9900, 8400, 'a@b.co', 'Ann', 'hashd', 'cus_1', 'pi_fee_d', 'pm_1')$$, 'duplicate retried');
select is((select count(*)::int from order_events where kind = 'duplicate_payment'), 1, 'duplicate_payment written once');

-- a missing draft with no order: rejected, nothing created or claimed
create temp table rm as select * from create_order_from_checkout('evt_m', 'cs_m', '00000000-0000-0000-0000-00000000dead',
  'starter', 'founding', 1500, 4900, 3400, 'c@d.co', 'Cy', 'hashm', 'cus_m', 'pi_fee_m', 'pm_m');
select is((select (order_id, created, outcome)::text from rm), '(,f,rejected)', 'missing draft rejected');
select is((select count(*)::int from order_events where order_id is null and kind = 'checkout_rejected' and detail->>'session' = 'cs_m'), 1,
  'checkout_rejected recorded without an order');
select is((select (select count(*) from orders)::text || '/' || (select paid_orders_count from settings)::text), '1/1', 'no order, no claim');

-- 21st paid order with founding metadata keeps founding amounts and logs tier_mismatch
insert into drafts(id, resume_hash, answers, expires_at) values ('00000000-0000-0000-0000-0000000000d3', 'd3', '{}', now() + interval '1 day');
update settings set paid_orders_count = 20;
create temp table r3 as select * from create_order_from_checkout('evt_3', 'cs_3', '00000000-0000-0000-0000-0000000000d3',
  'starter', 'founding', 1500, 4900, 3400, 'c@d.co', 'Cy', 'hash3', 'cus_3', 'pi_fee_3', 'pm_3');
select is((select (tier, fee_cents, hold_cents)::text from orders o join r3 on o.id = r3.order_id), '(founding,1500,3400)', 'keeps founding amounts');
select is((select detail->>'paid_orders_count' from order_events e join r3 on e.order_id = r3.order_id where kind = 'tier_mismatch'), '21', 'tier_mismatch logged');

-- constraints
insert into drafts(id, resume_hash, answers, expires_at) values ('00000000-0000-0000-0000-0000000000d4', 'd4', '{}', now() + interval '1 day');
select throws_ok($$select create_order_from_checkout('evt_4', 'cs_4', '00000000-0000-0000-0000-0000000000d4', 'gold', 'founding', 1500, 4900, 3400, 'e@f.co', 'E', 'h4', null, null, null)$$,
  '23514', null, 'plan check');
select throws_ok($$select create_order_from_checkout('evt_5', 'cs_5', '00000000-0000-0000-0000-0000000000d4', 'starter', 'vip', 1500, 4900, 3400, 'e@f.co', 'E', 'h5', null, null, null)$$,
  '23514', null, 'tier check');

-- set_payment_state: guarded transition with an event
select is(set_payment_state((select order_id from r1), array['fee_paid'], 'held', 'hold_placed', '{}', 'pi_hold_1', now() + interval '7 days'), true, 'transition applied');
select is(set_payment_state((select order_id from r1), array['fee_paid'], 'hold_failed', 'hold_failed', '{}', null, null), false, 'guarded: not from held');

-- email claims: first caller wins, a released claim can be won again, only email_* kinds
select is(claim_order_email((select order_id from r1), 'email_order_received'), true, 'email claim won');
select is(claim_order_email((select order_id from r1), 'email_order_received'), false, 'second claim lost');
select lives_ok($$select release_order_email((select order_id from r1), 'email_order_received')$$, 'claim released');
select is(claim_order_email((select order_id from r1), 'email_order_received'), true, 'claim won again after release');
select throws_ok($$select claim_order_email((select order_id from r1), 'hold_placed')$$, 'P0001', 'not_an_email_kind', 'only email kinds');
-- a crashed claimant: an unsent claim older than 10 minutes can be taken over; a sent one never
update order_events set at = now() - interval '11 minutes' where kind = 'email_order_received';
select is(claim_order_email((select order_id from r1), 'email_order_received'), true, 'stale unsent claim taken over');
select is(claim_order_email((select order_id from r1), 'email_order_received'), false, 'fresh claim not taken over');
select lives_ok($$select mark_order_email_sent((select order_id from r1), 'email_order_received')$$, 'marked sent');
update order_events set at = now() - interval '11 minutes' where kind = 'email_order_received';
select is(claim_order_email((select order_id from r1), 'email_order_received'), false, 'sent claim never taken over');
select lives_ok($$select release_order_email((select order_id from r1), 'email_order_received')$$, 'release after sent');
select is((select count(*)::int from order_events where kind = 'email_order_received'), 1, 'release keeps a sent email row');

-- grants: service_role only
select ok(has_function_privilege('service_role', 'create_order_from_checkout(text,text,uuid,text,text,int,int,int,text,text,text,text,text,text,int)', 'execute'), 'service_role may create orders');
select ok(not has_function_privilege('anon', 'set_payment_state(uuid,text[],text,text,jsonb,text,timestamptz,text)', 'execute'), 'anon has no execute on set_payment_state');
set local role anon;
select throws_ok($$select create_order_from_checkout('evt_6', 'cs_6', null, 'starter', 'founding', 1500, 4900, 3400, 'e@f.co', 'E', 'h6', null, null, null)$$,
  '42501', null, 'anon cannot create orders');
reset role;
set local role authenticated;
select throws_ok($$select set_payment_state(gen_random_uuid(), array['held'], 'released', 'x', '{}', null, null)$$, '42501', null, 'authenticated cannot set payment state');
reset role;
select ok(not has_function_privilege('anon', 'claim_order_email(uuid,text)', 'execute')
  and not has_function_privilege('authenticated', 'release_order_email(uuid,text)', 'execute')
  and not has_function_privilege('anon', 'mark_order_email_sent(uuid,text)', 'execute')
  and has_function_privilege('service_role', 'claim_order_email(uuid,text)', 'execute'), 'email claim functions: service_role only');

select * from finish();
rollback;
