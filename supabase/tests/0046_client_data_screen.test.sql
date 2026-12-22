-- 0046: the Floor's Client data screen: search, correct, erase, delete a draft
begin;
select plan(33);
create function pg_temp.o(p text) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000046' || p)::uuid $$;

-- a1 complete, hosting still on (not due for the 90 days); a2 the same person's older order, other capitals, at brief;
-- b1 someone else, declined with the hold still releasing; c1 complete with a build running; d1 declined, no email
insert into orders(id, number, token_hash, stage, plan, client_email, first_name, phone, sms_consent_at, sms_consent_version, payment_state,
  total_cents, fee_cents, hold_cents, stripe_customer, hosted_until, answers, summary, brief_path, created_at) values
  (pg_temp.o('a1'), 946001, 'h46a1', 'complete', 'basic', 'zed46@x.test', 'Zedekiah', '+15550100', now(), 'v1', 'captured', 3900, 1500, 2400, 'cus_1',
    now() + interval '20 days', '{"purpose":"plants"}', '{"cards":[]}', 'a/v1.pdf', now()),
  (pg_temp.o('a2'), 946002, 'h46a2', 'brief', 'basic', 'Zed46@X.test', 'Zed', null, null, null, 'held', 3900, 1500, 2400, null, null, '{}', null, null, now() - interval '1 day'),
  (pg_temp.o('b1'), 946003, 'h46b1', 'declined', 'basic', 'other46@x.test', 'Bo%b', null, null, null, 'releasing', 3900, 1500, 2400, null, null, '{}', null, null, now()),
  (pg_temp.o('c1'), 946004, 'h46c1', 'complete', 'basic', 'cy46@x.test', 'Cy', null, null, null, 'captured', 3900, 1500, 2400, null, null, '{}', null, null, now()),
  (pg_temp.o('d1'), 946005, 'h46d1', 'declined', 'basic', null, null, null, null, null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, now());
insert into drafts(id, resume_hash, email, phone, answers) values
  (pg_temp.o('e1'), 'h46e1', 'zed46@x.test', '+15550100', '{"purpose":"more plants"}'),
  (pg_temp.o('e2'), 'h46e2', 'only46@x.test', null, '{}');
insert into briefs(order_id, version, markdown, pdf_path, counted) values (pg_temp.o('a1'), 1, 'Plants', 'a/v1.pdf', false);
insert into builds(order_id, kind, from_stage, started_by, status) values (pg_temp.o('c1'), 'handover', 'delivered', 'owner', 'running');

create function pg_temp.found(q text) returns text[] language sql as
  $$ select coalesce(array_agg(right(id::text, 2) order by right(id::text, 2)), '{}') from search_clients(q) where id::text like '00000000-0000-0000-0000-0000000046%' $$;
select is(pg_temp.found('ZED46@'), array['a1', 'a2', 'e1'], 'by part of an email, any capitals: orders and saved answers');
select is(pg_temp.found('zedek'), array['a1', 'a2', 'e1'], 'by name: and everything else under the same email');
select is(pg_temp.found('946002'), array['a1', 'a2', 'e1'], 'by order number: the same person''s other records too');
select is(pg_temp.found(' #946003 '), array['b1'], 'with a # and spaces');
select is(pg_temp.found('946005'), array['d1'], 'an order with no email is found by its number');
select is(pg_temp.found('only46'), array['e2'], 'someone who never paid');
select is(pg_temp.found('%4'), '{}'::text[], 'no wildcards');
select is(pg_temp.found('o%b'), array['b1'], 'a percent sign is itself');
select is(pg_temp.found('z') || pg_temp.found('') || pg_temp.found(null), '{}'::text[], 'nothing under 2 characters');
select is((select array[kind, number::text, first_name, email, phone, stage, payment_state, erased::text] from search_clients('946001') where id = pg_temp.o('a1')),
  array['order', '946001', 'Zedekiah', 'zed46@x.test', '+15550100', 'complete', 'captured', 'false'], 'an order''s row');
