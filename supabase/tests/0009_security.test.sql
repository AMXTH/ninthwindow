-- Whole-schema security checks (Task 3 deferred gaps, closed in Task 14): every table, function and sequence in
-- public is closed to anon and authenticated; both buckets are private with no storage policies; next_tier() follows
-- the founding limit.
begin;
select plan(14);

-- every table in public has row level security on (not just the ones a test named)
select is((select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
  and not relrowsecurity), 0, 'RLS is on for every table in public');
select is((select count(*)::int from pg_policies where schemaname = 'public'), 0,
  'no RLS policy in public (the service role is the only way in until Plan 2)');

-- no table, view or sequence privilege for the API roles
select is((select count(*)::int from pg_class c, unnest(array['anon', 'authenticated']) r
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
    and (has_table_privilege(r, c.oid, 'select') or has_table_privilege(r, c.oid, 'insert')
      or has_table_privilege(r, c.oid, 'update') or has_table_privilege(r, c.oid, 'delete'))), 0,
  'anon and authenticated have no privilege on any public table or view');
select is((select count(*)::int from pg_class c, unnest(array['anon', 'authenticated']) r
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
    and (has_sequence_privilege(r, c.oid, 'usage') or has_sequence_privilege(r, c.oid, 'select'))), 0,
  'anon and authenticated cannot use any public sequence');

-- no public function (ours; extension members excluded) can be executed by the API roles, through PUBLIC or directly
select is((select coalesce(string_agg(p.proname || ':' || r, ', ' order by p.proname), '')
  from pg_proc p, unnest(array['anon', 'authenticated']) r
  where p.pronamespace = 'public'::regnamespace and has_function_privilege(r, p.oid, 'execute')
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')), '',
  'anon and authenticated cannot execute any public function');
set local role anon;
select throws_ok('select public.claim_paid_order()', '42501', null, 'anon cannot claim a paid order');
select throws_ok('select public.next_tier()', '42501', null, 'anon cannot call next_tier');
reset role;
set local role authenticated;
select throws_ok($$select public.claim_upload_slots('00000000-0000-0000-0000-000000000001', 1)$$, '42501', null,
  'authenticated cannot claim upload slots');
reset role;

-- buckets: both private, no storage policies, so only the service role (signed URLs) reaches the files
select is((select public from storage.buckets where id = 'briefs'), false, 'briefs bucket private');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'), 0,
  'no storage.objects policy: anon and authenticated cannot list, read or write any object');
select ok((select relrowsecurity from pg_class where oid = 'storage.objects'::regclass), 'RLS on storage.objects');

-- next_tier: founding while paid_orders_count < founding_limit; the 20th paid order is the last at founding prices
update settings set paid_orders_count = 0 where id = 1;
select is(next_tier(), 'founding', 'no paid orders yet: founding');
update settings set paid_orders_count = (select founding_limit - 1 from settings where id = 1) where id = 1;
select is(next_tier(), 'founding', 'one founding slot left: still founding');
update settings set paid_orders_count = (select founding_limit from settings where id = 1) where id = 1;
select is(next_tier(), 'standard', 'founding limit reached: standard');

select * from finish();
rollback;
