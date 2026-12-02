-- The authenticated legacy download also inspects its exact object-info route.
-- Keep owner/reviewer authorization, GET-only scope, function owner and ACLs unchanged.
-- Recovery continues to deny the legacy info route; no public info path is added.
CREATE OR REPLACE FUNCTION private.gi_real_receipt_download_allowed(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT current_setting('request.method',true)='GET'
   AND split_part(current_setting('request.path',true),'?',1) IN (
     '/object/gi-real-receipts/'||p_name,
     '/object/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/gi-real-receipts/'||p_name,
     '/storage/v1/object/authenticated/gi-real-receipts/'||p_name,
     '/object/info/authenticated/gi-real-receipts/'||p_name,
     '/storage/v1/object/info/authenticated/gi-real-receipts/'||p_name,
     '/object/info/gi-real-receipts/'||p_name,
     '/storage/v1/object/info/gi-real-receipts/'||p_name)
   AND EXISTS(SELECT 1 FROM private.gi_real_expenses e WHERE e.receipt_object=p_name
     AND (private.gi_real_expense_access(e.project_id,'review') IS TRUE
       OR (e.author_id=auth.uid() AND private.gi_real_expense_access(e.project_id,'submit') IS TRUE)))
$$;
