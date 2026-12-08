-- Plan 2, task 8: briefs with versions and the client's 3 brief changes.
--
-- 1. briefs: every version the owner sent (the pasted Markdown, or null for an uploaded PDF, and the PDF's path in the
--    private `briefs` bucket). counted: the version used one of the client's 3 changes. Kept for the owner.
-- 2. orders.brief_version (0 until the first brief) and orders.brief_changes (0..3). brief_path stays the current PDF.
-- 3. send_brief: the one way a brief is sent or updated. The owner's app passes the version it showed
--    (p_expected_version); a second tap or a second device with the same version gets 'stale', so a change is
--    counted once and one email goes out.

alter table public.orders
  add column brief_version int not null default 0,
  add column brief_changes int not null default 0 check (brief_changes between 0 and 3);

create table public.briefs (
  id bigserial primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  version int not null,
  markdown text,
  pdf_path text not null,
  counted boolean not null,
  created_at timestamptz default now(),
  unique (order_id, version)
);
alter table public.briefs enable row level security;
revoke all on public.briefs from anon, authenticated;
revoke all on sequence public.briefs_id_seq from anon, authenticated;
grant select, insert, update, delete on public.briefs to service_role;
grant usage, select, update on sequence public.briefs_id_seq to service_role;

-- Outcomes (version and changes are the order's values afterwards; null only for not_found):
--   'stale'        brief_version is not p_expected_version (someone already sent this version)
--   'wrong_stage'  stage is not submitted or brief
--   'not_paid'     payment_state is not held, hold_failed or hold_expired
--   'sent'         the first brief (version 0 -> 1): stage -> brief, brief_sent event
--   'updated'      a later version: one change counted while fewer than 3 were used; past 3 only with p_force
--                  (not counted, event extra:true)
--   'limit'        3 changes used and no p_force
--   'not_found'    no such order
create function public.send_brief(p_order uuid, p_expected_version int, p_markdown text, p_pdf_path text, p_force boolean)
returns table(outcome text, version int, changes int)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_version int;
  v_changes int;
  v_counted boolean := false;
  v_extra boolean := false;
begin
  select * into o from orders where id = p_order for update;
  if not found then
    return query select 'not_found'::text, null::int, null::int;
    return;
  end if;
  if o.brief_version <> p_expected_version then
    return query select 'stale'::text, o.brief_version, o.brief_changes;
    return;
  end if;
  if o.stage not in ('submitted', 'brief') then
    return query select 'wrong_stage'::text, o.brief_version, o.brief_changes;
    return;
  end if;
  if o.payment_state is null or o.payment_state not in ('held', 'hold_failed', 'hold_expired') then
    return query select 'not_paid'::text, o.brief_version, o.brief_changes;
    return;
  end if;

  v_version := o.brief_version + 1;
  v_changes := o.brief_changes;
  if o.brief_version > 0 then
    if o.brief_changes < 3 then
      v_changes := o.brief_changes + 1;
      v_counted := true;
    elsif p_force then
      v_extra := true;
    else
      return query select 'limit'::text, o.brief_version, o.brief_changes;
      return;
    end if;
  end if;

  insert into briefs(order_id, version, markdown, pdf_path, counted) values (p_order, v_version, p_markdown, p_pdf_path, v_counted);
  update orders set stage = 'brief', brief_path = p_pdf_path, brief_version = v_version, brief_changes = v_changes
  where id = p_order;

  if o.brief_version = 0 then
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_sent', jsonb_build_object(
      'version', v_version, 'from_stage', o.stage, 'pdf_only', p_markdown is null));
    return query select 'sent'::text, v_version, v_changes;
  else
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_updated', jsonb_build_object(
      'version', v_version, 'changes', v_changes, 'counted', v_counted, 'extra', v_extra, 'pdf_only', p_markdown is null));
    return query select 'updated'::text, v_version, v_changes;
  end if;
end $$;
revoke all on function public.send_brief(uuid, int, text, text, boolean) from public, anon, authenticated;
grant execute on function public.send_brief(uuid, int, text, text, boolean) to service_role;
