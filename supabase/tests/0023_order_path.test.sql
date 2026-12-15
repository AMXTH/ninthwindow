-- 0023: stages past Approved, per-kind builds, the plan clock, rounds and the handover
begin;
select plan(123);

-- a: approved, 30-day plan (first build -> deliver); f: testing, Starter; g: testing, 2 weeks; h: testing (deliver fails);
-- b: delivered Starter with two queued rounds (Review Focus 3); p: delivered, paused 10 hours (plan clock);
-- d: delivered 2 weeks, plan ended, one testing round (handover path); k: delivered, to close; l: delivered with a
-- queued round, to close; m: delivered, closing (handover fails); n: delivered with a queued round (Stop);
-- c: approved (cancelled mid-build); e: brief; q: approved with a plan (clearing it)
insert into orders(id, token_hash, stage, plan, approved_at, build_plan, app_slug, delivered_at, plan_ends_at, paused_at, closing_at) values
  ('00000000-0000-0000-0000-00000000230a', 'h23a', 'approved', 'thirty_days', now() - interval '1 hour', 'plan a', null, null, null, null, null),
  ('00000000-0000-0000-0000-00000000230f', 'h23f', 'testing', 'starter', now() - interval '9 hours', 'plan f', 'nw-ffffffffff', null, null, null, null),
  ('00000000-0000-0000-0000-000000002310', 'h23g', 'testing', 'two_weeks', now() - interval '9 hours', 'plan g', 'nw-gggggggggg', null, null, null, null),
  ('00000000-0000-0000-0000-000000002311', 'h23h', 'testing', 'starter', now() - interval '9 hours', 'plan h', 'nw-hhhhhhhhhh', null, null, null, null),
  ('00000000-0000-0000-0000-00000000230b', 'h23b', 'delivered', 'starter', now() - interval '2 days', 'plan b', 'nw-bbbbbbbbbb', now() - interval '1 day', now() + interval '2 days', null, null),
  ('00000000-0000-0000-0000-000000002312', 'h23p', 'delivered', 'two_weeks', now() - interval '5 days', 'plan p', 'nw-pppppppppp', now() - interval '4 days', now() + interval '3 days', now() - interval '10 hours', null),
  ('00000000-0000-0000-0000-00000000230d', 'h23d', 'delivered', 'two_weeks', now() - interval '20 days', 'plan d', 'nw-dddddddddd', now() - interval '15 days', now() - interval '1 hour', null, null),
  ('00000000-0000-0000-0000-000000002313', 'h23k', 'delivered', 'starter', now() - interval '2 days', 'plan k', 'nw-kkkkkkkkkk', now() - interval '1 day', now() + interval '2 days', null, null),
  ('00000000-0000-0000-0000-000000002314', 'h23l', 'delivered', 'starter', now() - interval '2 days', 'plan l', 'nw-llllllllll', now() - interval '1 day', now() + interval '2 days', null, null),
  ('00000000-0000-0000-0000-000000002315', 'h23m', 'delivered', 'starter', now() - interval '2 days', 'plan m', 'nw-mmmmmmmmmm', now() - interval '1 day', now() + interval '2 days', null, now() - interval '1 hour'),
  ('00000000-0000-0000-0000-000000002316', 'h23n', 'delivered', 'starter', now() - interval '2 days', 'plan n', 'nw-nnnnnnnnnn', now() - interval '1 day', now() + interval '2 days', null, null),
  ('00000000-0000-0000-0000-00000000230c', 'h23c', 'approved', 'starter', now() - interval '1 hour', 'plan c', null, null, null, null, null),
  ('00000000-0000-0000-0000-00000000230e', 'h23e', 'brief', 'starter', null, 'plan e', null, null, null, null, null),
  ('00000000-0000-0000-0000-000000002317', 'h23q', 'approved', 'starter', now() - interval '1 hour', 'plan q', null, null, null, null, null),
  ('00000000-0000-0000-0000-000000002318', 'h23r', 'delivered', 'starter', now() - interval '3 days', 'plan r', 'nw-rrrrrrrrrr', now() - interval '2 days', now() + interval '1 day', null, now() - interval '9 hours'),
  ('00000000-0000-0000-0000-000000002319', 'h23t', 'testing', 'starter', now() - interval '9 hours', 'plan t', 'nw-tttttttttt', null, null, null, null),
  ('00000000-0000-0000-0000-00000000231a', 'h23s', 'declined', 'starter', now() - interval '9 hours', 'plan s', 'nw-ssssssssss', null, null, null, null);
