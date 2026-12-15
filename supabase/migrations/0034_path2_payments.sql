-- Plan 4a Task 8: the owner moves a Path 2 job along, and the webhook records its two half payments.
--
-- path2_start(order): the owner's Start on a queued job. Locks the order, its job and the settings row (as choose_full
-- does, in the same order, so a start and a client's choice at once cannot both take the last slot). 'queued' ->
-- 'awaiting_first' with a path2_started event when the jobs in progress (awaiting_first, in_progress, awaiting_second) are
-- under path2_slots: 'started'; at or over: 'full', nothing written. Already 'awaiting_first': 'already' (a repeat tap).
-- Any other state: 'wrong_state'; no job: 'no_job'.
-- path2_ready(order): the owner's "ready" on a job in progress: 'in_progress' -> 'awaiting_second' with a path2_ready
-- event ('ready'); 'awaiting_second': 'already'; else 'wrong_state' / 'no_job'.
-- path2_cancel(order): any state before 'in_progress' ('offered', 'queued', 'awaiting_first') -> 'cancelled' with a
-- path2_cancelled event (by: owner). An order at stage full_build becomes 'declined'; an offer not yet chosen (stage
-- brief) leaves the stage alone (the client can still build the $39 version). 'cancelled': 'already'; 'in_progress' or
-- later: 'wrong_state'; no job: 'no_job'.
-- path2_paid(order, half, amount, session): a half's Checkout session was paid (stripe-webhook).
--   'already': that half is recorded as paid by this same session (a retried event), nothing written.
--   'wrong_state': the job is not waiting on this half (cancelled, or paid already by another session): a
--     path2_paid_unexpected event, nothing else (the owner refunds by hand).
--   'mismatch': the amount is not the half due (first: quote halfCents; second: totalCents - halfCents): a
--     path2_amount_mismatch event, nothing else.
--   'paid': first -> first_paid_at, state 'in_progress', path2_first_paid; second -> second_paid_at, state 'complete', the
--     order's stage 'complete', path2_second_paid. The paid session is kept on the job.
--   'no_job' for an order with no job; 'bad_half' for a half that is neither 'first' nor 'second'.

create function public.path2_start(p_order uuid) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
  v_slots int;
  v_busy int;
begin
  perform 1 from orders where id = p_order for update;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if j.state = 'awaiting_first' then return 'already'; end if;
  if j.state <> 'queued' then return 'wrong_state'; end if;
  -- serialise the slot count across orders (choose_full takes the same lock)
  select path2_slots into v_slots from settings where id = 1 for update;
  select count(*) into v_busy from path2_jobs where state in ('awaiting_first', 'in_progress', 'awaiting_second');
  if v_busy >= coalesce(v_slots, 2) then return 'full'; end if;
  update path2_jobs set state = 'awaiting_first', updated_at = now() where id = j.id;
  insert into order_events(order_id, kind, detail) values (p_order, 'path2_started', jsonb_build_object('job', j.id));
  return 'started';
end $$;

create function public.path2_ready(p_order uuid) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
begin
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if j.state = 'awaiting_second' then return 'already'; end if;
  if j.state <> 'in_progress' then return 'wrong_state'; end if;
  update path2_jobs set state = 'awaiting_second', updated_at = now() where id = j.id;
  insert into order_events(order_id, kind, detail) values (p_order, 'path2_ready', jsonb_build_object('job', j.id));
  return 'ready';
end $$;

create function public.path2_cancel(p_order uuid) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
begin
  perform 1 from orders where id = p_order for update;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if j.state = 'cancelled' then return 'already'; end if;
  if j.state not in ('offered', 'queued', 'awaiting_first') then return 'wrong_state'; end if;
  update path2_jobs set state = 'cancelled', updated_at = now() where id = j.id;
  update orders set stage = 'declined' where id = p_order and stage = 'full_build';
  insert into order_events(order_id, kind, detail)
  values (p_order, 'path2_cancelled', jsonb_build_object('job', j.id, 'by', 'owner', 'from', j.state));
  return 'cancelled';
end $$;

create function public.path2_paid(p_order uuid, p_half text, p_amount int, p_session text) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
  v_due int;
  v_wait text;
begin
  if p_half is null or p_half not in ('first', 'second') then return 'bad_half'; end if;
  perform 1 from orders where id = p_order for update;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if p_half = 'first' and j.first_paid_at is not null and j.first_session is not distinct from p_session
    or p_half = 'second' and j.second_paid_at is not null and j.second_session is not distinct from p_session then
    return 'already';
  end if;
  v_wait := case when p_half = 'first' then 'awaiting_first' else 'awaiting_second' end;
  v_due := case when p_half = 'first' then (j.quote ->> 'halfCents')::int
    else (j.quote ->> 'totalCents')::int - (j.quote ->> 'halfCents')::int end;
  if j.state <> v_wait then
    insert into order_events(order_id, kind, detail) values (p_order, 'path2_paid_unexpected',
      jsonb_build_object('job', j.id, 'half', p_half, 'state', j.state, 'amount', p_amount, 'session', p_session));
    return 'wrong_state';
  end if;
  if p_amount is distinct from v_due then
    insert into order_events(order_id, kind, detail) values (p_order, 'path2_amount_mismatch',
      jsonb_build_object('job', j.id, 'half', p_half, 'amount', p_amount, 'due', v_due, 'session', p_session));
    return 'mismatch';
  end if;
  if p_half = 'first' then
    update path2_jobs set first_paid_at = now(), first_session = p_session, state = 'in_progress', updated_at = now() where id = j.id;
    insert into order_events(order_id, kind, detail)
    values (p_order, 'path2_first_paid', jsonb_build_object('job', j.id, 'amount', p_amount));
  else
    update path2_jobs set second_paid_at = now(), second_session = p_session, state = 'complete', updated_at = now() where id = j.id;
    update orders set stage = 'complete' where id = p_order;
    insert into order_events(order_id, kind, detail)
    values (p_order, 'path2_second_paid', jsonb_build_object('job', j.id, 'amount', p_amount));
  end if;
  return 'paid';
end $$;

revoke all on function
  public.path2_start(uuid), public.path2_ready(uuid), public.path2_cancel(uuid), public.path2_paid(uuid, text, int, text)
  from public, anon, authenticated;
grant execute on function
  public.path2_start(uuid), public.path2_ready(uuid), public.path2_cancel(uuid), public.path2_paid(uuid, text, int, text)
  to service_role;
