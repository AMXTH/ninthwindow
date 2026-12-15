-- Plan 4a final fix: Path 2 is only for the $39 start (plan 'basic').
--
-- choose_full(order) as 0033, and at stage 'brief' it now answers 'no_offer' for an order whose plan is not 'basic'
-- (starter, two_weeks, thirty_days), even with an 'offered' job: the full version never releases an old plan's larger
-- hold or credits it $24. Nothing is written. sendBrief (the Edge functions) no longer offers a quote on those orders;
-- this is the authority if an old offer or a direct call slips through. A repeat at stage 'full_build' answers the job's
-- state as before.

create or replace function public.choose_full(p_order uuid) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  j path2_jobs%rowtype;
  v_slots int;
  v_busy int;
  v_state text;
begin
  select * into o from orders where id = p_order for update;
  if not found then return 'no_offer'; end if;
  if o.stage = 'full_build' then
    select * into j from path2_jobs where order_id = p_order;
    if found then return j.state; end if;
    return 'wrong_stage';
  end if;
  if o.stage <> 'brief' then return 'wrong_stage'; end if;
  if o.plan is distinct from 'basic' then return 'no_offer'; end if;
  if coalesce(o.payment_state in ('capturing', 'captured', 'releasing'), false) then return 'busy'; end if;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found or j.state <> 'offered' then return 'no_offer'; end if;
  -- serialise the slot count across orders
  select path2_slots into v_slots from settings where id = 1 for update;
  select count(*) into v_busy from path2_jobs where state in ('awaiting_first', 'in_progress', 'awaiting_second');
  v_state := case when v_busy >= coalesce(v_slots, 2) then 'queued' else 'awaiting_first' end;
  update path2_jobs set state = v_state, updated_at = now() where id = j.id;
  update orders set stage = 'full_build' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'full_chosen', jsonb_build_object('job', j.id, 'state', v_state));
  return v_state;
end $$;

revoke all on function public.choose_full(uuid) from public, anon, authenticated;
grant execute on function public.choose_full(uuid) to service_role;
