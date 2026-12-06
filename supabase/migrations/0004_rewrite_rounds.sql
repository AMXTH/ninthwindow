-- Atomic rewrite-round accounting (max 3 per draft). The edge function claims a round BEFORE calling
-- Claude so a burst of concurrent requests cannot buy extra calls, and releases it if the call fails.
-- Returns the new rewrite_rounds, or null when the draft is unknown or already at the cap.
create function public.claim_rewrite_round(p_hash text) returns int
language sql set search_path = public as $$
  update drafts set rewrite_rounds = rewrite_rounds + 1, updated_at = now()
  where resume_hash = p_hash and rewrite_rounds < 3
  returning rewrite_rounds;
$$;
-- Gives a claimed round back (fallback never consumes a round). Returns the new value, or null if nothing to release.
create function public.release_rewrite_round(p_hash text) returns int
language sql set search_path = public as $$
  update drafts set rewrite_rounds = rewrite_rounds - 1, updated_at = now()
  where resume_hash = p_hash and rewrite_rounds > 0
  returning rewrite_rounds;
$$;
revoke all on function public.claim_rewrite_round(text) from public, anon, authenticated;
revoke all on function public.release_rewrite_round(text) from public, anon, authenticated;
grant execute on function public.claim_rewrite_round(text) to service_role;
grant execute on function public.release_rewrite_round(text) to service_role;
