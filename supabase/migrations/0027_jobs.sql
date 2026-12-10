-- Plan 3a-2 Task 15: what the hourly and daily jobs read and change for the order path (3a-2 design §8; Plan 3 design
-- §2 auto-start and missed promises, §6 the end of hosting). Lists are read-only; expire_hosting locks the order row
-- (`for update`) and writes order_events, as 0023 does. Every function is service_role only.

-- Delivered orders whose queued rounds the hourly job should build by itself: the oldest queued round was sent
-- settings.auto_build_hours ago (null is off, as for first builds), and
--   no round is in testing (the owner is checking a preview: a round build would pull it back into building);
--   no open build;
--   no queued round has a flagged note without the owner's ruling (the owner rules first);
--   no failed or stopped round build covered one of the queued rounds (left to the owner, as handover_candidates
--   leaves a failed handover: no hourly retry or alert loop);
--   the handover has not started being made ready (start_build refuses rounds then anyway).
create function public.auto_round_candidates() returns table(order_id uuid, number int, plan text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.number, o.plan from orders o, settings s
    where s.id = 1 and s.auto_build_hours is not null
      and o.stage = 'delivered' and o.handover_ready_at is null
      and (select min(r.sent_at) from rounds r where r.order_id = o.id and r.status = 'queued')
        + make_interval(hours => s.auto_build_hours) <= now()
      and not exists (select 1 from rounds r where r.order_id = o.id and r.status = 'testing')
      and not exists (select 1 from builds b where b.order_id = o.id and b.status in ('starting', 'running'))
      and not exists (select 1 from notes n join rounds r on r.id = n.round_id
        where r.order_id = o.id and r.status = 'queued' and n.flagged and n.ruling is null)
      and not exists (select 1 from builds b where b.order_id = o.id and b.kind = 'round' and b.status in ('failed', 'stopped')
        and b.round_ids && array(select r.id from rounds r where r.order_id = o.id and r.status = 'queued'))
    order by (select min(r.sent_at) from rounds r where r.order_id = o.id and r.status = 'queued');
end $$;

-- Missed promises (an emergency alert each): a first build whose build_due_at passed before the first delivery (the
-- order still approved, building or testing, not being refunded), and a round whose due_at passed before it was
-- delivered (queued, building or testing). round_id and round_number are null for the first build.
create function public.missed_promises()
returns table(order_id uuid, number int, plan text, round_id bigint, round_number int, due_at timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select q.o_id, q.num, q.pl, q.rid, q.rnum, q.due from (
      select o.id as o_id, o.number as num, o.plan as pl, null::bigint as rid, null::int as rnum, o.build_due_at as due from orders o
      where o.stage in ('approved', 'building', 'testing') and o.delivered_at is null and o.build_due_at <= now()
        and coalesce(o.payment_state, '') not in ('refunding', 'refunded')
      union all
      select o.id, o.number, o.plan, r.id, r.number, r.due_at from rounds r join orders o on o.id = r.order_id
      where o.stage = 'delivered' and r.status in ('queued', 'building', 'testing') and r.due_at <= now()
    ) q
    order by q.due, q.rid nulls first;
end $$;

-- Clean-ups that ran out of tries (5): failed, or running and last tried over an hour ago (the dispatch or the job
-- died), with no cleanup_failed alert raised for them yet. The hourly job raises one each, keyed
-- 'cleanup_failed:<id>:<created_epoch>' (the row's created_at in whole seconds): queue_cleanup resets created_at when a
-- slug is queued again, so a re-queued slug that gives up again can ring again.
create function public.cleanups_given_up() returns table(id bigint, slug text, reason text, attempts int, created_epoch bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select c.id, c.slug, c.reason, c.attempts, floor(extract(epoch from c.created_at))::bigint from studio_cleanups c
    where c.attempts >= 5
      and (c.status = 'failed' or (c.status = 'running' and c.tried_at < now() - interval '1 hour'))
      and not exists (select 1 from owner_alerts a
        where a.dedupe_key = 'cleanup_failed:' || c.id || ':' || floor(extract(epoch from c.created_at))::bigint)
    order by c.id;
end $$;

-- Finished orders whose hosting ends within 7 days (and has not ended), with a client email, whose hosting_ending
-- email has not been sent (the email_* claim, as the order emails). The daily job sends it once.
create function public.hosting_ending_due() returns table(order_id uuid, hosted_until timestamptz)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.hosted_until from orders o
    where o.stage = 'complete' and o.hosted_until > now() and o.hosted_until <= now() + interval '7 days'
      and o.client_email is not null
      and not exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'email_hosting_ending'
        and e.detail ? 'sent_at')
    order by o.hosted_until;
end $$;

-- Complete orders whose hosting has ended and not been expired yet, with the app's slug: the daily job deletes the handover
-- zips under '<slug>/' in the `handovers` bucket, then calls expire_hosting.
create function public.hosting_expired_due() returns table(order_id uuid, slug text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
begin
  return query
    select o.id, o.app_slug from orders o
    where o.stage = 'complete' and o.hosted_until <= now()
      and not exists (select 1 from order_events e where e.order_id = o.id and e.kind = 'hosting_expired')
    order by o.hosted_until;
end $$;

-- The end of hosting, after the daily job deleted the zip: the app's Cloudflare project is queued for clean-up
-- ('expired'), handover_zip_path is cleared and a hosting_expired event { slug, zip } is written. False when the
-- order is unknown, its hosting has not ended, or it was expired already.
create function public.expire_hosting(p_order uuid) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.hosted_until is null or o.hosted_until > now() then return false; end if;
  if exists (select 1 from order_events e where e.order_id = p_order and e.kind = 'hosting_expired') then return false; end if;
  if o.app_slug is not null then perform queue_cleanup(o.app_slug, 'expired'); end if;
  update orders set handover_zip_path = null where id = p_order;
  insert into order_events(order_id, kind, detail)
    values (p_order, 'hosting_expired', jsonb_build_object('slug', o.app_slug, 'zip', o.handover_zip_path is not null));
  return true;
end $$;

revoke all on function public.auto_round_candidates(), public.missed_promises(), public.cleanups_given_up(),
  public.hosting_ending_due(), public.hosting_expired_due(), public.expire_hosting(uuid) from public, anon, authenticated;
grant execute on function public.auto_round_candidates(), public.missed_promises(), public.cleanups_given_up(),
  public.hosting_ending_due(), public.hosting_expired_due(), public.expire_hosting(uuid) to service_role;