-- r: delivered, handover ready 7 hours ago (final deliver fails); t: testing (cancelled mid first deliver); s: declined with a stale build
update orders set handover_ready_at = now() - interval '7 hours' where id = '00000000-0000-0000-0000-000000002318';
insert into builds(order_id, kind, from_stage, started_by, status, started_at) values
  ('00000000-0000-0000-0000-00000000231a', 'build', 'approved', 'owner', 'running', now() - interval '4 hours');
insert into rounds(order_id, number, status, sent_at, due_at) values
  ('00000000-0000-0000-0000-00000000230b', 1, 'queued', now() - interval '3 hours', now() + interval '21 hours'),
  ('00000000-0000-0000-0000-00000000230b', 2, 'queued', now() - interval '2 hours', now() + interval '22 hours'),
  ('00000000-0000-0000-0000-00000000230d', 1, 'delivered', now() - interval '10 days', now() - interval '9 days'),
  ('00000000-0000-0000-0000-00000000230d', 2, 'testing', now() - interval '5 hours', now() + interval '19 hours'),
  ('00000000-0000-0000-0000-000000002314', 1, 'queued', now() - interval '1 hour', now() + interval '23 hours'),
  ('00000000-0000-0000-0000-000000002316', 1, 'queued', now() - interval '1 hour', now() + interval '23 hours');

-- schema
select is((select string_agg(column_name || ':' || data_type, ',' order by column_name) from information_schema.columns
  where table_schema = 'public' and table_name = 'orders' and column_name in ('delivered_at', 'plan_ends_at', 'rounds_max',
    'rounds_per_day', 'paused_at', 'closing_at', 'handover_ready_at', 'handover_sent_at', 'handover_zip_path', 'hosted_until')),
  'closing_at:timestamp with time zone,delivered_at:timestamp with time zone,handover_ready_at:timestamp with time zone,'
  || 'handover_sent_at:timestamp with time zone,handover_zip_path:text,hosted_until:timestamp with time zone,'
  || 'paused_at:timestamp with time zone,plan_ends_at:timestamp with time zone,rounds_max:integer,rounds_per_day:integer',
  'orders has the order-path columns');
select is((select (handover_auto_hours, handover_extra)::text from settings where id = 1), '(3,"")', 'handover_auto_hours 3 (0031; it was 6), handover_extra empty');
update settings set handover_auto_hours = 6 where id = 1; -- the timings below were written for 6 hours
select throws_ok($$update settings set handover_auto_hours = 48 where id = 1$$, '23514', null, 'handover_auto_hours 48 refused');
select throws_ok($$update settings set handover_auto_hours = 0 where id = 1$$, '23514', null, 'handover_auto_hours 0 refused');
select throws_ok($$update settings set handover_extra = repeat('x', 2001) where id = 1$$, '23514', null, 'handover_extra over 2000 refused');
select lives_ok($$update settings set handover_extra = repeat('x', 2000) where id = 1$$, 'handover_extra of 2000 accepted');
update settings set handover_extra = '' where id = 1;
select throws_ok($$insert into builds(order_id, kind, from_stage, started_by, status, purpose) values ('00000000-0000-0000-0000-00000000230e', 'deliver', 'testing', 'owner', 'ok', 'later')$$,
  '23514', null, 'builds.purpose outside first/rounds/handover/final refused');
