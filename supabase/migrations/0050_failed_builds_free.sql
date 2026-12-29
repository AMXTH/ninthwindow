-- 0050: a failed build no longer uses up one of a full version's builds (owner, 2026-12-29, at least while testing). A
-- build that failed gave the owner nothing to look at, yet it counted toward the three (six from the halfway check on).
-- start_build is 0048's with one change: the owner's limit leaves out failed builds. Stopped ones still count, and 'auto'
-- still gets one start whatever came of it. Each new build is still the owner's own tap, one at a time.

create or replace function public.start_build(p_order uuid, p_kind text, p_by text, p_note text, p_draft bigint default null)
returns table(outcome text, build_id bigint)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  o orders%rowtype;
  v_id bigint;
  v_rounds bigint[] := '{}';
  v_purpose text;
  v_newest brief_drafts%rowtype;
  v_head boolean := false;
  v_job text;
begin
  select * into o from orders where id = p_order for update;
  if not found then return query select 'not_found'::text, null::bigint; return; end if;
  if exists (select 1 from builds b where b.order_id = p_order and b.status in ('starting', 'running')) then
    return query select 'busy'::text, null::bigint; return;
  end if;
  -- Cancel and refund is in flight (0025): the order is frozen, so the hourly auto-build cannot open a build under it
  if o.payment_state = 'refunding' then
    return query select 'busy'::text, null::bigint; return;
  end if;

  if p_kind = 'build' and o.stage = 'full_build' then
    -- the robot on the full version: the job in progress (its first half paid), and for the owner also at the halfway
    -- check and while finishing (0048); the stage stays full_build
    select j.state into v_job from path2_jobs j where j.order_id = p_order;
    if v_job is null or not (v_job = 'in_progress' or (p_by <> 'auto' and v_job in ('awaiting_second', 'finishing'))) then
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;
    if btrim(coalesce(o.build_plan, '')) = '' then return query select 'no_plan'::text, null::bigint; return; end if;
    -- one by 'auto' (a retried webhook never starts a second, not even after a failure); with the owner's, three in all up
    -- to the halfway check and six in all from then on, failed ones not counted (0050)
    if (select count(*) from builds b where b.order_id = p_order and b.kind = 'build' and b.from_stage = 'full_build'
          and (p_by = 'auto' or b.status <> 'failed'))
       >= (case when p_by = 'auto' then 1 when v_job = 'in_progress' then 3 else 6 end) then
      return query select 'limit'::text, null::bigint; return;
    end if;
    v_head := true;
    update orders set app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'build' then
    if o.stage not in ('approved', 'testing') then return query select 'wrong_stage'::text, null::bigint; return; end if;
    if btrim(coalesce(o.build_plan, '')) = '' then return query select 'no_plan'::text, null::bigint; return; end if;
    update orders set stage = 'building', app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'sketch' then
    if o.stage not in ('submitted', 'brief') then return query select 'wrong_stage'::text, null::bigint; return; end if;
    if not o.add_preview then return query select 'no_preview'::text, null::bigint; return; end if;
    if btrim(coalesce(o.build_plan, '')) = '' then return query select 'no_plan'::text, null::bigint; return; end if;
    if (select count(*) from builds b where b.order_id = p_order and b.kind = 'sketch') >= 3 then
      return query select 'limit'::text, null::bigint; return;
    end if;
    update orders set app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'mockup' then
    if o.stage <> 'submitted' then return query select 'wrong_stage'::text, null::bigint; return; end if;
    -- mockups only for the $39 start: page 6 offers the $39 version, so another plan's brief always goes plain
    if o.plan is distinct from 'basic' then return query select 'wrong_plan'::text, null::bigint; return; end if;
    select * into v_newest from brief_drafts d where d.order_id = p_order order by d.n desc limit 1;
    if p_draft is null or v_newest.id is distinct from p_draft or v_newest.status <> 'ready' or v_newest.deck is null then
      return query select 'no_draft'::text, null::bigint; return;
    end if;
    if (select count(*) from builds b where b.order_id = p_order and b.kind = 'mockup') >= 8 then
      return query select 'limit'::text, null::bigint; return;
    end if;
    update orders set app_slug = coalesce(app_slug, new_slug()) where id = p_order;

  elsif p_kind = 'round' then
    if o.stage <> 'delivered' or o.handover_ready_at is not null then
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;
    select coalesce(array_agg(r.id order by r.number), '{}') into v_rounds
    from rounds r where r.order_id = p_order and r.status in ('queued', 'testing');
    if cardinality(v_rounds) = 0 then return query select 'no_rounds'::text, null::bigint; return; end if;
    update rounds set status = 'building' where id = any(v_rounds);
    perform plan_clock(p_order);

  elsif p_kind = 'deliver' then
    if o.stage = 'testing' then
      v_purpose := 'first';
    elsif o.stage = 'delivered' then
      select coalesce(array_agg(r.id order by r.number), '{}') into v_rounds
      from rounds r where r.order_id = p_order and r.status = 'testing';
      if cardinality(v_rounds) > 0 then
        v_purpose := 'rounds';
      elsif o.handover_ready_at is not null and o.handover_sent_at is null then
        v_purpose := 'final';
      else
        return query select 'nothing_to_deliver'::text, null::bigint; return;
      end if;
    else
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;

  elsif p_kind = 'handover' then
    -- once the handover is ready it is not rebuilt (a repeat tap or a stale hourly list must not reset the auto-send clock)
    if o.stage <> 'delivered' or o.handover_ready_at is not null then
      return query select 'wrong_stage'::text, null::bigint; return;
    end if;
    if exists (select 1 from rounds r where r.order_id = p_order and r.status in ('queued', 'building', 'testing')) then
      return query select 'rounds_open'::text, null::bigint; return;
    end if;
    update orders set closing_at = coalesce(closing_at, now()) where id = p_order;

  else
    return query select 'wrong_stage'::text, null::bigint; return;
  end if;

  insert into builds(order_id, kind, from_stage, started_by, note, round_ids, purpose, draft_id)
  values (p_order, p_kind, o.stage, p_by, p_note, v_rounds, v_purpose, case when p_kind = 'mockup' then p_draft end)
  returning id into v_id;
  if p_kind = 'mockup' then
    update brief_drafts set mockup_status = 'running', mockup_build_id = v_id, mockup_pdf_path = null, mockup_shots = null,
      mockup_theme = null
    where id = p_draft;
  end if;
  insert into order_events(order_id, kind, detail)
  values (p_order, 'build_started', jsonb_build_object('build', v_id, 'kind', p_kind, 'by', p_by, 'purpose', v_purpose,
    'rounds', to_jsonb(v_rounds)) || case when p_kind = 'mockup' then jsonb_build_object('draft', p_draft) else '{}'::jsonb end
    || case when v_head then jsonb_build_object('head_start', true) else '{}'::jsonb end);
  return query select 'started'::text, v_id;
end $$;
