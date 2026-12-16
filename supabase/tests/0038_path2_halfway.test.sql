-- 0038: the halfway check (path2_halfway), the client's stop at any point after the start (path2_stop), the second half to 'finishing', path2_deliver,
-- and 'finishing' counting as a busy slot
begin;
select plan(58);

-- a known slot count: no other jobs, 2 slots
delete from path2_jobs;
update settings set path2_slots = 2 where id = 1;

-- b1: in_progress (the halfway check); b2: awaiting_second (stop); b3: awaiting_second (paid -> finishing, then deliver);
-- b4: queued (path2_start against the slots); b5: in_progress (bad input); b6: no job;
-- b7: brief, offered (choose_full against the slots); b8: in_progress (stop mid-build); b9: finishing (stop while
-- finishing); b10: awaiting_first (too early for the client's stop)
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000038b1', 'h38b1', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000038b2', 'h38b2', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000038b3', 'h38b3', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000038b4', 'h38b4', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000038b5', 'h38b5', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000038b6', 'h38b6', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000038b7', 'h38b7', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000038b8', 'h38b8', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000038b9', 'h38b9', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-000000038b10', 'h38b10', 'basic', 'full_build', 'released');
insert into path2_jobs(order_id, quote, state, first_session, second_session) values
  ('00000000-0000-0000-0000-0000000038b1', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_b1', null),
  ('00000000-0000-0000-0000-0000000038b2', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_second', 'cs_b2', 'cs_b2s'),
  ('00000000-0000-0000-0000-0000000038b3', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_second', 'cs_b3', 'cs_b3s'),
  ('00000000-0000-0000-0000-0000000038b4', '{"totalCents": 26900, "halfCents": 13500}', 'queued', null, null),
  ('00000000-0000-0000-0000-0000000038b5', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_b5', null),
  ('00000000-0000-0000-0000-0000000038b7', '{"totalCents": 26900, "halfCents": 13500}', 'offered', null, null),
  ('00000000-0000-0000-0000-0000000038b8', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_b8', null),
  ('00000000-0000-0000-0000-0000000038b9', '{"totalCents": 26900, "halfCents": 13500}', 'finishing', 'cs_b9', 'cs_b9s'),
  ('00000000-0000-0000-0000-000000038b10', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_first', 'cs_b10', null);

-- the state check takes the two new states
select is((select count(*)::int from pg_constraint where conrelid = 'public.path2_jobs'::regclass and conname = 'path2_jobs_state_check'
  and pg_get_constraintdef(oid) like '%finishing%' and pg_get_constraintdef(oid) like '%stopped%'), 1,
  'path2_jobs.state accepts finishing and stopped');
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'path2_jobs'
  and column_name in ('halfway_preview', 'halfway_done', 'halfway_left', 'halfway_at', 'app_url', 'delivered_at', 'stopped_at',
  'stopped_from')), 8, 'the eight new columns');

-- path2_halfway: bad input writes nothing
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'http://example.com', array['Home'], array['Settings']), 'bad_input',
  'a preview that is not https: bad_input');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'https://example.com/' || repeat('a', 490), array['Home'], array['Settings']),
  'bad_input', 'a preview over 500 characters: bad_input');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'https://example.com', array[]::text[], array['Settings']), 'bad_input',
  'nothing built: bad_input');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'https://example.com', array['Home'], null), 'bad_input',
  'no left list: bad_input');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'https://example.com',
  array['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'], array['Settings']), 'bad_input', 'eleven lines: bad_input');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'https://example.com', array['Home', repeat('x', 161)], array['Settings']),
  'bad_input', 'a line over 160 characters: bad_input');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b5', 'https://example.com', array['Home', '  '], array['Settings']),
  'bad_input', 'a blank line: bad_input');
select is((select state || '/' || (halfway_preview is null)::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000038b5'),
  'in_progress/true', 'bad input: nothing written');

-- path2_halfway: in_progress -> awaiting_second, the check stored
select is(path2_halfway('00000000-0000-0000-0000-0000000038b1', 'https://preview.example.com/b1', array['Home', 'Log a plant'],
  array['Reminders']), 'sent', 'in_progress: sent');
select is((select state || '|' || halfway_preview || '|' || array_to_string(halfway_done, ',') || '|' || array_to_string(halfway_left, ',')
    || '|' || (halfway_at is not null)::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000038b1'),
  'awaiting_second|https://preview.example.com/b1|Home,Log a plant|Reminders|true', 'sent: awaiting_second, the check kept');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000038b1' and kind = 'path2_halfway'), 1,
  'sent: one path2_halfway event');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b1', 'https://preview.example.com/other', array['X'], array['Y']), 'already',
  'a repeat: already');