select throws_ok($$insert into builds(order_id, kind, from_stage, started_by, status, purpose) values ('00000000-0000-0000-0000-00000000230e', 'build', 'approved', 'owner', 'ok', 'first')$$,
  '23514', null, 'purpose on a non-deliver build refused');
select throws_ok($$insert into builds(order_id, kind, from_stage, started_by, status) values ('00000000-0000-0000-0000-00000000230e', 'deliver', 'testing', 'owner', 'ok')$$,
  '23514', null, 'a deliver build without a purpose refused');
select lives_ok($$insert into builds(order_id, kind, from_stage, started_by, status, purpose) values ('00000000-0000-0000-0000-00000000230e', 'deliver', 'testing', 'owner', 'ok', 'first')$$,
  'builds.kind accepts deliver');
delete from builds where order_id = '00000000-0000-0000-0000-00000000230e';
select ok((select relrowsecurity from pg_class where oid = 'public.rounds'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'rounds'), 'rounds: RLS on, no policies');
select throws_ok($$insert into rounds(order_id, number) values ('00000000-0000-0000-0000-00000000230b', 1)$$, '23505', null, 'round numbers unique per order');
select throws_ok($$insert into rounds(order_id, number, status) values ('00000000-0000-0000-0000-00000000230b', 9, 'lost')$$, '23514', null, 'round status checked');
select is((select (status, counted)::text from rounds where order_id = '00000000-0000-0000-0000-00000000230b' and number = 1), '(queued,t)', 'round defaults: counted');
select is((select public from storage.buckets where id = 'handovers'), false, 'handovers bucket private');

-- build: approved -> building -> testing, then deliver (first) on the 30-day plan
create temp table a1 as select * from start_build('00000000-0000-0000-0000-00000000230a', 'build', 'owner', null);
select is((select outcome from a1), 'started', 'build from approved: started');
select is((select (stage, app_slug ~ '^nw-[a-z]{10}$')::text from orders where id = '00000000-0000-0000-0000-00000000230a'), '(building,t)', 'stage building, slug set');
select is((select (kind, round_ids, purpose)::text from builds where id = (select build_id from a1)), '(build,{},)', 'build row: no rounds, no purpose');
select is(finish_build((select build_id from a1), true, 'https://p1.nw-x.pages.dev', 'sha1', 's'), 'testing', 'build ok: testing');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'round', 'owner', null)), 'wrong_stage', 'round at testing: wrong_stage');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'handover', 'owner', null)), 'wrong_stage', 'handover at testing: wrong_stage');
create temp table a2 as select * from start_build('00000000-0000-0000-0000-00000000230a', 'deliver', 'owner', null);
select is((select outcome from a2), 'started', 'deliver from testing: started');
select is((select (kind, purpose, from_stage)::text from builds where id = (select build_id from a2)), '(deliver,first,testing)', 'deliver purpose first');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000230a'), 'testing', 'deliver start leaves the stage at testing');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'build', 'owner', null)), 'busy', 'Send back while delivering: busy');
select is(finish_build((select build_id from a2), true, 'https://nw-aaaa.pages.dev', 'sha1', 'ok'), 'delivered', 'first deliver ok: delivered');
select is((select (stage, delivered_at = now(), app_url = 'https://' || app_slug || '.pages.dev')::text from orders where id = '00000000-0000-0000-0000-00000000230a'),
  '(delivered,t,t)', 'stage delivered, delivered_at now, app_url the production address');
select is((select (rounds_max, rounds_per_day, plan_ends_at = now() + interval '30 days')::text from orders where id = '00000000-0000-0000-0000-00000000230a'),
  '(,3,t)', '30 days: rounds_max null, 3 a day, plan ends in 30 days');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'build', 'owner', null)), 'wrong_stage', 'build after delivery: wrong_stage');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'deliver', 'owner', null)), 'nothing_to_deliver', 'deliver with nothing to deliver');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'round', 'owner', null)), 'no_rounds', 'round with no rounds: no_rounds');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230a', 'sketch', 'owner', null)), 'wrong_stage', 'sketch: wrong_stage (3a-3)');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230e', 'deliver', 'owner', null)), 'wrong_stage', 'deliver at brief: wrong_stage');

