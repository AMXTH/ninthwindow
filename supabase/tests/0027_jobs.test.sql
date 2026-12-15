-- 0027: the hourly and daily jobs' lists, and the end of hosting
begin;
select plan(34);

-- auto rounds (settings.auto_build_hours 6): a1 a queued round 7 h old; a2 the same plus a round in testing; a3 a queued
-- round 2 h old; a4 a queued round 7 h old with a flagged note not ruled on; a5 a queued round 7 h old that a failed
-- round build covered; a6 a queued round 7 h old with a deliver build running; a7 handover ready
-- promises: p1 approved 50 h ago, not delivered; p2 approved 10 h ago; p3 delivered (late, already); p4 testing 50 h,
-- refunding; p5 delivered, a round due an hour ago; p6 delivered, a round delivered after its due time
-- hosting: h1 ends in 3 days; h2 in 10 days; h3 in 3 days, its email sent; h4 ended an hour ago (a zip); h5 ends
-- tomorrow; h6 ends in 3 days, no client email
update settings set auto_build_hours = 6 where id = 1; -- 3 since 0031; these timings were written for 6
insert into orders(id, token_hash, stage, plan, approved_at, app_slug, delivered_at, client_email, payment_state, hosted_until, handover_zip_path) values
  ('00000000-0000-0000-0000-0000000027a1', 'h27a1', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaaa', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027a2', 'h27a2', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaab', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027a3', 'h27a3', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaac', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027a4', 'h27a4', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaad', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027a5', 'h27a5', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaae', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027a6', 'h27a6', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaaf', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027a7', 'h27a7', 'delivered', 'starter', now() - interval '3 days', 'nw-aaaaaaaaag', now() - interval '2 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027b1', 'h27p1', 'approved', 'starter', now() - interval '50 hours', null, null, 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027b2', 'h27p2', 'approved', 'starter', now() - interval '10 hours', null, null, 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027b3', 'h27p3', 'delivered', 'starter', now() - interval '60 hours', 'nw-pppppppppc', now() - interval '1 hour', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027b4', 'h27p4', 'testing', 'starter', now() - interval '50 hours', 'nw-pppppppppd', null, 'a@x.test', 'refunding', null, null),
  ('00000000-0000-0000-0000-0000000027b5', 'h27p5', 'delivered', 'starter', now() - interval '5 days', 'nw-pppppppppe', now() - interval '4 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027b6', 'h27p6', 'delivered', 'starter', now() - interval '5 days', 'nw-pppppppppf', now() - interval '4 days', 'a@x.test', 'captured', null, null),
  ('00000000-0000-0000-0000-0000000027c1', 'h27h1', 'complete', 'starter', now() - interval '40 days', 'nw-hhhhhhhhha', now() - interval '38 days', 'a@x.test', 'captured', now() + interval '3 days', 'nw-hhhhhhhhha/handover-b1.zip'),
  ('00000000-0000-0000-0000-0000000027c2', 'h27h2', 'complete', 'starter', now() - interval '40 days', 'nw-hhhhhhhhhb', now() - interval '38 days', 'a@x.test', 'captured', now() + interval '10 days', 'nw-hhhhhhhhhb/handover-b2.zip'),
  ('00000000-0000-0000-0000-0000000027c3', 'h27h3', 'complete', 'starter', now() - interval '40 days', 'nw-hhhhhhhhhc', now() - interval '38 days', 'a@x.test', 'captured', now() + interval '3 days', 'nw-hhhhhhhhhc/handover-b3.zip'),
  ('00000000-0000-0000-0000-0000000027c4', 'h27h4', 'complete', 'starter', now() - interval '70 days', 'nw-hhhhhhhhhd', now() - interval '68 days', 'a@x.test', 'captured', now() - interval '1 hour', 'nw-hhhhhhhhhd/handover-b4.zip'),
  ('00000000-0000-0000-0000-0000000027c5', 'h27h5', 'complete', 'starter', now() - interval '40 days', 'nw-hhhhhhhhhe', now() - interval '38 days', 'a@x.test', 'captured', now() + interval '1 day', 'nw-hhhhhhhhhe/handover-b5.zip'),
  ('00000000-0000-0000-0000-0000000027c6', 'h27h6', 'complete', 'starter', now() - interval '40 days', 'nw-hhhhhhhhhf', now() - interval '38 days', null, 'captured', now() + interval '3 days', null);
update orders set handover_ready_at = now() - interval '1 hour' where id = '00000000-0000-0000-0000-0000000027a7';
insert into order_events(order_id, kind, detail) values
  ('00000000-0000-0000-0000-0000000027c3', 'email_hosting_ending', jsonb_build_object('sent_at', now() - interval '1 day'));

create temp table rr as with ins as (
  insert into rounds(order_id, number, status, sent_at, due_at, delivered_at) values
    ('00000000-0000-0000-0000-0000000027a1', 1, 'queued', now() - interval '7 hours', now() + interval '17 hours', null),
    ('00000000-0000-0000-0000-0000000027a2', 1, 'testing', now() - interval '9 hours', now() + interval '15 hours', null),
    ('00000000-0000-0000-0000-0000000027a2', 2, 'queued', now() - interval '7 hours', now() + interval '17 hours', null),
    ('00000000-0000-0000-0000-0000000027a3', 1, 'queued', now() - interval '2 hours', now() + interval '22 hours', null),
    ('00000000-0000-0000-0000-0000000027a4', 1, 'queued', now() - interval '7 hours', now() + interval '17 hours', null),
    ('00000000-0000-0000-0000-0000000027a5', 1, 'queued', now() - interval '7 hours', now() + interval '17 hours', null),
    ('00000000-0000-0000-0000-0000000027a6', 1, 'queued', now() - interval '7 hours', now() + interval '17 hours', null),
    ('00000000-0000-0000-0000-0000000027a7', 1, 'queued', now() - interval '7 hours', now() + interval '17 hours', null),
    ('00000000-0000-0000-0000-0000000027b5', 1, 'building', now() - interval '25 hours', now() - interval '1 hour', null),
    ('00000000-0000-0000-0000-0000000027b6', 1, 'delivered', now() - interval '30 hours', now() - interval '6 hours', now() - interval '5 hours')
  returning id, order_id
) select id, order_id from ins;
insert into notes(round_id, order_id, position, text, flagged, flag_reason)
  select id, order_id, 1, 'Make it a game', true, 'new feature' from rr where order_id = '00000000-0000-0000-0000-0000000027a4';
insert into builds(order_id, kind, from_stage, started_by, status, round_ids)
  select order_id, 'round', 'delivered', 'auto', 'failed', array[id] from rr where order_id = '00000000-0000-0000-0000-0000000027a5';
insert into builds(order_id, kind, from_stage, started_by, status, purpose) values
  ('00000000-0000-0000-0000-0000000027a6', 'deliver', 'delivered', 'owner', 'running', 'rounds');

-- auto_round_candidates
select is((select array_agg(order_id::text order by order_id::text) from auto_round_candidates() where order_id::text like '00000000-0000-0000-0000-0000000027%'),
  array['00000000-0000-0000-0000-0000000027a1'], 'auto rounds: only a1 (not testing, too new, unruled, failed before, open build, handover ready)');
select is((select (number, plan)::text from auto_round_candidates() where order_id = '00000000-0000-0000-0000-0000000027a1'),
  (select (number, plan)::text from orders where id = '00000000-0000-0000-0000-0000000027a1'), 'auto rounds: number and plan');
update notes set ruling = 'let_through' where order_id = '00000000-0000-0000-0000-0000000027a4';
select ok(exists (select 1 from auto_round_candidates() where order_id = '00000000-0000-0000-0000-0000000027a4'), 'a4: a candidate once the owner ruled');
update rounds set status = 'delivered', delivered_at = now() where order_id = '00000000-0000-0000-0000-0000000027a2' and number = 1;
select ok(exists (select 1 from auto_round_candidates() where order_id = '00000000-0000-0000-0000-0000000027a2'), 'a2: a candidate once nothing is in testing');
update settings set auto_build_hours = 8 where id = 1;
select ok(not exists (select 1 from auto_round_candidates() where order_id = '00000000-0000-0000-0000-0000000027a1'), 'auto_build_hours 8: a1 not yet');
update settings set auto_build_hours = null where id = 1;
select is((select count(*)::int from auto_round_candidates()), 0, 'auto_build_hours null: none');
update settings set auto_build_hours = 6 where id = 1;

-- missed_promises
select is((select array_agg(order_id::text || '/' || coalesce(round_number::text, '-') order by order_id::text)
  from missed_promises() where order_id::text like '00000000-0000-0000-0000-0000000027%'),
  array['00000000-0000-0000-0000-0000000027b1/-', '00000000-0000-0000-0000-0000000027b5/1'],
  'missed: p1 (first build) and p5 round 1; not new, delivered, refunding or a delivered round');
select is((select round_id from missed_promises() where order_id = '00000000-0000-0000-0000-0000000027b5'),
  (select id from rr where order_id = '00000000-0000-0000-0000-0000000027b5'), 'the round id is given');
select is((select round_id from missed_promises() where order_id = '00000000-0000-0000-0000-0000000027b1'), null, 'no round for a first build');
update orders set stage = 'testing' where id = '00000000-0000-0000-0000-0000000027b2';
select ok(not exists (select 1 from missed_promises() where order_id = '00000000-0000-0000-0000-0000000027b2'), 'testing within 48 h: not missed');

-- cleanups_given_up
insert into studio_cleanups(id, slug, reason, status, attempts, tried_at, created_at) values
  (92701, 'nw-ccccccccca', 'expired', 'failed', 5, now() - interval '2 hours', now() - interval '3 days'),
  (92702, 'nw-cccccccccb', 'expired', 'failed', 3, now() - interval '2 hours', now()),
  (92703, 'nw-cccccccccc', 'deleted', 'running', 5, now() - interval '2 hours', now()),
  (92704, 'nw-cccccccccd', 'refunded', 'running', 5, now() - interval '10 minutes', now()),
  (92705, 'nw-ccccccccce', 'expired', 'done', 5, now() - interval '2 hours', now());
select is((select array_agg(id order by id) from cleanups_given_up() where id between 92701 and 92799), array[92701, 92703]::bigint[],
  'given up: failed at 5 tries, and running at 5 tries for over an hour');
select is((select (slug, reason, attempts)::text from cleanups_given_up() where id = 92701), '(nw-ccccccccca,expired,5)', 'slug, reason and tries');
select is((select created_epoch from cleanups_given_up() where id = 92701),
  (select floor(extract(epoch from created_at))::bigint from studio_cleanups where id = 92701), 'created_epoch: created_at in whole seconds');
insert into owner_alerts(order_id, kind, dedupe_key, priority, title)
  select null, 'cleanup_failed', 'cleanup_failed:92701:' || created_epoch, 1, 'Clean-up failed' from cleanups_given_up() where id = 92701;
select ok(not exists (select 1 from cleanups_given_up() where id = 92701), 'alerted already: not listed again');
-- queued again (a slug's test order deleted later): created_at resets, so giving up again lists it again
select lives_ok($$select queue_cleanup('nw-ccccccccca', 'deleted')$$, 're-queued');
update studio_cleanups set status = 'failed', attempts = 5, tried_at = now() - interval '2 hours' where id = 92701;
select ok(exists (select 1 from cleanups_given_up() where id = 92701), 're-queued and given up again: listed again (a new key)');

-- hosting_ending_due
select is((select array_agg(order_id::text order by order_id::text) from hosting_ending_due() where order_id::text like '00000000-0000-0000-0000-0000000027%'),
  array['00000000-0000-0000-0000-0000000027c1', '00000000-0000-0000-0000-0000000027c5'],
  'hosting ending: h1 and h5 (not in 10 days, sent, ended, or no email)');
select is((select hosted_until from hosting_ending_due() where order_id = '00000000-0000-0000-0000-0000000027c1'),
  (select hosted_until from orders where id = '00000000-0000-0000-0000-0000000027c1'), 'with hosted_until');
select is(claim_order_email('00000000-0000-0000-0000-0000000027c1', 'email_hosting_ending'), true, 'claimed');
select ok(exists (select 1 from hosting_ending_due() where order_id = '00000000-0000-0000-0000-0000000027c1'), 'claimed but not sent: still listed');
select lives_ok($$select mark_order_email_sent('00000000-0000-0000-0000-0000000027c1', 'email_hosting_ending')$$, 'marked sent');
select ok(not exists (select 1 from hosting_ending_due() where order_id = '00000000-0000-0000-0000-0000000027c1'), 'sent: not listed again');

-- hosting_expired_due and expire_hosting
select is((select array_agg((order_id, slug)::text order by order_id::text) from hosting_expired_due() where order_id::text like '00000000-0000-0000-0000-0000000027%'),
  array['(00000000-0000-0000-0000-0000000027c4,nw-hhhhhhhhhd)'], 'hosting ended: h4 with its slug');
update orders set hosted_until = now() - interval '1 hour' where id = '00000000-0000-0000-0000-0000000027a1';
select ok(not exists (select 1 from hosting_expired_due() where order_id = '00000000-0000-0000-0000-0000000027a1'),
  'hosted_until past on a delivered (not complete) order: not listed');
update orders set hosted_until = null where id = '00000000-0000-0000-0000-0000000027a1';
select is(expire_hosting('00000000-0000-0000-0000-0000000027c5'), false, 'expire_hosting before the end: false');
select is(expire_hosting('00000000-0000-0000-0000-0000000027ff'), false, 'expire_hosting on an unknown order: false');
select is(expire_hosting('00000000-0000-0000-0000-0000000027c4'), true, 'expire_hosting: true');
select is((select handover_zip_path from orders where id = '00000000-0000-0000-0000-0000000027c4'), null, 'zip path cleared');
select is((select (reason, status, attempts)::text from studio_cleanups where slug = 'nw-hhhhhhhhhd'), '(expired,pending,0)', 'clean-up queued: expired');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000027c4' and kind = 'hosting_expired'
  and detail = '{"slug": "nw-hhhhhhhhhd", "zip": true}'::jsonb), 'hosting_expired event');
select is(expire_hosting('00000000-0000-0000-0000-0000000027c4'), false, 'expire_hosting again: false');
select ok(not exists (select 1 from hosting_expired_due() where order_id = '00000000-0000-0000-0000-0000000027c4'), 'expired: not listed again');

-- grants: the new functions are service_role only
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('auto_round_candidates', 'missed_promises', 'cleanups_given_up', 'hosting_ending_due', 'hosting_expired_due', 'expire_hosting')
    and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('auto_round_candidates', 'missed_promises', 'cleanups_given_up', 'hosting_ending_due', 'hosting_expired_due', 'expire_hosting')
    and has_function_privilege('service_role', p.oid, 'execute')) = 6,
  'anon and authenticated cannot run the job functions; service_role can run all 6');
set local role anon;
select throws_ok($$select public.expire_hosting('00000000-0000-0000-0000-0000000027ff')$$, '42501', null, 'anon cannot call expire_hosting');
reset role;

select * from finish();
rollback;
