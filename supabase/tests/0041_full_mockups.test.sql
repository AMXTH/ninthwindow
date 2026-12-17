-- 0041: a designed brief records up to 5 shots (2-3 screens and the bigger version's 2)
begin;
select plan(3);

insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000041a1', 'h41a1', 'basic', 'brief', 'held');

select lives_ok($$insert into briefs(order_id, version, markdown, pdf_path, counted, designed, mockup_shots) values
  ('00000000-0000-0000-0000-0000000041a1', 1, '# A', 'p/1.pdf', true, true,
   array['a/shot-1.png', 'a/shot-2.png', 'a/shot-3.png', 'a/full-1.png', 'a/full-2.png'])$$,
  '5 shots: 3 screens and the 2 full-version ones');
select throws_ok($$insert into briefs(order_id, version, markdown, pdf_path, counted, designed, mockup_shots) values
  ('00000000-0000-0000-0000-0000000041a1', 2, '# A', 'p/2.pdf', true, true, array['1', '2', '3', '4', '5', '6'])$$,
  '23514', null, '6 shots are refused');
select is((select count(*)::int from pg_constraint where conname = 'briefs_mockup_shots_check'), 1, 'one shots check on briefs');

select * from finish();
rollback;
