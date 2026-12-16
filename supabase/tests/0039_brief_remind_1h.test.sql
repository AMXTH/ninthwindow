-- 0039: brief_auto_due lists an order from 1 hour before its auto-send (was 2 hours)
begin;
select plan(4);

update settings set brief_auto_hours = 3, brief_auto_since = now() - interval '1 day' where id = 1;
-- r1: draft finished 2 h 10 min ago (50 min left); r2: 1 h 50 min ago (1 h 10 min left)
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000039a1', 'h39a1', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000039a2', 'h39a2', 'basic', 'submitted', 'held');
insert into brief_drafts(order_id, n, status, brief_md, created_at, finished_at) values
  ('00000000-0000-0000-0000-0000000039a1', 1, 'ready', '# R1', now() - interval '135 minutes', now() - interval '130 minutes'),
  ('00000000-0000-0000-0000-0000000039a2', 1, 'ready', '# R2', now() - interval '115 minutes', now() - interval '110 minutes');

select is((select array_agg(right(order_id::text, 4)) from brief_auto_due() where order_id::text like '%39a%'),
  array['39a1'], '50 min left: listed; 1 h 10 min left: not yet');
update brief_drafts set finished_at = now() - interval '120 minutes' where order_id = '00000000-0000-0000-0000-0000000039a2';
select ok(exists (select 1 from brief_auto_due() where order_id = '00000000-0000-0000-0000-0000000039a2'),
  'exactly 1 hour left: listed');

select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'brief_auto_due'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1, 'one brief_auto_due, security invoker, search_path public, pg_temp');
select ok(has_function_privilege('service_role', 'brief_auto_due()', 'execute')
  and not has_function_privilege('anon', 'brief_auto_due()', 'execute')
  and not has_function_privilege('authenticated', 'brief_auto_due()', 'execute'), 'brief_auto_due: service_role only');

select * from finish();
rollback;
