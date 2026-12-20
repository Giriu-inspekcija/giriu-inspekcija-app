-- Isolated synthetic identities only. Always roll back.
begin;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at,raw_user_meta_data)
select id,'authenticated','authenticated','gi-video-'||id||'@example.invalid',now(),now(),now(),'{"full_name":"Video Test"}'
from (values ('009b67c1-1b11-4726-901e-bf28c4c67b11'::uuid),('009b67c1-1b11-4726-901e-bf28c4c67b12'::uuid),('009b67c1-1b11-4726-901e-bf28c4c67b13'::uuid)) t(id);
update public.gi_profiles set registration_state='active',
  role=case right(id::text,1) when '1' then 'admin' when '2' then 'coordinator' else 'volunteer' end
where id::text like '009b67c1-1b11-4726-901e-bf28c4c67b1_' and id in (
 '009b67c1-1b11-4726-901e-bf28c4c67b11','009b67c1-1b11-4726-901e-bf28c4c67b12','009b67c1-1b11-4726-901e-bf28c4c67b13');
set local role authenticated;
do $$
declare
  sample jsonb := '{"schema":1,"project":"1234abcd","revision":0,"clips":[{"name":"A.mov","duration":5,"from":0,"size":150}],"title":"Test","brief":"","day":"","length":30,"mode":"full","captions":[],"posts":{}}';
  n integer;
begin
  perform set_config('request.jwt.claim.sub','009b67c1-1b11-4726-901e-bf28c4c67b11',true);
  if public.gi_video_can_edit() is not true then raise exception 'admin failure';end if;
  insert into public.gi_video_versions(recipe) values(sample);
  if (select count(*) from public.gi_video_versions)<>1 then raise exception 'admin missing own';end if;
  begin
    insert into public.gi_video_versions(recipe) values(sample||'{"blob":"bad"}'::jsonb);
    raise exception 'extra root field accepted';
  exception when check_violation then null;end;
  -- v2: longer films, a picture shape and cutaways inside clips are accepted; unknown shapes are not.
  insert into public.gi_video_versions(recipe) values(sample||'{"length":180,"aspect":"16:9"}'::jsonb
    ||'{"clips":[{"name":"A.mov","duration":5,"from":0,"size":150,"skip":true,"shows":[[1,0,2]]}]}'::jsonb);
  begin
    insert into public.gi_video_versions(recipe) values(sample||'{"aspect":"3:2"}'::jsonb);
    raise exception 'unknown aspect accepted';
  exception when check_violation then null;end;
  begin
    insert into public.gi_video_versions(recipe) values(sample||'{"length":45}'::jsonb);
    raise exception 'unknown length accepted';
  exception when check_violation then null;end;
  delete from public.gi_video_versions where recipe->>'aspect'='16:9';
  perform set_config('request.jwt.claim.sub','009b67c1-1b11-4726-901e-bf28c4c67b12',true);
  if public.gi_video_can_edit() is not true then raise exception 'coordinator failure';end if;
  if exists(select from public.gi_video_versions) then raise exception 'cross-read';end if;
  delete from public.gi_video_versions where owner_id in ('009b67c1-1b11-4726-901e-bf28c4c67b11','009b67c1-1b11-4726-901e-bf28c4c67b12');
  get diagnostics n = row_count;
  if n<>0 then raise exception 'cross-delete';end if;
  begin
    insert into public.gi_video_versions(recipe,owner_id) values(sample,'009b67c1-1b11-4726-901e-bf28c4c67b11');
    raise exception 'owner spoof';
  exception when insufficient_privilege then null;end;
  insert into public.gi_video_versions(recipe) values(sample);
  if (select count(*) from public.gi_video_versions)<>1 then raise exception 'coord missing own';end if;
  begin
    update public.gi_video_versions set recipe=sample where owner_id='009b67c1-1b11-4726-901e-bf28c4c67b12';
    raise exception 'mutable version';
  exception when insufficient_privilege then null;end;
  delete from public.gi_video_versions where owner_id in ('009b67c1-1b11-4726-901e-bf28c4c67b11','009b67c1-1b11-4726-901e-bf28c4c67b12');
  get diagnostics n = row_count;
  if n<>1 then raise exception 'missing own delete';end if;
  perform set_config('request.jwt.claim.sub','009b67c1-1b11-4726-901e-bf28c4c67b13',true);
  if public.gi_video_can_edit() is not false then raise exception 'volunteer access';end if;
  if exists(select from public.gi_video_versions) then raise exception 'volunteer read';end if;
  begin
    insert into public.gi_video_versions(recipe) values(sample);
    raise exception 'volunteer insert';
  exception when insufficient_privilege then null;end;
end $$;
reset role;
select 'owner-only checks passed' as checked;
rollback;