select is((select halfway_preview from path2_jobs where order_id = '00000000-0000-0000-0000-0000000038b1'), 'https://preview.example.com/b1',
  'a repeat changes nothing');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b4', 'https://example.com', array['Home'], array['Settings']), 'wrong_state',
  'queued: wrong_state');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b6', 'https://example.com', array['Home'], array['Settings']), 'no_job',
  'no job: no_job');
select is((select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace and proname = 'path2_ready'), 0,
  'path2_ready is gone (the halfway check replaced it)');

-- path2_stop: the client stops at any point after the start (in_progress, awaiting_second, finishing) -> stopped,
-- stage complete, the state they stopped at kept. p_from is the state their page showed: 'changed' when the job moved on.
select is(path2_stop('00000000-0000-0000-0000-0000000038b2', 'in_progress'), 'changed', 'the page showed another state: changed');
select is((select j.state || '/' || o.stage || '/' || (select count(*) from order_events e where e.order_id = o.id and e.kind = 'path2_stopped')
  from orders o join path2_jobs j on j.order_id = o.id where o.id = '00000000-0000-0000-0000-0000000038b2'),
  'awaiting_second/full_build/0', 'changed: nothing written');
select is(path2_stop('00000000-0000-0000-0000-0000000038b5', null), 'changed', 'no state from the page: changed');
select is(path2_stop('00000000-0000-0000-0000-0000000038b2', 'awaiting_second'), 'stopped', 'awaiting_second: stopped');
select is((select o.stage || '/' || j.state || '/' || (j.stopped_at is not null)::text || '/' || j.stopped_from from orders o
  join path2_jobs j on j.order_id = o.id where o.id = '00000000-0000-0000-0000-0000000038b2'),
  'complete/stopped/true/awaiting_second', 'stopped: stage complete, stopped_at, stopped_from');
select is((select (detail ->> 'by') || '/' || (detail ->> 'from') from order_events
  where order_id = '00000000-0000-0000-0000-0000000038b2' and kind = 'path2_stopped'),
  'client/awaiting_second', 'path2_stopped event: by client, from the state they stopped at');
select is(path2_stop('00000000-0000-0000-0000-0000000038b2', 'awaiting_second'), 'already', 'a repeat: already');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000038b2' and kind = 'path2_stopped'), 1,
  'a repeat writes nothing');
