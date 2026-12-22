-- 0048: the owner can run the robot on a full version at the halfway check and while finishing
begin;
select plan(9);
insert into orders(id, token_hash, plan, stage, payment_state, build_plan) values
  ('00000000-0000-0000-0000-0000000048a1', 'h48a1', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000048a2', 'h48a2', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000048a3', 'h48a3', 'basic', 'full_build', 'released', '## Screens');
insert into path2_jobs(order_id, quote, state, first_session) values
  ('00000000-0000-0000-0000-0000000048a1', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_second', 'cs_1'),
  ('00000000-0000-0000-0000-0000000048a2', '{"totalCents": 26900, "halfCents": 13500}', 'finishing', 'cs_2'),
  ('00000000-0000-0000-0000-0000000048a3', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_first', null);

select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a1', 'build', 'auto', null)), 'wrong_stage',
  'auto never starts one at the halfway check');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a1', 'build', 'owner', 'Fix the dial')), 'started',
  'the owner can, at the halfway check');
select is((select b.note || '/' || o.stage || '/' || j.state from builds b join orders o on o.id = b.order_id
  join path2_jobs j on j.order_id = o.id where o.id = '00000000-0000-0000-0000-0000000048a1'), 'Fix the dial/full_build/awaiting_second',
  'the note is kept; the order and the job do not move');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a1', 'build', 'owner', null)), 'busy', 'one at a time');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a2', 'build', 'owner', null)), 'started',
  'and while finishing');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a3', 'build', 'owner', null)), 'wrong_stage',
  'not before the first half is paid');

update builds set status = 'failed' where order_id = '00000000-0000-0000-0000-0000000048a1';
insert into builds(order_id, kind, from_stage, started_by, status)
select '00000000-0000-0000-0000-0000000048a1', 'build', 'full_build', 'owner', 'ok' from generate_series(1, 4);
select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a1', 'build', 'owner', null)), 'started', 'a sixth');
update builds set status = 'failed' where order_id = '00000000-0000-0000-0000-0000000048a1';
select is((select outcome from start_build('00000000-0000-0000-0000-0000000048a1', 'build', 'owner', null)), 'limit', 'a seventh: limit');

select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'start_build'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp'] and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')), 1,
  'still one start_build, security invoker, service_role only');
select * from finish();
rollback;
