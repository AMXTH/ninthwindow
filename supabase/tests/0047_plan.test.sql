-- 0047: the Floor's Plan tab
begin;
select plan(12);
delete from plan_ticks; delete from plan;
create function pg_temp.doc(a text, b text, c text) returns jsonb language sql as $$
  select jsonb_build_object('windows', jsonb_build_array(
    jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', 'a', 'state', a), jsonb_build_object('id', 'b', 'state', b))),
    jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', 'c', 'state', c))))) $$;
select lives_ok($$select save_plan(pg_temp.doc('o', 'o', 'o'))$$, 'the first plan');
select is((select count(*)::int from plan_items((select doc from plan))), 3, 'its steps, in every window');
insert into plan_ticks(item, state) values ('a', 'd'), ('b', 'd'), ('c', 'p'), ('gone', 'd');
select lives_ok($$select save_plan(pg_temp.doc('o', 'd', 'l'))$$, 'a second plan');
select is((select array_agg(item || state order by item) from plan_ticks), array['ad'],
  'a stays (the plan had not heard); b is agreed; c was changed by the plan; a step that is gone loses its tick');
select lives_ok($$select save_plan(pg_temp.doc('o', 'd', 'l'))$$, 'the same plan again');
select is((select count(*)::int from plan_ticks), 1, 'changes nothing');
select is((select count(*)::int from plan), 1, 'one plan');
select throws_ok($$insert into plan(id, doc) values (2, '{}')$$, '23514', null, 'and only ever one');
select throws_ok($$insert into plan_ticks(item, state) values ('x', 'z')$$, '23514', null, 'no unknown state');
select throws_ok($$insert into plan_notes(id, raw) values (gen_random_uuid(), '')$$, '23514', null, 'no empty note');
select ok(not exists (select 1 from unnest(array['plan', 'plan_ticks', 'plan_notes', 'plan_dates']) t, unnest(array['anon', 'authenticated']) r
  where has_table_privilege(r, 'public.' || t, 'select') or has_table_privilege(r, 'public.' || t, 'insert')), 'the browser cannot read or write them');
set local role service_role;
select lives_ok($$select save_plan('{"windows":[]}'); insert into plan_dates(id, title, on_date) values (gen_random_uuid(), 'x', '2027-01-01')$$, 'service_role can');
reset role;
select * from finish();
rollback;
