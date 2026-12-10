-- 0025: test orders, Cancel and refund, Delete test order, the studio clean-ups queue
begin;
select plan(91);

-- a: approved, paid, no slug; b: testing before delivery, paid, a slug, a Stripe test order; c: delivered; d: approved
-- with a running build; e: building (its build open); f: approved, the hold not captured; g: brief; h: approved, paid
-- (a build starts while the refund is in flight); i: testing with a deliver build open
-- t: test order, counted, a slug; u: test order never paid; v: test order, counted, paid_orders_count already 0;
-- l: a live order; m: live, marked test by the webhook
-- j: refunding but delivered once; k: refunding, testing, delivered once; w, x: test orders with a build starting / running
insert into orders(id, token_hash, stage, payment_state, hold_intent, fee_intent, app_slug, delivered_at, test) values
  ('00000000-0000-0000-0000-0000000025a1', 'h25a', 'approved', 'captured', 'pi_h25a', 'pi_f25a', null, null, false),
  ('00000000-0000-0000-0000-0000000025a2', 'h25b', 'testing', 'captured', 'pi_h25b', 'pi_f25b', 'nw-bbbbbbbbbb', null, true),
  ('00000000-0000-0000-0000-0000000025a3', 'h25c', 'delivered', 'captured', 'pi_h25c', 'pi_f25c', 'nw-cccccccccc', now() - interval '1 day', false),
  ('00000000-0000-0000-0000-0000000025a4', 'h25d', 'approved', 'captured', 'pi_h25d', 'pi_f25d', null, null, false),
  ('00000000-0000-0000-0000-0000000025a5', 'h25e', 'building', 'captured', 'pi_h25e', 'pi_f25e', 'nw-eeeeeeeeee', null, false),
  ('00000000-0000-0000-0000-0000000025a6', 'h25f', 'approved', 'held', 'pi_h25f', 'pi_f25f', null, null, false),
  ('00000000-0000-0000-0000-0000000025a7', 'h25g', 'brief', 'held', 'pi_h25g', 'pi_f25g', null, null, false),
  ('00000000-0000-0000-0000-0000000025a8', 'h25h', 'approved', 'captured', 'pi_h25h', 'pi_f25h', 'nw-hhhhhhhhhh', null, false),
  ('00000000-0000-0000-0000-0000000025a9', 'h25i', 'testing', 'captured', 'pi_h25i', 'pi_f25i', 'nw-iiiiiiiiii', null, false),
  ('00000000-0000-0000-0000-0000000025b1', 'h25t', 'delivered', 'captured', 'pi_h25t', 'pi_f25t', 'nw-tttttttttt', now() - interval '1 day', true),
  ('00000000-0000-0000-0000-0000000025b2', 'h25u', 'submitted', null, null, null, null, null, true),
  ('00000000-0000-0000-0000-0000000025b3', 'h25v', 'submitted', 'fee_paid', null, 'pi_f25v', null, null, true),
  ('00000000-0000-0000-0000-0000000025b4', 'h25l', 'approved', 'captured', 'pi_h25l', 'pi_f25l', 'nw-llllllllll', null, false),
  ('00000000-0000-0000-0000-0000000025c1', 'h25j', 'delivered', 'refunding', 'pi_h25j', 'pi_f25j', 'nw-jjjjjjjjjj', now() - interval '1 day', false),
  ('00000000-0000-0000-0000-0000000025c2', 'h25k', 'testing', 'refunding', 'pi_h25k', 'pi_f25k', 'nw-kkkkkkkkkk', now() - interval '1 day', false),
  ('00000000-0000-0000-0000-0000000025c3', 'h25w', 'building', 'captured', 'pi_h25w', 'pi_f25w', 'nw-wwwwwwwwww', null, true),
  ('00000000-0000-0000-0000-0000000025c4', 'h25x', 'building', 'captured', 'pi_h25x', 'pi_f25x', 'nw-xxxxxxxxxx', null, true);
insert into orders(id, token_hash, stage, payment_state) values ('00000000-0000-0000-0000-0000000025b5', 'h25m', 'submitted', 'fee_paid');
insert into builds(order_id, kind, from_stage, started_by, status) values
  ('00000000-0000-0000-0000-0000000025a4', 'build', 'approved', 'owner', 'running'),
  ('00000000-0000-0000-0000-0000000025a5', 'build', 'approved', 'owner', 'running'),
  ('00000000-0000-0000-0000-0000000025b1', 'build', 'approved', 'owner', 'ok'),
  ('00000000-0000-0000-0000-0000000025c3', 'build', 'approved', 'owner', 'starting'),
  ('00000000-0000-0000-0000-0000000025c4', 'build', 'approved', 'owner', 'running');
