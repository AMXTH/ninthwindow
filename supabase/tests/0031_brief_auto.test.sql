-- 0031: the brief auto-send (settings, send_brief p_auto, brief_auto_due, the 10-minute cron)
begin;
select plan(30);

-- settings
select is((select (brief_auto_hours, auto_build_hours, handover_auto_hours)::text from settings where id = 1), '(3,3,3)',
  'brief_auto_hours 3; auto-build and auto-handover now 3 hours too');
select is((select string_agg(column_name || '=' || column_default, ',' order by column_name) from information_schema.columns
  where table_schema = 'public' and table_name = 'settings' and column_name in ('brief_auto_hours', 'auto_build_hours', 'handover_auto_hours')),
  'auto_build_hours=3,brief_auto_hours=3,handover_auto_hours=3', 'all three default to 3');
select throws_ok($$update settings set brief_auto_hours = 0 where id = 1$$, '23514', null, 'brief_auto_hours 0 refused');
select throws_ok($$update settings set brief_auto_hours = 24 where id = 1$$, '23514', null, 'brief_auto_hours 24 refused');
select throws_ok($$update settings set brief_auto_hours = null where id = 1$$, '23502', null, 'brief_auto_hours null refused');
select lives_ok($$update settings set brief_auto_hours = 23 where id = 1$$, 'brief_auto_hours 23 accepted');
update settings set brief_auto_hours = 3 where id = 1;
-- 0035: only drafts finished since brief_auto_since are auto-sent; this test's drafts finished before the migration ran
update settings set brief_auto_since = now() - interval '1 day' where id = 1;

-- orders (all paid unless said): b1 draft ready 2 h 10 min ago (due in 50 min: listed, 0039's 1-hour window); b2 draft ready 30 min ago (due in
-- 2 h 30 min: not yet); b3 draft failed; b4 draft 1 ready, a Redraft running; b5 brief already sent (stage brief); b6 not
-- paid (fee_paid); b7 Clickable preview, no sketch, no choice; b8 a preview whose $20 is already owed (listed); b9 a brief
-- row since the draft (listed only by stage otherwise); b10 a draft ready 4 h ago (overdue: listed, first)
insert into orders(id, token_hash, plan, stage, payment_state, add_preview, preview_refund) values
  ('00000000-0000-0000-0000-0000000031b1', 'h31b1', 'basic', 'submitted', 'held', false, null),
  ('00000000-0000-0000-0000-0000000031b2', 'h31b2', 'basic', 'submitted', 'held', false, null),
  ('00000000-0000-0000-0000-0000000031b3', 'h31b3', 'basic', 'submitted', 'held', false, null),
  ('00000000-0000-0000-0000-0000000031b4', 'h31b4', 'basic', 'submitted', 'hold_failed', false, null),
  ('00000000-0000-0000-0000-0000000031b5', 'h31b5', 'basic', 'brief', 'held', false, null),
  ('00000000-0000-0000-0000-0000000031b6', 'h31b6', 'basic', 'submitted', 'fee_paid', false, null),
  ('00000000-0000-0000-0000-0000000031b7', 'h31b7', 'basic', 'submitted', 'held', true, null),
  ('00000000-0000-0000-0000-0000000031b8', 'h31b8', 'basic', 'submitted', 'hold_expired', true, 'owed'),
  ('00000000-0000-0000-0000-0000000031b9', 'h31b9', 'basic', 'submitted', 'held', false, null),
  ('00000000-0000-0000-0000-000000031b10', 'h31b10', 'basic', 'submitted', 'held', false, null);
