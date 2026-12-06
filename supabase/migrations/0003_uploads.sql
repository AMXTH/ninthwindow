-- Server-side limits on reference uploads: 10 MB, JPEG only (clients re-encode to JPEG).
update storage.buckets set file_size_limit = 10485760, allowed_mime_types = array['image/jpeg'] where id = 'uploads';

-- Atomically claims upload slots for a draft: locks the row, enforces the 10-file cap, numbers
-- files after the highest index already issued, appends the paths to drafts.uploads and returns them.
-- Returns null when existing + p_count would exceed 10.
create function public.claim_upload_slots(p_draft uuid, p_count int) returns text[]
language plpgsql set search_path = public as $$
declare
  d drafts%rowtype;
  nxt int;
  paths text[] := '{}';
  i int;
begin
  if p_count < 1 or p_count > 10 then return null; end if;
  select * into d from drafts where id = p_draft for update;
  if not found then return null; end if;
  if jsonb_typeof(d.uploads) is distinct from 'array' then d.uploads := '[]'::jsonb; end if;
  if jsonb_array_length(d.uploads) + p_count > 10 then return null; end if;
  select coalesce(max(((regexp_match(e->>'path', '/(\d+)\.jpg$'))[1])::int) + 1, 0) into nxt
    from jsonb_array_elements(d.uploads) e;
  for i in 0 .. p_count - 1 loop
    paths := paths || ('drafts/' || p_draft || '/' || (nxt + i) || '.jpg');
  end loop;
  update drafts set uploads = d.uploads || (select jsonb_agg(jsonb_build_object('path', p)) from unnest(paths) p),
    updated_at = now() where id = p_draft;
  return paths;
end $$;
revoke all on function public.claim_upload_slots(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_upload_slots(uuid, int) to service_role;
