-- 0049: what the quality checks found on a robot build, and the owner's phone check (owner, 2026-12-22).
-- quality: the studio's report (a separate tester and the automatic glitch checks): { tested, rounds, tried, faults, phone }.
-- phone_check: the ids of the checklist items (_shared/phoneCheck.ts) the owner has ticked on this build. Nothing goes to
-- the client from a build until every item is ticked. Written by service_role only, like every builds column (0021).
alter table public.builds
  add column quality jsonb
    check (quality is null or (jsonb_typeof(quality) = 'object' and pg_column_size(quality) <= 40000)),
  add column phone_check jsonb not null default '[]'::jsonb
    check (jsonb_typeof(phone_check) = 'array' and pg_column_size(phone_check) <= 4000);
