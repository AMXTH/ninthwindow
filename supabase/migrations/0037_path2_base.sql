-- Path 2 reprice: a base price covers the first hours of a quoted build, then the hourly rate for each hour past them.
--
-- 1. settings gains path2_base_cents (default 15000, 0 to 100000) and path2_base_hours (default 5, 0 to 20) for the
--    full version, and path2_rec_base_cents (default 7500, 0 to 100000) and path2_rec_base_hours (default 3, 0 to 20)
--    for the recommended version. The existing row takes the defaults.
-- 2. The rate is $25 an hour (2500) and the margin 5%: the existing row is set to them and so are the column defaults
--    (the checks are as 0030).
--
-- Quotes already frozen on path2_jobs are untouched: each keeps the totals it was offered at (the Edge functions show
-- one without base fields in its old wording).

-- 1
alter table public.settings
  add column path2_base_cents int not null default 15000 check (path2_base_cents between 0 and 100000),
  add column path2_base_hours int not null default 5 check (path2_base_hours between 0 and 20),
  add column path2_rec_base_cents int not null default 7500 check (path2_rec_base_cents between 0 and 100000),
  add column path2_rec_base_hours int not null default 3 check (path2_rec_base_hours between 0 and 20);

-- 2
alter table public.settings alter column path2_rate_cents set default 2500;
alter table public.settings alter column path2_margin_pct set default 5;
update public.settings set path2_rate_cents = 2500, path2_margin_pct = 5 where id = 1;
