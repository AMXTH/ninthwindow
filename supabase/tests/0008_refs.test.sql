begin;
select plan(17);

-- orders carry the client's answers (including answers.ref_links)
insert into drafts(id, resume_hash, answers, uploads, expires_at) values
  ('00000000-0000-0000-0000-0000000008d1', 'h8d1',
   '{"purpose":"Plants","ref_links":[{"url":"https://example.com/a","note":"this look"}]}',
   '[{"path":"drafts/00000000-0000-0000-0000-0000000008d1/0.jpg"}]', now() + interval '1 day');
create temp table r1 as select * from create_order_from_checkout('evt_81', 'cs_81', '00000000-0000-0000-0000-0000000008d1',
  'starter', 'founding', 1500, 4900, 3400, 'a@b.co', 'Ann', 'hash81', 'cus_1', 'pi_fee_81', 'pm_1');
select is((select outcome from r1), 'created', 'order created');
select is((select answers->>'purpose' from orders where stripe_session_id = 'cs_81'), 'Plants', 'answers copied to the order');
select is((select answers->'ref_links'->0->>'url' from orders where stripe_session_id = 'cs_81'), 'https://example.com/a',
  'link references copied to the order');
select is((select uploads->0->>'path' from orders where stripe_session_id = 'cs_81'),
  'drafts/00000000-0000-0000-0000-0000000008d1/0.jpg', 'uploads still copied');
select is((select count(*)::int from drafts where id = '00000000-0000-0000-0000-0000000008d1'), 0, 'draft still deleted');
select is((select outcome from create_order_from_checkout('evt_82', 'cs_81', '00000000-0000-0000-0000-0000000008d1',
  'starter', 'founding', 1500, 4900, 3400, 'a@b.co', 'Ann', 'hash81', 'cus_1', 'pi_fee_81', 'pm_1')), 'existing',
  'retry is still existing');

-- remove_upload: only a path that is in that draft's uploads and under drafts/<id>/
insert into drafts(id, resume_hash, uploads, expires_at) values
  ('00000000-0000-0000-0000-0000000008d2', 'h8d2',
   '[{"path":"drafts/00000000-0000-0000-0000-0000000008d2/0.jpg"},{"path":"drafts/00000000-0000-0000-0000-0000000008d2/1.jpg"},{"path":"drafts/00000000-0000-0000-0000-0000000008d3/9.jpg"}]',
   now() + interval '1 day'),
  ('00000000-0000-0000-0000-0000000008d3', 'h8d3', '[{"path":"drafts/00000000-0000-0000-0000-0000000008d3/0.jpg"}]', now() + interval '1 day');

select is(remove_upload('00000000-0000-0000-0000-0000000008d2', 'drafts/00000000-0000-0000-0000-0000000008d2/0.jpg'), true,
  'removes a path in the draft');
select is((select uploads from drafts where id = '00000000-0000-0000-0000-0000000008d2'),
  '[{"path":"drafts/00000000-0000-0000-0000-0000000008d2/1.jpg"},{"path":"drafts/00000000-0000-0000-0000-0000000008d3/9.jpg"}]'::jsonb,
  'only that path is gone, order kept');
select is(remove_upload('00000000-0000-0000-0000-0000000008d2', 'drafts/00000000-0000-0000-0000-0000000008d2/0.jpg'), false,
  'a second remove finds nothing');
select is(remove_upload('00000000-0000-0000-0000-0000000008d2', 'drafts/00000000-0000-0000-0000-0000000008d3/9.jpg'), false,
  'a path outside drafts/<id>/ is never removed, even when listed');
select is(remove_upload('00000000-0000-0000-0000-0000000008d2', 'drafts/00000000-0000-0000-0000-0000000008d3/0.jpg'), false,
  'another draft''s path is refused');
select is((select jsonb_array_length(uploads) from drafts where id = '00000000-0000-0000-0000-0000000008d3'), 1, 'other draft untouched');
select is(remove_upload('00000000-0000-0000-0000-00000000dead', 'drafts/00000000-0000-0000-0000-00000000dead/0.jpg'), false,
  'unknown draft is false');
-- freed slot: the cap counts what is left
select is(array_length(claim_upload_slots('00000000-0000-0000-0000-0000000008d2', 8), 1), 8, 'removed photo frees a slot');

select ok(not has_function_privilege('anon', 'remove_upload(uuid,text)', 'execute'), 'anon may not remove uploads');
select ok(not has_function_privilege('authenticated', 'remove_upload(uuid,text)', 'execute'), 'authenticated may not remove uploads');
select ok(has_function_privilege('service_role', 'remove_upload(uuid,text)', 'execute'), 'service_role may remove uploads');

select * from finish();
rollback;
