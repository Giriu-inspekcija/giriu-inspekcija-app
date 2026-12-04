-- Approved members can submit receipts. The configured director approves their
-- own costs automatically; reviewer membership delegates other approvals only
-- when explicitly granted. Identity and accounting destinations stay private.
BEGIN;

CREATE TABLE private.gi_expense_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 director_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 default_project uuid NOT NULL REFERENCES private.gi_real_expense_projects(id)
);
CREATE TABLE private.gi_expense_project_config (
 project_id uuid PRIMARY KEY REFERENCES private.gi_real_expense_projects(id),
 open_submission boolean NOT NULL DEFAULT false,
 template_route_key text NOT NULL CHECK(template_route_key COLLATE "C" ~ '^[a-z0-9_-]{1,64}$'),
 drive_id text CHECK(drive_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 root_id text CHECK(root_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 CHECK(drive_id IS NULL OR root_id IS NOT NULL)
);
ALTER TABLE private.gi_expense_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_expense_project_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_expense_policy,private.gi_expense_project_config FROM PUBLIC,anon,authenticated,service_role;

-- Upgrade only an unambiguous, already provisioned director/project binding.
-- Empty installations remain unconfigured until their operator supplies it.
INSERT INTO private.gi_expense_policy(director_id,default_project)
SELECT (array_agg(DISTINCT m.user_id))[1],(array_agg(DISTINCT m.project_id))[1]
FROM private.gi_real_expense_members m
JOIN public.gi_profiles u ON u.id=m.user_id AND u.role='admin' AND u.registration_state='active'
JOIN private.gi_real_project_registry r ON r.project_id=m.project_id AND r.state='active'
WHERE m.permission='review'
HAVING count(DISTINCT m.user_id)=1 AND count(DISTINCT m.project_id)=1;
INSERT INTO private.gi_expense_project_config(project_id,open_submission,template_route_key)
SELECT p.default_project,true,r.route_key FROM private.gi_expense_policy p
JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id)=(p.default_project,p.director_id);

CREATE FUNCTION private.gi_expense_director(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM private.gi_expense_policy p
 JOIN public.gi_profiles u ON u.id=p.director_id AND u.role='admin' AND u.registration_state='active'
 WHERE p.director_id=p_user AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=u.id AND a.suspended))