insert into builds(order_id, kind, from_stage, started_by, status, purpose) values
  ('00000000-0000-0000-0000-0000000025a9', 'deliver', 'testing', 'owner', 'starting', 'first');
insert into rounds(order_id, number) values ('00000000-0000-0000-0000-0000000025b1', 1);
insert into order_events(order_id, kind, detail) values ('00000000-0000-0000-0000-0000000025b1', 'test_seed', '{}');

-- schema
select is((select test from orders where id = '00000000-0000-0000-0000-0000000025b5'), false, 'orders.test defaults to false');
select lives_ok($$update orders set payment_state = 'refunding' where id = '00000000-0000-0000-0000-0000000025b5'$$, 'payment_state takes refunding');
select lives_ok($$update orders set payment_state = 'refunded' where id = '00000000-0000-0000-0000-0000000025b5'$$, 'payment_state takes refunded');
select throws_ok($$update orders set payment_state = 'bogus' where id = '00000000-0000-0000-0000-0000000025b5'$$, '23514', null, 'payment_state still checked');
select ok((select relrowsecurity from pg_class where oid = 'public.studio_cleanups'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'studio_cleanups'), 'studio_cleanups: RLS on, no policies');
select ok(not exists (select 1 from unnest(array['anon', 'authenticated']) r
  where has_table_privilege(r, 'public.studio_cleanups', 'select') or has_table_privilege(r, 'public.studio_cleanups', 'insert')
     or has_sequence_privilege(r, 'public.studio_cleanups_id_seq', 'usage')), 'studio_cleanups closed to anon and authenticated');
select throws_ok($$insert into studio_cleanups(slug, reason) values ('nw-ABCDEFGHIJ', 'deleted')$$, '23514', null, 'clean-up slug shape checked');
select throws_ok($$insert into studio_cleanups(slug, reason) values ('nw-xxxxxxxxxx', 'bored')$$, '23514', null, 'clean-up reason checked');
select throws_ok($$insert into studio_cleanups(slug, reason, status) values ('nw-xxxxxxxxxx', 'deleted', 'maybe')$$, '23514', null, 'clean-up status checked');

-- mark_test_order (the webhook, livemode false)
select is(mark_test_order('00000000-0000-0000-0000-0000000025b5'), true, 'mark_test_order: marked');
select is((select test from orders where id = '00000000-0000-0000-0000-0000000025b5'), true, 'the order is a test order');
select is(mark_test_order('00000000-0000-0000-0000-0000000025b5'), false, 'mark_test_order again: already');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000025b5' and kind = 'test_order'), 1,
  'one test_order event');
select is(mark_test_order('00000000-0000-0000-0000-0000000025ff'), false, 'mark_test_order on an unknown order: false');

-- claim_cancel_refund: refusals
select is((select (outcome, hold_intent, fee_intent, attempt)::text from claim_cancel_refund('00000000-0000-0000-0000-0000000025ff')), '(wrong_stage,,,)', 'unknown order: wrong_stage, no attempt');
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a3')), 'wrong_stage', 'delivered: wrong_stage');
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a7')), 'wrong_stage', 'brief: wrong_stage');
update orders set stage = 'testing' where id = '00000000-0000-0000-0000-0000000025a3';
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a3')), 'wrong_stage', 'testing after the first delivery: wrong_stage');
select is((select (outcome, hold_intent, fee_intent)::text from claim_cancel_refund('00000000-0000-0000-0000-0000000025a4')), '(busy,,)', 'a running build: busy');
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a5')), 'busy', 'building (its build open): busy');
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a9')), 'busy', 'testing with a deliver build starting: busy');
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a6')), 'not_paid', 'hold not captured: not_paid');
select is((select string_agg(payment_state || '/' || stage, ',' order by id) from orders where id in ('00000000-0000-0000-0000-0000000025a3',
  '00000000-0000-0000-0000-0000000025a4', '00000000-0000-0000-0000-0000000025a5', '00000000-0000-0000-0000-0000000025a6', '00000000-0000-0000-0000-0000000025a9')),
  'captured/testing,captured/approved,captured/building,held/approved,captured/testing', 'refusals change nothing');

