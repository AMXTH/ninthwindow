-- Briefs with robot-made mockups (plan 2026-12-16-brief-mockups). This file grows over several tasks; each task adds its
-- own section below.
--
-- Task M1: the draft writes a deck for the designed pages.
-- brief_drafts.deck (jsonb, null on drafts made before): the brief cut into short pieces for the designed PDF (headline,
-- pitch, why, success, goals, notNow, failure, steps, screens); the shape and limits are checked in briefDraft.ts
-- (checkDeck), the database only requires a JSON object.
-- finish_brief_draft(..., p_deck): as 0032, and stores the deck (default null, so a call with the 0032 arguments still works).

alter table public.brief_drafts
  add column deck jsonb check (deck is null or jsonb_typeof(deck) = 'object');

drop function public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb);
create function public.finish_brief_draft(p_id bigint, p_ok boolean, p_brief text, p_plan text, p_fit text, p_fit_note text,
  p_title text, p_model text, p_error text, p_estimate_hours int default null, p_suggestions jsonb default null,
  p_deck jsonb default null) returns text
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
      suggestions = p_suggestions, deck = p_deck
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

revoke all on function
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.finish_brief_draft(bigint, boolean, text, text, text, text, text, text, text, int, jsonb, jsonb)
  to service_role;
