-- 0040 (task M1): brief_drafts.deck, finish_brief_draft(..., p_deck); (task M2): mockup builds; (task M5): designed briefs
begin;
select plan(81);

insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000040e1', 'h40e1', 'basic', 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000040e2', 'h40e2', 'basic', 'submitted', 'fee_paid');

-- the column
select is((select (data_type, is_nullable)::text from information_schema.columns
  where table_schema = 'public' and table_name = 'brief_drafts' and column_name = 'deck'), '(jsonb,YES)', 'brief_drafts.deck is nullable jsonb');

-- a draft made without a deck keeps deck null (the 0032 arguments still work)
create temp table q1 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000040e1', null);
select is(claim_brief_draft((select draft_id from q1)), true, 'claimed (no deck)');
select is(finish_brief_draft((select draft_id from q1), true, '# B', '## P', 'fits', '', 'T', 'claude-opus-5-5', null, 7,
  '["**Streaks**: keeps you going", "**Photos**: see it grow"]'), 'alert', 'finished without a deck');
select is((select deck is null from brief_drafts where id = (select draft_id from q1)), true, 'deck stays null when none is given');

-- finish_brief_draft stores the deck
create temp table q2 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000040e2', null);
select is(claim_brief_draft((select draft_id from q2)), true, 'claimed (with a deck)');
select is(finish_brief_draft((select draft_id from q2), true, '# B', '## P', 'fits', '', 'T', 'claude-opus-5-5', null, 7,
  '["**Streaks**: keeps you going", "**Photos**: see it grow"]',
  '{"headline": "Water your plants", "screens": ["Today", "Plants"], "steps": [{"title": "Add", "text": "Add a plant"}]}'),
  'alert', 'finished with a deck');
select is((select deck ->> 'headline' from brief_drafts where id = (select draft_id from q2)), 'Water your plants', 'the deck is stored');
select is((select deck -> 'screens' from brief_drafts where id = (select draft_id from q2)), '["Today", "Plants"]'::jsonb, 'the deck keeps its arrays');

-- the deck must be an object
select throws_ok($$update brief_drafts set deck = '[]'$$, '23514', null, 'a deck must be an object');

-- grants and the one finish_brief_draft
select ok(has_function_privilege('service_role',
    'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'execute')
  and not has_function_privilege('anon', 'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'execute'),
  'finish_brief_draft: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'finish_brief_draft'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1,
  'one finish_brief_draft, security invoker, search_path public, pg_temp');

-- 0040 (task M2): mockup builds. a1 the main flow; a2 at stage brief; a3 a Redraft while a mockup runs; a4 a brief sent
-- while a mockup runs; a5 a brief sent before any mockup; a6 a Redraft still running; a7 not paid; a8 the newest draft
-- has no deck; a9 the order moves on while a mockup runs; b0 Stop.
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000040a1', 'h40a1', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000040a2', 'h40a2', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000040a3', 'h40a3', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000040a4', 'h40a4', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000040a5', 'h40a5', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000040a6', 'h40a6', 'basic', 'submitted', 'hold_failed'),
  ('00000000-0000-0000-0000-0000000040a7', 'h40a7', 'basic', 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000040a8', 'h40a8', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000040a9', 'h40a9', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000040b0', 'h40b0', 'basic', 'submitted', 'hold_expired');
insert into brief_drafts(id, order_id, n, status, deck, finished_at) values
  (9040011, '00000000-0000-0000-0000-0000000040a1', 1, 'ready', '{"headline": "A"}', now()),
  (9040021, '00000000-0000-0000-0000-0000000040a2', 1, 'ready', '{"headline": "A"}', now()),
  (9040031, '00000000-0000-0000-0000-0000000040a3', 1, 'ready', '{"headline": "A"}', now()),
  (9040041, '00000000-0000-0000-0000-0000000040a4', 1, 'ready', '{"headline": "A"}', now()),
  (9040051, '00000000-0000-0000-0000-0000000040a5', 1, 'ready', '{"headline": "A"}', now()),
  (9040061, '00000000-0000-0000-0000-0000000040a6', 1, 'ready', '{"headline": "A"}', now()),
  (9040062, '00000000-0000-0000-0000-0000000040a6', 2, 'running', null, null),
  (9040071, '00000000-0000-0000-0000-0000000040a7', 1, 'ready', '{"headline": "A"}', now()),
  (9040081, '00000000-0000-0000-0000-0000000040a8', 1, 'ready', '{"headline": "A"}', now()),
  (9040082, '00000000-0000-0000-0000-0000000040a8', 2, 'ready', null, now()),
  (9040091, '00000000-0000-0000-0000-0000000040a9', 1, 'ready', '{"headline": "A"}', now()),
  (9040101, '00000000-0000-0000-0000-0000000040b0', 1, 'ready', '{"headline": "A"}', now());

-- the bucket and the columns
select ok((select not public and file_size_limit = 20971520 and allowed_mime_types = array['application/pdf', 'image/png']
  from storage.buckets where id = 'brief-mockups'), 'brief-mockups bucket: private, 20 MB, PDF and PNG only');
select is((select mockup_status from brief_drafts where id = 9040011), 'none', 'a draft starts with mockup_status none');
select throws_ok($$update brief_drafts set mockup_status = 'done' where id = 9040011$$, '23514', null, 'mockup_status is checked');
select throws_ok($$insert into builds(order_id, kind, from_stage, started_by, draft_id)
  values ('00000000-0000-0000-0000-0000000040a1', 'build', 'approved', 'owner', 9040011)$$, '23514', null,
  'only a mockup build has a draft');

-- mockup_due: lists a1, a3, a4, a9, b0; omits a2 and a5 (a brief sent), a6 (the newest draft not ready), a7 (not paid),
-- a8 (the newest draft has no deck)
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000040a5', 0, '# B', '00000000-0000-0000-0000-0000000040a5/brief-v1.pdf',
  false, 9040051)), 'sent', 'a5: brief sent');
