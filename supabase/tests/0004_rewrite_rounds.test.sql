-- Card updates (0012): at most 10 claims per draft, given back on release.
begin;
select plan(9);
insert into drafts(resume_hash, answers, expires_at) values ('rr1', '{}', now() + interval '1 day');
select is((select array_agg(claim_rewrite_round('rr1')) from generate_series(1, 10)), array[1,2,3,4,5,6,7,8,9,10],
  'claims 1 to 10 -> 1..10');
select is(claim_rewrite_round('rr1'), null, '11th claim refused (cap 10)');
select is((select rewrite_rounds from drafts where resume_hash='rr1'), 10, 'counter stays at 10');
select is(release_rewrite_round('rr1'), 9, 'release gives an update back');
select is(claim_rewrite_round('rr1'), 10, 'claim works again after release');
select is(claim_rewrite_round('rr1'), null, 'and is refused again at 10');
select is(claim_rewrite_round('nope'), null, 'unknown draft -> null');
select is(release_rewrite_round('nope'), null, 'release on an unknown draft -> null');
set local role anon;
select throws_ok($$select claim_rewrite_round('rr1')$$, '42501', null, 'anon cannot claim');
reset role;
select * from finish();
rollback;
