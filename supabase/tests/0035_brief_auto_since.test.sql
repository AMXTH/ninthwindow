-- 0035: brief_auto_due lists only drafts finished at or after settings.brief_auto_since (no auto-send of drafts ready before deploy)
begin;
select plan(8);

-- the column: timestamptz, not null, default now(); the settings row has a value no later than now
select is((select data_type || ',' || is_nullable || ',' || column_default from information_schema.columns
  where table_schema = 'public' and table_name = 'settings' and column_name = 'brief_auto_since'),
  'timestamp with time zone,NO,now()', 'brief_auto_since: timestamptz, not null, default now()');
select ok((select brief_auto_since <= now() from settings where id = 1), 'the settings row took the moment the migration ran');
select throws_ok($$update settings set brief_auto_since = null where id = 1$$, '23502', null, 'brief_auto_since null refused');

-- s1: draft finished 4 h ago; s2: draft finished 2 h 30 min ago; s3: draft finished 90 min ago. All paid, all waiting
-- for their first brief; with a 2-hour wait all are inside the auto-send window (1 h or less left, or overdue).
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000035a1', 'h35a1', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000035a2', 'h35a2', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000035a3', 'h35a3', 'basic', 'submitted', 'held');
insert into brief_drafts(order_id, n, status, brief_md, created_at, finished_at) values
  ('00000000-0000-0000-0000-0000000035a1', 1, 'ready', '# A1', now() - interval '245 minutes', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-0000000035a2', 1, 'ready', '# A2', now() - interval '155 minutes', now() - interval '150 minutes'),
  ('00000000-0000-0000-0000-0000000035a3', 1, 'ready', '# A3', now() - interval '95 minutes', now() - interval '90 minutes');

-- deployed 2 hours ago: only the drafts finished since (s3) are listed
update settings set brief_auto_hours = 2, brief_auto_since = now() - interval '2 hours' where id = 1;
select is((select array_agg(right(order_id::text, 4) order by due_at) from brief_auto_due() where order_id::text like '%35a%'),
  array['35a3'], 'since 2 h ago: s1 and s2 (ready before) are left out, s3 is listed');

-- a draft finished exactly at the cutoff counts
update settings set brief_auto_since = (select finished_at from brief_drafts where order_id = '00000000-0000-0000-0000-0000000035a2')
  where id = 1;
select is((select array_agg(right(order_id::text, 4) order by due_at) from brief_auto_due() where order_id::text like '%35a%'),
  array['35a2', '35a3'], 'a draft finished at brief_auto_since is listed');

-- an earlier cutoff lists them all, soonest first (as 0031)
update settings set brief_auto_since = now() - interval '1 day' where id = 1;
select is((select array_agg(right(order_id::text, 4) order by due_at) from brief_auto_due() where order_id::text like '%35a%'),
  array['35a1', '35a2', '35a3'], 'since a day ago: all three, soonest first');

-- signature and grants kept
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'brief_auto_due'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1, 'one brief_auto_due, security invoker, search_path public, pg_temp');
select ok(has_function_privilege('service_role', 'brief_auto_due()', 'execute')
  and not has_function_privilege('anon', 'brief_auto_due()', 'execute')
  and not has_function_privilege('authenticated', 'brief_auto_due()', 'execute'), 'brief_auto_due: service_role only');

select * from finish();
rollback;
