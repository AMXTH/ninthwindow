-- 0036: choose_full answers 'no_offer' for an order whose plan is not 'basic' (Path 2 is only for the $39 start)
begin;
select plan(10);

-- b1..b3: old plans at stage brief, held, with an offered job; b4: basic, the same (the choice goes through);
-- b5: no plan at all
insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000036b1', 'h36b1', 'starter', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000036b2', 'h36b2', 'two_weeks', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000036b3', 'h36b3', 'thirty_days', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000036b4', 'h36b4', 'basic', 'brief', 'held'),
  ('00000000-0000-0000-0000-0000000036b5', 'h36b5', null, 'brief', 'held');
insert into path2_jobs(order_id, quote, state) values
  ('00000000-0000-0000-0000-0000000036b1', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000036b2', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000036b3', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000036b4', '{"totalCents": 30000}', 'offered'),
  ('00000000-0000-0000-0000-0000000036b5', '{"totalCents": 30000}', 'offered');

select is(choose_full('00000000-0000-0000-0000-0000000036b1'), 'no_offer', 'starter: no_offer');
select is(choose_full('00000000-0000-0000-0000-0000000036b2'), 'no_offer', 'two_weeks: no_offer');
select is(choose_full('00000000-0000-0000-0000-0000000036b3'), 'no_offer', 'thirty_days: no_offer');
select is(choose_full('00000000-0000-0000-0000-0000000036b5'), 'no_offer', 'no plan: no_offer');
select is((select string_agg(o.stage || '/' || o.payment_state || '/' || j.state, ',' order by o.id) from orders o
  join path2_jobs j on j.order_id = o.id
  where o.id in ('00000000-0000-0000-0000-0000000036b1', '00000000-0000-0000-0000-0000000036b2',
    '00000000-0000-0000-0000-0000000036b3', '00000000-0000-0000-0000-0000000036b5')),
  'brief/held/offered,brief/held/offered,brief/held/offered,brief/held/offered', 'old plans: stage, payment_state and job untouched');
select is((select count(*)::int from order_events where order_id in ('00000000-0000-0000-0000-0000000036b1',
  '00000000-0000-0000-0000-0000000036b2', '00000000-0000-0000-0000-0000000036b3', '00000000-0000-0000-0000-0000000036b5')), 0,
  'old plans: nothing written');

-- basic still goes through
update settings set path2_slots = 5 where id = 1;
select ok(choose_full('00000000-0000-0000-0000-0000000036b4') in ('awaiting_first', 'queued'), 'basic: the choice goes through');
select is((select stage from orders where id = '00000000-0000-0000-0000-0000000036b4'), 'full_build', 'basic: stage full_build');

-- grants and shape kept
select ok(has_function_privilege('service_role', 'choose_full(uuid)', 'execute')
  and not has_function_privilege('anon', 'choose_full(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'choose_full(uuid)', 'execute'), 'choose_full: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'choose_full'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1, 'one choose_full, security invoker, search_path public, pg_temp');

select * from finish();
rollback;
