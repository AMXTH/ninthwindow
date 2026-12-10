-- Task 13 fix: the per-ET-day notes limits live in rate_hits with a window that starts at ET midnight, and an ET day
-- is up to 25 hours (the November fall-back day). 0007 purged windows older than 1 day, which could reset a daily
-- counter in that last hour. Purge after 2 days instead. Same signature and grants as 0007.
create or replace function public.purge_rate_hits() returns int
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_n int;
begin
  delete from rate_hits where window_start < now() - interval '2 days';
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke all on function public.purge_rate_hits() from public, anon, authenticated;
grant execute on function public.purge_rate_hits() to service_role;
