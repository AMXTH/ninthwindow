-- 0037: the Path 2 base price (full and recommended), the $25 rate and the 5% margin
begin;
select plan(16);

-- the settings row: the new rate and margin, and the four new columns at their defaults
select is((select path2_rate_cents || ',' || path2_margin_pct || ',' || path2_base_cents || ',' || path2_base_hours || ','
    || path2_rec_base_cents || ',' || path2_rec_base_hours from settings where id = 1),
  '2500,5,15000,5,7500,3', 'the settings row: $25 an hour, 5%, full base $150 for 5 hours, recommended base $75 for 3 hours');

-- column defaults
select is((select string_agg(column_name || '=' || column_default, ',' order by column_name) from information_schema.columns
  where table_schema = 'public' and table_name = 'settings'
    and column_name in ('path2_rate_cents', 'path2_margin_pct', 'path2_base_cents', 'path2_base_hours', 'path2_rec_base_cents', 'path2_rec_base_hours')),
  'path2_base_cents=15000,path2_base_hours=5,path2_margin_pct=5,path2_rate_cents=2500,path2_rec_base_cents=7500,path2_rec_base_hours=3',
  'column defaults: base 15000 / 5 h, recommended base 7500 / 3 h, rate 2500, margin 5');
select is((select count(*)::int from information_schema.columns where table_schema = 'public' and table_name = 'settings'
    and column_name in ('path2_base_cents', 'path2_base_hours', 'path2_rec_base_cents', 'path2_rec_base_hours')
    and data_type = 'integer' and is_nullable = 'NO'), 4, 'the four new columns are int, not null');

-- the ranges: 0 to 100000 cents, 0 to 20 hours
select lives_ok($$update settings set path2_base_cents = 0, path2_base_hours = 0, path2_rec_base_cents = 0, path2_rec_base_hours = 0 where id = 1$$,
  'zero bases and zero hours accepted');
select lives_ok($$update settings set path2_base_cents = 100000, path2_base_hours = 20, path2_rec_base_cents = 100000, path2_rec_base_hours = 20 where id = 1$$,
  'the top of each range accepted');
select throws_ok($$update settings set path2_base_cents = -1 where id = 1$$, '23514', null, 'base below 0 refused');
select throws_ok($$update settings set path2_base_cents = 100001 where id = 1$$, '23514', null, 'base above 100000 refused');
select throws_ok($$update settings set path2_base_hours = -1 where id = 1$$, '23514', null, 'base hours below 0 refused');
select throws_ok($$update settings set path2_base_hours = 21 where id = 1$$, '23514', null, 'base hours above 20 refused');
select throws_ok($$update settings set path2_rec_base_cents = -1 where id = 1$$, '23514', null, 'recommended base below 0 refused');
select throws_ok($$update settings set path2_rec_base_cents = 100001 where id = 1$$, '23514', null, 'recommended base above 100000 refused');
select throws_ok($$update settings set path2_rec_base_hours = -1 where id = 1$$, '23514', null, 'recommended base hours below 0 refused');
select throws_ok($$update settings set path2_rec_base_hours = 21 where id = 1$$, '23514', null, 'recommended base hours above 20 refused');
select throws_ok($$update settings set path2_base_cents = null where id = 1$$, '23502', null, 'base null refused');

-- the rate and margin checks are still those of 0030
select throws_ok($$update settings set path2_rate_cents = 999 where id = 1$$, '23514', null, 'rate below 1000 still refused');
select throws_ok($$update settings set path2_margin_pct = 101 where id = 1$$, '23514', null, 'margin above 100 still refused');

select * from finish();
rollback;
