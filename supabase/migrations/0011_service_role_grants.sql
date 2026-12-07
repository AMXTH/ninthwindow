-- The edge functions reach the database as service_role, and every function in 0001-0010 runs with the caller's
-- rights (none is security definer), so service_role needs ordinary table and sequence privileges. Older Supabase
-- projects (and the local stack CI uses) grant those by default; projects created since do not, and the first live
-- deploy failed with a 500 on draft-save (hit_rate: no insert on rate_hits). State the grants explicitly.
-- anon and authenticated stay locked out (0001, checked by tests/0009_security).
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update on all sequences in schema public to service_role;
-- Tables and sequences that later migrations create get the same, without restating it each time.
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select, update on sequences to service_role;
