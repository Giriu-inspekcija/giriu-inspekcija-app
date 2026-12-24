-- Map histories. Never alter the original point or the submitted permit.
alter table public.gi_map_reports
  add column site_id uuid,
  add column technical boolean not null default false,
  add column video_ext text check (video_ext in ('mp4','webm')),
  add column video_seconds smallint check (video_seconds between 1 and 31),
  add column video_bytes integer check (video_bytes between 1 and 8000000),
  add constraint gi_video_complete check (num_nonnulls(video_ext,video_seconds,video_bytes) in (0,3));

update public.gi_map_reports set technical=true
where description='[GI techninis bandymas] 10 bandomųjų kortelių. Įvykio nėra, jokių veiksmų nereikia.' and state='done' and photo_count=10 and email is null;
create index gi_map_reports_site_time on public.gi_map_reports(site_id,created_at desc,id);
create index gi_map_anchor_lat on public.gi_map_reports(latitude,longitude) where site_id=id and not technical;

-- The first point stays fixed to avoid chaining along a road.
do $$
declare item record;
begin
 for item in select * from public.gi_map_reports order by created_at,id loop
   update public.gi_map_reports set site_id=case when item.technical then item.id else (
  with nearby as (
    select a.id, coalesce(a.permit,(select min(b.permit) from public.gi_map_reports b where b.site_id=a.id)) as pn,
      sqrt(((a.latitude-item.latitude)*111195)^2 + ((a.longitude-item.longitude)*111195*cos(radians((a.latitude+item.latitude)/2)))^2) as meters
    from public.gi_map_reports a
    where a.site_id=a.id and not a.technical and a.id<>item.id
      and a.latitude between item.latitude-0.003 and item.latitude+0.003
      and a.longitude between item.longitude-0.0051 and item.longitude+0.0051
  ), candidates as (
    select *,coalesce(pn=item.permit,false) as exact_match from nearby
    where (pn=item.permit and meters<=300) or (meters<=60 and (item.permit is null or pn is null))
  )
  select coalesce((select id from candidates where exact_match order by meters,id limit 1),
    (select (array_agg(id))[1] from candidates having count(*)=1),item.id)) end where id=item.id;
 end loop;
end $$;
alter table public.gi_map_reports alter column site_id set not null;
create function private.gi_assign_report_site() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 perform pg_advisory_xact_lock(69881250,31);
 new.site_id:=case when new.technical then new.id else (
  with nearby as (
    select a.id, coalesce(a.permit,(select min(b.permit) from public.gi_map_reports b where b.site_id=a.id)) as pn,
      sqrt(((a.latitude-new.latitude)*111195)^2 + ((a.longitude-new.longitude)*111195*cos(radians((a.latitude+new.latitude)/2)))^2) as meters
    from public.gi_map_reports a
    where a.site_id=a.id and not a.technical and a.id<>new.id
      and a.latitude between new.latitude-0.003 and new.latitude+0.003
      and a.longitude between new.longitude-0.0051 and new.longitude+0.0051
  ), candidates as (
    select *,coalesce(pn=new.permit,false) as exact_match from nearby
    where (pn=new.permit and meters<=300) or (meters<=60 and (new.permit is null or pn is null))
  )
  select coalesce((select id from candidates where exact_match order by meters,id limit 1),
    (select (array_agg(id))[1] from candidates having count(*)=1),new.id)) end;
 return new;
end $$;
revoke all on function private.gi_assign_report_site() from public,anon,authenticated;
create trigger gi_link_map_report before insert on public.gi_map_reports
for each row execute function private.gi_assign_report_site();

create view public.gi_map_sites with (security_invoker=true) as
select site_id, max(latitude) filter(where id=site_id) latitude,
  max(longitude) filter(where id=site_id) longitude, max(permit) permit,
  count(*) total,count(*) filter(where state='new') fresh,
  count(*) filter(where state='review') reviewing, sum(photo_count) photos,
  count(video_ext) videos, max(created_at) latest
from public.gi_map_reports where not technical group by site_id;
revoke all on public.gi_map_sites from public,anon,authenticated;
grant select on public.gi_map_sites to authenticated, service_role;
create policy gi_map_clips on storage.objects for select to authenticated using (
 bucket_id='gi-map-clips' and (select private.gi_role()) in ('admin','coordinator')
 and exists (select 1 from public.gi_map_reports r where r.id::text=split_part(name,'/',1)
 and name=r.id::text||'/clip.'||r.video_ext)
);
