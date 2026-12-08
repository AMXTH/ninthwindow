begin;
select plan(11);

insert into drafts(id, resume_hash, answers, expires_at, phone, sms_consent_at, sms_consent_version) values
  ('00000000-0000-0000-0000-0000000015d1', 'h15d1', '{"purpose":"Plants"}', now() + interval '1 day',
   '+15551234567', '2026-12-08T10:00:00Z', 'v1'),
  ('00000000-0000-0000-0000-0000000015d2', 'h15d2', '{}', now() + interval '1 day', null, null, null);

select is((select outcome from create_order_from_checkout('evt_151', 'cs_151', '00000000-0000-0000-0000-0000000015d1',
  'starter', 'founding', 1500, 4900, 3400, 'a@b.co', 'Ann', 'hash151', 'cus_1', 'pi_fee_151', 'pm_1')), 'created', 'order created');
select is((select phone from orders where stripe_session_id = 'cs_151'), '+15551234567', 'phone copied to the order');
select is((select sms_consent_at from orders where stripe_session_id = 'cs_151'), '2026-12-08T10:00:00Z'::timestamptz, 'consent time copied');
select is((select sms_consent_version from orders where stripe_session_id = 'cs_151'), 'v1', 'consent version copied');
select is((select answers->>'purpose' from orders where stripe_session_id = 'cs_151'), 'Plants', 'answers still copied');

select is((select outcome from create_order_from_checkout('evt_152', 'cs_152', '00000000-0000-0000-0000-0000000015d2',
  'starter', 'founding', 1500, 4900, 3400, 'c@d.co', 'Bo', 'hash152', 'cus_2', 'pi_fee_152', 'pm_2')), 'created', 'second order created');
select is((select phone from orders where stripe_session_id = 'cs_152'), null, 'no consent, no phone on the order');

-- mark_sms_opted_out
select is(mark_sms_opted_out((select id from orders where stripe_session_id = 'cs_151')), true, 'opt-out recorded');
select is(mark_sms_opted_out((select id from orders where stripe_session_id = 'cs_151')), false, 'a second one changes nothing');
select is((select count(*)::int from order_events where kind = 'sms_opt_out_recorded' and detail = '{}'::jsonb), 1, 'one event, no phone in it');
select ok(has_function_privilege('service_role', 'mark_sms_opted_out(uuid)', 'execute')
  and not has_function_privilege('anon', 'mark_sms_opted_out(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'mark_sms_opted_out(uuid)', 'execute'), 'service_role only');

select * from finish();
rollback;
