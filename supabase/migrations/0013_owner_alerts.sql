-- Plan 2, task 1: the owner's alerts and settings, the hourly job, M-6 and N-2.
--
-- 1. owner_alerts: one row per alert the owner's phone should get (Pushover, SMS fallback). dedupe_key makes
--    add_owner_alert idempotent. Only the alert kind, order number and plan go in titles: no client details.
-- 2. settings: sms_enabled, key_dates (expiring keys the owner must renew; docs in setup.md), alert_sounds.
-- 3. invoke_hourly() and the cron 'ninthwindow-hourly' at minute 41 (Vault: 'hourly_url', 'cron_secret').
-- 4. M-6: 'hold_pending' leaves the orders.payment_state CHECK (nothing ever wrote it).
-- 5. N-2: flag_stuck_orders gains reason 'hold_orphaned' (event kind stuck_hold_orphaned): an order with a
--    hold_orphaned event whose hold could not be cancelled (detail.cancelled = false).

create table public.owner_alerts (
  id bigserial primary key,
  order_id uuid references public.orders(id) on delete cascade,
  kind text not null,
  dedupe_key text not null unique,
  priority smallint not null check (priority between -1 and 2),
  title text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  send_attempts int not null default 0,
  dismissed_at timestamptz
);
alter table public.owner_alerts enable row level security;
revoke all on public.owner_alerts from anon, authenticated;
revoke all on sequence public.owner_alerts_id_seq from anon, authenticated;
grant select, insert, update, delete on public.owner_alerts to service_role;
grant usage, select, update on sequence public.owner_alerts_id_seq to service_role;

alter table public.settings
  add column sms_enabled boolean not null default false,
  add column key_dates jsonb not null default '[]',
  add column alert_sounds jsonb not null default '{}';

update public.settings set key_dates = '[
  {"key": "supabase_token", "label": "Supabase access token", "expires": "2027-03-07", "doc": "setup.md §3.6 and §8d"},
  {"key": "anthropic_key", "label": "Anthropic API key", "expires": "2027-12-07", "doc": "setup.md §7 and §8b"}
]'::jsonb where id = 1;

-- M-6
alter table public.orders drop constraint orders_payment_state_check;
alter table public.orders add constraint orders_payment_state_check check (payment_state in
  ('fee_paid','held','hold_failed','capturing','captured','releasing','released','hold_expired'));

-- Adds an alert. Returns the new id, or null when the dedupe key exists.
create function public.add_owner_alert(p_order uuid, p_kind text, p_dedupe text, p_priority smallint, p_title text) returns bigint
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_id bigint;
begin
  insert into owner_alerts(order_id, kind, dedupe_key, priority, title)
  values (p_order, p_kind, p_dedupe, p_priority, p_title)
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  if v_id is not null and p_order is not null then
    insert into order_events(order_id, kind, detail) values (p_order, 'owner_alert_added', jsonb_build_object('alert', v_id, 'kind', p_kind));
  end if;
  return v_id;
end $$;

create function public.mark_alert_sent(p_id bigint) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_order uuid;
begin
  update owner_alerts set sent_at = now() where id = p_id and sent_at is null returning order_id into v_order;
  if v_order is not null then
    insert into order_events(order_id, kind, detail) values (v_order, 'owner_alert_sent', jsonb_build_object('alert', p_id));
  end if;
end $$;

create function public.note_alert_attempt(p_id bigint) returns void
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_order uuid;
  v_n int;
begin
  update owner_alerts set send_attempts = send_attempts + 1 where id = p_id returning order_id, send_attempts into v_order, v_n;
  if v_order is not null then
    insert into order_events(order_id, kind, detail) values (v_order, 'owner_alert_attempt', jsonb_build_object('alert', p_id, 'attempts', v_n));
  end if;
end $$;

