begin;
select plan(31);

-- a: paid and held, no brief yet; b: never paid (fee_paid only); c: already approved; d: hold_failed; e: hold_expired
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000016a1', 'h16a', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000016b1', 'h16b', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000016c1', 'h16c', 'starter', 'founding', 1500, 4900, 3400, 'approved', 'captured'),
  ('00000000-0000-0000-0000-0000000016d1', 'h16d', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'hold_failed'),
  ('00000000-0000-0000-0000-0000000016e1', 'h16e', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'hold_expired');

select is((select (brief_version, brief_changes)::text from orders where id = '00000000-0000-0000-0000-0000000016a1'), '(0,0)',
  'new columns default to 0');

-- first send
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 0, '# Brief v1',
  'orders/a/v1.pdf', false)), '(sent,1,0)', 'first send: sent, version 1, no change used');
select is((select (stage, brief_version, brief_changes, brief_path)::text from orders where id = '00000000-0000-0000-0000-0000000016a1'),
  '(brief,1,0,orders/a/v1.pdf)', 'stage brief, version 1, brief_path set');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000016a1' and kind = 'brief_sent'), 1,
  'brief_sent event');
select is((select (version, markdown, pdf_path, counted)::text from briefs where order_id = '00000000-0000-0000-0000-0000000016a1'),
  '(1,"# Brief v1",orders/a/v1.pdf,f)', 'briefs row for v1, not counted');

-- Review Focus 2: the same expected_version twice (a double tap, or two devices) counts once
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 0, '# Brief v1',
  'orders/a/v1.pdf', false)), '(stale,1,0)', 'repeated expected_version 0: stale, with the current version');
select is((select count(*)::int from briefs where order_id = '00000000-0000-0000-0000-0000000016a1'), 1, 'stale writes no briefs row');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000016a1' and kind like 'brief_%'), 1,
  'stale writes no event');

-- three counted updates
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 1, '# v2', 'orders/a/v2.pdf', false)),
  '(updated,2,1)', 'update 1 of 3');
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 1, '# v2', 'orders/a/v2.pdf', false)),
  '(stale,2,1)', 'the same update again: stale, the change counted once');
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 2, '# v3', 'orders/a/v3.pdf', false)),
  '(updated,3,2)', 'update 2 of 3');
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 3, null, 'orders/a/v4.pdf', false)),
  '(updated,4,3)', 'update 3 of 3 (an uploaded PDF: no markdown)');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000016a1' and kind = 'brief_updated'), 3,
  'three brief_updated events');
select is((select count(*)::int from briefs where order_id = '00000000-0000-0000-0000-0000000016a1' and counted), 3, 'three counted rows');
select is((select markdown from briefs where order_id = '00000000-0000-0000-0000-0000000016a1' and version = 4), null, 'v4 has no markdown');

-- limit, then force
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 4, '# v5', 'orders/a/v5.pdf', false)),
  '(limit,4,3)', 'a fourth change without force: limit');
select is((select (brief_version, brief_path)::text from orders where id = '00000000-0000-0000-0000-0000000016a1'), '(4,orders/a/v4.pdf)',
  'limit changes nothing');
select is((select (outcome, version, changes)::text from send_brief('00000000-0000-0000-0000-0000000016a1', 4, '# v5', 'orders/a/v5.pdf', true)),
  '(updated,5,3)', 'forced: updated, the count stays at 3');
select is((select counted from briefs where order_id = '00000000-0000-0000-0000-0000000016a1' and version = 5), false, 'forced row not counted');
select is((select detail->>'extra' from order_events where order_id = '00000000-0000-0000-0000-0000000016a1' and kind = 'brief_updated'
  order by id desc limit 1), 'true', 'forced event has extra:true');
select is((select brief_path from orders where id = '00000000-0000-0000-0000-0000000016a1'), 'orders/a/v5.pdf', 'brief_path is the current PDF');

-- wrong stage, not paid
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000016b1', 0, '# x', 'orders/b/v1.pdf', false)), 'not_paid',
  'fee_paid only: not_paid');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000016c1', 0, '# x', 'orders/c/v1.pdf', false)), 'wrong_stage',
  'approved: wrong_stage');
select is((select count(*)::int from briefs where order_id in ('00000000-0000-0000-0000-0000000016b1', '00000000-0000-0000-0000-0000000016c1')),
  0, 'refusals write no briefs row');
select is((select (stage, brief_version)::text from orders where id = '00000000-0000-0000-0000-0000000016b1'), '(submitted,0)',
  'not_paid leaves the order as it was');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000016d1', 0, '# x', 'orders/d/v1.pdf', false)), 'sent',
  'hold_failed may be sent a brief');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000016e1', 0, '# x', 'orders/e/v1.pdf', false)), 'sent',
  'hold_expired may be sent a brief');
select is((select outcome from send_brief('00000000-0000-0000-0000-0000000016f1', 0, '# x', 'orders/f/v1.pdf', false)), 'not_found',
  'unknown order: not_found');

-- (order_id, version) is unique; RLS on; service_role only
select throws_ok($$insert into briefs(order_id, version, pdf_path, counted) values ('00000000-0000-0000-0000-0000000016a1', 1, 'x', false)$$,
  '23505', null, 'one row per version');
select ok((select relrowsecurity from pg_class where oid = 'public.briefs'::regclass), 'RLS on briefs');
select ok(has_function_privilege('service_role', 'send_brief(uuid, int, text, text, boolean, bigint, boolean, boolean, text[])', 'execute')
  and not has_function_privilege('anon', 'send_brief(uuid, int, text, text, boolean, bigint, boolean, boolean, text[])', 'execute')
  and not has_function_privilege('authenticated', 'send_brief(uuid, int, text, text, boolean, bigint, boolean, boolean, text[])', 'execute'), 'service_role only');

select * from finish();
rollback;
