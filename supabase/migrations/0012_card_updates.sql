-- Card updates (2026-12-07): the summary screen rewrites one card at a time, so a draft gets 10 card updates instead
-- of 3 batch rewrites. Same counter (drafts.rewrite_rounds) and the same claim-before-Claude rule as 0004.
create or replace function public.claim_rewrite_round(p_hash text) returns int
language sql set search_path = public as $$
  update drafts set rewrite_rounds = rewrite_rounds + 1, updated_at = now()
  where resume_hash = p_hash and rewrite_rounds < 10
  returning rewrite_rounds;
$$;
-- grants are kept by create or replace; restated so this file reads on its own
revoke all on function public.claim_rewrite_round(text) from public, anon, authenticated;
grant execute on function public.claim_rewrite_round(text) to service_role;
