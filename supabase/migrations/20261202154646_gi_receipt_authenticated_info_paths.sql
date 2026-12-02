-- Storage authenticated downloads may inspect metadata through the exact info route.
-- Preserve both distinct authorization predicates, function identities, owners and ACLs.
-- No public info, listing, signing or non-GET route is added.
CREATE OR REPLACE FUNCTION private.gi_real_receipt_download_allowed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT current_setting('request.method',true)='GET'
   AND split_part(current_setting('request.path',true),'?',1) IN (
     '/object/gi-real-receipts/'||p_name,
     '/object/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/gi-real-receipts/'||p_name,
     '/storage/v1/object/authenticated/gi-real-receipts/'||p_name,
     '/object/info/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/info/authenticated/gi-real-receipts/'||p_name)
   AND EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE e.receipt_object=p_name
     AND (private.gi_real_expense_access(e.project_id,'review') IS TRUE
       OR (e.author_id=auth.uid() AND private.gi_real_expense_access(e.project_id,'submit') IS TRUE)))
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
     WHERE e.receipt_object=p_name AND a.auth_user_id=auth.uid() AND m.state='active'
       AND d.state IN ('processing','drive_stored') AND d.lease_until>clock_timestamp()
       AND d.workspace_drive_target IS NOT NULL
       AND d.lease_id::text=(nullif(current_setting('request.headers',true),'')::jsonb->>'x-gi-receipt-lease')
       AND u.registration_state='active' AND u.role IN ('volunteer','admin','coordinator')
       AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls c WHERE c.user_id=u.id AND c.suspended)
       AND (d.kind='non_fuel' OR (
         EXISTS(SELECT 1 FROM private.gi_real_receipt_vehicles v
           WHERE (v.project_id,v.vehicle_id,v.owner_id)=(d.project_id,d.vehicle_id,e.author_id) AND v.active)
         AND EXISTS(SELECT 1 FROM private.gi_real_receipt_fuel_sheets f
           WHERE (f.project_id,f.owner_id,f.route_key)=(d.project_id,e.author_id,d.route_key)
             AND f.active AND f.target=d.workspace_sheet_target))))
$$;
