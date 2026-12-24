-- Separate public-map intake. No writes into demo incidents or case files.
create table public.gi_map_reports(
 id uuid primary key,
 created_at timestamptz not null default now(),
 latitude double precision not null check(latitude between 53 and 57),
 longitude double precision not null check(longitude between 20 and 27),
 description text not null check(char_length(btrim(description)) between 1 and 2000),
 email text check(char_length(email) between 3 and 254),
 permit text check(permit ~ '^[0-9]{4,15}$'),
 photo_count smallint not null default 0 check(photo_count between 0 and 10),
 state text not null default 'new' check(state in ('new','review','done'))
);
create index gi_map_reports_date on public.gi_map_reports(created_at desc,id);
create index gi_map_reports_state on public.gi_map_reports(state,created_at desc);
alter table public.gi_map_reports enable row level security;
revoke all on public.gi_map_reports from public,anon,authenticated;
grant select,update(state) on public.gi_map_reports to authenticated;
grant select,insert,delete on public.gi_map_reports to service_role;
create policy gi_map_inbox on public.gi_map_reports for select to authenticated using ((select private.gi_role()) in ('admin','coordinator'));
create policy gi_map_review on public.gi_map_reports for update to authenticated using ((select private.gi_role()) in ('admin','coordinator')) with check ((select private.gi_role()) in ('admin','coordinator'));
create policy gi_map_photos on storage.objects for select to authenticated using
(bucket_id='gi-map-private' and (select private.gi_role()) in ('admin','coordinator') and exists(select 1 from public.gi_map_reports r where r.id::text=split_part(name,'/',1)));
create table private.gi_map_limits (key text primary key, at_hour timestamptz not null, n int not null);
alter table private.gi_map_limits enable row level security;
revoke all on private.gi_map_limits from public,anon,authenticated;
create function public.gi_map_limit(p_tag text) returns boolean language plpgsql security definer set search_path='' as $$
declare h timestamptz:=date_trunc('hour',now()); a int;
begin
 delete from private.gi_map_limits where at_hour<h;
 insert into private.gi_map_limits as x values ('all',h,1) on conflict(key) do update set n=x.n+1 returning n into a;
 if a>180 then return false;end if;
 insert into private.gi_map_limits as x values (p_tag,h,1) on conflict(key) do update set n=x.n+1 returning n into a;
 return a<=18;
end $$;
revoke all on function public.gi_map_limit(text) from public,anon,authenticated;
grant execute on function public.gi_map_limit(text) to service_role;