select is((select array[kind, number::text, email, stage] from search_clients('only46')), array['draft', null, 'only46@x.test', null], 'a draft''s row');

-- correct
select ok(correct_client(pg_temp.o('a1'), 'Zed', 'zed46@x.test', '+15550100'), 'a new name');
select ok((select sms_consent_at is not null and first_name = 'Zed' from orders where id = pg_temp.o('a1')), 'the same phone keeps its text consent');
select ok(correct_client(pg_temp.o('a1'), 'Zed', 'new46@x.test', '+15550111'), 'a new email and phone');
select ok((select client_email = 'new46@x.test' and phone = '+15550111' and sms_consent_at is null and sms_consent_version is null
  from orders where id = pg_temp.o('a1')), 'a new phone drops the consent given for the old one');
select is((select array_agg(detail order by id) from order_events where order_id = pg_temp.o('a1') and kind = 'client_corrected'),
  array['{"fields":["name"]}', '{"fields":["email","phone"]}']::jsonb[], 'the events name the fields, not the values');
select ok(correct_client(pg_temp.o('a1'), 'Zed', 'new46@x.test', '+15550111'), 'nothing to change is fine');
select is((select count(*)::int from order_events where order_id = pg_temp.o('a1') and kind = 'client_corrected'), 2, 'and writes no event');
select ok(not correct_client(pg_temp.o('a1'), ' ', 'new46@x.test', null) and not correct_client(pg_temp.o('ff'), 'A', 'a@x.test', null),
  'no empty name; unknown order');

-- erase
select is(erase_client(pg_temp.o('a2')), 'open', 'an open order is refused');
select is(erase_client(pg_temp.o('b1')), 'open', 'and one whose hold is still being released');
select is(erase_client(pg_temp.o('c1')), 'busy', 'and one with a build running');
select is(erase_client(pg_temp.o('ff')), 'not_found', 'unknown');
select is(erase_client(pg_temp.o('a1')), 'erased', 'erased before the 90 days');
select ok((select first_name is null and client_email is null and phone is null and answers is null and summary is null and brief_path is null
  from orders where id = pg_temp.o('a1')) and not exists (select 1 from briefs where order_id = pg_temp.o('a1')), 'the person and their words are gone');
select is((select array[number::text, stage, payment_state, total_cents::text, stripe_customer] from orders where id = pg_temp.o('a1')),
  array['946001', 'complete', 'captured', '3900', 'cus_1'], 'the payment record stays');
select is(erase_client(pg_temp.o('a1')), 'erased', 'a repeat is fine');
select is((select count(*)::int from order_events where order_id = pg_temp.o('a1') and kind = 'client_data_deleted'), 1, 'the daily job will leave it alone');
select ok((select erased from search_clients('946001') where id = pg_temp.o('a1')) and not correct_client(pg_temp.o('a1'), 'A', 'a@x.test', null),
  'search says so, and nothing can be written back');

-- drafts
update orders set draft_id = pg_temp.o('e1') where id = pg_temp.o('a2');
select ok(not delete_draft(pg_temp.o('e1')), 'a draft an order was made from is kept');
select ok(delete_draft(pg_temp.o('e2')) and not delete_draft(pg_temp.o('e2')), 'an unpaid draft goes, once');

select ok(not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r where p.pronamespace = 'public'::regnamespace
    and p.proname in ('wipe_client_content', 'erase_client', 'correct_client', 'delete_draft', 'search_clients') and has_function_privilege(r, p.oid, 'execute')),
  'anon and authenticated cannot run them');
set local role service_role;
select lives_ok($$select public.search_clients('946001'), public.erase_client('00000000-0000-0000-0000-0000000046d1')$$, 'service_role can (the owner function)');
reset role;
select * from finish();
rollback;