-- the other plans' rules
create temp table f1 as select * from start_build('00000000-0000-0000-0000-00000000230f', 'deliver', 'owner', null);
select is(finish_build((select build_id from f1), true, 'https://nw-ffffffffff.pages.dev', null, null), 'delivered', 'Starter delivered');
select is((select (rounds_max, rounds_per_day, plan_ends_at = now() + interval '72 hours')::text from orders where id = '00000000-0000-0000-0000-00000000230f'),
  '(3,,t)', 'Starter: 3 rounds, plan ends in 72 hours');
create temp table g1 as select * from start_build('00000000-0000-0000-0000-000000002310', 'deliver', 'owner', null);
select is(finish_build((select build_id from g1), true, 'https://nw-gggggggggg.pages.dev', null, null), 'delivered', '2 weeks delivered');
select is((select (rounds_max, rounds_per_day, plan_ends_at = now() + interval '14 days')::text from orders where id = '00000000-0000-0000-0000-000000002310'),
  '(14,,t)', '2 weeks: 14 rounds, plan ends in 14 days');

-- a failed deliver changes nothing but its build row
create temp table h1 as select * from start_build('00000000-0000-0000-0000-000000002311', 'deliver', 'owner', null);
select is(finish_build((select build_id from h1), false, null, null, 'deploy failed'), 'reverted', 'failed deliver: reverted');
select is((select (o.stage, o.delivered_at, o.plan_ends_at, b.status)::text from orders o, builds b where o.id = '00000000-0000-0000-0000-000000002311' and b.id = (select build_id from h1)),
  '(testing,,,failed)', 'failed deliver: still testing, nothing set, build failed');

-- Review Focus 3: two queued rounds build together; a round sent meanwhile waits; the clock stays paused
select lives_ok($$select plan_clock('00000000-0000-0000-0000-00000000230b')$$, 'plan_clock runs');
select is((select paused_at from orders where id = '00000000-0000-0000-0000-00000000230b'), now(), 'queued rounds pause the clock');
update orders set paused_at = now() - interval '10 hours' where id = '00000000-0000-0000-0000-00000000230b';
create temp table b1 as select * from start_build('00000000-0000-0000-0000-00000000230b', 'round', 'auto', null);
select is((select outcome from b1), 'started', 'round from delivered: started');
select is((select string_agg(status, ',' order by number) from rounds where order_id = '00000000-0000-0000-0000-00000000230b'), 'building,building', 'both queued rounds building');
select is((select round_ids from builds where id = (select build_id from b1)),
  (select array_agg(id order by number) from rounds where order_id = '00000000-0000-0000-0000-00000000230b'), 'round_ids are the two rounds');
select is((select stage from orders where id = '00000000-0000-0000-0000-00000000230b'), 'delivered', 'order stays delivered during a round (R3)');
insert into rounds(order_id, number, status, sent_at, due_at) values ('00000000-0000-0000-0000-00000000230b', 3, 'queued', now(), now() + interval '24 hours');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230b', 'deliver', 'owner', null)), 'busy', 'deliver while a round builds: busy');
select is(finish_build((select build_id from b1), true, 'https://r1.nw-bbbbbbbbbb.pages.dev', 'sha2', 's'), 'round_testing', 'round ok: round_testing');
select is((select string_agg(status, ',' order by number) from rounds where order_id = '00000000-0000-0000-0000-00000000230b'), 'testing,testing,queued',
  'rounds 1-2 testing; round 3, sent during the build, still queued');
