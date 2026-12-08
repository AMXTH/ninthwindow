begin;
select plan(42);

-- a: brief, hold_expired (the chance opens); b: submitted, hold_expired (no brief yet: nothing opens);
-- c: brief, held; d: brief, hold_expired, window already passed and unused (closes); e: brief, hold_failed with the
-- chance used and the window passed (closes, released); f: brief, hold_expired, chance used, window passed: a second
-- hold that also ran out (R16, closes); g: brief, hold_expired, window still open (not lapsed);
-- h: declined, hold_expired, window passed (not lapsed); i: brief, held, window passed (the client confirmed: not lapsed)
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent,
                   second_chance_until, second_chance_used) values
  ('00000000-0000-0000-0000-0000000018a1', 'h18a', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_expired', 'pi_a', null, false),
  ('00000000-0000-0000-0000-0000000018b1', 'h18b', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'hold_expired', 'pi_b', null, false),
  ('00000000-0000-0000-0000-0000000018c1', 'h18c', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_c', null, false),
  ('00000000-0000-0000-0000-0000000018d1', 'h18d', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_expired', 'pi_d', now() - interval '1 hour', false),
  ('00000000-0000-0000-0000-0000000018e1', 'h18e', 'two_weeks', 'founding', 1500, 4900, 3400, 'brief', 'hold_failed', 'pi_e2', now() - interval '1 hour', true),
  ('00000000-0000-0000-0000-0000000018f1', 'h18f', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_expired', 'pi_f2', now() - interval '1 hour', true),
  ('00000000-0000-0000-0000-0000000018a7', 'h18g', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_expired', 'pi_g', now() + interval '1 day', false),
  ('00000000-0000-0000-0000-0000000018a8', 'h18h', 'starter', 'founding', 1500, 4900, 3400, 'declined', 'hold_expired', 'pi_h', now() - interval '1 hour', false),
  ('00000000-0000-0000-0000-0000000018a9', 'h18i', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_i2', now() - interval '1 hour', true);

select is((select (second_chance_until, second_chance_used)::text from orders where id = '00000000-0000-0000-0000-0000000018c1'), '(,f)',
  'new columns: until null, used false by default');

-- open_second_chance: once only, stage brief + hold_expired only
select is(open_second_chance('00000000-0000-0000-0000-0000000018a1'), now() + interval '3 days', 'opens: until = now() + 3 days');
select is((select second_chance_until from orders where id = '00000000-0000-0000-0000-0000000018a1'), now() + interval '3 days', 'until stored');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000018a1' and kind = 'hold_lapsed_notified'), 1,
  'hold_lapsed_notified written');
select is(open_second_chance('00000000-0000-0000-0000-0000000018a1'), null, 'a second call opens nothing');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000018a1' and kind = 'hold_lapsed_notified'), 1,
  'still one hold_lapsed_notified');
select is(open_second_chance('00000000-0000-0000-0000-0000000018b1'), null, 'submitted: nothing opens (the brief send opens it)');
select is(open_second_chance('00000000-0000-0000-0000-0000000018c1'), null, 'held: nothing opens');
select is(open_second_chance('00000000-0000-0000-0000-0000000018f1'), null, 'a second hold that also ran out opens no new chance');
select is(open_second_chance('00000000-0000-0000-0000-0000000018a8'), null, 'declined: nothing opens');
select is(open_second_chance(gen_random_uuid()), null, 'unknown order: null');
select is((select count(*)::int from order_events where kind = 'hold_lapsed_notified'), 1, 'no other hold_lapsed_notified');

-- start_second_chance_hold: inside the window, unused, hold_expired
select is(start_second_chance_hold('00000000-0000-0000-0000-0000000018b1', 'pi_new'), false, 'window never opened: refused');
select is(start_second_chance_hold('00000000-0000-0000-0000-0000000018d1', 'pi_new'), false, 'window passed: refused');
select is(start_second_chance_hold('00000000-0000-0000-0000-0000000018a1', ''), false, 'no intent: refused');
select is(start_second_chance_hold('00000000-0000-0000-0000-0000000018a1', 'pi_a2'), true, 'inside the window: started');
select is((select (payment_state, hold_intent, second_chance_used)::text from orders where id = '00000000-0000-0000-0000-0000000018a1'),
  '(hold_failed,pi_a2,t)', 'hold_failed with the new intent, used');
select is((select detail->>'intent' from order_events where order_id = '00000000-0000-0000-0000-0000000018a1' and kind = 'second_chance_hold'),
  'pi_a2', 'second_chance_hold event');
select is(start_second_chance_hold('00000000-0000-0000-0000-0000000018a1', 'pi_a3'), false, 'once only');
select is((select hold_intent from orders where id = '00000000-0000-0000-0000-0000000018a1'), 'pi_a2', 'intent unchanged by the refused call');
update orders set payment_state = 'hold_expired' where id = '00000000-0000-0000-0000-0000000018a1';
select is(start_second_chance_hold('00000000-0000-0000-0000-0000000018a1', 'pi_a3'), false, 'used: refused even back at hold_expired');
update orders set payment_state = 'hold_failed' where id = '00000000-0000-0000-0000-0000000018a1';

-- lapsed_second_chances: window passed, stage brief, hold_expired or hold_failed (used or not)
select is((select string_agg(hold_intent, ',' order by number) from lapsed_second_chances()), 'pi_d,pi_e2,pi_f2',
  'lapsed: unused expired, unconfirmed second hold, a second hold that also ran out; not open, declined or held');
select is((select (number, plan)::text from lapsed_second_chances() where id = '00000000-0000-0000-0000-0000000018e1'),
  (select (number, plan)::text from orders where id = '00000000-0000-0000-0000-0000000018e1'), 'number and plan returned');

-- close_brief_only: the window passed, stage brief, hold_expired or hold_failed
select is(close_brief_only('00000000-0000-0000-0000-0000000018a1'), false, 'window still open: refused');
select is(close_brief_only('00000000-0000-0000-0000-0000000018a7'), false, 'window open (unused): refused');
select is(close_brief_only('00000000-0000-0000-0000-0000000018a9'), false, 'held (the client confirmed): refused');
select is(close_brief_only('00000000-0000-0000-0000-0000000018b1'), false, 'submitted, no window: refused');
select is(close_brief_only('00000000-0000-0000-0000-0000000018d1'), true, 'expired, window passed: closed');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-0000000018d1'), '(declined,hold_expired)',
  'declined, payment_state unchanged (no money moves)');
select is(close_brief_only('00000000-0000-0000-0000-0000000018d1'), false, 'once only');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000018d1' and kind = 'brief_only'), 1,
  'one brief_only event');
select is(close_brief_only('00000000-0000-0000-0000-0000000018e1'), true, 'unconfirmed second hold: closed');
select is((select (stage, payment_state)::text from orders where id = '00000000-0000-0000-0000-0000000018e1'), '(declined,released)',
  'the cancelled unconfirmed intent ends released');
select is(close_brief_only('00000000-0000-0000-0000-0000000018f1'), true, 'a second hold that also ran out: closed');
select is((select count(*)::int from lapsed_second_chances()), 0, 'nothing lapsed is left');

-- close_for_client (R17): the owner closes sooner, recorded as brief_only too
select is((select (new_state, intent)::text from close_for_client('00000000-0000-0000-0000-0000000018a7')), '(hold_expired,)',
  'owner close of an expired hold: nothing to cancel');
select is((select string_agg(kind, ',' order by id) from order_events where order_id = '00000000-0000-0000-0000-0000000018a7'),
  'order_closed_by_owner,brief_only', 'order_closed_by_owner then brief_only');
select is((select (new_state, intent)::text from close_for_client('00000000-0000-0000-0000-0000000018a1')), '(releasing,pi_a2)',
  'owner close during an open chance: the unconfirmed second hold is cancelled');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000018a1' and kind = 'brief_only'), 1,
  'brief_only for the open-chance close');
select is((select new_state from close_for_client('00000000-0000-0000-0000-0000000018c1')), 'releasing', 'owner close of a held order');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000018c1' and kind = 'brief_only'), 0,
  'closing a held order is not brief_only');

-- privileges and function shape
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('open_second_chance', 'start_second_chance_hold', 'close_brief_only', 'lapsed_second_chances', 'close_for_client')
    and has_function_privilege(r, p.oid, 'execute'))
  and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
    where p.proname in ('open_second_chance', 'start_second_chance_hold', 'close_brief_only', 'lapsed_second_chances', 'close_for_client')
      and a.grantee = 0)
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('open_second_chance', 'start_second_chance_hold', 'close_brief_only', 'lapsed_second_chances', 'close_for_client')
    and has_function_privilege('service_role', p.oid, 'execute') and not p.prosecdef
    and p.proconfig = array['search_path=public, pg_temp']) = 5,
  'service_role only; security invoker, search_path public, pg_temp');

select * from finish();
rollback;
