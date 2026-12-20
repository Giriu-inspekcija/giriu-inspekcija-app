-- Private edit instructions only. No media bucket or public read access.
create table public.gi_video_versions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  recipe jsonb not null,
  constraint gi_video_recipe_shape check (
    jsonb_typeof(recipe) = 'object'
    and octet_length(recipe::text) <= 98304
    and recipe ?& array['schema','project','revision','clips','title','brief','day','length','mode','captions','posts']
    and recipe - array['schema','project','revision','clips','title','brief','day','length','mode','captions','posts'] = '{}'::jsonb
    and recipe->'schema' = '1'::jsonb
    and jsonb_typeof(recipe->'clips') = 'array'
    and jsonb_array_length(recipe->'clips') between 1 and 24
    and jsonb_typeof(recipe->'captions') = 'array'
    and jsonb_array_length(recipe->'captions') <= 120
    and jsonb_typeof(recipe->'posts') = 'object'
    and (recipe->'posts') - array['facebook','instagram','tiktok','story'] = '{}'::jsonb
    and jsonb_typeof(recipe->'project') = 'string'
    and (recipe->>'project') ~ '^[0-9a-f]{8}$'
    and recipe->'mode' in ('"full"'::jsonb,'"light"'::jsonb)
    and recipe->'length' in ('15'::jsonb,'30'::jsonb,'60'::jsonb)
    and jsonb_typeof(recipe->'title') = 'string' and length(recipe->>'title') <= 60
    and jsonb_typeof(recipe->'brief') = 'string' and length(recipe->>'brief') <= 1600
  )
);
create index gi_video_versions_by_owner on public.gi_video_versions(owner_id,created_at desc,id desc);
alter table public.gi_video_versions enable row level security;
revoke all on public.gi_video_versions from public, anon, authenticated, service_role;
grant select, delete on public.gi_video_versions to authenticated;
grant insert(recipe, owner_id) on public.gi_video_versions to authenticated;
-- owner_id is also sent by the tab, so a change of login cannot save to a new account.
create policy gi_video_owner on public.gi_video_versions for all to authenticated
using (
  owner_id=(select auth.uid())
  and (select private.gi_role()) in ('admin','coordinator')
  and (select private.gi_access_session_ok())
  and not (select private.gi_is_system_account(auth.uid()))
);
comment on table public.gi_video_versions is 'Individual staff edit versions. A draft can never authorize publishing.';
