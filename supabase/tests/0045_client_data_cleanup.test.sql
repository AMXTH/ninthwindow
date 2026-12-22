-- 0045: the 90-day clean-up of client data
begin;
select plan(27);

-- c1 hosting ended 91 days ago (everything filled in); c2 89 days ago; c3 as c1 with a build running; c4 a full build
-- delivered 121 days ago; c5 delivered 119 days ago; c6 stopped 91 days ago; c7 complete with no date at all
-- d1 declined 91 days ago; d2 declined 91 days ago, then its full build cancelled 10 days ago; d3 refunded 91 days ago;
-- d4 declined with no closing event; b1 still at brief, a year old
create function pg_temp.o(p text) returns uuid language sql as $$ select ('00000000-0000-0000-0000-0000000045' || p)::uuid $$;
insert into orders(id, token_hash, stage, plan, client_email, first_name, phone, payment_state, total_cents, fee_cents, hold_cents,
  hosted_until, summary, answers, uploads, brief_path, build_plan, created_at) values
  (pg_temp.o('c1'), 'h45c1', 'complete', 'basic', 'ann@x.test', 'Ann', '+15550100', 'captured', 3900, 1500, 2400, now() - interval '91 days',
    '{"cards":[{"text":"a plant app"}]}', '{"idea":"a plant app"}', '[{"path":"orders/x/0.jpg"}]', 'x/v1.pdf', 'Build a plant app', now() - interval '130 days'),
  (pg_temp.o('c2'), 'h45c2', 'complete', 'basic', 'a@x.test', 'Bo', null, 'captured', 3900, 1500, 2400, now() - interval '89 days',
    '{"cards":[]}', '{"idea":"keep"}', null, null, 'keep', now() - interval '130 days'),
  (pg_temp.o('c3'), 'h45c3', 'complete', 'basic', 'a@x.test', 'Cy', null, 'captured', 3900, 1500, 2400, now() - interval '91 days',
    null, '{"idea":"keep"}', null, null, null, now() - interval '130 days'),
  (pg_temp.o('c4'), 'h45c4', 'complete', 'basic', 'a@x.test', 'Di', null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '200 days'),
  (pg_temp.o('c5'), 'h45c5', 'complete', 'basic', 'a@x.test', 'Ed', null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '200 days'),
  (pg_temp.o('c6'), 'h45c6', 'complete', 'basic', 'a@x.test', 'Fi', null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '200 days'),
  (pg_temp.o('c7'), 'h45c7', 'complete', 'basic', 'a@x.test', 'Gi', null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '400 days'),
  (pg_temp.o('d1'), 'h45d1', 'declined', 'basic', 'a@x.test', 'Hu', null, 'released', 3900, 1500, 2400, null, null, '{"idea":"x"}', null, null, null, now() - interval '95 days'),
  (pg_temp.o('d2'), 'h45d2', 'declined', 'basic', 'a@x.test', 'Io', null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '95 days'),
  (pg_temp.o('d3'), 'h45d3', 'declined', 'basic', 'a@x.test', 'Jo', null, 'refunded', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '95 days'),
  (pg_temp.o('d4'), 'h45d4', 'declined', 'basic', 'a@x.test', 'Ky', null, 'released', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '400 days'),
  (pg_temp.o('b1'), 'h45b1', 'brief', 'basic', 'a@x.test', 'Lu', null, 'held', 3900, 1500, 2400, null, null, '{}', null, null, null, now() - interval '365 days');
insert into order_events(order_id, kind, detail, at) values
  (pg_temp.o('d1'), 'order_declined', '{}', now() - interval '91 days'),
  (pg_temp.o('d2'), 'order_declined', '{}', now() - interval '91 days'),
  (pg_temp.o('d2'), 'path2_cancelled', '{}', now() - interval '10 days'),
  (pg_temp.o('d3'), 'cancel_refund', '{}', now() - interval '91 days'),
  (pg_temp.o('b1'), 'order_declined', '{}', now() - interval '300 days');
insert into builds(order_id, kind, from_stage, started_by, status, note, summary) values
  (pg_temp.o('c1'), 'build', 'approved', 'owner', 'ok', 'more plants', 'Built a plant app'),
  (pg_temp.o('c2'), 'build', 'approved', 'owner', 'ok', null, 'keep'),
  (pg_temp.o('c3'), 'handover', 'delivered', 'owner', 'running', null, null);
insert into brief_drafts(order_id, n, status, brief_md) values (pg_temp.o('c1'), 1, 'ready', 'A plant app'), (pg_temp.o('c2'), 1, 'ready', 'keep');
insert into briefs(order_id, version, markdown, pdf_path, counted, draft_id, example) values
  (pg_temp.o('c1'), 1, 'A plant app', 'x/v1.pdf', false, (select id from brief_drafts where order_id = pg_temp.o('c1')), true),
  (pg_temp.o('c2'), 1, 'keep', 'y/v1.pdf', false, null, false);
insert into path2_jobs(order_id, brief_id, quote, state, delivered_at, stopped_at, stopped_from, halfway_preview, halfway_done, halfway_left) values
  (pg_temp.o('c1'), (select id from briefs where order_id = pg_temp.o('c1')), '{"items":["sharing"],"totalCents":50000,"halfCents":25000,"hours":9}', 'cancelled',
    null, null, null, 'https://x.test/', array['plants'], array['sharing']),
  (pg_temp.o('c4'), null, '{"totalCents":1}', 'complete', now() - interval '121 days', null, null, null, null, null),
  (pg_temp.o('c5'), null, '{"totalCents":1}', 'complete', now() - interval '119 days', null, null, null, null, null),
  (pg_temp.o('c6'), null, '{"totalCents":1}', 'stopped', null, now() - interval '91 days', 'in_progress', null, null, null);
