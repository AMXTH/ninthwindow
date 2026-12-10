-- 0022: settings.idle_minutes
begin;
select plan(4);

select is((select idle_minutes from settings where id = 1), 5, 'idle_minutes defaults to 5');
select lives_ok($$update settings set idle_minutes = 30 where id = 1$$, 'idle_minutes 30 accepted');
select throws_ok($$update settings set idle_minutes = 7 where id = 1$$, '23514', null, 'idle_minutes 7 refused');
select throws_ok($$update settings set idle_minutes = null where id = 1$$, '23502', null, 'idle_minutes null refused');

select * from finish();
rollback;
