-- 0040 (task M1): brief_drafts.deck, finish_brief_draft(..., p_deck)
begin;
select plan(11);

insert into orders(id, token_hash, plan, stage, payment_state) values
  ('00000000-0000-0000-0000-0000000040e1', 'h40e1', 'basic', 'submitted', 'fee_paid'),
  ('00000000-0000-0000-0000-0000000040e2', 'h40e2', 'basic', 'submitted', 'fee_paid');

-- the column
select is((select (data_type, is_nullable)::text from information_schema.columns
  where table_schema = 'public' and table_name = 'brief_drafts' and column_name = 'deck'), '(jsonb,YES)', 'brief_drafts.deck is nullable jsonb');

-- a draft made without a deck keeps deck null (the 0032 arguments still work)
create temp table q1 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000040e1', null);
select is(claim_brief_draft((select draft_id from q1)), true, 'claimed (no deck)');
select is(finish_brief_draft((select draft_id from q1), true, '# B', '## P', 'fits', '', 'T', 'claude-opus-5-5', null, 7,
  '["**Streaks**: keeps you going", "**Photos**: see it grow"]'), 'alert', 'finished without a deck');
select is((select deck is null from brief_drafts where id = (select draft_id from q1)), true, 'deck stays null when none is given');

-- finish_brief_draft stores the deck
create temp table q2 as select * from queue_brief_draft('00000000-0000-0000-0000-0000000040e2', null);
select is(claim_brief_draft((select draft_id from q2)), true, 'claimed (with a deck)');
select is(finish_brief_draft((select draft_id from q2), true, '# B', '## P', 'fits', '', 'T', 'claude-opus-5-5', null, 7,
  '["**Streaks**: keeps you going", "**Photos**: see it grow"]',
  '{"headline": "Water your plants", "screens": ["Today", "Plants"], "steps": [{"title": "Add", "text": "Add a plant"}]}'),
  'alert', 'finished with a deck');
select is((select deck ->> 'headline' from brief_drafts where id = (select draft_id from q2)), 'Water your plants', 'the deck is stored');
select is((select deck -> 'screens' from brief_drafts where id = (select draft_id from q2)), '["Today", "Plants"]'::jsonb, 'the deck keeps its arrays');

-- the deck must be an object
select throws_ok($$update brief_drafts set deck = '[]'$$, '23514', null, 'a deck must be an object');

-- grants and the one finish_brief_draft
select ok(has_function_privilege('service_role',
    'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'execute')
  and not has_function_privilege('anon', 'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'finish_brief_draft(bigint,boolean,text,text,text,text,text,text,text,int,jsonb,jsonb)', 'execute'),
  'finish_brief_draft: service_role only');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'finish_brief_draft'
  and not p.prosecdef and p.proconfig = array['search_path=public, pg_temp']), 1,
  'one finish_brief_draft, security invoker, search_path public, pg_temp');

select * from finish();
rollback;
