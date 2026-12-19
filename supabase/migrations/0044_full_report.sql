-- The robot's full-version report on a head start (2026-12-19): what it built, what it left and why, and its halfway
-- note (studio-report stores what the studio's finished report carries as fullReport). Written by service_role only,
-- like every builds column (0021: no policies, no grants to anon or authenticated).
alter table public.builds
  add column full_report jsonb
  check (full_report is null or (jsonb_typeof(full_report) = 'object' and pg_column_size(full_report) <= 20000));