select is((select (stage, preview_url)::text from orders where id = '00000000-0000-0000-0000-00000000230b'), '(delivered,https://r1.nw-bbbbbbbbbb.pages.dev)', 'round preview set, still delivered');
create temp table b2 as select * from start_build('00000000-0000-0000-0000-00000000230b', 'deliver', 'owner', null);
select is((select (b.purpose, b.round_ids = (select array_agg(id order by number) from rounds where order_id = '00000000-0000-0000-0000-00000000230b' and number in (1, 2)))::text
  from builds b where b.id = (select build_id from b2)), '(rounds,t)', 'deliver purpose rounds, covering rounds 1-2 only');
select is(finish_build((select build_id from b2), true, 'https://nw-bbbbbbbbbb.pages.dev', 'sha2', 's'), 'round_delivered', 'round deliver ok: round_delivered');
select is((select string_agg(status || ':' || (delivered_at is not null), ',' order by number) from rounds where order_id = '00000000-0000-0000-0000-00000000230b'),
  'delivered:true,delivered:true,queued:false', 'rounds 1-2 delivered; round 3 still queued');
select is((select (paused_at = now() - interval '10 hours', plan_ends_at = now() + interval '2 days')::text from orders where id = '00000000-0000-0000-0000-00000000230b'),
  '(t,t)', 'clock still paused (round 3 queued), plan end unchanged');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230b', 'handover', 'owner', null)), 'rounds_open', 'handover with a queued round: rounds_open');
create temp table b3 as select * from start_build('00000000-0000-0000-0000-00000000230b', 'round', 'auto', null);
select is((select round_ids from builds where id = (select build_id from b3)),
  (select array_agg(id) from rounds where order_id = '00000000-0000-0000-0000-00000000230b' and number = 3), 'next run takes round 3');
select is(finish_build((select build_id from b3), false, null, null, 'boom'), 'reverted', 'round failed: reverted');
select is((select (r.status, o.stage)::text from rounds r join orders o on o.id = r.order_id where r.order_id = '00000000-0000-0000-0000-00000000230b' and r.number = 3),
  '(queued,delivered)', 'failed round back to queued, order delivered');
create temp table b4 as select * from start_build('00000000-0000-0000-0000-00000000230b', 'round', 'auto', null);
select is(finish_build((select build_id from b4), true, 'https://r3.nw-bbbbbbbbbb.pages.dev', 'sha3', 's'), 'round_testing', 'round 3 ok');
create temp table b5 as select * from start_build('00000000-0000-0000-0000-00000000230b', 'deliver', 'owner', null);
select is(finish_build((select build_id from b5), true, 'https://nw-bbbbbbbbbb.pages.dev', 'sha3', 's'), 'round_delivered', 'round 3 delivered');
select is((select (paused_at, plan_ends_at = now() + interval '2 days 10 hours')::text from orders where id = '00000000-0000-0000-0000-00000000230b'),
  '(,t)', 'queue empty: clock resumes, plan end 10 hours later');

-- plan_clock: paused 10 hours, resumes -> the plan ends 10 hours later
select lives_ok($$select plan_clock('00000000-0000-0000-0000-000000002312')$$, 'plan_clock with no open round');
select is((select (plan_ends_at = now() + interval '3 days 10 hours', paused_at)::text from orders where id = '00000000-0000-0000-0000-000000002312'),
  '(t,)', 'paused 10 hours, resumed: plan ends 10 hours later, clock running');
select lives_ok($$select plan_clock('00000000-0000-0000-0000-000000002312')$$, 'plan_clock again');
select is((select plan_ends_at from orders where id = '00000000-0000-0000-0000-000000002312'), now() + interval '3 days 10 hours', 'a running clock is not moved again');

-- a round's Send back: a round in testing goes back to building with the next run
insert into rounds(order_id, number, status, sent_at, due_at) values ('00000000-0000-0000-0000-000000002313', 1, 'testing', now() - interval '2 hours', now() + interval '22 hours');
create temp table k0 as select * from start_build('00000000-0000-0000-0000-000000002313', 'round', 'owner', 'logo bigger');
select is((select (b.note, r.status)::text from builds b, rounds r where b.id = (select build_id from k0) and r.id = b.round_ids[1]),
  '("logo bigger",building)', 'round in testing sent back: building again, with the note');
