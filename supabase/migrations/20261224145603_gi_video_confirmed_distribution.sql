-- Only a separate, explicit network approval can be dispatched. Earlier drafts stay inert.
alter table public.gi_video_outbox
 add column confirmed_sha text check(confirmed_sha ~ '^[0-9a-f]{64}$'),
 add column youtube_title text check(char_length(youtube_title) between 1 and 100),
 add column made_for_kids boolean,
 add column claimed_at timestamptz,
 add column ticket_hash text unique check(ticket_hash ~ '^[0-9a-f]{64}$'),
 add column expires_at timestamptz;

-- An operator with DB access can claim exactly once. No user or app role can mint a link.
create function public.gi_video_claim()
returns table(job_id uuid,channel_name text,post_text text,video_title text,for_kids boolean,
 media_ticket text, expected_bytes bigint, digest_sha text, clock_utc timestamptz)
language sql volatile security invoker set search_path='' as $$
 with eligible as materialized (
  select o.id,a.bytes,encode(extensions.gen_random_bytes(32),'hex') as ticket
  from public.gi_video_outbox o join public.gi_video_runs r on o.run_id=r.id
  join public.gi_video_assets a on a.run_id=r.id and a.slot='master'
  where not r.demo and r.owner_id is not null and r.recipe->>'quality'='full'
   and o.status='approved' and o.claimed_at is null and o.confirmed_sha=a.sha and a.drive_id is not null
   and (o.channel<>'youtube' or (o.youtube_title is not null and o.made_for_kids is not null))
   and exists(select from public.gi_video_config c where c.id and c.metricool_ready)
   and not exists(select from public.gi_video_assets d join public.gi_video_runs dr on d.run_id=dr.id where dr.demo and d.sha=a.sha)
   and exists(select from public.gi_video_assets p where p.run_id=r.id and p.slot='preview' and p.drive_id is not null)
   and not exists(select from public.gi_video_assets u where u.run_id=r.id and u.drive_id is null)
  order by o.approved_at,o.id limit 1 for update of o skip locked
 ),claimed as (
  update public.gi_video_outbox o set status='sending',claimed_at=now(),
    ticket_hash=encode(sha256(convert_to(e.ticket,'UTF8')),'hex'),expires_at=now()+interval '6 hours'
  from eligible e where o.id=e.id and o.status='approved'
  returning o.id,o.channel,o.caption,o.youtube_title,o.made_for_kids,e.ticket,e.bytes,o.confirmed_sha
 )
 select *,now() from claimed
$$;
revoke all on function public.gi_video_claim() from public,anon,authenticated,service_role;
