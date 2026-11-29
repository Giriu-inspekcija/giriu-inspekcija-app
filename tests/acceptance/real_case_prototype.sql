-- II.C.1 prototype: disposable local acceptance only. NOT a production migration.
-- All existing gi_* pilot tables, restrictions and history remain unchanged.
BEGIN;
CREATE TABLE private.gi_real_case_gate (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false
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
CREATE TABLE public.gi_real_case_contacts(
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
  contact_details text NOT NULL CHECK(char_length(contact_details) BETWEEN 1 AND 2000),
  created_by uuid NOT NULL REFERENCES public.gi_profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX gi_real_contacts_case ON public.gi_real_case_contacts(case_id);
CREATE TABLE private.gi_real_case_work(
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES public.gi_real_cases(id),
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
    IF existing.case_id IS DISTINCT FROM p_case OR existing.contact_details IS DISTINCT FROM trim(p_details)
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
    IF existing.case_id IS DISTINCT FROM p_case OR existing.assignee IS DISTINCT FROM p_assignee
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
DECLARE v_case uuid;
BEGIN
  IF NOT private.gi_real_staff() THEN RAISE EXCEPTION 'GI staff access required'; END IF;
  UPDATE private.gi_real_case_work SET revoked_at=clock_timestamp() WHERE id=p_id AND revoked_at IS NULL RETURNING case_id INTO v_case;
  IF FOUND THEN
    INSERT INTO public.gi_real_case_events(case_id,actor_id,event_type) VALUES(v_case,auth.uid(),'work_revoked');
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

COMMIT;
