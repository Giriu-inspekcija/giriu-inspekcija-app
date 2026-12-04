-- Named confirmation is limited to the designated receipt and its existing
-- project reviewer. Rows without a designation retain independent review.
ALTER TABLE private.gi_receipt_inbox
 ADD COLUMN review_owner uuid REFERENCES public.gi_profiles(id) CHECK(review_owner=owner_id),
 ADD COLUMN retry_requested boolean NOT NULL DEFAULT false CHECK(NOT retry_requested OR review_owner IS NOT NULL),
 ADD COLUMN previous_scan_reason text,
 ADD COLUMN retry_reserved_at timestamptz,
 ADD COLUMN suggested_on date,
 ADD COLUMN suggested_cents integer CHECK(suggested_cents BETWEEN 1 AND 10000000),
 ADD COLUMN suggested_litres numeric CHECK(suggested_litres>0 AND suggested_litres<10000 AND scale(suggested_litres)<=3),
 ADD COLUMN confirmed_by uuid REFERENCES public.gi_profiles(id),
 ADD COLUMN confirmed_at timestamptz;

CREATE OR REPLACE FUNCTION public.gi_receipt_inbox_list(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(x.row ORDER BY x.submitted_at DESC,x.id DESC),'[]'::jsonb) FROM (
   SELECT q.id,q.submitted_at, jsonb_build_object('id',q.id,'purpose',q.purpose,'route',q.route,'compensation',q.compensation,
     'own_submission',q.owner_id=auth.uid(),
     'can_confirm',private.gi_real_expense_access(p_project,'review') IS TRUE AND
        CASE WHEN q.review_owner IS NULL THEN q.owner_id<>auth.uid() ELSE q.review_owner=auth.uid() END,
     'suggestion',CASE WHEN q.review_owner=auth.uid() AND private.gi_real_expense_access(p_project,'review') IS TRUE
       THEN jsonb_build_object('date',q.suggested_on,'cents',q.suggested_cents,'litres',q.suggested_litres) END,'state',q.state,'reason',q.reason,'submitted_at',q.submitted_at,'verified',q.original_verified_at IS NOT NULL,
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
 IF NOT FOUND OR q.state NOT IN ('review','posted') OR (CASE WHEN q.review_owner IS NULL THEN q.owner_id=auth.uid() ELSE q.review_owner<>auth.uid() END) OR q.reason='file_mismatch' OR q.original_verified_at IS NULL
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt review unavailable'; END IF;
 IF q.state='posted' THEN RETURN 'posted'; END IF;
 result:=private.gi_receipt_inbox_post(p_project,p_id,p_date,p_cents,p_litres);
 -- A rejected review must preserve the reason the original scan stopped.
 IF result='posted' THEN
   UPDATE private.gi_receipt_inbox SET confirmed_by=auth.uid(),confirmed_at=clock_timestamp(),retry_requested=false
    WHERE (project_id,id)=(p_project,p_id);
 END IF;
 IF result='unreadable' THEN RETURN 'validation_failed'; END IF;
 RETURN result;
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
      'named_review',q.review_owner IS NOT NULL,'sha256',encode(q.content_hash,'hex'),'bytes',r.byte_count,'mime',r.mime_type,'allow_scan',q.allow_scan);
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
 ELSIF p_op='suggest' AND q.review_owner IS NOT NULL AND q.retry_reserved_at IS NOT NULL THEN
   IF jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR (p_data->>'reason' IS NOT NULL AND
       p_data->>'reason' NOT IN ('classification','missing_date','missing_amount','missing_litres','scan_response','scan_uncertain','validation_failed'))
   THEN RETURN NULL; END IF;
   UPDATE private.gi_receipt_inbox SET state='review',lease=NULL,until_at=NULL,reason=p_data->>'reason',
      suggested_on=(p_data->>'date')::date,suggested_cents=(p_data->>'cents')::integer,suggested_litres=(p_data->>'litres')::numeric
    WHERE (project_id,id)=(p_project,p_id);
   RETURN to_jsonb('review'::text);
 ELSIF p_op='post' AND q.review_owner IS NULL AND q.scan_reserved_at IS NOT NULL THEN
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
