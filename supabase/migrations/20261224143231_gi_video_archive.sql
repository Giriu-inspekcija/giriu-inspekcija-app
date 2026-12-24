-- No drive credentials, upload URLs or mutable approval states in client tables.
create table public.gi_video_config (
  id boolean primary key default true check(id),
  root text check(root ~ '^[A-Za-z0-9_-]{10,100}$'),
  worker_email text, metricool_ready boolean default false
);
insert into public.gi_video_config(id) values(true);
create table public.gi_video_runs (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid references auth.users(id) on delete cascade,
 demo boolean not null default false,
 title text not null check(length(title) between 1 and 150),
 folder text, recipe jsonb not null default '{}' check(octet_length(recipe::text)<120000),
 created_at timestamptz not null default now(),
 check(demo or owner_id is not null)
);
create index gi_video_runs_owner on public.gi_video_runs(owner_id,created_at desc);
create table public.gi_video_assets (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null references public.gi_video_runs(id) on delete cascade,
 slot text not null check(slot ~ '^(source([0-9]|1[0-9]|2[0-3])|master|preview|recipe|srt)$'),
 filename text not null check(length(filename) between 1 and 210),
 bytes bigint not null check(bytes between 1 and 21474836480),
 sha text not null check(sha ~ '^[a-f0-9]{64}$'),
 drive_id text, upload_url text, unique(run_id,slot)
);
create table public.gi_video_outbox (
 id uuid primary key default gen_random_uuid(),
 run_id uuid not null references public.gi_video_runs(id) on delete cascade,
 channel text not null check(channel in ('facebook','instagram','tiktok','youtube')),
 caption text not null check(length(caption) between 1 and 2200),
 approved_at timestamptz not null default now(),
 status text not null default 'approved' check(status in ('approved','sending','scheduled','published','error','unknown','cancelled')),
 external_id text, result_url text,
 unique(run_id,channel)
);
alter table public.gi_video_config enable row level security;
alter table public.gi_video_runs enable row level security;
alter table public.gi_video_assets enable row level security;
alter table public.gi_video_outbox enable row level security;
revoke all on public.gi_video_config,public.gi_video_assets,public.gi_video_runs,public.gi_video_outbox from public,anon,authenticated;
grant select,insert,update,delete on public.gi_video_config,public.gi_video_assets,public.gi_video_runs,public.gi_video_outbox to service_role;
