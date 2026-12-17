-- 0029: brief drafts, example briefs, the Clickable preview add-on and sketch builds
begin;
select plan(162);

-- a1: submitted, fee paid (automatic draft, Redrafts, the 5-draft limit); a2: approved (wrong_stage); a3: submitted,
-- held (a brief is sent before the draft lands); a4: brief, held, a slug (declined before the draft lands); a5: brief,
-- a brief sent a day before the draft; a6: brief with a slug (closed for the client); a7: brief with a slug, the
-- second chance lapsed (brief-only close); a8: brief, no slug (declined, nothing to clean up)
insert into orders(id, token_hash, plan, stage, payment_state, hold_intent, app_slug, second_chance_until, build_plan) values
  ('00000000-0000-0000-0000-0000000029a1', 'h29a1', 'starter', 'submitted', 'fee_paid', null, null, null, null),
  ('00000000-0000-0000-0000-0000000029a2', 'h29a2', 'starter', 'approved', 'captured', 'pi_h29a2', null, null, 'plan a2'),
  ('00000000-0000-0000-0000-0000000029a3', 'h29a3', 'starter', 'submitted', 'held', 'pi_h29a3', null, null, null),
  ('00000000-0000-0000-0000-0000000029a4', 'h29a4', 'starter', 'brief', 'held', 'pi_h29a4', 'nw-dddddddddd', null, null),
  ('00000000-0000-0000-0000-0000000029a5', 'h29a5', 'starter', 'brief', 'held', 'pi_h29a5', null, null, null),
  ('00000000-0000-0000-0000-0000000029a6', 'h29a6', 'starter', 'brief', 'held', 'pi_h29a6', 'nw-eeeeeeeeee', null, null),
  ('00000000-0000-0000-0000-0000000029a7', 'h29a7', 'starter', 'brief', 'hold_expired', 'pi_h29a7', 'nw-ffffffffff', now() - interval '1 hour', null),
  ('00000000-0000-0000-0000-0000000029a8', 'h29a8', 'starter', 'brief', 'held', 'pi_h29a8', null, null, null);
update orders set brief_version = 1 where id = '00000000-0000-0000-0000-0000000029a5';
insert into briefs(order_id, version, markdown, pdf_path, counted, created_at) values
  ('00000000-0000-0000-0000-0000000029a5', 1, '# Old', 'a5/v1.pdf', false, now() - interval '1 day');

-- schema
select is((select string_agg(column_name || ':' || data_type, ',' order by column_name) from information_schema.columns
  where table_schema = 'public' and table_name = 'brief_drafts'),
  'attempts:integer,brief_md:text,build_plan:text,created_at:timestamp with time zone,deck:jsonb,error_code:text,'
  || 'estimate_hours:integer,finished_at:timestamp with time zone,fit:text,fit_note:text,id:bigint,'
  || 'mockup_build_id:bigint,mockup_pdf_path:text,mockup_shots:ARRAY,mockup_status:text,mockup_theme:jsonb,model:text,n:integer,order_id:uuid,'
  || 'owner_note:text,rekicks:integer,started_at:timestamp with time zone,status:text,suggestions:jsonb,title:text', 'brief_drafts columns');
select ok((select relrowsecurity from pg_class where oid = 'public.brief_drafts'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'brief_drafts'), 'brief_drafts: RLS on, no policies');
select ok(not exists (select 1 from unnest(array['anon', 'authenticated']) r
  where has_table_privilege(r, 'public.brief_drafts', 'select') or has_table_privilege(r, 'public.brief_drafts', 'insert')
     or has_sequence_privilege(r, 'public.brief_drafts_id_seq', 'usage')), 'brief_drafts closed to anon and authenticated');
select throws_ok($$insert into brief_drafts(order_id, n, status) values ('00000000-0000-0000-0000-0000000029a2', 1, 'lost')$$,
  '23514', null, 'draft status checked');
select throws_ok($$insert into brief_drafts(order_id, n, status, fit) values ('00000000-0000-0000-0000-0000000029a2', 1, 'ready', 'huge')$$,
  '23514', null, 'draft fit checked');
select throws_ok($$insert into brief_drafts(order_id, n, status, owner_note) values ('00000000-0000-0000-0000-0000000029a2', 1, 'queued', repeat('x', 501))$$,
  '23514', null, 'Redraft note over 500 characters refused');
select throws_ok($$insert into brief_drafts(order_id, n, status, build_plan) values ('00000000-0000-0000-0000-0000000029a2', 1, 'ready', repeat('x', 20001))$$,
  '23514', null, 'build plan over 20,000 characters refused');
select throws_ok($$insert into brief_drafts(order_id, n, status, brief_md) values ('00000000-0000-0000-0000-0000000029a2', 1, 'ready', repeat('x', 60001))$$,
  '23514', null, 'brief over MAX_BRIEF_CHARS (60,000) refused');
