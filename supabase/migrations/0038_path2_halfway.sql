-- Path 2 halfway check: the second half is paid before the finished app is delivered.
--
-- The flow becomes: offered -> queued -> awaiting_first -> in_progress -> (the owner's halfway check) awaiting_second ->
-- (second half paid) finishing -> (the owner delivers) complete. Once the build has started (in_progress, awaiting_second,
-- finishing) the client can end it at any point: -> stopped, and the owner sends them the work as it is. What they have
-- paid is not refunded (the payments are unchanged). Before the start (queued, awaiting_first) only the owner's
-- path2_cancel (0034) ends it.
--
-- 1. path2_jobs.state gains 'finishing' (the second half is paid, the owner is finishing the build) and 'stopped' (the
--    client stopped the build and gets what is built so far). New columns: halfway_preview (https, at most 500
--    characters), halfway_done and halfway_left (what is built and what is left, 1 to 10 lines of at most 160
--    characters each), halfway_at, app_url (the finished app, https, at most 500), delivered_at, stopped_at, and
--    stopped_from (the state the client stopped at: in_progress, awaiting_second or finishing).
-- 2. path2_halfway(order, preview, done, left): the owner's halfway check on a job in progress. Bad input (a preview
--    that is not https or over 500 characters; a list that is empty, over 10 lines, or has a blank line or one over 160
--    characters): 'bad_input', nothing written. 'in_progress' -> 'awaiting_second' with the check stored and a
--    path2_halfway event: 'sent'. 'awaiting_second': 'already' (nothing written). Else 'wrong_state'; no job: 'no_job'.
--    It replaces path2_ready (0034), which is dropped.
-- 3. path2_stop(order, from): the client stops the build; from is the job state their page showed. 'stopped': 'already'.
--    A job whose state is not from (null included): 'changed', nothing written (the page refreshes first). This closes
--    the pay-vs-stop race: a stop sent from a page still showing awaiting_second ("the second half is never charged")
--    that lands just after the second half was paid (finishing) is not taken. 'in_progress', 'awaiting_second' or
--    'finishing' -> 'stopped' (stopped_at, stopped_from), the order's stage 'complete', a path2_stopped event (by:
--    client, from: the state): 'stopped'. Else (offered, queued, awaiting_first, complete, cancelled) 'wrong_state'; no
--    job: 'no_job'. Nothing is refunded. A payment after this finds the job not waiting on it: path2_paid's 'wrong_state'
--    (path2_paid_unexpected; the webhook rings refund_needed).
-- 4. path2_paid as 0034, but the second half moves the job to 'finishing' and leaves the order's stage at full_build.
-- 5. path2_deliver(order, app_url): the owner delivers the finished app. A link that is not https or over 500
--    characters: 'bad_input'. 'finishing' -> 'complete' (app_url, delivered_at), the order's stage 'complete', a
--    path2_delivered event: 'delivered'. 'complete': 'already'. Else 'wrong_state'; no job: 'no_job'.
-- 6. The busy slots (choose_full as 0036, path2_start as 0034) count 'finishing' too: awaiting_first, in_progress,
--    awaiting_second, finishing. 'stopped' frees the slot.
-- Every function locks the order, then its job (as 0034), so a stop and a second-half payment never cross.

-- 1
alter table public.path2_jobs drop constraint path2_jobs_state_check;
alter table public.path2_jobs add constraint path2_jobs_state_check check (state in
  ('offered', 'queued', 'awaiting_first', 'in_progress', 'awaiting_second', 'finishing', 'complete', 'stopped', 'cancelled'));
alter table public.path2_jobs
  add column halfway_preview text check (halfway_preview is null or (halfway_preview like 'https://%' and char_length(halfway_preview) <= 500)),
  add column halfway_done text[] check (halfway_done is null or cardinality(halfway_done) between 1 and 10),
  add column halfway_left text[] check (halfway_left is null or cardinality(halfway_left) between 1 and 10),
  add column halfway_at timestamptz,
  add column app_url text check (app_url is null or (app_url like 'https://%' and char_length(app_url) <= 500)),
  add column delivered_at timestamptz,
  add column stopped_at timestamptz,
  add column stopped_from text check (stopped_from is null or stopped_from in ('in_progress', 'awaiting_second', 'finishing'));

