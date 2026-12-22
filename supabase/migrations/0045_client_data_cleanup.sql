-- The 90-day clean-up (privacy policy; handoff.md 3a-2 follow-up (c)): what a client told us and what we wrote from it is
-- deleted 90 days after their hosting ends, or after the order closed without a build. The daily job (step clientData)
-- removes the order's storage objects, then calls delete_client_data.
--
-- Deleted: orders.summary, answers, uploads (the list), brief_path, build_plan; every briefs and brief_drafts row (an
--   example brief too: it is the client's text); every notes row; rounds.raw_words; the notes panel's saved check answers
--   (its keys are revoked, so nothing new is saved); builds.note, summary (and full_report where 0044 is in); the quote's
--   items and the halfway check on path2_jobs.
-- Kept: the order record (number, first name, email, phone, plan, stage, amounts, dates, Stripe ids, app_url), the rounds'
--   and builds' dates and states, the quote's amounts, order_events and owner_alerts (codes and counts, no client words).
-- Every function is service_role only.

-- When an order's client data is due for deletion; null when it is not finished, or has no date to count from (then it is
-- never deleted by itself):
--   complete  90 days after hosted_until. A full build (Path 2) has no hosted_until: 90 days after its 30 days of hosting,
--             counted from its delivery; one the client stopped, 90 days after the stop.
--   declined  90 days after the last event that closed it (declined, closed by the owner, brief only, refunded, full build
--             cancelled).
create function public.client_data_delete_at(p_order uuid) returns timestamptz
language sql stable security invoker set search_path = public, pg_temp as $$
  select case o.stage
    when 'complete' then coalesce(
      o.hosted_until,
      (select coalesce(j.delivered_at + interval '30 days', j.stopped_at) from path2_jobs j where j.order_id = o.id))
    when 'declined' then (select max(e.at) from order_events e where e.order_id = o.id
      and e.kind in ('order_declined', 'order_closed_by_owner', 'brief_only', 'cancel_refund', 'path2_cancelled'))
    end + interval '90 days'
  from orders o where o.id = p_order
$$;

-- Orders whose client data is due and not deleted yet, longest due first; never one with a build starting or running.
create function public.client_data_due() returns table(order_id uuid)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select q.id from (
      select o.id, client_data_delete_at(o.id) as due from orders o
      where o.stage in ('complete', 'declined')
        and not exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'client_data_deleted')
        and not exists (select 1 from builds b where b.order_id = o.id and b.status in ('starting', 'running'))
    ) q
    where q.due <= now()
    order by q.due, q.id;
end $$;

-- Deletes the client data of one order, after the daily job removed its files, and writes a client_data_deleted event
-- { briefs, drafts, notes } (counts only). It checks again under the order's row lock: false, and nothing changed, when
-- the order is unknown, not due, has an open build, or was done already.
create function public.delete_client_data(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_briefs int;
  v_drafts int;
  v_notes int;
begin
  perform 1 from orders where id = p_order for update;
  if not found or coalesce(client_data_delete_at(p_order) > now(), true) then return false; end if;
  if exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'client_data_deleted')
    or exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return false;
  end if;

  update path2_jobs set brief_id = null, quote = quote - 'items', halfway_preview = null, halfway_done = null, halfway_left = null
  where order_id = p_order;
  delete from briefs where order_id = p_order;
  get diagnostics v_briefs = row_count;
  delete from brief_drafts where order_id = p_order;
  get diagnostics v_drafts = row_count;
  delete from notes where order_id = p_order;
  get diagnostics v_notes = row_count;
  update rounds set raw_words = null where order_id = p_order;
  update notes_keys set last_check = null, revoked_at = coalesce(revoked_at, now()) where order_id = p_order;
  update builds set note = null, summary = null where order_id = p_order;
  -- 0044 (its own pull request) adds builds.full_report: what the robot built from the brief
  if exists (select 1 from pg_attribute where attrelid = 'public.builds'::regclass and attname = 'full_report' and not attisdropped) then
    execute 'update public.builds set full_report = null where order_id = $1' using p_order;
  end if;
  update orders set summary = null, answers = null, uploads = null, brief_path = null, build_plan = null where id = p_order;

  insert into order_events(order_id, kind, detail)
  values (p_order, 'client_data_deleted', jsonb_build_object('briefs', v_briefs, 'drafts', v_drafts, 'notes', v_notes));
  return true;
end $$;

revoke all on function public.client_data_delete_at(uuid), public.client_data_due(), public.delete_client_data(uuid)
  from public, anon, authenticated;
grant execute on function public.client_data_delete_at(uuid), public.client_data_due(), public.delete_client_data(uuid)
  to service_role;
