-- Navigation badges count actionable records across the complete authorized
-- workspace. They do not inherit client-side filters or page limits.
BEGIN;

CREATE FUNCTION private.gi_navigation_counts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); role_name text:=private.gi_role(); staff boolean;
BEGIN
 IF actor IS NULL OR coalesce(role_name,'pending') NOT IN ('candidate','volunteer','coordinator','admin')
    OR private.gi_access_session_ok() IS NOT TRUE THEN
  RETURN '{"tasks":0,"time":0,"incidents":0,"expenses":0,"team":0,"feedback":0,"documents":0}'::jsonb;
 END IF;
 staff:=role_name IN ('coordinator','admin');
 RETURN jsonb_build_object(
  'tasks',(SELECT count(*) FROM public.gi_tasks t
    WHERE t.is_demo AND t.archived_at IS NULL AND
      ((staff AND (t.status IN ('pool','proposed','assigned','accepted','returned')
        OR (t.status='submitted' AND t.assigned_to IS DISTINCT FROM actor)))
       OR (NOT staff AND t.assigned_to=actor AND t.status IN ('assigned','accepted','returned')
        AND (role_name<>'candidate' OR t.candidate_safe)))),
  -- Same eligibility predicate as gi_review_queue, without its 51-row page.
  'time',(SELECT count(*) FROM public.gi_work_logs w WHERE
    (staff AND w.review_status='submitted' AND w.volunteer_id<>actor
      AND private.gi_may_review_time(w.volunteer_id,w.general_activity))
    OR (NOT staff AND w.volunteer_id=actor AND w.review_status='returned')),
  'incidents',(SELECT count(*) FROM public.gi_incidents i WHERE i.is_demo AND
    ((staff AND i.status='submitted' AND NOT EXISTS(SELECT 1 FROM public.gi_cases c WHERE c.incident_id=i.id))
     OR (NOT staff AND i.reporter_id=actor AND i.status='draft'))),
  'expenses',(SELECT count(*) FROM (
    SELECT e.project_id,e.id FROM private.gi_real_expenses e
    WHERE e.decision IS NULL AND e.author_id<>actor
      AND private.gi_real_expense_access(e.project_id,'review')
    UNION
    SELECT q.project_id,q.id FROM private.gi_receipt_inbox q
    WHERE q.state='review' AND q.confirmed_by IS NULL AND q.owner_id<>actor
      AND private.gi_real_expense_access(q.project_id,'review')
      AND NOT EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE (e.project_id,e.id)=(q.project_id,q.id))
   ) pending),
  'team',(SELECT count(*) FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
    WHERE staff AND p.id<>actor AND p.role='pending' AND p.registration_state='active'
      AND u.email_confirmed_at IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p.id AND a.suspended)),
  'feedback',(SELECT count(*) FROM public.gi_feedback_review f WHERE staff AND f.resolved_at IS NULL),
  'documents',(SELECT count(*) FROM public.gi_documents d WHERE
    (staff AND d.phase='review' AND d.author_id<>actor)
    OR (d.author_id=actor AND d.phase='changes' AND private.gi_can_prepare_documents()))
 );
END $$;
CREATE FUNCTION public.gi_navigation_counts() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$ SELECT private.gi_navigation_counts() $$;
REVOKE ALL ON FUNCTION private.gi_navigation_counts(),public.gi_navigation_counts() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_navigation_counts(),public.gi_navigation_counts() TO authenticated;

