-- 0042: the AI spend ledger, the monthly limit setting and ai_spend_month()
begin;
select plan(21);

select ok((select relrowsecurity from pg_class where oid = 'public.ai_spend'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'ai_spend'), 'ai_spend: RLS on, no policies');
select ok(not exists (select 1 from (values ('anon'), ('authenticated')) as t(r)
  where has_table_privilege(r, 'public.ai_spend', 'select') or has_table_privilege(r, 'public.ai_spend', 'insert')
     or has_sequence_privilege(r, 'public.ai_spend_id_seq', 'usage')), 'ai_spend closed to anon and authenticated');
select ok(has_table_privilege('service_role', 'public.ai_spend', 'insert')
  and has_table_privilege('service_role', 'public.ai_spend', 'select'), 'service_role writes and reads ai_spend');
select ok(not has_function_privilege('anon', 'public.ai_spend_month()', 'execute')
  and not has_function_privilege('authenticated', 'public.ai_spend_month()', 'execute')
  and has_function_privilege('service_role', 'public.ai_spend_month()', 'execute'), 'ai_spend_month: service_role only');

select throws_ok($$insert into ai_spend(source, cost_usd) values ('bored', 1)$$, '23514', null, 'source checked');
select throws_ok($$insert into ai_spend(source, cost_usd) values ('robot', -0.01)$$, '23514', null, 'a negative cost is refused');
select throws_ok($$insert into ai_spend(source, cost_usd) values ('robot', 100.01)$$, '23514', null, 'over $100 is refused');
select throws_ok($$insert into ai_spend(source, cost_usd) values ('draft', null)$$, '23502', null, 'a cost is required');
select throws_ok($$insert into ai_spend(source, ref, cost_usd) values ('draft', repeat('x', 81), 1)$$, '23514', null, 'ref at most 80');
select lives_ok($$insert into ai_spend(source, ref, model, cost_usd) values ('robot', '12', 'claude-sonnet-5-5', 100)$$, '$100 is allowed');

select is(add_ai_spend('robot', '12', 'claude-opus-5-5', 3), false, 'a second robot row for the same build is skipped');
select is(add_ai_spend('draft', '7', 'claude-opus-5-5', 0.25), true, 'a draft row');
select is(add_ai_spend('draft', '7', 'claude-opus-5-5', 0.25), true, 'drafts may repeat a ref (a retried draft is billed again)');
select ok(not has_function_privilege('anon', 'public.add_ai_spend(text, text, text, numeric)', 'execute')
  and has_function_privilege('service_role', 'public.add_ai_spend(text, text, text, numeric)', 'execute'), 'add_ai_spend: service_role only');
delete from ai_spend where source = 'draft';
select is(ai_spend_month(), 100::numeric, 'this month: the one row');
insert into ai_spend(at, source, cost_usd) values
  ((date_trunc('month', now() at time zone 'UTC') at time zone 'UTC') - interval '1 second', 'draft', 7),
  ((date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'), 'tidy', 0.0125),
  (now(), 'other', 2.5);
select is(ai_spend_month(), 102.5125::numeric, 'from 00:00 UTC on the 1st: last month is left out');

select is((select ai_monthly_limit_usd from settings where id = 1), null, 'the limit starts off (null)');
select lives_ok($$update settings set ai_monthly_limit_usd = 40 where id = 1$$, 'a whole-dollar limit');
select throws_ok($$update settings set ai_monthly_limit_usd = 0 where id = 1$$, '23514', null, 'limit at least $1');
select throws_ok($$update settings set ai_monthly_limit_usd = 10001 where id = 1$$, '23514', null, 'limit at most $10,000');
select throws_ok($$update settings set ai_monthly_limit_usd = 40.5 where id = 1$$, '23514', null, 'whole dollars only');

select * from finish();
rollback;
