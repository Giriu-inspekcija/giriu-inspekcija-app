-- GI Video v2: films up to 3 min, up to 300 subtitles and an optional picture shape.
-- Additive only: every existing version still satisfies the new rule,
-- no rows or other tables change. Cutaways live inside clips[] entries.
alter table public.gi_video_versions drop constraint gi_video_recipe_shape;
alter table public.gi_video_versions add constraint gi_video_recipe_shape check (
  jsonb_typeof(recipe) = 'object'
  and octet_length(recipe::text) <= 98304
  and recipe ?& array['schema','project','revision','clips','title','brief','day','length','mode','captions','posts']
  and recipe - array['schema','project','revision','clips','title','brief','day','length','mode','captions','posts','aspect'] = '{}'::jsonb
  and recipe->'schema' = '1'::jsonb
  and jsonb_typeof(recipe->'clips') = 'array'
  and jsonb_array_length(recipe->'clips') between 1 and 24
  and jsonb_typeof(recipe->'captions') = 'array'
  and jsonb_array_length(recipe->'captions') <= 300
  and jsonb_typeof(recipe->'posts') = 'object'
  and (recipe->'posts') - array['facebook','instagram','tiktok','story'] = '{}'::jsonb
  and jsonb_typeof(recipe->'project') = 'string'
  and (recipe->>'project') ~ '^[0-9a-f]{8}$'
  and recipe->'mode' in ('"full"'::jsonb,'"light"'::jsonb)
  and recipe->'length' in ('15'::jsonb,'30'::jsonb,'60'::jsonb,'90'::jsonb,'180'::jsonb)
  and (not recipe ? 'aspect' or recipe->'aspect' in ('"9:16"'::jsonb,'"4:5"'::jsonb,'"1:1"'::jsonb,'"16:9"'::jsonb))
  and jsonb_typeof(recipe->'title') = 'string' and length(recipe->>'title') <= 60
  and jsonb_typeof(recipe->'brief') = 'string' and length(recipe->>'brief') <= 1600
);
