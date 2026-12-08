begin;
select plan(23);

-- a: brief stage, held with a hold intent; b: submitted, held; c: approved/captured; d: brief, capturing;
-- e: brief, hold_expired; f: brief, no hold intent (fee_paid)
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent) values
  ('00000000-0000-0000-0000-0000000017a1', 'h17a', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_a'),
  ('00000000-0000-0000-0000-0000000017b1', 'h17b', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', 'pi_b'),
  ('00000000-0000-0000-0000-0000000017c1', 'h17c', 'starter', 'founding', 1500, 4900, 3400, 'approved', 'captured', 'pi_c'),
  ('00000000-0000-0000-0000-0000000017d1', 'h17d', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'capturing', 'pi_d'),
  ('00000000-0000-0000-0000-0000000017e1', 'h17e', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_expired', 'pi_e'),
  ('00000000-0000-0000-0000-0000000017f1', 'h17f', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'fee_paid', null);

-- brief stage with a hold: releasing, returns the intent to cancel
create temp table c1 as select * from close_for_client('00000000-0000-0000-0000-0000000017a1');
select is((select (new_state, intent)::text from c1), '(releasing,pi_a)', 'brief + held: releasing, intent returned');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-0000000017a1'), '(declined,releasing)',
  'order is declined and releasing');
select is((select attempt from c1), (select id from order_events where order_id = '00000000-0000-0000-0000-0000000017a1' and kind = 'order_closed_by_owner'),
  'attempt is the order_closed_by_owner event id');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000017a1' and kind = 'order_declined'), 0,
  'it is not recorded as a client decline');
select is((select detail->>'from_stage' from order_events where order_id = '00000000-0000-0000-0000-0000000017a1' and kind = 'order_closed_by_owner'),
  'brief', 'the event records the stage it was closed from');

-- closing again while releasing is a retry with a new attempt, and no second closed event
create temp table c2 as select * from close_for_client('00000000-0000-0000-0000-0000000017a1');
select is((select (new_state, intent)::text from c2), '(releasing,pi_a)', 'retry claimed');
select ok((select attempt from c2) > (select attempt from c1), 'the retry has a new attempt id');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000017a1' and kind = 'order_closed_by_owner'), 1,
  'one order_closed_by_owner event');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000017a1' and kind = 'release_retry'), 1,
  'a release_retry event');
select is(set_payment_state('00000000-0000-0000-0000-0000000017a1', array['releasing'], 'released', 'hold_released', '{}', null, null), true,
  'releasing -> released');
select is((select count(*)::int from close_for_client('00000000-0000-0000-0000-0000000017a1')), 0, 'a released order claims nothing');

-- submitted (no brief yet): refused, untouched
select is((select count(*)::int from close_for_client('00000000-0000-0000-0000-0000000017b1')), 0, 'submitted: claims nothing');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-0000000017b1'), '(submitted,held)',
  'submitted order untouched');
-- approved, capturing: nothing
select is((select count(*)::int from close_for_client('00000000-0000-0000-0000-0000000017c1')), 0, 'an approved order claims nothing');
select is((select count(*)::int from close_for_client('00000000-0000-0000-0000-0000000017d1')), 0, 'an approval that is capturing claims nothing');
-- expired hold keeps hold_expired, nothing to cancel
select is((select (new_state, intent)::text from close_for_client('00000000-0000-0000-0000-0000000017e1')), '(hold_expired,)',
  'expired hold stays hold_expired, nothing to cancel');
-- no hold intent: released at once
select is((select (new_state, intent)::text from close_for_client('00000000-0000-0000-0000-0000000017f1')), '(released,)',
  'no hold intent: released, nothing to cancel');
select is((select count(*)::int from close_for_client(gen_random_uuid())), 0, 'unknown order claims nothing');

-- order_stage_counts
select is((select n from order_stage_counts() where stage = 'approved'), 1, 'stage counts: approved');
select is((select n from order_stage_counts() where stage = 'declined'), 3, 'stage counts: declined (a, e, f)');

-- privileges and function shape
select ok(has_function_privilege('service_role', 'close_for_client(uuid)', 'execute')
  and has_function_privilege('service_role', 'order_stage_counts()', 'execute'), 'service_role may execute');
select ok(not has_function_privilege('anon', 'close_for_client(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'close_for_client(uuid)', 'execute')
  and not has_function_privilege('anon', 'order_stage_counts()', 'execute')
  and not has_function_privilege('authenticated', 'order_stage_counts()', 'execute')
  and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                  where p.proname in ('close_for_client', 'order_stage_counts') and a.grantee = 0),
  'no execute for anon, authenticated or public');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('close_for_client', 'order_stage_counts')
             and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 2,
  'security invoker, search_path public, pg_temp');

select * from finish();
rollback;