-- Alerts still to send: unsent, fewer than 5 attempts, made within 2 days.
create function public.unsent_alerts() returns setof public.owner_alerts
language sql stable security invoker set search_path = public, pg_temp as $$
  select * from owner_alerts
  where sent_at is null and send_attempts < 5 and created_at > now() - interval '2 days'
  order by id
  limit 100
$$;

-- Dismisses the order's open alerts of the given kinds. Returns how many.
create function public.dismiss_alerts(p_order uuid, p_kinds text[]) returns int
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_n int;
begin
  update owner_alerts set dismissed_at = now()
  where order_id = p_order and kind = any (p_kinds) and dismissed_at is null;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    insert into order_events(order_id, kind, detail) values (p_order, 'owner_alerts_dismissed', jsonb_build_object('count', v_n, 'kinds', to_jsonb(p_kinds)));
  end if;
  return v_n;
end $$;

-- Dismisses one alert. False when it is unknown or already dismissed.
create function public.dismiss_alert(p_id bigint) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_found boolean;
  v_order uuid;
begin
  update owner_alerts set dismissed_at = now() where id = p_id and dismissed_at is null returning order_id into v_order;
  v_found := found;
  if v_found and v_order is not null then
    insert into order_events(order_id, kind, detail) values (v_order, 'owner_alerts_dismissed', jsonb_build_object('count', 1, 'alert', p_id));
  end if;
  return v_found;
end $$;

revoke all on function public.add_owner_alert(uuid, text, text, smallint, text), public.mark_alert_sent(bigint),
  public.note_alert_attempt(bigint), public.unsent_alerts(), public.dismiss_alerts(uuid, text[]), public.dismiss_alert(bigint)
  from public, anon, authenticated;
grant execute on function public.add_owner_alert(uuid, text, text, smallint, text), public.mark_alert_sent(bigint),
  public.note_alert_attempt(bigint), public.unsent_alerts(), public.dismiss_alerts(uuid, text[]), public.dismiss_alert(bigint)
  to service_role;

-- The hourly cron command: same shape as invoke_daily (0007), reading Vault 'hourly_url'.
create function public.invoke_hourly() returns bigint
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
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 60000);
end $$;
revoke all on function public.invoke_hourly() from public, anon, authenticated, service_role;

select cron.schedule('ninthwindow-hourly', '41 * * * *', 'select public.invoke_hourly()');

-- N-2: the unique daily index gains the new kind, and flag_stuck_orders the new reason.
drop index public.order_events_stuck_daily;
create unique index order_events_stuck_daily on public.order_events (order_id, kind, ((timezone('UTC', at))::date))
  where kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned');

create or replace function public.flag_stuck_orders() returns table(number int, reason text)
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  return query
  with candidates as (
    select o.id, o.number, 'fee_paid'::text as reason, 'stuck_fee_paid'::text as kind, o.payment_state, o.created_at
    from orders o
    where o.payment_state = 'fee_paid' and o.created_at < now() - interval '1 hour'
    union all
    select o.id, o.number, 'order_email', 'stuck_order_email', o.payment_state, o.created_at
    from orders o
    where o.client_email is not null
      and o.created_at < now() - interval '1 hour' and o.created_at > now() - interval '7 days'
      and not exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'email_order_received'
                      and e.detail ? 'sent_at')
    union all
    select o.id, o.number, 'hold_orphaned', 'stuck_hold_orphaned', o.payment_state, o.created_at
    from orders o
    where exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'hold_orphaned'
                  and e.detail->>'cancelled' = 'false')
  ), written as (
    insert into order_events(order_id, kind, detail)
    select c.id, c.kind, jsonb_build_object('payment_state', c.payment_state, 'created_at', c.created_at)
    from candidates c
    on conflict (order_id, kind, ((timezone('UTC', at))::date))
      where kind in ('stuck_fee_paid', 'stuck_order_email', 'stuck_hold_orphaned')
    do nothing
    returning order_id, kind
  )
  select c.number, c.reason from written w join candidates c on c.id = w.order_id and c.kind = w.kind
  order by c.number, c.reason;
end $$;
