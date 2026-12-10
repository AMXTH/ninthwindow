begin;
select plan(42);

-- extensions and the cron job
select ok(exists (select 1 from pg_extension where extname = 'pg_cron'), 'pg_cron installed');
select ok(exists (select 1 from pg_extension where extname = 'pg_net'), 'pg_net installed');
select is((select schedule from cron.job where jobname = 'ninthwindow-daily'), '17 9 * * *', 'daily job at 09:17 UTC');
select is((select command from cron.job where jobname = 'ninthwindow-daily'), 'select public.invoke_daily()', 'job runs invoke_daily()');
select is((select count(*)::int from cron.job where jobname = 'ninthwindow-daily'), 1, 'one daily job');

-- invoke_daily: does nothing without the Vault secrets, posts with the secret header once they exist
select is(invoke_daily(), null, 'no Vault secrets: no request');
select vault.create_secret('http://example.invalid/functions/v1/daily', 'daily_url');
select is(invoke_daily(), null, 'URL without secret: no request');
select vault.create_secret('s3cret-for-the-test', 'cron_secret');
select isnt(invoke_daily(), null, 'both secrets: a request is queued');
select is((select (url, headers->>'x-cron-secret', method)::text from net.http_request_queue order by id desc limit 1),
  '(http://example.invalid/functions/v1/daily,s3cret-for-the-test,POST)', 'POST to the Vault URL with x-cron-secret');

-- drafts: a due one (6 days), a young one (4 days), one without email, one expired
insert into drafts(id, resume_hash, email, created_at, expires_at) values
  ('00000000-0000-0000-0000-0000000000d1', 'h1', 'a@b.co', now() - interval '6 days', now() + interval '1 day'),
  ('00000000-0000-0000-0000-0000000000d2', 'h2', 'a@b.co', now() - interval '4 days', now() + interval '3 days'),
  ('00000000-0000-0000-0000-0000000000d3', 'h3', null, now() - interval '6 days', now() + interval '1 day'),
  ('00000000-0000-0000-0000-0000000000d4', 'h4', 'a@b.co', now() - interval '12 days', now() - interval '5 days'),
  ('00000000-0000-0000-0000-0000000000d5', 'h5', 'a@b.co', now() - interval '7 days 12 hours', now() - interval '12 hours'),
  ('00000000-0000-0000-0000-0000000000d6', 'h6', 'a@b.co', now() - interval '10 days', now() - interval '3 days');
-- d6 was paid for: an order still references it
insert into orders(token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, draft_id) values
  ('hd6', 'starter', 'founding', 1500, 4900, 3400, 'submitted', 'fee_paid', '00000000-0000-0000-0000-0000000000d6');
select is(array(select due_draft_reminders()), array['00000000-0000-0000-0000-0000000000d1'::uuid], 'only the 5+ day draft with an email is due');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d1', 'wrong'), null, 'a wrong hash claims nothing');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d1', 'h1'), 'a@b.co', 'claim returns the address');
select isnt((select reminded_at from drafts where id = '00000000-0000-0000-0000-0000000000d1'), null, 'reminded_at set by the claim');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d1', 'h1'), null, 'second claim gets nothing');
select is(array(select due_draft_reminders()), '{}'::uuid[], 'no longer due');
select lives_ok($$select release_draft_reminder('00000000-0000-0000-0000-0000000000d1')$$, 'release');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d1', 'h1'), 'a@b.co', 'released claim can be claimed again');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d2', 'h2'), null, 'a 4-day draft cannot be claimed');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d3', 'h3'), null, 'a draft without email cannot be claimed');
select is(claim_draft_reminder('00000000-0000-0000-0000-0000000000d4', 'h4'), null, 'an expired draft cannot be claimed');

-- expiry
select is(array(select expired_drafts()), array['00000000-0000-0000-0000-0000000000d4'::uuid],
  'only drafts past the grace period (4 days since 0010) and not referenced by an order are listed');
select is(delete_expired_draft('00000000-0000-0000-0000-0000000000d1'), false, 'a live draft is not deleted');
select is(delete_expired_draft('00000000-0000-0000-0000-0000000000d5'), false, 'grace day: a draft expired 12 h ago is not deleted');
select is(delete_expired_draft('00000000-0000-0000-0000-0000000000d6'), false, 'a draft referenced by an order is not deleted');
select is(delete_expired_draft('00000000-0000-0000-0000-0000000000d4'), true, 'the expired draft is deleted');

