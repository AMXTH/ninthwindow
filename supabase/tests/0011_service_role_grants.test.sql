-- service_role (the edge functions' role) can read and write every table and use every sequence in public, whatever
-- the project's default privileges are. 0011 states the grants because new Supabase projects no longer give them.
begin;
select plan(3);

-- simulate a new project: take away what the local stack grants by default, then apply 0011's grants again
-- (the same statements as the migration; kept in step by hand)
revoke all on all tables in schema public from service_role;
revoke all on all sequences in schema public from service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update on all sequences in schema public to service_role;

select is((select coalesce(string_agg(c.relname || ':' || p, ', ' order by c.relname, p), '')
  from pg_class c, unnest(array['select', 'insert', 'update', 'delete']) p
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and not has_table_privilege('service_role', c.oid, p)), '',
  'service_role can select, insert, update and delete on every public table');
select is((select coalesce(string_agg(c.relname, ', ' order by c.relname), '')
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
    and not (has_sequence_privilege('service_role', c.oid, 'usage') and has_sequence_privilege('service_role', c.oid, 'select'))), '',
  'service_role can use every public sequence');

-- the call that failed live: the rate limiter, as service_role
set local role service_role;
select is(public.hit_rate('test:grants', '2026-01-01T00:00:00Z'), 1, 'service_role can run the rate limiter');
reset role;

select * from finish();
rollback;
