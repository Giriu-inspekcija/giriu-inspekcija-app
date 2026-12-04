-- Deployment leaves the existing allowance and deadline intact. Setting the
-- additional count to 100 is a separate, idempotent activation (never += 100).
ALTER TABLE private.gi_receipt_inbox_config
  ADD COLUMN additional_scans integer NOT NULL DEFAULT 0 CHECK (additional_scans BETWEEN 0 AND 100);

CREATE OR REPLACE FUNCTION public.receipt_scan_reserve(p_project uuid, p_hash text, p_attempt integer)
returns text language plpgsql volatile security definer set search_path = pg_catalog
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null or (p_project = any(private.gi_real_workspace_receipt_projects())) is not true then
    return 'forbidden';
  end if;
  -- Keep the additional allowance exclusive to verified, consented inbox jobs.
  update receipt_scan_private.reservation_guard set singleton=true where singleton;
  if not found then return 'forbidden'; end if;
  if exists (select 1 from receipt_scan_private.reservations
             where (owner_id,project_id,file_hash,attempt)=(caller,p_project,p_hash,p_attempt)) then
    return 'duplicate';
  end if;
  if (select count(*) from receipt_scan_private.reservations)>=4 then return 'quota_exhausted'; end if;
  return receipt_scan_private.reserve(caller, p_project, p_hash, p_attempt);
end;
$$;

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
   IF NOT q.allow_scan OR q.original_verified_at IS NULL OR q.scan_reserved_at IS NOT NULL OR conf.scan_budget=0 OR conf.scan_until IS NULL OR conf.scan_until<=moment
     OR (SELECT count(*) FROM private.gi_receipt_inbox z WHERE z.scan_reserved_at IS NOT NULL)>=conf.scan_budget+conf.additional_scans
   THEN RETURN to_jsonb('scan_limit'::text); END IF;
   -- One lifetime ceiling across old and new reservations, serialized with all callers.
   UPDATE receipt_scan_private.reservation_guard SET singleton=true WHERE singleton;
   IF NOT FOUND OR (SELECT count(*) FROM receipt_scan_private.reservations)>=4+conf.additional_scans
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