-- Preserve the existing owner/reviewer scope, add stable author filtering, and
-- keep waiting approvals ahead of recent auto-approved or declined receipts.
CREATE FUNCTION private.gi_receipt_inbox_list(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(x.row ORDER BY x.pending DESC,x.submitted_at DESC,x.id DESC),'[]'::jsonb) FROM (
  SELECT q.id,q.submitted_at,(q.state<>'declined' AND q.confirmed_by IS NULL) AS pending,
   jsonb_build_object('id',q.id,'author_id',q.owner_id,'purpose',q.purpose,'route',q.route,'compensation',q.compensation,
   'own_submission',q.owner_id=auth.uid(),'submitter_name',u.display_name,
   'can_confirm',q.state='review' AND private.gi_real_expense_access(p_project,'review') AND
     (q.owner_id<>auth.uid() OR private.gi_expense_director(auth.uid())),
   'approved',q.state<>'declined' AND q.confirmed_by IS NOT NULL,
   'approval_state',CASE WHEN q.state='declined' THEN 'declined' WHEN q.confirmed_by IS NOT NULL THEN 'approved' ELSE 'pending' END,
   'decline_note',q.decline_note,
   'suggestion',CASE WHEN private.gi_real_expense_access(p_project,'review') THEN
     jsonb_build_object('date',q.suggested_on,'cents',q.suggested_cents,'litres',q.suggested_litres) END,
   'state',q.state,'reason',q.reason,'submitted_at',q.submitted_at,'verified',q.original_verified_at IS NOT NULL,
   'path',CASE WHEN private.gi_real_expense_access(p_project,'review') AND q.state='review' THEN q.object_name END) row
  FROM private.gi_receipt_inbox q JOIN public.gi_profiles u ON u.id=q.owner_id
  WHERE q.project_id=p_project AND q.state<>'posted'
  AND (private.gi_real_expense_access(p_project,'review') OR
    (q.owner_id=auth.uid() AND private.gi_real_expense_access(p_project,'submit')))
  ORDER BY (q.state<>'declined' AND q.confirmed_by IS NULL) DESC,q.submitted_at DESC,q.id DESC LIMIT 50
 ) x
