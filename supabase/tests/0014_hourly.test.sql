begin;
select plan(21);

-- brief_hours is set to 72 here (the default is 24 since 0030). b1 made 60 h ago (due in 12 h: the boundary is exclusive, so not yet within 12 h), b2 made
-- 61 h ago (due in 11 h), b3 made 80 h ago (late), b4 made 100 h ago but already at stage 'brief', b5 made 61 h ago
-- but not paid (no payment_state).
update settings set brief_hours = 72 where id = 1;
insert into orders(id, number, token_hash, client_email, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, created_at, hold_expires_at) values
  ('00000000-0000-0000-0000-0000000014b1', 4001, 'k1', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() - interval '60 hours', null),
  ('00000000-0000-0000-0000-0000000014b2', 4002, 'k2', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() - interval '61 hours', null),
  ('00000000-0000-0000-0000-0000000014b3', 4003, 'k3', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid', now() - interval '80 hours', null),
  ('00000000-0000-0000-0000-0000000014b4', 4004, 'k4', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', now() - interval '100 hours', now() + interval '3 days'),
  ('00000000-0000-0000-0000-0000000014b5', 4005, 'k5', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', null, now() - interval '61 hours', null);

select is((select array_agg(number order by number) from briefs_due_soon(12)), array[4002, 4003], 'briefs due within 12 h, late ones included');
select is((select array_agg(number order by number) from briefs_due_soon(13)), array[4001, 4002, 4003], '13 h reaches the order due in 12 h');
select is((select array_agg(number order by number) from briefs_due_soon(0)), array[4003], 'only the late one now');
select is((select plan from briefs_due_soon(12) where number = 4002), 'starter', 'the plan comes with it');
update settings set brief_hours = 48 where id = 1;
select is((select array_agg(number order by number) from briefs_due_soon(0)), array[4001, 4002, 4003], 'brief_hours is read from settings (48 h)');
update settings set brief_hours = 72 where id = 1;

-- holds ending: h1 held submitted ends in 23 h, h2 held brief ends in 2 h (final), h3 ends in 25 h, h4 already ended,
-- h5 captured, h6 stage approved
insert into orders(id, number, token_hash, client_email, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_expires_at) values
  ('00000000-0000-0000-0000-0000000014c1', 4011, 'm1', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() + interval '23 hours'),
  ('00000000-0000-0000-0000-0000000014c2', 4012, 'm2', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', now() + interval '2 hours'),
  ('00000000-0000-0000-0000-0000000014c3', 4013, 'm3', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held', now() + interval '25 hours'),
  ('00000000-0000-0000-0000-0000000014c4', 4014, 'm4', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', now() - interval '1 hour'),
  ('00000000-0000-0000-0000-0000000014c5', 4015, 'm5', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'approved', 'captured', now() + interval '2 hours'),
  ('00000000-0000-0000-0000-0000000014c6', 4016, 'm6', 'a@b.co', 'starter', 'founding', 1500, 4900, 3400, 'approved', 'held', now() + interval '2 hours');
update orders set brief_changes = 3 where number = 4012; -- 0020: final only once all 3 changes are used
select is((select array_agg(number || ':' || final order by number) from holds_ending_soon()), array['4011:false', '4012:true'],
  'held, unapproved and ending within 24 h; final once the brief is final');
select ok((select hold_expires_at from holds_ending_soon() where number = 4012) is not null, 'the end time is returned (it keys the alert)');

-- alertable_events: only the listed kinds, only since p_since; an order-less event has no number
insert into order_events(order_id, kind, detail) values
  ('00000000-0000-0000-0000-0000000014c1', 'stuck_fee_paid', '{}'),
  ('00000000-0000-0000-0000-0000000014c1', 'email_order_received', '{}'),
  ('00000000-0000-0000-0000-0000000014c2', 'release_failed_captured', '{}'),
  ('00000000-0000-0000-0000-0000000014c2', 'hold_needs_owner', '{}'),
  (null, 'checkout_rejected', '{}'),
  ('00000000-0000-0000-0000-0000000014c3', 'duplicate_payment', '{}');
insert into order_events(order_id, kind, detail, at) values
  ('00000000-0000-0000-0000-0000000014c3', 'capture_unexpected', '{}', now() - interval '3 days'),
  ('00000000-0000-0000-0000-0000000014c3', 'stuck_order_email', '{}', now() - interval '1 day');
select is((select array_agg(kind order by event_id) from alertable_events(now() - interval '2 days')),
  array['stuck_fee_paid', 'release_failed_captured', 'hold_needs_owner', 'checkout_rejected', 'duplicate_payment', 'stuck_order_email'],
  'listed kinds from the last 2 days only');
select is((select number from alertable_events(now() - interval '2 days') where kind = 'release_failed_captured'), 4012, 'the order number comes with it');
select is((select plan from alertable_events(now() - interval '2 days') where kind = 'duplicate_payment'), 'starter', 'and the plan');
select is((select order_id from alertable_events(now() - interval '2 days') where kind = 'checkout_rejected'), null::uuid, 'checkout_rejected has no order');
select is((select number from alertable_events(now() - interval '2 days') where kind = 'checkout_rejected'), null::int, 'and no number');
select is((select count(*)::int from alertable_events(now() - interval '4 days')), 7, 'a wider window reaches the older event');
select ok(exists (select 1 from pg_proc p where p.proname = 'alertable_events' and p.pronamespace = 'public'::regnamespace
  and 'event_id' = any (p.proargnames)), 'event_id is returned');

-- R5: a hold_orphaned event older than 8 days is no longer flagged (Stripe voided the authorization)
insert into order_events(order_id, kind, detail, at) values
  ('00000000-0000-0000-0000-0000000014c1', 'hold_orphaned', '{"cancelled": false}', now() - interval '9 days'),
  ('00000000-0000-0000-0000-0000000014c2', 'hold_orphaned', '{"cancelled": false}', now() - interval '7 days');
select is((select array_agg(number || ':' || reason) from flag_stuck_orders() where reason = 'hold_orphaned'), array['4012:hold_orphaned'],
  'a 7-day-old orphaned hold is flagged, a 9-day-old one is not');
select is((select count(*)::int from order_events where kind = 'stuck_hold_orphaned'), 1, 'one stuck_hold_orphaned event');

-- grants and shape
select ok(has_function_privilege('service_role', 'briefs_due_soon(int)', 'execute')
  and has_function_privilege('service_role', 'holds_ending_soon()', 'execute')
  and has_function_privilege('service_role', 'alertable_events(timestamptz)', 'execute'), 'service_role may run them');
select ok(not has_function_privilege('anon', 'briefs_due_soon(int)', 'execute') and not has_function_privilege('authenticated', 'briefs_due_soon(int)', 'execute')
  and not has_function_privilege('anon', 'holds_ending_soon()', 'execute') and not has_function_privilege('authenticated', 'holds_ending_soon()', 'execute')
  and not has_function_privilege('anon', 'alertable_events(timestamptz)', 'execute') and not has_function_privilege('authenticated', 'alertable_events(timestamptz)', 'execute'),
  'API roles may not');
select ok(not has_function_privilege('anon', 'flag_stuck_orders()', 'execute') and has_function_privilege('service_role', 'flag_stuck_orders()', 'execute'),
  'the replaced flag_stuck_orders keeps its grants');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
           and p.proname in ('briefs_due_soon', 'holds_ending_soon', 'alertable_events', 'flag_stuck_orders')
           and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 4, 'security invoker, search_path public, pg_temp');
select is((select count(*)::int from order_events where kind like 'owner_alert%'), 0, 'the read-only functions write no alert events');

select * from finish();
rollback;
