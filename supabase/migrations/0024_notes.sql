-- Plan 3a-2 Task 6: the client's notes panel in the database. Notes keys (one per device, up to 3 per order), pairing
-- codes (10 minutes, single use), round submission with its limits, the owner's rulings on notes, and rounds left.
-- Codes and keys are stored as hashes only: the function layer hashes, SQL never sees a plain code or key. Every
-- mutation locks the order row (`for update`) and writes order_events (never a note's text), as 0021 and 0023 do.

-- Photos attached to notes: private, no storage policies (service role and signed URLs only, like `briefs`).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('note-photos', 'note-photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false;

-- One row per paired device. last_check: the panel's latest `check` answer (client-notes compares Send against it).
create table public.notes_keys (
  id bigserial primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  last_check jsonb
);
create index notes_keys_order on public.notes_keys (order_id) where revoked_at is null;
alter table public.notes_keys enable row level security;
revoke all on public.notes_keys from anon, authenticated;
revoke all on sequence public.notes_keys_id_seq from anon, authenticated;

create table public.pair_codes (
  code_hash text primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);
alter table public.pair_codes enable row level security;
revoke all on public.pair_codes from anon, authenticated;

-- One row per line of a round. kind: a change or a question; tag: for the later "learning from rounds" (never client
-- details); flagged/flag_reason: the check's "May be outside a revision"; ruling/ruling_reason: the owner's call on it.
-- photo_path: an object in `note-photos`, always under '<order id>/'.
create table public.notes (
  id bigserial primary key,
  round_id bigint not null references public.rounds(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  position int not null,
  text text not null check (length(text) between 1 and 2000),
  kind text not null default 'change' check (kind in ('change', 'question')),
  tag text check (tag in ('style', 'layout', 'wording', 'feature', 'bug', 'praise', 'complaint', 'other')),
  flagged boolean not null default false,
  flag_reason text,
  ruling text check (ruling in ('struck', 'let_through')),
  ruling_reason text,
  photo_path text,
  unique (round_id, position)
);
create index notes_order on public.notes (order_id);
alter table public.notes enable row level security;
-- no policies on the three tables: only service_role reads or writes them.
revoke all on public.notes from anon, authenticated;
revoke all on sequence public.notes_id_seq from anon, authenticated;

-- Rounds left for an order: lifetime (rounds_max − counted rounds) or, with rounds_per_day, per ET day
-- (rounds_per_day − counted rounds sent today, America/New_York). open is false with a reason, first match wins:
-- 'ended' (complete), 'not_delivered' (any other stage, or unknown), 'closing' (closing_at or handover ready),
-- 'ended' (the plan's end has passed; while the clock is paused, its end is measured at the pause), 'none_left'.
create function public.rounds_left(p_order uuid) returns table("left" int, per_day boolean, open boolean, reason text)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
  v_used int;
  v_left int;
  v_per_day boolean;
  v_reason text;
begin
  select * into o from orders where id = p_order;
  if not found then
    return query select 0, false, false, 'not_delivered'::text; return;
  end if;
  v_per_day := o.rounds_per_day is not null;
  if v_per_day then
    select count(*) into v_used from rounds r where r.order_id = p_order and r.counted
      and (r.sent_at at time zone 'America/New_York')::date = (now() at time zone 'America/New_York')::date;
    v_left := greatest(o.rounds_per_day - v_used, 0);
  else
    select count(*) into v_used from rounds r where r.order_id = p_order and r.counted;
    v_left := greatest(coalesce(o.rounds_max, 0) - v_used, 0);
  end if;
  v_reason := case
    when o.stage = 'complete' then 'ended'
    when o.stage <> 'delivered' then 'not_delivered'
    when o.closing_at is not null or o.handover_ready_at is not null then 'closing'
    when o.plan_ends_at is not null and o.plan_ends_at <= coalesce(o.paused_at, now()) then 'ended'
    when v_left = 0 then 'none_left'
  end;
  return query select v_left, v_per_day, v_reason is null, v_reason;
end $$;

-- A fresh pairing code (hash) for the order page's Connect my app: valid 10 minutes, single use. 'wrong_stage' unless
-- the order is delivered and not closing. A dead code (used or expired) with the same hash is replaced; a live one
-- with the same hash raises unique_violation (the caller mints another).
create function public.mint_pair_code(p_order uuid, p_code_hash text) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.stage <> 'delivered' or o.closing_at is not null or o.handover_ready_at is not null then
    return 'wrong_stage';
  end if;
  delete from pair_codes where expires_at < now() - interval '1 day';
  insert into pair_codes(code_hash, order_id, expires_at) values (p_code_hash, p_order, now() + interval '10 minutes')
  on conflict (code_hash) do update set order_id = excluded.order_id, expires_at = excluded.expires_at, used_at = null
    where pair_codes.used_at is not null or pair_codes.expires_at <= now();
  if not found then
    raise exception 'pair code in use' using errcode = '23505';
  end if;
  return 'ok';
end $$;

-- Trades a code (hash) for a device's notes key (hash). ('ok', order) | ('bad_code' | 'used' | 'expired', null).
-- Marks the code used; with 3 keys already active, the oldest is revoked so at most 3 stay active. The order is checked
-- again under its lock: unless it is still delivered and not closing (no closing_at, no handover ready), the code is
-- 'expired' and no key is made (a code minted just before Close job cannot connect a device after it).
create function public.redeem_pair_code(p_code_hash text, p_key_hash text) returns table(outcome text, order_id uuid)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_order uuid;
  v_o orders%rowtype;
  v_used timestamptz;
  v_expires timestamptz;
  v_revoked int;
begin
  select pc.order_id into v_order from pair_codes pc where pc.code_hash = p_code_hash;
  if v_order is null then return query select 'bad_code'::text, null::uuid; return; end if;
  select o.* into v_o from orders o where o.id = v_order for update;
  select pc.used_at, pc.expires_at into v_used, v_expires from pair_codes pc
  where pc.code_hash = p_code_hash and pc.order_id = v_order for update;
  if not found then return query select 'bad_code'::text, null::uuid; return; end if;
  if v_used is not null then return query select 'used'::text, null::uuid; return; end if;
  if v_expires <= now() or v_o.stage <> 'delivered' or v_o.closing_at is not null or v_o.handover_ready_at is not null then
    return query select 'expired'::text, null::uuid; return;
  end if;

  update pair_codes pc set used_at = now() where pc.code_hash = p_code_hash;
  update notes_keys k set revoked_at = now()
  where k.id in (select x.id from notes_keys x where x.order_id = v_order and x.revoked_at is null
                 order by x.created_at desc, x.id desc offset 2);
  get diagnostics v_revoked = row_count;
  insert into notes_keys(order_id, key_hash) values (v_order, p_key_hash);
  insert into order_events(order_id, kind, detail) values (v_order, 'notes_key_paired', jsonb_build_object('revoked', v_revoked));
  return query select 'ok'::text, v_order;
end $$;

-- The order behind an active notes key, with its rounds left; touches last_used_at. No row for a revoked or unknown key.
create function public.key_order(p_key_hash text)
returns table(order_id uuid, slug text, plan text, stage text, closing_at timestamptz, plan_ends_at timestamptz,
  paused_at timestamptz, rounds_left int, per_day boolean, open boolean, reason text)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_order uuid;
begin
  update notes_keys k set last_used_at = now() where k.key_hash = p_key_hash and k.revoked_at is null
  returning k.order_id into v_order;
  if v_order is null then return; end if;
  return query
    select o.id, o.app_slug, o.plan, o.stage, o.closing_at, o.plan_ends_at, o.paused_at, l.l_left, l.l_per_day, l.l_open, l.l_reason
    from orders o cross join lateral rounds_left(o.id) as l(l_left, l_per_day, l_open, l_reason) where o.id = v_order;
end $$;

-- Saves the panel's latest check answer on an active key. False for a revoked or unknown key. A check answer is a list
-- of at most 25 lines (a round's limit): anything else raises invalid_parameter_value (22023) and nothing is saved.
create function public.save_last_check(p_key_hash text, p_items jsonb) returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'bad_check_items' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 25 then
    raise exception 'bad_check_items' using errcode = '22023';
  end if;
  update notes_keys set last_check = p_items where key_hash = p_key_hash and revoked_at is null;
  return found;
end $$;

-- One send from the notes panel is one round. Items: [{text, kind, tag, flagged, flag_reason, photo_path?}].
-- ('sent', round, number) | ('closed' | 'none_left' | 'too_many' | 'bad', null, null):
--   bad: unknown or revoked key; not a list; no lines; a line without text, over 2,000 characters, with an unknown
--        kind or tag, a non-boolean flagged, or a photo outside '<order id>/'; raw words over 24,000 characters.
--   closed: rounds_left is not open for any reason but none_left (closing, handover ready, plan ended, not delivered).
--   too_many: over 25 lines or over 5 photos.
-- The round is queued, counted and due 24 hours after it was sent; plan_clock pauses the plan's clock.
-- Blank checks trim only space, tab, CR and LF (btrim(x, E' \t\r\n')), as the TypeScript fake does.
create function public.submit_round(p_key_hash text, p_items jsonb, p_raw text)
returns table(outcome text, round_id bigint, number int)
language plpgsql security invoker set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  v_order uuid;
  v_open boolean;
  v_reason text;
  v_n int;
  v_photos int;
  v_flagged int;
  v_id bigint;
  v_num int;
begin
  select k.order_id into v_order from notes_keys k where k.key_hash = p_key_hash and k.revoked_at is null;
  if v_order is null then return query select 'bad'::text, null::bigint, null::int; return; end if;
  perform 1 from orders o where o.id = v_order for update;
  -- re-check under the lock: a revoke may have landed meanwhile
  if not exists (select 1 from notes_keys k where k.key_hash = p_key_hash and k.revoked_at is null) then
    return query select 'bad'::text, null::bigint, null::int; return;
  end if;

  select l.l_open, l.l_reason into v_open, v_reason from rounds_left(v_order) as l(l_left, l_per_day, l_open, l_reason);
  if not v_open then
    return query select (case when v_reason = 'none_left' then 'none_left' else 'closed' end)::text, null::bigint, null::int;
    return;
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    return query select 'bad'::text, null::bigint, null::int; return;
  end if;
  v_n := jsonb_array_length(p_items);
  if v_n = 0 or length(p_raw) > 24000 then return query select 'bad'::text, null::bigint, null::int; return; end if;
  select count(*) filter (where jsonb_typeof(e->'photo_path') = 'string' and e->>'photo_path' <> ''),
         count(*) filter (where e->'flagged' = 'true'::jsonb)
  into v_photos, v_flagged from jsonb_array_elements(p_items) e;
  if v_n > 25 or v_photos > 5 then return query select 'too_many'::text, null::bigint, null::int; return; end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) is distinct from 'object'
       or jsonb_typeof(e->'text') is distinct from 'string'
       or length(e->>'text') not between 1 and 2000
       or coalesce(e->>'kind', '') not in ('change', 'question')
       or (e->>'tag' is not null and e->>'tag' not in ('style', 'layout', 'wording', 'feature', 'bug', 'praise', 'complaint', 'other'))
       or coalesce(jsonb_typeof(e->'flagged'), 'null') not in ('boolean', 'null')
       or coalesce(jsonb_typeof(e->'flag_reason'), 'null') not in ('string', 'null')
       or coalesce(jsonb_typeof(e->'photo_path'), 'null') not in ('string', 'null')
       or (coalesce(e->>'photo_path', '') <> '' and e->>'photo_path' not like v_order::text || '/%')
  ) then
    return query select 'bad'::text, null::bigint, null::int; return;
  end if;

  select coalesce(max(r.number), 0) + 1 into v_num from rounds r where r.order_id = v_order;
  insert into rounds(order_id, number, status, sent_at, due_at, counted, raw_words)
  values (v_order, v_num, 'queued', now(), now() + interval '24 hours', true,
          case when btrim(coalesce(p_raw, ''), E' \t\r\n') = '' then null else p_raw end)
  returning id into v_id;
  insert into notes(round_id, order_id, position, text, kind, tag, flagged, flag_reason, photo_path)
  select v_id, v_order, e.ord::int, e.v->>'text', e.v->>'kind', e.v->>'tag', coalesce(e.v->'flagged' = 'true'::jsonb, false),
         nullif(btrim(coalesce(e.v->>'flag_reason', ''), E' \t\r\n'), ''), nullif(e.v->>'photo_path', '')
  from jsonb_array_elements(p_items) with ordinality as e(v, ord);
  perform plan_clock(v_order);
  insert into order_events(order_id, kind, detail)
  values (v_order, 'round_sent', jsonb_build_object('round', v_id, 'number', v_num, 'notes', v_n, 'flagged', v_flagged,
    'photos', v_photos));
  return query select 'sent'::text, v_id, v_num;
end $$;

-- The owner's ruling on a note: 'struck' or 'let_through' (null clears it), with an optional reason (blank -> null;
-- trimmed of space, tab, CR and LF).
-- 'ok' | 'not_found'. When every note of a queued round is struck, the round is returned and not counted (the client
-- gets it back, spec §8), and plan_clock runs.
create function public.rule_note(p_note bigint, p_ruling text, p_reason text) returns text
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_order uuid;
  v_round bigint;
  v_status text;
  v_number int;
begin
  select n.order_id into v_order from notes n where n.id = p_note;
  if v_order is null then return 'not_found'; end if;
  perform 1 from orders where id = v_order for update;
  update notes set ruling = p_ruling, ruling_reason = nullif(btrim(coalesce(p_reason, ''), E' \t\r\n'), '')
  where id = p_note returning round_id into v_round;
  if v_round is null then return 'not_found'; end if;
  insert into order_events(order_id, kind, detail)
  values (v_order, 'note_ruled', jsonb_build_object('note', p_note, 'round', v_round, 'ruling', p_ruling));

  select r.status, r.number into v_status, v_number from rounds r where r.id = v_round for update;
  if v_status = 'queued' and not exists (select 1 from notes x where x.round_id = v_round and x.ruling is distinct from 'struck') then
    update rounds set status = 'returned', counted = false where id = v_round;
    perform plan_clock(v_order);
    insert into order_events(order_id, kind, detail)
    values (v_order, 'round_returned', jsonb_build_object('round', v_round, 'number', v_number));
  end if;
  return 'ok';
end $$;

-- The owner's Revoke app keys: every active key of the order is revoked. Returns how many.
create function public.revoke_notes_keys(p_order uuid) returns int
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v int;
begin
  perform 1 from orders where id = p_order for update;
  update notes_keys set revoked_at = now() where order_id = p_order and revoked_at is null;
  get diagnostics v = row_count;
  if v > 0 then
    insert into order_events(order_id, kind, detail) values (p_order, 'notes_keys_revoked', jsonb_build_object('count', v));
  end if;
  return v;
end $$;

revoke all on function public.rounds_left(uuid), public.mint_pair_code(uuid, text), public.redeem_pair_code(text, text),
  public.key_order(text), public.save_last_check(text, jsonb), public.submit_round(text, jsonb, text),
  public.rule_note(bigint, text, text), public.revoke_notes_keys(uuid) from public, anon, authenticated;
grant execute on function public.rounds_left(uuid), public.mint_pair_code(uuid, text), public.redeem_pair_code(text, text),
  public.key_order(text), public.save_last_check(text, jsonb), public.submit_round(text, jsonb, text),
  public.rule_note(bigint, text, text), public.revoke_notes_keys(uuid) to service_role;