insert into brief_drafts(order_id, n, status, brief_md, created_at, finished_at) values
  ('00000000-0000-0000-0000-0000000031b1', 1, 'ready', '# B1', now() - interval '135 minutes', now() - interval '130 minutes'),
  ('00000000-0000-0000-0000-0000000031b2', 1, 'ready', '# B2', now() - interval '35 minutes', now() - interval '30 minutes'),
  ('00000000-0000-0000-0000-0000000031b3', 1, 'failed', null, now() - interval '5 hours', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-0000000031b4', 1, 'ready', '# B4', now() - interval '5 hours', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-0000000031b4', 2, 'running', null, now() - interval '10 minutes', null),
  ('00000000-0000-0000-0000-0000000031b5', 1, 'ready', '# B5', now() - interval '5 hours', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-0000000031b6', 1, 'ready', '# B6', now() - interval '5 hours', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-0000000031b7', 1, 'ready', '# B7', now() - interval '5 hours', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-0000000031b8', 1, 'ready', '# B8', now() - interval '135 minutes', now() - interval '130 minutes'),
  ('00000000-0000-0000-0000-0000000031b9', 1, 'ready', '# B9', now() - interval '5 hours', now() - interval '4 hours'),
  ('00000000-0000-0000-0000-000000031b10', 1, 'ready', '# B10', now() - interval '245 minutes', now() - interval '4 hours');
insert into briefs(order_id, version, markdown, pdf_path, counted) values
  ('00000000-0000-0000-0000-0000000031b9', 1, '# by hand', 'b9/v1.pdf', false);

create temp table due as
  select * from brief_auto_due() where order_id::text like '00000000-0000-0000-0000-0000000%31b%';
select is((select array_agg(right(order_id::text, 4) order by due_at, number) from due), array['1b10', '31b1', '31b8'],
  'listed: b10 (overdue), b1 and b8 (1 h or less left); soonest first');
select is((select due_at - finished_at from due where order_id = '00000000-0000-0000-0000-0000000031b1'), interval '3 hours',
  'due_at = the draft''s finished_at + brief_auto_hours');
select is((select (number, plan, draft_id)::text from due where order_id = '00000000-0000-0000-0000-0000000031b1'),
  (select (o.number, o.plan, d.id)::text from orders o join brief_drafts d on d.order_id = o.id
   where o.id = '00000000-0000-0000-0000-0000000031b1'), 'carries the number, plan and draft');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b2'), 'b2: more than 1 h left, not yet');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b3'), 'b3: a failed draft is never auto-sent');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b4'), 'b4: the newest draft is still running');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b5'), 'b5: a brief already went out');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b6'), 'b6: not paid');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b7'), 'b7: the owner decides on the missing preview');
select ok(not exists (select 1 from due where order_id = '00000000-0000-0000-0000-0000000031b9'), 'b9: a brief since the draft');

-- brief_auto_hours moves the line: at 1 hour, b2 (finished 30 min ago) is due in 30 minutes
update settings set brief_auto_hours = 1 where id = 1;
select ok(exists (select 1 from brief_auto_due() where order_id = '00000000-0000-0000-0000-0000000031b2'), 'brief_auto_hours 1: b2 listed');
update settings set brief_auto_hours = 3 where id = 1;

-- send_brief p_auto: recorded on the event; the order then leaves the list
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000031b1', 0, '# B1', 'b1/v1.pdf', false,
  (select id from brief_drafts where order_id = '00000000-0000-0000-0000-0000000031b1'), true)), 'sent', 'auto send: sent');
select is((select detail -> 'auto' from order_events where order_id = '00000000-0000-0000-0000-0000000031b1' and kind = 'brief_sent'),
  'true'::jsonb, 'brief_sent records auto: true');
select is((select (detail ->> 'draft')::bigint from order_events where order_id = '00000000-0000-0000-0000-0000000031b1' and kind = 'brief_sent'),
  (select id from brief_drafts where order_id = '00000000-0000-0000-0000-0000000031b1'), 'and the draft');
select ok(not exists (select 1 from brief_auto_due() where order_id = '00000000-0000-0000-0000-0000000031b1'), 'b1 sent: no longer listed');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000031b8', 0, '# B8', 'b8/v1.pdf', false)), 'sent',
  'the 0029 arguments still work');
select is((select detail -> 'auto' from order_events where order_id = '00000000-0000-0000-0000-0000000031b8' and kind = 'brief_sent'),
  'false'::jsonb, 'an owner send records auto: false');
select is((select count(*)::int from pg_proc where proname = 'send_brief'), 1, 'one send_brief (the 0029 one dropped)');

-- the 10-minute cron
select is((select (schedule, command)::text from cron.job where jobname = 'ninthwindow-brief-auto'),
  '("*/10 * * * *","select public.invoke_brief_auto()")', 'ninthwindow-brief-auto every 10 minutes runs invoke_brief_auto()');
select is(invoke_brief_auto(), null, 'no Vault secrets: no request');
select vault.create_secret('http://example.invalid/functions/v1/hourly', 'hourly_url');
select vault.create_secret('s3cret-for-the-test', 'cron_secret');
select isnt(invoke_brief_auto(), null, 'both secrets: a request is queued');
select is((select (url, headers ->> 'x-cron-secret', method, convert_from(body, 'UTF8')::jsonb ->> 'job')::text
  from net.http_request_queue order by id desc limit 1),
  '(http://example.invalid/functions/v1/hourly,s3cret-for-the-test,POST,brief-auto)', 'POST {"job": "brief-auto"} to the hourly URL');

-- grants
select ok((select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute')
    and not has_function_privilege('authenticated', f, 'execute'))
  from unnest(array['send_brief(uuid,int,text,text,boolean,bigint,boolean,boolean,text[])', 'brief_auto_due()']) f), 'service_role only');
select ok(not has_function_privilege('service_role', 'invoke_brief_auto()', 'execute')
  and not has_function_privilege('anon', 'invoke_brief_auto()', 'execute')
  and not has_function_privilege('authenticated', 'invoke_brief_auto()', 'execute'), 'invoke_brief_auto: no API role may call it');

select * from finish();
rollback;
