-- 0043: the robot's head start on the full version (start_build 'build' at stage full_build, finish_build 'full_ready')
begin;
select plan(40);

-- h1: in_progress with a plan (the main flow); h2: awaiting_first; h3: in_progress, no plan; h4: in_progress (fails, then
-- the owner tries again); h5: in_progress, the client stops while it runs; h6: in_progress, the order moves
-- on (declined); h7: in_progress (stop_build); h8: approved (a Path 1 build is unchanged)
insert into orders(id, token_hash, plan, stage, payment_state, build_plan) values
  ('00000000-0000-0000-0000-0000000043a1', 'h43a1', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000043a2', 'h43a2', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000043a3', 'h43a3', 'basic', 'full_build', 'released', null),
  ('00000000-0000-0000-0000-0000000043a4', 'h43a4', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000043a5', 'h43a5', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000043a6', 'h43a6', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000043a7', 'h43a7', 'basic', 'full_build', 'released', '## Screens'),
  ('00000000-0000-0000-0000-0000000043a8', 'h43a8', 'basic', 'approved', 'captured', '## Screens');
insert into path2_jobs(order_id, quote, state, first_session) values
  ('00000000-0000-0000-0000-0000000043a1', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a1'),
  ('00000000-0000-0000-0000-0000000043a2', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_first', null),
  ('00000000-0000-0000-0000-0000000043a3', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a3'),
  ('00000000-0000-0000-0000-0000000043a4', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a4'),
  ('00000000-0000-0000-0000-0000000043a5', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a5'),
  ('00000000-0000-0000-0000-0000000043a6', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a6'),
  ('00000000-0000-0000-0000-0000000043a7', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a7');

-- h1: started by 'auto'; the stage stays full_build; a slug is set; the event says head_start
create temp table s1 as select * from start_build('00000000-0000-0000-0000-0000000043a1', 'build', 'auto', null);
select is((select outcome from s1), 'started', 'in progress with a plan: started');
select is((select o.stage || '/' || (o.app_slug is not null)::text from orders o where o.id = '00000000-0000-0000-0000-0000000043a1'),
  'full_build/true', 'the stage stays full_build, the slug is set');
select is((select kind || '/' || from_stage || '/' || started_by || '/' || status from builds where id = (select build_id from s1)),
  'build/full_build/auto/starting', 'a build row from full_build, by auto');
select is((select (detail ->> 'head_start') from order_events where order_id = '00000000-0000-0000-0000-0000000043a1'
  and kind = 'build_started'), 'true', 'build_started says head_start');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a1', 'build', 'owner', null)), 'busy',
  'a second while it runs: busy');

-- h1 finishes ok: full_ready; only the build row changes
select is(finish_build((select build_id from s1), true, 'https://b1.nw-abcdefghij.pages.dev', null, 'Built the full version'),
  'full_ready', 'ok: full_ready');
select is((select status || '/' || preview_url || '/' || summary from builds where id = (select build_id from s1)),
  'ok/https://b1.nw-abcdefghij.pages.dev/Built the full version', 'the build keeps its preview and summary');
select is((select o.stage || '/' || coalesce(o.preview_url, 'none') || '/' || j.state from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000043a1'), 'full_build/none/in_progress', 'the order and the job do not move');
select is((select detail ->> 'head_start' from order_events where order_id = '00000000-0000-0000-0000-0000000043a1'
  and kind = 'build_ok'), 'true', 'build_ok says head_start');
select is(finish_build((select build_id from s1), true, 'https://b1.nw-abcdefghij.pages.dev', null, null), 'already', 'a repeat report: already');

-- one by auto, ever (a retried webhook); the owner may start more, three in all
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a1', 'build', 'auto', null)), 'limit', 'a second auto: limit');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a1', 'build', 'owner', 'Again')), 'started', 'the owner: a second');
select is(finish_build((select max(id) from builds where order_id = '00000000-0000-0000-0000-0000000043a1'), false, null, null, 'x'),
  'reverted', 'the second fails');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a1', 'build', 'owner', null)), 'started', 'the owner: a third');
select is(finish_build((select max(id) from builds where order_id = '00000000-0000-0000-0000-0000000043a1'), false, null, null, 'x'),
  'reverted', 'the third fails');
update builds set status = 'ok' where order_id = '00000000-0000-0000-0000-0000000043a1'; -- failed ones are not counted (0050)
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a1', 'build', 'owner', null)), 'limit', 'a fourth: limit');

-- h2: the first half not paid yet: wrong_stage; h3: no plan
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a2', 'build', 'auto', null)), 'wrong_stage',
  'awaiting_first: wrong_stage');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a3', 'build', 'auto', null)), 'no_plan', 'no plan: no_plan');
select is((select count(*)::int from builds where order_id in ('00000000-0000-0000-0000-0000000043a2', '00000000-0000-0000-0000-0000000043a3')),
  0, 'refusals write no build');

-- h4: a failed head start: reverted, the stage stays full_build (never put back to a from_stage), build_failed head_start;
-- the owner can start it again
create temp table s4 as select * from start_build('00000000-0000-0000-0000-0000000043a4', 'build', 'auto', null);
select is(finish_build((select build_id from s4), false, null, null, 'tests_failed'), 'reverted', 'failed: reverted');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000043a4'), 'full_build', 'failed: the stage stays');
select is((select detail ->> 'head_start' from order_events where order_id = '00000000-0000-0000-0000-0000000043a4'
  and kind = 'build_failed'), 'true', 'build_failed says head_start');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a4', 'build', 'owner', null)), 'started',
  'after a failed auto head start the owner can start one');

-- h5: the client stops while it runs: the head start is still kept (the owner sends them what's built)
create temp table s5 as select * from start_build('00000000-0000-0000-0000-0000000043a5', 'build', 'auto', null);
select is(path2_stop('00000000-0000-0000-0000-0000000043a5', 'in_progress'), 'stopped', 'the client stops mid-build');
select is(finish_build((select build_id from s5), true, 'https://b5.nw-abcdefghij.pages.dev', null, null), 'full_ready',
  'stopped (stage complete): the head start is still kept');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000043a5'), 'complete', 'the stage stays complete');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000043a5', 'build', 'owner', null)), 'wrong_stage',
  'stopped: no new head start (stage complete is not a build stage)');

-- h6: the order moves on to another stage while it runs: dropped as 0040
create temp table s6 as select * from start_build('00000000-0000-0000-0000-0000000043a6', 'build', 'auto', null);
update orders set stage = 'declined' where id = '00000000-0000-0000-0000-0000000043a6';
select is(finish_build((select build_id from s6), true, 'https://b6.nw-abcdefghij.pages.dev', null, null), 'already', 'moved on: already');
select is((select status || '/' || summary from builds where id = (select build_id from s6)), 'failed/stage_changed', 'dropped: stage_changed');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000043a6'), 'declined', 'the stage is left alone');

-- h7: stop_build leaves the stage at full_build
create temp table s7 as select * from start_build('00000000-0000-0000-0000-0000000043a7', 'build', 'owner', null);
select is((select outcome from stop_build('00000000-0000-0000-0000-0000000043a7')), 'stopped', 'Stop: stopped');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000043a7'), 'full_build', 'stopped: the stage stays full_build');
select is((select status from builds where id = (select build_id from s7)), 'stopped', 'the build is stopped');

-- h8: a Path 1 build is unchanged: building, then testing
create temp table s8 as select * from start_build('00000000-0000-0000-0000-0000000043a8', 'build', 'auto', null);
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000043a8'), 'building', 'Path 1: building');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000043a8' and kind = 'build_started'
  and detail ? 'head_start'), 0, 'Path 1: no head_start in the event');
select is(finish_build((select build_id from s8), true, 'https://b8.nw-abcdefghij.pages.dev', null, null), 'testing', 'Path 1: testing');
select is((select stage || '/' || preview_url from orders where id = '00000000-0000-0000-0000-0000000043a8'),
  'testing/https://b8.nw-abcdefghij.pages.dev', 'Path 1: the order takes the preview');

-- the hourly job never auto-builds or hands over a head start
select is((select count(*)::int from auto_build_candidates() where order_id::text like '00000000-0000-0000-0000-0000000043%'), 0,
  'no head start order is an auto-build candidate');
select is((select count(*)::int from handover_send_due() where order_id::text like '00000000-0000-0000-0000-0000000043%'), 0,
  'no head start order is due an auto handover');

-- still one start_build and one finish_build, security invoker, service_role only
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('start_build', 'finish_build')
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
  and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute')
  and not has_function_privilege('authenticated', p.oid, 'execute')), 2,
  'start_build and finish_build: one each, security invoker, search_path public, pg_temp, service_role only');

select * from finish();
rollback;
