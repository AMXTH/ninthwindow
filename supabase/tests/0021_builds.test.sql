-- 0021: builds table, build columns and the build state functions
begin;
select plan(77);

-- a: approved 7h ago with a plan; b: approved 7h ago, no plan; c: brief; d: testing (has an app_slug);
-- e: delivered; f: approved 5h ago with a plan; g: approved 7h ago with an earlier stopped build; h: approved 1h ago with a plan
insert into orders(id, token_hash, stage, approved_at, build_plan, app_slug) values
  ('00000000-0000-0000-0000-00000000210a', 'h21a', 'approved', now() - interval '7 hours', 'plan a', null),
  ('00000000-0000-0000-0000-00000000210b', 'h21b', 'approved', now() - interval '7 hours', null, null),
  ('00000000-0000-0000-0000-00000000210c', 'h21c', 'brief', null, 'plan c', null),
  ('00000000-0000-0000-0000-00000000210d', 'h21d', 'testing', now() - interval '30 hours', 'plan d', 'nw-aaaaaaaaaa'),
  ('00000000-0000-0000-0000-00000000210e', 'h21e', 'delivered', now() - interval '30 hours', 'plan e', null),
  ('00000000-0000-0000-0000-00000000210f', 'h21f', 'approved', now() - interval '5 hours', 'plan f', null),
  ('00000000-0000-0000-0000-000000002110', 'h21g', 'approved', now() - interval '7 hours', 'plan g', null),
  ('00000000-0000-0000-0000-000000002111', 'h21h', 'approved', now() - interval '1 hour', 'plan h', null);
insert into builds(order_id, kind, from_stage, started_by, status, finished_at) values ('00000000-0000-0000-0000-000000002110', 'build', 'approved', 'owner', 'stopped', now());

-- columns and build_due_at (a generated column fills itself for any row, including rows that existed before the migration)
select is((select build_due_at - approved_at from orders where id = '00000000-0000-0000-0000-00000000210a'), interval '48 hours', 'build_due_at = approved_at + 48 hours');
select is((select build_due_at from orders where id = '00000000-0000-0000-0000-00000000210c'), null, 'build_due_at is null before approval');
select is((select auto_build_hours from settings where id = 1), 3, 'auto_build_hours is 3 (0031; it was 6)');
update settings set auto_build_hours = 6 where id = 1; -- the timings below were written for 6 hours
select throws_ok($$update settings set auto_build_hours = 48 where id = 1$$, '23514', null, 'auto_build_hours 48 refused');
select throws_ok($$update settings set auto_build_hours = 0 where id = 1$$, '23514', null, 'auto_build_hours 0 refused');
select ok((select relrowsecurity from pg_class where oid = 'public.builds'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'builds'), 'builds: RLS on, no policies');
select ok(new_slug() ~ '^nw-[a-z]{10}$', 'new_slug shape');

-- auto_build_candidates: approved >= 6h ago, no builds of any kind
select is((select array_agg(order_id::text order by order_id) from auto_build_candidates()), array['00000000-0000-0000-0000-00000000210a'::text, '00000000-0000-0000-0000-00000000210b'::text],
  'candidates: a and b (7h, no builds); not f (5h), g (earlier stopped build), h or other stages');
select is((select has_plan from auto_build_candidates() where order_id = '00000000-0000-0000-0000-00000000210a'), true, 'candidate a has a plan');
select is((select has_plan from auto_build_candidates() where order_id = '00000000-0000-0000-0000-00000000210b'), false, 'candidate b has no plan');
select is((select (number, plan)::text from auto_build_candidates() where order_id = '00000000-0000-0000-0000-00000000210a'), (select (number, plan)::text from orders where id = '00000000-0000-0000-0000-00000000210a'),
  'candidate carries number and plan');
update settings set auto_build_hours = null where id = 1;
select is((select count(*)::int from auto_build_candidates()), 0, 'no candidates when auto_build_hours is null');
update settings set auto_build_hours = 6 where id = 1;

-- start_build
create temp table s1 as select * from start_build('00000000-0000-0000-0000-00000000210a', 'build', 'owner', null);
select is((select outcome from s1), 'started', 'start_build from approved: started');
select ok((select build_id from s1) is not null, 'start_build returns a build id');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000210a'), 'building', 'stage is building');
select ok((select app_slug from orders where id = '00000000-0000-0000-0000-00000000210a') ~ '^nw-[a-z]{10}$', 'app_slug assigned');
select is((select from_stage from builds where id = (select build_id from s1)), 'approved', 'from_stage recorded');
select is((select (detail->>'kind', detail->>'by')::text from order_events where order_id = '00000000-0000-0000-0000-00000000210a' and kind = 'build_started'), '(build,owner)',
  'build_started event');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000210a', 'build', 'owner', null)), 'busy', 'second start_build: busy');
