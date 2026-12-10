-- Plan 3a-2 Task 4: idle sign-out. Minutes without activity before the Floor signs the owner out (after a 30-second
-- "Still there?" warning). A server setting so every device follows it (ruling R5).
alter table public.settings
  add column idle_minutes int not null default 5 check (idle_minutes in (1, 5, 10, 15, 30));