$$;
REVOKE ALL ON FUNCTION private.gi_expense_director(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gi_provision_expense_user(p_user uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.gi_profiles u WHERE u.id=p_user
   AND u.registration_state='active' AND u.role IN ('volunteer','coordinator','admin')
   AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=u.id AND a.suspended)) THEN RETURN; END IF;
 INSERT INTO private.gi_real_expense_members(project_id,user_id,permission)
 SELECT c.project_id,p_user,'submit' FROM private.gi_expense_project_config c
 JOIN private.gi_real_project_registry r ON r.project_id=c.project_id AND r.state='active'
 WHERE c.open_submission ON CONFLICT DO NOTHING;
 INSERT INTO private.gi_real_receipt_routes(project_id,user_id,route_key)
 SELECT c.project_id,p_user,'member-'||md5(c.project_id::text||p_user::text)
 FROM private.gi_expense_project_config c
 JOIN private.gi_real_project_registry r ON r.project_id=c.project_id AND r.state='active'
 WHERE c.open_submission ON CONFLICT DO NOTHING;
 -- The existing service identity keeps exact owner/route/lease-scoped reads.
 INSERT INTO private.gi_real_receipt_recovery_readers(auth_user_id,project_id,owner_id,route_key)
 SELECT DISTINCT a.auth_user_id,r.project_id,p_user,r.route_key
 FROM private.gi_real_receipt_routes r
 JOIN private.gi_expense_project_config c ON c.project_id=r.project_id AND c.open_submission
 JOIN private.gi_real_receipt_recovery_readers a ON a.route_key=c.template_route_key
 WHERE r.user_id=p_user ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION private.gi_provision_expense_user(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.gi_provision_profile_expenses() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN PERFORM private.gi_provision_expense_user(NEW.id); RETURN NEW; END $$;
REVOKE ALL ON FUNCTION private.gi_provision_profile_expenses() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gi_provision_profile_expenses AFTER INSERT OR UPDATE OF role,registration_state ON public.gi_profiles
FOR EACH ROW EXECUTE FUNCTION private.gi_provision_profile_expenses();
CREATE FUNCTION private.gi_provision_access_expenses() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN IF NOT NEW.suspended THEN PERFORM private.gi_provision_expense_user(NEW.user_id); END IF; RETURN NEW; END $$;
REVOKE ALL ON FUNCTION private.gi_provision_access_expenses() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gi_provision_access_expenses AFTER INSERT OR UPDATE OF suspended ON private.gi_access_controls
FOR EACH ROW EXECUTE FUNCTION private.gi_provision_access_expenses();
CREATE FUNCTION private.gi_provision_project_expenses() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN PERFORM private.gi_provision_expense_user(u.id) FROM public.gi_profiles u; RETURN NEW; END $$;
REVOKE ALL ON FUNCTION private.gi_provision_project_expenses() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gi_provision_project_expenses AFTER INSERT OR UPDATE ON private.gi_expense_project_config
FOR EACH ROW EXECUTE FUNCTION private.gi_provision_project_expenses();
SELECT private.gi_provision_expense_user(id) FROM public.gi_profiles;

CREATE OR REPLACE FUNCTION private.gi_real_expense_access(p_project uuid,p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT private.gi_real_expenses_enabled() IS TRUE
 AND EXISTS(SELECT 1 FROM public.gi_profiles u WHERE u.id=auth.uid() AND u.registration_state='active')
 AND CASE p_permission
  WHEN 'submit' THEN private.gi_role() IN ('volunteer','admin','coordinator')
   AND (NOT EXISTS(SELECT 1 FROM private.gi_expense_project_config c WHERE c.project_id=p_project)
     OR EXISTS(SELECT 1 FROM private.gi_real_project_registry r WHERE r.project_id=p_project AND r.state='active'))
   AND EXISTS(SELECT 1 FROM private.gi_real_expense_members m
     WHERE (m.project_id,m.user_id,m.permission)=(p_project,auth.uid(),'submit'))
  WHEN 'review' THEN private.gi_role() IN ('admin','coordinator')
   AND (private.gi_expense_director(auth.uid()) OR EXISTS(SELECT 1 FROM private.gi_real_expense_members m
     WHERE (m.project_id,m.user_id,m.permission)=(p_project,auth.uid(),'review')))
  ELSE false END
 AND EXISTS(SELECT 1 FROM private.gi_real_expense_projects p WHERE p.id=p_project)
$$;

DROP FUNCTION public.gi_real_my_expense_projects();
DROP FUNCTION private.gi_real_my_expense_projects();
CREATE FUNCTION private.gi_real_my_expense_projects()
RETURNS TABLE(project_id uuid,label text,can_submit boolean,can_review boolean,is_default boolean,auto_approve_own boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT p.id,p.label,private.gi_real_expense_access(p.id,'submit'),private.gi_real_expense_access(p.id,'review'),
   EXISTS(SELECT 1 FROM private.gi_expense_policy c WHERE c.default_project=p.id),
   private.gi_expense_director(auth.uid())
 FROM private.gi_real_expense_projects p
 WHERE private.gi_real_expense_access(p.id,'submit') OR private.gi_real_expense_access(p.id,'review')
 ORDER BY EXISTS(SELECT 1 FROM private.gi_expense_policy c WHERE c.default_project=p.id) DESC,p.label,p.id
$$;
CREATE FUNCTION public.gi_real_my_expense_projects()
RETURNS TABLE(project_id uuid,label text,can_submit boolean,can_review boolean,is_default boolean,auto_approve_own boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$ SELECT * FROM private.gi_real_my_expense_projects() $$;
REVOKE ALL ON FUNCTION private.gi_real_my_expense_projects(),public.gi_real_my_expense_projects() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_real_my_expense_projects(),public.gi_real_my_expense_projects() TO authenticated;

CREATE FUNCTION private.gi_receipt_routes(p_project uuid DEFAULT NULL,p_owner uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('routeKey',r.route_key,'projectId',r.project_id,
   'ownerId',r.user_id,'registryId',m.external_id,'templateRouteKey',c.template_route_key,
   'driveId',c.drive_id,'rootId',c.root_id,
   'pendingSince',(SELECT min(due.at) FROM (
     SELECT q.submitted_at AS at FROM private.gi_receipt_inbox q
     WHERE (q.project_id,q.owner_id,q.route_key)=(r.project_id,r.user_id,r.route_key)
       AND (q.state='queued' OR (q.state='review' AND q.retry_requested)
         OR (q.state='processing' AND q.until_at<=statement_timestamp()))
     UNION ALL
     SELECT coalesce(d.retry_after,d.lease_until,d.submitted_at) AS at
     FROM private.gi_real_receipt_delivery d JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
     WHERE (d.project_id,e.author_id,d.route_key)=(r.project_id,r.user_id,r.route_key)
       AND e.decision='accepted' AND d.attempt_count<5 AND (d.state='submitted' OR (d.state='retry' AND d.retry_after<=statement_timestamp())
        OR (d.state IN ('processing','drive_stored') AND d.lease_id IS NOT NULL AND d.lease_until<=statement_timestamp()))
   ) due)) ORDER BY r.route_key),'[]'::jsonb)
 FROM private.gi_real_receipt_routes r
 JOIN private.gi_real_project_registry m ON m.project_id=r.project_id AND m.state='active'
 JOIN private.gi_expense_project_config c ON c.project_id=r.project_id
 WHERE (p_project IS NULL OR r.project_id=p_project) AND (p_owner IS NULL OR r.user_id=p_owner)
 AND private.gi_receipt_inbox_owner_ok(r.project_id,r.user_id,r.route_key,m.external_id)
$$;
REVOKE ALL ON FUNCTION private.gi_receipt_routes(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gi_receipt_recovery') THEN
 GRANT EXECUTE ON FUNCTION private.gi_receipt_routes(uuid,uuid) TO gi_receipt_recovery;
END IF; END $$;

ALTER TABLE private.gi_real_expenses ADD COLUMN auto_approved boolean NOT NULL DEFAULT false;
ALTER TABLE private.gi_real_expenses DROP CONSTRAINT gi_real_expenses_check1;
ALTER TABLE private.gi_real_expenses ADD CONSTRAINT gi_expense_self_review_check
 CHECK(reviewer_id IS DISTINCT FROM author_id OR (auto_approved AND decision='accepted'));
CREATE FUNCTION private.gi_expense_auto_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.decision IS NULL AND private.gi_expense_director(NEW.author_id) THEN
   NEW.decision:='accepted'; NEW.reviewer_id:=NEW.author_id; NEW.auto_approved:=true;
   NEW.review_note:='Vadovo išlaida patvirtinta automatiškai.'; NEW.reviewed_at:=clock_timestamp();
 END IF;
 IF NEW.auto_approved AND (NOT private.gi_expense_director(NEW.author_id)
    OR NEW.reviewer_id IS DISTINCT FROM NEW.author_id OR NEW.decision IS DISTINCT FROM 'accepted') THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Automatic approval unavailable';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.gi_expense_auto_approval() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gi_expense_auto_approval BEFORE INSERT OR UPDATE OF decision,reviewer_id,author_id,auto_approved
ON private.gi_real_expenses FOR EACH ROW EXECUTE FUNCTION private.gi_expense_auto_approval();
UPDATE private.gi_real_expenses SET decision=NULL WHERE decision IS NULL AND private.gi_expense_director(author_id);

ALTER TABLE private.gi_receipt_inbox
 ADD COLUMN decline_note text CHECK(decline_note IS NULL OR char_length(btrim(decline_note)) BETWEEN 1 AND 500),
 DROP CONSTRAINT gi_receipt_inbox_state_check,
 ADD CONSTRAINT gi_receipt_inbox_state_check CHECK(state IN ('queued','processing','review','posting','posted','declined')),
 DROP CONSTRAINT gi_receipt_inbox_reason_check,
 ADD CONSTRAINT gi_receipt_inbox_reason_check CHECK(reason IN ('not_scanned','scan_limit','unreadable','file_mismatch','configuration','classification',
   'duplicate','interrupted','scan_service','scan_response','scan_size','missing_date','missing_amount','missing_litres','scan_uncertain','validation_failed','awaiting_confirmation','declined'));
UPDATE private.gi_receipt_inbox SET confirmed_by=owner_id,confirmed_at=coalesce(confirmed_at,submitted_at)
WHERE state<>'declined' AND private.gi_expense_director(owner_id) AND confirmed_by IS NULL;

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_list(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(x.row ORDER BY x.submitted_at DESC,x.id DESC),'[]'::jsonb) FROM (
  SELECT q.id,q.submitted_at,jsonb_build_object('id',q.id,'purpose',q.purpose,'route',q.route,'compensation',q.compensation,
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
  ORDER BY q.submitted_at DESC,q.id DESC LIMIT 50
 ) x
$$;

CREATE FUNCTION private.gi_receipt_inbox_decline(p_project uuid,p_id uuid,p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE;
BEGIN
 IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE OR p_note IS NULL
 OR char_length(btrim(p_note)) NOT BETWEEN 1 AND 500 OR p_note ~ '[[:cntrl:]]' THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt decision unavailable'; END IF;
 SELECT * INTO q FROM private.gi_receipt_inbox WHERE (project_id,id)=(p_project,p_id) FOR UPDATE;
 IF NOT FOUND OR q.state NOT IN ('queued','processing','review','declined')
 OR (q.owner_id=auth.uid() AND NOT private.gi_expense_director(auth.uid())) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt decision unavailable'; END IF;
 IF q.state='declined' THEN RETURN q.decline_note=btrim(p_note) AND q.confirmed_by=auth.uid(); END IF;
 UPDATE private.gi_receipt_inbox SET state='declined',reason='declined',decline_note=btrim(p_note),
   confirmed_by=auth.uid(),confirmed_at=clock_timestamp(),lease=NULL,until_at=NULL,retry_requested=false
 WHERE (project_id,id)=(p_project,p_id);
 RETURN true;
END $$;
CREATE FUNCTION public.gi_receipt_inbox_decline(p_project uuid,p_id uuid,p_note text) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT private.gi_receipt_inbox_decline(p_project,p_id,p_note) $$;
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_decline(uuid,uuid,text),public.gi_receipt_inbox_decline(uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_receipt_inbox_decline(uuid,uuid,text),public.gi_receipt_inbox_decline(uuid,uuid,text) TO authenticated;

-- Receipt intake under the new approval policy.
CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_submit(p_project uuid,p_id uuid,p_purpose text,p_route text,p_compensation boolean,p_allow_scan boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); r private.gi_real_receipt_reservations%ROWTYPE; v private.gi_receipt_inbox%ROWTYPE;
 existing_id uuid; existing_decision text; approved boolean:=private.gi_expense_director(u); v_route text; v_registry text; m jsonb;
BEGIN
 IF private.gi_real_expense_access(p_project,'submit') IS NOT TRUE OR u IS NULL
 OR p_compensation IS NULL OR p_allow_scan IS NULL OR p_purpose IS NULL
 OR char_length(btrim(p_purpose)) NOT BETWEEN 1 AND 500 OR btrim(p_purpose) ~ '[[:cntrl:]]'
 OR (p_route IS NOT NULL AND (char_length(btrim(p_route)) NOT BETWEEN 1 AND 500 OR btrim(p_route) ~ '[[:cntrl:]]'))
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt submission unavailable'; END IF;
 SELECT rr.route_key,a.external_id INTO v_route,v_registry
 FROM private.gi_real_receipt_routes rr JOIN private.gi_real_project_registry a ON a.project_id=rr.project_id AND a.state='active'
 WHERE (rr.project_id,rr.user_id)=(p_project,u);
 IF NOT FOUND OR private.gi_receipt_inbox_owner_ok(p_project,u,v_route,v_registry) IS NOT TRUE
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt route not configured'; END IF;
 SELECT * INTO r FROM private.gi_real_receipt_reservations z WHERE (z.project_id,z.id,z.author_id)=(p_project,p_id,u) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt not reserved'; END IF;
 SELECT metadata INTO m FROM storage.objects WHERE bucket_id='gi-real-receipts' AND name=r.object_name;
 IF m->>'size' IS DISTINCT FROM r.byte_count::text OR m->>'mimetype' IS DISTINCT FROM r.mime_type
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Receipt upload unconfirmed'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_project::text||u::text||encode(r.claimed_sha256,'hex'),0));
 SELECT * INTO v FROM private.gi_receipt_inbox q WHERE (q.project_id,q.owner_id,q.content_hash)=(p_project,u,r.claimed_sha256);
 IF FOUND THEN
   IF v.id=p_id AND (v.purpose,v.route,v.compensation,v.allow_scan)
     IS DISTINCT FROM (btrim(p_purpose),btrim(p_route),p_compensation,p_allow_scan)
   THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Receipt submission conflicts'; END IF;
   RETURN jsonb_build_object('id',v.id,'duplicate',true,'state',v.state,'approved',v.state<>'declined' AND v.confirmed_by IS NOT NULL,
    'approval_state',CASE WHEN v.state='declined' THEN 'declined' WHEN v.confirmed_by IS NOT NULL THEN 'approved' ELSE 'pending' END);
 END IF;
 SELECT e.id,e.decision INTO existing_id,existing_decision FROM private.gi_real_expenses e
 WHERE (e.project_id,e.author_id)=(p_project,u) AND r.claimed_sha256 IN (e.receipt_sha256,e.receipt_claimed_sha256)
 ORDER BY e.id LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('id',existing_id,'duplicate',true,'state','posted','approved',existing_decision='accepted',
   'approval_state',CASE WHEN existing_decision='accepted' THEN 'approved' WHEN existing_decision='declined' THEN 'declined' ELSE 'pending' END); END IF;
 INSERT INTO private.gi_receipt_inbox(project_id,id,owner_id,route_key,registry_id,object_name,content_hash,purpose,route,compensation,allow_scan,confirmed_by,confirmed_at)
 VALUES(p_project,p_id,u,v_route,v_registry,r.object_name,r.claimed_sha256,btrim(p_purpose),btrim(p_route),p_compensation,p_allow_scan,CASE WHEN approved THEN u END,CASE WHEN approved THEN clock_timestamp() END);
 RETURN jsonb_build_object('id',p_id,'duplicate',false,'state','queued','approved',approved,'approval_state',CASE WHEN approved THEN 'approved' ELSE 'pending' END);
END $$;

-- Upload is independent from whether a genuine vehicle/travel sheet exists.
-- An incomplete fuel record archives the original while retaining its real kind
-- and route; it creates no journey or invented vehicle data.
ALTER TABLE private.gi_real_receipt_delivery ADD COLUMN travel_ready boolean NOT NULL DEFAULT true;
ALTER TABLE private.gi_real_receipt_delivery DROP CONSTRAINT gi_real_receipt_delivery_check1;
ALTER TABLE private.gi_real_receipt_delivery DROP CONSTRAINT gi_real_receipt_delivery_check2;
ALTER TABLE private.gi_real_receipt_delivery ADD CONSTRAINT gi_receipt_fuel_data_check
 CHECK((kind='non_fuel' AND num_nonnulls(fuel_litres,vehicle_id)=0) OR
       (kind='fuel' AND (NOT travel_ready OR num_nonnulls(fuel_litres,vehicle_id)=2)));
ALTER TABLE private.gi_real_receipt_delivery ADD CONSTRAINT gi_receipt_travel_snapshot_check
 CHECK((kind='fuel' AND travel IS NOT NULL AND
        ((travel_ready AND journey_id IS NOT NULL) OR (NOT travel_ready AND journey_id IS NULL AND NOT journey_linked)))
   OR (kind='non_fuel' AND journey_id IS NULL AND travel IS NULL));

CREATE OR REPLACE FUNCTION private.gi_receipt_inbox_post(p_project uuid,p_id uuid,p_date date,p_cents int,p_litres numeric)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; r private.gi_real_receipt_reservations%ROWTYPE; v uuid; v_n int; m jsonb; ready boolean:=false;
BEGIN
 SELECT * INTO q FROM private.gi_receipt_inbox WHERE (project_id,id)=(p_project,p_id) FOR UPDATE;
 IF NOT FOUND OR q.state NOT IN ('processing','review') OR q.original_verified_at IS NULL OR private.gi_receipt_inbox_owner_ok(q.project_id,q.owner_id,q.route_key,q.registry_id) IS NOT TRUE
 THEN RETURN 'configuration'; END IF;
 IF q.confirmed_by IS NULL THEN RETURN 'awaiting_confirmation'; END IF;
 IF p_date IS NULL OR p_date NOT BETWEEN DATE '0001-01-01' AND (clock_timestamp() AT TIME ZONE 'Europe/Vilnius')::date
   OR p_cents IS NULL OR p_cents NOT BETWEEN 1 AND 10000000 THEN RETURN 'unreadable'; END IF;
 IF q.route IS NOT NULL THEN
   IF p_litres IS NOT NULL AND (p_litres<=0 OR p_litres>=10000 OR scale(p_litres)>3) THEN RETURN 'unreadable'; END IF;
   SELECT count(*),(array_agg(x.vehicle_id))[1] INTO v_n,v FROM (
     SELECT vehicle_id FROM private.gi_real_receipt_vehicles
     WHERE (project_id,owner_id)=(q.project_id,q.owner_id) AND active LIMIT 2 FOR SHARE
   ) x;
   IF v_n<>1 THEN v:=NULL; END IF;
   ready:=p_litres IS NOT NULL AND v IS NOT NULL AND EXISTS(SELECT 1 FROM private.gi_real_receipt_fuel_sheets f
      WHERE (f.project_id,f.owner_id,f.route_key)=(q.project_id,q.owner_id,q.route_key) AND f.active);
 ELSIF p_litres IS NOT NULL THEN RETURN 'classification'; END IF;
 SELECT * INTO r FROM private.gi_real_receipt_reservations WHERE (project_id,id,author_id)=(q.project_id,q.id,q.owner_id);
 IF NOT FOUND OR r.object_name<>q.object_name OR r.claimed_sha256<>q.content_hash THEN RETURN 'file_mismatch'; END IF;
 SELECT metadata INTO m FROM storage.objects WHERE bucket_id='gi-real-receipts' AND name=q.object_name;
 IF m->>'size' IS DISTINCT FROM r.byte_count::text OR m->>'mimetype' IS DISTINCT FROM r.mime_type THEN RETURN 'file_mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE (e.project_id,e.author_id)=(q.project_id,q.owner_id)
   AND (e.id=q.id OR q.content_hash IN (e.receipt_sha256,e.receipt_claimed_sha256))) THEN RETURN 'duplicate'; END IF;
 UPDATE private.gi_receipt_inbox SET state='posting',reason=NULL,lease=NULL,until_at=NULL WHERE (project_id,id)=(p_project,p_id);
 INSERT INTO private.gi_real_expenses(project_id,id,author_id,amount_eur_cents,description,receipt_mime,receipt_filename,
   request_compensation,receipt_object,receipt_size,receipt_claimed_sha256)
 VALUES(q.project_id,q.id,q.owner_id,p_cents,q.purpose,r.mime_type,r.filename,q.compensation,
   q.object_name,r.byte_count,q.content_hash);
 UPDATE private.gi_real_expenses SET decision='accepted',reviewer_id=q.confirmed_by,
   review_note='Kvitas patvirtintas.',reviewed_at=q.confirmed_at
 WHERE (project_id,id)=(p_project,p_id) AND decision IS NULL;
 INSERT INTO private.gi_real_receipt_delivery(project_id,receipt_id,registry_external_id,route_key,kind,
   journey_id,journey_linked,travel,receipt_on,fuel_litres,vehicle_id,travel_ready)
 VALUES(q.project_id,q.id,q.registry_id,q.route_key,CASE WHEN q.route IS NULL THEN 'non_fuel' ELSE 'fuel' END,
   CASE WHEN ready THEN gen_random_uuid() END,false,
   CASE WHEN q.route IS NOT NULL THEN jsonb_build_object('confirmed',true,'travel_on',to_char(p_date,'YYYY-MM-DD'),'route',q.route) END,
   p_date,p_litres,v,CASE WHEN q.route IS NULL THEN true ELSE ready END);
 UPDATE private.gi_receipt_inbox SET state='posted' WHERE (project_id,id)=(p_project,p_id);
 RETURN 'posted';
END $$;

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_review(p_project uuid,p_id uuid,p_date date,p_cents int,p_litres numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; result text;
BEGIN
 IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 SELECT * INTO q FROM private.gi_receipt_inbox WHERE (project_id,id)=(p_project,p_id) FOR UPDATE;
 IF NOT FOUND OR q.state NOT IN ('review','posted') OR (q.owner_id=auth.uid() AND NOT private.gi_expense_director(auth.uid())) OR q.reason='file_mismatch' OR q.original_verified_at IS NULL
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 IF q.state='posted' THEN RETURN 'posted'; END IF;
 UPDATE private.gi_receipt_inbox SET confirmed_by=auth.uid(),confirmed_at=clock_timestamp() WHERE (project_id,id)=(p_project,p_id);
 result:=private.gi_receipt_inbox_post(p_project,p_id,p_date,p_cents,p_litres);
 -- A rejected review must preserve the reason the original scan stopped.
 IF result='posted' THEN
   UPDATE private.gi_receipt_inbox SET confirmed_by=auth.uid(),confirmed_at=clock_timestamp(),retry_requested=false
    WHERE (project_id,id)=(p_project,p_id);
 END IF;
 IF result<>'posted' THEN
   UPDATE private.gi_receipt_inbox SET confirmed_by=q.confirmed_by,confirmed_at=q.confirmed_at WHERE (project_id,id)=(p_project,p_id);
 END IF;
 IF result='unreadable' THEN RETURN 'validation_failed'; END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_verify_again(p_project uuid,p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE THEN RETURN false; END IF;
 UPDATE private.gi_receipt_inbox SET state='queued',reason=NULL,allow_scan=false
  WHERE (project_id,id)=(p_project,p_id) AND (owner_id<>auth.uid() OR private.gi_expense_director(auth.uid())) AND state='review'
    AND original_verified_at IS NULL AND reason IN ('configuration','interrupted');
 RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION private.gi_receipt_inbox_worker(p_project uuid,p_owner uuid,p_route text,p_registry text,
 p_id uuid,p_lease uuid,p_op text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; r private.gi_real_receipt_reservations%ROWTYPE;
 conf private.gi_receipt_inbox_config%ROWTYPE; result text; moment timestamptz:=clock_timestamp(); attempt_slot integer;
BEGIN
 IF private.gi_receipt_inbox_owner_ok(p_project,p_owner,p_route,p_registry) IS NOT TRUE THEN RETURN NULL; END IF;
 IF p_op='claim' AND p_lease IS NULL THEN
   SELECT * INTO q FROM private.gi_receipt_inbox z
    WHERE (z.project_id,z.owner_id,z.route_key,z.registry_id)=(p_project,p_owner,p_route,p_registry)
    AND (p_id IS NULL OR z.id=p_id)
    AND (z.state='queued' OR (z.state='review' AND z.retry_requested) OR (z.state='processing' AND z.until_at<=moment))
    ORDER BY z.submitted_at,z.id LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF q.state='processing' THEN
     UPDATE private.gi_receipt_inbox SET state='review',reason='interrupted',lease=NULL,until_at=NULL
      WHERE (project_id,id)=(p_project,q.id);
     RETURN '{"status":"review"}'::jsonb;
   END IF;
   SELECT * INTO STRICT r FROM private.gi_real_receipt_reservations WHERE (project_id,id)=(p_project,q.id);
   UPDATE private.gi_receipt_inbox SET state='processing',retry_requested=false,lease=gen_random_uuid(),until_at=moment+interval '2 minutes'
    WHERE (project_id,id)=(p_project,q.id) RETURNING * INTO q;
   RETURN jsonb_build_object('status','leased','id',q.id,'project_id',q.project_id,'owner_id',q.owner_id,'route_key',q.route_key,
      'registry_id',q.registry_id,'lease',q.lease,'path',q.object_name,'kind',CASE WHEN q.route IS NULL THEN 'non_fuel' ELSE 'fuel' END,
      'named_review',false,'requires_review',NOT private.gi_expense_director(q.owner_id),
      'auto_approve_own',private.gi_expense_director(q.owner_id),'sha256',encode(q.content_hash,'hex'),'bytes',r.byte_count,'mime',r.mime_type,'allow_scan',q.allow_scan);
 END IF;
 SELECT * INTO q FROM private.gi_receipt_inbox
  WHERE (project_id,owner_id,route_key,registry_id,id,lease)=(p_project,p_owner,p_route,p_registry,p_id,p_lease)
    AND state='processing' AND until_at>moment FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_op='verify' THEN
   UPDATE private.gi_receipt_inbox SET original_verified_at=moment WHERE (project_id,id)=(p_project,p_id);
   RETURN to_jsonb('verified'::text);
 ELSIF p_op='reserve' THEN
   SELECT * INTO STRICT conf FROM private.gi_receipt_inbox_config WHERE singleton FOR UPDATE;
   attempt_slot:=CASE WHEN q.scan_reserved_at IS NOT NULL AND q.review_owner=q.owner_id AND q.previous_scan_reason IS NOT NULL THEN 1 ELSE 0 END;
   IF NOT q.allow_scan OR q.original_verified_at IS NULL OR (q.scan_reserved_at IS NOT NULL AND attempt_slot=0)
     OR q.retry_reserved_at IS NOT NULL OR conf.scan_budget=0 OR conf.scan_until IS NULL OR conf.scan_until<=moment
     OR (SELECT count(scan_reserved_at)+count(retry_reserved_at) FROM private.gi_receipt_inbox)>=conf.scan_budget+conf.additional_scans
   THEN RETURN to_jsonb('scan_limit'::text); END IF;
   UPDATE receipt_scan_private.reservation_guard SET singleton=true WHERE singleton;
   IF NOT FOUND OR (SELECT count(*) FROM receipt_scan_private.reservations)>=4+conf.additional_scans
   THEN RETURN to_jsonb('scan_limit'::text); END IF;
   IF conf.additional_scans>0 AND conf.scan_until='infinity'::timestamptz THEN
     -- This finite batch has no daily throttle. The locked lifetime ceiling,
     -- permanent digest/attempt uniqueness and verified inbox lease still apply.
     IF attempt_slot=1 AND NOT EXISTS (SELECT 1 FROM receipt_scan_private.reservations
        WHERE (owner_id,project_id,file_hash,attempt)=(p_owner,p_project,encode(q.content_hash,'hex'),0))
     THEN RETURN to_jsonb('scan_limit'::text); END IF;
     INSERT INTO receipt_scan_private.reservations(owner_id,project_id,file_hash,attempt,utc_day)
       VALUES(p_owner,p_project,encode(q.content_hash,'hex'),attempt_slot,(moment AT TIME ZONE 'UTC')::date)
       ON CONFLICT DO NOTHING;
     IF NOT FOUND THEN RETURN to_jsonb('scan_limit'::text); END IF;
     result:='reserved_batch';
   ELSE
     result:=receipt_scan_private.reserve(p_owner,p_project,encode(q.content_hash,'hex'),attempt_slot);
     IF result<>'reserved' THEN RETURN to_jsonb('scan_limit'::text); END IF;
   END IF;
   UPDATE private.gi_receipt_inbox SET scan_reserved_at=coalesce(scan_reserved_at,moment),
      retry_reserved_at=CASE WHEN attempt_slot=1 THEN moment ELSE retry_reserved_at END
    WHERE (project_id,id)=(p_project,p_id);
   RETURN to_jsonb(result);
 ELSIF p_op='suggest' AND q.scan_reserved_at IS NOT NULL THEN
   IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR (p_data->>'reason' IS NOT NULL AND
       p_data->>'reason' NOT IN ('classification','missing_date','missing_amount','missing_litres','scan_response','scan_uncertain','validation_failed'))
   THEN RETURN NULL; END IF;
   UPDATE private.gi_receipt_inbox SET state='review',lease=NULL,until_at=NULL,reason=coalesce(p_data->>'reason','awaiting_confirmation'),
      suggested_on=(p_data->>'date')::date,suggested_cents=(p_data->>'cents')::integer,suggested_litres=(p_data->>'litres')::numeric
    WHERE (project_id,id)=(p_project,p_id);
   RETURN to_jsonb('review'::text);
 ELSIF p_op='post' AND private.gi_expense_director(q.owner_id) AND q.confirmed_by=q.owner_id AND q.scan_reserved_at IS NOT NULL THEN
   IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR p_data->>'category' IS DISTINCT FROM
      (CASE WHEN q.route IS NULL THEN 'non_fuel' ELSE 'fuel' END) THEN
     result:='classification';
   ELSE
     BEGIN
       result:=private.gi_receipt_inbox_post(p_project,p_id,(p_data->>'receipt_on')::date,
         (p_data->>'amount_eur_cents')::int,(p_data->>'fuel_litres')::numeric);
     EXCEPTION WHEN data_exception THEN result:='validation_failed';
     END;
   END IF;
   IF result='unreadable' THEN result:='validation_failed'; END IF;
   IF result='posted' THEN RETURN to_jsonb(result); END IF;
 ELSIF p_op='review' AND p_data->>'reason' IN ('not_scanned','scan_limit','unreadable','file_mismatch','configuration','classification',
   'scan_service','scan_response','scan_size','missing_date','missing_amount','missing_litres','scan_uncertain','validation_failed') THEN
   result:=p_data->>'reason';
 ELSE RETURN NULL;
 END IF;
 UPDATE private.gi_receipt_inbox SET state='review',reason=result,lease=NULL,until_at=NULL WHERE (project_id,id)=(p_project,p_id);
 RETURN to_jsonb(result);
END $$;

CREATE OR REPLACE FUNCTION private.gi_real_claim_receipt_delivery(p_project uuid,p_receipt uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 WITH candidate AS (
   SELECT d.project_id,d.receipt_id FROM private.gi_real_receipt_delivery d
   JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
   JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(e.project_id,e.author_id,d.route_key)
   JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
     AND m.state='active'
   WHERE (d.project_id,d.receipt_id)=(p_project,p_receipt) AND e.decision='accepted'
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
   'kind',d.kind,'travel_ready',d.travel_ready,'travel',d.travel,'route_key',d.route_key,'state',d.state,'lease_id',d.lease_id,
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

CREATE OR REPLACE FUNCTION private.gi_real_run_original(p_project uuid,p_receipt uuid,p_owner uuid,p_lease uuid,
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
   AND e.decision='accepted' AND m.state='active'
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
     IF job.kind='fuel' AND job.travel_ready THEN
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
      OR coalesce(p_data->>1,'') COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$'
      OR (p_data->>0 IS NOT NULL AND (p_data->>0) COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$') THEN RETURN NULL; END IF;
   -- A null drive means a verified My Drive folder, not an unrestricted target.
   IF p_data->>0 IS NULL AND NOT EXISTS(SELECT 1 FROM private.gi_expense_project_config c
      WHERE c.project_id=p_project AND c.root_id=p_data->>1 AND c.drive_id IS NULL) THEN RETURN NULL; END IF;
   IF EXISTS(SELECT 1 FROM private.gi_expense_project_config c WHERE c.project_id=p_project
      AND c.root_id IS NOT NULL AND p_data IS DISTINCT FROM jsonb_build_array(c.drive_id,c.root_id)) THEN RETURN NULL; END IF;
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
          coalesce(to_json(v_target->>0)::text,'null'),to_json(v_parent),to_json(v_name))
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

CREATE OR REPLACE FUNCTION private.gi_real_claim_due_original(p_project uuid,p_owner uuid,p_route text,p_registry text)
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
   AND e.decision='accepted' AND m.state='active' AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
   AND EXISTS(SELECT 1 FROM private.gi_real_case_gate WHERE singleton AND expenses_enabled)
   AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls a WHERE a.user_id=u.id AND a.suspended)
   AND d.attempt_count<5
   AND (d.state='submitted' OR d.state='retry' OR d.lease_id IS NOT NULL)
   AND (d.state='submitted' OR (d.state='retry' AND d.retry_after<=v_now)
     OR (d.state IN ('processing','drive_stored') AND d.lease_until<=v_now))
   AND (d.kind='non_fuel' OR NOT d.travel_ready OR (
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

CREATE OR REPLACE FUNCTION private.gi_real_project_expenses(p_project uuid,p_id uuid,p_after uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',e.id,'project_id',e.project_id,'author_id',e.author_id,
    'amount_eur_cents',e.amount_eur_cents,'description',e.description,'submitted_at',e.submitted_at,
    'state',coalesce(e.decision,'submitted'),
    'review_note',e.review_note,'reviewed_at',e.reviewed_at,
    'purpose',e.description,'receipt_mime',e.receipt_mime,'receipt_filename',e.receipt_filename,
    'request_compensation',e.request_compensation,'auto_approved',e.auto_approved,
    'submitter_name',(SELECT u.display_name FROM public.gi_profiles u WHERE u.id=e.author_id),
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
      'kind',d.kind,'travel_ready',d.travel_ready,'journey_id',d.journey_id,'submitted_at',d.submitted_at,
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

CREATE OR REPLACE FUNCTION private.gi_real_receipt_recovery_read_allowed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT current_setting('request.method',true)='GET'
   AND split_part(current_setting('request.path',true),'?',1) IN (
     '/object/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/authenticated/gi-real-receipts/'||p_name,
     '/object/info/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/info/authenticated/gi-real-receipts/'||p_name)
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
     WHERE e.receipt_object=p_name AND a.auth_user_id=auth.uid() AND m.state='active' AND e.decision='accepted'
       AND d.state IN ('processing','drive_stored') AND d.lease_until>clock_timestamp()
       AND d.workspace_drive_target IS NOT NULL
       AND d.lease_id::text=(nullif(current_setting('request.headers',true),'')::jsonb->>'x-gi-receipt-lease')
       AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
       AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls c WHERE c.user_id=u.id AND c.suspended)
       AND (d.kind='non_fuel' OR NOT d.travel_ready OR (
         EXISTS(SELECT 1 FROM private.gi_real_receipt_vehicles v
           WHERE (v.project_id,v.vehicle_id,v.owner_id)=(d.project_id,d.vehicle_id,e.author_id) AND v.active)
         AND EXISTS(SELECT 1 FROM private.gi_real_receipt_fuel_sheets f
           WHERE (f.project_id,f.owner_id,f.route_key)=(d.project_id,e.author_id,d.route_key)
             AND f.active AND f.target=d.workspace_sheet_target))))
$$;

CREATE OR REPLACE FUNCTION private.gi_real_advance_receipt_delivery(p_project uuid,p_receipt uuid,p_lease uuid,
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
   AND EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE (e.project_id,e.id)=(d.project_id,d.receipt_id) AND e.decision='accepted')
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

NOTIFY pgrst, 'reload schema';
COMMIT;