insert into rounds(order_id, number, status, raw_words) values (pg_temp.o('c1'), 1, 'delivered', 'make it green'), (pg_temp.o('c2'), 1, 'delivered', 'keep');
insert into notes(round_id, order_id, position, text, photo_path)
  select id, order_id, 1, 'Make it green', order_id || '/p.jpg' from rounds where order_id in (pg_temp.o('c1'), pg_temp.o('c2'));
insert into notes_keys(order_id, key_hash, last_check) values (pg_temp.o('c1'), 'k45c1', '[{"text":"green"}]'), (pg_temp.o('c2'), 'k45c2', '[{"text":"keep"}]');

select is((select array_agg(right(order_id::text, 2) order by order_id::text) from client_data_due() where order_id::text like '00000000-0000-0000-0000-0000000045%'),
  array['c1', 'c4', 'c6', 'd1', 'd3'], 'due: 90 days after the hosting, the stop or the close; not too new, open build, no date, or still open');
select is(client_data_delete_at(pg_temp.o('b1')), null, 'an open order has no delete date');

select ok(not delete_client_data(pg_temp.o('c2')), 'not due: refused');
select ok(not delete_client_data(pg_temp.o('c3')), 'a build running: refused');
select ok(not delete_client_data(pg_temp.o('b1')), 'an open order: refused');
select ok(not delete_client_data(pg_temp.o('ff')), 'an unknown order: refused');

select ok(delete_client_data(pg_temp.o('c1')), 'c1 is deleted');
select ok((select summary is null and answers is null and uploads is null and brief_path is null and build_plan is null
  from orders where id = pg_temp.o('c1')), 'the answers, summary, photo list, brief path and plan are gone');
select is((select array[first_name, client_email, phone, stage, payment_state, total_cents::text, number::text] from orders where id = pg_temp.o('c1')),
  (select array['Ann', 'ann@x.test', '+15550100', 'complete', 'captured', '3900', number::text] from orders where id = pg_temp.o('c1')),
  'the order record stays: name, contact, stage, payment and amounts');
select is((select count(*)::int from briefs where order_id = pg_temp.o('c1')), 0, 'the briefs are gone, an example too');
select is((select count(*)::int from brief_drafts where order_id = pg_temp.o('c1')), 0, 'the drafts are gone');
select is((select count(*)::int from notes where order_id = pg_temp.o('c1')), 0, 'the notes are gone');
select is((select array[status, raw_words] from rounds where order_id = pg_temp.o('c1')), array['delivered', null], 'the round stays, without its words');
select ok((select last_check is null and revoked_at is not null from notes_keys where key_hash = 'k45c1'), 'the notes key is emptied and revoked');
select is((select array[status, note, summary] from builds where order_id = pg_temp.o('c1')), array['ok', null, null], 'the build stays, without its words');
select is((select quote from path2_jobs where order_id = pg_temp.o('c1')), '{"totalCents":50000,"halfCents":25000,"hours":9}'::jsonb, 'the quote keeps its amounts, not its items');
select ok((select halfway_preview is null and halfway_done is null and halfway_left is null from path2_jobs where order_id = pg_temp.o('c1')), 'the halfway check is gone');
select is((select detail from order_events where order_id = pg_temp.o('c1') and kind = 'client_data_deleted'),
  '{"briefs":1,"drafts":1,"notes":1}'::jsonb, 'one event, counts only');

select ok(not delete_client_data(pg_temp.o('c1')), 'a second time: refused');
select is((select count(*)::int from client_data_due() where order_id = pg_temp.o('c1')), 0, 'and no longer due');

select is((select array[answers ->> 'idea', build_plan] from orders where id = pg_temp.o('c2')), array['keep', 'keep'], 'another order is untouched');
select is((select count(*)::int from briefs b join notes n using (order_id) join brief_drafts d using (order_id) where order_id = pg_temp.o('c2')), 1,
  'its brief, note and draft too');
select is((select array[raw_words, (select last_check #>> '{0,text}' from notes_keys where key_hash = 'k45c2')] from rounds where order_id = pg_temp.o('c2')),
  array['keep', 'keep'], 'and its words');
select ok(delete_client_data(pg_temp.o('d1')), 'an order that closed without a build');
select is((select answers from orders where id = pg_temp.o('d1')), null, 'its answers are gone');

select ok(
  not exists (select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r where p.pronamespace = 'public'::regnamespace
    and p.proname in ('client_data_delete_at', 'client_data_due', 'delete_client_data') and has_function_privilege(r, p.oid, 'execute'))
  and (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('client_data_delete_at', 'client_data_due', 'delete_client_data') and has_function_privilege('service_role', p.oid, 'execute')) = 3,
  'anon and authenticated cannot run them; service_role can');
set local role service_role;
select lives_ok($$select public.delete_client_data('00000000-0000-0000-0000-0000000045d3')$$, 'service_role can delete (the daily job)');
reset role;

select * from finish();
rollback;
