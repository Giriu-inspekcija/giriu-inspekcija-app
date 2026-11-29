-- II.B.1 reversible account access controls. No existing data or role changes.
-- Versioned migration staged for full isolated CI before hosted deployment.
BEGIN;
CREATE TABLE private.gi_access_controls (
  user_id uuid PRIMARY KEY REFERENCES public.gi_profiles(id) ON DELETE RESTRICT,
  suspended boolean NOT NULL DEFAULT true,
  fresh_session_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by uuid NOT NULL REFERENCES public.gi_profiles(id) ON DELETE RESTRICT
);
CREATE TABLE private.gi_access_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_id uuid NOT NULL REFERENCES public.gi_profiles(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.gi_profiles(id) ON DELETE RESTRICT,
  suspended boolean NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.gi_access_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_access_controls,private.gi_access_events FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_access_session_ok() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.gi_access_controls a
    WHERE a.user_id=auth.uid() AND (
      a.suspended OR NOT EXISTS (
        SELECT 1 FROM auth.sessions s WHERE s.user_id=a.user_id
          AND s.id=NULLIF(auth.jwt()->>'session_id','')::uuid
          AND s.created_at>a.fresh_session_after
      )
    )
  )
$$;
REVOKE ALL ON FUNCTION private.gi_access_session_ok() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_access_session_ok() TO authenticated;

CREATE OR REPLACE FUNCTION private.gi_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT coalesce((SELECT p.role FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
    WHERE p.id=(SELECT auth.uid()) AND p.registration_state='active'
      AND u.email_confirmed_at IS NOT NULL AND (SELECT private.gi_access_session_ok())),'pending')
$$;

CREATE OR REPLACE FUNCTION private.gi_may_review_time(p_owner uuid,p_general boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT (SELECT private.gi_access_session_ok()) AND EXISTS (
    SELECT 1 FROM private.gi_time_reviewers r
    JOIN public.gi_profiles reviewer ON reviewer.id=r.user_id
    JOIN auth.users u ON u.id=reviewer.id AND u.email_confirmed_at IS NOT NULL
    JOIN public.gi_profiles owner ON owner.id=p_owner
    WHERE reviewer.id=(SELECT auth.uid()) AND reviewer.registration_state='active'
      AND ((r.appointment='chief' AND reviewer.role='admin' AND (reviewer.id<>owner.id OR p_general))
        OR (r.appointment='coordinator' AND reviewer.role='coordinator' AND reviewer.id<>owner.id
          AND owner.role IN ('candidate','volunteer')))
  )
$$;
CREATE OR REPLACE FUNCTION private.gi_project_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT private.gi_role()='admin'
$$;

-- Restrictive policies preserve existing permissive rules and block owner paths.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gi_cases','gi_document_versions','gi_documents','gi_feedback',
    'gi_feedback_review','gi_incidents','gi_member_events','gi_registration_events',
    'gi_role_events','gi_task_events','gi_tasks','gi_thread_entries','gi_work_logs']
  LOOP
    EXECUTE format('CREATE POLICY gi_access_session_gate ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT private.gi_access_session_ok())) WITH CHECK ((SELECT private.gi_access_session_ok()))',t);
  END LOOP;
END $$;
CREATE POLICY gi_access_session_gate ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
USING (bucket_id NOT IN ('gi-pilot-incident-photos','gi-thread-files') OR (SELECT private.gi_access_session_ok()))
WITH CHECK (bucket_id NOT IN ('gi-pilot-incident-photos','gi-thread-files') OR (SELECT private.gi_access_session_ok()));

-- Own profile remains readable for account status; no other user data is granted.
CREATE POLICY gi_access_session_gate ON public.gi_profiles AS RESTRICTIVE FOR ALL TO authenticated
USING (id=(SELECT auth.uid()) OR (SELECT private.gi_access_session_ok()))
WITH CHECK ((SELECT private.gi_access_session_ok()));

