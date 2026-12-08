begin;
select plan(9);

insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, stripe_payment_method) values
  ('00000000-0000-0000-0000-0000000019a1', 'h19a', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_failed', 'pm_old');

select is(set_payment_state('00000000-0000-0000-0000-0000000019a1', array['fee_paid'], 'held', 'hold_confirmed', '{}', null, null, 'pm_new'), false,
  'guard: not from the wrong state');
select is((select stripe_payment_method from orders where id = '00000000-0000-0000-0000-0000000019a1'), 'pm_old', 'refused: method unchanged');
select is(set_payment_state('00000000-0000-0000-0000-0000000019a1', array['hold_failed'], 'held', 'hold_confirmed', '{"intent":"pi_x"}', 'pi_x', null, 'pm_new'), true,
  'transition applied with a new method');
select is((select stripe_payment_method from orders where id = '00000000-0000-0000-0000-0000000019a1'), 'pm_new', 'method stored');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000019a1' and kind = 'hold_confirmed'), 1, 'event written');
select is(set_payment_state('00000000-0000-0000-0000-0000000019a1', array['held'], 'released', 'hold_released', '{}', null, null, null), true, 'seven-argument style still works');
select is((select stripe_payment_method from orders where id = '00000000-0000-0000-0000-0000000019a1'), 'pm_new', 'a null method leaves the stored one');

select ok(has_function_privilege('service_role', 'set_payment_state(uuid,text[],text,text,jsonb,text,timestamptz,text)', 'execute')
  and not has_function_privilege('anon', 'set_payment_state(uuid,text[],text,text,jsonb,text,timestamptz,text)', 'execute')
  and not has_function_privilege('authenticated', 'set_payment_state(uuid,text[],text,text,jsonb,text,timestamptz,text)', 'execute'),
  'service_role only');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'set_payment_state' and not p.prosecdef
             and p.proconfig = array['search_path=public, pg_temp']), 1, 'one set_payment_state, security invoker, search_path pinned');

select * from finish();
rollback;
