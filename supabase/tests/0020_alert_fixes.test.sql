begin;
select plan(18);

-- I-4: final only at stage brief with all 3 changes used
insert into orders(id, number, token_hash, client_email, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_expires_at, brief_changes) values
  ('00000000-0000-0000-0000-0000000020a1', 5001, 'n1', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', now() + interval '3 hours', 0),
  ('00000000-0000-0000-0000-0000000020a2', 5002, 'n2', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', now() + interval '3 hours', 2),
  ('00000000-0000-0000-0000-0000000020a3', 5003, 'n3', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', now() + interval '3 hours', 3),
  ('00000000-0000-0000-0000-0000000020a4', 5004, 'n4', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() + interval '3 hours', 0);
select is((select array_agg(number || ':' || final order by number) from holds_ending_soon() where number between 5001 and 5004),
  array['5001:false', '5002:false', '5003:true', '5004:false'], 'final brief only when all 3 changes are used');

-- I-2: stuck events. Order b1: day-1 event with an open alert, day-2 event new.
insert into orders(id, number, token_hash, client_email, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000020b1', 5011, 'p1', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000020b2', 5012, 'p2', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000020b3', 5013, 'p3', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid');
insert into order_events(id, order_id, kind, detail, at) values
  (920001, '00000000-0000-0000-0000-0000000020b1', 'stuck_fee_paid', '{}', now() - interval '25 hours'),
  (920002, '00000000-0000-0000-0000-0000000020b1', 'stuck_fee_paid', '{}', now() - interval '1 hour'),
  (920003, '00000000-0000-0000-0000-0000000020b2', 'stuck_fee_paid', '{}', now() - interval '25 hours'),
  (920004, '00000000-0000-0000-0000-0000000020b2', 'stuck_fee_paid', '{}', now() - interval '1 hour'),
  (920005, '00000000-0000-0000-0000-0000000020b2', 'stuck_order_email', '{}', now() - interval '1 hour'),
  (920006, '00000000-0000-0000-0000-0000000020b3', 'stuck_fee_paid', '{}', now() - interval '30 hours'),
  (920007, '00000000-0000-0000-0000-0000000020b3', 'stuck_fee_paid', '{}', now() - interval '6 hours'),
  (920008, '00000000-0000-0000-0000-0000000020b3', 'duplicate_payment', '{}', now() - interval '30 hours'),
  (920009, '00000000-0000-0000-0000-0000000020b3', 'duplicate_payment', '{}', now() - interval '6 hours');
insert into owner_alerts(id, order_id, kind, dedupe_key, priority, title, sent_at, send_attempts, dismissed_at) values
  (92001, '00000000-0000-0000-0000-0000000020b1', 'stuck', 'event:920001', 2, 't', now() - interval '25 hours', 1, null),
  (92002, '00000000-0000-0000-0000-0000000020b2', 'stuck', 'event:920003', 2, 't', now() - interval '25 hours', 1, now() - interval '2 hours'),
  (92003, null, 'test', 'test:1', 0, 't', null, 0, null);

create temp table ev as select * from alertable_events(now() - interval '2 days');
select is((select array_agg(event_id order by event_id) from ev where order_id = '00000000-0000-0000-0000-0000000020b1'), array[920002::bigint],
  'the newest stuck event stands for the order and reason; the older one is not listed');
select is((select repeat_of from ev where event_id = 920002), 92001::bigint, 'repeat_of is the open alert from the earlier event');
select is((select array_agg(kind order by event_id) from ev where order_id = '00000000-0000-0000-0000-0000000020b2'), array['stuck_order_email'],
  'after Done on stuck_fee_paid, that reason is not listed again; another reason still is');
select is((select repeat_of from ev where event_id = 920005), null::bigint, 'a reason with no alert yet has no repeat_of');
select is((select array_agg(event_id order by event_id) from ev where order_id = '00000000-0000-0000-0000-0000000020b3'),
  array[920007, 920008, 920009]::bigint[], 'several unhandled days list only the newest stuck event; one-off kinds are each listed');
select is((select count(*)::int from ev where order_id = '00000000-0000-0000-0000-0000000020b3' and repeat_of is not null), 0, 'and no repeat_of without an alert');

-- an event that already has its own alert: listed with no repeat_of (raising it again is a duplicate)
insert into owner_alerts(id, order_id, kind, dedupe_key, priority, title) values
  (92004, '00000000-0000-0000-0000-0000000020b3', 'stuck', 'event:920007', 2, 't');
select is((select repeat_of from alertable_events(now() - interval '2 days') where event_id = 920007), null::bigint,
  'an event with its own alert has no repeat_of');

-- repeat_owner_alert
create temp table rep as select * from repeat_owner_alert(92001, 920002);
select is((select array_agg(id) from rep), array[92001::bigint], 'the open alert is returned');
select is((select row(sent_at, send_attempts)::text from owner_alerts where id = 92001), row(null::timestamptz, 0)::text, 'marked unsent, attempts back to 0');
select is((select count(*)::int from order_events where kind = 'owner_alert_repeated' and order_id = '00000000-0000-0000-0000-0000000020b1'
           and detail = '{"alert": 92001, "event": 920002}'::jsonb), 1, 'owner_alert_repeated recorded with alert and event');
select is((select count(*)::int from repeat_owner_alert(92001, 920002)), 0, 'the same event repeats once');
select is((select count(*)::int from order_events where kind = 'owner_alert_repeated'), 1, 'and writes nothing the second time');
select is((select count(*)::int from alertable_events(now() - interval '2 days') where event_id = 920002), 0, 'a repeated event is no longer listed');
select is((select count(*)::int from repeat_owner_alert(92002, 920004)), 0, 'a dismissed alert is never repeated');
select is((select count(*)::int from repeat_owner_alert(99999, 920004)), 0, 'an unknown alert returns nothing');

-- grants and shape
select ok(has_function_privilege('service_role', 'alertable_events(timestamptz)', 'execute')
  and has_function_privilege('service_role', 'repeat_owner_alert(bigint, bigint)', 'execute')
  and has_function_privilege('service_role', 'holds_ending_soon()', 'execute')
  and not has_function_privilege('anon', 'alertable_events(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'alertable_events(timestamptz)', 'execute')
  and not has_function_privilege('anon', 'repeat_owner_alert(bigint, bigint)', 'execute')
  and not has_function_privilege('authenticated', 'repeat_owner_alert(bigint, bigint)', 'execute')
  and not has_function_privilege('public', 'repeat_owner_alert(bigint, bigint)', 'execute')
  and not has_function_privilege('anon', 'holds_ending_soon()', 'execute'), 'service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('alertable_events', 'repeat_owner_alert', 'holds_ending_soon')
           and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 3, 'security invoker, search_path public, pg_temp');

select * from finish();
rollback;
