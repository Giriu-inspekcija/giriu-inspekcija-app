-- Preserve historical reasons and the permissions on all four existing functions.
ALTER TABLE private.gi_receipt_inbox
  DROP CONSTRAINT gi_receipt_inbox_reason_check,
  ADD CONSTRAINT gi_receipt_inbox_reason_check CHECK(reason IN (
    'not_scanned','scan_limit','unreadable','file_mismatch','configuration','classification','duplicate','interrupted',
    'scan_service','scan_response','scan_size','missing_date','missing_amount','missing_litres','scan_uncertain','validation_failed'));

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_submit(p_project uuid,p_id uuid,p_purpose text,p_route text,p_compensation boolean,p_allow_scan boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); r private.gi_real_receipt_reservations%ROWTYPE; v private.gi_receipt_inbox%ROWTYPE;
 existing_id uuid; v_route text; v_registry text; m jsonb;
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
   RETURN jsonb_build_object('id',v.id,'duplicate',true,'state',v.state);
 END IF;
 SELECT e.id INTO existing_id FROM private.gi_real_expenses e
 WHERE (e.project_id,e.author_id)=(p_project,u) AND r.claimed_sha256 IN (e.receipt_sha256,e.receipt_claimed_sha256)
 ORDER BY e.id LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('id',existing_id,'duplicate',true,'state','posted'); END IF;
 INSERT INTO private.gi_receipt_inbox(project_id,id,owner_id,route_key,registry_id,object_name,content_hash,purpose,route,compensation,allow_scan)
 VALUES(p_project,p_id,u,v_route,v_registry,r.object_name,r.claimed_sha256,btrim(p_purpose),btrim(p_route),p_compensation,p_allow_scan);
 RETURN jsonb_build_object('id',p_id,'duplicate',false,'state','queued');
END $$;

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_list(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(x.row ORDER BY x.submitted_at DESC,x.id DESC),'[]'::jsonb) FROM (
   SELECT q.id,q.submitted_at, jsonb_build_object('id',q.id,'purpose',q.purpose,'route',q.route,'compensation',q.compensation,
     'own_submission',q.owner_id=auth.uid(),'state',q.state,'reason',q.reason,'submitted_at',q.submitted_at,'verified',q.original_verified_at IS NOT NULL,
     'path',CASE WHEN private.gi_real_expense_access(p_project,'review') IS TRUE AND q.state='review' THEN q.object_name END) row
   FROM private.gi_receipt_inbox q WHERE q.project_id=p_project AND q.state<>'posted'
   AND (private.gi_real_expense_access(p_project,'review') IS TRUE
     OR (q.owner_id=auth.uid() AND private.gi_real_expense_access(p_project,'submit') IS TRUE))
   ORDER BY q.submitted_at DESC,q.id DESC LIMIT 50
 ) x
$$;

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_review(p_project uuid,p_id uuid,p_date date,p_cents int,p_litres numeric) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; result text;
BEGIN
 IF private.gi_real_expense_access(p_project,'review') IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 SELECT * INTO q FROM private.gi_receipt_inbox WHERE (project_id,id)=(p_project,p_id) FOR UPDATE;
 IF NOT FOUND OR q.state NOT IN ('review','posted') OR q.owner_id=auth.uid() OR q.reason='file_mismatch' OR q.original_verified_at IS NULL
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 IF q.state='posted' THEN RETURN 'posted'; END IF;
 result:=private.gi_receipt_inbox_post(p_project,p_id,p_date,p_cents,p_litres);
 -- A rejected review must preserve the reason the original scan stopped.
 IF result='unreadable' THEN RETURN 'validation_failed'; END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private.gi_receipt_inbox_worker(p_project uuid,p_owner uuid,p_route text,p_registry text,
 p_id uuid,p_lease uuid,p_op text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE q private.gi_receipt_inbox%ROWTYPE; r private.gi_real_receipt_reservations%ROWTYPE;
 conf private.gi_receipt_inbox_config%ROWTYPE; result text; moment timestamptz:=clock_timestamp();
BEGIN
 IF private.gi_receipt_inbox_owner_ok(p_project,p_owner,p_route,p_registry) IS NOT TRUE THEN RETURN NULL; END IF;
 IF p_op='claim' AND p_lease IS NULL THEN
   SELECT * INTO q FROM private.gi_receipt_inbox z
    WHERE (z.project_id,z.owner_id,z.route_key,z.registry_id)=(p_project,p_owner,p_route,p_registry)
    AND (p_id IS NULL OR z.id=p_id)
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
