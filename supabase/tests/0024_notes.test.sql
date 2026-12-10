-- 0024: notes keys, pairing codes, notes, round submission and rulings, rounds left
begin;
select plan(110);

-- s: delivered Starter; t: delivered 30 days (3 a day); c: delivered, closing; e: delivered 2 weeks, plan ended;
-- b: brief; p: delivered 2 weeks (pairing); r: delivered 2 weeks (limits, rulings); q: delivered Starter, plan end
-- passed while paused (a round queued); u: delivered Starter (a returned round resumes the clock); k: complete
insert into orders(id, token_hash, stage, plan, app_slug, delivered_at, plan_ends_at, rounds_max, rounds_per_day, paused_at, closing_at) values
  ('00000000-0000-0000-0000-0000000024a1', 'h24s', 'delivered', 'starter', 'nw-ssssssssss', now() - interval '1 day', now() + interval '2 days', 3, null, null, null),
  ('00000000-0000-0000-0000-0000000024a2', 'h24t', 'delivered', 'thirty_days', 'nw-tttttttttt', now() - interval '1 day', now() + interval '20 days', null, 3, null, null),
  ('00000000-0000-0000-0000-0000000024a3', 'h24c', 'delivered', 'starter', 'nw-cccccccccc', now() - interval '1 day', now() + interval '2 days', 3, null, null, now() - interval '1 hour'),
  ('00000000-0000-0000-0000-0000000024a4', 'h24e', 'delivered', 'two_weeks', 'nw-eeeeeeeeee', now() - interval '15 days', now() - interval '1 hour', 14, null, null, null),
  ('00000000-0000-0000-0000-0000000024a5', 'h24b', 'brief', 'starter', null, null, null, null, null, null, null),
  ('00000000-0000-0000-0000-0000000024a6', 'h24p', 'delivered', 'two_weeks', 'nw-pppppppppp', now() - interval '1 day', now() + interval '10 days', 14, null, null, null),
  ('00000000-0000-0000-0000-0000000024a7', 'h24r', 'delivered', 'two_weeks', 'nw-rrrrrrrrrr', now() - interval '1 day', now() + interval '10 days', 14, null, null, null),
  ('00000000-0000-0000-0000-0000000024a8', 'h24q', 'delivered', 'starter', 'nw-qqqqqqqqqq', now() - interval '3 days', now() - interval '1 hour', 3, null, now() - interval '2 hours', null),
  ('00000000-0000-0000-0000-0000000024a9', 'h24u', 'delivered', 'starter', 'nw-uuuuuuuuuu', now() - interval '1 day', now() + interval '1 day', 3, null, null, null),
  ('00000000-0000-0000-0000-0000000024aa', 'h24k', 'complete', 'starter', 'nw-kkkkkkkkkk', now() - interval '9 days', now() - interval '6 days', 3, null, null, now() - interval '6 days');
insert into rounds(order_id, number, status, sent_at, due_at) values
  ('00000000-0000-0000-0000-0000000024a4', 1, 'delivered', now() - interval '10 days', now() - interval '9 days'),
  ('00000000-0000-0000-0000-0000000024a8', 1, 'queued', now() - interval '2 hours', now() + interval '22 hours');
insert into notes_keys(order_id, key_hash) values
  ('00000000-0000-0000-0000-0000000024a1', 'ks'), ('00000000-0000-0000-0000-0000000024a2', 'kt'),
  ('00000000-0000-0000-0000-0000000024a3', 'kc'), ('00000000-0000-0000-0000-0000000024a4', 'ke'),
  ('00000000-0000-0000-0000-0000000024a7', 'kr'), ('00000000-0000-0000-0000-0000000024a9', 'ku');

-- schema
select ok((select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('public.notes_keys'::regclass, 'public.pair_codes'::regclass, 'public.notes'::regclass))
  and not exists (select 1 from pg_policies where tablename in ('notes_keys', 'pair_codes', 'notes')), 'notes_keys, pair_codes, notes: RLS on, no policies');
