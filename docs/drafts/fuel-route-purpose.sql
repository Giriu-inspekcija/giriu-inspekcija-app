-- DRAFT ONLY. Apply as a new versioned migration after isolated acceptance.
-- Separates the user-confirmed route from the purpose without changing access,
-- original receipts, delivery destinations, function identity or old snapshots.
-- Deploy this replacement and the receipt-workspace runtime before the new client.
BEGIN;
-- Preserve the existing function identity, execution privileges and legacy journey snapshots.
CREATE OR REPLACE FUNCTION private.gi_real_submit_workspace_receipt(p_project uuid,p_id uuid,p_expected_user uuid,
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
   IF p_travel - ARRAY['confirmed','travel_on','origin','destination','distance_m','route'] <> '{}'::jsonb
      OR p_travel->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(p_travel->'travel_on') IS DISTINCT FROM 'string'
      OR coalesce(p_travel->>'travel_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   THEN
     RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid fuel travel';
   END IF;
   IF p_travel ? 'route' THEN
     IF jsonb_typeof(p_travel->'route') IS DISTINCT FROM 'string'
        OR p_travel ?| ARRAY['origin','destination','distance_m']
        OR char_length(btrim(p_travel->>'route')) NOT BETWEEN 1 AND 500
        OR p_travel->>'route' ~ '[[:cntrl:]]' THEN
       RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid confirmed route description';
     END IF;
     v_travel:=p_travel || jsonb_build_object('route',btrim(p_travel->>'route'));
   ELSE
     IF jsonb_typeof(p_travel->'origin') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_travel->'destination') IS DISTINCT FROM 'string'
      OR char_length(p_travel->>'origin') NOT BETWEEN 1 AND 160
      OR char_length(p_travel->>'destination') NOT BETWEEN 1 AND 160
      OR p_travel->>'origin' !~ '[^[:space:]]' OR p_travel->>'destination' !~ '[^[:space:]]'
      OR p_travel->>'origin' ~ '[[:cntrl:]]' OR p_travel->>'destination' ~ '[[:cntrl:]]'
      OR (p_travel ? 'distance_m' AND (jsonb_typeof(p_travel->'distance_m') IS DISTINCT FROM 'number'
          OR p_travel->>'distance_m' !~ '^[1-9][0-9]{0,6}$')) THEN
       RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid fuel travel';
     END IF;
     v_travel:=p_travel || jsonb_build_object('origin',btrim(p_travel->>'origin'),'destination',btrim(p_travel->>'destination'));
   END IF;
   v_day:=(p_travel->>'travel_on')::date;
   v_travel:=v_travel || jsonb_build_object('travel_on',to_char(v_day,'YYYY-MM-DD'));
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

COMMIT;