select throws_ok($$insert into builds(order_id, kind, from_stage, started_by) values ('00000000-0000-0000-0000-00000000210a', 'build', 'approved', 'owner')$$, '23505', null,
  'a second open build is refused by the unique index');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000210b', 'build', 'owner', null)), 'no_plan', 'no plan: no_plan');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000210c', 'build', 'owner', null)), 'wrong_stage', 'brief stage: wrong_stage');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000021ff', 'build', 'owner', null)), 'not_found', 'unknown order: not_found');

-- build_run_started
select is(build_run_started((select build_id from s1), 4242), true, 'build_run_started: true');
select is((select (status, run_id)::text from builds where id = (select build_id from s1)), '(running,4242)', 'running with run_id');
select is(build_run_started((select build_id from s1), 4343), false, 'second build_run_started: false');

-- finish_build ok, then Send back keeps the slug
create temp table slug1 as select app_slug from orders where id = '00000000-0000-0000-0000-00000000210a';
select is(finish_build((select build_id from s1), true, 'https://r0.nw-x.pages.dev', 'sha1', 's'), 'testing', 'finish ok: testing');
select is((select (stage, preview_url)::text from orders where id = '00000000-0000-0000-0000-00000000210a'), '(testing,https://r0.nw-x.pages.dev)', 'stage testing, preview_url set');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000210a' and kind = 'build_ok'), 1, 'build_ok event');
select is((select (status, commit_sha)::text from builds where id = (select build_id from s1)), '(ok,sha1)', 'build row ok with commit');
select is(finish_build((select build_id from s1), true, 'x', 'y', 'z'), 'already', 'finish on a closed build: already');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000210a', 'build', 'owner', 'again')), 'started', 'Send back (testing -> building): started');
select is((select app_slug from orders where id = '00000000-0000-0000-0000-00000000210a'), (select app_slug from slug1), 'app_slug unchanged after Send back');
select is((select from_stage from builds where order_id = '00000000-0000-0000-0000-00000000210a' and status = 'starting'), 'testing', 'from_stage testing');

-- finish_build failure reverts to from_stage
select is(finish_build((select id from builds where order_id = '00000000-0000-0000-0000-00000000210a' and status = 'starting'), false, null, null, 'boom'), 'reverted',
  'finish failed: reverted');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000210a'), 'testing', 'stage back to testing');
select is((select detail->>'summary' from order_events where order_id = '00000000-0000-0000-0000-00000000210a' and kind = 'build_failed'), 'boom', 'build_failed event');

-- d already has a slug: Send back keeps it
select is((select outcome from start_build('00000000-0000-0000-0000-00000000210d', 'build', 'auto', null)), 'started', 'd: start from testing');
select is((select app_slug from orders where id = '00000000-0000-0000-0000-00000000210d'), 'nw-aaaaaaaaaa', 'existing app_slug kept');
select is(finish_build((select id from builds where order_id = '00000000-0000-0000-0000-00000000210d' and status = 'starting'), false, null, null, 'boom'), 'reverted', 'd: failed');

-- set_build_plan, then stop_build on b
select is(set_build_plan('00000000-0000-0000-0000-00000000210b', 'plan b'), true, 'set_build_plan at approved: true');
select is((select build_plan from orders where id = '00000000-0000-0000-0000-00000000210b'), 'plan b', 'plan saved');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000210b' and kind = 'build_plan_saved'), 1, 'build_plan_saved event');
select is(set_build_plan('00000000-0000-0000-0000-00000000210e', 'x'), false, 'set_build_plan at delivered: false');
select is((select build_plan from orders where id = '00000000-0000-0000-0000-00000000210e'), 'plan e', 'delivered plan untouched');
create temp table s2 as select * from start_build('00000000-0000-0000-0000-00000000210b', 'build', 'owner', null);
select is(build_run_started((select build_id from s2), 777), true, 'b running');
select is((select (outcome, run_id)::text from stop_build('00000000-0000-0000-0000-00000000210b')), '(stopped,777)', 'stop_build: stopped with run_id');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000210b'), 'approved', 'stage back to approved');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000210b' and kind = 'build_stopped'), 1, 'build_stopped event');
select is(finish_build((select build_id from s2), true, 'https://p', 'sha', 's'), 'already', 'finish after stop: already');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000210b'), 'approved', 'stage still approved after late report');
select is((select preview_url from orders where id = '00000000-0000-0000-0000-00000000210b'), null, 'late report did not set preview_url');
select is((select outcome from stop_build('00000000-0000-0000-0000-00000000210b')), 'none', 'stop_build with nothing open: none');

