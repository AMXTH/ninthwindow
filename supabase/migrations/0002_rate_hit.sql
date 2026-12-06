-- Atomic rate-limit counter used by edge functions (service role only).
create function public.hit_rate(p_key text, p_window timestamptz) returns int
language sql set search_path = public as $$
  insert into rate_hits (key, window_start, count) values (p_key, p_window, 1)
  on conflict (key, window_start) do update set count = rate_hits.count + 1
  returning count
$$;
revoke all on function public.hit_rate(text, timestamptz) from public, anon, authenticated;
grant execute on function public.hit_rate(text, timestamptz) to service_role;
