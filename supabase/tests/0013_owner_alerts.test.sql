begin;
select plan(20);

insert into orders(id, number, token_hash, client_email, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000013a1', 3001, 'g1', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000013a2', 3002, 'g2', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held');

-- add_owner_alert: an id, then null for the same dedupe key
select ok((select add_owner_alert('00000000-0000-0000-0000-0000000013a1', 'new_order', 'new_order:3001', 1::smallint, 'New order 3001')) is not null,
  'add_owner_alert returns the new id');
select is(add_owner_alert('00000000-0000-0000-0000-0000000013a1', 'new_order', 'new_order:3001', 1::smallint, 'New order 3001'), null::bigint,
  'the same dedupe key returns null');
select is((select count(*)::int from owner_alerts where dedupe_key = 'new_order:3001'), 1, 'one row for the key');
select throws_ok($$select add_owner_alert(null, 'test', 'bad:prio', 3::smallint, 'x')$$, '23514', null, 'priority above 2 is refused');
select throws_ok($$select add_owner_alert(null, 'test', 'bad:prio2', -2::smallint, 'x')$$, '23514', null, 'priority below -1 is refused');
select is(add_owner_alert(null, 'test', 'test:1', 0::smallint, 'Test') is not null, true, 'an alert with no order is fine');

-- dismiss_alerts: only the given order and kinds
select add_owner_alert('00000000-0000-0000-0000-0000000013a1', 'brief_due', 'brief_due:3001', 1::smallint, 'Brief due 3001');
select add_owner_alert('00000000-0000-0000-0000-0000000013a1', 'stuck', 'stuck:3001', 1::smallint, 'Stuck 3001');
select add_owner_alert('00000000-0000-0000-0000-0000000013a2', 'new_order', 'new_order:3002', 1::smallint, 'New order 3002');
select is(dismiss_alerts('00000000-0000-0000-0000-0000000013a1', array['new_order', 'brief_due']), 2, 'dismiss_alerts counts what it dismissed');
select is((select array_agg(dedupe_key order by dedupe_key) from owner_alerts where dismissed_at is not null),
  array['brief_due:3001', 'new_order:3001'], 'only the given order and kinds are dismissed');
select is(dismiss_alerts('00000000-0000-0000-0000-0000000013a1', array['new_order', 'brief_due']), 0, 'already dismissed rows are not counted again');

-- dismiss_alert
select is(dismiss_alert((select id from owner_alerts where dedupe_key = 'stuck:3001')), true, 'dismiss_alert dismisses one');
select is(dismiss_alert((select id from owner_alerts where dedupe_key = 'stuck:3001')), false, 'and says false the second time');
select is(dismiss_alert(-1), false, 'and false for an unknown id');

-- unsent_alerts: sent_at null, attempts < 5, created within 2 days
delete from owner_alerts;
select add_owner_alert(null, 'test', 'u:fresh', 0::smallint, 'fresh');
select add_owner_alert(null, 'test', 'u:attempts', 0::smallint, 'attempts');
select add_owner_alert(null, 'test', 'u:old', 0::smallint, 'old');
select add_owner_alert(null, 'test', 'u:sent', 0::smallint, 'sent');
select add_owner_alert(null, 'test', 'u:four', 0::smallint, 'four');
update owner_alerts set send_attempts = 5 where dedupe_key = 'u:attempts';
update owner_alerts set created_at = now() - interval '3 days' where dedupe_key = 'u:old';
select mark_alert_sent((select id from owner_alerts where dedupe_key = 'u:sent'));
select note_alert_attempt((select id from owner_alerts where dedupe_key = 'u:four'));
select note_alert_attempt((select id from owner_alerts where dedupe_key = 'u:four'));
select note_alert_attempt((select id from owner_alerts where dedupe_key = 'u:four'));
select note_alert_attempt((select id from owner_alerts where dedupe_key = 'u:four'));
select is((select array_agg(dedupe_key order by dedupe_key) from unsent_alerts()), array['u:four', 'u:fresh'],
  'unsent skips 5 attempts, older than 2 days, and sent');
select is((select send_attempts from owner_alerts where dedupe_key = 'u:four'), 4, 'note_alert_attempt counts');
select ok((select sent_at is not null from owner_alerts where dedupe_key = 'u:sent'), 'mark_alert_sent sets sent_at');

-- M-6: hold_pending is no longer a payment state
select throws_ok($$insert into orders(number, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state)
  values (3099, 'g9', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'hold_pending')$$, '23514', null, 'hold_pending is refused');

-- N-2: a hold_orphaned event with cancelled=false is stuck, once per UTC day; cancelled=true is not
insert into order_events(order_id, kind, detail) values
  ('00000000-0000-0000-0000-0000000013a1', 'hold_orphaned', '{"cancelled": false}'),
  ('00000000-0000-0000-0000-0000000013a2', 'hold_orphaned', '{"cancelled": true}');
update orders set created_at = now() where id in ('00000000-0000-0000-0000-0000000013a1', '00000000-0000-0000-0000-0000000013a2');
select is((select array_agg(number || ':' || reason) from flag_stuck_orders() where reason = 'hold_orphaned'), array['3001:hold_orphaned'],
  'cancelled:false is flagged, cancelled:true is not');
select is((select count(*)::int from order_events where kind = 'stuck_hold_orphaned'), 1, 'a stuck_hold_orphaned event is written');
select is((select count(*)::int from flag_stuck_orders() where reason = 'hold_orphaned'), 0, 'not again the same UTC day');

-- grants
select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('add_owner_alert', 'mark_alert_sent', 'note_alert_attempt', 'unsent_alerts', 'dismiss_alerts', 'dismiss_alert', 'invoke_hourly')
    and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('add_owner_alert', 'mark_alert_sent', 'note_alert_attempt', 'unsent_alerts', 'dismiss_alerts', 'dismiss_alert')
    and has_function_privilege('service_role', p.oid, 'execute')) = 6,
  'anon and authenticated cannot run the new functions; service_role can run all but invoke_hourly');

select * from finish();
rollback;
