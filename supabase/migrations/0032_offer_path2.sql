-- Plan 4a Task 6: the brief draft estimates hours and suggests additions; Send brief freezes the Path 2 quote.
--
-- brief_drafts gains estimate_hours (the owner's hours for the quoted job, 1 to 60) and suggestions (a JSON array of
-- strings: 2 or 3 additions when the idea fits, empty when trimmed; the shape is checked in briefDraft.ts).
-- finish_brief_draft(..., p_estimate_hours, p_suggestions): as 0029, and stores the two new fields (both default null, so
-- a call with the 0029 arguments still works).
-- offer_path2(order, brief, quote, eta): the quote sent with a brief. Inserts the order's path2_jobs row in 'offered', or
-- replaces an 'offered' or 'cancelled' one (quote, brief, eta; state back to 'offered'); a row past 'offered' (the client
-- already chose the full version) is never touched. True when it wrote, with a path2_offered event (the total only).
-- cancel_path2_offer(order): an 'offered' row becomes 'cancelled' (a brief sent without the quote, or with Path 2
-- paused). True when it moved, with a path2_cancelled event.

alter table public.brief_drafts
  add column estimate_hours int check (estimate_hours between 1 and 60),
  add column suggestions jsonb check (suggestions is null or jsonb_typeof(suggestions) = 'array');

drop function public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text);
create function public.finish_brief_draft(p_id bigint, p_ok boolean, p_brief text, p_plan text, p_fit text, p_fit_note text,
  p_title text, p_model text, p_error text, p_estimate_hours int default null, p_suggestions jsonb default null) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  d brief_drafts%rowtype;
  o orders%rowtype;
begin
  select * into d from brief_drafts where id = p_id;
  if not found then return 'already'; end if;
  select * into o from orders where id = d.order_id for update;
  select * into d from brief_drafts where id = p_id;
  if d.status <> 'running' then return 'already'; end if;
  if p_ok then
    update brief_drafts set status = 'ready', brief_md = p_brief, build_plan = p_plan, fit = p_fit, fit_note = p_fit_note,
      title = p_title, model = p_model, error_code = null, finished_at = now(), estimate_hours = p_estimate_hours,
      suggestions = p_suggestions
    where id = p_id;
    insert into order_events(order_id, kind, detail)
    values (d.order_id, 'draft_ready', jsonb_build_object('draft', p_id, 'n', d.n, 'fit', p_fit, 'model', p_model));
  else
    update brief_drafts set status = 'failed', model = p_model, error_code = p_error, finished_at = now() where id = p_id;
    insert into order_events(order_id, kind, detail)
    values (d.order_id, 'draft_failed', jsonb_build_object('draft', p_id, 'n', d.n, 'error', p_error, 'model', p_model));
  end if;
  if draft_alert_due(d.order_id, d.created_at) then return 'alert'; end if;
  return 'quiet';
end $$;

create function public.offer_path2(p_order uuid, p_brief bigint, p_quote jsonb, p_eta date) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_id bigint;
begin
  insert into path2_jobs as j (order_id, brief_id, quote, state, eta)
  values (p_order, p_brief, p_quote, 'offered', p_eta)
  on conflict (order_id) do update
    set brief_id = excluded.brief_id, quote = excluded.quote, state = 'offered', eta = excluded.eta, updated_at = now()
    where j.state in ('offered', 'cancelled')
  returning j.id into v_id;
  if v_id is null then return false; end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'path2_offered', jsonb_build_object('job', v_id, 'total', p_quote -> 'totalCents', 'eta', p_eta));
  return true;
end $$;

create function public.cancel_path2_offer(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_id bigint;
begin
  update path2_jobs set state = 'cancelled', updated_at = now() where order_id = p_order and state = 'offered'
  returning id into v_id;
  if v_id is null then return false; end if;
  insert into order_events(order_id, kind, detail) values (p_order, 'path2_cancelled', jsonb_build_object('job', v_id));
  return true;
end $$;

revoke all on function
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb),
  public.offer_path2(uuid, bigint, jsonb, date), public.cancel_path2_offer(uuid)
  from public, anon, authenticated;
grant execute on function
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb),
  public.offer_path2(uuid, bigint, jsonb, date), public.cancel_path2_offer(uuid)
  to service_role;
