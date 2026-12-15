-- Plan 4a Task 6b: briefs send themselves after 3 hours, with owner reminders at 2 hours and 30 minutes left.
--
-- 1. settings.brief_auto_hours (1 to 23, default 3): hours after a draft is ready before its brief goes out by itself.
--    auto_build_hours and handover_auto_hours: default and current value 3 (were 6).
-- 2. send_brief(..., p_auto): as 0029, and records auto (true for the brief auto-send) on the brief_sent / brief_updated
--    event. Outcomes unchanged; p_auto defaults to false, so a call with the 0029 arguments still works.
-- 3. brief_auto_due(): orders still in 'submitted' (paid: held, hold_failed or hold_expired) whose newest draft is
--    ready, with no brief sent since that draft was created, from 2 hours before their auto-send:
--    due_at = the draft's finished_at + settings.brief_auto_hours. A Clickable preview order with no sketch and no
--    choice made yet is left out (the owner decides "Send without the preview?"). A failed or running newest draft is
--    never listed (draft_failed covers a failed one).
-- 4. invoke_brief_auto() and the cron 'ninthwindow-brief-auto' every 10 minutes: POSTs {"job": "brief-auto"} to the
--    hourly function (Vault 'hourly_url' and 'cron_secret', as invoke_hourly; nothing new to set up). The hourly run
--    cannot hit a 30-minute reminder.
-- Independent of 0032 (no object of 0032 is used here, and 0032 uses none of these).

-- 1
alter table public.settings
  add column brief_auto_hours int not null default 3 check (brief_auto_hours between 1 and 23);
alter table public.settings alter column auto_build_hours set default 3;
alter table public.settings alter column handover_auto_hours set default 3;
update public.settings set auto_build_hours = 3 where id = 1 and auto_build_hours is not null;
update public.settings set handover_auto_hours = 3 where id = 1;

-- 2
drop function public.send_brief(uuid, int, text, text, boolean, bigint);
create function public.send_brief(p_order uuid, p_expected_version int, p_markdown text, p_pdf_path text, p_force boolean,
  p_draft bigint default null, p_auto boolean default false)
returns table(outcome text, version int, changes int)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_version int;
  v_changes int;
  v_counted boolean := false;
  v_extra boolean := false;
  v_draft bigint;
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

  select d.id into v_draft from brief_drafts d where d.id = p_draft and d.order_id = p_order;
  insert into briefs(order_id, version, markdown, pdf_path, counted, draft_id)
  values (p_order, v_version, p_markdown, p_pdf_path, v_counted, v_draft);
  update orders set stage = 'brief', brief_path = p_pdf_path, brief_version = v_version, brief_changes = v_changes
  where id = p_order;

  if o.brief_version = 0 then
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_sent', jsonb_build_object(
      'version', v_version, 'from_stage', o.stage, 'pdf_only', p_markdown is null, 'draft', v_draft,
      'auto', coalesce(p_auto, false)));
    return query select 'sent'::text, v_version, v_changes;
  else
    insert into order_events(order_id, kind, detail) values (p_order, 'brief_updated', jsonb_build_object(
      'version', v_version, 'changes', v_changes, 'counted', v_counted, 'extra', v_extra, 'pdf_only', p_markdown is null,
      'draft', v_draft, 'auto', coalesce(p_auto, false)));
    return query select 'updated'::text, v_version, v_changes;
  end if;
end $$;

-- 3
create function public.brief_auto_due()
returns table(order_id uuid, number int, plan text, draft_id bigint, finished_at timestamptz, due_at timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan, d.id, d.finished_at, d.finished_at + make_interval(hours => s.brief_auto_hours)
    from orders o
    join settings s on s.id = 1
    join lateral (select x.* from brief_drafts x where x.order_id = o.id order by x.n desc limit 1) d on true
    where o.stage = 'submitted'
      and o.payment_state in ('held', 'hold_failed', 'hold_expired')
      and d.status = 'ready' and d.finished_at is not null
      and not exists (select 1 from briefs b where b.order_id = o.id and b.created_at >= d.created_at)
      and not (o.add_preview and o.sketch_url is null and o.preview_refund is null)
      and d.finished_at + make_interval(hours => s.brief_auto_hours) - interval '2 hours' <= now()
    order by d.finished_at + make_interval(hours => s.brief_auto_hours), o.number;
end $$;

-- 4: the 10-minute cron command, same shape as invoke_hourly (0013), with the job in the body.
create function public.invoke_brief_auto() returns bigint
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_url text;
  v_secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null then return null; end if;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'hourly_url' limit 1$q$ into v_url;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret' limit 1$q$ into v_secret;
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then return null; end if;
  return net.http_post(
    url := v_url,
    body := '{"job": "brief-auto"}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 60000);
end $$;

select cron.schedule('ninthwindow-brief-auto', '*/10 * * * *', 'select public.invoke_brief_auto()');

revoke all on function public.send_brief(uuid, int, text, text, boolean, bigint, boolean), public.brief_auto_due()
  from public, anon, authenticated;
grant execute on function public.send_brief(uuid, int, text, text, boolean, bigint, boolean), public.brief_auto_due()
  to service_role;
revoke all on function public.invoke_brief_auto() from public, anon, authenticated, service_role;
