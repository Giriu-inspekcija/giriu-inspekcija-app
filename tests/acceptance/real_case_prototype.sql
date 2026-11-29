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
  event_type text NOT NULL CHECK(event_type IN ('created','status_changed','incident_added','contact_added','work_granted','work_revoked')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX gi_real_events_case ON public.gi_real_case_events(case_id,recorded_at);
-- Full information is staff-only, equally for all coordinators and admins.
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
  INSERT INTO public.gi_real_case_events(case_id,actor_id,event_type) VALUES(p_case,auth.uid(),'incident_added');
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
COMMIT;