select is((select public from storage.buckets where id = 'note-photos'), false, 'note-photos bucket private');
select throws_ok($$insert into notes(round_id, order_id, position, text, kind) select id, order_id, 1, '', 'change' from rounds where order_id = '00000000-0000-0000-0000-0000000024a4'$$,
  '23514', null, 'an empty note refused');
select throws_ok($$insert into notes(round_id, order_id, position, text, kind) select id, order_id, 1, repeat('x', 2001), 'change' from rounds where order_id = '00000000-0000-0000-0000-0000000024a4'$$,
  '23514', null, 'a note over 2000 characters refused');
select throws_ok($$insert into notes(round_id, order_id, position, text, kind) select id, order_id, 1, 'x', 'wish' from rounds where order_id = '00000000-0000-0000-0000-0000000024a4'$$,
  '23514', null, 'note kind checked');
select throws_ok($$insert into notes(round_id, order_id, position, text, kind, tag) select id, order_id, 1, 'x', 'change', 'mood' from rounds where order_id = '00000000-0000-0000-0000-0000000024a4'$$,
  '23514', null, 'note tag checked');
select throws_ok($$insert into notes(round_id, order_id, position, text, kind, ruling) select id, order_id, 1, 'x', 'change', 'maybe' from rounds where order_id = '00000000-0000-0000-0000-0000000024a4'$$,
  '23514', null, 'note ruling checked');
select throws_ok($$insert into notes_keys(order_id, key_hash) values ('00000000-0000-0000-0000-0000000024a6', 'ks')$$, '23505', null, 'key hashes unique');

-- pairing: mint
select is(mint_pair_code('00000000-0000-0000-0000-0000000024a5', 'pc-b'), 'wrong_stage', 'mint at brief: wrong_stage');
select is(mint_pair_code('00000000-0000-0000-0000-0000000024a3', 'pc-c'), 'wrong_stage', 'mint while closing: wrong_stage');
select is(mint_pair_code('00000000-0000-0000-0000-0000000024ff', 'pc-x'), 'wrong_stage', 'mint for an unknown order: wrong_stage');
select is(mint_pair_code('00000000-0000-0000-0000-0000000024a6', 'pc-1'), 'ok', 'mint on a delivered order: ok');
select is((select (order_id, expires_at = now() + interval '10 minutes', used_at)::text from pair_codes where code_hash = 'pc-1'),
  '(00000000-0000-0000-0000-0000000024a6,t,)', 'code stored as its hash, valid 10 minutes, unused');
select ok(not exists (select 1 from pair_codes where code_hash in ('pc-b', 'pc-c', 'pc-x')), 'refused mints store nothing');

-- pairing: redeem
select is((select (outcome, order_id)::text from redeem_pair_code('pc-nope', 'kh-0')), '(bad_code,)', 'unknown code: bad_code');
select is((select (outcome, order_id)::text from redeem_pair_code('pc-1', 'kh-1')), '(ok,00000000-0000-0000-0000-0000000024a6)', 'redeem: ok with the order');
select is((select used_at from pair_codes where code_hash = 'pc-1'), now(), 'code marked used');
select is((select (order_id, revoked_at, last_used_at)::text from notes_keys where key_hash = 'kh-1'), '(00000000-0000-0000-0000-0000000024a6,,)', 'key stored as its hash, active');
select is((select (outcome, order_id)::text from redeem_pair_code('pc-1', 'kh-1b')), '(used,)', 'a used code cannot be reused');
select ok(not exists (select 1 from notes_keys where key_hash = 'kh-1b'), 'no key for a reused code');
select is(mint_pair_code('00000000-0000-0000-0000-0000000024a6', 'pc-2'), 'ok', 'second code minted');
update pair_codes set expires_at = expires_at - interval '10 minutes' where code_hash = 'pc-2';
select is((select (outcome, order_id)::text from redeem_pair_code('pc-2', 'kh-2x')), '(expired,)', 'a code 10 minutes old: expired');
select ok(not exists (select 1 from notes_keys where key_hash = 'kh-2x'), 'no key for an expired code');
select is(mint_pair_code('00000000-0000-0000-0000-0000000024a6', 'pc-6'), 'ok', 'a code minted before Close job');
update orders set closing_at = now() where id = '00000000-0000-0000-0000-0000000024a6';
select is((select (outcome, order_id)::text from redeem_pair_code('pc-6', 'kh-6')), '(expired,)', 'redeemed once the job is closing: expired');
select ok(not exists (select 1 from notes_keys where key_hash = 'kh-6'), 'no key for a closing order');
update orders set closing_at = null where id = '00000000-0000-0000-0000-0000000024a6';