$$;
CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_list(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$ SELECT private.gi_receipt_inbox_list(p_project) $$;
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_list(uuid),public.gi_receipt_inbox_list(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_receipt_inbox_list(uuid),public.gi_receipt_inbox_list(uuid) TO authenticated;

-- One request reserves one map task. A lost HTTP response can be retried with
-- the same normalized payload, even after the created task has progressed.
CREATE TABLE private.gi_map_task_requests(
 actor_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 request_id uuid NOT NULL,
 payload jsonb NOT NULL,
 incident_id uuid NOT NULL REFERENCES public.gi_incidents(id),
 case_id uuid NOT NULL REFERENCES public.gi_cases(id),
 task_id uuid NOT NULL REFERENCES public.gi_tasks(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,request_id)
);
CREATE INDEX gi_map_task_requests_incident_idx ON private.gi_map_task_requests(incident_id);
CREATE INDEX gi_map_task_requests_case_idx ON private.gi_map_task_requests(case_id);
CREATE INDEX gi_map_task_requests_task_idx ON private.gi_map_task_requests(task_id);
ALTER TABLE private.gi_map_task_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_map_task_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gi_create_map_task(p_request uuid,p_title text,p_details text,
 p_destination text,p_volunteer uuid,p_points jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); title text:=coalesce(nullif(btrim(p_title),''),'Apžiūrėti mišką');
 details text:=coalesce(nullif(btrim(p_details),''),'Apžiūrėti žemėlapyje pažymėtas vietas.');
 point jsonb; extra jsonb; payload jsonb; prior private.gi_map_task_requests%ROWTYPE;
 incident uuid; case_id uuid; task uuid; description text; task_status text;
BEGIN
 IF actor IS NULL OR coalesce(private.gi_role(),'pending') NOT IN ('admin','coordinator')
    OR private.gi_access_session_ok() IS NOT TRUE THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Užduotis žemėlapyje kuria koordinatorius arba administratorius.';
 END IF;
 IF p_request IS NULL OR char_length(title) NOT BETWEEN 3 AND 140 OR char_length(details) NOT BETWEEN 5 AND 6000
    OR p_destination IS NULL OR p_destination NOT IN ('proposed','pool','assigned')
    OR ((p_destination='assigned') IS DISTINCT FROM (p_volunteer IS NOT NULL)) THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Patikrinkite užduoties pavadinimą, aprašymą ir paskyrimą.';
 END IF;
 IF p_points IS NULL OR jsonb_typeof(p_points)<>'array' THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Pažymėkite nuo 1 iki 20 vietų žemėlapyje.';
 END IF;
 IF jsonb_array_length(p_points) NOT BETWEEN 1 AND 20 THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Pažymėkite nuo 1 iki 20 vietų žemėlapyje.';
 END IF;
 FOR point IN SELECT value FROM jsonb_array_elements(p_points) LOOP
  IF jsonb_typeof(point)<>'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Netinkamos vietos koordinatės.'; END IF;
  IF jsonb_array_length(point)<>2 OR jsonb_typeof(point->0)<>'number' OR jsonb_typeof(point->1)<>'number' THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Netinkamos vietos koordinatės.';
  END IF;
  IF (point->>0)::numeric NOT BETWEEN -90 AND 90 OR (point->>1)::numeric NOT BETWEEN -180 AND 180 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Netinkamos vietos koordinatės.';
  END IF;
 END LOOP;
 payload:=jsonb_build_object('title',title,'details',details,'destination',p_destination,'volunteer',p_volunteer,'points',p_points);
 PERFORM pg_advisory_xact_lock(hashtextextended('gi-map-task:'||actor::text||':'||p_request::text,0));
 SELECT r.* INTO prior FROM private.gi_map_task_requests r WHERE (r.actor_id,r.request_id)=(actor,p_request);
 IF FOUND THEN
  IF prior.payload IS DISTINCT FROM payload THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Šis pateikimas jau panaudotas kitai užduočiai. Atnaujinkite formą.';
  END IF;
  SELECT t.status INTO task_status FROM public.gi_tasks t WHERE t.id=prior.task_id;
  RETURN jsonb_build_object('task_id',prior.task_id,'incident_id',prior.incident_id,'case_id',prior.case_id,'status',task_status);
 END IF;
 IF p_destination='assigned' AND NOT EXISTS(
   SELECT 1 FROM public.gi_profiles p JOIN auth.users u ON u.id=p.id
   WHERE p.id=p_volunteer AND p.role IN ('volunteer','coordinator','admin') AND p.registration_state='active'
     AND u.email_confirmed_at IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p.id AND a.suspended)
 ) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Pasirinkite aktyvų patvirtintą komandos narį.'; END IF;
 incident:=gen_random_uuid();
 description:=left('Suplanuota užduotis: '||title||E'\n'||details,3000);
 SELECT coalesce(jsonb_agg(e.value ORDER BY e.ordinality),'[]'::jsonb) INTO extra
  FROM jsonb_array_elements(p_points) WITH ORDINALITY AS e(value,ordinality) WHERE e.ordinality>1;
 PERFORM private.gi_incident_points_draft(incident,description,'other','needs_check',
   (p_points->0->>0)::numeric,(p_points->0->>1)::numeric,statement_timestamp(),extra);
 PERFORM private.gi_save_incident(incident,description,'other','needs_check',
   (p_points->0->>0)::numeric,(p_points->0->>1)::numeric,true);
 case_id:=private.gi_open_case(incident);
 task:=private.gi_case_task(case_id,'map:'||p_request::text,title,details);
 IF p_destination IN ('pool','assigned') THEN PERFORM private.gi_task_action(task,'publish',NULL); END IF;
 IF p_destination='assigned' THEN PERFORM private.gi_assign_task(task,p_volunteer); END IF;
 INSERT INTO private.gi_map_task_requests(actor_id,request_id,payload,incident_id,case_id,task_id)
 VALUES(actor,p_request,payload,incident,case_id,task);
 SELECT t.status INTO task_status FROM public.gi_tasks t WHERE t.id=task;
 RETURN jsonb_build_object('task_id',task,'incident_id',incident,'case_id',case_id,'status',task_status);
END $$;
CREATE FUNCTION public.gi_create_map_task(p_request uuid,p_title text,p_details text,
 p_destination text,p_volunteer uuid,p_points jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT private.gi_create_map_task(p_request,p_title,p_details,p_destination,p_volunteer,p_points)
$$;
REVOKE ALL ON FUNCTION private.gi_create_map_task(uuid,text,text,text,uuid,jsonb),public.gi_create_map_task(uuid,text,text,text,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_create_map_task(uuid,text,text,text,uuid,jsonb),public.gi_create_map_task(uuid,text,text,text,uuid,jsonb)
 TO authenticated;

COMMIT;
