# Supabase

Local DB tests (images must come from docker.io, not public.ecr.aws):

    SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io supabase start \
      -x studio,imgproxy,inbucket,edge-runtime,logflare,vector,realtime,supavisor
    supabase db reset && supabase test db

Note: CLI 3.5 generates `config.jsonc` (not `config.toml`). All tables have RLS with no policies;
only the service role (edge functions) can access them.