-- an https link of at most 500 characters, with no spaces
create function public.path2_link_ok(p_url text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_url is not null and p_url like 'https://_%' and char_length(p_url) <= 500 and p_url !~ '\s';
$$;

-- 1 to 10 lines, each non-blank and at most 160 characters
create function public.path2_lines_ok(p_lines text[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_lines is not null and coalesce(cardinality(p_lines), 0) between 1 and 10
    and not exists (select 1 from unnest(p_lines) l where l is null or l !~ '\S' or char_length(l) > 160);
$$;

revoke all on function public.path2_link_ok(text), public.path2_lines_ok(text[]) from public, anon, authenticated;
grant execute on function public.path2_link_ok(text), public.path2_lines_ok(text[]) to service_role;

-- 2
drop function public.path2_ready(uuid);

create function public.path2_halfway(p_order uuid, p_preview text, p_done text[], p_left text[]) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
begin
  if not path2_link_ok(p_preview) or not path2_lines_ok(p_done) or not path2_lines_ok(p_left) then return 'bad_input'; end if;
  perform 1 from orders where id = p_order for update;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if j.state = 'awaiting_second' then return 'already'; end if;
  if j.state <> 'in_progress' then return 'wrong_state'; end if;
  update path2_jobs set state = 'awaiting_second', halfway_preview = p_preview, halfway_done = p_done, halfway_left = p_left,
    halfway_at = now(), updated_at = now() where id = j.id;
  insert into order_events(order_id, kind, detail) values (p_order, 'path2_halfway', jsonb_build_object('job', j.id));
  return 'sent';
end $$;

-- 3
create function public.path2_stop(p_order uuid, p_from text) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
begin
  perform 1 from orders where id = p_order for update;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if j.state = 'stopped' then return 'already'; end if;
  if j.state is distinct from p_from then return 'changed'; end if;
  if j.state not in ('in_progress', 'awaiting_second', 'finishing') then return 'wrong_state'; end if;
  update path2_jobs set state = 'stopped', stopped_at = now(), stopped_from = j.state, updated_at = now() where id = j.id;
  update orders set stage = 'complete' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'path2_stopped', jsonb_build_object('job', j.id, 'by', 'client', 'from', j.state));
  return 'stopped';
end $$;

-- 4
create or replace function public.path2_paid(p_order uuid, p_half text, p_amount int, p_session text) returns text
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
    update path2_jobs set second_paid_at = now(), second_session = p_session, state = 'finishing', updated_at = now() where id = j.id;
    insert into order_events(order_id, kind, detail)
    values (p_order, 'path2_second_paid', jsonb_build_object('job', j.id, 'amount', p_amount));
  end if;
  return 'paid';
end $$;

-- 5
create function public.path2_deliver(p_order uuid, p_url text) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  j path2_jobs%rowtype;
begin
  if not path2_link_ok(p_url) then return 'bad_input'; end if;
  perform 1 from orders where id = p_order for update;
  select * into j from path2_jobs where order_id = p_order for update;
  if not found then return 'no_job'; end if;
  if j.state = 'complete' then return 'already'; end if;
  if j.state <> 'finishing' then return 'wrong_state'; end if;
  update path2_jobs set state = 'complete', app_url = p_url, delivered_at = now(), updated_at = now() where id = j.id;
  update orders set stage = 'complete' where id = p_order;
  insert into order_events(order_id, kind, detail) values (p_order, 'path2_delivered', jsonb_build_object('job', j.id));
  return 'delivered';
end $$;

-- 6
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
  select count(*) into v_busy from path2_jobs where state in ('awaiting_first', 'in_progress', 'awaiting_second', 'finishing');
  v_state := case when v_busy >= coalesce(v_slots, 2) then 'queued' else 'awaiting_first' end;
  update path2_jobs set state = v_state, updated_at = now() where id = j.id;
  update orders set stage = 'full_build' where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'full_chosen', jsonb_build_object('job', j.id, 'state', v_state));
  return v_state;
end $$;

create or replace function public.path2_start(p_order uuid) returns text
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
  select count(*) into v_busy from path2_jobs where state in ('awaiting_first', 'in_progress', 'awaiting_second', 'finishing');
  if v_busy >= coalesce(v_slots, 2) then return 'full'; end if;
  update path2_jobs set state = 'awaiting_first', updated_at = now() where id = j.id;
  insert into order_events(order_id, kind, detail) values (p_order, 'path2_started', jsonb_build_object('job', j.id));
  return 'started';
end $$;

revoke all on function
  public.path2_halfway(uuid, text, text[], text[]), public.path2_stop(uuid, text), public.path2_deliver(uuid, text),
  public.path2_paid(uuid, text, int, text), public.choose_full(uuid), public.path2_start(uuid)
  from public, anon, authenticated;
grant execute on function
  public.path2_halfway(uuid, text, text[], text[]), public.path2_stop(uuid, text), public.path2_deliver(uuid, text),
  public.path2_paid(uuid, text, int, text), public.choose_full(uuid), public.path2_start(uuid)
  to service_role;