-- claim and complete: approved, the fee refunded too
select is((select (outcome, hold_intent, fee_intent, attempt)::text from claim_cancel_refund('00000000-0000-0000-0000-0000000025a1')),
  '(claimed,pi_h25a,pi_f25a,1)', 'approved and paid: claimed, with both intents, attempt 1');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-0000000025a1'), '(approved,refunding)', 'payment refunding, stage kept');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000025a1' and kind = 'refund_started'
  and detail->>'from' = 'captured'), 'refund_started event');
select is((select (outcome, attempt)::text from claim_cancel_refund('00000000-0000-0000-0000-0000000025a1')), '(claimed,2)', 'a retry while refunding: claimed again, attempt 2');
select is((select (outcome, attempt)::text from claim_cancel_refund('00000000-0000-0000-0000-0000000025a1')), '(claimed,3)', 'another retry: attempt 3');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000025a1' and kind = 'refund_retry'), 'refund_retry event');
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025a4', false), false, 'complete without a claim: false');
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025a1', true), true, 'complete: true');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-0000000025a1'), '(declined,refunded)', 'declined and refunded');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000025a1' and kind = 'cancel_refund'
  and detail = '{"fee_too": true}'::jsonb), 'cancel_refund event with fee_too');
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025a1', true), false, 'complete again: false');
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a1')), 'wrong_stage', 'claim after the refund: wrong_stage');
select is((select count(*)::int from studio_cleanups), 0, 'no slug: no clean-up queued');

-- testing before the first delivery, with a slug: a clean-up is queued
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a2')), 'claimed', 'testing before delivery: claimed');
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025a2', false), true, 'complete, fee kept');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000025a2' and kind = 'cancel_refund'
  and detail = '{"fee_too": false}'::jsonb), 'cancel_refund event, fee_too false');
select is((select (slug, reason, status, attempts, tried_at)::text from studio_cleanups), '(nw-bbbbbbbbbb,refunded,pending,0,)', 'clean-up queued: refunded, pending');

-- complete_cancel_refund refuses a refunding order that is delivered or at another stage, and records it
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025c1', false), false, 'complete on a delivered order: false');
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025c2', false), false, 'complete on a testing order delivered once: false');
select is((select string_agg(stage || '/' || payment_state, ',' order by id) from orders where id in
  ('00000000-0000-0000-0000-0000000025c1', '00000000-0000-0000-0000-0000000025c2')), 'delivered/refunding,testing/refunding', 'refused: nothing changed');
select is((select count(*)::int from order_events where kind = 'cancel_refund_refused'
  and order_id in ('00000000-0000-0000-0000-0000000025c1', '00000000-0000-0000-0000-0000000025c2')), 2, 'each refusal recorded');

-- a refunding order is frozen: start_build refuses every kind, so the hourly auto-build cannot open a build mid-refund
select is((select outcome from claim_cancel_refund('00000000-0000-0000-0000-0000000025a8')), 'claimed', 'h claimed');
update orders set build_plan = 'plan h' where id = '00000000-0000-0000-0000-0000000025a8';
select is((select string_agg(k || ':' || (select outcome from start_build('00000000-0000-0000-0000-0000000025a8', k, 'auto', null)), ',' order by k)
  from unnest(array['build', 'deliver', 'handover', 'round', 'sketch']) k),
  'build:busy,deliver:busy,handover:busy,round:busy,sketch:busy', 'start_build on a refunding order: busy for every kind');
select is((select count(*)::int from builds where order_id = '00000000-0000-0000-0000-0000000025a8'), 0, 'no build was opened');
-- safety net: a build opened behind start_build's back is stopped by complete; its late report changes nothing (Review Focus 4)
create temp table hb as with ins as (
  insert into builds(order_id, kind, from_stage, started_by, status)
  values ('00000000-0000-0000-0000-0000000025a8', 'build', 'approved', 'auto', 'running') returning id
) select id as build_id from ins;
select is(complete_cancel_refund('00000000-0000-0000-0000-0000000025a8', false), true, 'complete with a build open');
select is((select (b.status, o.stage, o.payment_state)::text from builds b join orders o on o.id = b.order_id where b.id = (select build_id from hb)),
  '(stopped,declined,refunded)', 'the build is stopped; declined and refunded');
