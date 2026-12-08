-- Plan 2, task 10: what the owner's app reads and the owner's own "close for client".
--
-- 1. close_for_client(order): the owner ends an order for the client. The same claim as claim_decline (0006), with
--    event 'order_closed_by_owner', but it may also claim an order still at 'submitted' (the owner can close before
--    any brief was sent). Not claimable while an approval is capturing, after a capture, or once released. An order
--    already closed and still 'releasing' is claimed again for a retry (release_retry event), as claim_decline does.
--    The caller (owner-close) then cancels the hold with the shared releaseHold, exactly as order-decline does.
-- 2. order_stage_counts(): how many orders sit at each stage, for the floor's line.

create function public.close_for_client(p_order uuid) returns table(new_state text, intent text, attempt bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_to text;
  v_attempt bigint;
begin
  select * into o from orders where id = p_order for update;
  if not found then return; end if;
  if o.stage = 'declined' and o.payment_state = 'releasing' and o.hold_intent is not null then
    insert into order_events(order_id, kind, detail) values (p_order, 'release_retry', '{}'::jsonb)
    returning id into v_attempt;
    return query select 'releasing'::text, o.hold_intent, v_attempt;
    return;
  end if;
  if o.stage not in ('submitted', 'brief') or coalesce(o.payment_state in ('capturing', 'releasing', 'captured'), false) then
    return;
  end if;
  v_to := case
    when o.hold_intent is not null and o.payment_state in ('fee_paid', 'hold_pending', 'held', 'hold_failed') then 'releasing'
    when o.payment_state = 'hold_expired' then 'hold_expired'
    else 'released' end;
  update orders set stage = 'declined', payment_state = v_to where id = p_order;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'order_closed_by_owner', jsonb_build_object('from_stage', o.stage, 'from', o.payment_state, 'to', v_to))
  returning id into v_attempt;
  return query select v_to, case when v_to = 'releasing' then o.hold_intent end, v_attempt;
end $$;

create function public.order_stage_counts() returns table(stage text, n int)
language sql stable security invoker set search_path = public, pg_temp as $$
  select o.stage, count(*)::int from orders o group by o.stage
$$;

revoke all on function public.close_for_client(uuid), public.order_stage_counts() from public, anon, authenticated;
grant execute on function public.close_for_client(uuid), public.order_stage_counts() to service_role;