select is((select string_agg(right(order_id::text, 2), ',' order by right(order_id::text, 2)) from mockup_due()
  where order_id::text like '00000000-0000-0000-0000-0000000040%'), 'a1,a3,a4,a9,b0', 'mockup_due lists only the orders due');
select is((select (number, draft_id)::text from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a1'),
  (select (number, 9040011)::text from orders where id = '00000000-0000-0000-0000-0000000040a1'), 'mockup_due: number and newest draft');

select is((select due_at from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a1'),
  (select d.finished_at + make_interval(hours => s.brief_auto_hours) from brief_drafts d, settings s where d.id = 9040011 and s.id = 1),
  'mockup_due: due_at is the draft''s auto-send time');

-- d1: a paid, submitted order on an old plan with a ready draft and a deck: never due, and start_build says wrong_plan
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000040d1', 'h40d1', 'starter', 'submitted', 'held');
insert into brief_drafts(id, order_id, n, status, deck, finished_at) values
  (9040111, '00000000-0000-0000-0000-0000000040d1', 1, 'ready', '{"headline": "A"}', now());
select ok(not exists (select 1 from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040d1'), 'd1: not $39: not due');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040d1', 'mockup', 'owner', null, 9040111)), 'wrong_plan',
  'd1: not $39: wrong_plan');
select is((select (mockup_status, (select count(*) from builds where order_id = '00000000-0000-0000-0000-0000000040d1'))::text
  from brief_drafts where id = 9040111), '(none,0)', 'd1: no build opened, the draft untouched');

-- start_build 'mockup': not_found, wrong_stage, no_draft
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040ff', 'mockup', 'auto', null, 9040011)), 'not_found',
  'unknown order: not_found');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a2', 'mockup', 'auto', null, 9040021)), 'wrong_stage',
  'stage brief: wrong_stage');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a1', 'mockup', 'auto', null)), 'no_draft',
  'no draft given: no_draft');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a1', 'mockup', 'auto', null, 9040031)), 'no_draft',
  'another order''s draft: no_draft');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a8', 'mockup', 'auto', null, 9040082)), 'no_draft',
  'the newest draft has no deck: no_draft');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a8', 'mockup', 'auto', null, 9040081)), 'no_draft',
  'not the newest draft: no_draft');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a6', 'mockup', 'auto', null, 9040062)), 'no_draft',
  'the newest draft is not ready: no_draft');
select is((select count(*)::int from builds where order_id::text like '00000000-0000-0000-0000-0000000040%'), 0, 'no build opened');

-- a1: started, busy, finished ok
create temp table m1 as select * from start_build('00000000-0000-0000-0000-0000000040a1', 'mockup', 'auto', null, 9040011);
select is((select outcome from m1), 'started', 'mockup started');
select is((select (kind, draft_id, from_stage, status)::text from builds where id = (select build_id from m1)),
  '(mockup,9040011,submitted,starting)', 'the mockup build row');
