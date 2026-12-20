-- No service credentials in the client or in the editing function.
create function public.gi_video_can_edit() returns boolean
language sql stable security invoker set search_path = '' as $$
  select coalesce(
    (select auth.uid()) is not null
    and (select private.gi_role()) in ('admin','coordinator')
    and (select private.gi_access_session_ok())
    and not (select private.gi_is_system_account(auth.uid())),
    false
  )
$$;
revoke all on function public.gi_video_can_edit() from public,anon,authenticated,service_role;
grant execute on function public.gi_video_can_edit() to authenticated;