-- hold_expiring: one per order per UTC day
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent, hold_expires_at) values
  ('00000000-0000-0000-0000-0000000000e1', 'he1', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_e1', now() + interval '20 hours'),
  ('00000000-0000-0000-0000-0000000000e2', 'he2', 'starter', 'founding', 1500, 4900, 3400, 'approved', 'held', 'pi_e2', now() + interval '20 hours'),
  ('00000000-0000-0000-0000-0000000000e3', 'he3', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'held', 'pi_e3', now() + interval '30 hours');
select is(flag_expiring_holds(), 1, 'one held brief order within 24 h is flagged');
select is(flag_expiring_holds(), 0, 'a second run the same day writes nothing');
select throws_ok($$insert into order_events(order_id, kind) values ('00000000-0000-0000-0000-0000000000e1', 'hold_expiring')$$,
  '23505', null, 'the unique index refuses a second hold_expiring the same UTC day');
update order_events set at = now() - interval '1 day' where order_id = '00000000-0000-0000-0000-0000000000e1' and kind = 'hold_expiring';
select is(flag_expiring_holds(), 1, 'the next UTC day gets one more');

-- rate_hits cleanup
insert into rate_hits(key, window_start, count) values ('k', now() - interval '3 days', 1), ('k', now() - interval '1 hour', 1);
select is(purge_rate_hits(), 1, 'only windows older than 2 days are deleted (0026)');

-- stuck capturing: latest capture_started older than 10 minutes
insert into orders(id, token_hash, plan, tier, fee_cents, total_cents, hold_cents, stage, payment_state, hold_intent, hold_expires_at) values
  ('00000000-0000-0000-0000-0000000000f1', 'hf1', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'capturing', 'pi_f1', now() + interval '3 days'),
  ('00000000-0000-0000-0000-0000000000f2', 'hf2', 'starter', 'founding', 1500, 4900, 3400, 'brief', 'capturing', 'pi_f2', now() + interval '3 days');
insert into order_events(order_id, kind, at) values
  ('00000000-0000-0000-0000-0000000000f1', 'capture_started', now() - interval '11 minutes'),
  ('00000000-0000-0000-0000-0000000000f2', 'capture_started', now() - interval '11 minutes'),
  ('00000000-0000-0000-0000-0000000000f2', 'capture_started', now() - interval '2 minutes');
select is((select array_agg((id, hold_intent)::text) from stuck_capturing_orders()),
  array['(00000000-0000-0000-0000-0000000000f1,pi_f1)'], 'only the order whose latest claim is 10+ minutes old');

-- revert_stale_capture: only while the latest capture_started is 10+ minutes old
select is(revert_stale_capture('00000000-0000-0000-0000-0000000000f2', 'held', '{}'), false, 'a fresh takeover is not reverted');
select is((select payment_state from orders where id = '00000000-0000-0000-0000-0000000000f2'), 'capturing', 'still capturing');
select is(revert_stale_capture('00000000-0000-0000-0000-0000000000f1', 'held', '{"pi_status":"requires_capture"}'), true, 'stale claim reverted');
select is((select (payment_state, stage)::text from orders where id = '00000000-0000-0000-0000-0000000000f1'), '(held,brief)', 'held again, stage brief');
select is((select detail->>'to' || '/' || (detail->>'pi_status') from order_events
           where order_id = '00000000-0000-0000-0000-0000000000f1' and kind = 'capture_reconciled'), 'held/requires_capture', 'capture_reconciled event');
select is(revert_stale_capture('00000000-0000-0000-0000-0000000000f1', 'hold_expired', '{}'), false, 'not capturing any more: no-op');
select throws_ok($$select revert_stale_capture('00000000-0000-0000-0000-0000000000f1', 'captured', '{}')$$, 'P0001', 'bad_target',
  'only held or hold_expired');
select is(keepalive(), 1, 'keepalive');

-- grants and function settings
select ok(
  (select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('anon', f, 'execute')
                   and not has_function_privilege('authenticated', f, 'execute'))
   from unnest(array['due_draft_reminders()', 'claim_draft_reminder(uuid,text)', 'release_draft_reminder(uuid)', 'expired_drafts()',
                     'delete_expired_draft(uuid)', 'flag_expiring_holds()', 'purge_rate_hits()', 'stuck_capturing_orders()', 'revert_stale_capture(uuid,text,jsonb)', 'keepalive()']) f),
  '0007 functions: service_role only');
select ok(not has_function_privilege('anon', 'invoke_daily()', 'execute') and not has_function_privilege('authenticated', 'invoke_daily()', 'execute')
  and not has_function_privilege('service_role', 'invoke_daily()', 'execute'), 'invoke_daily: no API role may call it');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('due_draft_reminders', 'claim_draft_reminder', 'release_draft_reminder',
             'expired_drafts', 'delete_expired_draft', 'flag_expiring_holds', 'purge_rate_hits', 'stuck_capturing_orders', 'keepalive',
             'invoke_daily', 'revert_stale_capture')
             and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 11,
  '0007 functions: security invoker, search_path public, pg_temp');

select * from finish();
rollback;
