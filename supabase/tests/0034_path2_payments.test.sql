-- 0034: path2_start, path2_ready, path2_cancel, path2_paid
begin;
select plan(36);

-- a known slot count: no other jobs, 2 slots
delete from path2_jobs;
update settings set path2_slots = 2 where id = 1;

-- g1: queued; g2: in_progress (busy); g3: queued (for full); g4: awaiting_first, a session; g5: offered at stage brief;
-- g6: in_progress (ready); g7: awaiting_second; g8: no job
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000034a1', 'h34a1', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000034a2', 'h34a2', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000034a3', 'h34a3', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000034a4', 'h34a4', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000034a5', 'h34a5', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000034a6', 'h34a6', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000034a7', 'h34a7', 'basic', 'full_build', 'released'),
  ('00000000-0000-0000-0000-0000000034a8', 'h34a8', 'basic', 'brief', 'held');
insert into path2_jobs(order_id, quote, state, first_session) values
  ('00000000-0000-0000-0000-0000000034a1', '{"totalCents": 26900, "halfCents": 13500}', 'queued', null),
  ('00000000-0000-0000-0000-0000000034a2', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a2'),
  ('00000000-0000-0000-0000-0000000034a3', '{"totalCents": 26900, "halfCents": 13500}', 'queued', null),
  ('00000000-0000-0000-0000-0000000034a4', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_first', 'cs_a4'),
  ('00000000-0000-0000-0000-0000000034a5', '{"totalCents": 26900, "halfCents": 13500}', 'offered', null),
  ('00000000-0000-0000-0000-0000000034a6', '{"totalCents": 26900, "halfCents": 13500}', 'in_progress', 'cs_a6'),
  ('00000000-0000-0000-0000-0000000034a7', '{"totalCents": 26900, "halfCents": 13500}', 'awaiting_second', 'cs_a7');

-- path2_start: busy now is a2, a4, a6, a7 = 4 >= 2: full, nothing written
select is(path2_start('00000000-0000-0000-0000-0000000034a1'), 'full', 'every slot taken: full');
select is((select state from path2_jobs where order_id = '00000000-0000-0000-0000-0000000034a1'), 'queued', 'full: still queued');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000034a1'), 0, 'full: no event');
-- one more slot than the jobs in progress: it starts
update settings set path2_slots = 5 where id = 1;
select is(path2_start('00000000-0000-0000-0000-0000000034a1'), 'started', 'a free slot: started');
select is((select state from path2_jobs where order_id = '00000000-0000-0000-0000-0000000034a1'), 'awaiting_first', 'started: awaiting_first');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000034a1' and kind = 'path2_started'), 1,
  'started: one path2_started event');
select is(path2_start('00000000-0000-0000-0000-0000000034a1'), 'already', 'a repeat: already');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000034a1'), 1, 'a repeat writes nothing');
-- the slot just taken counts: 5 busy now (a1, a2, a4, a6, a7) >= 5
select is(path2_start('00000000-0000-0000-0000-0000000034a3'), 'full', 'the started job takes its slot');
select is(path2_start('00000000-0000-0000-0000-0000000034a2'), 'wrong_state', 'in_progress: wrong_state');
select is(path2_start('00000000-0000-0000-0000-0000000034a8'), 'no_job', 'no job: no_job');

-- path2_ready
select is(path2_ready('00000000-0000-0000-0000-0000000034a6'), 'ready', 'in_progress: ready');
select is((select state from path2_jobs where order_id = '00000000-0000-0000-0000-0000000034a6'), 'awaiting_second', 'ready: awaiting_second');
select is(path2_ready('00000000-0000-0000-0000-0000000034a6'), 'already', 'a repeat: already');
select is(path2_ready('00000000-0000-0000-0000-0000000034a3'), 'wrong_state', 'queued: wrong_state');

-- path2_cancel
select is(path2_cancel('00000000-0000-0000-0000-0000000034a3'), 'cancelled', 'queued: cancelled');
select is((select o.stage || '/' || j.state from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000034a3'), 'declined/cancelled', 'queued at full_build: declined');
select is(path2_cancel('00000000-0000-0000-0000-0000000034a5'), 'cancelled', 'offered: cancelled');
select is((select o.stage || '/' || j.state from orders o join path2_jobs j on j.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000034a5'), 'brief/cancelled', 'an offer not chosen: the stage stays brief');
select is(path2_cancel('00000000-0000-0000-0000-0000000034a5'), 'already', 'cancelled again: already');
select is(path2_cancel('00000000-0000-0000-0000-0000000034a2'), 'wrong_state', 'in_progress: too late');
select is((select detail ->> 'by' from order_events where order_id = '00000000-0000-0000-0000-0000000034a3' and kind = 'path2_cancelled'),
  'owner', 'path2_cancelled: by owner');

-- path2_paid: first half
select is(path2_paid('00000000-0000-0000-0000-0000000034a4', 'first', 13400, 'cs_a4'), 'mismatch', 'wrong amount: mismatch');
select is((select (state, first_paid_at is null)::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000034a4'),
  '(awaiting_first,t)', 'mismatch: nothing changed');
select is((select (detail ->> 'amount') || '/' || (detail ->> 'due') from order_events
  where order_id = '00000000-0000-0000-0000-0000000034a4' and kind = 'path2_amount_mismatch'), '13400/13500', 'path2_amount_mismatch event');
select is(path2_paid('00000000-0000-0000-0000-0000000034a4', 'first', 13500, 'cs_a4'), 'paid', 'first half: paid');
select is((select (state, first_paid_at is not null)::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000034a4'),
  '(in_progress,t)', 'first half: in_progress, first_paid_at');
select is(path2_paid('00000000-0000-0000-0000-0000000034a4', 'first', 13500, 'cs_a4'), 'already', 'the same session again: already');
select is(path2_paid('00000000-0000-0000-0000-0000000034a4', 'first', 13500, 'cs_other'), 'wrong_state', 'another session for a paid half: wrong_state');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000034a4' and kind = 'path2_paid_unexpected'), 1,
  'path2_paid_unexpected event');

-- path2_paid: second half (total - half = 13400)
select is(path2_paid('00000000-0000-0000-0000-0000000034a7', 'second', 13400, 'cs_b7'), 'paid', 'second half: paid');
select is((select o.stage || '/' || j.state || '/' || j.second_session || '/' || (j.second_paid_at is not null)::text from orders o
  join path2_jobs j on j.order_id = o.id where o.id = '00000000-0000-0000-0000-0000000034a7'), 'complete/complete/cs_b7/true',
  'second half: complete, stage complete, the session kept');
select is(path2_paid('00000000-0000-0000-0000-0000000034a3', 'first', 13500, 'cs_x'), 'wrong_state', 'a cancelled job: wrong_state');
select is(path2_paid('00000000-0000-0000-0000-0000000034a8', 'first', 13500, 'cs_x'), 'no_job', 'no job: no_job');
select is(path2_paid('00000000-0000-0000-0000-0000000034a4', 'third', 13500, 'cs_x'), 'bad_half', 'a bad half: bad_half');

-- grants and shape
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('path2_start', 'path2_ready', 'path2_cancel', 'path2_paid')
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
  and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute')
  and not has_function_privilege('authenticated', p.oid, 'execute')), 4,
  'the four functions: security invoker, search_path public, pg_temp, service_role only');

select * from finish();
rollback;