-- Prevent retry of an earlier time submission from exposing a record identifier.
CREATE OR REPLACE FUNCTION public.gi_record_dated_time(p_task_id uuid,p_minutes integer,
 p_activity_title text,p_note text,p_date date,p_project text,p_general boolean,p_request uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
  IF NOT private.gi_access_session_ok() THEN RAISE EXCEPTION 'GI account access suspended or sign-in required'; END IF;
  RETURN private.gi_record_dated_time(p_task_id,p_minutes,p_activity_title,p_note,p_date,p_project,p_general,p_request);
END $$;

CREATE FUNCTION private.gi_set_account_access(p_user uuid,p_suspend boolean,p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE target_role text; target_state text; prior boolean; has_prior boolean;
BEGIN
  IF private.gi_role()<>'admin' OR p_user IS NULL OR p_user=auth.uid()
      OR p_suspend IS NULL OR char_length(trim(coalesce(p_reason,''))) NOT BETWEEN 3 AND 500
  THEN RAISE EXCEPTION 'GI administrator approval and reason required'; END IF;
  SELECT role,registration_state INTO target_role,target_state FROM public.gi_profiles
  WHERE id=p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown GI account'; END IF;
  IF p_suspend AND (target_role NOT IN ('candidate','volunteer','coordinator') OR target_state<>'active')
  THEN RAISE EXCEPTION 'Only active non-administrator members may be suspended'; END IF;
  SELECT suspended INTO prior FROM private.gi_access_controls WHERE user_id=p_user;
  has_prior:=FOUND;
  IF (has_prior AND prior=p_suspend) OR (NOT has_prior AND NOT p_suspend) THEN RETURN p_suspend; END IF;
  INSERT INTO private.gi_access_controls(user_id,suspended,fresh_session_after,changed_at,changed_by)
    VALUES(p_user,p_suspend,clock_timestamp(),clock_timestamp(),auth.uid())
    ON CONFLICT(user_id) DO UPDATE SET suspended=excluded.suspended,
      fresh_session_after=excluded.fresh_session_after,changed_at=excluded.changed_at,changed_by=excluded.changed_by;
  INSERT INTO private.gi_access_events(target_id,actor_id,suspended,reason)
    VALUES(p_user,auth.uid(),p_suspend,trim(p_reason));
  RETURN p_suspend;
END $$;
CREATE FUNCTION public.gi_set_account_access(p_user uuid,p_suspend boolean,p_reason text)
RETURNS boolean LANGUAGE sql SET search_path TO '' AS $$
 SELECT private.gi_set_account_access(p_user,p_suspend,p_reason)
$$;
CREATE FUNCTION private.gi_my_access_state() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
 SELECT CASE WHEN auth.uid() IS NULL THEN 'sign_in_required'
   WHEN EXISTS(SELECT 1 FROM private.gi_access_controls WHERE user_id=auth.uid() AND suspended) THEN 'suspended'
   WHEN NOT private.gi_access_session_ok() THEN 'sign_in_required' ELSE 'active' END
$$;
CREATE FUNCTION public.gi_my_access_state() RETURNS text
LANGUAGE sql STABLE SET search_path TO '' AS $$ SELECT private.gi_my_access_state() $$;
REVOKE ALL ON FUNCTION private.gi_set_account_access(uuid,boolean,text),public.gi_set_account_access(uuid,boolean,text),private.gi_my_access_state(),public.gi_my_access_state() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_set_account_access(uuid,boolean,text),public.gi_set_account_access(uuid,boolean,text),private.gi_my_access_state(),public.gi_my_access_state() TO authenticated;
-- Minimal status lookup for the future admin member card. No personal data
-- beyond requested IDs; inactive/blocked users cannot query staff status.
CREATE FUNCTION private.gi_account_access_states(p_ids uuid[])
RETURNS TABLE(user_id uuid,suspended boolean,changed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF private.gi_role()<>'admin' OR p_ids IS NULL OR cardinality(p_ids)>100 THEN
    RAISE EXCEPTION 'GI administrator permission required';
  END IF;
  RETURN QUERY SELECT p.id,coalesce(a.suspended,false),a.changed_at
    FROM public.gi_profiles p LEFT JOIN private.gi_access_controls a ON a.user_id=p.id
    WHERE p.id=ANY(p_ids);
END $$;
CREATE FUNCTION public.gi_account_access_states(p_ids uuid[])
RETURNS TABLE(user_id uuid,suspended boolean,changed_at timestamptz)
LANGUAGE sql STABLE SET search_path TO '' AS $$
  SELECT * FROM private.gi_account_access_states(p_ids)
$$;
REVOKE ALL ON FUNCTION private.gi_account_access_states(uuid[]),public.gi_account_access_states(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_account_access_states(uuid[]),public.gi_account_access_states(uuid[]) TO authenticated;

-- New assignments and role changes must not bypass a suspension.
-- Lock the target profile, the same serialization point used by suspend/restore.
-- Historical task updates with unchanged assignment remain possible.
CREATE FUNCTION private.gi_access_assignment_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF NEW.assigned_to IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.assigned_to IS NOT DISTINCT FROM NEW.assigned_to THEN RETURN NEW; END IF;
  END IF;
  PERFORM 1 FROM public.gi_profiles WHERE id=NEW.assigned_to FOR UPDATE;
  IF EXISTS(SELECT 1 FROM private.gi_access_controls WHERE user_id=NEW.assigned_to AND suspended) THEN
    RAISE EXCEPTION 'Restore GI member access before assigning new tasks';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.gi_access_assignment_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gi_access_assignment_guard BEFORE INSERT OR UPDATE OF assigned_to ON public.gi_tasks
FOR EACH ROW EXECUTE FUNCTION private.gi_access_assignment_guard();

CREATE FUNCTION private.gi_access_role_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role AND EXISTS(
    SELECT 1 FROM private.gi_access_controls WHERE user_id=OLD.id AND suspended
  ) THEN RAISE EXCEPTION 'Restore GI member access before changing role'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.gi_access_role_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gi_access_role_guard BEFORE UPDATE OF role ON public.gi_profiles
FOR EACH ROW EXECUTE FUNCTION private.gi_access_role_guard();

-- Staff already see member IDs and roles. Expose ONLY task-assignment
-- availability to staff, not suspension reasons, audit or change dates.
CREATE FUNCTION private.gi_assignment_availability(p_ids uuid[])
RETURNS TABLE(user_id uuid,available boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
  IF private.gi_role() NOT IN ('admin','coordinator') OR p_ids IS NULL OR cardinality(p_ids)>100 THEN
    RAISE EXCEPTION 'GI staff permission required';
  END IF;
  RETURN QUERY SELECT p.id,
    (p.registration_state='active' AND u.email_confirmed_at IS NOT NULL
     AND p.role IN ('candidate','volunteer','coordinator','admin')
     AND NOT coalesce(a.suspended,false))
  FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
  LEFT JOIN private.gi_access_controls a ON a.user_id=p.id
  WHERE p.id=ANY(p_ids);
END $$;
CREATE FUNCTION public.gi_assignment_availability(p_ids uuid[])
RETURNS TABLE(user_id uuid,available boolean)
LANGUAGE sql STABLE SET search_path TO '' AS $$
  SELECT * FROM private.gi_assignment_availability(p_ids)
$$;
REVOKE ALL ON FUNCTION private.gi_assignment_availability(uuid[]),public.gi_assignment_availability(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_assignment_availability(uuid[]),public.gi_assignment_availability(uuid[]) TO authenticated;


-- Break the thread INSERT -> Storage SELECT -> thread SELECT policy cycle.
-- Keep the original path, actor and context constraints. This narrow privileged
-- existence check cannot enumerate Storage or inspect another member's object.
CREATE FUNCTION private.gi_thread_own_attachment_exists(p_path text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_role text; v_context uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT private.gi_access_session_ok()
     OR p_path IS NULL OR split_part(p_path,'/',1)<>auth.uid()::text
     OR p_path !~ '^[0-9a-f-]{36}/(incident|task)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'
  THEN RETURN false; END IF;
  v_role:=private.gi_role();
  IF v_role NOT IN ('volunteer','coordinator','admin') THEN RETURN false; END IF;
  v_context:=split_part(p_path,'/',3)::uuid;
  -- Mirror existing thread visibility, explicitly, because the owner function
  -- bypasses RLS. Only submitted demo incidents and visible demo tasks qualify.
  IF split_part(p_path,'/',2)='incident' THEN
    IF NOT EXISTS(SELECT 1 FROM public.gi_incidents i
      WHERE i.id=v_context AND i.is_demo AND i.status='submitted'
        AND (v_role IN ('coordinator','admin') OR i.reporter_id=auth.uid()
          OR i.team_visible OR private.gi_case_context(i.id,NULL::uuid)))
    THEN RETURN false; END IF;
  ELSE
    IF NOT EXISTS(SELECT 1 FROM public.gi_tasks t
      WHERE t.id=v_context AND t.is_demo AND
        (v_role IN ('coordinator','admin') OR t.assigned_to=auth.uid()
          OR (t.assigned_to IS NULL AND t.status='pool') OR t.team_visible))
    THEN RETURN false; END IF;
  END IF;
  RETURN EXISTS(SELECT 1 FROM storage.objects o
    WHERE o.bucket_id='gi-thread-files' AND o.name=p_path);
END $$;
REVOKE ALL ON FUNCTION private.gi_thread_own_attachment_exists(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_thread_own_attachment_exists(text) TO authenticated;

ALTER POLICY gi_thread_write ON public.gi_thread_entries
 WITH CHECK (actor_id=(SELECT auth.uid()) AND kind IN ('note','help') AND private.gi_thread_allowed(incident_id,task_id)
  AND (attachment IS NULL OR (attachment ~ '^[0-9a-f-]{36}/(incident|task)/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'
    AND split_part(attachment,'/',1)=actor_id::text
    AND split_part(attachment,'/',2)=CASE WHEN incident_id IS NULL THEN 'task' ELSE 'incident' END
    AND split_part(attachment,'/',3)=coalesce(incident_id,task_id)::text
    AND split_part(split_part(attachment,'/',4),'.',1)=id::text
    AND private.gi_thread_own_attachment_exists(attachment))));

COMMIT;
