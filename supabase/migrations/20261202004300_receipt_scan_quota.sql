create schema receipt_scan_private;
revoke all on schema receipt_scan_private from public, anon, authenticated, service_role;

create table receipt_scan_private.reservation_guard (
  singleton boolean primary key default true check (singleton)
);
insert into receipt_scan_private.reservation_guard default values;

create table receipt_scan_private.reservations (
  owner_id uuid not null,
  project_id uuid not null,
  file_hash text collate "C" not null check (file_hash ~ '^[0-9a-f]{64}$'),
  attempt integer not null check (attempt in (0, 1)),
  utc_day date not null,
  primary key (owner_id, project_id, file_hash, attempt)
);
create index receipt_scan_reservations_day_owner_idx
  on receipt_scan_private.reservations (utc_day, owner_id);
revoke all on all tables in schema receipt_scan_private from public, anon, authenticated, service_role;

create function receipt_scan_private.reserve(p_owner uuid, p_project uuid, p_hash text, p_attempt integer)
returns text
language plpgsql volatile security invoker
set search_path = pg_catalog
as $$
declare
  v_day date;
  v_global bigint;
  v_owner bigint;
begin
  if p_owner is null or p_project is null or p_hash is null
     or p_hash collate "C" !~ '^[0-9a-f]{64}$'
     or p_attempt is null or p_attempt not in (0, 1) then
    return 'forbidden';
  end if;

  -- Serialize checks and writes across owners. Use an UPDATE, not just a
  -- row lock: a stale stronger-isolation snapshot must fail serialization.
  update receipt_scan_private.reservation_guard set singleton = true where singleton;
  if not found then
    raise exception 'receipt_scan_guard_missing';
  end if;
  v_day := (clock_timestamp() at time zone 'UTC')::date;

  if exists (select 1 from receipt_scan_private.reservations
             where owner_id = p_owner and project_id = p_project
               and file_hash = p_hash and attempt = p_attempt) then
    return 'duplicate';
  end if;
  if p_attempt = 1 and not exists (select 1 from receipt_scan_private.reservations
                                   where owner_id = p_owner and project_id = p_project
                                     and file_hash = p_hash and attempt = 0) then
    return 'invalid_attempt';
  end if;

  select count(*), count(*) filter (where owner_id = p_owner)
    into v_global, v_owner
    from receipt_scan_private.reservations where utc_day = v_day;
  if v_global >= 100 or v_owner >= 5 then
    return 'quota_exhausted';
  end if;

  insert into receipt_scan_private.reservations (owner_id, project_id, file_hash, attempt, utc_day)
    values (p_owner, p_project, p_hash, p_attempt, v_day);
  return 'reserved';
end;
$$;
revoke all on function receipt_scan_private.reserve(uuid, uuid, text, integer)
  from public, anon, authenticated, service_role;

create function public.receipt_scan_reserve(p_project uuid, p_hash text, p_attempt integer)
returns text language plpgsql volatile security definer set search_path = pg_catalog
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null or (p_project = any(private.gi_real_workspace_receipt_projects())) is not true then
    return 'forbidden';
  end if;
  return receipt_scan_private.reserve(caller, p_project, p_hash, p_attempt);
end;
$$;
revoke all on function public.receipt_scan_reserve(uuid,text,integer) from public, anon, service_role;
grant execute on function public.receipt_scan_reserve(uuid,text,integer) to authenticated;
