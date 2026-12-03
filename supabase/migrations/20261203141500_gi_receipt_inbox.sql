BEGIN;
CREATE TABLE private.gi_receipt_inbox_config (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 enabled boolean NOT NULL DEFAULT false,
 scan_until timestamptz,
 -- Separate additional guard: NULL or zero allows no paid automatic scans.
 scan_budget integer NOT NULL DEFAULT 0 CHECK (scan_budget BETWEEN 0 AND 4)
);
INSERT INTO private.gi_receipt_inbox_config DEFAULT VALUES;
CREATE TABLE private.gi_receipt_inbox (
 project_id uuid NOT NULL, id uuid NOT NULL,
 owner_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 route_key text NOT NULL,
 registry_id private.gi_real_registry_id NOT NULL,
 object_name text NOT NULL UNIQUE REFERENCES private.gi_real_receipt_reservations(object_name),
 content_hash bytea NOT NULL CHECK(octet_length(content_hash)=32),
 purpose text NOT NULL CHECK(char_length(purpose) BETWEEN 1 AND 500 AND purpose !~ '[[:cntrl:]]'),
 route text CHECK(route IS NULL OR (char_length(route) BETWEEN 1 AND 500 AND route !~ '[[:cntrl:]]')),
 compensation boolean NOT NULL, allow_scan boolean NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','processing','review','posting','posted')),
 reason text CHECK(reason IS NULL OR reason IN ('not_scanned','scan_limit','unreadable','file_mismatch','configuration','classification','duplicate','interrupted')),
 lease uuid, until_at timestamptz,
 original_verified_at timestamptz,
 scan_reserved_at timestamptz,
 submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(project_id,id),
 UNIQUE(project_id,owner_id,content_hash),
 FOREIGN KEY(project_id,id) REFERENCES private.gi_real_receipt_reservations(project_id,id),
 CHECK((state='processing') = (lease IS NOT NULL AND until_at IS NOT NULL)),
 CHECK(num_nonnulls(lease,until_at) IN (0,2))
);
ALTER TABLE private.gi_receipt_inbox_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_receipt_inbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_receipt_inbox_config,private.gi_receipt_inbox FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX gi_receipt_inbox_due ON private.gi_receipt_inbox
 (project_id,owner_id,route_key,registry_id,submitted_at,id) WHERE state IN ('queued','processing');

CREATE FUNCTION private.gi_receipt_inbox_owner_ok(p_project uuid,p_owner uuid,p_route text,p_registry text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (
   SELECT 1 FROM private.gi_real_receipt_routes r
   JOIN private.gi_real_project_registry m ON m.project_id=r.project_id AND m.state='active'
   JOIN private.gi_real_expense_members s ON (s.project_id,s.user_id)=(r.project_id,r.user_id) AND s.permission='submit'
   JOIN public.gi_profiles u ON u.id=s.user_id AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
   JOIN private.gi_real_case_gate g ON g.singleton AND g.expenses_enabled
   JOIN private.gi_receipt_inbox_config q ON q.singleton AND q.enabled
   WHERE (r.project_id,r.user_id,r.route_key,m.external_id)=(p_project,p_owner,p_route,p_registry)
   AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls c WHERE c.user_id=u.id AND c.suspended)
 )
