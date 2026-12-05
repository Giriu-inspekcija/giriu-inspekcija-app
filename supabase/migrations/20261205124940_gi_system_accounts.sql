-- Technical Auth identities must not appear as people awaiting membership review.
-- Their Auth records, profiles, roles, sessions and receipt grants stay intact.
BEGIN;

CREATE TABLE private.gi_system_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (char_length(btrim(purpose)) BETWEEN 3 AND 160),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.gi_system_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_system_accounts FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON TABLE private.gi_system_accounts IS
  'Operator-maintained technical identity registry; classification only, never a permission grant.';

-- Exact, verified operational accounts only. No name/domain heuristic and no
-- user-editable metadata. Generated Auth IDs are resolved in each environment.
INSERT INTO private.gi_system_accounts(user_id,purpose)
SELECT u.id,known.purpose
FROM (VALUES
  ('gi-receipt-cron@giriuinspekcija.invalid','receipt-scheduler'),
  ('receipts-recovery@giriuinspekcija.lt','receipt-storage-recovery'),
  ('receipts-tech@giriuinspekcija.lt','receipt-integration')
) AS known(email,purpose)
JOIN auth.users u ON lower(u.email)=known.email
JOIN public.gi_profiles p ON p.id=u.id
WHERE u.email_confirmed_at IS NOT NULL AND p.role='pending'
ON CONFLICT (user_id) DO NOTHING;

CREATE FUNCTION private.gi_is_system_account(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM private.gi_system_accounts s WHERE s.user_id=p_user
  )
$$;
REVOKE ALL ON FUNCTION private.gi_is_system_account(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_is_system_account(uuid) TO authenticated;

-- Preserve self access (also used by Auth/worker diagnostics) and the existing
-- restrictive session gate. Only the staff directory branch loses system rows.
ALTER POLICY gi_profiles_self_or_staff ON public.gi_profiles
USING (
  id=(SELECT auth.uid()) OR (
    (SELECT private.gi_role()) IN ('coordinator','admin')
    AND NOT private.gi_is_system_account(id)
  )
);

-- This privileged lookup bypasses profile RLS, so apply the same directory
-- classification explicitly without changing its existing staff gate or limit.
CREATE OR REPLACE FUNCTION private.gi_member_emails(p_ids uuid[])
RETURNS TABLE(user_id uuid,email text,verified boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF (SELECT private.gi_role()) NOT IN ('coordinator','admin') THEN
    RAISE EXCEPTION 'Staff permission required';
  END IF;
  IF p_ids IS NULL OR coalesce(array_length(p_ids,1),0)>100 THEN
    RAISE EXCEPTION 'Invalid member lookup';
  END IF;
  RETURN QUERY
    SELECT u.id,u.email::text,(u.email_confirmed_at IS NOT NULL)
    FROM auth.users u JOIN public.gi_profiles p ON p.id=u.id
    WHERE u.id=ANY(p_ids) AND NOT private.gi_is_system_account(u.id);
END
$$;

-- Keep every existing action count unchanged except for technical registrations.
CREATE OR REPLACE FUNCTION private.gi_navigation_counts() RETURNS jsonb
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
      AND NOT private.gi_is_system_account(p.id)
      AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=p.id AND a.suspended)),
  'feedback',(SELECT count(*) FROM public.gi_feedback_review f WHERE staff AND f.resolved_at IS NULL),
  'documents',(SELECT count(*) FROM public.gi_documents d WHERE
    (staff AND d.phase='review' AND d.author_id<>actor)
    OR (d.author_id=actor AND d.phase='changes' AND private.gi_can_prepare_documents()))
 );
END $$;

COMMIT;
