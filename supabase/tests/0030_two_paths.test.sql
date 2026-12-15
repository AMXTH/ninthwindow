-- 0030: the basic plan, 24-hour briefs, Path 2 settings and jobs, choose_full
begin;
select plan(32);

-- d1: brief, offered (first chooser); d2, d3: brief, offered (slots full); d4: submitted (wrong_stage); d5: brief, no job
-- (no_offer); d6, d7: full_build jobs already in progress; d8: brief, offered but its job is queued already
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000030d1', 'h30d1', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000030d2', 'h30d2', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000030d3', 'h30d3', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000030d4', 'h30d4', 'basic', 'submitted', 'held'),
  ('00000000-0000-0000-0000-0000000030d5', 'h30d5', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000030d6', 'h30d6', 'basic', 'full_build', 'held'),
  ('00000000-0000-0000-0000-0000000030d7', 'h30d7', 'basic', 'full_build', 'held'),
  ('00000000-0000-0000-0000-0000000030d8', 'h30d8', 'basic', 'brief', 'held');
insert into path2_jobs(order_id, quote, state) values
  ('00000000-0000-0000-0000-0000000030d1', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000030d2', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000030d3', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000030d4', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000030d6', '{"totalCents": 30000}', 'in_progress'),
  ('00000000-0000-0000-0000-0000000030d7', '{"totalCents": 30000}', 'awaiting_second'),
  ('00000000-0000-0000-0000-0000000030d8', '{"totalCents": 30000}', 'cancelled');

-- settings
select is((select brief_hours from settings where id = 1), 24, 'brief_hours is 24');
select is((select column_default from information_schema.columns where table_name = 'settings' and column_name = 'brief_hours'),
  '24', 'brief_hours defaults to 24');
select is((select (prices #>> '{standard,plans,basic}') || ',' || (prices #>> '{founding,plans,basic}') || ','
    || (prices #>> '{standard,fee}') || ',' || (prices #>> '{founding,fee}') from settings where id = 1),
  '3900,3900,1500,1500', 'prices: basic 3900 and fee 1500 in both tiers');
select is((select prices #>> '{founding,plans,starter}' from settings where id = 1), '4900', 'the old plan prices are kept');
select throws_ok($$update settings set prices = prices #- '{standard,plans,basic}' where id = 1$$, '23514', null, 'a missing basic price refused');
select is((select path2_rate_cents || ',' || path2_margin_pct || ',' || path2_slots || ',' || path2_weekly_hours || ',' || path2_paused
  from settings where id = 1), '2500,5,2,15,false', 'Path 2 settings defaults (rate and margin as 0037 set them)');
select throws_ok($$update settings set path2_rate_cents = 999 where id = 1$$, '23514', null, 'rate below 1000 refused');
select throws_ok($$update settings set path2_rate_cents = 50001 where id = 1$$, '23514', null, 'rate above 50000 refused');
select throws_ok($$update settings set path2_margin_pct = 101 where id = 1$$, '23514', null, 'margin above 100 refused');
select throws_ok($$update settings set path2_slots = 0 where id = 1$$, '23514', null, 'slots below 1 refused');
select throws_ok($$update settings set path2_slots = 6 where id = 1$$, '23514', null, 'slots above 5 refused');
select throws_ok($$update settings set path2_weekly_hours = 61 where id = 1$$, '23514', null, 'weekly hours above 60 refused');
select throws_ok($$update settings set path2_weekly_hours = 0 where id = 1$$, '23514', null, 'weekly hours below 1 refused');

-- orders: plan basic and stage full_build are valid, others still refused
select lives_ok($$insert into orders(token_hash, plan, stage) values ('h30ok', 'basic', 'full_build')$$, 'basic plan and full_build stage accepted');
select lives_ok($$insert into orders(token_hash, plan) values ('h30old', 'thirty_days')$$, 'old plans still accepted');
select throws_ok($$insert into orders(token_hash, plan) values ('h30bad', 'gold')$$, '23514', null, 'an unknown plan refused');
select throws_ok($$insert into orders(token_hash, stage) values ('h30bad2', 'nowhere')$$, '23514', null, 'an unknown stage refused');

-- path2_jobs
select is((select string_agg(column_name || ':' || data_type, ',' order by column_name) from information_schema.columns
  where table_schema = 'public' and table_name = 'path2_jobs'
    -- the 0030 columns only: later migrations (0038) add their own
    and column_name in ('brief_id', 'created_at', 'eta', 'first_paid_at', 'first_session', 'id', 'order_id', 'quote',
      'second_paid_at', 'second_session', 'state', 'updated_at')),
  'brief_id:bigint,created_at:timestamp with time zone,eta:date,first_paid_at:timestamp with time zone,first_session:text,'
  || 'id:bigint,order_id:uuid,quote:jsonb,second_paid_at:timestamp with time zone,second_session:text,state:text,'
  || 'updated_at:timestamp with time zone', 'path2_jobs columns (as 0030 made them)');
select ok((select relrowsecurity from pg_class where oid = 'public.path2_jobs'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'path2_jobs'), 'path2_jobs: RLS on, no policies');
select ok(not exists (select 1 from unnest(array['anon', 'authenticated']) r
  where has_table_privilege(r, 'public.path2_jobs', 'select,insert,update,delete')), 'path2_jobs: anon and authenticated have no access');
select throws_ok($$insert into path2_jobs(order_id, quote, state) values ('00000000-0000-0000-0000-0000000030d5', '{}', 'weird')$$,
  '23514', null, 'an unknown job state refused');
select throws_ok($$insert into path2_jobs(order_id, quote, state) values ('00000000-0000-0000-0000-0000000030d1', '{}', 'offered')$$,
  '23505', null, 'one job per order');

-- choose_full: two jobs in progress (d6, d7) and slots 2 -> queued
select is(choose_full('00000000-0000-0000-0000-0000000030d2'), 'queued', 'slots full: queued');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000030d2'), 'full_build', 'the order moved to full_build');
select is(choose_full('00000000-0000-0000-0000-0000000030d2'), 'queued', 'a second call returns the same state');
select is((select count(*)::text from path2_jobs where order_id = '00000000-0000-0000-0000-0000000030d2')
  || (select count(*)::text from order_events where order_id = '00000000-0000-0000-0000-0000000030d2' and kind = 'full_chosen'),
  '11', 'still one job row and one full_chosen event');
-- a free slot: slots 3 with two in progress -> awaiting_first
update settings set path2_slots = 3 where id = 1;
select is(choose_full('00000000-0000-0000-0000-0000000030d1'), 'awaiting_first', 'a free slot: awaiting_first');
-- d1 now counts as in progress: three busy at slots 3 -> the next one queues
select is(choose_full('00000000-0000-0000-0000-0000000030d3'), 'queued', 'the slot count includes the job just started');

-- refusals
select is(choose_full('00000000-0000-0000-0000-0000000030d4'), 'wrong_stage', 'a submitted order: wrong_stage');
select is(choose_full('00000000-0000-0000-0000-0000000030d5'), 'no_offer', 'no job row: no_offer');
select is(choose_full('00000000-0000-0000-0000-0000000030d8'), 'no_offer', 'a job that is not offered: no_offer');

-- grants: service_role only
select ok(has_function_privilege('service_role', 'choose_full(uuid)', 'execute')
  and not has_function_privilege('anon', 'choose_full(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'choose_full(uuid)', 'execute'), 'choose_full: service_role only');

select * from finish();
rollback;
