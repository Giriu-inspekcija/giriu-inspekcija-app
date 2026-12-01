-- Canonical scoped-workspace schema source, exercised on disposable Supabase.
-- Release operators record this source as a versioned migration after review.
-- Contains no tenant or acceptance fixtures; only closed-gate and private bucket bootstrap rows.
-- All existing gi_* pilot tables, restrictions and history remain unchanged.
BEGIN;
CREATE TABLE private.gi_real_case_gate (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false,
  expenses_enabled boolean NOT NULL DEFAULT false
);
INSERT INTO private.gi_real_case_gate(singleton) VALUES(true);
ALTER TABLE private.gi_real_case_gate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_case_gate FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_real_cases_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT auth.uid() IS NOT NULL AND (SELECT private.gi_access_session_ok())
    AND EXISTS(SELECT 1 FROM private.gi_real_case_gate WHERE singleton AND enabled)
$$;
CREATE FUNCTION private.gi_real_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.gi_real_cases_enabled() AND private.gi_role() IN ('admin','coordinator')
$$;
REVOKE ALL ON FUNCTION private.gi_real_cases_enabled(),private.gi_real_staff() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_cases_enabled(),private.gi_real_staff() TO authenticated;

CREATE TABLE public.gi_real_cases(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_ref text UNIQUE NOT NULL CHECK(char_length(external_ref) BETWEEN 5 AND 120),
  title text NOT NULL CHECK(char_length(title) BETWEEN 5 AND 180),
  summary text NOT NULL CHECK(char_length(summary) BETWEEN 5 AND 6000),
  sensitivity text NOT NULL CHECK(sensitivity IN ('internal','restricted')),
  status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','reviewing','active','closed')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  opened_by uuid NOT NULL REFERENCES public.gi_profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public.gi_real_incidents(
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
  description text NOT NULL CHECK(char_length(description) BETWEEN 5 AND 6000),
  observed_at timestamptz,
  created_by uuid NOT NULL REFERENCES public.gi_profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX gi_real_incidents_case ON public.gi_real_incidents(case_id);
ALTER TABLE public.gi_real_incidents ADD UNIQUE(id,case_id);
CREATE TABLE public.gi_real_case_contacts(
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
  incident_id uuid,
  FOREIGN KEY(incident_id,case_id) REFERENCES public.gi_real_incidents(id,case_id),
  contact_details text NOT NULL CHECK(char_length(contact_details) BETWEEN 1 AND 2000),
  created_by uuid NOT NULL REFERENCES public.gi_profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX gi_real_contacts_case ON public.gi_real_case_contacts(case_id);
CREATE TABLE private.gi_real_case_work(
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
  incident_id uuid,
  FOREIGN KEY(incident_id,case_id) REFERENCES public.gi_real_incidents(id,case_id),
  assignee uuid NOT NULL REFERENCES public.gi_profiles(id),
  title text NOT NULL CHECK(char_length(title) BETWEEN 5 AND 180),
  instructions text NOT NULL CHECK(char_length(instructions) BETWEEN 5 AND 4000),
  due_at timestamptz,
  granted_by uuid NOT NULL REFERENCES public.gi_profiles(id),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz
);
CREATE INDEX gi_real_work_assignee ON private.gi_real_case_work(assignee,revoked_at);
CREATE TABLE public.gi_real_case_events(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
  actor_id uuid NOT NULL REFERENCES public.gi_profiles(id),
  incident_id uuid REFERENCES public.gi_real_incidents(id),
  target_user uuid REFERENCES public.gi_profiles(id),
  event_type text NOT NULL CHECK(event_type IN ('created','status_changed','incident_added','contact_added','work_granted','work_revoked','full_access_granted','full_access_revoked')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX gi_real_events_case ON public.gi_real_case_events(case_id,recorded_at);
-- Staff have equal full visibility; explicit volunteer scope policies are added below.
-- No authenticated direct insert/update/delete grants; all mutations use RPC.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gi_real_cases','gi_real_incidents','gi_real_case_contacts','gi_real_case_events']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated',t);
    EXECUTE format('CREATE POLICY gi_real_staff_read ON public.%I FOR SELECT TO authenticated USING ((SELECT private.gi_real_staff()))',t);
  END LOOP;
END $$;
ALTER TABLE private.gi_real_case_work ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_case_work FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_real_create_case(p_ref text,p_title text,p_summary text,p_sensitivity text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid; existing public.gi_real_cases%ROWTYPE;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  IF p_ref IS NULL OR p_title IS NULL OR p_summary IS NULL OR p_sensitivity IS NULL THEN RAISE EXCEPTION 'Required case fields'; END IF;
  INSERT INTO public.gi_real_cases(external_ref,title,summary,sensitivity,opened_by)
    VALUES(trim(p_ref),trim(p_title),trim(p_summary),p_sensitivity,auth.uid())
    ON CONFLICT(external_ref) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT * INTO existing FROM public.gi_real_cases WHERE external_ref=trim(p_ref);
    IF existing.title IS DISTINCT FROM trim(p_title) OR existing.summary IS DISTINCT FROM trim(p_summary)
      OR existing.sensitivity IS DISTINCT FROM p_sensitivity THEN RAISE EXCEPTION 'Case reference already used'; END IF;
    RETURN existing.id;
  END IF;
  INSERT INTO public.gi_real_case_events(case_id,actor_id,event_type) VALUES(v_id,auth.uid(),'created');
  RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_create_case(p_ref text,p_title text,p_summary text,p_sensitivity text) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_create_case(p_ref,p_title,p_summary,p_sensitivity) $$;

CREATE FUNCTION private.gi_real_set_status(p_case uuid,p_revision integer,p_status text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_revision integer;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('new','reviewing','active','closed') THEN RAISE EXCEPTION 'Invalid case status'; END IF;
  UPDATE public.gi_real_cases SET status=p_status,revision=revision+1,updated_at=clock_timestamp()
    WHERE id=p_case AND revision=p_revision RETURNING revision INTO v_revision;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case revision changed or unknown case'; END IF;
  INSERT INTO public.gi_real_case_events(case_id,actor_id,event_type) VALUES(p_case,auth.uid(),'status_changed');
  RETURN v_revision;
END $$;
CREATE FUNCTION public.gi_real_set_status(p_case uuid,p_revision integer,p_status text) RETURNS integer
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_set_status(p_case,p_revision,p_status) $$;

CREATE FUNCTION private.gi_real_add_incident(p_id uuid,p_case uuid,p_description text,p_observed timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid; existing public.gi_real_incidents%ROWTYPE;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  INSERT INTO public.gi_real_incidents(id,case_id,description,observed_at,created_by)
    VALUES(p_id,p_case,trim(p_description),p_observed,auth.uid())
    ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT * INTO existing FROM public.gi_real_incidents WHERE id=p_id;
    IF existing.case_id IS DISTINCT FROM p_case OR existing.description IS DISTINCT FROM trim(p_description)
      OR existing.observed_at IS DISTINCT FROM p_observed THEN RAISE EXCEPTION 'Incident reference already used'; END IF;
    RETURN existing.id;
  END IF;
  INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(p_case,v_id,auth.uid(),'incident_added');
  RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_add_incident(p_id uuid,p_case uuid,p_description text,p_observed timestamptz) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_add_incident(p_id,p_case,p_description,p_observed) $$;

CREATE FUNCTION private.gi_real_add_contact(p_id uuid,p_case uuid,p_details text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid; existing public.gi_real_case_contacts%ROWTYPE;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  INSERT INTO public.gi_real_case_contacts(id,case_id,contact_details,created_by)
    VALUES(p_id,p_case,trim(p_details),auth.uid()) ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT * INTO existing FROM public.gi_real_case_contacts WHERE id=p_id;
    IF existing.incident_id IS NOT NULL OR existing.case_id IS DISTINCT FROM p_case OR existing.contact_details IS DISTINCT FROM trim(p_details)
      THEN RAISE EXCEPTION 'Contact reference already used'; END IF;
    RETURN existing.id;
  END IF;
  INSERT INTO public.gi_real_case_events(case_id,actor_id,event_type) VALUES(p_case,auth.uid(),'contact_added');
  RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_add_contact(p_id uuid,p_case uuid,p_details text) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_add_contact(p_id,p_case,p_details) $$;

-- Work is a deliberately separate safe projection; no case UUID, contacts,
-- summary, incident, other assignees or audit metadata returned to volunteers.
CREATE FUNCTION private.gi_real_grant_work(p_id uuid,p_case uuid,p_assignee uuid,p_title text,p_instructions text,p_due timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid; existing private.gi_real_case_work%ROWTYPE;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  PERFORM 1 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
    WHERE p.id=p_assignee AND p.role='volunteer' AND p.registration_state='active'
      AND u.email_confirmed_at IS NOT NULL FOR UPDATE OF p;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p_assignee AND a.suspended)
    THEN RAISE EXCEPTION 'Eligible active volunteer required'; END IF;
  INSERT INTO private.gi_real_case_work(id,case_id,assignee,title,instructions,due_at,granted_by)
    VALUES(p_id,p_case,p_assignee,trim(p_title),trim(p_instructions),p_due,auth.uid())
    ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT * INTO existing FROM private.gi_real_case_work WHERE id=p_id;
    IF existing.incident_id IS NOT NULL OR existing.case_id IS DISTINCT FROM p_case OR existing.assignee IS DISTINCT FROM p_assignee
      OR existing.title IS DISTINCT FROM trim(p_title) OR existing.instructions IS DISTINCT FROM trim(p_instructions)
      OR existing.due_at IS DISTINCT FROM p_due OR existing.revoked_at IS NOT NULL
      THEN RAISE EXCEPTION 'Work reference already used'; END IF;
    RETURN existing.id;
  END IF;
  INSERT INTO public.gi_real_case_events(case_id,actor_id,event_type) VALUES(p_case,auth.uid(),'work_granted');
  RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_grant_work(p_id uuid,p_case uuid,p_assignee uuid,p_title text,p_instructions text,p_due timestamptz) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_grant_work(p_id,p_case,p_assignee,p_title,p_instructions,p_due) $$;
CREATE FUNCTION private.gi_real_revoke_work(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_incident uuid;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  UPDATE private.gi_real_case_work SET revoked_at=clock_timestamp() WHERE id=p_id AND revoked_at IS NULL RETURNING case_id,incident_id INTO v_case,v_incident;
  IF FOUND THEN
    INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(v_case,v_incident,auth.uid(),'work_revoked');
    RETURN true;
  END IF;
  RETURN false;
END $$;
CREATE FUNCTION public.gi_real_revoke_work(p_id uuid) RETURNS boolean
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_revoke_work(p_id) $$;
CREATE FUNCTION private.gi_real_my_work() RETURNS TABLE(id uuid,title text,instructions text,due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT w.id,w.title,w.instructions,w.due_at FROM private.gi_real_case_work w
  WHERE private.gi_real_cases_enabled() AND private.gi_role()='volunteer'
    AND w.assignee=auth.uid() AND w.revoked_at IS NULL ORDER BY w.granted_at,w.id LIMIT 100
$$;
CREATE FUNCTION public.gi_real_my_work() RETURNS TABLE(id uuid,title text,instructions text,due_at timestamptz)
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT * FROM private.gi_real_my_work() $$;
CREATE FUNCTION private.gi_real_staff_work(p_case uuid)
RETURNS TABLE(id uuid,case_id uuid,assignee uuid,title text,instructions text,due_at timestamptz,granted_by uuid,granted_at timestamptz,revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT w.id,w.case_id,w.assignee,w.title,w.instructions,w.due_at,w.granted_by,w.granted_at,w.revoked_at
  FROM private.gi_real_case_work w WHERE private.gi_real_staff() AND w.case_id=p_case
  ORDER BY w.granted_at,w.id LIMIT 100
$$;
CREATE FUNCTION public.gi_real_staff_work(p_case uuid)
RETURNS TABLE(id uuid,case_id uuid,assignee uuid,title text,instructions text,due_at timestamptz,granted_by uuid,granted_at timestamptz,revoked_at timestamptz)
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT * FROM private.gi_real_staff_work(p_case) $$;

DO $$
DECLARE n text; sig text; sch text;
BEGIN
  FOREACH sch IN ARRAY ARRAY['private','public'] LOOP
    FOREACH sig IN ARRAY ARRAY['gi_real_create_case(text,text,text,text)','gi_real_set_status(uuid,integer,text)',
      'gi_real_add_incident(uuid,uuid,text,timestamptz)','gi_real_add_contact(uuid,uuid,text)',
      'gi_real_grant_work(uuid,uuid,uuid,text,text,timestamptz)','gi_real_revoke_work(uuid)',
      'gi_real_my_work()','gi_real_staff_work(uuid)']
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',sch,sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO authenticated',sch,sig);
    END LOOP;
  END LOOP;
END $$;

-- A full grant is an explicit read-only entitlement, independent of work
-- assignment. A case grant inherits current and future child incidents.
-- An incident grant does NOT expose the parent case or sibling incidents.
CREATE TABLE private.gi_real_full_access(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.gi_profiles(id),
  case_id uuid REFERENCES public.gi_real_cases(id),
  incident_id uuid REFERENCES public.gi_real_incidents(id),
  granted_by uuid NOT NULL REFERENCES public.gi_profiles(id),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  CHECK(num_nonnulls(case_id,incident_id)=1)
);
CREATE UNIQUE INDEX gi_real_full_case_unique ON private.gi_real_full_access(user_id,case_id) WHERE case_id IS NOT NULL;
CREATE UNIQUE INDEX gi_real_full_incident_unique ON private.gi_real_full_access(user_id,incident_id) WHERE incident_id IS NOT NULL;
ALTER TABLE private.gi_real_full_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_full_access FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_real_can_read_case(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.gi_real_staff() OR (
    private.gi_real_cases_enabled() AND private.gi_role()='volunteer' AND EXISTS(
      SELECT 1 FROM private.gi_real_full_access a
      WHERE a.user_id=auth.uid() AND a.case_id=p_case AND a.revoked_at IS NULL))
$$;
CREATE FUNCTION private.gi_real_can_read_incident(p_incident uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.gi_real_staff() OR (
    private.gi_real_cases_enabled() AND private.gi_role()='volunteer' AND EXISTS(
      SELECT 1 FROM public.gi_real_incidents i
      JOIN private.gi_real_full_access a ON (a.incident_id=i.id OR a.case_id=i.case_id)
      WHERE i.id=p_incident AND a.user_id=auth.uid() AND a.revoked_at IS NULL))
$$;
REVOKE ALL ON FUNCTION private.gi_real_can_read_case(uuid),private.gi_real_can_read_incident(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_can_read_case(uuid),private.gi_real_can_read_incident(uuid) TO authenticated;
CREATE POLICY gi_real_full_case_read ON public.gi_real_cases FOR SELECT TO authenticated
  USING (private.gi_real_can_read_case(id));
CREATE POLICY gi_real_full_incident_read ON public.gi_real_incidents FOR SELECT TO authenticated
  USING (private.gi_real_can_read_incident(id));
CREATE POLICY gi_real_full_contact_read ON public.gi_real_case_contacts FOR SELECT TO authenticated
  USING (private.gi_real_can_read_case(case_id));
CREATE POLICY gi_real_full_history_read ON public.gi_real_case_events FOR SELECT TO authenticated
  USING (private.gi_real_can_read_case(case_id) OR
    (incident_id IS NOT NULL AND private.gi_real_can_read_incident(incident_id)));

-- Serialize changes for the target member using the same profile row lock as
-- suspension. Granting is staff-only and requires an eligible volunteer.
-- Revocation also works for inactive/suspended members. No grant duplication.
CREATE FUNCTION private.gi_real_set_full_access(p_scope text,p_target uuid,p_user uuid,p_grant boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_incident uuid; v_row bigint; v_revoked timestamptz; v_role text; v_state text;
BEGIN
  IF NOT private.gi_real_staff() OR p_scope IS NULL OR p_scope NOT IN ('case','incident')
     OR p_target IS NULL OR p_user IS NULL OR p_grant IS NULL
    THEN RAISE EXCEPTION 'GI staff and explicit access scope required'; END IF;
  IF p_scope='case' THEN
    SELECT id INTO v_case FROM public.gi_real_cases WHERE id=p_target;
  ELSE
    SELECT id,case_id INTO v_incident,v_case FROM public.gi_real_incidents WHERE id=p_target;
  END IF;
  IF v_case IS NULL THEN RAISE EXCEPTION 'Unknown case or incident'; END IF;
  SELECT role,registration_state INTO v_role,v_state FROM public.gi_profiles WHERE id=p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown GI member'; END IF;
  IF p_grant AND (v_role<>'volunteer' OR v_state<>'active'
      OR NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=p_user AND u.email_confirmed_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p_user AND a.suspended))
    THEN RAISE EXCEPTION 'Eligible active volunteer required'; END IF;
  SELECT id,revoked_at INTO v_row,v_revoked FROM private.gi_real_full_access
    WHERE user_id=p_user AND ((p_scope='case' AND case_id=p_target) OR
                              (p_scope='incident' AND incident_id=p_target));
  IF p_grant THEN
    IF v_row IS NOT NULL AND v_revoked IS NULL THEN RETURN true; END IF;
    IF v_row IS NULL THEN
      INSERT INTO private.gi_real_full_access(user_id,case_id,incident_id,granted_by)
        VALUES(p_user,CASE WHEN p_scope='case' THEN v_case END,v_incident,auth.uid());
    ELSE
      UPDATE private.gi_real_full_access SET revoked_at=NULL,granted_at=clock_timestamp(),granted_by=auth.uid()
        WHERE id=v_row;
    END IF;
  ELSE
    IF v_row IS NULL OR v_revoked IS NOT NULL THEN RETURN false; END IF;
    UPDATE private.gi_real_full_access SET revoked_at=clock_timestamp() WHERE id=v_row;
  END IF;
  INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,target_user,event_type)
    VALUES(v_case,v_incident,auth.uid(),p_user,CASE WHEN p_grant THEN 'full_access_granted' ELSE 'full_access_revoked' END);
  RETURN p_grant;
END $$;
CREATE FUNCTION public.gi_real_set_full_access(p_scope text,p_target uuid,p_user uuid,p_grant boolean)
RETURNS boolean LANGUAGE sql SET search_path='' AS $$
  SELECT private.gi_real_set_full_access(p_scope,p_target,p_user,p_grant)
$$;
REVOKE ALL ON FUNCTION private.gi_real_set_full_access(text,uuid,uuid,boolean),
  public.gi_real_set_full_access(text,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_set_full_access(text,uuid,uuid,boolean),
  public.gi_real_set_full_access(text,uuid,uuid,boolean) TO authenticated;

-- Used by a selected-member UI: distinguish explicit grant from inherited
-- case grant so revoking an incident grant cannot falsely claim access ended.
CREATE FUNCTION private.gi_real_full_access_state(p_scope text,p_target uuid,p_user uuid)
RETURNS TABLE(direct_access boolean,inherited_access boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid;
BEGIN
  IF NOT private.gi_real_staff() OR p_scope IS NULL OR p_scope NOT IN ('case','incident')
     OR p_target IS NULL OR p_user IS NULL THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  IF p_scope='incident' THEN SELECT case_id INTO v_case FROM public.gi_real_incidents WHERE id=p_target;
  ELSE SELECT id INTO v_case FROM public.gi_real_cases WHERE id=p_target; END IF;
  IF v_case IS NULL THEN RAISE EXCEPTION 'Unknown scope'; END IF;
  RETURN QUERY SELECT EXISTS(SELECT 1 FROM private.gi_real_full_access a WHERE a.user_id=p_user AND a.revoked_at IS NULL
    AND ((p_scope='case' AND a.case_id=p_target) OR (p_scope='incident' AND a.incident_id=p_target))),
    p_scope='incident' AND EXISTS(SELECT 1 FROM private.gi_real_full_access a WHERE a.user_id=p_user AND a.revoked_at IS NULL AND a.case_id=v_case);
END $$;
CREATE FUNCTION public.gi_real_full_access_state(p_scope text,p_target uuid,p_user uuid)
RETURNS TABLE(direct_access boolean,inherited_access boolean)
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT * FROM private.gi_real_full_access_state(p_scope,p_target,p_user) $$;
REVOKE ALL ON FUNCTION private.gi_real_full_access_state(text,uuid,uuid),public.gi_real_full_access_state(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_full_access_state(text,uuid,uuid),public.gi_real_full_access_state(text,uuid,uuid) TO authenticated;

-- Full case readers see all case work, but cannot create, edit or grant it.
CREATE OR REPLACE FUNCTION private.gi_real_staff_work(p_case uuid)
RETURNS TABLE(id uuid,case_id uuid,assignee uuid,title text,instructions text,due_at timestamptz,granted_by uuid,granted_at timestamptz,revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT w.id,w.case_id,w.assignee,w.title,w.instructions,w.due_at,w.granted_by,w.granted_at,w.revoked_at
  FROM private.gi_real_case_work w WHERE private.gi_real_can_read_case(p_case) AND w.case_id=p_case
  ORDER BY w.granted_at,w.id LIMIT 100
$$;


-- Scoped references to originals. Store provider IDs, not arbitrary URLs,
-- access tokens, email bodies or file bytes from external services.
CREATE TABLE public.gi_real_links(
 id uuid PRIMARY KEY,
 case_id uuid REFERENCES public.gi_real_cases(id),
 incident_id uuid REFERENCES public.gi_real_incidents(id),
 source_kind text NOT NULL CHECK(source_kind IN ('gmail_thread','drive_file','drive_folder','google_doc','google_sheet','google_slides')),
 external_id text NOT NULL CHECK(external_id ~ '^[A-Za-z0-9_-]{5,180}$'),
 title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 180),
 added_by uuid NOT NULL REFERENCES public.gi_profiles(id),
 added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 removed_at timestamptz,
 CHECK(num_nonnulls(case_id,incident_id)=1)
);
CREATE INDEX gi_real_links_case ON public.gi_real_links(case_id) WHERE case_id IS NOT NULL;
CREATE INDEX gi_real_links_incident ON public.gi_real_links(incident_id) WHERE incident_id IS NOT NULL;
ALTER TABLE public.gi_real_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gi_real_links FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.gi_real_links TO authenticated;
CREATE POLICY gi_real_links_read ON public.gi_real_links FOR SELECT TO authenticated USING (
 (removed_at IS NULL OR private.gi_real_staff()) AND
 ((case_id IS NOT NULL AND private.gi_real_can_read_case(case_id)) OR
  (incident_id IS NOT NULL AND private.gi_real_can_read_incident(incident_id))));
-- All evidence files live in a separate non-public bucket. Each object has
-- an exact metadata reservation with immutable scope and randomized ID.
CREATE TABLE public.gi_real_evidence(
 id uuid PRIMARY KEY,
 case_id uuid REFERENCES public.gi_real_cases(id),
 incident_id uuid REFERENCES public.gi_real_incidents(id),
 filename text NOT NULL CHECK(char_length(filename) BETWEEN 1 AND 180 AND filename !~ '[[:cntrl:]/\\]'),
 mime_type text NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp','application/pdf')),
 object_name text UNIQUE NOT NULL,
 added_by uuid NOT NULL REFERENCES public.gi_profiles(id),
 added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(num_nonnulls(case_id,incident_id)=1)
);
CREATE INDEX gi_real_evidence_case ON public.gi_real_evidence(case_id) WHERE case_id IS NOT NULL;
CREATE INDEX gi_real_evidence_incident ON public.gi_real_evidence(incident_id) WHERE incident_id IS NOT NULL;
ALTER TABLE public.gi_real_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gi_real_evidence FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.gi_real_evidence TO authenticated;
CREATE POLICY gi_real_evidence_read ON public.gi_real_evidence FOR SELECT TO authenticated USING (
 (case_id IS NOT NULL AND private.gi_real_can_read_case(case_id)) OR
 (incident_id IS NOT NULL AND private.gi_real_can_read_incident(incident_id)));

-- Validate the requested scope and return the associated case for audit.
CREATE FUNCTION private.gi_real_scope_case(p_scope text,p_target uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid;
BEGIN
 IF NOT private.gi_real_staff() OR p_scope IS NULL OR p_target IS NULL THEN RAISE EXCEPTION 'GI staff access required'; END IF;
 IF p_scope='case' THEN SELECT id INTO v_case FROM public.gi_real_cases WHERE id=p_target;
 ELSIF p_scope='incident' THEN SELECT case_id INTO v_case FROM public.gi_real_incidents WHERE id=p_target;
 END IF;
 IF v_case IS NULL THEN RAISE EXCEPTION 'Unknown case or incident'; END IF;
 RETURN v_case;
END $$;
REVOKE ALL ON FUNCTION private.gi_real_scope_case(text,uuid) FROM PUBLIC,anon,authenticated;

-- Project membership is provisioned separately. Preserve the legacy 64 KiB
-- inline receipt path and the project-scoped private Storage path below.
CREATE TABLE private.gi_real_expense_projects(
  id uuid PRIMARY KEY,
  label text NOT NULL CHECK(char_length(label) BETWEEN 1 AND 120 AND label=btrim(label)
    AND label COLLATE "C" !~ '[[:cntrl:]]' AND label COLLATE "C" ~ '[^[:space:]]')
);
CREATE TABLE private.gi_real_expense_members(
  project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
  user_id uuid NOT NULL REFERENCES public.gi_profiles(id),
  permission text NOT NULL CHECK(permission IN ('submit','review')),
  PRIMARY KEY(project_id,user_id,permission)
);
CREATE TABLE private.gi_real_expenses(
  project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
  id uuid NOT NULL,
  author_id uuid NOT NULL REFERENCES public.gi_profiles(id),
  amount_eur_cents integer NOT NULL CHECK(amount_eur_cents BETWEEN 1 AND 10000000),
  description text NOT NULL CHECK(char_length(description) BETWEEN 1 AND 500),
  receipt_bytes bytea NOT NULL CHECK(octet_length(receipt_bytes) BETWEEN 1 AND 65536),
  receipt_sha256 bytea GENERATED ALWAYS AS (pg_catalog.sha256(receipt_bytes)) STORED,
  receipt_mime text NOT NULL CHECK(receipt_mime IN ('image/jpeg','image/png','application/pdf')),
  receipt_filename text NOT NULL CHECK(char_length(receipt_filename) BETWEEN 1 AND 180
    AND btrim(receipt_filename)<>'' AND receipt_filename !~ '[[:cntrl:]/\\]'),
  request_compensation boolean NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision text CHECK(decision IN ('accepted','declined')),
  reviewer_id uuid REFERENCES public.gi_profiles(id),
  review_note text CHECK(char_length(review_note) BETWEEN 1 AND 500),
  reviewed_at timestamptz,
  CHECK(num_nonnulls(decision,reviewer_id,review_note,reviewed_at) IN (0,4)),
  CHECK(reviewer_id IS DISTINCT FROM author_id),
  PRIMARY KEY(project_id,id)
);
ALTER TABLE private.gi_real_expense_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_real_expense_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_real_expenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_expense_projects,private.gi_real_expense_members,private.gi_real_expenses FROM PUBLIC,anon,authenticated;

-- Separate financial activation from the resident-case gate.
CREATE FUNCTION private.gi_real_expenses_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT auth.uid() IS NOT NULL AND (SELECT private.gi_access_session_ok())
   AND EXISTS(SELECT 1 FROM private.gi_real_case_gate WHERE singleton AND expenses_enabled)
$$;
REVOKE ALL ON FUNCTION private.gi_real_expenses_enabled() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gi_real_expense_access(p_project uuid,p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.gi_real_expenses_enabled() IS TRUE
    AND CASE p_permission
      WHEN 'submit' THEN private.gi_role() IN ('volunteer','admin','coordinator')
      WHEN 'review' THEN private.gi_role() IN ('admin','coordinator')
      ELSE false END
    AND EXISTS(SELECT 1 FROM private.gi_real_expense_members m
      WHERE m.project_id=p_project AND m.user_id=auth.uid() AND m.permission=p_permission)
$$;
REVOKE ALL ON FUNCTION private.gi_real_expense_access(uuid,text) FROM PUBLIC,anon,authenticated;

-- Operator-provisioned bindings only. Ambiguous keys have no project and
-- are never resolved by label. IDs are opaque: no trimming or case folding.
CREATE DOMAIN private.gi_real_registry_id AS text COLLATE "C"
  CHECK(VALUE ~ '^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,179}$');
CREATE TABLE private.gi_real_project_registry(
  external_id private.gi_real_registry_id COLLATE "C" PRIMARY KEY,
  project_id uuid UNIQUE REFERENCES private.gi_real_expense_projects(id),
  state text NOT NULL DEFAULT 'inactive' CHECK(state IN ('active','inactive','ambiguous')),
  CHECK((state='ambiguous')=(project_id IS NULL))
);
ALTER TABLE private.gi_real_project_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_project_registry FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_real_resolve_expense_project(p_external_id text,p_permission text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT r.project_id FROM private.gi_real_project_registry r
  WHERE r.external_id=p_external_id AND r.state='active'
    AND private.gi_real_expense_access(r.project_id,p_permission) IS TRUE
$$;
CREATE FUNCTION public.gi_real_resolve_expense_project(p_external_id text,p_permission text) RETURNS uuid
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT private.gi_real_resolve_expense_project(p_external_id,p_permission)
$$;
REVOKE ALL ON FUNCTION private.gi_real_resolve_expense_project(text,text),
  public.gi_real_resolve_expense_project(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_resolve_expense_project(text,text),
  public.gi_real_resolve_expense_project(text,text) TO authenticated;

CREATE FUNCTION private.gi_real_my_expense_projects()
RETURNS TABLE(project_id uuid,label text,can_submit boolean,can_review boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH available AS (
    SELECT p.id,p.label,
      private.gi_real_expense_access(p.id,'submit') IS TRUE AS can_submit,
      private.gi_real_expense_access(p.id,'review') IS TRUE AS can_review
    FROM private.gi_real_expense_projects p
    WHERE (SELECT private.gi_real_expenses_enabled()) IS TRUE
      AND EXISTS(SELECT 1 FROM private.gi_real_expense_members m
        WHERE m.project_id=p.id AND m.user_id=(SELECT auth.uid()))
  )
  SELECT a.id,a.label,a.can_submit,a.can_review FROM available a
  WHERE a.can_submit OR a.can_review ORDER BY a.id
$$;
CREATE FUNCTION public.gi_real_my_expense_projects()
RETURNS TABLE(project_id uuid,label text,can_submit boolean,can_review boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT * FROM private.gi_real_my_expense_projects()
$$;
REVOKE ALL ON FUNCTION private.gi_real_my_expense_projects(),public.gi_real_my_expense_projects() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_my_expense_projects(),public.gi_real_my_expense_projects() TO authenticated;
CREATE FUNCTION public.gi_real_expense_workspace_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM private.gi_real_my_expense_projects())
$$;
REVOKE ALL ON FUNCTION public.gi_real_expense_workspace_enabled() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.gi_real_expense_workspace_enabled() TO authenticated;

CREATE FUNCTION private.gi_real_submit_expense_receipt(p_project uuid,p_id uuid,p_amount_eur_cents integer,
  p_purpose text,p_receipt_base64 text,p_mime text,p_filename text,p_request_compensation boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_bytes bytea;
BEGIN
  IF private.gi_real_expense_access(p_project,'submit') IS NOT TRUE THEN
    RAISE EXCEPTION 'Project submission access required';
  END IF;
  IF p_mime IS NULL OR p_mime NOT IN ('image/jpeg','image/png','application/pdf') THEN
    RAISE EXCEPTION 'Unsupported receipt type';
  END IF;
  IF p_receipt_base64 IS NULL OR octet_length(p_receipt_base64)>87384 THEN
    RAISE EXCEPTION 'Invalid receipt evidence';
  END IF;
  v_bytes:=decode(p_receipt_base64,'base64');
  -- Format markers only: not full file validation or malware scanning.
  IF octet_length(v_bytes) NOT BETWEEN 1 AND 65536 OR NOT (CASE p_mime
    WHEN 'image/png' THEN octet_length(v_bytes)>=45
      AND substring(v_bytes FROM 1 FOR 16)=decode('89504e470d0a1a0a0000000d49484452','hex')
      AND substring(v_bytes FROM octet_length(v_bytes)-11)=decode('0000000049454e44ae426082','hex')
    WHEN 'image/jpeg' THEN substring(v_bytes FROM 1 FOR 3)=decode('ffd8ff','hex')
    WHEN 'application/pdf' THEN substring(v_bytes FROM 1 FOR 5)=decode('255044462d','hex')
    ELSE false END) THEN RAISE EXCEPTION 'Invalid receipt evidence'; END IF;
  INSERT INTO private.gi_real_expenses(project_id,id,author_id,amount_eur_cents,description,
    receipt_bytes,receipt_mime,receipt_filename,request_compensation)
    VALUES(p_project,p_id,auth.uid(),p_amount_eur_cents,trim(p_purpose),
      v_bytes,p_mime,p_filename,p_request_compensation)
    ON CONFLICT(project_id,id) DO NOTHING;
  IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM private.gi_real_expenses e
    WHERE e.project_id=p_project AND e.id=p_id AND e.author_id=auth.uid()
      AND e.amount_eur_cents=p_amount_eur_cents AND e.description=trim(p_purpose)
      AND e.receipt_bytes=v_bytes AND e.receipt_mime=p_mime AND e.receipt_filename=p_filename
      AND e.request_compensation=p_request_compensation)
    THEN RAISE EXCEPTION 'Expense request conflicts'; END IF;
  RETURN p_id;
END $$;
CREATE FUNCTION public.gi_real_submit_expense_receipt(p_project uuid,p_id uuid,p_amount_eur_cents integer,
  p_purpose text,p_receipt_base64 text,p_mime text,p_filename text,p_request_compensation boolean) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$
  SELECT private.gi_real_submit_expense_receipt(p_project,p_id,p_amount_eur_cents,
    p_purpose,p_receipt_base64,p_mime,p_filename,p_request_compensation)
$$;

CREATE FUNCTION private.gi_real_submit_expense(p_project uuid,p_id uuid,p_amount_eur_cents integer,p_description text,p_png_base64 text) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$
  SELECT private.gi_real_submit_expense_receipt(p_project,p_id,p_amount_eur_cents,
    p_description,p_png_base64,'image/png','receipt.png',true)
$$;
CREATE FUNCTION public.gi_real_submit_expense(p_project uuid,p_id uuid,p_amount_eur_cents integer,p_description text,p_png_base64 text) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$
  SELECT private.gi_real_submit_expense(p_project,p_id,p_amount_eur_cents,p_description,p_png_base64)
$$;

CREATE FUNCTION private.gi_real_review_expense(p_project uuid,p_id uuid,p_decision text,p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE THEN
    RAISE EXCEPTION 'Project review access required';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('accepted','declined') OR p_note IS NULL
     OR char_length(trim(p_note)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Invalid expense decision'; END IF;
  UPDATE private.gi_real_expenses e SET decision=p_decision,reviewer_id=auth.uid(),
    review_note=trim(p_note),reviewed_at=clock_timestamp()
    WHERE e.project_id=p_project AND e.id=p_id AND e.author_id<>auth.uid() AND e.decision IS NULL;
  IF FOUND OR EXISTS(SELECT 1 FROM private.gi_real_expenses e
    WHERE e.project_id=p_project AND e.id=p_id AND e.reviewer_id=auth.uid()
      AND e.decision=p_decision AND e.review_note=trim(p_note)) THEN RETURN true; END IF;
  RAISE EXCEPTION 'Expense not available for this review';
END $$;
CREATE FUNCTION public.gi_real_review_expense(p_project uuid,p_id uuid,p_decision text,p_note text) RETURNS boolean
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_review_expense(p_project,p_id,p_decision,p_note) $$;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('gi-real-receipts','gi-real-receipts',false,10485760,ARRAY['image/jpeg','image/png','application/pdf']);

CREATE TABLE private.gi_real_receipt_reservations(
 project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
 id uuid NOT NULL,
 author_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 object_name text UNIQUE NOT NULL DEFAULT gen_random_uuid()::text,
 filename text NOT NULL CHECK(char_length(filename) BETWEEN 1 AND 180
   AND btrim(filename)<>'' AND filename !~ '[[:cntrl:]/\\]'),
 mime_type text NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','application/pdf')),
 byte_count integer NOT NULL CHECK(byte_count BETWEEN 1 AND 10485760),
 claimed_sha256 bytea NOT NULL CHECK(octet_length(claimed_sha256)=32),
 PRIMARY KEY(project_id,id)
);
ALTER TABLE private.gi_real_receipt_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_receipt_reservations FROM PUBLIC,anon,authenticated;
ALTER TABLE private.gi_real_expenses ALTER COLUMN receipt_bytes DROP NOT NULL,
 ADD COLUMN receipt_object text UNIQUE REFERENCES private.gi_real_receipt_reservations(object_name),
 ADD COLUMN receipt_size integer CHECK(receipt_size BETWEEN 1 AND 10485760),
 ADD COLUMN receipt_claimed_sha256 bytea CHECK(octet_length(receipt_claimed_sha256)=32),
 ADD CHECK((receipt_bytes IS NOT NULL AND num_nonnulls(receipt_object,receipt_size,receipt_claimed_sha256)=0)
   OR (receipt_bytes IS NULL AND num_nonnulls(receipt_object,receipt_size,receipt_claimed_sha256)=3));
CREATE INDEX gi_real_expense_claim_scope ON private.gi_real_expenses(project_id,author_id,receipt_claimed_sha256)
 WHERE receipt_claimed_sha256 IS NOT NULL;

CREATE FUNCTION private.gi_real_reserve_receipt(p_project uuid,p_id uuid,p_filename text,p_mime text,p_size integer,p_sha256 text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.gi_real_receipt_reservations%ROWTYPE; v_hash bytea;
BEGIN
 IF private.gi_real_expense_access(p_project,'submit') IS NOT TRUE THEN RAISE EXCEPTION 'Project submission access required'; END IF;
 IF p_sha256 IS NULL OR p_sha256 COLLATE "C" !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid SHA-256 claim'; END IF;
 v_hash:=decode(p_sha256,'hex');
 INSERT INTO private.gi_real_receipt_reservations(project_id,id,author_id,filename,mime_type,byte_count,claimed_sha256)
 VALUES(p_project,p_id,auth.uid(),p_filename,p_mime,p_size,v_hash) ON CONFLICT(project_id,id) DO NOTHING;
 SELECT * INTO r FROM private.gi_real_receipt_reservations WHERE project_id=p_project AND id=p_id;
 IF private.gi_real_expense_access(p_project,'submit') IS NOT TRUE OR r.author_id IS DISTINCT FROM auth.uid()
    OR (r.filename,r.mime_type,r.byte_count,r.claimed_sha256) IS DISTINCT FROM (p_filename,p_mime,p_size,v_hash)
 THEN RAISE EXCEPTION 'Receipt reservation conflicts'; END IF;
 RETURN r.object_name;
END $$;
CREATE FUNCTION public.gi_real_reserve_receipt(p_project uuid,p_id uuid,p_filename text,p_mime text,p_size integer,p_sha256 text)
RETURNS text LANGUAGE sql SET search_path='' AS $$
 SELECT private.gi_real_reserve_receipt(p_project,p_id,p_filename,p_mime,p_size,p_sha256)
$$;

CREATE FUNCTION private.gi_real_receipt_upload_allowed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM private.gi_real_receipt_reservations r
   WHERE r.object_name=p_name AND r.author_id=auth.uid()
     AND private.gi_real_expense_access(r.project_id,'submit') IS TRUE
     AND NOT EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE e.project_id=r.project_id AND e.id=r.id))
$$;
CREATE POLICY gi_real_receipt_insert ON storage.objects FOR INSERT TO authenticated
 WITH CHECK(bucket_id='gi-real-receipts' AND private.gi_real_receipt_upload_allowed(name));
-- Only direct authenticated upload, not creation of a reusable signed upload URL.
CREATE POLICY gi_real_receipt_insert_guard ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(bucket_id<>'gi-real-receipts' OR (
   private.gi_real_receipt_upload_allowed(name) AND (
     current_setting('storage.operation',true) IN ('object.upload','storage.object.upload')
     -- Older Storage builds may set request scope but not an operation.
     -- Match only the exact raw upload route, never a signed-upload route.
     OR (nullif(current_setting('storage.operation',true),'') IS NULL
       AND current_setting('request.method',true)='POST'
       AND current_setting('request.path',true) IN (
         '/object/gi-real-receipts/'||name,'/storage/v1/object/gi-real-receipts/'||name)))));
-- Only exact authenticated object GETs qualify; listing and signing do not.
CREATE FUNCTION private.gi_real_receipt_download_allowed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT current_setting('request.method',true)='GET'
   AND split_part(current_setting('request.path',true),'?',1) IN (
     '/object/gi-real-receipts/'||p_name,
     '/object/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/gi-real-receipts/'||p_name,
     '/storage/v1/object/authenticated/gi-real-receipts/'||p_name)
   AND EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE e.receipt_object=p_name
     AND (private.gi_real_expense_access(e.project_id,'review') IS TRUE
       OR (e.author_id=auth.uid() AND private.gi_real_expense_access(e.project_id,'submit') IS TRUE)))
$$;
REVOKE ALL ON FUNCTION private.gi_real_receipt_download_allowed(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_receipt_download_allowed(text) TO authenticated;
CREATE POLICY gi_real_receipt_download ON storage.objects FOR SELECT TO authenticated
 USING(bucket_id='gi-real-receipts' AND private.gi_real_receipt_download_allowed(name));
CREATE POLICY gi_real_receipt_read_guard ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING(bucket_id<>'gi-real-receipts' OR private.gi_real_receipt_download_allowed(name));
CREATE POLICY gi_real_receipt_update_guard ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(bucket_id<>'gi-real-receipts') WITH CHECK(bucket_id<>'gi-real-receipts');
CREATE POLICY gi_real_receipt_delete_guard ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(bucket_id<>'gi-real-receipts');
CREATE POLICY gi_real_receipt_anon_guard ON storage.objects AS RESTRICTIVE FOR ALL TO anon
 USING(bucket_id<>'gi-real-receipts') WITH CHECK(bucket_id<>'gi-real-receipts');

CREATE FUNCTION private.gi_real_finalize_receipt(p_project uuid,p_id uuid,p_amount_eur_cents integer,p_purpose text,p_request_compensation boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.gi_real_receipt_reservations%ROWTYPE; m jsonb;
BEGIN
 IF private.gi_real_expense_access(p_project,'submit') IS NOT TRUE THEN RAISE EXCEPTION 'Project submission access required'; END IF;
 SELECT * INTO r FROM private.gi_real_receipt_reservations WHERE project_id=p_project AND id=p_id
   AND author_id=auth.uid() FOR UPDATE;
 IF NOT FOUND OR private.gi_real_expense_access(p_project,'submit') IS NOT TRUE THEN RAISE EXCEPTION 'Receipt reservation unavailable'; END IF;
 -- Storage metadata attests size and recorded type only, not a byte signature or digest.
 SELECT metadata INTO m FROM storage.objects WHERE bucket_id='gi-real-receipts' AND name=r.object_name;
 IF m->>'size' IS DISTINCT FROM r.byte_count::text OR m->>'mimetype' IS DISTINCT FROM r.mime_type
 THEN RAISE EXCEPTION 'Receipt upload incomplete or metadata mismatch'; END IF;
 INSERT INTO private.gi_real_expenses(project_id,id,author_id,amount_eur_cents,description,receipt_mime,
   receipt_filename,request_compensation,receipt_object,receipt_size,receipt_claimed_sha256)
 VALUES(p_project,p_id,auth.uid(),p_amount_eur_cents,btrim(p_purpose),r.mime_type,r.filename,
   p_request_compensation,r.object_name,r.byte_count,r.claimed_sha256) ON CONFLICT(project_id,id) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE e.project_id=p_project AND e.id=p_id
   AND e.author_id=auth.uid() AND e.receipt_object=r.object_name AND e.amount_eur_cents=p_amount_eur_cents
   AND e.description=btrim(p_purpose) AND e.request_compensation=p_request_compensation)
 THEN RAISE EXCEPTION 'Expense request conflicts'; END IF;
 RETURN p_id;
END $$;
CREATE FUNCTION public.gi_real_finalize_receipt(p_project uuid,p_id uuid,p_amount_eur_cents integer,p_purpose text,p_request_compensation boolean)
RETURNS uuid LANGUAGE sql SET search_path='' AS $$
 SELECT private.gi_real_finalize_receipt(p_project,p_id,p_amount_eur_cents,p_purpose,p_request_compensation)
$$;
REVOKE ALL ON FUNCTION private.gi_real_receipt_upload_allowed(text),
 private.gi_real_reserve_receipt(uuid,uuid,text,text,integer,text),public.gi_real_reserve_receipt(uuid,uuid,text,text,integer,text),
 private.gi_real_finalize_receipt(uuid,uuid,integer,text,boolean),public.gi_real_finalize_receipt(uuid,uuid,integer,text,boolean)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_receipt_upload_allowed(text),
 private.gi_real_reserve_receipt(uuid,uuid,text,text,integer,text),public.gi_real_reserve_receipt(uuid,uuid,text,text,integer,text),
 private.gi_real_finalize_receipt(uuid,uuid,integer,text,boolean),public.gi_real_finalize_receipt(uuid,uuid,integer,text,boolean)
 TO authenticated;

-- Receipt Workspace deployment preflight (design only; never apply this fixture to production).
-- 1. Review a separate additive migration: auth/session gate and project membership first;
--    private receipt Storage/reservation policies second; route and delivery tables, scoped
--    intake/status RPCs and private worker functions last. Install with the receipt rollout off.
--    Preserve existing receipt IDs and objects; do not enqueue historical receipts as a backfill.
-- 2. Provision (project_id,user_id)->route_key only for approved submitters. In worker-only
--    config resolve each route_key to an allowlisted Drive folder, spreadsheet, receipt tab
--    and fuel-journey tab. Pin route keys to destinations; use a new key for reroutes.
--    Keep Google identity credentials server-side; require explicit destination and access review.
-- 3. Before enabling intake, deploy a bounded queue poller with a dedicated database identity
--    and reviewed access only to queue-candidate keys and claim/advance functions. Require
--    exact private object reads with size, signature and SHA-256 verification before transfer.
--    Bound provider calls to finish before the lease expires. Reconcile ambiguous provider
--    writes using (project_id,receipt_id) and journey_id before retrying; write Sheets values
--    as RAW and acknowledge only after all rows required by the category are confirmed.
--    Before any provider mutation, persist a Drive files.generateIds allocation and
--    immutable receipt-row and optional journey-row slots keyed by the receipt/journey.
--    Enforce unique slots within each spreadsheet/tab; use separate protected receipt and
--    journey tabs. Do not sort, insert, delete, or recycle rows in the worker ranges.
--    Use the same Drive ID and exact Sheets ranges on every replay, including after a lost
--    acknowledgement. This fixture injects those allocations; it does not provision them.
-- 4. On the intended stack verify stale sessions, mapping, private bucket GET/list/sign
--    isolation, byte equality, duplicate replay, lease expiry, and Drive/Sheets ambiguity using
--    synthetic fixtures and injected transport. Verify retry/backlog monitoring without payload logs.
--    Roll back by disabling this intake and pausing the worker; retain queued rows and originals.
--    Do not open production until worker integration, preflight and operator review are complete.
-- Disposable Receipt Workspace intake. Routes are provisioned server-side only.
CREATE TABLE private.gi_real_receipt_routes(
 project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
 user_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 route_key text NOT NULL CHECK(route_key COLLATE "C" ~ '^[a-z0-9_-]{1,64}$'),
 PRIMARY KEY(project_id,user_id)
);
CREATE TABLE private.gi_real_receipt_delivery(
 project_id uuid NOT NULL,
 receipt_id uuid NOT NULL,
 -- Historical intake key: registry edits must not rewrite queued deliveries.
 registry_external_id private.gi_real_registry_id COLLATE "C" NOT NULL,
 route_key text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('non_fuel','fuel')),
 journey_id uuid,
 journey_linked boolean NOT NULL DEFAULT false CHECK(NOT journey_linked OR kind='fuel'),
 travel jsonb,
 receipt_on date NOT NULL CHECK(receipt_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 fuel_litres numeric CHECK(fuel_litres>0 AND fuel_litres<10000 AND scale(fuel_litres)<=3),
 vehicle_id uuid,
 CHECK(num_nonnulls(fuel_litres,vehicle_id)=CASE WHEN kind='fuel' THEN 2 ELSE 0 END),
 state text NOT NULL DEFAULT 'submitted' CHECK(state IN ('submitted','processing','drive_stored','sheets_recorded','retry')),
 submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 processing_at timestamptz,
 drive_stored_at timestamptz,
 sheets_recorded_at timestamptz,
 retry_after timestamptz,
 PRIMARY KEY(project_id,receipt_id),
 FOREIGN KEY(project_id,receipt_id) REFERENCES private.gi_real_expenses(project_id,id),
 CHECK((kind='fuel' AND journey_id IS NOT NULL AND travel IS NOT NULL)
    OR (kind='non_fuel' AND journey_id IS NULL AND travel IS NULL)),
 CHECK((state='submitted')=(processing_at IS NULL)),
 CHECK(state NOT IN ('drive_stored','sheets_recorded') OR drive_stored_at IS NOT NULL),
 CHECK(drive_stored_at IS NULL OR processing_at IS NOT NULL),
 CHECK((state='sheets_recorded')=(sheets_recorded_at IS NOT NULL)),
 CHECK((state='retry')=(retry_after IS NOT NULL))
);
ALTER TABLE private.gi_real_receipt_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_real_receipt_delivery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_receipt_routes,private.gi_real_receipt_delivery FROM PUBLIC,anon,authenticated;

-- Provisioned by the operator, never from receipt input. Keep the directory
-- independent of route rows so revoking a route needs no directory cleanup.
CREATE TABLE private.gi_real_receipt_vehicles(
 project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
 vehicle_id uuid NOT NULL,
 owner_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 label text NOT NULL CHECK(char_length(label) BETWEEN 1 AND 120 AND label=btrim(label)
   AND label COLLATE "C" !~ '[[:cntrl:]]' AND label COLLATE "C" ~ '[^[:space:]]'),
 active boolean NOT NULL DEFAULT false,
 PRIMARY KEY(project_id,vehicle_id)
);
ALTER TABLE private.gi_real_receipt_vehicles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_receipt_vehicles FROM PUBLIC,anon,authenticated;
CREATE INDEX gi_real_receipt_vehicles_owner ON private.gi_real_receipt_vehicles(project_id,owner_id) WHERE active;

CREATE FUNCTION private.gi_real_workspace_receipt_vehicles(p_project uuid)
RETURNS TABLE(vehicle_id uuid,label text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT v.vehicle_id,v.label FROM private.gi_real_receipt_vehicles v
 JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id)=(v.project_id,v.owner_id)
 JOIN private.gi_real_project_registry m ON m.project_id=v.project_id AND m.state='active'
 WHERE v.project_id=p_project AND v.owner_id=(SELECT auth.uid()) AND v.active
   AND (SELECT private.gi_real_expense_access(p_project,'submit')) IS TRUE
 ORDER BY v.label COLLATE "C",v.vehicle_id
$$;
CREATE FUNCTION public.gi_real_workspace_receipt_vehicles(p_project uuid)
RETURNS TABLE(vehicle_id uuid,label text) LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT * FROM private.gi_real_workspace_receipt_vehicles(p_project)
$$;
REVOKE ALL ON FUNCTION private.gi_real_workspace_receipt_vehicles(uuid),public.gi_real_workspace_receipt_vehicles(uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_workspace_receipt_vehicles(uuid),public.gi_real_workspace_receipt_vehicles(uuid)
 TO authenticated;

CREATE FUNCTION public.gi_real_workspace_receipt_journeys(p_project uuid,
 p_before_day text DEFAULT NULL,p_before_id uuid DEFAULT NULL)
RETURNS TABLE(journey_id uuid,vehicle_id uuid,purpose text,travel jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT d.journey_id,d.vehicle_id,e.description,d.travel
 FROM private.gi_real_receipt_delivery d
 JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
 JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(d.project_id,e.author_id,d.route_key)
 JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
 JOIN private.gi_real_receipt_vehicles v ON (v.project_id,v.vehicle_id,v.owner_id)=(d.project_id,d.vehicle_id,e.author_id)
 WHERE d.project_id=p_project AND e.author_id=(SELECT auth.uid())
   AND (SELECT private.gi_real_expense_access(p_project,'submit')) IS TRUE
   AND d.kind='fuel' AND NOT d.journey_linked AND m.state='active' AND v.active
   AND ((p_before_day IS NULL AND p_before_id IS NULL)
     OR (d.travel->>'travel_on',d.journey_id)<(p_before_day,p_before_id))
 ORDER BY d.travel->>'travel_on' DESC,d.journey_id DESC LIMIT 25
$$;
REVOKE ALL ON FUNCTION public.gi_real_workspace_receipt_journeys(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.gi_real_workspace_receipt_journeys(uuid,text,uuid) TO authenticated;

-- Only the original receipt creates the journey; linked receipts never create another root.
CREATE UNIQUE INDEX gi_real_receipt_journey_root ON private.gi_real_receipt_delivery(project_id,journey_id)
 WHERE NOT journey_linked AND journey_id IS NOT NULL;

CREATE FUNCTION private.gi_real_submit_workspace_receipt(p_project uuid,p_id uuid,p_expected_user uuid,
 p_amount_eur_cents integer,p_purpose text,p_request_compensation boolean,p_kind text,p_travel jsonb,
 p_receipt_base64 text,p_mime text,p_filename text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_route text; v_travel jsonb; v_day date; v_exp numeric;
 v_registry private.gi_real_registry_id; v_journey uuid;
BEGIN
 -- An authenticated request may outlive the token accepted at the HTTP boundary.
 v_exp:=CASE WHEN jsonb_typeof(auth.jwt()->'exp')='number' THEN (auth.jwt()->>'exp')::numeric END;
 IF v_exp IS NULL OR v_exp<=extract(epoch FROM clock_timestamp())
    OR p_expected_user IS NULL OR p_expected_user IS DISTINCT FROM auth.uid()
    OR private.gi_real_expense_access(p_project,'submit') IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Receipt Workspace submission unavailable';
 END IF;
 SELECT r.route_key INTO v_route FROM private.gi_real_receipt_routes r
   JOIN private.gi_real_project_registry m ON m.project_id=r.project_id AND m.state='active'
   WHERE r.project_id=p_project AND r.user_id=auth.uid() FOR SHARE OF r,m;
 IF NOT FOUND OR v_exp<=extract(epoch FROM clock_timestamp())
    OR private.gi_real_expense_access(p_project,'submit') IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Receipt Workspace submission unavailable';
 END IF;
 -- Keep the RPC signature: the intake object carries receipt fields plus, for
 -- fuel only, the existing journey fields. Store and compare them separately.
 DECLARE
   v_receipt_on date;
   v_litres numeric;
   v_vehicle uuid;
 BEGIN
 IF jsonb_typeof(p_travel) IS DISTINCT FROM 'object'
    OR p_travel->'receipt_confirmed' IS DISTINCT FROM 'true'::jsonb
    OR jsonb_typeof(p_travel->'receipt_on') IS DISTINCT FROM 'string'
    OR coalesce(p_travel->>'receipt_on','') COLLATE "C" !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
   RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Confirmed receipt date required';
 END IF;
 v_receipt_on:=(p_travel->>'receipt_on')::date;
 IF p_kind='fuel' THEN
   IF jsonb_typeof(p_travel->'fuel_litres') IS DISTINCT FROM 'number'
      OR coalesce(p_travel->>'fuel_litres','') COLLATE "C" !~ '^[0-9]{1,4}([.][0-9]{1,3})?$'
      OR jsonb_typeof(p_travel->'vehicle_id') IS DISTINCT FROM 'string'
      OR coalesce(p_travel->>'vehicle_id','') COLLATE "C" !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Valid fuel litres and vehicle required';
   END IF;
   v_litres:=(p_travel->>'fuel_litres')::numeric;
   v_vehicle:=(p_travel->>'vehicle_id')::uuid;
   IF v_litres<=0 THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Positive fuel litres required';
   END IF;
   PERFORM 1 FROM private.gi_real_receipt_vehicles v
     WHERE (v.project_id,v.vehicle_id,v.owner_id)=(p_project,v_vehicle,auth.uid()) AND v.active FOR SHARE;
   IF NOT FOUND THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Vehicle unavailable for this receipt';
   END IF;
   IF p_travel ? 'journey_id' THEN
     IF jsonb_typeof(p_travel->'journey_id') IS DISTINCT FROM 'string'
        OR (p_travel->>'journey_id') COLLATE "C" !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
       RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid confirmed journey reference';
     END IF;
     v_journey:=(p_travel->>'journey_id')::uuid;
   END IF;
   p_travel:=p_travel-ARRAY['fuel_litres','vehicle_id','journey_id'];
 END IF;
 p_travel:=nullif(p_travel-ARRAY['receipt_confirmed','receipt_on'],'{}'::jsonb);
 IF p_kind='fuel' THEN
   IF jsonb_typeof(p_travel) IS DISTINCT FROM 'object' THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Confirmed fuel travel required';
   END IF;
   IF p_travel - ARRAY['confirmed','travel_on','origin','destination','distance_m'] <> '{}'::jsonb
      OR p_travel->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(p_travel->'travel_on') IS DISTINCT FROM 'string'
      OR coalesce(p_travel->>'travel_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR jsonb_typeof(p_travel->'origin') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_travel->'destination') IS DISTINCT FROM 'string'
      OR char_length(p_travel->>'origin') NOT BETWEEN 1 AND 160
      OR char_length(p_travel->>'destination') NOT BETWEEN 1 AND 160
      OR p_travel->>'origin' !~ '[^[:space:]]' OR p_travel->>'destination' !~ '[^[:space:]]'
      OR p_travel->>'origin' ~ '[[:cntrl:]]' OR p_travel->>'destination' ~ '[[:cntrl:]]'
      OR jsonb_typeof(p_travel->'distance_m') IS DISTINCT FROM 'number'
      OR p_travel->>'distance_m' !~ '^[1-9][0-9]{0,6}$' THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid fuel travel';
   END IF;
   v_day:=(p_travel->>'travel_on')::date;
   v_travel:=p_travel || jsonb_build_object('travel_on',to_char(v_day,'YYYY-MM-DD'),
     'origin',btrim(p_travel->>'origin'),'destination',btrim(p_travel->>'destination'));
 ELSIF p_kind IS DISTINCT FROM 'non_fuel' OR p_travel IS NOT NULL THEN
   RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid receipt category or travel';
 END IF;
 IF p_receipt_base64 IS NULL THEN
   IF num_nonnulls(p_mime,p_filename)<>0 THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Use reserved receipt metadata';
   END IF;
   PERFORM private.gi_real_finalize_receipt(p_project,p_id,p_amount_eur_cents,p_purpose,p_request_compensation);
 ELSE
   PERFORM private.gi_real_submit_expense_receipt(p_project,p_id,p_amount_eur_cents,p_purpose,
     p_receipt_base64,p_mime,p_filename,p_request_compensation);
 END IF;
 -- The active registry row is already locked FOR SHARE by route lookup.
 SELECT m.external_id INTO STRICT v_registry FROM private.gi_real_project_registry m
   WHERE m.project_id=p_project AND m.state='active';
 -- A caller may select an existing journey, but cannot supply its identity or
 -- alter the snapshot that determines the shared Sheets row.
 IF v_journey IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM private.gi_real_receipt_delivery d
   JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
   WHERE (d.project_id,d.journey_id,e.author_id)=(p_project,v_journey,auth.uid())
     AND NOT d.journey_linked AND d.route_key=v_route AND d.registry_external_id=v_registry
     AND d.vehicle_id=v_vehicle AND d.travel=v_travel AND e.description=btrim(p_purpose)) THEN
   RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Confirmed journey unavailable for this receipt';
 END IF;
 INSERT INTO private.gi_real_receipt_delivery(project_id,receipt_id,registry_external_id,route_key,kind,
   journey_id,journey_linked,travel,receipt_on,fuel_litres,vehicle_id)
 VALUES(p_project,p_id,v_registry,v_route,p_kind,
   CASE WHEN p_kind='fuel' THEN coalesce(v_journey,gen_random_uuid()) END,
   v_journey IS NOT NULL,v_travel,v_receipt_on,v_litres,v_vehicle)
 ON CONFLICT(project_id,receipt_id) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery d
     WHERE d.project_id=p_project AND d.receipt_id=p_id AND d.route_key=v_route AND d.kind=p_kind
       AND d.registry_external_id=v_registry
       AND CASE WHEN v_journey IS NULL THEN NOT d.journey_linked
                ELSE d.journey_linked AND d.journey_id=v_journey END
       AND (d.travel,d.receipt_on,d.fuel_litres,d.vehicle_id)
           IS NOT DISTINCT FROM (v_travel,v_receipt_on,v_litres,v_vehicle)) THEN
   RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Receipt delivery request conflicts';
 END IF;
 RETURN p_id;
 END;
END $$;
CREATE FUNCTION public.gi_real_submit_workspace_receipt(p_project uuid,p_id uuid,p_expected_user uuid,
 p_amount_eur_cents integer,p_purpose text,p_request_compensation boolean,p_kind text,p_travel jsonb,
 p_receipt_base64 text,p_mime text,p_filename text) RETURNS uuid
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT private.gi_real_submit_workspace_receipt(p_project,p_id,p_expected_user,p_amount_eur_cents,p_purpose,
   p_request_compensation,p_kind,p_travel,p_receipt_base64,p_mime,p_filename)
$$;
REVOKE ALL ON FUNCTION private.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text),
 public.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text),
 public.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text) TO authenticated;

-- Only disclose which submit-capable projects are routed for the current user.
CREATE FUNCTION private.gi_real_workspace_receipt_projects() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(array_agg(r.project_id ORDER BY r.project_id),'{}'::uuid[])
 FROM private.gi_real_receipt_routes r
 JOIN private.gi_real_project_registry m ON m.project_id=r.project_id AND m.state='active'
 WHERE r.user_id=auth.uid() AND private.gi_real_expense_access(r.project_id,'submit') IS TRUE
$$;
CREATE FUNCTION public.gi_real_workspace_receipt_projects() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT private.gi_real_workspace_receipt_projects()
$$;
REVOKE ALL ON FUNCTION private.gi_real_workspace_receipt_projects(),public.gi_real_workspace_receipt_projects()
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_workspace_receipt_projects(),public.gi_real_workspace_receipt_projects()
 TO authenticated;

-- Disposable worker boundary. No public RPC or browser grants.
ALTER TABLE private.gi_real_receipt_delivery ADD COLUMN lease_id uuid,
 ADD COLUMN lease_until timestamptz, ADD COLUMN drive_ref text,
 ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 5),
 ADD CHECK((lease_id IS NULL)=(lease_until IS NULL)),
 ADD CHECK((state='processing' AND lease_id IS NOT NULL) OR state='drive_stored'
   OR (state<>'processing' AND lease_id IS NULL)),
 ADD CHECK((drive_stored_at IS NULL)=(drive_ref IS NULL));

CREATE FUNCTION private.gi_real_claim_receipt_delivery(p_project uuid,p_receipt uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidate AS (
   SELECT d.project_id,d.receipt_id FROM private.gi_real_receipt_delivery d
   JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
   JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(e.project_id,e.author_id,d.route_key)
   JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
     AND m.state='active'
   WHERE (d.project_id,d.receipt_id)=(p_project,p_receipt)
     AND EXISTS(SELECT 1 FROM private.gi_real_case_gate WHERE singleton AND expenses_enabled)
     AND d.attempt_count<5
     AND (d.state='submitted' OR (d.state='retry' AND d.retry_after<=clock_timestamp())
       OR (d.state IN ('processing','drive_stored') AND d.lease_until<=clock_timestamp()))
   FOR UPDATE OF d SKIP LOCKED FOR SHARE OF m
 ), claimed AS (
   UPDATE private.gi_real_receipt_delivery d
   -- Count a lease when granted, including attempts whose worker never reports a result.
   SET attempt_count=d.attempt_count+1,
       state=CASE WHEN d.drive_ref IS NULL THEN 'processing' ELSE 'drive_stored' END,
       processing_at=coalesce(d.processing_at,clock_timestamp()),retry_after=NULL,
       lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes'
   FROM candidate c WHERE (d.project_id,d.receipt_id)=(c.project_id,c.receipt_id)
   RETURNING d.*
 )
 SELECT jsonb_build_object('project_id',d.project_id,'receipt_id',d.receipt_id,'journey_id',d.journey_id,
   'kind',d.kind,'travel',d.travel,'route_key',d.route_key,'state',d.state,'lease_id',d.lease_id,
   'lease_until',d.lease_until,'drive_ref',d.drive_ref,'mime',e.receipt_mime,'filename',e.receipt_filename,
   'amount_eur_cents',e.amount_eur_cents,'purpose',e.description,'request_compensation',e.request_compensation,
   'owner_id',e.author_id,'registry_external_id',d.registry_external_id,
   'receipt_on',to_char(d.receipt_on,'YYYY-MM-DD'),'fuel_litres',d.fuel_litres,'vehicle_id',d.vehicle_id,
   'original_base64',encode(e.receipt_bytes,'base64'),'storage_object',e.receipt_object,
   'storage_bucket',CASE WHEN e.receipt_object IS NOT NULL THEN 'gi-real-receipts' END,
   'size',coalesce(e.receipt_size,octet_length(e.receipt_bytes)),
   'sha256',encode(coalesce(e.receipt_sha256,e.receipt_claimed_sha256),'hex'))
 FROM claimed d JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
$$;

CREATE FUNCTION private.gi_real_advance_receipt_delivery(p_project uuid,p_receipt uuid,p_lease uuid,
 p_next text,p_drive_ref text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE private.gi_real_receipt_delivery d SET state=p_next,
   drive_ref=coalesce(p_drive_ref,d.drive_ref),
   drive_stored_at=CASE WHEN p_next='drive_stored' THEN clock_timestamp() ELSE d.drive_stored_at END,
   sheets_recorded_at=CASE WHEN p_next='sheets_recorded' THEN clock_timestamp() END,
   retry_after=CASE WHEN p_next='retry' THEN clock_timestamp()+interval '1 minute' END,
   lease_id=CASE WHEN p_next='drive_stored' THEN d.lease_id END,
   lease_until=CASE WHEN p_next='drive_stored' THEN d.lease_until END
 WHERE (d.project_id,d.receipt_id)=(p_project,p_receipt)
   AND d.lease_id=p_lease AND d.lease_until>clock_timestamp()
   AND EXISTS(SELECT 1 FROM private.gi_real_case_gate WHERE singleton AND expenses_enabled)
   AND EXISTS(SELECT 1 FROM private.gi_real_project_registry m
     WHERE (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
       AND m.state='active' FOR SHARE OF m)
   AND EXISTS(SELECT 1 FROM private.gi_real_expenses e JOIN private.gi_real_receipt_routes r
     ON (r.project_id,r.user_id)=(e.project_id,e.author_id)
     WHERE (e.project_id,e.id)=(d.project_id,d.receipt_id) AND r.route_key=d.route_key)
   AND ((p_next='drive_stored' AND d.state='processing' AND p_drive_ref COLLATE "C" ~ '^[A-Za-z0-9_-]{1,180}$')
     OR (p_next='sheets_recorded' AND d.state='drive_stored' AND p_drive_ref IS NULL)
     OR (p_next='retry' AND d.state IN ('processing','drive_stored') AND p_drive_ref IS NULL));
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION private.gi_real_claim_receipt_delivery(uuid,uuid),
 private.gi_real_advance_receipt_delivery(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Exact owner check under the caller's verified JWT; no worker data or mutation.
CREATE FUNCTION public.gi_real_can_trigger_receipt(p_project uuid,p_receipt uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(CASE WHEN jsonb_typeof(auth.jwt()->'exp')='number'
   THEN (auth.jwt()->>'exp')::numeric>extract(epoch FROM clock_timestamp()) END,false)
 AND private.gi_real_expense_access(p_project,'submit') IS TRUE
 AND EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery d
   JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
   JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(d.project_id,e.author_id,d.route_key)
   JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
   WHERE (d.project_id,d.receipt_id,e.author_id)=(p_project,p_receipt,auth.uid()) AND m.state='active')
$$;
REVOKE ALL ON FUNCTION public.gi_real_can_trigger_receipt(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.gi_real_can_trigger_receipt(uuid,uuid) TO authenticated;

CREATE TABLE private.gi_real_receipt_drive_allocations(
 allocation_key text PRIMARY KEY CHECK(octet_length(allocation_key) BETWEEN 1 AND 1024),
 binding text NOT NULL CHECK(octet_length(binding) BETWEEN 1 AND 2048),
 drive_id text NOT NULL UNIQUE CHECK(drive_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$')
);
ALTER TABLE private.gi_real_receipt_drive_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_receipt_drive_allocations FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.gi_real_receipt_delivery ADD COLUMN workspace_drive_target jsonb;

-- Operator-provisioned personal sheet targets, separate from browser intake.
CREATE TABLE private.gi_real_receipt_fuel_sheets(
 project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
 owner_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 route_key text NOT NULL,
 active boolean NOT NULL DEFAULT false,
 target jsonb NOT NULL CHECK(jsonb_typeof(target)='object'
   AND coalesce(target->>'spreadsheetId','') COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 PRIMARY KEY(project_id,owner_id,route_key)
);
CREATE TABLE private.gi_real_receipt_sheet_markers(
 project_id uuid NOT NULL,
 owner_id uuid NOT NULL,
 journey_id uuid NOT NULL,
 marker_id integer GENERATED ALWAYS AS IDENTITY UNIQUE,
 spreadsheet_id text NOT NULL,
 binding text NOT NULL CHECK(binding COLLATE "C" ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(project_id,owner_id,journey_id)
);
ALTER TABLE private.gi_real_receipt_fuel_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_real_receipt_sheet_markers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_receipt_fuel_sheets,private.gi_real_receipt_sheet_markers
 FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.gi_real_receipt_delivery ADD COLUMN workspace_sheet_target jsonb;

-- Server-only receipt boundary. The release operator grants EXECUTE only on
-- this function to a dedicated database login; the login needs no table grants.
CREATE FUNCTION private.gi_real_run_original(p_project uuid,p_receipt uuid,p_owner uuid,p_lease uuid,
 p_op text,p_data jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_target jsonb; v_result jsonb; v_parts jsonb; v_binding jsonb;
 v_key text; v_date date; v_mime text; v_size integer; v_hash text;
 v_year text; v_month text; v_parent text; v_name text;
 v_expense_key text:=format('["receipt-workspace:v1","expense","%s_%s"]',p_project,p_receipt);
 v_months constant text[]:=ARRAY['sausis','vasaris','kovas','balandis','gegužė','birželis',
   'liepa','rugpjūtis','rugsėjis','spalis','lapkritis','gruodis'];
BEGIN
 SELECT d.workspace_drive_target,d.receipt_on,e.receipt_mime,
   coalesce(e.receipt_size,octet_length(e.receipt_bytes)),
   encode(coalesce(e.receipt_sha256,e.receipt_claimed_sha256),'hex')
 INTO v_target,v_date,v_mime,v_size,v_hash FROM private.gi_real_receipt_delivery d
 JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
 JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(d.project_id,e.author_id,d.route_key)
 JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
 JOIN private.gi_real_expense_members s ON (s.project_id,s.user_id)=(d.project_id,e.author_id) AND s.permission='submit'
 JOIN public.gi_profiles u ON u.id=e.author_id
 JOIN private.gi_real_case_gate g ON g.singleton AND g.expenses_enabled
 WHERE (d.project_id,d.receipt_id,e.author_id)=(p_project,p_receipt,p_owner)
   AND m.state='active'
   AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
   AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=u.id AND a.suspended)
   AND (p_op='claim' OR (d.lease_id=p_lease AND d.lease_until>clock_timestamp()))
 FOR UPDATE OF d SKIP LOCKED FOR SHARE OF r,m,s,u,g;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_op IN ('check','finish','fuel_target','reserve_sheet','checkpoint_drive','finish_sheets') THEN
   DECLARE
     job private.gi_real_receipt_delivery%ROWTYPE;
     target jsonb;
   BEGIN
     SELECT * INTO STRICT job FROM private.gi_real_receipt_delivery
       WHERE (project_id,receipt_id)=(p_project,p_receipt);
     IF job.kind='fuel' THEN
       IF p_op='finish' OR v_target IS NULL THEN RETURN NULL; END IF;
       PERFORM 1 FROM private.gi_real_receipt_vehicles v
         WHERE (v.project_id,v.vehicle_id,v.owner_id)=(p_project,job.vehicle_id,p_owner) AND v.active FOR SHARE;
       IF NOT FOUND THEN RETURN NULL; END IF;
       SELECT f.target INTO target FROM private.gi_real_receipt_fuel_sheets f
         WHERE (f.project_id,f.owner_id,f.route_key)=(p_project,p_owner,job.route_key) AND f.active FOR SHARE;
       IF NOT FOUND OR (job.workspace_sheet_target IS NOT NULL AND job.workspace_sheet_target IS DISTINCT FROM target)
         THEN RETURN NULL; END IF;
       IF p_op='fuel_target' THEN
         UPDATE private.gi_real_receipt_delivery SET workspace_sheet_target=target
           WHERE (project_id,receipt_id)=(p_project,p_receipt) AND workspace_sheet_target IS NULL;
         RETURN target;
       END IF;
       IF job.workspace_sheet_target IS NULL THEN RETURN NULL; END IF;
       CASE p_op
       WHEN 'check' THEN RETURN 'true'::jsonb;
       WHEN 'reserve_sheet' THEN
         IF p_data->>'book' IS DISTINCT FROM target->>'spreadsheetId'
            OR coalesce(p_data->>'binding','') COLLATE "C" !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
         INSERT INTO private.gi_real_receipt_sheet_markers(project_id,owner_id,journey_id,spreadsheet_id,binding)
         SELECT p_project,p_owner,job.journey_id,target->>'spreadsheetId',p_data->>'binding'
         WHERE NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_sheet_markers a
           WHERE (a.project_id,a.owner_id,a.journey_id)=(p_project,p_owner,job.journey_id))
         ON CONFLICT(project_id,owner_id,journey_id) DO NOTHING;
         SELECT jsonb_build_object('id',a.marker_id,'binding',a.binding) INTO v_result
         FROM private.gi_real_receipt_sheet_markers a
         WHERE (a.project_id,a.owner_id,a.journey_id)=(p_project,p_owner,job.journey_id)
           AND (a.spreadsheet_id,a.binding)=(target->>'spreadsheetId',p_data->>'binding');
         RETURN v_result;
       WHEN 'checkpoint_drive' THEN
         IF NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_drive_allocations a
           WHERE a.allocation_key=v_expense_key AND a.drive_id=p_data->>'id') THEN RETURN NULL; END IF;
         IF job.state='drive_stored' THEN RETURN to_jsonb(job.drive_ref=p_data->>'id'); END IF;
         RETURN to_jsonb(private.gi_real_advance_receipt_delivery(p_project,p_receipt,p_lease,'drive_stored',p_data->>'id'));
       WHEN 'finish_sheets' THEN
         IF NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_sheet_markers a
           WHERE (a.project_id,a.owner_id,a.journey_id)=(p_project,p_owner,job.journey_id)
             AND a.spreadsheet_id=target->>'spreadsheetId' AND a.marker_id::text=p_data->>'id'
             AND a.binding=p_data->>'binding') THEN RETURN NULL; END IF;
         RETURN to_jsonb(private.gi_real_advance_receipt_delivery(p_project,p_receipt,p_lease,'sheets_recorded',NULL));
       END CASE;
     ELSIF p_op NOT IN ('check','finish') THEN RETURN NULL;
     END IF;
   END;
 END IF;
 CASE p_op
 WHEN 'claim' THEN RETURN private.gi_real_claim_receipt_delivery(p_project,p_receipt);
 WHEN 'pin' THEN
   IF jsonb_typeof(p_data) IS DISTINCT FROM 'array' OR jsonb_array_length(p_data)<>2
      OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_data) v(id)
                WHERE id IS NULL OR id COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$') THEN RETURN NULL; END IF;
   IF v_target IS NOT NULL AND v_target IS DISTINCT FROM p_data THEN RETURN NULL; END IF;
   UPDATE private.gi_real_receipt_delivery SET workspace_drive_target=p_data
     WHERE (project_id,receipt_id)=(p_project,p_receipt) AND workspace_drive_target IS NULL;
   RETURN 'true'::jsonb;
 WHEN 'check' THEN RETURN to_jsonb(v_target IS NOT NULL);
 WHEN 'reserve' THEN
   v_key:=p_data->>'key';
   IF v_target IS NULL OR coalesce(octet_length(v_key),0) NOT BETWEEN 1 AND 1024
      OR coalesce(octet_length(p_data->>'binding'),0) NOT BETWEEN 1 AND 2048 THEN RETURN NULL; END IF;
   BEGIN
     v_parts:=v_key::jsonb;
     v_binding:=(p_data->>'binding')::jsonb;
   EXCEPTION WHEN data_exception THEN RETURN NULL;
   END;
   IF v_key=v_expense_key THEN
     IF coalesce(v_binding->>2,'') COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$'
        OR v_binding IS DISTINCT FROM jsonb_build_array(v_target->>0,v_target->>1,
          v_binding->>2,to_char(v_date,'YYYY-MM-DD'),v_mime,v_size,v_hash) THEN RETURN NULL; END IF;
   ELSE
     v_parent:=v_parts->>3;
     v_name:=v_parts->>4;
     v_year:=to_char(v_date,'YYYY')||' m.';
     v_month:=to_char(v_date,'MM')||'. '||v_months[extract(month FROM v_date)::integer];
     -- The adapter verifies the month parent's ancestry in Drive; here restrict
     -- allocations to the canonical folder keys for this route and receipt date.
     IF coalesce(v_parent,'') COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$'
        OR v_name IS NULL
        OR NOT ((v_name=v_year AND v_parent=v_target->>1) OR (v_name=v_month AND v_parent<>v_target->>1))
        OR v_key IS DISTINCT FROM format('["receipt-workspace:v1","folder",%s,%s,%s]',
          to_json(v_target->>0),to_json(v_parent),to_json(v_name))
        OR v_binding IS DISTINCT FROM '["application/vnd.google-apps.folder"]'::jsonb THEN RETURN NULL; END IF;
   END IF;
   IF p_data->>'id' IS NOT NULL THEN
     INSERT INTO private.gi_real_receipt_drive_allocations(allocation_key,binding,drive_id)
     VALUES(p_data->>'key',p_data->>'binding',p_data->>'id') ON CONFLICT(allocation_key) DO NOTHING;
   END IF;
   SELECT jsonb_build_object('id',a.drive_id,'binding',a.binding) INTO v_result
   FROM private.gi_real_receipt_drive_allocations a
   WHERE a.allocation_key=v_key AND a.binding=p_data->>'binding';
   RETURN v_result;
 WHEN 'finish' THEN
   IF v_target IS NULL OR NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_drive_allocations a
      WHERE a.allocation_key=v_expense_key AND a.drive_id=p_data->>'id') THEN RETURN NULL; END IF;
   IF private.gi_real_advance_receipt_delivery(p_project,p_receipt,p_lease,
      'drive_stored',p_data->>'id') IS NOT TRUE THEN RETURN NULL; END IF;
   UPDATE private.gi_real_receipt_delivery SET lease_id=NULL,lease_until=NULL
     WHERE (project_id,receipt_id)=(p_project,p_receipt);
   RETURN 'true'::jsonb;
 WHEN 'retry' THEN
   IF private.gi_real_advance_receipt_delivery(p_project,p_receipt,p_lease,'retry',NULL) IS NOT TRUE THEN
     RETURN NULL;
   END IF;
   IF EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery d
     WHERE (d.project_id,d.receipt_id)=(p_project,p_receipt) AND d.attempt_count=5) THEN
     RETURN '"operator_attention"'::jsonb;
   END IF;
   RETURN 'true'::jsonb;
 ELSE RETURN NULL;
 END CASE;
END $$;
REVOKE ALL ON FUNCTION private.gi_real_run_original(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- One recovery claim per call, under the same owner and lease boundary as direct delivery.
CREATE INDEX gi_real_receipt_recovery_due ON private.gi_real_receipt_delivery
 (project_id,route_key,registry_external_id,(coalesce(retry_after,lease_until,submitted_at)),receipt_id)
 WHERE state='submitted' OR state='retry' OR lease_id IS NOT NULL;
CREATE FUNCTION private.gi_real_claim_due_original(p_project uuid,p_owner uuid,p_route text,p_registry text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_receipt uuid; v_now timestamptz:=clock_timestamp();
BEGIN
 SELECT d.receipt_id INTO v_receipt FROM private.gi_real_receipt_delivery d
 JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
 JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(d.project_id,e.author_id,d.route_key)
 JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
 JOIN private.gi_real_expense_members s ON (s.project_id,s.user_id)=(d.project_id,e.author_id) AND s.permission='submit'
 JOIN public.gi_profiles u ON u.id=e.author_id
 WHERE d.project_id=p_project AND e.author_id=p_owner AND d.route_key=p_route AND d.registry_external_id=p_registry
   AND m.state='active' AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
   AND EXISTS(SELECT 1 FROM private.gi_real_case_gate WHERE singleton AND expenses_enabled)
   AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=u.id AND a.suspended)
   AND d.attempt_count<5
   AND (d.state='submitted' OR d.state='retry' OR d.lease_id IS NOT NULL)
   AND (d.state='submitted' OR (d.state='retry' AND d.retry_after<=v_now)
     OR (d.state IN ('processing','drive_stored') AND d.lease_until<=v_now))
   AND (d.kind='non_fuel' OR (
     EXISTS(SELECT 1 FROM private.gi_real_receipt_vehicles v
       WHERE (v.project_id,v.vehicle_id,v.owner_id)=(p_project,d.vehicle_id,p_owner) AND v.active)
     AND EXISTS(SELECT 1 FROM private.gi_real_receipt_fuel_sheets f
       WHERE (f.project_id,f.owner_id,f.route_key)=(p_project,p_owner,p_route) AND f.active
         AND (d.workspace_sheet_target IS NULL OR d.workspace_sheet_target=f.target))))
 ORDER BY coalesce(d.retry_after,d.lease_until,d.submitted_at),d.receipt_id
 LIMIT 1 FOR UPDATE OF d SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN private.gi_real_run_original(p_project,v_receipt,p_owner,NULL,'claim',NULL);
END $$;
REVOKE ALL ON FUNCTION private.gi_real_claim_due_original(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Operator-provisioned Auth identities have no GI memberships. A JWT alone
-- cannot read originals: each read also requires the exact live lease.
CREATE TABLE private.gi_real_receipt_recovery_readers(
 auth_user_id uuid NOT NULL REFERENCES auth.users(id),
 project_id uuid NOT NULL REFERENCES private.gi_real_expense_projects(id),
 owner_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 route_key text NOT NULL CHECK(route_key COLLATE "C" ~ '^[a-z0-9_-]{1,64}$'),
 PRIMARY KEY(auth_user_id,project_id,owner_id,route_key)
);
ALTER TABLE private.gi_real_receipt_recovery_readers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_receipt_recovery_readers FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.gi_real_receipt_recovery_read_allowed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT current_setting('request.method',true)='GET'
   AND split_part(current_setting('request.path',true),'?',1) IN (
     '/object/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/authenticated/gi-real-receipts/'||p_name)
   AND EXISTS(
     SELECT 1 FROM private.gi_real_expenses e
     JOIN private.gi_real_receipt_delivery d ON (d.project_id,d.receipt_id)=(e.project_id,e.id)
     JOIN private.gi_real_receipt_recovery_readers a
       ON (a.project_id,a.owner_id,a.route_key)=(d.project_id,e.author_id,d.route_key)
     JOIN private.gi_real_receipt_routes r
       ON (r.project_id,r.user_id,r.route_key)=(d.project_id,e.author_id,d.route_key)
     JOIN private.gi_real_project_registry m
       ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
     JOIN private.gi_real_expense_members s
       ON (s.project_id,s.user_id)=(d.project_id,e.author_id) AND s.permission='submit'
     JOIN public.gi_profiles u ON u.id=e.author_id
     JOIN private.gi_real_case_gate g ON g.singleton AND g.expenses_enabled
     WHERE e.receipt_object=p_name AND a.auth_user_id=auth.uid() AND m.state='active'
       AND d.state IN ('processing','drive_stored') AND d.lease_until>clock_timestamp()
       AND d.workspace_drive_target IS NOT NULL
       AND d.lease_id::text=(nullif(current_setting('request.headers',true),'')::jsonb->>'x-gi-receipt-lease')
       AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
       AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls c WHERE c.user_id=u.id AND c.suspended)
       AND (d.kind='non_fuel' OR (
         EXISTS(SELECT 1 FROM private.gi_real_receipt_vehicles v
           WHERE (v.project_id,v.vehicle_id,v.owner_id)=(d.project_id,d.vehicle_id,e.author_id) AND v.active)
         AND EXISTS(SELECT 1 FROM private.gi_real_receipt_fuel_sheets f
           WHERE (f.project_id,f.owner_id,f.route_key)=(d.project_id,e.author_id,d.route_key)
             AND f.active AND f.target=d.workspace_sheet_target))))
$$;
REVOKE ALL ON FUNCTION private.gi_real_receipt_recovery_read_allowed(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_real_receipt_recovery_read_allowed(text) TO authenticated;
CREATE POLICY gi_real_receipt_recovery_download ON storage.objects FOR SELECT TO authenticated
 USING(bucket_id='gi-real-receipts' AND private.gi_real_receipt_recovery_read_allowed(name));
ALTER POLICY gi_real_receipt_read_guard ON storage.objects USING (
 bucket_id<>'gi-real-receipts' OR private.gi_real_receipt_download_allowed(name)
 OR private.gi_real_receipt_recovery_read_allowed(name));

CREATE INDEX gi_real_expense_original_scope ON private.gi_real_expenses(project_id,author_id,receipt_sha256);

-- Lists never include bytes or hashes. A match never crosses projects or authors.
-- An exact, authorized lookup can retrieve the original.
CREATE FUNCTION private.gi_real_project_expenses(p_project uuid,p_id uuid,p_after uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',e.id,'project_id',e.project_id,'author_id',e.author_id,
    'amount_eur_cents',e.amount_eur_cents,'description',e.description,'submitted_at',e.submitted_at,
    'state',coalesce(e.decision,'submitted'),
    'review_note',e.review_note,'reviewed_at',e.reviewed_at,
    'purpose',e.description,'receipt_mime',e.receipt_mime,'receipt_filename',e.receipt_filename,
    'request_compensation',e.request_compensation,
    'duplicate_original',EXISTS(SELECT 1 FROM private.gi_real_expenses d
      WHERE d.project_id=e.project_id AND d.author_id=e.author_id AND d.id<>e.id
        AND d.receipt_sha256=e.receipt_sha256))
    || CASE WHEN (SELECT private.gi_real_expense_access(p_project,'review')) IS TRUE THEN
      jsonb_build_object('reviewer_id',e.reviewer_id) ELSE '{}'::jsonb END
    || CASE WHEN e.receipt_object IS NOT NULL THEN
      jsonb_build_object('receipt_storage',true,'receipt_size',e.receipt_size,
        'duplicate_claimed_sha256',EXISTS(SELECT 1 FROM private.gi_real_expenses d
          WHERE d.project_id=e.project_id AND d.author_id=e.author_id AND d.id<>e.id
            AND (d.receipt_claimed_sha256=e.receipt_claimed_sha256 OR d.receipt_sha256=e.receipt_claimed_sha256)))
      ELSE '{}'::jsonb END
    || CASE WHEN p_id IS NOT NULL AND e.receipt_object IS NOT NULL THEN
      jsonb_build_object('receipt_storage_path',e.receipt_object)
      ELSE '{}'::jsonb END
    || CASE WHEN p_id IS NOT NULL AND e.receipt_bytes IS NOT NULL THEN
      jsonb_build_object('receipt_base64',replace(encode(e.receipt_bytes,'base64'),chr(10),''))
      || CASE WHEN e.receipt_mime='image/png' THEN jsonb_build_object('png_base64',encode(e.receipt_bytes,'base64'))
         ELSE '{}'::jsonb END
      ELSE '{}'::jsonb END
    || CASE WHEN d.receipt_id IS NOT NULL THEN jsonb_build_object('delivery',jsonb_build_object(
      'state',CASE WHEN d.attempt_count=5 AND (d.state='retry'
        OR (d.state IN ('processing','drive_stored') AND d.lease_until<=statement_timestamp()))
        THEN 'operator_attention' ELSE d.state END,
      'kind',d.kind,'journey_id',d.journey_id,'submitted_at',d.submitted_at,
      'processing_at',d.processing_at,'drive_stored_at',d.drive_stored_at,
      'sheets_recorded_at',d.sheets_recorded_at,
      'retry_after',CASE WHEN d.attempt_count<5 THEN d.retry_after END)) ELSE '{}'::jsonb END
  FROM private.gi_real_expenses e
  LEFT JOIN private.gi_real_receipt_delivery d ON d.project_id=e.project_id AND d.receipt_id=e.id
  WHERE e.project_id=p_project AND (p_id IS NULL OR e.id=p_id) AND (p_after IS NULL OR e.id>p_after)
    AND ((SELECT private.gi_real_expense_access(p_project,'review'))
      OR (e.author_id=auth.uid() AND (SELECT private.gi_real_expense_access(p_project,'submit'))))
  ORDER BY e.id LIMIT 25
$$;
CREATE FUNCTION public.gi_real_project_expenses(p_project uuid,p_id uuid,p_after uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT * FROM private.gi_real_project_expenses(p_project,p_id,p_after) $$;

DO $$
DECLARE sch text; sig text;
BEGIN
  FOREACH sch IN ARRAY ARRAY['private','public'] LOOP
    FOREACH sig IN ARRAY ARRAY['gi_real_submit_expense(uuid,uuid,integer,text,text)',
      'gi_real_submit_expense_receipt(uuid,uuid,integer,text,text,text,text,boolean)',
      'gi_real_review_expense(uuid,uuid,text,text)','gi_real_project_expenses(uuid,uuid,uuid)'] LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',sch,sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO authenticated',sch,sig);
    END LOOP;
  END LOOP;
END $$;

-- III.1: internal official-letter review, disposable acceptance prototype only.
-- Each transition appends a full snapshot; approval is neither signature nor dispatch.
CREATE TABLE public.gi_real_letter_versions(
 letter_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 request_id uuid NOT NULL,
 case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
 incident_id uuid,
 author_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 actor_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 action text NOT NULL CHECK(action IN ('save','submit','return','approve')),
 recipient text NOT NULL CHECK(char_length(recipient) BETWEEN 1 AND 240),
 subject text NOT NULL CHECK(char_length(subject) BETWEEN 1 AND 180),
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 12000),
 note text,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(letter_id,revision),
 UNIQUE(letter_id,request_id),
 FOREIGN KEY(incident_id,case_id) REFERENCES public.gi_real_incidents(id,case_id),
 CHECK((action='return' AND note IS NOT NULL AND char_length(note) BETWEEN 1 AND 2000)
       OR (action<>'return' AND note IS NULL))
);
CREATE INDEX gi_real_letter_case ON public.gi_real_letter_versions(case_id,letter_id,revision DESC) WHERE incident_id IS NULL;
CREATE INDEX gi_real_letter_incident ON public.gi_real_letter_versions(incident_id,letter_id,revision DESC) WHERE incident_id IS NOT NULL;
ALTER TABLE public.gi_real_letter_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gi_real_letter_versions FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.gi_real_letter_versions TO authenticated;
CREATE POLICY gi_real_letter_staff_read ON public.gi_real_letter_versions FOR SELECT TO authenticated
 USING ((SELECT private.gi_real_staff()));

CREATE FUNCTION public.gi_real_scope_letters(p_scope text,p_target uuid,p_after uuid)
RETURNS SETOF public.gi_real_letter_versions LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT DISTINCT ON (v.letter_id) v.* FROM public.gi_real_letter_versions v
 WHERE ((p_scope='case' AND v.case_id=p_target AND v.incident_id IS NULL)
        OR (p_scope='incident' AND v.incident_id=p_target))
   AND (p_after IS NULL OR v.letter_id>p_after)
 ORDER BY v.letter_id,v.revision DESC LIMIT 12
$$;

CREATE FUNCTION private.gi_real_letter_change(p_scope text,p_target uuid,p_letter uuid,p_request uuid,
 p_revision integer,p_action text,p_recipient text,p_subject text,p_body text,p_note text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_case uuid; v_incident uuid; v_actor uuid:=auth.uid(); v_author uuid;
 v_staff boolean:=private.gi_real_staff() IS TRUE;
 latest public.gi_real_letter_versions%ROWTYPE;
 prior public.gi_real_letter_versions%ROWTYPE;
BEGIN
 IF v_staff THEN
   v_case:=private.gi_real_scope_case(p_scope,p_target);
 ELSIF p_action IS NULL OR p_action NOT IN ('save','submit')
    OR private.gi_real_volunteer_letter_access(p_scope,p_target) IS NOT TRUE THEN
   RAISE EXCEPTION 'Scoped letter author access required';
 ELSIF p_scope='case' THEN
   v_case:=p_target;
 ELSE
   SELECT case_id INTO v_case FROM public.gi_real_incidents WHERE id=p_target;
 END IF;
 IF p_scope='incident' THEN v_incident:=p_target; END IF;
 IF p_letter IS NULL OR p_request IS NULL OR p_revision IS NULL OR p_revision<0
    OR p_action IS NULL OR p_action NOT IN ('save','submit','return','approve')
    THEN RAISE EXCEPTION 'Invalid letter action'; END IF;
 IF p_action='save' THEN
   IF COALESCE(char_length(btrim(p_recipient)),0) NOT BETWEEN 1 AND 240
      OR COALESCE(char_length(btrim(p_subject)),0) NOT BETWEEN 1 AND 180
      OR COALESCE(char_length(btrim(p_body)),0) NOT BETWEEN 1 AND 12000
      THEN RAISE EXCEPTION 'Recipient, subject and body required'; END IF;
 ELSIF num_nonnulls(p_recipient,p_subject,p_body)<>0 THEN
   RAISE EXCEPTION 'Review and submission cannot edit letter text';
 END IF;
 IF (p_action='return' AND COALESCE(char_length(btrim(p_note)),0) NOT BETWEEN 1 AND 2000)
    OR (p_action<>'return' AND p_note IS NOT NULL) THEN RAISE EXCEPTION 'Invalid review note'; END IF;

 -- Serialize creation, retries and competing decisions even before a first row exists.
 PERFORM pg_advisory_xact_lock(hashtextextended('gi_real_letter:'||p_letter::text,0));
 -- Recheck after waiting, before reading history or honoring an idempotent retry.
 IF (v_staff AND private.gi_real_staff() IS NOT TRUE)
    OR (NOT v_staff AND private.gi_real_volunteer_letter_access(p_scope,p_target) IS NOT TRUE)
   THEN RAISE EXCEPTION 'Letter access no longer available'; END IF;
 SELECT * INTO latest FROM public.gi_real_letter_versions
   WHERE letter_id=p_letter ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND THEN
   IF p_revision<>0 OR p_action<>'save' THEN RAISE EXCEPTION 'Unknown letter'; END IF;
   v_author:=v_actor;
 ELSE
   IF latest.case_id IS DISTINCT FROM v_case OR latest.incident_id IS DISTINCT FROM v_incident
     THEN RAISE EXCEPTION 'Unknown letter in scope'; END IF;
   v_author:=latest.author_id;
   IF (p_action IN ('save','submit') AND v_actor<>v_author)
      OR (p_action IN ('return','approve') AND v_actor=v_author)
     THEN RAISE EXCEPTION 'Letter author and reviewer must be distinct'; END IF;
   SELECT * INTO prior FROM public.gi_real_letter_versions WHERE letter_id=p_letter AND request_id=p_request;
   IF FOUND THEN
     IF prior.actor_id=v_actor AND prior.revision-1=p_revision AND prior.action=p_action
        AND prior.note IS NOT DISTINCT FROM btrim(p_note)
        AND (p_action<>'save' OR (prior.recipient=btrim(p_recipient)
             AND prior.subject=btrim(p_subject) AND prior.body=btrim(p_body))) THEN RETURN prior.revision; END IF;
     RAISE EXCEPTION 'Letter request already used';
   END IF;
   IF latest.revision<>p_revision THEN RAISE EXCEPTION 'Letter revision changed'; END IF;
   IF NOT ((p_action='save' AND latest.action IN ('save','return'))
        OR (p_action='submit' AND latest.action='save')
        OR (p_action IN ('return','approve') AND latest.action='submit'))
     THEN RAISE EXCEPTION 'Invalid letter transition'; END IF;
 END IF;
 INSERT INTO public.gi_real_letter_versions(letter_id,revision,request_id,case_id,incident_id,author_id,actor_id,action,recipient,subject,body,note)
 VALUES(p_letter,p_revision+1,p_request,v_case,v_incident,v_author,v_actor,p_action,
        COALESCE(btrim(p_recipient),latest.recipient),COALESCE(btrim(p_subject),latest.subject),
        COALESCE(btrim(p_body),latest.body),btrim(p_note));
 RETURN p_revision+1;
END $$;
CREATE FUNCTION public.gi_real_letter_change(p_scope text,p_target uuid,p_letter uuid,p_request uuid,
 p_revision integer,p_action text,p_recipient text,p_subject text,p_body text,p_note text)
RETURNS integer LANGUAGE sql SET search_path='' AS $$
 SELECT private.gi_real_letter_change(p_scope,p_target,p_letter,p_request,p_revision,p_action,p_recipient,p_subject,p_body,p_note)
$$;
REVOKE ALL ON FUNCTION public.gi_real_scope_letters(text,uuid,uuid),
 private.gi_real_letter_change(text,uuid,uuid,uuid,integer,text,text,text,text,text),
 public.gi_real_letter_change(text,uuid,uuid,uuid,integer,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gi_real_scope_letters(text,uuid,uuid),
 private.gi_real_letter_change(text,uuid,uuid,uuid,integer,text,text,text,text,text),
 public.gi_real_letter_change(text,uuid,uuid,uuid,integer,text,text,text,text,text) TO authenticated;

ALTER TABLE public.gi_real_case_events DROP CONSTRAINT gi_real_case_events_event_type_check;
ALTER TABLE public.gi_real_case_events ADD CHECK(event_type IN ('created','status_changed','incident_added','contact_added','work_granted','work_revoked','full_access_granted','full_access_revoked','link_added','link_removed','evidence_reserved'));

ALTER TABLE public.gi_real_links ADD COLUMN purpose text NOT NULL DEFAULT 'reference'
 CHECK(purpose IN ('reference','response'));

CREATE FUNCTION private.gi_real_add_link(p_id uuid,p_scope text,p_target uuid,p_kind text,p_external text,p_title text,p_purpose text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_incident uuid; v_id uuid; old public.gi_real_links%ROWTYPE;
BEGIN
 v_case:=private.gi_real_scope_case(p_scope,p_target);
 IF p_scope='incident' THEN v_incident:=p_target; END IF;
 INSERT INTO public.gi_real_links(id,case_id,incident_id,source_kind,external_id,title,added_by,purpose)
 VALUES(p_id,CASE WHEN p_scope='case' THEN v_case END,v_incident,p_kind,p_external,trim(p_title),auth.uid(),p_purpose)
 ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN
  SELECT * INTO old FROM public.gi_real_links WHERE id=p_id;
  IF old.case_id IS DISTINCT FROM (CASE WHEN p_scope='case' THEN v_case END) OR old.incident_id IS DISTINCT FROM v_incident
    OR old.source_kind IS DISTINCT FROM p_kind OR old.external_id IS DISTINCT FROM p_external OR old.title IS DISTINCT FROM trim(p_title)
    OR old.purpose IS DISTINCT FROM p_purpose OR old.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Link reference already used'; END IF;
  RETURN old.id;
 END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(v_case,v_incident,auth.uid(),'link_added');
 RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_add_link(p_id uuid,p_scope text,p_target uuid,p_kind text,p_external text,p_title text,p_purpose text DEFAULT 'reference') RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_add_link(p_id,p_scope,p_target,p_kind,p_external,p_title,p_purpose) $$;

CREATE FUNCTION private.gi_real_remove_link(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_incident uuid;
BEGIN
 IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
 UPDATE public.gi_real_links SET removed_at=clock_timestamp() WHERE id=p_id AND removed_at IS NULL RETURNING case_id,incident_id INTO v_case,v_incident;
 IF NOT FOUND THEN RETURN false; END IF;
 IF v_case IS NULL THEN SELECT case_id INTO v_case FROM public.gi_real_incidents WHERE id=v_incident; END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(v_case,v_incident,auth.uid(),'link_removed');
 RETURN true;
END $$;
CREATE FUNCTION public.gi_real_remove_link(p_id uuid) RETURNS boolean
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_remove_link(p_id) $$;

CREATE FUNCTION private.gi_real_reserve_evidence(p_id uuid,p_scope text,p_target uuid,p_filename text,p_mime text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_incident uuid; v_name text; v_ext text; v_id uuid; old public.gi_real_evidence%ROWTYPE;
BEGIN
 v_case:=private.gi_real_scope_case(p_scope,p_target);
 IF p_scope='incident' THEN v_incident:=p_target; END IF;
 v_ext:=CASE p_mime WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp' WHEN 'application/pdf' THEN 'pdf' END;
 IF p_id IS NULL OR v_ext IS NULL THEN RAISE EXCEPTION 'Unsupported evidence type'; END IF;
 v_name:=p_scope||'/'||p_target::text||'/'||p_id::text||'.'||v_ext;
 INSERT INTO public.gi_real_evidence(id,case_id,incident_id,filename,mime_type,object_name,added_by)
 VALUES(p_id,CASE WHEN p_scope='case' THEN v_case END,v_incident,trim(p_filename),p_mime,v_name,auth.uid())
 ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN
  SELECT * INTO old FROM public.gi_real_evidence WHERE id=p_id;
  IF old.object_name IS DISTINCT FROM v_name OR old.filename IS DISTINCT FROM trim(p_filename) OR old.mime_type IS DISTINCT FROM p_mime
   THEN RAISE EXCEPTION 'Evidence reference already used'; END IF;
  RETURN old.object_name;
 END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(v_case,v_incident,auth.uid(),'evidence_reserved');
 RETURN v_name;
END $$;
CREATE FUNCTION public.gi_real_reserve_evidence(p_id uuid,p_scope text,p_target uuid,p_filename text,p_mime text) RETURNS text
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_reserve_evidence(p_id,p_scope,p_target,p_filename,p_mime) $$;

DO $$
DECLARE sch text; sig text;
BEGIN
 FOREACH sch IN ARRAY ARRAY['private','public'] LOOP
  FOREACH sig IN ARRAY ARRAY['gi_real_add_link(uuid,text,uuid,text,text,text,text)','gi_real_remove_link(uuid)','gi_real_reserve_evidence(uuid,text,uuid,text,text)'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',sch,sig);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO authenticated',sch,sig);
  END LOOP;
 END LOOP;
END $$;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('gi-real-evidence','gi-real-evidence',false,10485760,ARRAY['image/jpeg','image/png','image/webp','application/pdf']);

CREATE FUNCTION private.gi_real_evidence_allowed(p_name text,p_upload boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_cases_enabled() AND EXISTS(
   SELECT 1 FROM public.gi_real_evidence e WHERE e.object_name=p_name AND
    CASE WHEN p_upload THEN private.gi_real_staff() AND e.added_by=auth.uid()
     ELSE (e.case_id IS NOT NULL AND private.gi_real_can_read_case(e.case_id))
       OR (e.incident_id IS NOT NULL AND private.gi_real_can_read_incident(e.incident_id)) END)
$$;
REVOKE ALL ON FUNCTION private.gi_real_evidence_allowed(text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_evidence_allowed(text,boolean) TO authenticated;
CREATE POLICY gi_real_evidence_download ON storage.objects FOR SELECT TO authenticated
 USING (bucket_id='gi-real-evidence' AND private.gi_real_evidence_allowed(name,false));
CREATE POLICY gi_real_evidence_upload ON storage.objects FOR INSERT TO authenticated
 WITH CHECK (bucket_id='gi-real-evidence' AND private.gi_real_evidence_allowed(name,true));
-- Defense in depth if another bucket later adds permissive storage policies.
CREATE POLICY gi_real_evidence_read_guard ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING (bucket_id<>'gi-real-evidence' OR private.gi_real_evidence_allowed(name,false));
CREATE POLICY gi_real_evidence_insert_guard ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (bucket_id<>'gi-real-evidence' OR private.gi_real_evidence_allowed(name,true));
CREATE POLICY gi_real_evidence_update_guard ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (bucket_id<>'gi-real-evidence') WITH CHECK (bucket_id<>'gi-real-evidence');
CREATE POLICY gi_real_evidence_delete_guard ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING (bucket_id<>'gi-real-evidence');


-- Selective sharing is a distinct entitlement. Full access does not silently
-- change these saved selections; revoking full access preserves explicit partial access.
CREATE TABLE private.gi_real_partial_access(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 case_id uuid REFERENCES public.gi_real_cases(id),
 incident_id uuid REFERENCES public.gi_real_incidents(id),
 categories text[] NOT NULL DEFAULT '{}'::text[]
   CHECK(cardinality(categories)<=7 AND array_position(categories,NULL) IS NULL AND
         categories <@ ARRAY['description','photos','documents','tasks','emails','history','contacts']::text[]),
 changed_by uuid NOT NULL REFERENCES public.gi_profiles(id),
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(num_nonnulls(case_id,incident_id)=1)
);
CREATE UNIQUE INDEX gi_real_partial_case_unique ON private.gi_real_partial_access(user_id,case_id) WHERE case_id IS NOT NULL;
CREATE UNIQUE INDEX gi_real_partial_incident_unique ON private.gi_real_partial_access(user_id,incident_id) WHERE incident_id IS NOT NULL;
ALTER TABLE private.gi_real_partial_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_partial_access FROM PUBLIC,anon,authenticated;

ALTER TABLE public.gi_real_case_events ADD COLUMN previous_categories text[], ADD COLUMN access_categories text[];
ALTER TABLE public.gi_real_case_events DROP CONSTRAINT gi_real_case_events_event_type_check;
ALTER TABLE public.gi_real_case_events ADD CHECK(event_type IN ('created','status_changed','incident_added','contact_added','work_granted','work_revoked','full_access_granted','full_access_revoked','link_added','link_removed','evidence_reserved','partial_access_changed'));

CREATE FUNCTION private.gi_real_can_read_case_category(p_case uuid,p_category text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_can_read_case(p_case) OR (
    private.gi_real_cases_enabled() AND private.gi_role()='volunteer' AND EXISTS(
      SELECT 1 FROM private.gi_real_partial_access a
      WHERE a.user_id=auth.uid() AND a.case_id=p_case AND p_category=ANY(a.categories)))
$$;
CREATE FUNCTION private.gi_real_can_read_incident_category(p_incident uuid,p_category text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_can_read_incident(p_incident) OR (
    private.gi_real_cases_enabled() AND private.gi_role()='volunteer' AND EXISTS(
      SELECT 1 FROM public.gi_real_incidents i JOIN private.gi_real_partial_access a
        ON (a.incident_id=i.id OR a.case_id=i.case_id)
      WHERE i.id=p_incident AND a.user_id=auth.uid() AND p_category=ANY(a.categories)))
$$;
REVOKE ALL ON FUNCTION private.gi_real_can_read_case_category(uuid,text),private.gi_real_can_read_incident_category(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_can_read_case_category(uuid,text),private.gi_real_can_read_incident_category(uuid,text) TO authenticated;

CREATE POLICY gi_real_partial_case_description ON public.gi_real_cases FOR SELECT TO authenticated
 USING (private.gi_real_can_read_case_category(id,'description'));
CREATE POLICY gi_real_partial_incident_description ON public.gi_real_incidents FOR SELECT TO authenticated
 USING (private.gi_real_can_read_incident_category(id,'description'));
CREATE POLICY gi_real_partial_contacts ON public.gi_real_case_contacts FOR SELECT TO authenticated
 USING (private.gi_real_can_read_case_category(case_id,'contacts'));
CREATE POLICY gi_real_partial_history ON public.gi_real_case_events FOR SELECT TO authenticated
 USING (private.gi_real_can_read_case_category(case_id,'history') OR
   (incident_id IS NOT NULL AND private.gi_real_can_read_incident_category(incident_id,'history')));

CREATE FUNCTION private.gi_real_set_partial_access(p_scope text,p_target uuid,p_user uuid,p_categories text[])
RETURNS text[] LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_incident uuid; v_id bigint; v_old text[]; v_new text[]; v_role text; v_state text;
BEGIN
 v_case:=private.gi_real_scope_case(p_scope,p_target);
 IF p_user IS NULL OR p_categories IS NULL OR cardinality(p_categories)>7
    OR array_position(p_categories,NULL) IS NOT NULL
    OR NOT(p_categories <@ ARRAY['description','photos','documents','tasks','emails','history','contacts']::text[])
 THEN RAISE EXCEPTION 'Invalid access categories'; END IF;
 IF p_scope='incident' THEN v_incident:=p_target; END IF;
 v_new:=ARRAY(SELECT DISTINCT x FROM unnest(p_categories) AS u(x) ORDER BY x);
 SELECT role,registration_state INTO v_role,v_state FROM public.gi_profiles WHERE id=p_user FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown GI member'; END IF;
 IF cardinality(v_new)>0 AND (v_role<>'volunteer' OR v_state<>'active'
     OR NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=p_user AND u.email_confirmed_at IS NOT NULL)
     OR EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p_user AND a.suspended))
 THEN RAISE EXCEPTION 'Eligible active volunteer required'; END IF;
 SELECT id,categories INTO v_id,v_old FROM private.gi_real_partial_access
 WHERE user_id=p_user AND ((p_scope='case' AND case_id=p_target) OR (p_scope='incident' AND incident_id=p_target));
 v_old:=coalesce(v_old,'{}'::text[]);
 IF v_new=v_old THEN RETURN v_new; END IF;
 IF v_id IS NULL THEN
   INSERT INTO private.gi_real_partial_access(user_id,case_id,incident_id,categories,changed_by)
     VALUES(p_user,CASE WHEN p_scope='case' THEN v_case END,v_incident,v_new,auth.uid());
 ELSE
   UPDATE private.gi_real_partial_access SET categories=v_new,changed_by=auth.uid(),changed_at=clock_timestamp() WHERE id=v_id;
 END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,target_user,event_type,previous_categories,access_categories)
 VALUES(v_case,v_incident,auth.uid(),p_user,'partial_access_changed',v_old,v_new);
 RETURN v_new;
END $$;
CREATE FUNCTION public.gi_real_set_partial_access(p_scope text,p_target uuid,p_user uuid,p_categories text[])
RETURNS text[] LANGUAGE sql SET search_path='' AS $$
 SELECT private.gi_real_set_partial_access(p_scope,p_target,p_user,p_categories)
$$;

CREATE FUNCTION private.gi_real_partial_access_state(p_scope text,p_target uuid,p_user uuid)
RETURNS TABLE(direct_categories text[],inherited_categories text[]) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid;
BEGIN
 v_case:=private.gi_real_scope_case(p_scope,p_target);
 IF p_user IS NULL THEN RAISE EXCEPTION 'Member required'; END IF;
 RETURN QUERY SELECT coalesce((SELECT a.categories FROM private.gi_real_partial_access a WHERE a.user_id=p_user AND
     ((p_scope='case' AND a.case_id=p_target) OR (p_scope='incident' AND a.incident_id=p_target))),'{}'::text[]),
   coalesce((SELECT a.categories FROM private.gi_real_partial_access a WHERE p_scope='incident' AND a.user_id=p_user AND a.case_id=v_case),'{}'::text[]);
END $$;
CREATE FUNCTION public.gi_real_partial_access_state(p_scope text,p_target uuid,p_user uuid)
RETURNS TABLE(direct_categories text[],inherited_categories text[]) LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT * FROM private.gi_real_partial_access_state(p_scope,p_target,p_user)
$$;
DO $$
DECLARE sch text; sig text;
BEGIN
 FOREACH sch IN ARRAY ARRAY['private','public'] LOOP
  FOREACH sig IN ARRAY ARRAY['gi_real_set_partial_access(text,uuid,uuid,text[])','gi_real_partial_access_state(text,uuid,uuid)'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',sch,sig);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO authenticated',sch,sig);
  END LOOP;
 END LOOP;
END $$;

-- Documents and email references are different categories; photos do not
-- unlock PDFs. Read bytes only when the same category authorizes metadata.
CREATE FUNCTION private.gi_real_resource_read(p_case uuid,p_incident uuid,p_category text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT (p_case IS NOT NULL AND private.gi_real_can_read_case_category(p_case,p_category))
    OR (p_incident IS NOT NULL AND private.gi_real_can_read_incident_category(p_incident,p_category))
$$;
REVOKE ALL ON FUNCTION private.gi_real_resource_read(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_resource_read(uuid,uuid,text) TO authenticated;
ALTER POLICY gi_real_links_read ON public.gi_real_links USING (
 (removed_at IS NULL OR private.gi_real_staff()) AND
 private.gi_real_resource_read(case_id,incident_id,CASE WHEN source_kind='gmail_thread' THEN 'emails' ELSE 'documents' END));
ALTER POLICY gi_real_evidence_read ON public.gi_real_evidence USING (
 private.gi_real_resource_read(case_id,incident_id,CASE WHEN mime_type='application/pdf' THEN 'documents' ELSE 'photos' END));
CREATE OR REPLACE FUNCTION private.gi_real_evidence_allowed(p_name text,p_upload boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_cases_enabled() AND EXISTS(
  SELECT 1 FROM public.gi_real_evidence e WHERE e.object_name=p_name AND
    CASE WHEN p_upload THEN private.gi_real_staff() AND e.added_by=auth.uid()
    ELSE private.gi_real_resource_read(e.case_id,e.incident_id,CASE WHEN e.mime_type='application/pdf' THEN 'documents' ELSE 'photos' END) END)
$$;
CREATE OR REPLACE FUNCTION private.gi_real_staff_work(p_case uuid)
RETURNS TABLE(id uuid,case_id uuid,assignee uuid,title text,instructions text,due_at timestamptz,granted_by uuid,granted_at timestamptz,revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT w.id,w.case_id,w.assignee,w.title,w.instructions,w.due_at,w.granted_by,w.granted_at,w.revoked_at
  FROM private.gi_real_case_work w WHERE private.gi_real_can_read_case_category(p_case,'tasks') AND w.case_id=p_case
  ORDER BY w.granted_at,w.id LIMIT 100
$$;


-- Letter enablement is independent of document sharing and work assignment.
-- A case enablement does not enable incident letters; enable each scope explicitly.
CREATE TABLE private.gi_real_letter_enabled_volunteers(
 user_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 case_id uuid REFERENCES public.gi_real_cases(id),
 incident_id uuid REFERENCES public.gi_real_incidents(id),
 CHECK(num_nonnulls(case_id,incident_id)=1),
 UNIQUE(user_id,case_id),
 UNIQUE(user_id,incident_id)
);
ALTER TABLE private.gi_real_letter_enabled_volunteers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_letter_enabled_volunteers FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_real_set_letter_enabled(p_scope text,p_target uuid,p_user uuid,p_enabled boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM private.gi_real_scope_case(p_scope,p_target);
 IF private.gi_real_staff() IS NOT TRUE OR p_user IS NULL OR p_enabled IS NULL THEN
   RAISE EXCEPTION 'GI staff and explicit letter enablement required';
 END IF;
 PERFORM 1 FROM public.gi_profiles WHERE id=p_user FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown GI member'; END IF;
 IF p_enabled THEN
   IF NOT EXISTS(SELECT 1 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
      WHERE p.id=p_user AND p.role='volunteer' AND p.registration_state='active'
        AND u.email_confirmed_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p_user AND a.suspended)
     THEN RAISE EXCEPTION 'Eligible active volunteer required'; END IF;
   INSERT INTO private.gi_real_letter_enabled_volunteers(user_id,case_id,incident_id)
   VALUES(p_user,CASE WHEN p_scope='case' THEN p_target END,CASE WHEN p_scope='incident' THEN p_target END)
   ON CONFLICT DO NOTHING;
 ELSE
   DELETE FROM private.gi_real_letter_enabled_volunteers e WHERE e.user_id=p_user
     AND ((p_scope='case' AND e.case_id=p_target) OR (p_scope='incident' AND e.incident_id=p_target));
 END IF;
 RETURN p_enabled;
END $$;
CREATE FUNCTION public.gi_real_set_letter_enabled(p_scope text,p_target uuid,p_user uuid,p_enabled boolean)
RETURNS boolean LANGUAGE sql SET search_path='' AS $$
 SELECT private.gi_real_set_letter_enabled(p_scope,p_target,p_user,p_enabled)
$$;
REVOKE ALL ON FUNCTION private.gi_real_set_letter_enabled(text,uuid,uuid,boolean),
 public.gi_real_set_letter_enabled(text,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_set_letter_enabled(text,uuid,uuid,boolean),
 public.gi_real_set_letter_enabled(text,uuid,uuid,boolean) TO authenticated;

CREATE FUNCTION private.gi_real_volunteer_letter_access(p_scope text,p_target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_cases_enabled() IS TRUE
   AND private.gi_role()='volunteer'
   AND EXISTS(SELECT 1 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
     WHERE p.id=auth.uid() AND p.role='volunteer' AND p.registration_state='active'
       AND u.email_confirmed_at IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=auth.uid() AND a.suspended)
   AND EXISTS(SELECT 1 FROM private.gi_real_letter_enabled_volunteers e WHERE e.user_id=auth.uid()
     AND ((p_scope='case' AND e.case_id=p_target) OR (p_scope='incident' AND e.incident_id=p_target)))
   AND (CASE p_scope
       WHEN 'case' THEN private.gi_real_can_read_case_category(p_target,'documents')
       WHEN 'incident' THEN private.gi_real_can_read_incident_category(p_target,'documents')
       ELSE false END
     OR EXISTS(SELECT 1 FROM private.gi_real_case_work w WHERE w.assignee=auth.uid() AND w.revoked_at IS NULL
       AND ((p_scope='case' AND w.case_id=p_target AND w.incident_id IS NULL)
         OR (p_scope='incident' AND w.incident_id=p_target))))
$$;
REVOKE ALL ON FUNCTION private.gi_real_volunteer_letter_access(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_volunteer_letter_access(text,uuid) TO authenticated;
-- With no member argument, expose only the caller's effective volunteer permission.
-- Staff inspecting a selected member get the exact saved flag, not inherited access.
CREATE FUNCTION private.gi_real_letter_access_state(p_scope text,p_target uuid,p_user uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_user IS NULL THEN
   RETURN private.gi_real_volunteer_letter_access(p_scope,p_target) IS TRUE;
 END IF;
 IF private.gi_real_staff() IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='GI staff access required';
 END IF;
 PERFORM private.gi_real_scope_case(p_scope,p_target);
 RETURN EXISTS(SELECT 1 FROM private.gi_real_letter_enabled_volunteers e WHERE e.user_id=p_user
   AND ((p_scope='case' AND e.case_id=p_target) OR (p_scope='incident' AND e.incident_id=p_target)));
END $$;
CREATE FUNCTION public.gi_real_letter_access_state(p_scope text,p_target uuid,p_user uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT private.gi_real_letter_access_state(p_scope,p_target,p_user)
$$;
REVOKE ALL ON FUNCTION private.gi_real_letter_access_state(text,uuid,uuid),
 public.gi_real_letter_access_state(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_letter_access_state(text,uuid,uuid),
 public.gi_real_letter_access_state(text,uuid,uuid) TO authenticated;

CREATE POLICY gi_real_letter_own_read ON public.gi_real_letter_versions FOR SELECT TO authenticated
 USING (author_id=(SELECT auth.uid()) AND private.gi_real_volunteer_letter_access(
   CASE WHEN incident_id IS NULL THEN 'case' ELSE 'incident' END,coalesce(incident_id,case_id)));

-- Incident-specific contacts and work share the existing case tables;
-- composite foreign keys prevent mismatched parent/sibling associations.
CREATE INDEX gi_real_contact_incident ON public.gi_real_case_contacts(incident_id) WHERE incident_id IS NOT NULL;
CREATE INDEX gi_real_work_incident ON private.gi_real_case_work(incident_id) WHERE incident_id IS NOT NULL;
CREATE POLICY gi_real_incident_contact_read ON public.gi_real_case_contacts FOR SELECT TO authenticated
 USING (incident_id IS NOT NULL AND private.gi_real_can_read_incident_category(incident_id,'contacts'));

CREATE FUNCTION private.gi_real_add_incident_contact(p_id uuid,p_incident uuid,p_details text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_id uuid; existing public.gi_real_case_contacts%ROWTYPE;
BEGIN
 v_case:=private.gi_real_scope_case('incident',p_incident);
 INSERT INTO public.gi_real_case_contacts(id,case_id,incident_id,contact_details,created_by)
 VALUES(p_id,v_case,p_incident,trim(p_details),auth.uid()) ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN
   SELECT * INTO existing FROM public.gi_real_case_contacts WHERE id=p_id;
   IF existing.incident_id IS DISTINCT FROM p_incident OR existing.contact_details IS DISTINCT FROM trim(p_details)
     THEN RAISE EXCEPTION 'Contact reference already used'; END IF;
   RETURN existing.id;
 END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(v_case,p_incident,auth.uid(),'contact_added');
 RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_add_incident_contact(p_id uuid,p_incident uuid,p_details text) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_add_incident_contact(p_id,p_incident,p_details) $$;

CREATE FUNCTION private.gi_real_grant_incident_work(p_id uuid,p_incident uuid,p_assignee uuid,p_title text,p_instructions text,p_due timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_id uuid; existing private.gi_real_case_work%ROWTYPE;
BEGIN
 v_case:=private.gi_real_scope_case('incident',p_incident);
 PERFORM 1 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
   WHERE p.id=p_assignee AND p.role='volunteer' AND p.registration_state='active'
     AND u.email_confirmed_at IS NOT NULL FOR UPDATE OF p;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p_assignee AND a.suspended)
   THEN RAISE EXCEPTION 'Eligible active volunteer required'; END IF;
 INSERT INTO private.gi_real_case_work(id,case_id,incident_id,assignee,title,instructions,due_at,granted_by)
 VALUES(p_id,v_case,p_incident,p_assignee,trim(p_title),trim(p_instructions),p_due,auth.uid())
 ON CONFLICT(id) DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN
   SELECT * INTO existing FROM private.gi_real_case_work WHERE id=p_id;
   IF existing.incident_id IS DISTINCT FROM p_incident OR existing.assignee IS DISTINCT FROM p_assignee
      OR existing.title IS DISTINCT FROM trim(p_title) OR existing.instructions IS DISTINCT FROM trim(p_instructions)
      OR existing.due_at IS DISTINCT FROM p_due OR existing.revoked_at IS NOT NULL
     THEN RAISE EXCEPTION 'Work reference already used'; END IF;
   RETURN existing.id;
 END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(v_case,p_incident,auth.uid(),'work_granted');
 RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_grant_incident_work(p_id uuid,p_incident uuid,p_assignee uuid,p_title text,p_instructions text,p_due timestamptz) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_grant_incident_work(p_id,p_incident,p_assignee,p_title,p_instructions,p_due) $$;

-- Scoped, paginated list for the card. Case scope includes child work only
-- when case-wide tasks access is granted; incident-only grant never widens it.
CREATE FUNCTION private.gi_real_scope_work(p_scope text,p_target uuid,p_after uuid,p_limit integer)
RETURNS TABLE(id uuid,case_id uuid,incident_id uuid,assignee uuid,title text,instructions text,due_at timestamptz,granted_by uuid,granted_at timestamptz,revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT w.id,w.case_id,w.incident_id,w.assignee,w.title,w.instructions,w.due_at,w.granted_by,w.granted_at,w.revoked_at
 FROM private.gi_real_case_work w WHERE
   ((p_scope='case' AND w.case_id=p_target AND private.gi_real_can_read_case_category(p_target,'tasks'))
    OR (p_scope='incident' AND w.incident_id=p_target AND private.gi_real_can_read_incident_category(p_target,'tasks')))
   AND (p_after IS NULL OR w.id>p_after)
 ORDER BY w.id LIMIT greatest(1,least(coalesce(p_limit,50),100))
$$;
CREATE FUNCTION public.gi_real_scope_work(p_scope text,p_target uuid,p_after uuid,p_limit integer)
RETURNS TABLE(id uuid,case_id uuid,incident_id uuid,assignee uuid,title text,instructions text,due_at timestamptz,granted_by uuid,granted_at timestamptz,revoked_at timestamptz)
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT * FROM private.gi_real_scope_work(p_scope,p_target,p_after,p_limit) $$;
DO $$
DECLARE sch text; sig text;
BEGIN
 FOREACH sch IN ARRAY ARRAY['private','public'] LOOP
  FOREACH sig IN ARRAY ARRAY['gi_real_add_incident_contact(uuid,uuid,text)','gi_real_grant_incident_work(uuid,uuid,uuid,text,text,timestamptz)','gi_real_scope_work(text,uuid,uuid,integer)'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',sch,sig);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO authenticated',sch,sig);
  END LOOP;
 END LOOP;
END $$;


-- Workspace gate and minimal discovery projection. A category-only grant
-- may be discoverable without disclosing title/description or sibling data.
CREATE FUNCTION public.gi_real_workspace_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT private.gi_real_cases_enabled() AND private.gi_role() IN ('admin','coordinator','volunteer')
$$;
REVOKE ALL ON FUNCTION public.gi_real_workspace_enabled() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gi_real_workspace_enabled() TO authenticated;

CREATE FUNCTION private.gi_real_scope_list(p_after text,p_search text,p_limit integer)
RETURNS TABLE(cursor_key text,scope_kind text,id uuid,label text,description_visible boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH visible AS (
 SELECT 'case:'||c.id::text AS k,'case'::text AS kind,c.id,
 CASE WHEN private.gi_real_can_read_case_category(c.id,'description') THEN c.title ELSE 'Atvejis · ribota prieiga' END AS label,
 private.gi_real_can_read_case_category(c.id,'description') AS descr
 FROM public.gi_real_cases c WHERE private.gi_real_can_read_case(c.id)
 OR private.gi_real_volunteer_letter_access('case',c.id) OR EXISTS(
 SELECT 1 FROM private.gi_real_partial_access a WHERE a.user_id=auth.uid() AND a.case_id=c.id AND cardinality(a.categories)>0)
 UNION ALL
 SELECT 'incident:'||i.id::text,'incident'::text,i.id,
 CASE WHEN private.gi_real_can_read_incident_category(i.id,'description') THEN left(i.description,180) ELSE 'Įvykis · ribota prieiga' END,
 private.gi_real_can_read_incident_category(i.id,'description')
 FROM public.gi_real_incidents i WHERE private.gi_real_can_read_incident(i.id)
 OR private.gi_real_volunteer_letter_access('incident',i.id) OR EXISTS(
 SELECT 1 FROM private.gi_real_partial_access a WHERE a.user_id=auth.uid() AND (a.incident_id=i.id OR a.case_id=i.case_id) AND cardinality(a.categories)>0)
 )
 SELECT v.k,v.kind,v.id,v.label,v.descr FROM visible v
 WHERE public.gi_real_workspace_enabled()
 AND (p_after IS NULL OR v.k>p_after)
 AND (nullif(trim(p_search),'') IS NULL OR v.label ILIKE '%'||left(p_search,120)||'%' OR v.id::text=trim(p_search))
 ORDER BY v.k LIMIT greatest(1,least(coalesce(p_limit,50),100))
$$;
CREATE FUNCTION public.gi_real_scope_list(p_after text,p_search text,p_limit integer)
RETURNS TABLE(cursor_key text,scope_kind text,id uuid,label text,description_visible boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT * FROM private.gi_real_scope_list(p_after,p_search,p_limit)
$$;
REVOKE ALL ON FUNCTION private.gi_real_scope_list(text,text,integer),public.gi_real_scope_list(text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_scope_list(text,text,integer),public.gi_real_scope_list(text,text,integer) TO authenticated;


-- Saved locations inherit the description permission at incident scope.
CREATE TABLE public.gi_real_incident_locations(
 incident_id uuid PRIMARY KEY,
 case_id uuid NOT NULL,
 points jsonb NOT NULL CHECK(jsonb_typeof(points)='array' AND jsonb_array_length(points)<=20),
 FOREIGN KEY(incident_id,case_id) REFERENCES public.gi_real_incidents(id,case_id)
);
CREATE INDEX gi_real_incident_locations_case ON public.gi_real_incident_locations(case_id,incident_id);
ALTER TABLE public.gi_real_incident_locations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gi_real_incident_locations FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.gi_real_incident_locations TO authenticated;
CREATE POLICY gi_real_locations_read ON public.gi_real_incident_locations FOR SELECT TO authenticated
 USING (private.gi_real_can_read_incident_category(incident_id,'description'));

CREATE FUNCTION private.gi_real_add_incident_with_points(p_id uuid,p_case uuid,p_description text,p_observed timestamptz,p_points jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p jsonb; v_id uuid; v_points jsonb;
BEGIN
 IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
 IF p_points IS NULL OR jsonb_typeof(p_points)<>'array' THEN RAISE EXCEPTION 'Invalid point list'; END IF;
 IF jsonb_array_length(p_points)>20 THEN RAISE EXCEPTION 'Too many points'; END IF;
 FOR p IN SELECT value FROM jsonb_array_elements(p_points) LOOP
  IF jsonb_typeof(p)<>'array' THEN RAISE EXCEPTION 'Invalid point'; END IF;
  IF jsonb_array_length(p)<>2 OR jsonb_typeof(p->0)<>'number' OR jsonb_typeof(p->1)<>'number' THEN RAISE EXCEPTION 'Invalid point'; END IF;
  IF abs((p->>0)::numeric)>90 OR abs((p->>1)::numeric)>180 THEN RAISE EXCEPTION 'Invalid coordinates'; END IF;
 END LOOP;
 v_id:=private.gi_real_add_incident(p_id,p_case,p_description,p_observed);
 PERFORM 1 FROM public.gi_real_incidents WHERE id=v_id FOR UPDATE;
 INSERT INTO public.gi_real_incident_locations(incident_id,case_id,points) VALUES(v_id,p_case,p_points)
 ON CONFLICT(incident_id) DO NOTHING;
 SELECT points INTO v_points FROM public.gi_real_incident_locations WHERE incident_id=v_id;
 IF v_points IS DISTINCT FROM p_points THEN RAISE EXCEPTION 'Incident coordinates already saved'; END IF;
 RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_add_incident_with_points(p_id uuid,p_case uuid,p_description text,p_observed timestamptz,p_points jsonb) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_add_incident_with_points(p_id,p_case,p_description,p_observed,p_points) $$;
REVOKE ALL ON FUNCTION private.gi_real_add_incident_with_points(uuid,uuid,text,timestamptz,jsonb),public.gi_real_add_incident_with_points(uuid,uuid,text,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_add_incident_with_points(uuid,uuid,text,timestamptz,jsonb),public.gi_real_add_incident_with_points(uuid,uuid,text,timestamptz,jsonb) TO authenticated;


-- A reservation is not a completed upload. Finalization checks the actual
-- Storage object metadata, NOT its byte signature or malware status.
ALTER TABLE public.gi_real_evidence ADD COLUMN uploaded_at timestamptz,
 ADD COLUMN uploaded_bytes bigint CHECK(uploaded_bytes BETWEEN 1 AND 10485760),
 ADD CHECK((uploaded_at IS NULL)=(uploaded_bytes IS NULL));
ALTER TABLE public.gi_real_case_events DROP CONSTRAINT gi_real_case_events_event_type_check;
ALTER TABLE public.gi_real_case_events ADD CHECK(event_type IN ('created','status_changed','incident_added','contact_added','work_granted','work_revoked','full_access_granted','full_access_revoked','link_added','link_removed','evidence_reserved','partial_access_changed','evidence_uploaded'));
ALTER POLICY gi_real_evidence_read ON public.gi_real_evidence USING (
 private.gi_real_staff() OR (uploaded_at IS NOT NULL AND
 private.gi_real_resource_read(case_id,incident_id,CASE WHEN mime_type='application/pdf' THEN 'documents' ELSE 'photos' END)));
CREATE OR REPLACE FUNCTION private.gi_real_evidence_allowed(p_name text,p_upload boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_cases_enabled() AND EXISTS(
  SELECT 1 FROM public.gi_real_evidence e WHERE e.object_name=p_name AND
   CASE WHEN p_upload THEN private.gi_real_staff() AND e.added_by=auth.uid() AND e.uploaded_at IS NULL
   ELSE (e.uploaded_at IS NULL AND private.gi_real_staff() AND e.added_by=auth.uid())
     OR (e.uploaded_at IS NOT NULL AND private.gi_real_resource_read(e.case_id,e.incident_id,CASE WHEN e.mime_type='application/pdf' THEN 'documents' ELSE 'photos' END)) END)
$$;
CREATE POLICY gi_real_evidence_anon_guard ON storage.objects AS RESTRICTIVE FOR ALL TO anon
 USING(bucket_id<>'gi-real-evidence') WITH CHECK(bucket_id<>'gi-real-evidence');

CREATE FUNCTION private.gi_real_finalize_evidence(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.gi_real_evidence%ROWTYPE; m jsonb; n bigint; c uuid;
BEGIN
 IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
 SELECT * INTO e FROM public.gi_real_evidence WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR e.added_by<>auth.uid() THEN RAISE EXCEPTION 'Evidence reservation not owned'; END IF;
 IF e.uploaded_at IS NOT NULL THEN RETURN true; END IF;
 SELECT metadata INTO m FROM storage.objects WHERE bucket_id='gi-real-evidence' AND name=e.object_name;
 IF NOT FOUND OR m IS NULL OR coalesce(m->>'size','') !~ '^[0-9]{1,8}$' THEN RAISE EXCEPTION 'Upload incomplete'; END IF;
 n:=(m->>'size')::bigint;
 IF n<1 OR n>10485760 OR m->>'mimetype' IS DISTINCT FROM e.mime_type THEN RAISE EXCEPTION 'Upload metadata mismatch'; END IF;
 UPDATE public.gi_real_evidence SET uploaded_at=clock_timestamp(),uploaded_bytes=n WHERE id=p_id;
 c:=e.case_id;
 IF c IS NULL THEN SELECT case_id INTO c FROM public.gi_real_incidents WHERE id=e.incident_id; END IF;
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type) VALUES(c,e.incident_id,auth.uid(),'evidence_uploaded');
 RETURN true;
END $$;
CREATE FUNCTION public.gi_real_finalize_evidence(p_id uuid) RETURNS boolean
LANGUAGE sql SET search_path='' AS $$ SELECT private.gi_real_finalize_evidence(p_id) $$;
REVOKE ALL ON FUNCTION private.gi_real_finalize_evidence(uuid),public.gi_real_finalize_evidence(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_finalize_evidence(uuid),public.gi_real_finalize_evidence(uuid) TO authenticated;

-- Typed replies share link visibility and removal, but work metadata stays
-- behind a separate tasks check. Legacy response links remain readable.
CREATE UNIQUE INDEX gi_real_active_response_source ON public.gi_real_links
 ((case_id IS NOT NULL), (coalesce(case_id,incident_id)), source_kind, external_id)
 WHERE purpose='response' AND removed_at IS NULL;

CREATE TABLE private.gi_real_response_details(
 link_id uuid PRIMARY KEY REFERENCES public.gi_real_links(id),
 response_type text NOT NULL CHECK(response_type IN ('acknowledgement','decision','other')),
 sender text NOT NULL CHECK(char_length(btrim(sender)) BETWEEN 1 AND 240),
 received_on date NOT NULL CHECK(received_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 work_id uuid REFERENCES private.gi_real_case_work(id)
);
ALTER TABLE private.gi_real_response_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_real_response_details FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.gi_real_add_response(p_id uuid,p_scope text,p_target uuid,p_kind text,p_external text,
 p_title text,p_type text,p_sender text,p_received date,p_work uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_case uuid; v_link_case uuid; v_incident uuid; v_id uuid;
BEGIN
 IF private.gi_real_staff() IS NOT TRUE THEN RAISE EXCEPTION 'GI staff access required'; END IF;
 v_case:=private.gi_real_scope_case(p_scope,p_target);
 IF p_scope='case' THEN v_link_case:=v_case; ELSE v_incident:=p_target; END IF;
 INSERT INTO public.gi_real_links(id,case_id,incident_id,source_kind,external_id,title,added_by,purpose)
 VALUES(p_id,v_link_case,v_incident,p_kind,p_external,btrim(p_title),auth.uid(),'response')
 ON CONFLICT DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN
   IF EXISTS(SELECT 1 FROM public.gi_real_links l JOIN private.gi_real_response_details d ON d.link_id=l.id
     WHERE l.id=p_id AND l.added_by=auth.uid() AND l.removed_at IS NULL AND l.purpose='response'
       AND l.case_id IS NOT DISTINCT FROM v_link_case AND l.incident_id IS NOT DISTINCT FROM v_incident
       AND l.source_kind=p_kind AND l.external_id=p_external AND l.title=btrim(p_title)
       AND d.response_type=p_type AND d.sender=btrim(p_sender) AND d.received_on=p_received
       AND d.work_id IS NOT DISTINCT FROM p_work) THEN RETURN p_id; END IF;
   IF EXISTS(SELECT 1 FROM public.gi_real_links WHERE id=p_id) THEN
     RAISE EXCEPTION 'Response request already used';
   END IF;
   RAISE EXCEPTION USING ERRCODE='GI001', MESSAGE='Active response already exists for this source in this scope';
 END IF;
 IF p_work IS NOT NULL THEN
   PERFORM 1 FROM private.gi_real_case_work w WHERE w.id=p_work AND w.case_id=v_case
     AND w.incident_id IS NOT DISTINCT FROM v_incident AND w.revoked_at IS NULL FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Active work in the same scope required'; END IF;
 END IF;
 INSERT INTO private.gi_real_response_details(link_id,response_type,sender,received_on,work_id)
 VALUES(v_id,p_type,btrim(p_sender),p_received,p_work);
 INSERT INTO public.gi_real_case_events(case_id,incident_id,actor_id,event_type)
 VALUES(v_case,v_incident,auth.uid(),'link_added');
 RETURN v_id;
END $$;
CREATE FUNCTION public.gi_real_add_response(p_id uuid,p_scope text,p_target uuid,p_kind text,p_external text,
 p_title text,p_type text,p_sender text,p_received date,p_work uuid) RETURNS uuid
LANGUAGE sql SET search_path='' AS $$
 SELECT private.gi_real_add_response(p_id,p_scope,p_target,p_kind,p_external,p_title,p_type,p_sender,p_received,p_work)
$$;

CREATE FUNCTION private.gi_real_response_details(p_ids uuid[])
RETURNS TABLE(link_id uuid,response_type text,sender text,received_on date,work_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT d.link_id,d.response_type,d.sender,d.received_on,w.title
 FROM private.gi_real_response_details d JOIN public.gi_real_links l ON l.id=d.link_id
 LEFT JOIN private.gi_real_case_work w ON w.id=d.work_id AND w.revoked_at IS NULL
   AND ((l.case_id=w.case_id AND w.incident_id IS NULL) OR l.incident_id=w.incident_id)
   AND private.gi_real_resource_read(l.case_id,l.incident_id,'tasks') IS TRUE
 WHERE cardinality(p_ids)<=100 AND d.link_id=ANY(p_ids) AND l.removed_at IS NULL AND l.purpose='response'
   AND private.gi_real_resource_read(l.case_id,l.incident_id,
     CASE WHEN l.source_kind='gmail_thread' THEN 'emails' ELSE 'documents' END) IS TRUE
$$;
CREATE FUNCTION public.gi_real_response_details(p_ids uuid[])
RETURNS TABLE(link_id uuid,response_type text,sender text,received_on date,work_title text)
LANGUAGE sql STABLE SET search_path='' AS $$ SELECT * FROM private.gi_real_response_details(p_ids) $$;
REVOKE ALL ON FUNCTION private.gi_real_add_response(uuid,text,uuid,text,text,text,text,text,date,uuid),
 public.gi_real_add_response(uuid,text,uuid,text,text,text,text,text,date,uuid),
 private.gi_real_response_details(uuid[]),public.gi_real_response_details(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_add_response(uuid,text,uuid,text,text,text,text,text,date,uuid),
 public.gi_real_add_response(uuid,text,uuid,text,text,text,text,text,date,uuid),
 private.gi_real_response_details(uuid[]),public.gi_real_response_details(uuid[]) TO authenticated;

-- Each row is both review metadata and its audit record. Keep it separate
-- from case events so full and history-only grants never expose reviews.
-- A follow-up date is optional and advisory; it does not schedule disposal.
CREATE TABLE public.gi_real_retention_reviews(
 case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
 request_id uuid NOT NULL,
 reviewer_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 note text NOT NULL CHECK(char_length(note) BETWEEN 1 AND 2000 AND note ~ '[^[:space:]]'),
 next_review_on date CHECK(next_review_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 PRIMARY KEY(case_id,request_id)
);
ALTER TABLE public.gi_real_retention_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gi_real_retention_reviews FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.gi_real_retention_reviews TO authenticated;
CREATE POLICY gi_real_retention_staff_read ON public.gi_real_retention_reviews FOR SELECT TO authenticated
 USING ((SELECT private.gi_real_staff()) IS TRUE);

CREATE FUNCTION private.gi_real_record_retention_review(p_case uuid,p_request uuid,p_note text,p_next_review_on date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF private.gi_real_staff() IS NOT TRUE THEN
   RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='GI staff access required';
 END IF;
 INSERT INTO public.gi_real_retention_reviews(case_id,request_id,reviewer_id,note,next_review_on)
 VALUES(p_case,p_request,auth.uid(),btrim(p_note),p_next_review_on)
 ON CONFLICT(case_id,request_id) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM public.gi_real_retention_reviews r
   WHERE r.case_id=p_case AND r.request_id=p_request AND r.reviewer_id=auth.uid()
     AND r.note=btrim(p_note) AND r.next_review_on IS NOT DISTINCT FROM p_next_review_on) THEN
   RAISE EXCEPTION 'Retention review request already used';
 END IF;
 RETURN p_request;
END $$;
CREATE FUNCTION public.gi_real_record_retention_review(p_case uuid,p_request uuid,p_note text,p_next_review_on date)
RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT private.gi_real_record_retention_review(p_case,p_request,p_note,p_next_review_on)
$$;
REVOKE ALL ON FUNCTION private.gi_real_record_retention_review(uuid,uuid,text,date),
 public.gi_real_record_retention_review(uuid,uuid,text,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.gi_real_record_retention_review(uuid,uuid,text,date),
 public.gi_real_record_retention_review(uuid,uuid,text,date) TO authenticated;

COMMIT;
