-- The Floor's Client data screen (privacy policy, "Your choices"): find a client, correct their details, and delete what we
-- hold when they ask, without waiting for the 90-day clean-up (0045). Every function is service_role only.

-- What 0045 deletes from one order, without its checks: the callers below hold the row lock and check first. Answers
-- { briefs, drafts, notes } (counts).
create function public.wipe_client_content(p_order uuid) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_briefs int;
  v_drafts int;
  v_notes int;
begin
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
  return jsonb_build_object('briefs', v_briefs, 'drafts', v_drafts, 'notes', v_notes);
end $$;

-- delete_client_data (0045), unchanged in what it does; the deleting itself moved to wipe_client_content.
create or replace function public.delete_client_data(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  perform 1 from orders where id = p_order for update;
  if not found or coalesce(client_data_delete_at(p_order) > now(), true) then return false; end if;
  if exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'client_data_deleted')
    or exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return false;
  end if;
  insert into order_events(order_id, kind, detail) values (p_order, 'client_data_deleted', wipe_client_content(p_order));
  return true;
end $$;

-- The client asked us to delete their data: the content, as above, and also their first name, email, phone and text
-- consent. The payment record stays (number, plan, stage, amounts, dates, Stripe ids). The caller removes the files first.
--   not_found; open (not complete or declined, or money still moving: close or refund it first); busy (a build starting or
--   running); erased (also when the 90-day clean-up already ran, or on a repeat).
-- Writes client_erased, and client_data_deleted once, so the daily job leaves the order alone.
create function public.erase_client(p_order uuid) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_counts jsonb;
begin
  select * into o from orders where id = p_order for update;
  if not found then return 'not_found'; end if;
  if o.stage not in ('complete', 'declined') or coalesce(o.payment_state in ('capturing', 'releasing', 'refunding'), false) then
    return 'open';
  end if;
  if exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then return 'busy'; end if;
  v_counts := wipe_client_content(p_order);
  update orders set first_name = null, client_email = null, phone = null, sms_consent_at = null, sms_consent_version = null
  where id = p_order;
  if not exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'client_data_deleted') then
    insert into order_events(order_id, kind, detail) values (p_order, 'client_data_deleted', v_counts || '{"by": "request"}');
  end if;
  insert into order_events(order_id, kind, detail) values (p_order, 'client_erased', '{}');
  return 'erased';
end $$;

-- Corrects a client's first name, email and phone (null: no phone) on one order. A new phone number drops the text consent:
-- it was given for the old one. False for an unknown or erased order. The event says which fields changed, never the values.
create function public.correct_client(p_order uuid, p_first_name text, p_email text, p_phone text) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_fields text[];
begin
  if coalesce(btrim(p_first_name), '') = '' or coalesce(btrim(p_email), '') = '' then return false; end if;
  select * into o from orders where id = p_order for update;
  if not found or exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'client_erased') then return false; end if;
  v_fields := array_remove(array[
    case when o.first_name is distinct from p_first_name then 'name' end,
    case when o.client_email is distinct from p_email then 'email' end,
    case when o.phone is distinct from p_phone then 'phone' end], null);
  if cardinality(v_fields) = 0 then return true; end if;
  update orders set first_name = p_first_name, client_email = p_email, phone = p_phone,
    sms_consent_at = case when phone is distinct from p_phone then null else sms_consent_at end,
    sms_consent_version = case when phone is distinct from p_phone then null else sms_consent_version end
  where id = p_order;
  insert into order_events(order_id, kind, detail) values (p_order, 'client_corrected', jsonb_build_object('fields', v_fields));
  return true;
end $$;

-- Deletes the saved answers of someone who never paid, when they ask. The caller removes the photos first. False when there
-- is no such draft, or an order was made from it.
create function public.delete_draft(p_draft uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  delete from drafts d where d.id = p_draft and not exists (select 1 from orders o where o.draft_id = d.id);
  return found;
end $$;

-- Finds clients by part of an email or first name, or by a whole order number ("1001" or "#1001"): the newest 20 matching
-- orders and 20 matching drafts, and then everything else with the same email addresses. The text is matched as it is
-- (no wildcards). Nothing for under 2 characters.
create function public.search_clients(p_q text)
returns table(kind text, id uuid, number int, first_name text, email text, phone text, stage text, payment_state text,
  created_at timestamptz, erased boolean)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_q text := lower(btrim(coalesce(p_q, '')));
  v_n int;
begin
  if length(v_q) < 2 then return; end if;
  if v_q ~ '^#?[0-9]{1,9}$' then v_n := ltrim(v_q, '#')::int; end if;
  return query
    with hits as (
      select o.id, lower(o.client_email) as mail from orders o
      where o.number = v_n or strpos(lower(o.client_email), v_q) > 0 or strpos(lower(o.first_name), v_q) > 0
      order by o.created_at desc limit 20
    ), draft_hits as (
      select d.id, lower(d.email) as mail from drafts d where strpos(lower(d.email), v_q) > 0
      order by d.created_at desc limit 20
    ), mails as (
      select h.mail from hits h where h.mail is not null union select h.mail from draft_hits h
    )
    select 'order'::text, o.id, o.number, o.first_name, o.client_email, o.phone, o.stage, o.payment_state, o.created_at,
        exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'client_erased')
      from orders o where o.id in (select h.id from hits h) or lower(o.client_email) in (select m.mail from mails m)
    union all
    select 'draft'::text, d.id, null::int, null::text, d.email, d.phone, null::text, null::text, d.created_at, false
      from drafts d where lower(d.email) in (select m.mail from mails m)
    order by 9 desc, 2;
end $$;

revoke all on function public.wipe_client_content(uuid), public.erase_client(uuid), public.correct_client(uuid, text, text, text),
  public.delete_draft(uuid), public.search_clients(text) from public, anon, authenticated;
grant execute on function public.wipe_client_content(uuid), public.erase_client(uuid), public.correct_client(uuid, text, text, text),
  public.delete_draft(uuid), public.search_clients(text) to service_role;
