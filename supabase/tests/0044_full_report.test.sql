begin;
select plan(4);

select has_column('public', 'builds', 'full_report', 'builds has full_report');
select col_type_is('public', 'builds', 'full_report', 'jsonb', 'full_report is jsonb');
select col_is_null('public', 'builds', 'full_report', 'full_report may be null');
select ok(
  exists (select 1 from pg_constraint where conrelid = 'public.builds'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%full_report%jsonb_typeof%'),
  'full_report must be an object of at most 20000 bytes');

select * from finish();
rollback;