select is((select string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by column_name)
  from information_schema.columns where table_schema = 'public' and table_name = 'briefs' and column_name in ('draft_id', 'example')),
  'draft_id:bigint:YES:,example:boolean:NO:false', 'briefs.draft_id and briefs.example');
select is((select string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by column_name)
  from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name in ('add_preview', 'sketch_url', 'preview_refund')),
  'add_preview:boolean:NO:false,preview_refund:text:YES:,sketch_url:text:YES:', 'orders: add_preview, sketch_url, preview_refund');
select throws_ok($$update orders set preview_refund = 'maybe' where id = '00000000-0000-0000-0000-0000000029a1'$$, '23514', null,
  'preview_refund checked');
select lives_ok($$insert into studio_cleanups(slug, reason) values ('nw-zzzzzzzzzz', 'declined')$$, 'clean-up reason declined accepted');
delete from studio_cleanups where slug = 'nw-zzzzzzzzzz';

-- prices: the preview is 2000 cents in both tiers, and checked
select is((select (prices #>> '{founding,preview}') || ',' || (prices #>> '{standard,preview}') from settings where id = 1), '2000,2000',
  'prices: preview 2000 in founding and standard');
select is((select prices #>> '{founding,plans,starter}' from settings where id = 1), '4900', 'the plan prices are kept');
select throws_ok($$update settings set prices = prices #- '{standard,preview}' where id = 1$$, '23514', null, 'a missing preview price refused');
select throws_ok($$update settings set prices = jsonb_set(prices, '{founding,preview}', '-1') where id = 1$$, '23514', null, 'a negative preview price refused');
select throws_ok($$update settings set prices = jsonb_set(prices, '{founding,preview}', '19.5') where id = 1$$, '23514', null, 'a preview price in part cents refused');
select throws_ok($$update settings set prices = jsonb_set(prices, '{founding,preview}', '"2000"') where id = 1$$, '23514', null, 'a preview price as text refused');

-- create_order_from_checkout: the last parameter is the preview price paid
insert into drafts(id, resume_hash, answers, expires_at) values
  ('00000000-0000-0000-0000-0000000029d1', 'h29d1', '{}', now() + interval '1 day'),
  ('00000000-0000-0000-0000-0000000029d2', 'h29d2', '{}', now() + interval '1 day');
select is((select outcome from create_order_from_checkout('evt_291', 'cs_291', '00000000-0000-0000-0000-0000000029d1',
  'starter', 'founding', 1500, 4900, 3400, 'a@b.co', 'Ann', 'hash291', 'cus_1', 'pi_fee_291', 'pm_1', 2000)), 'created', 'order with the preview created');
select is((select add_preview from orders where stripe_session_id = 'cs_291'), true, 'preview paid: add_preview');
select is((select detail->>'preview_cents' from order_events where kind = 'order_created'
  and order_id = (select id from orders where stripe_session_id = 'cs_291')), '2000', 'order_created records the preview price');
select is((select outcome from create_order_from_checkout('evt_292', 'cs_292', '00000000-0000-0000-0000-0000000029d2',
  'starter', 'founding', 1500, 4900, 3400, 'c@d.co', 'Bo', 'hash292', 'cus_2', 'pi_fee_292', 'pm_2', 0)), 'created', 'order without the preview created');
select is((select add_preview from orders where stripe_session_id = 'cs_292'), false, 'no preview: add_preview false');
select is((select count(*)::int from pg_proc where proname = 'create_order_from_checkout'), 1, 'one create_order_from_checkout (the old one dropped)');

-- queue_brief_draft: the automatic first draft, twice (Stripe delivers twice: Review Focus 1)
create temp table q1 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', null);
select is((select outcome from q1), 'queued', 'automatic draft: queued');
select is((select (n, status, owner_note, attempts, started_at)::text from brief_drafts where id = (select draft_id from q1)),
  '(1,queued,,0,)', 'draft 1 queued, no note, no attempts');
select is((select (outcome, draft_id = (select draft_id from q1))::text from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', null)),
  '(busy,t)', 'a repeat automatic call: busy, with draft 1');
select is((select count(*)::int from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029a1'), 1, 'still one draft');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000029a1' and kind = 'draft_queued'), 1,
  'one draft_queued event');
select is((select (outcome, draft_id = (select draft_id from q1))::text from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', 'simpler')),
  '(busy,t)', 'Redraft while queued: busy, with the open draft');

-- claim_brief_draft
select is(claim_brief_draft((select draft_id from q1)), true, 'claimed');
select is((select (status, attempts, started_at = now())::text from brief_drafts where id = (select draft_id from q1)), '(running,1,t)',
  'running, attempt 1, started_at');
select is(claim_brief_draft((select draft_id from q1)), false, 'a second claim: false');
select is(claim_brief_draft(999999), false, 'unknown draft: false');
select is((select outcome from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', 'simpler')), 'busy', 'Redraft while running: busy');

-- finish_brief_draft: ok, with nothing sent yet -> alert
select is(finish_brief_draft((select draft_id from q1), true, '# Plant app', '## Screens', 'trimmed', 'Trimmed: sharing moved to Later',
  'Plant pal', 'claude-opus-5-5', null), 'alert', 'draft ready, order still waiting for a brief: alert');
select is((select (status, brief_md, build_plan, fit, fit_note, title, model, error_code, finished_at = now())::text
  from brief_drafts where id = (select draft_id from q1)),
  '(ready,"# Plant app","## Screens",trimmed,"Trimmed: sharing moved to Later","Plant pal",claude-opus-5-5,,t)', 'ready, with the draft');
select is((select detail::text from order_events where order_id = '00000000-0000-0000-0000-0000000029a1' and kind = 'draft_ready'),
  (select jsonb_build_object('draft', draft_id, 'n', 1, 'fit', 'trimmed', 'model', 'claude-opus-5-5')::text from q1),
  'draft_ready event: no draft text in it');
select is(finish_brief_draft((select draft_id from q1), false, null, null, null, null, null, 'claude-opus-5-5', 'late'), 'already',
  'finishing a finished draft: already');
select is((select status from brief_drafts where id = (select draft_id from q1)), 'ready', 'still ready');

-- Redrafts up to 5, then limit; a failed one
create temp table q2 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', 'simpler, 3 screens');
select is((select (outcome, n, owner_note)::text from q2 join brief_drafts d on d.id = q2.draft_id), '(queued,2,"simpler, 3 screens")',
  'Redraft: draft 2 queued with the note');
select is((select detail->>'redraft' from order_events where order_id = '00000000-0000-0000-0000-0000000029a1' and kind = 'draft_queued'
  and (detail->>'n')::int = 2), 'true', 'draft_queued marks the Redraft');
select is((select (outcome, draft_id = (select draft_id from q2))::text from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', null)),
  '(busy,f)', 'an automatic call once draft 1 exists: busy with draft 1, even while 2 is open');
select ok(claim_brief_draft((select draft_id from q2)), 'draft 2 claimed');
select is(finish_brief_draft((select draft_id from q2), false, null, null, null, null, null, 'claude-opus-5-5', 'claude_refusal'), 'alert',
  'failed draft, order waiting: alert');
select is((select (status, error_code, model, brief_md)::text from brief_drafts where id = (select draft_id from q2)),
  '(failed,claude_refusal,claude-opus-5-5,)', 'failed with the error code');
select is((select detail->>'error' from order_events where order_id = '00000000-0000-0000-0000-0000000029a1' and kind = 'draft_failed'),
  'claude_refusal', 'draft_failed event with the code');
do $$
declare v bigint;
begin
  for i in 3 .. 5 loop
    select draft_id into v from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', 'again');
    perform claim_brief_draft(v);
    perform finish_brief_draft(v, true, '# B', '## P', 'fits', 'Fits', 'T', 'claude-opus-5-5', null);
  end loop;
end $$;
select is((select string_agg(n || ':' || status, ',' order by n) from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029a1'),
  '1:ready,2:failed,3:ready,4:ready,5:ready', 'five drafts');
select is((select (outcome, draft_id)::text from queue_brief_draft('00000000-0000-0000-0000-0000000029a1', 'one more')), '(limit,)',
  '6th draft: limit');
select is((select count(*)::int from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029a1'), 5, 'still five');
select is((select (outcome, draft_id)::text from queue_brief_draft('00000000-0000-0000-0000-0000000029a2', null)), '(wrong_stage,)',
  'approved order: wrong_stage');
select is((select (outcome, draft_id)::text from queue_brief_draft('00000000-0000-0000-0000-0000000029ff', null)), '(not_found,)',
  'unknown order: not_found');

-- Review Focus 4: a draft that lands after the brief was sent, or after a decline, is stored quietly
create temp table q3 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029a3', null);
select ok(claim_brief_draft((select draft_id from q3)), 'a3 draft claimed');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000029a3', 0, '# Hand-written', 'a3/v1.pdf', false, null)), 'sent',
  'the owner sends a brief first');
select is(finish_brief_draft((select draft_id from q3), true, '# Late', '## P', 'fits', 'Fits', 'T', 'claude-opus-5-5', null), 'quiet',
  'draft after the brief was sent: quiet');
select is((select status from brief_drafts where id = (select draft_id from q3)), 'ready', 'still stored');

create temp table q4 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029a4', 'redo');
select is((select outcome from q4), 'queued', 'a draft at stage brief: queued');
select ok(claim_brief_draft((select draft_id from q4)), 'a4 draft claimed');
select is((select new_state from claim_decline('00000000-0000-0000-0000-0000000029a4')), 'releasing', 'the client declines');
select is(finish_brief_draft((select draft_id from q4), true, '# Late', '## P', 'fits', 'Fits', 'T', 'claude-opus-5-5', null), 'quiet',
  'draft after a decline: quiet');
select is(finish_brief_draft((select draft_id from queue_brief_draft('00000000-0000-0000-0000-0000000029a4', null)), true, '# X', '## P',
  'fits', 'Fits', 'T', 'm', null), 'already', 'no draft queued on a declined order (wrong_stage), so nothing to finish');

create temp table q5 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029a5', 'tighter');
select ok(claim_brief_draft((select draft_id from q5)), 'a5 draft claimed');
select is(finish_brief_draft((select draft_id from q5), true, '# New', '## P', 'fits', 'Fits', 'T', 'claude-opus-5-5', null), 'alert',
  'a brief sent before the draft was queued: alert');

-- send_brief records the draft it came from (only a draft of the same order)
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000029a5', 1, '# New', 'a5/v2.pdf', false, (select draft_id from q5))),
  'updated', 'a5 brief updated from its draft');
select is((select draft_id = (select draft_id from q5) from briefs where order_id = '00000000-0000-0000-0000-0000000029a5' and version = 2), true,
  'briefs.draft_id recorded');
select is((select detail->>'draft' from order_events where order_id = '00000000-0000-0000-0000-0000000029a5' and kind = 'brief_updated'),
  (select draft_id::text from q5), 'brief_updated event names the draft');
select is((select draft_id from briefs where order_id = '00000000-0000-0000-0000-0000000029a3'), null, 'a pasted brief: no draft');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000029a3', 1, '# v2', 'a3/v2.pdf', false, (select draft_id from q5))),
  'updated', 'a brief sent with another order''s draft id');
select is((select draft_id from briefs where order_id = '00000000-0000-0000-0000-0000000029a3' and version = 2), null,
  'another order''s draft is not recorded');
select is((select count(*)::int from pg_proc where proname = 'send_brief'), 1, 'one send_brief (the old one dropped)');

-- stale_brief_drafts: c1 running 20 minutes, attempt 1 (retried); c2 running 20 minutes, attempt 2 (failed); c3 queued
-- 5 minutes (not stale); c4 queued 20 minutes, never claimed (retried)
insert into orders(id, token_hash, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000029c1', 'h29c1', 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000029c2', 'h29c2', 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000029c3', 'h29c3', 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000029c4', 'h29c4', 'submitted', 'fee_paid');
insert into brief_drafts(order_id, n, status, attempts, created_at, started_at) values
  ('00000000-0000-0000-0000-0000000029c1', 1, 'running', 1, now() - interval '21 minutes', now() - interval '20 minutes'),
  ('00000000-0000-0000-0000-0000000029c2', 1, 'running', 2, now() - interval '40 minutes', now() - interval '20 minutes'),
  ('00000000-0000-0000-0000-0000000029c3', 1, 'queued', 0, now() - interval '5 minutes', null),
  ('00000000-0000-0000-0000-0000000029c4', 1, 'queued', 0, now() - interval '20 minutes', null);
create temp table s1 as select * from stale_brief_drafts();
select is((select string_agg(right(order_id::text, 2) || ':' || attempts, ',' order by order_id) from s1), 'c1:1,c2:2,c4:0',
  'stale: c1 and c4 to retry, c2 (attempt 2) just failed');
select is((select (status, attempts, started_at = now())::text from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c1'),
  '(queued,1,t)', 'c1 back to queued, ready to claim again');
select is((select (status, error_code, finished_at = now())::text from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c2'),
  '(failed,stale,t)', 'c2 failed: stale');
select is((select detail->>'error' from order_events where order_id = '00000000-0000-0000-0000-0000000029c2' and kind = 'draft_failed'),
  'stale', 'c2 draft_failed event');
select is((select status from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c3'), 'queued', 'c3 untouched');
select is((select count(*)::int from stale_brief_drafts()), 0, 'a second call right away: nothing');
select ok(claim_brief_draft((select id from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c1')), 'c1 claimed again');
select is((select attempts from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c1'), 2, 'c1 attempt 2');

-- c4 was never claimed (attempts 0) and was re-kicked once above: the next stale sighting fails it, whatever its attempts
update brief_drafts set started_at = now() - interval '20 minutes' where order_id = '00000000-0000-0000-0000-0000000029c4';
select is((select rekicks from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c4'), 1, 'c4 re-kicked once');
create temp table s2 as select * from stale_brief_drafts();
select is((select string_agg(right(order_id::text, 2) || ':' || attempts || ':' || failed, ',') from s2), 'c4:0:true',
  'c4 (never claimed, already re-kicked): returned again, failed');
select is((select (status, error_code, attempts)::text from brief_drafts where order_id = '00000000-0000-0000-0000-0000000029c4'),
  '(failed,stale,0)', 'c4 failed: stale, attempts still 0');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000029c4' and kind = 'draft_failed' and detail->>'error' = 'stale'),
  1, 'c4 draft_failed event');
select is((select string_agg(right(order_id::text, 2) || ':' || failed, ',' order by order_id) from s1), 'c1:false,c2:true,c4:false',
  'first sighting: c1 and c4 re-kicked (failed false), c2 failed');

-- alert follows finish_brief_draft's rule: only a just-failed draft, order at submitted or brief, no brief sent since the draft
select is((select string_agg(right(order_id::text, 2) || ':' || alert, ',' order by order_id) from s1), 'c1:false,c2:true,c4:false',
  'first sighting: only the failed c2 (order submitted, no brief) alerts');
select is((select alert from s2), true, 'c4 failed at stage submitted: alert');
insert into orders(id, token_hash, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000029d1', 'h29d1', 'brief', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000029d2', 'h29d2', 'brief', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000029d3', 'h29d3', 'approved', 'held');
insert into brief_drafts(order_id, n, status, attempts, created_at, started_at) values
  ('00000000-0000-0000-0000-0000000029d1', 1, 'running', 2, now() - interval '40 minutes', now() - interval '20 minutes'),
  ('00000000-0000-0000-0000-0000000029d2', 1, 'running', 2, now() - interval '40 minutes', now() - interval '20 minutes'),
  ('00000000-0000-0000-0000-0000000029d3', 1, 'running', 2, now() - interval '40 minutes', now() - interval '20 minutes');
insert into briefs(order_id, version, markdown, pdf_path, counted, created_at) values
  ('00000000-0000-0000-0000-0000000029d1', 1, '# d1', 'd1/v1.pdf', true, now() - interval '30 minutes');
create temp table s3 as select * from stale_brief_drafts();
select is((select string_agg(right(order_id::text, 2) || ':' || failed || ':' || alert, ',' order by order_id) from s3),
  'd1:true:false,d2:true:true,d3:true:false',
  'failed stale: brief sent since the draft (d1) and order past brief (d3) do not alert; d2 at stage brief, no brief, does');

-- claim_brief_draft and stale_brief_drafts skip a draft nobody needs any more (declined or closed, or a brief sent since
-- it was queued): failed with error_code not_needed, never claimed or re-kicked, no alert. g1: brief, held, declined
-- after its draft was queued; g2: submitted, a brief sent after its draft was queued; g3: brief, declined while its
-- draft sat queued (stale); g4: submitted, a brief sent while its draft sat running (stale)
insert into orders(id, token_hash, stage, payment_state, hold_intent) values
  ('00000000-0000-0000-0000-0000000029f4', 'h29f4', 'brief', 'held', 'pi_h29f4'),
  ('00000000-0000-0000-0000-0000000029f5', 'h29f5', 'submitted', 'held', 'pi_h29f5'),
  ('00000000-0000-0000-0000-0000000029f6', 'h29f6', 'brief', 'held', 'pi_h29f6'),
  ('00000000-0000-0000-0000-0000000029f7', 'h29f7', 'submitted', 'held', 'pi_h29f7');
create temp table g1 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029f4', 'redo');
select is((select new_state from claim_decline('00000000-0000-0000-0000-0000000029f4')), 'releasing', 'g1 declined');
select is(claim_brief_draft((select draft_id from g1)), false, 'a draft of a declined order is not claimed');
select is((select (status, error_code, attempts, finished_at = now())::text from brief_drafts where id = (select draft_id from g1)),
  '(failed,not_needed,0,t)', 'g1 draft failed: not_needed, never attempted');
select is((select detail->>'error' from order_events where order_id = '00000000-0000-0000-0000-0000000029f4' and kind = 'draft_failed'),
  'not_needed', 'g1 draft_failed event: not_needed');
create temp table g2 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000029f5', null);
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000029f5', 0, '# By hand', 'g2/v1.pdf', false, null)), 'sent',
  'g2: the owner sends a brief first');
select is(claim_brief_draft((select draft_id from g2)), false, 'a draft whose brief was already sent is not claimed');
select is((select (status, error_code)::text from brief_drafts where id = (select draft_id from g2)), '(failed,not_needed)', 'g2 draft failed: not_needed');
insert into brief_drafts(order_id, n, status, attempts, created_at, started_at) values
  ('00000000-0000-0000-0000-0000000029f6', 1, 'queued', 0, now() - interval '30 minutes', null),
  ('00000000-0000-0000-0000-0000000029f7', 1, 'running', 1, now() - interval '30 minutes', now() - interval '20 minutes');
select is((select new_state from claim_decline('00000000-0000-0000-0000-0000000029f6')), 'releasing', 'g3 declined');
insert into briefs(order_id, version, markdown, pdf_path, counted, created_at) values
  ('00000000-0000-0000-0000-0000000029f7', 1, '# g4', 'g4/v1.pdf', true, now() - interval '25 minutes');
create temp table s4 as select * from stale_brief_drafts();
select is((select string_agg(right(order_id::text, 2) || ':' || failed || ':' || alert, ',' order by order_id) from s4),
  'f6:true:false,f7:true:false', 'stale but not needed: failed, nothing to kick, no alert');
select is((select string_agg(right(order_id::text, 2) || ':' || status || ':' || error_code || ':' || rekicks, ',' order by order_id)
  from brief_drafts where order_id in ('00000000-0000-0000-0000-0000000029f6', '00000000-0000-0000-0000-0000000029f7')),
  'f6:failed:not_needed:0,f7:failed:not_needed:0', 'not re-kicked: failed not_needed');

-- start_build sketch: b1 no preview; b2 no plan; b3 the sketch flow; b4 the order moves on while a sketch runs
insert into orders(id, token_hash, stage, payment_state, add_preview, build_plan) values
  ('00000000-0000-0000-0000-0000000029b1', 'h29b1', 'submitted', 'fee_paid', false, 'plan b1'),
  ('00000000-0000-0000-0000-0000000029b2', 'h29b2', 'submitted', 'fee_paid', true, '  '),
  ('00000000-0000-0000-0000-0000000029b3', 'h29b3', 'submitted', 'fee_paid', true, 'plan b3'),
  ('00000000-0000-0000-0000-0000000029b4', 'h29b4', 'brief', 'held', true, 'plan b4');
update orders set add_preview = true where id = '00000000-0000-0000-0000-0000000029a2';
select is((select outcome from start_build('00000000-0000-0000-0000-0000000029a2', 'sketch', 'owner', null)), 'wrong_stage', 'sketch at approved: wrong_stage');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000029b1', 'sketch', 'owner', null)), 'no_preview', 'sketch without the add-on: no_preview');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000029b2', 'sketch', 'owner', null)), 'no_plan', 'sketch without a plan: no_plan');
create temp table k1 as select * from start_build('00000000-0000-0000-0000-0000000029b3', 'sketch', 'owner', 'first look');
select is((select outcome from k1), 'started', 'sketch started');
select is((select (stage, app_slug ~ '^nw-[a-z]{10}$')::text from orders where id = '00000000-0000-0000-0000-0000000029b3'), '(submitted,t)',
  'stage unchanged, slug set');
select is((select (kind, from_stage, note, status)::text from builds where id = (select build_id from k1)), '(sketch,submitted,"first look",starting)',
  'sketch build row');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000029b3', 'sketch', 'owner', null)), 'busy', 'Make preview twice: busy');
select is(finish_build((select build_id from k1), true, 'https://sketch.nw-x.pages.dev', 'sha1', 's'), 'sketch_ready', 'sketch ok: sketch_ready');
select is((select (stage, sketch_url, preview_url)::text from orders where id = '00000000-0000-0000-0000-0000000029b3'),
  '(submitted,https://sketch.nw-x.pages.dev,)', 'sketch_url set, stage submitted, no build preview');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000029b3' and kind = 'sketch_ok'), 1, 'sketch_ok event');
create temp table slug as select app_slug from orders where id = '00000000-0000-0000-0000-0000000029b3';
create temp table k2 as select * from start_build('00000000-0000-0000-0000-0000000029b3', 'sketch', 'owner', 'again');
select is((select outcome from k2), 'started', 'second sketch started');
select is((select app_slug from orders where id = '00000000-0000-0000-0000-0000000029b3'), (select app_slug from slug), 'the slug is set once');
select is(finish_build((select build_id from k2), false, null, null, 'boom'), 'reverted', 'sketch failed: reverted');
select is((select (stage, sketch_url)::text from orders where id = '00000000-0000-0000-0000-0000000029b3'),
  '(submitted,https://sketch.nw-x.pages.dev)', 'a failed sketch keeps the stage and the last good sketch');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000029b3' and kind = 'sketch_failed'), 1,
  'sketch_failed event');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000029b3', 'sketch', 'owner', null)), 'started', 'third sketch started');
select is((select outcome from stop_build('00000000-0000-0000-0000-0000000029b3')), 'stopped', 'third sketch stopped');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000029b3'), 'submitted', 'stop keeps the stage');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000029b3', 'sketch', 'owner', null)), 'limit', '4th sketch: limit');
select is((select count(*)::int from builds where order_id = '00000000-0000-0000-0000-0000000029b3'), 3, 'three sketch builds');
create temp table k4 as select * from start_build('00000000-0000-0000-0000-0000000029b4', 'sketch', 'owner', null);
select is((select outcome from k4), 'started', 'sketch at stage brief: started');
update orders set stage = 'approved' where id = '00000000-0000-0000-0000-0000000029b4';
select is(finish_build((select build_id from k4), true, 'https://sketch.nw-y.pages.dev', 'sha', 's'), 'already', 'the order moved on: already');
select is((select (stage, sketch_url)::text from orders where id = '00000000-0000-0000-0000-0000000029b4'), '(approved,)', 'nothing set');

-- R6: every close of a brief-stage order queues the Cloudflare clean-up when it has a slug
select is((select (reason, status)::text from studio_cleanups where slug = 'nw-dddddddddd'), '(declined,pending)', 'decline queued the clean-up');
select is((select new_state from close_for_client('00000000-0000-0000-0000-0000000029a6')), 'releasing', 'closed for the client');
select is((select (reason, status)::text from studio_cleanups where slug = 'nw-eeeeeeeeee'), '(declined,pending)', 'close for client queued the clean-up');
select is(close_brief_only('00000000-0000-0000-0000-0000000029a7'), true, 'brief-only close');
select is((select (reason, status)::text from studio_cleanups where slug = 'nw-ffffffffff'), '(declined,pending)', 'brief-only close queued the clean-up');
select is((select new_state from claim_decline('00000000-0000-0000-0000-0000000029a8')), 'releasing', 'a8 declined');
select is((select count(*)::int from studio_cleanups where reason = 'declined'), 3, 'no slug: no clean-up');
select is((select new_state from claim_decline('00000000-0000-0000-0000-0000000029a4')), 'releasing', 'a release retry');
select is((select count(*)::int from studio_cleanups where slug = 'nw-dddddddddd'), 1, 'a retry queues nothing more');

-- the clean-up waits while a build is open: a declined order's sketch still running would re-create the Pages project
-- and commit the app after the clean-up deleted them. h1: brief, held, the add-on, a plan; a sketch starts, the client
-- declines, the clean-up is queued but not due; the sketch finishes (dropped), and the clean-up is due
insert into orders(id, token_hash, stage, payment_state, hold_intent, add_preview, build_plan) values
  ('00000000-0000-0000-0000-0000000029f8', 'h29f8', 'brief', 'held', 'pi_h29f8', true, 'plan h1');
create temp table h1 as select * from start_build('00000000-0000-0000-0000-0000000029f8', 'sketch', 'owner', null);
select is((select outcome from h1), 'started', 'h1 sketch started');
create temp table h1slug as select app_slug from orders where id = '00000000-0000-0000-0000-0000000029f8';
select is((select new_state from claim_decline('00000000-0000-0000-0000-0000000029f8')), 'releasing', 'h1 declined while the sketch runs');
select is((select status from studio_cleanups where slug = (select app_slug from h1slug)), 'pending', 'h1 clean-up queued');
select ok(not exists (select 1 from cleanups_due() where slug = (select app_slug from h1slug)), 'a build is open: the clean-up is not due');
select is(claim_cleanup((select id from studio_cleanups where slug = (select app_slug from h1slug))), false,
  'a build is open: the clean-up is not claimable');
update builds set status = 'running' where id = (select build_id from h1);
select ok(not exists (select 1 from cleanups_due() where slug = (select app_slug from h1slug)), 'running too: not due');
select is(finish_build((select build_id from h1), true, 'https://sketch.nw-h.pages.dev', 'sha', 's'), 'already', 'the sketch lands: dropped');
select ok(exists (select 1 from cleanups_due() where slug = (select app_slug from h1slug)), 'the build finished: the clean-up is due');
select is(claim_cleanup((select id from studio_cleanups where slug = (select app_slug from h1slug))), true, 'and claimable');
select is((select string_agg(p.proname || ':' || p.prosecdef, ',' order by p.proname) from pg_proc p
  where p.oid in ('public.cleanups_due()'::regprocedure, 'public.claim_cleanup(bigint)'::regprocedure)),
  'claim_cleanup:false,cleanups_due:false', 'the clean-up functions stay security invoker');
select ok(has_function_privilege('service_role', 'public.cleanups_due()', 'execute')
  and has_function_privilege('service_role', 'public.claim_cleanup(bigint)', 'execute')
  and not has_function_privilege('anon', 'public.cleanups_due()', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_cleanup(bigint)', 'execute')
  and not has_function_privilege('anon', 'public.claim_cleanup(bigint)', 'execute')
  and not has_function_privilege('authenticated', 'public.cleanups_due()', 'execute'), 'the clean-up functions: service_role only');

-- examples: e1, e2 with build plans; briefs of different ages; a PDF-only brief cannot be an example
insert into orders(id, token_hash, stage, build_plan, first_name) values
  ('00000000-0000-0000-0000-0000000029e1', 'h29e1', 'brief', 'plan e1', 'Priya'),
  ('00000000-0000-0000-0000-0000000029e2', 'h29e2', 'approved', 'plan e2', null);
insert into briefs(order_id, version, markdown, pdf_path, counted, created_at) values
  ('00000000-0000-0000-0000-0000000029e1', 1, '# e1 v1', 'e1/v1.pdf', false, now() - interval '3 days'),
  ('00000000-0000-0000-0000-0000000029e1', 2, '# e1 v2', 'e1/v2.pdf', true, now() - interval '2 days'),
  ('00000000-0000-0000-0000-0000000029e2', 1, '# e2 v1', 'e2/v1.pdf', false, now() - interval '1 day'),
  ('00000000-0000-0000-0000-0000000029e2', 2, null, 'e2/v2.pdf', true, now() - interval '1 hour');
select is(set_brief_example((select id from briefs where markdown = '# e1 v1'), true), true, 'e1 v1 is an example');
select is(set_brief_example((select id from briefs where markdown = '# e2 v1'), true), true, 'e2 v1 is an example');
select is(set_brief_example((select id from briefs where pdf_path = 'e2/v2.pdf'), true), false, 'a PDF-only brief: not an example');
select is(set_brief_example(999999, true), false, 'unknown brief: false');
select is((select string_agg(markdown || '|' || build_plan, ',') from example_briefs(3)), '# e2 v1|plan e2,# e1 v1|plan e1',
  'example_briefs: examples only, newest first, with the order''s build plan');
select is((select string_agg(coalesce(first_name, '-'), ',') from example_briefs(3)), '-,Priya',
  'example_briefs: each example''s own first name, to strip');
select is((select count(*)::int from example_briefs(1)), 1, 'the limit holds');
select is((select detail::text from order_events where order_id = '00000000-0000-0000-0000-0000000029e1' and kind = 'brief_example'),
  '{"on": true, "version": 1}', 'brief_example event');
select is(set_brief_example((select id from briefs where markdown = '# e1 v1'), false), true, 'e1 v1 off');
select is((select string_agg(markdown, ',') from example_briefs(3)), '# e2 v1', 'only e2 left');

-- set_preview_refund: p1 preview, no sketch; p2 no add-on; p3 a sketch was sent with the brief
insert into orders(id, token_hash, stage, payment_state, add_preview, sketch_url, brief_version) values
  ('00000000-0000-0000-0000-0000000029f1', 'h29f1', 'brief', 'held', true, null, 1),
  ('00000000-0000-0000-0000-0000000029f2', 'h29f2', 'brief', 'held', false, null, 1),
  ('00000000-0000-0000-0000-0000000029f3', 'h29f3', 'brief', 'held', true, 'https://sketch.nw-z.pages.dev', 1);
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f1', 'refunded'), false, 'refunded before owed: false');
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f1', 'owed'), true, 'owed');
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f1', 'owed'), false, 'owed twice: false');
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f1', 'refunded'), true, 'refunded from owed');
select is((select preview_refund from orders where id = '00000000-0000-0000-0000-0000000029f1'), 'refunded', 'state refunded');
select is((select string_agg(detail->>'state', ',' order by id) from order_events where order_id = '00000000-0000-0000-0000-0000000029f1'
  and kind = 'preview_refund'), 'owed,refunded', 'preview_refund events');
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f2', 'owed'), false, 'no add-on: false');
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f3', 'owed'), false, 'a sketch was sent: false (the $20 is kept)');
select is(set_preview_refund('00000000-0000-0000-0000-0000000029f1', 'maybe'), false, 'unknown state: false');

-- auto_build_candidates (Task 7): a sketch is not a build. c7: approved 7 h ago, only an ok sketch -> a candidate;
-- c8: approved 7 h ago with a stopped build -> not one
insert into orders(id, token_hash, stage, payment_state, approved_at, add_preview, build_plan) values
  ('00000000-0000-0000-0000-0000000029c7', 'h29c7', 'approved', 'captured', now() - interval '7 hours', true, 'plan e1'),
  ('00000000-0000-0000-0000-0000000029c8', 'h29c8', 'approved', 'captured', now() - interval '7 hours', false, 'plan e2');
insert into builds(order_id, kind, from_stage, started_by, status, finished_at) values
  ('00000000-0000-0000-0000-0000000029c7', 'sketch', 'submitted', 'owner', 'ok', now() - interval '8 hours'),
  ('00000000-0000-0000-0000-0000000029c8', 'build', 'approved', 'owner', 'stopped', now());
select ok(exists (select 1 from auto_build_candidates() where order_id = '00000000-0000-0000-0000-0000000029c7'),
  'an approved order whose only build is a sketch is an auto-build candidate');
select ok(not exists (select 1 from auto_build_candidates() where order_id = '00000000-0000-0000-0000-0000000029c8'),
  'an order with an earlier real build is not');
select is((select prosecdef from pg_proc where oid = 'public.auto_build_candidates()'::regprocedure), false,
  'auto_build_candidates stays security invoker');

-- grants: service_role only
select ok((select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute')
    and not has_function_privilege('authenticated', f, 'execute'))
  from unnest(array['queue_brief_draft(uuid,text)', 'claim_brief_draft(bigint)',
    'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'stale_brief_drafts()', 'draft_alert_due(uuid,timestamptz)', 'set_brief_example(bigint,boolean)',
    'example_briefs(int)', 'set_preview_refund(uuid,text)', 'send_brief(uuid,int,text,text,boolean,bigint,boolean,boolean,text[])',
    'create_order_from_checkout(text,text,uuid,text,text,int,int,int,text,text,text,text,text,text,int)', 'auto_build_candidates()']) f),
  'the 0029 functions: service_role only');

select * from finish();
rollback;