select is(path2_stop('00000000-0000-0000-0000-0000000038b8', 'in_progress'), 'stopped', 'in_progress: stopped (mid-build)');
select is((select o.stage || '/' || j.state || '/' || j.stopped_from from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000038b8'), 'complete/stopped/in_progress', 'in_progress: stopped_from in_progress');
select is(path2_halfway('00000000-0000-0000-0000-0000000038b8', 'https://example.com', array['Home'], array['Settings']), 'wrong_state',
  'stopped mid-build: no halfway check after it');
select is(path2_paid('00000000-0000-0000-0000-0000000038b8', 'first', 13500, 'cs_b8'), 'wrong_state',
  'stopped mid-build: a late payment is wrong_state (refund_needed)');
select is(path2_stop('00000000-0000-0000-0000-0000000038b9', 'finishing'), 'stopped', 'finishing: stopped');
select is((select o.stage || '/' || j.state || '/' || j.stopped_from from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000038b9'), 'complete/stopped/finishing', 'finishing: stopped_from finishing');
select is(path2_deliver('00000000-0000-0000-0000-0000000038b9', 'https://app.example.com/b9'), 'wrong_state',
  'stopped while finishing: no deliver after it');
select is(path2_stop('00000000-0000-0000-0000-000000038b10', 'awaiting_first'), 'wrong_state', 'awaiting_first: wrong_state (before the start)');
select is(path2_stop('00000000-0000-0000-0000-0000000038b4', 'queued'), 'wrong_state', 'queued: wrong_state (before the start)');
select is(path2_stop('00000000-0000-0000-0000-0000000038b7', 'offered'), 'wrong_state', 'offered: wrong_state');
select is(path2_stop('00000000-0000-0000-0000-0000000038b6', 'in_progress'), 'no_job', 'no job: no_job');
-- paying after stopping changes nothing: the existing path2_paid_unexpected path (refund_needed in the webhook)
select is(path2_paid('00000000-0000-0000-0000-0000000038b2', 'second', 13400, 'cs_b2s'), 'wrong_state', 'paid after stopping: wrong_state');
select is((select o.stage || '/' || j.state || '/' || (j.second_paid_at is null)::text from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000038b2'), 'complete/stopped/true', 'paid after stopping: still stopped, nothing paid');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000038b2' and kind = 'path2_paid_unexpected'), 1,
  'paid after stopping: a path2_paid_unexpected event');

-- path2_paid second half -> finishing (not complete); the stage stays full_build
select is(path2_paid('00000000-0000-0000-0000-0000000038b3', 'second', 13400, 'cs_b3s'), 'paid', 'second half: paid');
select is((select o.stage || '/' || j.state || '/' || (j.second_paid_at is not null)::text from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000038b3'), 'full_build/finishing/true', 'second half: finishing, stage still full_build');
-- the pay-vs-stop race: a stop sent from a page still showing the halfway check ("the second half is never charged")
-- lands after the second half was paid: changed, not stopped, so the client is never charged and stopped
select is(path2_stop('00000000-0000-0000-0000-0000000038b3', 'awaiting_second'), 'changed', 'paid just before a stop from the halfway check: changed');
select is((select j.state || '/' || (select count(*) from order_events e where e.order_id = j.order_id and e.kind = 'path2_stopped')
  from path2_jobs j where j.order_id = '00000000-0000-0000-0000-0000000038b3'), 'finishing/0', 'changed: still finishing, nothing stopped');

-- finishing still takes a slot: b1 (awaiting_second), b3 (finishing), b5 (in_progress) and b10 (awaiting_first) fill 4 slots
update settings set path2_slots = 4 where id = 1;
select is(path2_start('00000000-0000-0000-0000-0000000038b4'), 'full', 'finishing counts as busy: path2_start full');
select is(choose_full('00000000-0000-0000-0000-0000000038b7'), 'queued', 'finishing counts as busy: choose_full queues');
-- stopped frees its slot: b2, b8 and b9 are not counted, so 4 busy < 5 slots
update settings set path2_slots = 5 where id = 1;
select is(path2_start('00000000-0000-0000-0000-0000000038b4'), 'started', 'stopped frees its slot: path2_start started');

-- path2_deliver: finishing -> complete, stage complete, the app link kept
select is(path2_deliver('00000000-0000-0000-0000-0000000038b3', 'ftp://example.com'), 'bad_input', 'an app link that is not https: bad_input');
select is(path2_deliver('00000000-0000-0000-0000-0000000038b3', 'https://example.com/' || repeat('a', 490)), 'bad_input',
  'an app link over 500 characters: bad_input');
select is(path2_deliver('00000000-0000-0000-0000-0000000038b3', 'https://app.example.com/b3'), 'delivered', 'finishing: delivered');
select is((select o.stage || '/' || j.state || '/' || j.app_url || '/' || (j.delivered_at is not null)::text from orders o
  join path2_jobs j on j.order_id = o.id where o.id = '00000000-0000-0000-0000-0000000038b3'),
  'complete/complete/https://app.example.com/b3/true', 'delivered: complete, stage complete, the link kept');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000038b3' and kind = 'path2_delivered'), 1,
  'delivered: one path2_delivered event');
select is(path2_deliver('00000000-0000-0000-0000-0000000038b3', 'https://app.example.com/other'), 'already', 'a repeat: already');
select is(path2_deliver('00000000-0000-0000-0000-0000000038b1', 'https://app.example.com/b1'), 'wrong_state', 'awaiting_second: wrong_state');
select is(path2_deliver('00000000-0000-0000-0000-0000000038b6', 'https://app.example.com/b6'), 'no_job', 'no job: no_job');
select is(path2_stop('00000000-0000-0000-0000-0000000038b3', 'complete'), 'wrong_state', 'complete: wrong_state (nothing left to stop)');
select is(path2_stop('00000000-0000-0000-0000-0000000038b3', 'finishing'), 'changed', 'delivered while the page showed finishing: changed');

-- grants and shape
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('path2_halfway', 'path2_stop', 'path2_deliver', 'path2_paid', 'path2_start', 'choose_full')
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
  and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute')
  and not has_function_privilege('authenticated', p.oid, 'execute')), 6,
  'the six functions: security invoker, search_path public, pg_temp, service_role only');

select * from finish();
rollback;