select is(finish_build((select build_id from k0), true, 'https://r9.nw-kkkkkkkkkk.pages.dev', null, null), 'round_testing', 'sent-back round ok');
create temp table k1 as select * from start_build('00000000-0000-0000-0000-000000002313', 'deliver', 'owner', null);
select is(finish_build((select build_id from k1), true, 'https://nw-kkkkkkkkkk.pages.dev', null, null), 'round_delivered', 'k: round delivered');

-- close_job
select is(close_job('00000000-0000-0000-0000-000000002313', 'client'), 'closing', 'close_job: closing');
select is((select closing_at from orders where id = '00000000-0000-0000-0000-000000002313'), now(), 'closing_at set');
select is((select detail->>'by' from order_events where order_id = '00000000-0000-0000-0000-000000002313' and kind = 'job_closing'), 'client', 'job_closing event');
select is(close_job('00000000-0000-0000-0000-000000002313', 'owner'), 'already', 'close_job twice: already');
select is(close_job('00000000-0000-0000-0000-00000000230e', 'owner'), 'wrong_stage', 'close_job at brief: wrong_stage');
select is(close_job('00000000-0000-0000-0000-0000000023ff', 'owner'), 'wrong_stage', 'close_job on an unknown order: wrong_stage');
select is(close_job('00000000-0000-0000-0000-000000002314', 'owner'), 'closing', 'l closes with a round still queued');

-- handover_candidates: k (closing), not d (a round in testing), l (queued round), b (plan running), m (closing, fine)
select is((select array_agg(order_id::text order by order_id::text) from handover_candidates() where order_id::text like '00000000-0000-0000-0000-000000002%'),
  array['00000000-0000-0000-0000-000000002313', '00000000-0000-0000-0000-000000002315'],
  'candidates: k and m (closing, nothing open); not d (testing round), l (queued round), b (plan running)');
-- rounds sent before closing are still built (l)
create temp table l1 as select * from start_build('00000000-0000-0000-0000-000000002314', 'round', 'auto', null);
select is((select outcome from l1), 'started', 'a round queued before closing still builds');
select is((select stage from orders where id = '00000000-0000-0000-0000-000000002314'), 'delivered', 'l stays delivered');

-- d: a testing round blocks the handover; delivered, the ended plan makes it a candidate
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230d', 'handover', 'owner', null)), 'rounds_open', 'handover with a testing round: rounds_open');
create temp table d1 as select * from start_build('00000000-0000-0000-0000-00000000230d', 'deliver', 'owner', null);
select is(finish_build((select build_id from d1), true, 'https://nw-dddddddddd.pages.dev', null, null), 'round_delivered', 'd: round 2 delivered');
select ok(exists (select 1 from handover_candidates() where order_id = '00000000-0000-0000-0000-00000000230d'), 'd: plan ended, queue empty: a candidate');
create temp table d2 as select * from start_build('00000000-0000-0000-0000-00000000230d', 'handover', 'auto', null);
select is((select outcome from d2), 'started', 'handover: started');
select is((select (stage, closing_at = now())::text from orders where id = '00000000-0000-0000-0000-00000000230d'), '(delivered,t)', 'handover start: still delivered, closing_at set');
select ok(not exists (select 1 from handover_candidates() where order_id = '00000000-0000-0000-0000-00000000230d'), 'd: not a candidate while its handover builds');
select is(finish_build((select build_id from d2), true, 'https://handover.nw-dddddddddd.pages.dev', 'sha', 's'), 'handover_ready', 'handover ok: handover_ready');
select is((select (stage, handover_ready_at = now(), handover_zip_path = 'nw-dddddddddd/handover-b' || (select build_id from d2) || '.zip')::text
  from orders where id = '00000000-0000-0000-0000-00000000230d'), '(delivered,t,t)', 'handover ready: zip path recorded, still delivered');