select is(finish_build((select build_id from hb), true, 'https://p.pages.dev', 'abc', 'done'), 'already', 'the late report: already');
select is((select (stage, preview_url)::text from orders where id = '00000000-0000-0000-0000-0000000025a8'), '(declined,)', 'still declined, no preview');
select is((select (reason, status)::text from studio_cleanups where slug = 'nw-hhhhhhhhhh'), '(refunded,pending)', 'its slug queued for clean-up');

-- dismiss_alert_by_key: only the alert with that key (Cancel and refund's own refund_needed), never the order's others
insert into owner_alerts(order_id, kind, dedupe_key, priority, title) values
  ('00000000-0000-0000-0000-0000000025b4', 'refund_needed', 'refund_needed:00000000-0000-0000-0000-0000000025b4', 2, 'Refund needed'),
  ('00000000-0000-0000-0000-0000000025b4', 'refund_needed', 'event:25001', 2, 'Refund needed'),
  (null, 'refund_needed', 'event:25002', 2, 'Refund needed');
select is(dismiss_alert_by_key('refund_needed:00000000-0000-0000-0000-0000000025b4'), true, 'dismiss_alert_by_key: dismissed');
select is((select string_agg(dedupe_key || '=' || (dismissed_at is not null)::text, ',' order by id) from owner_alerts
  where dedupe_key in ('refund_needed:00000000-0000-0000-0000-0000000025b4', 'event:25001', 'event:25002')),
  'refund_needed:00000000-0000-0000-0000-0000000025b4=true,event:25001=false,event:25002=false', 'only that key: the duplicate-payment alerts stay open');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000025b4' and kind = 'owner_alerts_dismissed'
  and detail->>'count' = '1'), 'owner_alerts_dismissed event');
select is(dismiss_alert_by_key('refund_needed:00000000-0000-0000-0000-0000000025b4'), false, 'already dismissed: false');
select is(dismiss_alert_by_key('event:25002'), true, 'an alert with no order: dismissed, no event needed');

-- delete_test_order
update settings set paid_orders_count = 5 where id = 1;
select is((select (outcome, slug)::text from delete_test_order('00000000-0000-0000-0000-0000000025ff')), '(not_found,)', 'unknown order: not_found');
select is((select (outcome, slug)::text from delete_test_order('00000000-0000-0000-0000-0000000025b4')), '(not_test,)', 'a live order: not_test');
select ok(exists (select 1 from orders where id = '00000000-0000-0000-0000-0000000025b4'), 'the live order is kept');
select is((select paid_orders_count from settings where id = 1), 5, 'count unchanged');
select is((select (outcome, slug)::text from delete_test_order('00000000-0000-0000-0000-0000000025c3')), '(busy,)', 'a build starting: busy');
select is((select (outcome, slug)::text from delete_test_order('00000000-0000-0000-0000-0000000025c4')), '(busy,)', 'a build running: busy');
select ok((select count(*) = 2 from orders where id in ('00000000-0000-0000-0000-0000000025c3', '00000000-0000-0000-0000-0000000025c4'))
  and not exists (select 1 from studio_cleanups where slug in ('nw-wwwwwwwwww', 'nw-xxxxxxxxxx'))
  and (select paid_orders_count from settings where id = 1) = 5, 'busy: orders kept, nothing queued, count unchanged');