select is((select (stage, app_slug ~ '^nw-[a-z]{10}$')::text from orders where id = '00000000-0000-0000-0000-0000000040a1'),
  '(submitted,t)', 'stage unchanged, slug set');
select is((select (mockup_status, mockup_build_id = (select build_id from m1))::text from brief_drafts where id = 9040011),
  '(running,t)', 'the draft is running with this build');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a1', 'mockup', 'owner', null, 9040011)), 'busy',
  'a second mockup while one runs: busy');
select ok(not exists (select 1 from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a1'), 'not due while running');
select is(finish_build((select build_id from m1), true, null, 'sha1', 'ok',
  '00000000-0000-0000-0000-0000000040a1/d9040011-b' || (select build_id from m1) || '/brief.pdf',
  array['00000000-0000-0000-0000-0000000040a1/d9040011-b' || (select build_id from m1) || '/shot-1.png',
        '00000000-0000-0000-0000-0000000040a1/d9040011-b' || (select build_id from m1) || '/shot-2.png'],
  '{"bg": "#f7f3ea", "surface": "#ffffff", "text": "#1d2b1f", "muted": "#6b7a6d", "accent": "#2e7d4f", "font": "system-rounded"}'),
  'mockup_ready', 'mockup ok: mockup_ready');
select is((select (mockup_status, mockup_pdf_path like '%/d9040011-b%/brief.pdf', cardinality(mockup_shots), mockup_theme ->> 'accent')::text
  from brief_drafts where id = 9040011), '(ready,t,2,#2e7d4f)', 'the draft is ready with the PDF, the shots and the theme');
select is((select (stage, sketch_url, preview_url)::text from orders where id = '00000000-0000-0000-0000-0000000040a1'), '(submitted,,)',
  'the stage never moves; no sketch or preview');
select is((select string_agg(kind, ',' order by id) from order_events where order_id = '00000000-0000-0000-0000-0000000040a1'),
  'build_started,mockup_ok', 'events: build_started, mockup_ok');
select is((select (detail ->> 'draft', detail ->> 'shots')::text from order_events
  where order_id = '00000000-0000-0000-0000-0000000040a1' and kind = 'mockup_ok'), '(9040011,2)', 'mockup_ok names the draft and counts the shots');
select is(finish_build((select build_id from m1), false, null, null, 'late'), 'already', 'a second report: already');
select ok(not exists (select 1 from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a1'), 'not due once ready');

-- a1: the owner's Retry, then a failure
create temp table m2 as select * from start_build('00000000-0000-0000-0000-0000000040a1', 'mockup', 'owner', null, 9040011);
select is((select outcome from m2), 'started', 'Retry: started');
select is((select (mockup_status, mockup_pdf_path, mockup_shots, mockup_theme, mockup_build_id = (select build_id from m2))::text
  from brief_drafts where id = 9040011), '(running,,,,t)', 'Retry: the draft runs again, the old results cleared');
select is(finish_build((select build_id from m2), false, null, null, 'bad_mockup'), 'reverted', 'mockup failed: reverted');
select is((select (d.mockup_status, o.stage)::text from brief_drafts d join orders o on o.id = d.order_id where d.id = 9040011),
  '(failed,submitted)', 'the draft failed; the stage never moves');
select is((select string_agg(kind, ',' order by id) from order_events where order_id = '00000000-0000-0000-0000-0000000040a1'),
  'build_started,mockup_ok,build_started,mockup_failed', 'events: mockup_failed, never build_failed');
select ok(not exists (select 1 from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a1'), 'not due once failed');

-- a1: at most 8 mockup builds per order
insert into builds(order_id, kind, from_stage, started_by, status, draft_id)
select '00000000-0000-0000-0000-0000000040a1', 'mockup', 'submitted', 'owner', 'failed', 9040011 from generate_series(1, 6);
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a1', 'mockup', 'owner', null, 9040011)), 'limit',
  'the 9th mockup: limit');
update brief_drafts set mockup_status = 'none' where id = 9040011;
select ok(not exists (select 1 from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a1'), 'not due at the limit');

-- a3: a Redraft while the mockup runs; the old run's results go to the old draft only, then the new draft is due
create temp table m3 as select * from start_build('00000000-0000-0000-0000-0000000040a3', 'mockup', 'auto', null, 9040031);
select is((select outcome from m3), 'started', 'a3: mockup started');
insert into brief_drafts(id, order_id, n, status, deck, finished_at)
values (9040032, '00000000-0000-0000-0000-0000000040a3', 2, 'ready', '{"headline": "B"}', now());
select ok(not exists (select 1 from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a3'), 'a3: not due while the old run is open');
select is(finish_build((select build_id from m3), true, null, 'sha', 'ok', 'x/brief.pdf', array['x/shot-1.png', 'x/shot-2.png'],
  '{"bg": "#000000", "surface": "#111111", "text": "#ffffff", "muted": "#999999", "accent": "#FF0000", "font": "system-sans"}'),
  'mockup_ready', 'a3: the old run finishes');
select is((select string_agg(id || ':' || mockup_status || ':' || coalesce(mockup_pdf_path, '-'), ',' order by id) from brief_drafts
  where order_id = '00000000-0000-0000-0000-0000000040a3'), '9040031:ready:x/brief.pdf,9040032:none:-', 'only the old draft got the results');
select is((select draft_id from mockup_due() where order_id = '00000000-0000-0000-0000-0000000040a3'), 9040032::bigint,
  'a3: the newest draft is due');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a3', 'mockup', 'owner', null, 9040031)), 'no_draft',
  'a3: the old draft can no longer start one');
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040a3', 'mockup', 'auto', null, 9040032)), 'started',
  'a3: the newest draft starts its own');
select is((select string_agg(id || ':' || mockup_status, ',' order by id) from brief_drafts
  where order_id = '00000000-0000-0000-0000-0000000040a3'), '9040031:ready,9040032:running', 'a3: the old draft keeps its results');

-- a4: a brief sent while the mockup runs; the late report only updates the draft
create temp table m4 as select * from start_build('00000000-0000-0000-0000-0000000040a4', 'mockup', 'auto', null, 9040041);
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000040a4', 0, '# B', '00000000-0000-0000-0000-0000000040a4/brief-v1.pdf',
  false, 9040041)), 'sent', 'a4: brief sent while the mockup runs');
select is(finish_build((select build_id from m4), true, null, 'sha', 'ok', 'y/brief.pdf', array['y/shot-1.png', 'y/shot-2.png', 'y/shot-3.png'],
  '{"bg": "#000000", "surface": "#111111", "text": "#ffffff", "muted": "#999999", "accent": "#ff0000", "font": "system-mono"}'),
  'mockup_ready', 'a4: the late report: mockup_ready');
select is((select (o.stage, o.brief_version, d.mockup_status, cardinality(d.mockup_shots))::text from orders o join brief_drafts d on d.order_id = o.id
  where o.id = '00000000-0000-0000-0000-0000000040a4'), '(brief,1,ready,3)', 'a4: still at brief, version 1; only the draft changed');

-- a9: the order moves on while the mockup runs: the report is dropped and the draft failed
create temp table m9 as select * from start_build('00000000-0000-0000-0000-0000000040a9', 'mockup', 'auto', null, 9040091);
update orders set stage = 'declined', payment_state = 'released' where id = '00000000-0000-0000-0000-0000000040a9';
select is(finish_build((select build_id from m9), true, null, 'sha', 'ok', 'z/brief.pdf', array['z/shot-1.png', 'z/shot-2.png'], '{}'),
  'already', 'a9: the order moved on: already');
select is((select (b.status, b.summary, d.mockup_status, d.mockup_pdf_path)::text from builds b join brief_drafts d on d.id = b.draft_id
  where b.id = (select build_id from m9)), '(failed,stage_changed,failed,)', 'a9: build dropped, the draft failed, nothing stored');

-- b0: Stop fails the draft
select is((select outcome from start_build('00000000-0000-0000-0000-0000000040b0', 'mockup', 'owner', null, 9040101)), 'started', 'b0: started');
select is((select outcome from stop_build('00000000-0000-0000-0000-0000000040b0')), 'stopped', 'b0: stopped');
select is((select (d.mockup_status, o.stage)::text from brief_drafts d join orders o on o.id = d.order_id where d.id = 9040101),
  '(failed,submitted)', 'b0: a stopped mockup fails its draft; the stage stays');

-- a mockup is not a build: an approved order whose only builds are a sketch and a mockup is still auto-built
insert into orders(id, token_hash, plan, stage, payment_state, approved_at, build_plan) values
  ('00000000-0000-0000-0000-0000000040c1', 'h40c1', 'basic', 'approved', 'captured', now() - interval '7 hours', 'plan c1');
insert into builds(order_id, kind, from_stage, started_by, status) values
  ('00000000-0000-0000-0000-0000000040c1', 'sketch', 'submitted', 'owner', 'ok'),
  ('00000000-0000-0000-0000-0000000040c1', 'mockup', 'submitted', 'auto', 'ok');
select ok(exists (select 1 from auto_build_candidates() where order_id = '00000000-0000-0000-0000-0000000040c1'),
  'an approved order with only a sketch and a mockup is an auto-build candidate');

-- grants, and one start_build and one finish_build
select ok((select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute')
    and not has_function_privilege('authenticated', f, 'execute'))
  from unnest(array['start_build(uuid,text,text,text,bigint)', 'finish_build(bigint,boolean,text,text,text,text,text[],jsonb)',
    'mockup_due()', 'stop_build(uuid)', 'auto_build_candidates()']) f),
  'start_build, finish_build, mockup_due, stop_build, auto_build_candidates: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('start_build', 'finish_build', 'mockup_due') and not p.prosecdef
  and p.proconfig = array['search_path=public, pg_temp']), 3,
  'one start_build, one finish_build, one mockup_due: security invoker, search_path public, pg_temp');

-- task M5: briefs.designed and briefs.mockup_shots, set by send_brief(..., p_designed, p_mockup_shots)
select is((select string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by column_name)
  from information_schema.columns where table_schema = 'public' and table_name = 'briefs' and column_name in ('designed', 'mockup_shots')),
  'designed:boolean:NO:false,mockup_shots:ARRAY:YES:', 'briefs.designed (not null, default false) and briefs.mockup_shots (text[], nullable)');
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000040f1', 'h40f1', 'basic', 'submitted', 'held');
insert into brief_drafts(id, order_id, n, status, brief_md) values (9040501, '00000000-0000-0000-0000-0000000040f1', 1, 'ready', '# F1');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000040f1', 0, '# F1', 'f1/v1.pdf', false, 9040501, true,
  true, array['f1/d-b/shot-1.png', 'f1/d-b/shot-2.png'])), 'sent', 'a designed send');