$$;
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_owner_ok(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.gi_receipt_inbox_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT (SELECT private.gi_real_expenses_enabled()) IS TRUE AND
   EXISTS(SELECT 1 FROM private.gi_receipt_inbox_config WHERE singleton AND enabled)
$$;

CREATE FUNCTION public.gi_receipt_inbox_submit(p_project uuid,p_id uuid,p_purpose text,p_route text,p_compensation boolean,p_allow_scan boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); r private.gi_real_receipt_reservations%ROWTYPE; v private.gi_receipt_inbox%ROWTYPE;
 v_route text; v_registry text; m jsonb;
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
   RETURN jsonb_build_object('id',v.id,'duplicate',v.id<>p_id,'state',v.state);
 END IF;
 IF EXISTS(SELECT 1 FROM private.gi_real_expenses e
   WHERE (e.project_id,e.author_id)=(p_project,u) AND r.claimed_sha256 IN (e.receipt_sha256,e.receipt_claimed_sha256))
 THEN RETURN jsonb_build_object('id',p_id,'duplicate',true,'state','posted'); END IF;
 INSERT INTO private.gi_receipt_inbox(project_id,id,owner_id,route_key,registry_id,object_name,content_hash,purpose,route,compensation,allow_scan)
 VALUES(p_project,p_id,u,v_route,v_registry,r.object_name,r.claimed_sha256,btrim(p_purpose),btrim(p_route),p_compensation,p_allow_scan);
 RETURN jsonb_build_object('id',p_id,'duplicate',false,'state','queued');
END $$;

CREATE FUNCTION public.gi_receipt_inbox_list(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(x.row ORDER BY x.submitted_at DESC,x.id DESC),'[]'::jsonb) FROM (
   SELECT q.id,q.submitted_at, jsonb_build_object('id',q.id,'purpose',q.purpose,'route',q.route,'compensation',q.compensation,
     'state',q.state,'reason',q.reason,'submitted_at',q.submitted_at,'verified',q.original_verified_at IS NOT NULL,
     'path',CASE WHEN private.gi_real_expense_access(p_project,'review') IS TRUE AND q.state='review' THEN q.object_name END) row
   FROM private.gi_receipt_inbox q WHERE q.project_id=p_project AND q.state<>'posted'
   AND (private.gi_real_expense_access(p_project,'review') IS TRUE
     OR (q.owner_id=auth.uid() AND private.gi_real_expense_access(p_project,'submit') IS TRUE))
   ORDER BY q.submitted_at DESC,q.id DESC LIMIT 50
 ) x
$$;
REVOKE ALL ON FUNCTION public.gi_receipt_inbox_enabled(),public.gi_receipt_inbox_submit(uuid,uuid,text,text,boolean,boolean),public.gi_receipt_inbox_list(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.gi_receipt_inbox_enabled(),public.gi_receipt_inbox_submit(uuid,uuid,text,text,boolean,boolean),public.gi_receipt_inbox_list(uuid)
 TO authenticated;

-- Prevent an old client from finalizing a receipt already queued for review.
CREATE FUNCTION private.gi_receipt_inbox_guard_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM private.gi_receipt_inbox q
    WHERE (q.project_id,q.id)=(NEW.project_id,NEW.id) AND q.state<>'posting')
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt is in the intake queue'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gi_receipt_inbox_guard_post BEFORE INSERT ON private.gi_real_expenses
FOR EACH ROW EXECUTE FUNCTION private.gi_receipt_inbox_guard_post();
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_guard_post() FROM PUBLIC,anon,authenticated,service_role;

-- Exact object reads only: finance review or a worker with that one live lease.
CREATE FUNCTION private.gi_receipt_inbox_read(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT current_setting('request.method',true)='GET'
  AND split_part(current_setting('request.path',true),'?',1) IN (
    '/object/authenticated/gi-real-receipts/'||p_name,'/storage/v1/object/authenticated/gi-real-receipts/'||p_name,
    '/object/info/authenticated/gi-real-receipts/'||p_name,'/storage/v1/object/info/authenticated/gi-real-receipts/'||p_name)
  AND EXISTS(SELECT 1 FROM private.gi_receipt_inbox q WHERE q.object_name=p_name
    AND ((q.state='review' AND private.gi_real_expense_access(q.project_id,'review') IS TRUE)
    OR (q.state='processing' AND q.until_at>clock_timestamp()
      AND q.lease::text=(nullif(current_setting('request.headers',true),'')::jsonb->>'x-gi-receipt-lease')
      AND private.gi_receipt_inbox_owner_ok(q.project_id,q.owner_id,q.route_key,q.registry_id)
      AND EXISTS(SELECT 1 FROM private.gi_real_receipt_recovery_readers a
        WHERE (a.auth_user_id,a.project_id,a.owner_id,a.route_key)=(auth.uid(),q.project_id,q.owner_id,q.route_key)))))
$$;
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_read(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.gi_receipt_inbox_read(text) TO authenticated;
CREATE POLICY gi_receipt_inbox_exact_read ON storage.objects FOR SELECT TO authenticated
 USING(bucket_id='gi-real-receipts' AND private.gi_receipt_inbox_read(name));
ALTER POLICY gi_real_receipt_read_guard ON storage.objects USING (
 bucket_id<>'gi-real-receipts' OR private.gi_real_receipt_download_allowed(name)
 OR private.gi_real_receipt_recovery_read_allowed(name) OR private.gi_receipt_inbox_read(name));

CREATE FUNCTION private.gi_receipt_inbox_post(p_project uuid,p_id uuid,p_date date,p_cents int,p_litres numeric)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; r private.gi_real_receipt_reservations%ROWTYPE; v uuid; v_n int; m jsonb;
BEGIN
 SELECT * INTO q FROM private.gi_receipt_inbox WHERE (project_id,id)=(p_project,p_id) FOR UPDATE;
 IF NOT FOUND OR q.state NOT IN ('processing','review') OR q.original_verified_at IS NULL OR private.gi_receipt_inbox_owner_ok(q.project_id,q.owner_id,q.route_key,q.registry_id) IS NOT TRUE
 THEN RETURN 'configuration'; END IF;
 IF p_date IS NULL OR p_date NOT BETWEEN DATE '0001-01-01' AND (clock_timestamp() AT TIME ZONE 'Europe/Vilnius')::date
   OR p_cents IS NULL OR p_cents NOT BETWEEN 1 AND 10000000 THEN RETURN 'unreadable'; END IF;
 IF q.route IS NOT NULL THEN
   IF p_litres IS NULL OR p_litres<=0 OR p_litres>=10000 OR scale(p_litres)>3 THEN RETURN 'unreadable'; END IF;
   SELECT count(*),(array_agg(x.vehicle_id))[1] INTO v_n,v FROM (
     SELECT vehicle_id FROM private.gi_real_receipt_vehicles
     WHERE (project_id,owner_id)=(q.project_id,q.owner_id) AND active LIMIT 2 FOR SHARE
   ) x;
   IF v_n<>1 OR NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_fuel_sheets f
      WHERE (f.project_id,f.owner_id,f.route_key)=(q.project_id,q.owner_id,q.route_key) AND f.active)
   THEN RETURN 'configuration'; END IF;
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
 INSERT INTO private.gi_real_receipt_delivery(project_id,receipt_id,registry_external_id,route_key,kind,
   journey_id,journey_linked,travel,receipt_on,fuel_litres,vehicle_id)
 VALUES(q.project_id,q.id,q.registry_id,q.route_key,CASE WHEN q.route IS NULL THEN 'non_fuel' ELSE 'fuel' END,
   CASE WHEN q.route IS NOT NULL THEN gen_random_uuid() END,false,
   CASE WHEN q.route IS NOT NULL THEN jsonb_build_object('confirmed',true,'travel_on',to_char(p_date,'YYYY-MM-DD'),'route',q.route) END,
   p_date,p_litres,v);
 UPDATE private.gi_receipt_inbox SET state='posted' WHERE (project_id,id)=(p_project,p_id);
 RETURN 'posted';
END $$;
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_post(uuid,uuid,date,int,numeric) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.gi_receipt_inbox_review(p_project uuid,p_id uuid,p_date date,p_cents int,p_litres numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; result text;
BEGIN
 IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 SELECT * INTO q FROM private.gi_receipt_inbox WHERE (project_id,id)=(p_project,p_id) FOR UPDATE;
 IF NOT FOUND OR q.state NOT IN ('review','posted') OR q.owner_id=auth.uid() OR q.reason='file_mismatch' OR q.original_verified_at IS NULL
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 IF q.state='posted' THEN RETURN 'posted'; END IF;
 result:=private.gi_receipt_inbox_post(p_project,p_id,p_date,p_cents,p_litres);
 IF result<>'posted' THEN UPDATE private.gi_receipt_inbox SET reason=result WHERE (project_id,id)=(p_project,p_id); END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.gi_receipt_inbox_review(uuid,uuid,date,int,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.gi_receipt_inbox_review(uuid,uuid,date,int,numeric) TO authenticated;

CREATE FUNCTION public.gi_receipt_inbox_verify_again(p_project uuid,p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE THEN RETURN false; END IF;
 UPDATE private.gi_receipt_inbox SET state='queued',reason=NULL,allow_scan=false
  WHERE (project_id,id)=(p_project,p_id) AND owner_id<>auth.uid() AND state='review'
    AND original_verified_at IS NULL AND reason IN ('configuration','interrupted');
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.gi_receipt_inbox_verify_again(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.gi_receipt_inbox_verify_again(uuid,uuid) TO authenticated;

-- Only the existing recovery executor can lease, accept, or fail one queued job.
CREATE FUNCTION private.gi_receipt_inbox_worker(p_project uuid,p_owner uuid,p_route text,p_registry text,
 p_id uuid,p_lease uuid,p_op text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; r private.gi_real_receipt_reservations%ROWTYPE;
 conf private.gi_receipt_inbox_config%ROWTYPE; result text; moment timestamptz:=clock_timestamp();
BEGIN
 IF private.gi_receipt_inbox_owner_ok(p_project,p_owner,p_route,p_registry) IS NOT TRUE THEN RETURN NULL; END IF;
 IF p_op='claim' AND p_id IS NULL AND p_lease IS NULL THEN
   SELECT * INTO q FROM private.gi_receipt_inbox z
    WHERE (z.project_id,z.owner_id,z.route_key,z.registry_id)=(p_project,p_owner,p_route,p_registry)
    AND (z.state='queued' OR (z.state='processing' AND z.until_at<=moment))
    ORDER BY z.submitted_at,z.id LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF q.state='processing' THEN
     UPDATE private.gi_receipt_inbox SET state='review',reason='interrupted',lease=NULL,until_at=NULL
      WHERE (project_id,id)=(p_project,q.id);
     RETURN '{"status":"review"}'::jsonb;
   END IF;
   SELECT * INTO STRICT r FROM private.gi_real_receipt_reservations WHERE (project_id,id)=(p_project,q.id);
   UPDATE private.gi_receipt_inbox SET state='processing',lease=gen_random_uuid(),until_at=moment+interval '2 minutes'
    WHERE (project_id,id)=(p_project,q.id) RETURNING * INTO q;
   RETURN jsonb_build_object('status','leased','id',q.id,'project_id',q.project_id,'owner_id',q.owner_id,'route_key',q.route_key,
      'registry_id',q.registry_id,'lease',q.lease,'path',q.object_name,'kind',CASE WHEN q.route IS NULL THEN 'non_fuel' ELSE 'fuel' END,
      'sha256',encode(q.content_hash,'hex'),'bytes',r.byte_count,'mime',r.mime_type,'allow_scan',q.allow_scan);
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
   IF NOT q.allow_scan OR q.original_verified_at IS NULL OR q.scan_reserved_at IS NOT NULL OR conf.scan_until IS NULL OR conf.scan_until<=moment
     OR (SELECT count(*) FROM private.gi_receipt_inbox z WHERE z.scan_reserved_at IS NOT NULL)>=conf.scan_budget
   THEN RETURN to_jsonb('scan_limit'::text); END IF;
   -- Share the original pilot's serialization fence and do not consume beyond
   -- its four lifetime reservations, including slots already used by the old UI.
   UPDATE receipt_scan_private.reservation_guard SET singleton=true WHERE singleton;
   IF NOT FOUND OR (SELECT count(*) FROM receipt_scan_private.reservations)>=4
   THEN RETURN to_jsonb('scan_limit'::text); END IF;
   result:=receipt_scan_private.reserve(p_owner,p_project,encode(q.content_hash,'hex'),0);
   IF result<>'reserved' THEN RETURN to_jsonb('scan_limit'::text); END IF;
   UPDATE private.gi_receipt_inbox SET scan_reserved_at=moment WHERE (project_id,id)=(p_project,p_id);
   RETURN to_jsonb('reserved'::text);
 ELSIF p_op='post' AND q.scan_reserved_at IS NOT NULL THEN
   IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR p_data->>'category' IS DISTINCT FROM
      (CASE WHEN q.route IS NULL THEN 'non_fuel' ELSE 'fuel' END) THEN
     result:='classification';
   ELSE
     BEGIN
       result:=private.gi_receipt_inbox_post(p_project,p_id,(p_data->>'receipt_on')::date,
         (p_data->>'amount_eur_cents')::int,(p_data->>'fuel_litres')::numeric);
     EXCEPTION WHEN data_exception THEN result:='unreadable';
     END;
   END IF;
   IF result='posted' THEN RETURN to_jsonb(result); END IF;
 ELSIF p_op='review' AND p_data->>'reason' IN ('not_scanned','scan_limit','unreadable','file_mismatch','configuration','classification') THEN
   result:=p_data->>'reason';
 ELSE RETURN NULL;
 END IF;
 UPDATE private.gi_receipt_inbox SET state='review',reason=result,lease=NULL,until_at=NULL WHERE (project_id,id)=(p_project,p_id);
 RETURN to_jsonb(result);
END $$;
REVOKE ALL ON FUNCTION private.gi_receipt_inbox_worker(uuid,uuid,text,text,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Synthetic CI has no production recovery role. Production release verifies this exact existing role.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='gi_receipt_recovery') THEN
   GRANT EXECUTE ON FUNCTION private.gi_receipt_inbox_worker(uuid,uuid,text,text,uuid,uuid,text,jsonb) TO gi_receipt_recovery;
 END IF;
END $$;
COMMIT;