select ok(not exists (select 1 from handover_candidates() where order_id = '00000000-0000-0000-0000-00000000230d'), 'd: handover made, no longer a candidate');
select is((select outcome from start_build('00000000-0000-0000-0000-00000000230d', 'round', 'owner', null)), 'wrong_stage', 'no round once the handover is ready');

-- handover_remind_due / handover_send_due (handover_auto_hours 6)
select ok(not exists (select 1 from handover_remind_due() where order_id = '00000000-0000-0000-0000-00000000230d'), 'just ready: no reminder yet');
update orders set handover_ready_at = now() - interval '5 hours 30 minutes' where id = '00000000-0000-0000-0000-00000000230d';
select ok(exists (select 1 from handover_remind_due() where order_id = '00000000-0000-0000-0000-00000000230d'), '5.5 h after ready: remind');
select ok(not exists (select 1 from handover_send_due() where order_id = '00000000-0000-0000-0000-00000000230d'), '5.5 h after ready: not sent yet');
update orders set handover_ready_at = now() - interval '6 hours' where id = '00000000-0000-0000-0000-00000000230d';
select is((select (number, plan)::text from handover_send_due() where order_id = '00000000-0000-0000-0000-00000000230d'),
  (select (number, plan)::text from orders where id = '00000000-0000-0000-0000-00000000230d'), '6 h after ready: send due, with number and plan');

-- Send to client: deliver final -> complete
create temp table d3 as select * from start_build('00000000-0000-0000-0000-00000000230d', 'deliver', 'owner', null);
select is((select purpose from builds where id = (select build_id from d3)), 'final', 'deliver after handover ready: final');
select ok(not exists (select 1 from handover_send_due() where order_id = '00000000-0000-0000-0000-00000000230d'), 'no auto-send while the final deliver is open');
select is(finish_build((select build_id from d3), true, 'https://nw-dddddddddd.pages.dev', 'sha', 's'), 'complete', 'final deliver ok: complete');
select is((select (stage, handover_sent_at = now(), hosted_until = now() + interval '30 days')::text from orders where id = '00000000-0000-0000-0000-00000000230d'),
  '(complete,t,t)', 'complete: sent now, hosted 30 days');
select ok(not exists (select 1 from handover_send_due() where order_id = '00000000-0000-0000-0000-00000000230d'), 'sent: no longer due');

-- a failed handover returns to delivered, keeps closing, and is left to the owner
create temp table m1 as select * from start_build('00000000-0000-0000-0000-000000002315', 'handover', 'auto', null);
select is(finish_build((select build_id from m1), false, null, null, 'zip failed'), 'reverted', 'handover failed: reverted');
select is((select (stage, handover_ready_at, closing_at is not null)::text from orders where id = '00000000-0000-0000-0000-000000002315'),
  '(delivered,,t)', 'failed handover: delivered, not ready, still closing');
select ok(not exists (select 1 from handover_candidates() where order_id = '00000000-0000-0000-0000-000000002315'), 'a failed handover is not retried by the hourly job');

-- Stop on a round build: its rounds back to queued
create temp table n1 as select * from start_build('00000000-0000-0000-0000-000000002316', 'round', 'owner', null);
select is((select outcome from stop_build('00000000-0000-0000-0000-000000002316')), 'stopped', 'stop a round build');
select is((select (r.status, o.stage)::text from rounds r join orders o on o.id = r.order_id where r.order_id = '00000000-0000-0000-0000-000000002316'),
  '(queued,delivered)', 'stopped round back to queued, order delivered');

-- Review Focus 4: the order is cancelled while its build runs; the late report changes nothing
create temp table c1 as select * from start_build('00000000-0000-0000-0000-00000000230c', 'build', 'owner', null);
update orders set stage = 'declined' where id = '00000000-0000-0000-0000-00000000230c';
select is(finish_build((select build_id from c1), true, 'https://p.nw-c.pages.dev', 'sha', 'ok'), 'already', 'report after cancel: already');
select is((select (status, summary)::text from builds where id = (select build_id from c1)), '(failed,stage_changed)', 'build marked failed: stage_changed');
select is((select (stage, preview_url)::text from orders where id = '00000000-0000-0000-0000-00000000230c'), '(declined,)', 'stage still declined, no preview');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-00000000230c' and kind in ('build_ok', 'build_failed')), 0,
  'no build_ok or build_failed event (nothing for the owner to check)');

