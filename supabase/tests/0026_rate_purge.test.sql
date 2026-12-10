-- 0026: purge_rate_hits keeps two days of windows (an ET day can be 25 hours)
begin;
select plan(5);

insert into rate_hits(key, window_start, count) values
  ('p26a', now() - interval '3 days', 1),
  ('p26b', now() - interval '26 hours', 1),
  ('p26c', now() - interval '1 hour', 1);
select is(purge_rate_hits(), 1, 'only windows older than 2 days are deleted');
select is((select array_agg(key order by key) from rate_hits where key like 'p26%'), array['p26b', 'p26c'],
  'a window 26 hours old survives');
select ok(has_function_privilege('service_role', 'public.purge_rate_hits()', 'execute'), 'service_role may run it');
select ok(not has_function_privilege('anon', 'public.purge_rate_hits()', 'execute')
  and not has_function_privilege('authenticated', 'public.purge_rate_hits()', 'execute'), 'anon and authenticated may not');
select ok((select prosecdef from pg_proc where oid = 'public.purge_rate_hits()'::regprocedure) = false
  and (select proconfig from pg_proc where oid = 'public.purge_rate_hits()'::regprocedure) @> array['search_path=public, pg_temp'],
  'security invoker with a fixed search_path');

select * from finish();
rollback;