select is((select (outcome, slug)::text from delete_test_order('00000000-0000-0000-0000-0000000025b1')), '(deleted,nw-tttttttttt)', 'test order deleted, with its slug');
select ok(not exists (select 1 from orders where id = '00000000-0000-0000-0000-0000000025b1')
  and not exists (select 1 from builds where order_id = '00000000-0000-0000-0000-0000000025b1')
  and not exists (select 1 from rounds where order_id = '00000000-0000-0000-0000-0000000025b1')
  and not exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000025b1'), 'order, builds, rounds and events gone');
select is((select paid_orders_count from settings where id = 1), 4, 'it counted: paid_orders_count lowered by one');
select is((select (reason, status)::text from studio_cleanups where slug = 'nw-tttttttttt'), '(deleted,pending)', 'clean-up queued for its slug');
select ok(exists (select 1 from order_events where order_id is null and kind = 'test_order_deleted'
  and detail->>'slug' = 'nw-tttttttttt' and detail->>'counted' = 'true'), 'test_order_deleted event kept (no order)');
select is((select (outcome, slug)::text from delete_test_order('00000000-0000-0000-0000-0000000025b2')), '(deleted,)', 'unpaid test order deleted');
select is((select paid_orders_count from settings where id = 1), 4, 'never paid: count unchanged');
update settings set paid_orders_count = 0 where id = 1;
select is((select outcome from delete_test_order('00000000-0000-0000-0000-0000000025b3')), 'deleted', 'counted test order deleted at count 0');
select is((select paid_orders_count from settings where id = 1), 0, 'paid_orders_count never below 0');

-- a refunded test order deleted later: its done clean-up is queued again
update studio_cleanups set status = 'done', attempts = 1, tried_at = now() - interval '1 day' where slug = 'nw-bbbbbbbbbb';
select is((select outcome from delete_test_order('00000000-0000-0000-0000-0000000025a2')), 'deleted', 'refunded test order deleted');
select is((select (reason, status, attempts, tried_at)::text from studio_cleanups where slug = 'nw-bbbbbbbbbb'), '(deleted,pending,0,)', 'its clean-up queued again');

-- the clean-ups queue
insert into studio_cleanups(slug, reason, status, attempts, tried_at) values
  ('nw-fffffffffa', 'expired', 'failed', 1, now() - interval '2 hours'),
  ('nw-fffffffffb', 'expired', 'failed', 1, now() - interval '30 minutes'),
  ('nw-fffffffffc', 'expired', 'failed', 5, now() - interval '2 hours'),
  ('nw-fffffffffd', 'expired', 'running', 1, now() - interval '2 hours'),
  ('nw-fffffffffe', 'expired', 'done', 1, now() - interval '2 hours'),
  ('nw-fffffffffg', 'expired', 'running', 1, now() - interval '10 minutes'),
  ('nw-fffffffffh', 'expired', 'running', 5, now() - interval '2 hours');
select is((select string_agg(slug, ',' order by id) from cleanups_due()), 'nw-bbbbbbbbbb,nw-hhhhhhhhhh,nw-tttttttttt,nw-fffffffffa,nw-fffffffffd',
  'due: pending, and failed or stuck running under 5 tries over an hour ago');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-fffffffffg')), false, 'running a few minutes: not claimed');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-fffffffffh')), false, 'stuck running at five tries: not claimed');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-fffffffffd')), true, 'running over an hour: claimed like a failed one');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-tttttttttt')), true, 'claim a pending clean-up');
select is((select status = 'running' and attempts = 1 and tried_at = now() from studio_cleanups where slug = 'nw-tttttttttt'), true, 'running, one try, tried now');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-tttttttttt')), false, 'a running clean-up cannot be claimed');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-fffffffffc')), false, 'five tries: not claimed');
select is(finish_cleanup((select id from studio_cleanups where slug = 'nw-tttttttttt'), false), true, 'finish failed');
select is((select status from studio_cleanups where slug = 'nw-tttttttttt'), 'failed', 'failed');
select is(finish_cleanup((select id from studio_cleanups where slug = 'nw-tttttttttt'), true), false, 'finish a clean-up that is not running: false');
select is(claim_cleanup((select id from studio_cleanups where slug = 'nw-fffffffffa')), true, 'a failed clean-up an hour old claimed again');
select is(finish_cleanup((select id from studio_cleanups where slug = 'nw-fffffffffa'), true), true, 'finish ok');
select is((select (status, attempts)::text from studio_cleanups where slug = 'nw-fffffffffa'), '(done,2)', 'done after two tries');

-- grants: the new functions are service_role only
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('mark_test_order', 'claim_cancel_refund', 'complete_cancel_refund', 'delete_test_order', 'queue_cleanup',
      'cleanups_due', 'claim_cleanup', 'finish_cleanup', 'dismiss_alert_by_key')
    and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('mark_test_order', 'claim_cancel_refund', 'complete_cancel_refund', 'delete_test_order', 'queue_cleanup',
      'cleanups_due', 'claim_cleanup', 'finish_cleanup', 'dismiss_alert_by_key')
    and has_function_privilege('service_role', p.oid, 'execute')) = 9,
  'anon and authenticated cannot run the clean-up and refund functions; service_role can run all 9');
set local role anon;
select throws_ok($$select * from public.delete_test_order('00000000-0000-0000-0000-0000000025b4')$$, '42501', null, 'anon cannot delete an order');
reset role;

select * from finish();
rollback;
