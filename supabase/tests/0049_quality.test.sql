begin;
select plan(6);
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000049a1', 'h49a1', 'basic', 'testing', 'captured');
insert into builds(order_id, kind, from_stage, started_by, status)
values ('00000000-0000-0000-0000-0000000049a1', 'build', 'approved', 'owner', 'ok');
select is((select quality is null and phone_check = '[]'::jsonb from builds where order_id = '00000000-0000-0000-0000-0000000049a1'), true,
  'a build starts with no report and nothing ticked');
select lives_ok($$update builds set quality = '{"tested": true}', phone_check = '["open"]' where order_id = '00000000-0000-0000-0000-0000000049a1'$$,
  'a report and ticks are kept');
select throws_ok($$update builds set quality = '[]' where order_id = '00000000-0000-0000-0000-0000000049a1'$$, '23514', null, 'the report is an object');
select throws_ok($$update builds set phone_check = '{}' where order_id = '00000000-0000-0000-0000-0000000049a1'$$, '23514', null, 'the ticks are a list');
select is(has_table_privilege('anon', 'public.builds', 'select'), false, 'anon cannot read builds');
select is(has_table_privilege('authenticated', 'public.builds', 'update'), false, 'authenticated cannot tick');
select * from finish();
rollback;