-- a 4th device revokes the oldest key
select is(mint_pair_code('00000000-0000-0000-0000-0000000024a6', 'pc-3') || mint_pair_code('00000000-0000-0000-0000-0000000024a6', 'pc-4')
  || mint_pair_code('00000000-0000-0000-0000-0000000024a6', 'pc-5'), 'okokok', 'three more codes');
select is((select outcome from redeem_pair_code('pc-3', 'kh-2')), 'ok', 'second device paired');
select is((select outcome from redeem_pair_code('pc-4', 'kh-3')), 'ok', 'third device paired');
select is((select string_agg(key_hash, ',' order by id) from notes_keys where order_id = '00000000-0000-0000-0000-0000000024a6' and revoked_at is null),
  'kh-1,kh-2,kh-3', 'three keys active');
select is((select outcome from redeem_pair_code('pc-5', 'kh-4')), 'ok', 'fourth device paired');
select is((select string_agg(key_hash, ',' order by id) from notes_keys where order_id = '00000000-0000-0000-0000-0000000024a6' and revoked_at is null),
  'kh-2,kh-3,kh-4', 'the oldest key revoked, three active');
select is((select revoked_at from notes_keys where key_hash = 'kh-1'), now(), 'kh-1 revoked now');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000024a6' and kind = 'notes_key_paired'
  and detail = '{"revoked": 1}'::jsonb), 'pairing writes an order event (with the count revoked)');

-- key_order
select is((select count(*)::int from key_order('kh-1')), 0, 'a revoked key: nothing');
select is((select count(*)::int from key_order('kh-nope')), 0, 'an unknown key: nothing');
select is((select (order_id, slug, plan, stage, closing_at, plan_ends_at = now() + interval '10 days', paused_at, rounds_left, per_day, open, reason)::text from key_order('kh-2')),
  '(00000000-0000-0000-0000-0000000024a6,nw-pppppppppp,two_weeks,delivered,,t,,14,f,t,)', 'key_order: the order, its plan and rounds left');
select is((select last_used_at from notes_keys where key_hash = 'kh-2'), now(), 'key_order touches last_used_at');
select is((select last_used_at from notes_keys where key_hash = 'kh-1'), null, 'a revoked key is not touched');

-- save_last_check
select is(save_last_check('kh-2', '[{"text": "Make it blue", "kind": "change"}]'), true, 'save_last_check on an active key');
select is((select last_check from notes_keys where key_hash = 'kh-2'), '[{"text": "Make it blue", "kind": "change"}]'::jsonb, 'last check stored on the key');
select is(save_last_check('kh-1', '[]'), false, 'save_last_check on a revoked key: false');
select throws_ok($$select save_last_check('kh-2', (select jsonb_agg(i) from generate_series(1, 26) i))$$, '22023', null, 'a check of 26 lines refused');
select throws_ok($$select save_last_check('kh-2', '{"text": "not a list"}')$$, '22023', null, 'a check that is an object refused');
select throws_ok($$select save_last_check('kh-2', '"text"')$$, '22023', null, 'a check that is a string refused');

-- revoke_notes_keys
select is(revoke_notes_keys('00000000-0000-0000-0000-0000000024a6'), 3, 'revoke: three keys revoked');
select is((select count(*)::int from key_order('kh-2')), 0, 'a revoked key finds nothing');
select is(revoke_notes_keys('00000000-0000-0000-0000-0000000024a6'), 0, 'revoke again: none left to revoke');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000024a6' and kind = 'notes_keys_revoked'
  and detail = '{"count": 3}'::jsonb), 'revoke writes an order event');