-- fail_stale_builds: h started 4h ago, f started 1h ago
select is((select outcome from start_build('00000000-0000-0000-0000-000000002111', 'build', 'auto', null)), 'started', 'h: started');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000210f', 'build', 'auto', null)), 'started', 'f: started');
update builds set started_at = now() - interval '4 hours' where order_id = '00000000-0000-0000-0000-000000002111' and status = 'starting';
update builds set started_at = now() - interval '1 hour' where order_id = '00000000-0000-0000-0000-00000000210f' and status = 'starting';
select is((select (order_id::text, number, plan)::text from fail_stale_builds(3)),
  (select (id::text, number, plan)::text from orders where id = '00000000-0000-0000-0000-000000002111'), 'fail_stale_builds(3) returns the 4h-old build''s order');
select is((select (status, summary)::text from builds where order_id = '00000000-0000-0000-0000-000000002111'), '(failed,no_report)', 'stale build failed with no_report');
select is((select stage from orders where id = '00000000-0000-0000-0000-000000002111'), 'approved', 'stale: stage reverted');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000210f'), 'building', 'fresh build left alone');
select is((select count(*)::int from fail_stale_builds(3)), 0, 'nothing more stale');

-- grants: no function is executable by anon or authenticated; service_role runs all 8
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('new_slug', 'start_build', 'build_run_started', 'finish_build', 'stop_build', 'fail_stale_builds', 'auto_build_candidates', 'set_build_plan')
    and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('new_slug', 'start_build', 'build_run_started', 'finish_build', 'stop_build', 'fail_stale_builds', 'auto_build_candidates', 'set_build_plan')
    and has_function_privilege('service_role', p.oid, 'execute')) = 8,
  'anon and authenticated cannot run the build functions; service_role can run all 8');
set local role anon;
select throws_ok($$select public.new_slug()$$, '42501', null, 'anon cannot call new_slug');
select throws_ok($$select public.start_build('00000000-0000-0000-0000-0000000021ff', 'build', 'owner', null)$$, '42501', null, 'anon cannot call start_build');
select throws_ok($$select public.build_run_started(1, 1)$$, '42501', null, 'anon cannot call build_run_started');
select throws_ok($$select public.finish_build(1, true, null, null, null)$$, '42501', null, 'anon cannot call finish_build');
select throws_ok($$select public.stop_build('00000000-0000-0000-0000-0000000021ff')$$, '42501', null, 'anon cannot call stop_build');
select throws_ok($$select public.fail_stale_builds(3)$$, '42501', null, 'anon cannot call fail_stale_builds');
select throws_ok($$select public.auto_build_candidates()$$, '42501', null, 'anon cannot call auto_build_candidates');
select throws_ok($$select public.set_build_plan('00000000-0000-0000-0000-0000000021ff', 'x')$$, '42501', null, 'anon cannot call set_build_plan');
reset role;
set local role authenticated;
select throws_ok($$select public.new_slug()$$, '42501', null, 'authenticated cannot call new_slug');
select throws_ok($$select public.start_build('00000000-0000-0000-0000-0000000021ff', 'build', 'owner', null)$$, '42501', null, 'authenticated cannot call start_build');
select throws_ok($$select public.build_run_started(1, 1)$$, '42501', null, 'authenticated cannot call build_run_started');
select throws_ok($$select public.finish_build(1, true, null, null, null)$$, '42501', null, 'authenticated cannot call finish_build');
select throws_ok($$select public.stop_build('00000000-0000-0000-0000-0000000021ff')$$, '42501', null, 'authenticated cannot call stop_build');
select throws_ok($$select public.fail_stale_builds(3)$$, '42501', null, 'authenticated cannot call fail_stale_builds');
select throws_ok($$select public.auto_build_candidates()$$, '42501', null, 'authenticated cannot call auto_build_candidates');
select throws_ok($$select public.set_build_plan('00000000-0000-0000-0000-0000000021ff', 'x')$$, '42501', null, 'authenticated cannot call set_build_plan');
reset role;

select * from finish();
rollback;
