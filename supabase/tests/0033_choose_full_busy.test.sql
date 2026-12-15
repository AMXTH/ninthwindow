-- 0033: choose_full refuses with 'busy' while the $39 approval's capture (or a release) is in flight
begin;
select plan(14);

-- f1: capturing; f2: captured; f3: releasing (all brief, offered); f4: held (the choice goes through); f5: full_build,
-- releasing, its job awaiting_first (a repeat after the choice); f6: brief, payment_state null, offered
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000033f1', 'h33f1', 'basic', 'brief', 'capturing'),
  ('00000000-0000-0000-0000-0000000033f2', 'h33f2', 'basic', 'brief', 'captured'),
  ('00000000-0000-0000-0000-0000000033f3', 'h33f3', 'basic', 'brief', 'releasing'),
  ('00000000-0000-0000-0000-0000000033f4', 'h33f4', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000033f5', 'h33f5', 'basic', 'full_build', 'releasing'),
  ('00000000-0000-0000-0000-0000000033f6', 'h33f6', 'basic', 'brief', null);
insert into path2_jobs(order_id, quote, state) values
  ('00000000-0000-0000-0000-0000000033f1', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000033f2', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000033f3', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000033f4', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000033f5', '{"totalCents": 30000}', 'awaiting_first'),
  ('00000000-0000-0000-0000-0000000033f6', '{"totalCents": 30000}', 'offered');

-- busy: nothing written
select is(choose_full('00000000-0000-0000-0000-0000000033f1'), 'busy', 'capturing: busy');
select is(choose_full('00000000-0000-0000-0000-0000000033f2'), 'busy', 'captured at stage brief: busy');
select is(choose_full('00000000-0000-0000-0000-0000000033f3'), 'busy', 'releasing at stage brief: busy');
select is((select string_agg(o.stage || '/' || o.payment_state || '/' || j.state, ',' order by o.id) from orders o
  join path2_jobs j on j.order_id = o.id
  where o.id in ('00000000-0000-0000-0000-0000000033f1', '00000000-0000-0000-0000-0000000033f2', '00000000-0000-0000-0000-0000000033f3')),
  'brief/capturing/offered,brief/captured/offered,brief/releasing/offered', 'busy: stage, payment_state and job untouched');
select is((select count(*)::int from order_events where kind = 'full_chosen' and order_id in
  ('00000000-0000-0000-0000-0000000033f1', '00000000-0000-0000-0000-0000000033f2', '00000000-0000-0000-0000-0000000033f3')), 0,
  'busy: no full_chosen event');

-- the choice still goes through otherwise
update settings set path2_slots = 5 where id = 1;
select ok(choose_full('00000000-0000-0000-0000-0000000033f4') in ('awaiting_first', 'queued'), 'held: the choice goes through');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000033f4'), 'full_build', 'held: stage full_build');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000033f4' and kind = 'full_chosen'), 1,
  'held: one full_chosen event');
select ok(choose_full('00000000-0000-0000-0000-0000000033f6') in ('awaiting_first', 'queued'), 'no payment_state: the choice goes through');

-- a repeat after the choice answers the job's state, whatever the release is doing
select is(choose_full('00000000-0000-0000-0000-0000000033f5'), 'awaiting_first', 'full_build while releasing: the job state');
select is((select count(*)::int from order_events where order_id = '00000000-0000-0000-0000-0000000033f5'), 0, 'a repeat writes nothing');

-- the other answers are as 0030
select is(choose_full('00000000-0000-0000-0000-0000000033ff'), 'no_offer', 'no order: no_offer');

-- grants and shape kept
select ok(has_function_privilege('service_role', 'choose_full(uuid)', 'execute')
  and not has_function_privilege('anon', 'choose_full(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'choose_full(uuid)', 'execute'), 'choose_full: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'choose_full'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1, 'one choose_full, security invoker, search_path public, pg_temp');

select * from finish();
rollback;