-- rounds_left
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a1')), '(3,f,t,)', 'Starter: 3 left');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a2')), '(3,t,t,)', '30 days: 3 left today');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a3')), '(3,f,f,closing)', 'closing: not open');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a4')), '(13,f,f,ended)', 'plan ended: not open');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a5')), '(0,f,f,not_delivered)', 'brief: not delivered');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a8')), '(2,f,t,)',
  'plan end passed while paused: still open (paused time is added back)');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024aa')), '(3,f,f,ended)', 'complete: ended');

-- submit_round: Starter, 3 sends then none_left
create temp table s1 as select * from submit_round('ks', '[{"text": "Make the header blue", "kind": "change", "tag": "style", "flagged": false, "flag_reason": null}]', 'make the header blue please');
select is((select (outcome, number)::text from s1), '(sent,1)', 'Starter: first send');
select is((select (status, counted, sent_at = now(), due_at = now() + interval '24 hours', raw_words)::text from rounds where id = (select round_id from s1)),
  '(queued,t,t,t,"make the header blue please")', 'round queued, counted, due in 24 hours, raw words kept');
select is((select (order_id, position, text, kind, tag, flagged, flag_reason, ruling, photo_path)::text from notes where round_id = (select round_id from s1)),
  '(00000000-0000-0000-0000-0000000024a1,1,"Make the header blue",change,style,f,,,)', 'its note stored');
select is((select paused_at from orders where id = '00000000-0000-0000-0000-0000000024a1'), now(), 'plan_clock ran: the clock is paused');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000024a1' and kind = 'round_sent'
  and detail->>'number' = '1' and detail->>'notes' = '1' and not detail ? 'text'), 'round_sent event, counts only');
create temp table s2 as select * from submit_round('ks', '[{"text": "Add a dark mode", "kind": "change", "tag": "feature", "flagged": true, "flag_reason": "The brief has no dark mode."}, {"text": "Can the logo be bigger?", "kind": "question", "tag": "layout", "flagged": false}]', null);
select is((select (outcome, number)::text from s2), '(sent,2)', 'Starter: second send');
select is((select string_agg(position || ':' || kind || ':' || flagged || ':' || coalesce(flag_reason, '-'), ',' order by position) from notes where round_id = (select round_id from s2)),
  '1:change:true:The brief has no dark mode.,2:question:false:-', 'notes kept in order with kind and flag');
select is((select raw_words from rounds where id = (select round_id from s2)), null, 'no raw words: null');
select is((select (outcome, number)::text from submit_round('ks', '[{"text": "Fix the footer", "kind": "change", "tag": "bug", "flagged": false}]', '')), '(sent,3)', 'Starter: third send');
select is((select (outcome, round_id, number)::text from submit_round('ks', '[{"text": "One more", "kind": "change", "tag": "other", "flagged": false}]', '')), '(none_left,,)', 'Starter: fourth send none_left');
select is((select count(*)::int from rounds where order_id = '00000000-0000-0000-0000-0000000024a1'), 3, 'no fourth round written');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a1')), '(0,f,f,none_left)', 'Starter: none left');

-- submit_round: 30 days, 3 a day (ET)
select is((select outcome from submit_round('kt', '[{"text": "a", "kind": "change", "tag": "style", "flagged": false}]', null))
  || (select outcome from submit_round('kt', '[{"text": "b", "kind": "change", "tag": "style", "flagged": false}]', null))
  || (select outcome from submit_round('kt', '[{"text": "c", "kind": "change", "tag": "style", "flagged": false}]', null)), 'sentsentsent', '30 days: three sends today');