-- the handover is not rebuilt once ready; a failed final deliver is not retried or alerted by the hourly job
select is((select outcome from start_build('00000000-0000-0000-0000-000000002318', 'handover', 'auto', null)), 'wrong_stage', 'handover already ready: wrong_stage');
select ok(exists (select 1 from handover_send_due() where order_id = '00000000-0000-0000-0000-000000002318'), 'r: ready 7 h ago: send due');
create temp table r1 as select * from start_build('00000000-0000-0000-0000-000000002318', 'deliver', 'auto', null);
select is(finish_build((select build_id from r1), false, null, null, 'deploy failed'), 'reverted', 'final deliver failed: reverted');
select ok(not exists (select 1 from handover_send_due() where order_id = '00000000-0000-0000-0000-000000002318'), 'failed final deliver: not due for auto-send');
select ok(not exists (select 1 from handover_remind_due() where order_id = '00000000-0000-0000-0000-000000002318'), 'failed final deliver: no reminder either');

-- stage guard on a first deliver
create temp table t1 as select * from start_build('00000000-0000-0000-0000-000000002319', 'deliver', 'owner', null);
update orders set stage = 'declined' where id = '00000000-0000-0000-0000-000000002319';
select is(finish_build((select build_id from t1), true, 'https://nw-tttttttttt.pages.dev', 'sha', 'ok'), 'already', 'first deliver after cancel: already');
select is((select (stage, delivered_at is null)::text from orders where id = '00000000-0000-0000-0000-000000002319'), '(declined,t)', 'still declined, not delivered');

-- fail_stale_builds: a stale build of a declined order is failed but not returned (no alert)
create temp table st as select * from fail_stale_builds(3);
select is((select (status, summary)::text from builds where order_id = '00000000-0000-0000-0000-00000000231a'), '(failed,stage_changed)', 'stale build of a declined order is failed');
select ok(not exists (select 1 from st where order_id = '00000000-0000-0000-0000-00000000231a'), 'and not returned to the hourly job');

-- set_build_plan: blank or null clears the plan
select is(set_build_plan('00000000-0000-0000-0000-000000002317', '   '), true, 'blank plan saved');
select is((select build_plan from orders where id = '00000000-0000-0000-0000-000000002317'), null, 'blank clears the plan');
select is(set_build_plan('00000000-0000-0000-0000-000000002317', null), true, 'null plan accepted');

-- grants: the new functions are service_role only
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('plan_clock', 'close_job', 'handover_candidates', 'handover_send_due', 'handover_remind_due', 'start_build', 'finish_build', 'stop_build', 'set_build_plan')
    and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('plan_clock', 'close_job', 'handover_candidates', 'handover_send_due', 'handover_remind_due', 'start_build', 'finish_build', 'stop_build', 'set_build_plan')
    and has_function_privilege('service_role', p.oid, 'execute')) = 9,
  'anon and authenticated cannot run the order-path functions; service_role can run all 9');
set local role anon;
select throws_ok($$select public.plan_clock('00000000-0000-0000-0000-0000000023ff')$$, '42501', null, 'anon cannot call plan_clock');
select throws_ok($$select public.close_job('00000000-0000-0000-0000-0000000023ff', 'x')$$, '42501', null, 'anon cannot call close_job');
select throws_ok($$select public.handover_candidates()$$, '42501', null, 'anon cannot call handover_candidates');
select throws_ok($$select public.handover_send_due()$$, '42501', null, 'anon cannot call handover_send_due');
select throws_ok($$select public.handover_remind_due()$$, '42501', null, 'anon cannot call handover_remind_due');
reset role;

select * from finish();
rollback;
