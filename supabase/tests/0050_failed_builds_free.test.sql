-- 0050: failed builds don't count toward the owner's limit on a full version; stopped ones do; auto still starts one only
begin;
select plan(8);
insert into orders(id, token_hash, plan, stage, payment_state, build_plan) values
  ('00000000-0000-0000-0000-0000000050a1', 'h50a1', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000050a2', 'h50a2', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000050a3', 'h50a3', 'basic', 'full_build', 'released', '## Screens');
insert into path2_jobs(order_id, quote, state, first_session) values
  ('00000000-0000-0000-0000-0000000050a1', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_second', 'cs_1'),
  ('00000000-0000-0000-0000-0000000050a2', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_2'),
  ('00000000-0000-0000-0000-0000000050a3', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_3');

-- six builds of which one failed (#1027): one more
insert into builds(order_id, kind, from_stage, started_by, status)
select '00000000-0000-0000-0000-0000000050a1', 'build', 'full_build', 'owner', x from unnest(array['ok', 'ok', 'ok', 'failed', 'ok', 'ok']) x;
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a1', 'build', 'owner', 'My notes')), 'started',
  'six with one failed: one more');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a1', 'build', 'owner', null)), 'busy', 'still one at a time');
update builds set status = 'failed' where order_id = '00000000-0000-0000-0000-0000000050a1' and status = 'starting';
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a1', 'build', 'owner', null)), 'started',
  'that one failed too: try again');
update builds set status = 'ok' where order_id = '00000000-0000-0000-0000-0000000050a1' and status = 'starting';
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a1', 'build', 'owner', null)), 'limit', 'six that did not fail: limit');

-- up to the halfway check: three, stopped ones counted
insert into builds(order_id, kind, from_stage, started_by, status)
select '00000000-0000-0000-0000-0000000050a2', 'build', 'full_build', 'owner', x from unnest(array['failed', 'stopped', 'ok']) x;
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a2', 'build', 'owner', null)), 'started', 'a failed one is not counted');
update builds set status = 'stopped' where order_id = '00000000-0000-0000-0000-0000000050a2' and status = 'starting';
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a2', 'build', 'owner', null)), 'limit', 'stopped ones are');

-- auto never starts a second, even after a failure
insert into builds(order_id, kind, from_stage, started_by, status) values
  ('00000000-0000-0000-0000-0000000050a3', 'build', 'full_build', 'auto', 'failed');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000050a3', 'build', 'auto', null)), 'limit', 'auto: one, whatever came of it');

select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'start_build'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp'] and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')), 1,
  'still one start_build, security invoker, service_role only');
select * from finish();
rollback;