select is((select outcome from submit_round('kt', '[{"text": "d", "kind": "change", "tag": "style", "flagged": false}]', null)), 'none_left', '30 days: fourth today none_left');
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a2')), '(0,t,f,none_left)', '30 days: none left today');
update rounds set sent_at = (date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York') - interval '1 second'
where order_id = '00000000-0000-0000-0000-0000000024a2';
select is((select ("left", per_day, open, reason)::text from rounds_left('00000000-0000-0000-0000-0000000024a2')), '(3,t,t,)', '30 days: a new ET day, 3 left again');
select is((select (outcome, number)::text from submit_round('kt', '[{"text": "e", "kind": "change", "tag": "style", "flagged": false}]', null)), '(sent,4)', '30 days: sends again the next ET day');
update rounds set sent_at = date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York'
where order_id = '00000000-0000-0000-0000-0000000024a2' and number = 4;
select is((select "left" from rounds_left('00000000-0000-0000-0000-0000000024a2')), 2, 'a round sent at ET midnight counts for that day');

-- submit_round: limits and bad input (order r)
select is((select (outcome, round_id, number)::text from submit_round('kr', (select jsonb_agg(jsonb_build_object('text', 'line ' || i, 'kind', 'change', 'tag', 'other', 'flagged', false)) from generate_series(1, 26) i), null)),
  '(too_many,,)', '26 lines: too_many');
create temp table r25 as select * from submit_round('kr', (select jsonb_agg(jsonb_build_object('text', 'line ' || i, 'kind', 'change', 'tag', 'other', 'flagged', false)) from generate_series(1, 25) i), null);
select is((select (outcome, number)::text from r25), '(sent,1)', '25 lines: sent');
select is((select count(*)::int from notes where round_id = (select round_id from r25)), 25, '25 notes stored');
select is((select outcome from submit_round('kr', (select jsonb_agg(jsonb_build_object('text', 'photo ' || i, 'kind', 'change', 'tag', 'other', 'flagged', false,
  'photo_path', '00000000-0000-0000-0000-0000000024a7/p' || i || '.jpg')) from generate_series(1, 6) i), null)), 'too_many', '6 photos: too_many');
create temp table r5 as select * from submit_round('kr', (select jsonb_agg(jsonb_build_object('text', 'photo ' || i, 'kind', 'change', 'tag', 'other', 'flagged', false,
  'photo_path', '00000000-0000-0000-0000-0000000024a7/p' || i || '.jpg')) from generate_series(1, 5) i), null);
select is((select (outcome, number)::text from r5), '(sent,2)', '5 photos: sent');
select is((select count(photo_path)::int from notes where round_id = (select round_id from r5)), 5, 'photo paths stored');
select is((select outcome from submit_round('kr', '[]', null)), 'bad', 'no lines: bad');
select is((select outcome from submit_round('kr', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false}]', repeat('w', 24001))), 'bad', 'raw words over 24,000 characters: bad');
select is((select outcome from submit_round('kr', '{"text": "x"}', null)), 'bad', 'not a list: bad');
select is((select outcome from submit_round('kr', '[{"text": "", "kind": "change", "tag": "style", "flagged": false}]', null)), 'bad', 'an empty line: bad');
select is((select outcome from submit_round('kr', jsonb_build_array(jsonb_build_object('text', repeat('x', 2001), 'kind', 'change', 'tag', 'style', 'flagged', false)), null)), 'bad', 'a line over 2000 characters: bad');
select is((select outcome from submit_round('kr', '[{"text": "x", "kind": "wish", "tag": "style", "flagged": false}]', null)), 'bad', 'an unknown kind: bad');
select is((select outcome from submit_round('kr', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false, "photo_path": "00000000-0000-0000-0000-0000000024a1/p.jpg"}]', null)),
  'bad', 'a photo of another order: bad');
select is((select outcome from submit_round('kh-nope', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false}]', null)), 'bad', 'an unknown key: bad');
select is((select outcome from submit_round('kh-2', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false}]', null)), 'bad', 'a revoked key: bad');
select is((select count(*)::int from rounds where order_id = '00000000-0000-0000-0000-0000000024a7'), 2, 'refused sends write no round');

-- submit_round: closed
select is((select (outcome, round_id, number)::text from submit_round('kc', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false}]', null)), '(closed,,)', 'sent while closing: closed');
select is((select outcome from submit_round('ke', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false}]', null)), 'closed', 'sent after the plan ended: closed');
update orders set closing_at = null, handover_ready_at = now() where id = '00000000-0000-0000-0000-0000000024a3';
select is((select outcome from submit_round('kc', '[{"text": "x", "kind": "change", "tag": "style", "flagged": false}]', null)), 'closed', 'sent once the handover is ready: closed');
select is((select count(*)::int from rounds where order_id = '00000000-0000-0000-0000-0000000024a3'), 0, 'no round on a closed order');

-- rule_note: striking every note returns the round and gives it back
create temp table r3 as select * from submit_round('kr', '[{"text": "A whole new settings screen", "kind": "change", "tag": "feature", "flagged": true, "flag_reason": "The brief has one screen."}, {"text": "And a login", "kind": "change", "tag": "feature", "flagged": true, "flag_reason": "No accounts in the brief."}]', null);
select is((select ("left", open)::text from rounds_left('00000000-0000-0000-0000-0000000024a7')), '(11,t)', '3 rounds sent: 11 left');
select is(rule_note(999999999, 'struck', 'x'), 'not_found', 'unknown note: not_found');
select is(rule_note((select id from notes where round_id = (select round_id from r3) and position = 1), 'struck', 'A new screen is a new feature.'), 'ok', 'first note struck');
select is((select (n.ruling, n.ruling_reason, r.status)::text from notes n join rounds r on r.id = n.round_id where n.round_id = (select round_id from r3) and n.position = 1),
  '(struck,"A new screen is a new feature.",queued)', 'ruling stored; round still queued');
select is(rule_note((select id from notes where round_id = (select round_id from r3) and position = 2), 'let_through', '  '), 'ok', 'second note let through');
select is((select (n.ruling, n.ruling_reason, r.status)::text from notes n join rounds r on r.id = n.round_id where n.round_id = (select round_id from r3) and n.position = 2),
  '(let_through,,queued)', 'blank reason stored as null; one note let through keeps the round');
select is(rule_note((select id from notes where round_id = (select round_id from r3) and position = 2), 'struck', null), 'ok', 'second note struck too');
select is((select (status, counted)::text from rounds where id = (select round_id from r3)), '(returned,f)', 'every note struck: round returned, not counted');
select is((select ("left", open)::text from rounds_left('00000000-0000-0000-0000-0000000024a7')), '(12,t)', 'the round is given back');
select ok(exists (select 1 from order_events where order_id = '00000000-0000-0000-0000-0000000024a7' and kind = 'round_returned'
  and detail->>'round' = (select round_id from r3)::text)
  and (select count(*) from order_events where order_id = '00000000-0000-0000-0000-0000000024a7' and kind = 'note_ruled') = 3,
  'note_ruled and round_returned events written');

-- a returned round runs plan_clock: the only open round gone, the paused time is added to the plan
create temp table u1 as select * from submit_round('ku', '[{"text": "Rebuild it as a game", "kind": "change", "tag": "feature", "flagged": true, "flag_reason": "A new app."}]', null);
update orders set paused_at = now() - interval '5 hours' where id = '00000000-0000-0000-0000-0000000024a9';
select is(rule_note((select id from notes where round_id = (select round_id from u1)), 'struck', 'A different app.'), 'ok', 'only note struck');
select is((select (paused_at, plan_ends_at = now() + interval '1 day 5 hours')::text from orders where id = '00000000-0000-0000-0000-0000000024a9'),
  '(,t)', 'clock resumes; the plan ends 5 hours later');
select is((select "left" from rounds_left('00000000-0000-0000-0000-0000000024a9')), 3, 'Starter gets the round back');

-- grants: the new functions are service_role only
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('save_last_check', 'mint_pair_code', 'redeem_pair_code', 'key_order', 'rounds_left', 'submit_round', 'rule_note', 'revoke_notes_keys')
    and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('save_last_check', 'mint_pair_code', 'redeem_pair_code', 'key_order', 'rounds_left', 'submit_round', 'rule_note', 'revoke_notes_keys')
    and has_function_privilege('service_role', p.oid, 'execute')) = 8,
  'anon and authenticated cannot run the notes functions; service_role can run all 8');
set local role anon;
select throws_ok($$select * from public.key_order('ks')$$, '42501', null, 'anon cannot call key_order');
select throws_ok($$select * from public.submit_round('ks', '[]', null)$$, '42501', null, 'anon cannot call submit_round');
reset role;

select * from finish();
rollback;
