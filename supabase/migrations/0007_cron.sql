-- Task 9: the daily job. pg_cron calls the `daily` edge function at 09:17 UTC through pg_net, with the shared secret
-- in the x-cron-secret header. The function URL and the secret are NOT in the repo: invoke_daily() reads them at run
-- time from Supabase Vault (vault.decrypted_secrets, names 'daily_url' and 'cron_secret'; setup.md). Without them the
-- job does nothing. Everything the function does goes through the service_role functions below.

-- pg_cron is not relocatable and lives in pg_catalog (Supabase's documented form); pg_net creates its own `net`
-- schema. supabase_vault is installed on every Supabase project.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Present since 0001; kept here so the job's column is guaranteed.
alter table public.drafts add column if not exists reminded_at timestamptz;

-- At most one hold_expiring event per order per UTC day, even for concurrent runs (flag_expiring_holds).
create unique index order_events_hold_expiring_daily on public.order_events (order_id, ((timezone('UTC', at))::date))
  where kind = 'hold_expiring';

-- Drafts due the day-5 reminder: an email, 5+ days old, not expired, not yet reminded.
create function public.due_draft_reminders() returns setof uuid
language sql stable security invoker set search_path = public, pg_temp as $$
  select id from drafts
  where email is not null and reminded_at is null and created_at <= now() - interval '5 days' and expires_at > now()
  order by created_at
  limit 500
$$;

-- Claims the reminder before it is sent: sets reminded_at in one guarded update, so of two concurrent runs only one
-- gets the email back. p_hash must be the draft's resume_hash (the job derives it from the id), so a draft whose
-- token cannot be rebuilt is never claimed. Returns the address to send to, or null.
create function public.claim_draft_reminder(p_draft uuid, p_hash text) returns text
language sql security invoker set search_path = public, pg_temp as $$
  update drafts set reminded_at = now()
  where id = p_draft and resume_hash = p_hash and email is not null and reminded_at is null
    and created_at <= now() - interval '5 days' and expires_at > now()
  returning email
$$;

-- Gives the claim back after a failed send, so the next run tries again.
create function public.release_draft_reminder(p_draft uuid) returns void
language sql security invoker set search_path = public, pg_temp as $$
  update drafts set reminded_at = null where id = p_draft
$$;

-- Drafts the job may delete: expired more than a day ago (a grace day, so a Checkout Session that ended with the
-- draft is long settled) and not referenced by any order. orders.draft_id outlives the draft (0005), and while the
-- webhook is still moving an order's uploads out of drafts/<id>/ those files must stay, so a referenced draft id is
-- never touched: not its row, not its files.
create function public.expired_drafts() returns setof uuid
language sql stable security invoker set search_path = public, pg_temp as $$
  select d.id from drafts d
  where d.expires_at < now() - interval '1 day'
    and not exists (select 1 from orders o where o.draft_id = d.id)
  order by d.expires_at limit 500
$$;

-- Deletes the row only if it is still deletable (same rule). The job removes the drafts/<id>/ objects first.
create function public.delete_expired_draft(p_draft uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_n int;
begin
  delete from drafts d where d.id = p_draft and d.expires_at < now() - interval '1 day'
    and not exists (select 1 from orders o where o.draft_id = d.id);
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

-- hold_expiring for held orders not yet approved (stage submitted/brief) whose hold ends within 24 hours. The unique
-- index above makes it idempotent per UTC day. Returns the number of events written.
create function public.flag_expiring_holds() returns int
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_n int;
begin
  insert into order_events(order_id, kind, detail)
  select o.id, 'hold_expiring', jsonb_build_object('hold_expires_at', o.hold_expires_at, 'stage', o.stage)
  from orders o
  where o.payment_state = 'held' and o.stage in ('submitted', 'brief')
    and o.hold_expires_at > now() and o.hold_expires_at <= now() + interval '24 hours'
  on conflict (order_id, ((timezone('UTC', at))::date)) where kind = 'hold_expiring' do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create function public.purge_rate_hits() returns int
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_n int;
begin
  delete from rate_hits where window_start < now() - interval '1 day';
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Orders whose approval capture has been 'capturing' for more than 10 minutes (latest capture_started is older).
-- order-approve takes a claim over after 5 minutes, so these are claims nobody finished.
create function public.stuck_capturing_orders() returns table(id uuid, hold_intent text)
language sql stable security invoker set search_path = public, pg_temp as $$
  select o.id, o.hold_intent from orders o
  where o.payment_state = 'capturing'
    and not exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'capture_started'
                    and e.at > now() - interval '10 minutes')
  limit 100
$$;

-- The daily job's revert of a stuck capture to 'held' (hold still requires_capture) or 'hold_expired' (canceled).
-- Locks the order and applies only while it is 'capturing' AND no capture_started is newer than 10 minutes, so an
-- order-approve takeover that started after the job listed the order is never reverted under it. Writes a
-- capture_reconciled event. False (nothing written) otherwise.
create function public.revert_stale_capture(p_order uuid, p_to text, p_detail jsonb) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if p_to not in ('held', 'hold_expired') then raise exception 'bad_target'; end if;
  perform 1 from orders where id = p_order and payment_state = 'capturing' for update;
  if not found then return false; end if;
  if exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'capture_started'
             and e.at > now() - interval '10 minutes') then
    return false;
  end if;
  update orders set payment_state = p_to where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'capture_reconciled', coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('from', 'capturing', 'to', p_to));
  return true;
end $$;

create function public.keepalive() returns int
language sql stable security invoker set search_path = public, pg_temp as $$
  select 1
$$;

revoke all on function public.due_draft_reminders(), public.claim_draft_reminder(uuid, text), public.release_draft_reminder(uuid),
  public.expired_drafts(), public.delete_expired_draft(uuid), public.flag_expiring_holds(), public.purge_rate_hits(),
  public.stuck_capturing_orders(), public.revert_stale_capture(uuid, text, jsonb), public.keepalive()
  from public, anon, authenticated;
grant execute on function public.due_draft_reminders(), public.claim_draft_reminder(uuid, text), public.release_draft_reminder(uuid),
  public.expired_drafts(), public.delete_expired_draft(uuid), public.flag_expiring_holds(), public.purge_rate_hits(),
  public.stuck_capturing_orders(), public.revert_stale_capture(uuid, text, jsonb), public.keepalive()
  to service_role;

-- The cron command. Reads the URL and secret from Vault at run time; returns null (does nothing) when either is
-- missing, so a project without them configured stays quiet. Only the owner (postgres, which runs cron jobs) may call it.
create function public.invoke_daily() returns bigint
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_url text;
  v_secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null then return null; end if;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'daily_url' limit 1$q$ into v_url;
  execute $q$select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret' limit 1$q$ into v_secret;
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then return null; end if;
  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 60000);
end $$;
revoke all on function public.invoke_daily() from public, anon, authenticated, service_role;

-- 09:17 UTC daily. cron.schedule updates the job when the name already exists.
select cron.schedule('ninthwindow-daily', '17 9 * * *', 'select public.invoke_daily()');