select is((select (designed, mockup_shots, draft_id)::text from briefs where order_id = '00000000-0000-0000-0000-0000000040f1' and version = 1),
  '(t,"{f1/d-b/shot-1.png,f1/d-b/shot-2.png}",9040501)', 'the designed send records designed and the shots');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000040f1', 1, '# F1 edited', 'f1/v2.pdf', false, 9040501)), 'updated',
  'the 0031 arguments still work');
select is((select (designed, mockup_shots is null)::text from briefs where order_id = '00000000-0000-0000-0000-0000000040f1' and version = 2),
  '(f,t)', 'a plain send: designed false, no shots');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000040f1', 2, '# F1', 'f1/v3.pdf', false, null, false,
  false, array['f1/x.png'])), 'updated', 'a plain send given shots');
select is((select (designed, mockup_shots is null)::text from briefs where order_id = '00000000-0000-0000-0000-0000000040f1' and version = 3),
  '(f,t)', 'shots are kept only with a designed send');
select throws_ok($$insert into briefs(order_id, version, pdf_path, counted, designed, mockup_shots) values
  ('00000000-0000-0000-0000-0000000040f1', 9, 'x', false, true, array['a', 'b', 'c', 'd', 'e', 'f'])$$, '23514', null, 'at most 5 shots (3 until 0041)');
select ok(has_function_privilege('service_role', 'send_brief(uuid,int,text,text,boolean,bigint,boolean,boolean,text[])', 'execute')
  and not has_function_privilege('anon', 'send_brief(uuid,int,text,text,boolean,bigint,boolean,boolean,text[])', 'execute')
  and not has_function_privilege('authenticated', 'send_brief(uuid,int,text,text,boolean,bigint,boolean,boolean,text[])', 'execute'),
  'send_brief: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'send_brief'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1,
  'one send_brief (the 0031 one dropped): security invoker, search_path public, pg_temp');
select is((select count(*)::int from pg_proc where proname = 'send_brief'), 1, 'no other send_brief anywhere');

select * from finish();
rollback;
