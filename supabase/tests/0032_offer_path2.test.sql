-- 0032: draft estimate and suggestions, offer_path2, cancel_path2_offer
begin;
select plan(24);

-- e1: brief, no job yet; e2: brief, a queued job (the client already chose); e3: brief, a cancelled job; e4: submitted,
-- for the draft
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000032e1', 'h32e1', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000032e2', 'h32e2', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000032e3', 'h32e3', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000032e4', 'h32e4', 'basic', 'submitted', 'fee_paid');
insert into briefs(id, order_id, version, markdown, pdf_path, counted) values
  (903201, '00000000-0000-0000-0000-0000000032e1', 1, '# One', 'e1/v1.pdf', false),
  (903202, '00000000-0000-0000-0000-0000000032e1', 2, '# Two', 'e1/v2.pdf', false),
  (903203, '00000000-0000-0000-0000-0000000032e2', 1, '# Q', 'e2/v1.pdf', false);
insert into path2_jobs(order_id, quote, state, eta) values
  ('00000000-0000-0000-0000-0000000032e2', '{"totalCents": 26900}', 'queued', '2026-12-20'),
  ('00000000-0000-0000-0000-0000000032e3', '{"totalCents": 10000}', 'cancelled', null);

-- offer_path2: a new row in offered
select is(offer_path2('00000000-0000-0000-0000-0000000032e1', 903201, '{"totalCents": 26900, "kind": "full", "items": []}', '2026-12-18'),
  true, 'first offer: written');
select is((select (state, brief_id, quote ->> 'totalCents', eta)::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000032e1'),
  '(offered,903201,26900,2026-12-18)', 'offered, with the brief, quote and eta');
select is((select detail::text from order_events where order_id = '00000000-0000-0000-0000-0000000032e1' and kind = 'path2_offered'),
  '{"eta": "2026-12-18", "job": ' || (select id from path2_jobs where order_id = '00000000-0000-0000-0000-0000000032e1') || ', "total": 26900}',
  'path2_offered event: the total only');
-- a brief update replaces the offered row (same row)
select is(offer_path2('00000000-0000-0000-0000-0000000032e1', 903202, '{"totalCents": 33000, "kind": "full", "items": []}', '2026-12-19'),
  true, 'an update replaces an offered row');
select is((select (count(*), min(state), min(brief_id), min(quote ->> 'totalCents'), min(eta))::text from path2_jobs
  where order_id = '00000000-0000-0000-0000-0000000032e1'), '(1,offered,903202,33000,2026-12-19)', 'still one row, the new quote');
-- a row past offered is never touched (Review Focus 3)
select is(offer_path2('00000000-0000-0000-0000-0000000032e2', 903203, '{"totalCents": 99900}', '2027-01-05'), false,
  'a queued job: not written');
select is((select (state, quote ->> 'totalCents', eta, brief_id is null)::text from path2_jobs
  where order_id = '00000000-0000-0000-0000-0000000032e2'), '(queued,26900,2026-12-20,t)', 'the queued job keeps its quote');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000032e2' and kind = 'path2_offered'), 0,
  'no event for a refused offer');
-- a cancelled row is offered again
select is(offer_path2('00000000-0000-0000-0000-0000000032e3', null, '{"totalCents": 12000}', '2026-12-30'), true,
  'a cancelled row is offered again');
select is((select (state, quote ->> 'totalCents')::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000032e3'),
  '(offered,12000)', 'offered again with the new quote');

-- cancel_path2_offer
select is(cancel_path2_offer('00000000-0000-0000-0000-0000000032e1'), true, 'an offered row: cancelled');
select is((select state from path2_jobs where order_id = '00000000-0000-0000-0000-0000000032e1'), 'cancelled', 'state cancelled');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000032e1' and kind = 'path2_cancelled'), 1,
  'path2_cancelled event');
select is(cancel_path2_offer('00000000-0000-0000-0000-0000000032e1'), false, 'cancelled already: false');
select is(cancel_path2_offer('00000000-0000-0000-0000-0000000032e2'), false, 'a queued job: false');
select is((select state from path2_jobs where order_id = '00000000-0000-0000-0000-0000000032e2'), 'queued', 'still queued');
select is(cancel_path2_offer('00000000-0000-0000-0000-0000000032e4'), false, 'no job: false');

-- finish_brief_draft stores the estimate and the suggestions; the 0029 arguments still work
create temp table q as select * from queue_brief_draft('00000000-0000-0000-0000-0000000032e4', null);
select is(claim_brief_draft((select draft_id from q)), true, 'claimed');
select is(finish_brief_draft((select draft_id from q), true, '# B', '## P', 'fits', '', 'T', 'claude-opus-5-5', null, 7,
  '["**Streaks**: keeps you going", "**Photos**: see it grow"]'), 'alert', 'finished with the new fields');
select is((select (estimate_hours, suggestions)::text from brief_drafts where id = (select draft_id from q)),
  '(7,"[""**Streaks**: keeps you going"", ""**Photos**: see it grow""]")', 'estimate and suggestions stored');
select throws_ok($$update brief_drafts set estimate_hours = 61$$, '23514', null, 'an estimate over 60 refused');
select throws_ok($$update brief_drafts set suggestions = '{}'$$, '23514', null, 'suggestions must be an array');

-- grants
select ok((select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute')
    and not has_function_privilege('authenticated', f, 'execute'))
  from unnest(array['offer_path2(uuid,bigint,jsonb,date)', 'cancel_path2_offer(uuid)',
    'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)']) f),
  'the 0032 functions: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('offer_path2', 'cancel_path2_offer', 'finish_brief_draft')
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 3, 'security invoker, search_path public, pg_temp; one finish_brief_draft');

select * from finish();
rollback;
