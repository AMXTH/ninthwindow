-- 0041: the quoted bigger version's 2 preview pictures (owner, 2026-12-17). A mockup may now carry full-1.png and
-- full-2.png after its 2-3 screen shots (studio-report checks the paths), so a designed brief records up to 5 shots.
-- brief_drafts.mockup_shots has no limit; only briefs.mockup_shots (0040) capped it at 3.

alter table public.briefs drop constraint if exists briefs_mockup_shots_check;
alter table public.briefs
  add constraint briefs_mockup_shots_check check (mockup_shots is null or cardinality(mockup_shots) <= 5);
