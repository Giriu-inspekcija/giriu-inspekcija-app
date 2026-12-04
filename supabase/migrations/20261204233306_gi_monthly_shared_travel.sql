-- One shared travel workbook per approved accounting scope and receipt month.
-- Configuration and name overrides are provisioned privately after deployment.
-- Existing jobs keep their legacy targets, approval rules and journey markers.
BEGIN;

CREATE TABLE private.gi_monthly_travel_policy (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 enabled boolean NOT NULL DEFAULT false,
 drive_id text NOT NULL CHECK(drive_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 root_id text NOT NULL CHECK(root_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 UNIQUE(drive_id,root_id)
);
ALTER TABLE private.gi_expense_project_config
 ADD COLUMN monthly_policy_id uuid REFERENCES private.gi_monthly_travel_policy(id);
CREATE TABLE private.gi_receipt_full_names (
 owner_id uuid PRIMARY KEY REFERENCES public.gi_profiles(id),
 full_name text NOT NULL CHECK(full_name=btrim(full_name) AND char_length(full_name) BETWEEN 1 AND 200
   AND full_name COLLATE "C" !~ '[[:cntrl:]]')
);
CREATE TABLE private.gi_monthly_travel_books (
 policy_id uuid NOT NULL REFERENCES private.gi_monthly_travel_policy(id),
 month_key text NOT NULL CHECK(month_key COLLATE "C" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 month_folder_id text NOT NULL CHECK(month_folder_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 creation_token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 creation_started_at timestamptz,
 spreadsheet_id text UNIQUE CHECK(spreadsheet_id COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'),
 sheet_id integer CHECK(sheet_id>=0),
 target jsonb CHECK(target IS NULL OR jsonb_typeof(target)='object'),
 lease_id uuid,
 lease_until timestamptz,
 PRIMARY KEY(policy_id,month_key),
 CHECK((lease_id IS NULL)=(lease_until IS NULL)),
 CHECK(sheet_id IS NULL OR spreadsheet_id IS NOT NULL),
 CHECK(target IS NULL OR (spreadsheet_id IS NOT NULL AND sheet_id IS NOT NULL))
);
CREATE TABLE private.gi_monthly_travel_markers (
 project_id uuid NOT NULL,
 receipt_id uuid NOT NULL,
 owner_id uuid NOT NULL REFERENCES public.gi_profiles(id),
 policy_id uuid NOT NULL,
 month_key text NOT NULL,
 marker_id integer GENERATED ALWAYS AS IDENTITY UNIQUE,
 spreadsheet_id text NOT NULL,
 binding text NOT NULL CHECK(binding COLLATE "C" ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(project_id,receipt_id),
 FOREIGN KEY(project_id,receipt_id) REFERENCES private.gi_real_receipt_delivery(project_id,receipt_id),
 FOREIGN KEY(policy_id,month_key) REFERENCES private.gi_monthly_travel_books(policy_id,month_key)
);
ALTER TABLE private.gi_monthly_travel_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_receipt_full_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_monthly_travel_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gi_monthly_travel_markers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gi_monthly_travel_policy,private.gi_receipt_full_names,
 private.gi_monthly_travel_books,private.gi_monthly_travel_markers FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE private.gi_monthly_travel_markers_marker_id_seq FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE private.gi_real_receipt_delivery
 ADD COLUMN travel_mode text NOT NULL DEFAULT 'legacy' CHECK(travel_mode IN ('legacy','monthly_v2')),
 ADD COLUMN monthly_policy_id uuid REFERENCES private.gi_monthly_travel_policy(id),
 ADD COLUMN monthly_snapshot jsonb,
 ADD CONSTRAINT gi_monthly_travel_snapshot_check CHECK(
   (travel_mode='legacy' AND monthly_policy_id IS NULL AND monthly_snapshot IS NULL) OR
   (travel_mode='monthly_v2' AND kind='fuel' AND NOT travel_ready AND vehicle_id IS NULL
     AND journey_id IS NULL AND NOT journey_linked AND monthly_policy_id IS NOT NULL
     AND monthly_snapshot IS NOT NULL AND jsonb_typeof(monthly_snapshot)='object'));

CREATE FUNCTION private.gi_monthly_policy_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (NEW.id,NEW.drive_id,NEW.root_id) IS DISTINCT FROM (OLD.id,OLD.drive_id,OLD.root_id) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Accounting scope is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gi_monthly_policy_immutable BEFORE UPDATE ON private.gi_monthly_travel_policy
 FOR EACH ROW EXECUTE FUNCTION private.gi_monthly_policy_immutable();

CREATE FUNCTION private.gi_monthly_book_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (NEW.policy_id,NEW.month_key,NEW.month_folder_id,NEW.creation_token) IS DISTINCT FROM
    (OLD.policy_id,OLD.month_key,OLD.month_folder_id,OLD.creation_token)
   OR (OLD.creation_started_at IS NOT NULL AND NEW.creation_started_at IS DISTINCT FROM OLD.creation_started_at)
   OR (OLD.spreadsheet_id IS NOT NULL AND NEW.spreadsheet_id IS DISTINCT FROM OLD.spreadsheet_id)
   OR (OLD.sheet_id IS NOT NULL AND NEW.sheet_id IS DISTINCT FROM OLD.sheet_id)
   OR (OLD.target IS NOT NULL AND NEW.target IS DISTINCT FROM OLD.target) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Monthly workbook allocation is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gi_monthly_book_immutable BEFORE UPDATE ON private.gi_monthly_travel_books
 FOR EACH ROW EXECUTE FUNCTION private.gi_monthly_book_immutable();

CREATE FUNCTION private.gi_monthly_receipt_snapshot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p private.gi_monthly_travel_policy%ROWTYPE; v_owner uuid; v_name text; v_purpose text; v_route text;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF (NEW.travel_mode,NEW.monthly_policy_id,NEW.monthly_snapshot) IS DISTINCT FROM
      (OLD.travel_mode,OLD.monthly_policy_id,OLD.monthly_snapshot)
     OR (OLD.travel_mode='monthly_v2' AND
       (NEW.project_id,NEW.receipt_id,NEW.receipt_on,NEW.fuel_litres,NEW.travel,NEW.workspace_drive_target)
       IS DISTINCT FROM (OLD.project_id,OLD.receipt_id,OLD.receipt_on,OLD.fuel_litres,OLD.travel,OLD.workspace_drive_target))
     OR (OLD.travel_mode='monthly_v2' AND OLD.workspace_sheet_target IS NOT NULL
       AND NEW.workspace_sheet_target IS DISTINCT FROM OLD.workspace_sheet_target) THEN
     RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Travel receipt snapshot is immutable';
   END IF;
   RETURN NEW;
 END IF;
 SELECT s.* INTO p FROM private.gi_expense_project_config c
 JOIN private.gi_monthly_travel_policy s ON s.id=c.monthly_policy_id AND s.enabled
 WHERE c.project_id=NEW.project_id FOR SHARE OF c,s;
 IF NOT FOUND THEN RETURN NEW; END IF;
 -- An enabled scope must also be the explicit original archive destination.
 IF NOT EXISTS(SELECT 1 FROM private.gi_expense_project_config c WHERE c.project_id=NEW.project_id
   AND (c.drive_id,c.root_id)=(p.drive_id,p.root_id)) THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Monthly accounting destination unavailable';
 END IF;
 NEW.workspace_drive_target:=jsonb_build_array(p.drive_id,p.root_id);
 IF NEW.kind<>'fuel' THEN RETURN NEW; END IF;
 SELECT e.author_id,coalesce(n.full_name,nullif(btrim(u.display_name),'')),e.description
 INTO v_owner,v_name,v_purpose FROM private.gi_real_expenses e
 JOIN public.gi_profiles u ON u.id=e.author_id
 LEFT JOIN private.gi_receipt_full_names n ON n.owner_id=e.author_id
 WHERE (e.project_id,e.id)=(NEW.project_id,NEW.receipt_id);
 v_route:=coalesce(nullif(btrim(NEW.travel->>'route'),''),
   CASE WHEN nullif(btrim(NEW.travel->>'origin'),'') IS NOT NULL
      AND nullif(btrim(NEW.travel->>'destination'),'') IS NOT NULL
     THEN btrim(NEW.travel->>'origin')||' → '||btrim(NEW.travel->>'destination') END);
 IF v_owner IS NULL OR v_name IS NULL OR char_length(v_name)>200 OR v_name COLLATE "C" ~ '[[:cntrl:]]'
   OR v_route IS NULL OR char_length(v_route)>500 OR v_route COLLATE "C" ~ '[[:cntrl:]]'
   OR nullif(btrim(v_purpose),'') IS NULL OR char_length(v_purpose)>2000
   OR v_purpose COLLATE "C" ~ '[[:cntrl:]]' THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Monthly travel snapshot unavailable';
 END IF;
 NEW.travel_mode:='monthly_v2'; NEW.monthly_policy_id:=p.id;
 NEW.travel_ready:=false; NEW.vehicle_id:=NULL; NEW.journey_id:=NULL; NEW.journey_linked:=false;
 NEW.monthly_snapshot:=jsonb_build_object('template','fuel-monthly-a-e-v2','scopeId',p.id,
   'driveId',p.drive_id,'rootId',p.root_id,'monthKey',to_char(NEW.receipt_on,'YYYY-MM'),
   'date',to_char(NEW.receipt_on,'YYYY-MM-DD'),'fullName',v_name,'route',v_route,
   'purpose',v_purpose,'litres',NEW.fuel_litres);
 RETURN NEW;
END $$;
CREATE TRIGGER gi_monthly_receipt_snapshot BEFORE INSERT OR UPDATE ON private.gi_real_receipt_delivery
 FOR EACH ROW EXECUTE FUNCTION private.gi_monthly_receipt_snapshot();

CREATE FUNCTION private.gi_monthly_travel_job_valid(p_project uuid,p_receipt uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery d
 JOIN private.gi_expense_project_config c ON c.project_id=d.project_id AND c.monthly_policy_id=d.monthly_policy_id
 JOIN private.gi_monthly_travel_policy p ON p.id=d.monthly_policy_id
 WHERE (d.project_id,d.receipt_id)=(p_project,p_receipt) AND d.travel_mode='monthly_v2'
   AND (c.drive_id,c.root_id)=(p.drive_id,p.root_id)
   AND d.workspace_drive_target=jsonb_build_array(p.drive_id,p.root_id)
   AND d.monthly_snapshot->>'scopeId'=p.id::text
   AND d.monthly_snapshot->>'driveId'=p.drive_id AND d.monthly_snapshot->>'rootId'=p.root_id
   AND d.monthly_snapshot->>'monthKey'=to_char(d.receipt_on,'YYYY-MM')
   AND d.monthly_snapshot->>'date'=to_char(d.receipt_on,'YYYY-MM-DD')
   AND d.monthly_snapshot->>'template'='fuel-monthly-a-e-v2')
$$;
REVOKE ALL ON FUNCTION private.gi_monthly_policy_immutable(),private.gi_monthly_book_immutable(),private.gi_monthly_receipt_snapshot(),
 private.gi_monthly_travel_job_valid(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gi_real_run_original_legacy_v1(p_project uuid,p_receipt uuid,p_owner uuid,p_lease uuid,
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
REVOKE ALL ON FUNCTION private.gi_real_run_original_legacy_v1(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;


-- The existing private entry point retains its ACL. The frozen v1 helper is
-- callable only by its owner, so no worker can bypass the v2 completion rules.
CREATE OR REPLACE FUNCTION private.gi_real_run_original(p_project uuid,p_receipt uuid,p_owner uuid,p_lease uuid,
 p_op text,p_data jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 j private.gi_real_receipt_delivery%ROWTYPE;
 b private.gi_monthly_travel_books%ROWTYPE;
 result jsonb; v_target jsonb; allocated jsonb;
 v_month text; v_folder text; v_sheet integer;
 v_headers constant jsonb:='["Data","Vardas ir pavardė","Maršrutas","Kelionės tikslas","Kuro litrai"]';
BEGIN
 SELECT * INTO j FROM private.gi_real_receipt_delivery WHERE (project_id,receipt_id)=(p_project,p_receipt);
 IF NOT FOUND OR j.travel_mode='legacy' THEN
   RETURN private.gi_real_run_original_legacy_v1(p_project,p_receipt,p_owner,p_lease,p_op,p_data);
 END IF;
 IF private.gi_monthly_travel_job_valid(p_project,p_receipt) IS NOT TRUE THEN RETURN NULL; END IF;
 IF p_op='claim' THEN
   RETURN private.gi_real_run_original_legacy_v1(p_project,p_receipt,p_owner,p_lease,p_op,p_data);
 END IF;
 -- Reuse the full owner/project/registry/profile/acceptance/lease guard and lock.
 IF private.gi_real_run_original_legacy_v1(p_project,p_receipt,p_owner,p_lease,'check',NULL)
   IS DISTINCT FROM 'true'::jsonb THEN RETURN NULL; END IF;
 SELECT * INTO STRICT j FROM private.gi_real_receipt_delivery WHERE (project_id,receipt_id)=(p_project,p_receipt);
 IF p_op IN ('pin','reserve','check','retry') THEN
   result:=private.gi_real_run_original_legacy_v1(p_project,p_receipt,p_owner,p_lease,p_op,p_data);
   IF p_op='retry' AND result IS NOT NULL THEN
     UPDATE private.gi_monthly_travel_books SET lease_id=NULL,lease_until=NULL WHERE lease_id=p_lease;
   END IF;
   RETURN result;
 END IF;
 IF p_op='checkpoint_drive' THEN
   IF NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_drive_allocations a
     WHERE a.allocation_key=format('["receipt-workspace:v1","expense","%s_%s"]',p_project,p_receipt)
       AND a.drive_id=p_data->>'id') THEN RETURN NULL; END IF;
   IF j.state='drive_stored' THEN RETURN to_jsonb(j.drive_ref=p_data->>'id'); END IF;
   RETURN to_jsonb(private.gi_real_advance_receipt_delivery(p_project,p_receipt,p_lease,'drive_stored',p_data->>'id'));
 END IF;
 -- A monthly receipt can never be declared complete by the old archive-only
 -- finish operation, including during an accidental rollback to an older Edge.
 IF p_op NOT IN ('monthly_acquire','monthly_start_create','monthly_register','monthly_ready',
   'monthly_reserve_sheet','monthly_finish_sheets','defer_monthly') THEN RETURN NULL; END IF;
 v_month:=j.monthly_snapshot->>'monthKey';
 IF p_op='defer_monthly' THEN
   -- Refund only an actually busy *other* receipt's active provisioning lease.
   -- Clearing this receipt lease makes a second refund with it impossible.
   IF NOT EXISTS(SELECT 1 FROM private.gi_monthly_travel_books m
     JOIN private.gi_real_receipt_delivery d ON d.lease_id=m.lease_id AND d.lease_until>clock_timestamp()
     WHERE (m.policy_id,m.month_key)=(j.monthly_policy_id,v_month) AND m.target IS NULL
       AND m.lease_id<>p_lease AND m.lease_until>clock_timestamp()) THEN RETURN NULL; END IF;
   UPDATE private.gi_real_receipt_delivery SET state='retry',retry_after=clock_timestamp()+interval '30 seconds',
     attempt_count=attempt_count-1,lease_id=NULL,lease_until=NULL
   WHERE (project_id,receipt_id)=(p_project,p_receipt) AND lease_id=p_lease
     AND attempt_count>0 AND state IN ('processing','drive_stored');
   RETURN to_jsonb(FOUND);
 END IF;
 IF j.state<>'drive_stored' OR j.drive_ref IS NULL THEN RETURN NULL; END IF;
 SELECT a.binding::jsonb INTO allocated FROM private.gi_real_receipt_drive_allocations a
 WHERE a.allocation_key=format('["receipt-workspace:v1","expense","%s_%s"]',p_project,p_receipt)
   AND a.drive_id=j.drive_ref;
 v_folder:=allocated->>2;
 IF coalesce(v_folder,'') COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$' THEN RETURN NULL; END IF;
 IF p_op IN ('monthly_acquire','monthly_start_create','monthly_register','monthly_ready') AND
   ((p_data->>'monthKey') IS DISTINCT FROM v_month OR (p_data->>'monthFolderId') IS DISTINCT FROM v_folder)
 THEN RETURN NULL; END IF;
 IF p_op='monthly_acquire' THEN
   INSERT INTO private.gi_monthly_travel_books(policy_id,month_key,month_folder_id)
   VALUES(j.monthly_policy_id,v_month,v_folder) ON CONFLICT(policy_id,month_key) DO NOTHING;
 END IF;
 SELECT * INTO b FROM private.gi_monthly_travel_books
 WHERE (policy_id,month_key)=(j.monthly_policy_id,v_month) FOR UPDATE;
 IF NOT FOUND OR b.month_folder_id<>v_folder THEN RETURN NULL; END IF;
 IF p_op='monthly_acquire' THEN
   IF b.target IS NOT NULL THEN
     IF j.workspace_sheet_target IS NOT NULL AND j.workspace_sheet_target IS DISTINCT FROM b.target THEN RETURN NULL; END IF;
     UPDATE private.gi_real_receipt_delivery SET workspace_sheet_target=b.target
       WHERE (project_id,receipt_id)=(p_project,p_receipt) AND workspace_sheet_target IS NULL;
     RETURN b.target||jsonb_build_object('status','ready','creationToken',b.creation_token,
       'creationStarted',b.creation_started_at IS NOT NULL);
   END IF;
   IF b.lease_id IS NOT NULL AND b.lease_id<>p_lease AND b.lease_until>clock_timestamp()
     AND EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery d WHERE d.lease_id=b.lease_id
       AND d.lease_until>clock_timestamp()) THEN RETURN jsonb_build_object('status','busy'); END IF;
   UPDATE private.gi_monthly_travel_books SET lease_id=p_lease,lease_until=j.lease_until
     WHERE (policy_id,month_key)=(j.monthly_policy_id,v_month);
   RETURN jsonb_build_object('status','prepare','creationToken',b.creation_token,
     'creationStarted',b.creation_started_at IS NOT NULL,'spreadsheetId',b.spreadsheet_id,
     'sheetId',b.sheet_id,'templateFingerprint',NULL);
 END IF;
 IF p_op IN ('monthly_start_create','monthly_register','monthly_ready') THEN
   IF b.lease_id IS DISTINCT FROM p_lease OR b.lease_until<=clock_timestamp() OR b.target IS NOT NULL THEN RETURN NULL; END IF;
   IF p_op='monthly_start_create' THEN
     IF b.creation_started_at IS NOT NULL OR b.spreadsheet_id IS NOT NULL THEN RETURN 'false'::jsonb; END IF;
     UPDATE private.gi_monthly_travel_books SET creation_started_at=clock_timestamp()
       WHERE (policy_id,month_key)=(j.monthly_policy_id,v_month);
     RETURN 'true'::jsonb;
   END IF;
   IF b.creation_started_at IS NULL
     OR coalesce(p_data->>'spreadsheetId','') COLLATE "C" !~ '^[A-Za-z0-9_-]{1,128}$'
     OR (b.spreadsheet_id IS NOT NULL AND b.spreadsheet_id IS DISTINCT FROM p_data->>'spreadsheetId') THEN RETURN NULL; END IF;
   IF p_data->>'sheetId' IS NOT NULL THEN
     IF coalesce(p_data->>'sheetId','') COLLATE "C" !~ '^(0|[1-9][0-9]{0,9})$'
       OR (p_data->>'sheetId')::bigint>2147483647 THEN RETURN NULL; END IF;
     v_sheet:=(p_data->>'sheetId')::integer;
     IF b.sheet_id IS NOT NULL AND b.sheet_id<>v_sheet THEN RETURN NULL; END IF;
   END IF;
   IF p_op='monthly_register' THEN
     UPDATE private.gi_monthly_travel_books SET spreadsheet_id=p_data->>'spreadsheetId',sheet_id=coalesce(v_sheet,sheet_id)
       WHERE (policy_id,month_key)=(j.monthly_policy_id,v_month);
     RETURN 'true'::jsonb;
   END IF;
   IF b.spreadsheet_id IS NULL OR b.sheet_id IS NULL OR v_sheet IS DISTINCT FROM b.sheet_id
     OR p_data->>'headerRow' IS DISTINCT FROM '1' OR p_data->'headers' IS DISTINCT FROM v_headers
     OR coalesce(char_length(p_data->>'title'),0) NOT BETWEEN 1 AND 100
     OR (p_data->>'title') COLLATE "C" ~ '[[:cntrl:]]'
     OR coalesce(p_data->>'templateFingerprint','') COLLATE "C" !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
   v_target:=jsonb_build_object('template','fuel-monthly-a-e-v2','scopeId',j.monthly_policy_id,
     'driveId',j.monthly_snapshot->>'driveId','rootId',j.monthly_snapshot->>'rootId',
     'monthFolderId',v_folder,'monthKey',v_month,'spreadsheetId',b.spreadsheet_id,
     'sheetId',b.sheet_id,'title',p_data->>'title','headerRow',1,'headers',v_headers,
     'templateFingerprint',p_data->>'templateFingerprint');
   IF j.workspace_sheet_target IS NOT NULL AND j.workspace_sheet_target IS DISTINCT FROM v_target THEN RETURN NULL; END IF;
   UPDATE private.gi_monthly_travel_books SET target=v_target,lease_id=NULL,lease_until=NULL
     WHERE (policy_id,month_key)=(j.monthly_policy_id,v_month);
   UPDATE private.gi_real_receipt_delivery SET workspace_sheet_target=v_target
     WHERE (project_id,receipt_id)=(p_project,p_receipt) AND workspace_sheet_target IS NULL;
   RETURN 'true'::jsonb;
 END IF;
 IF b.target IS NULL OR j.workspace_sheet_target IS DISTINCT FROM b.target THEN RETURN NULL; END IF;
 IF p_op='monthly_reserve_sheet' THEN
   IF p_data->>'book' IS DISTINCT FROM b.spreadsheet_id
     OR coalesce(p_data->>'binding','') COLLATE "C" !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
   INSERT INTO private.gi_monthly_travel_markers(project_id,receipt_id,owner_id,policy_id,month_key,spreadsheet_id,binding)
   VALUES(p_project,p_receipt,p_owner,j.monthly_policy_id,v_month,b.spreadsheet_id,p_data->>'binding')
   ON CONFLICT(project_id,receipt_id) DO NOTHING;
   SELECT jsonb_build_object('id',m.marker_id,'binding',m.binding) INTO result
   FROM private.gi_monthly_travel_markers m WHERE (m.project_id,m.receipt_id,m.owner_id)=(p_project,p_receipt,p_owner)
     AND (m.policy_id,m.month_key,m.spreadsheet_id,m.binding)=(j.monthly_policy_id,v_month,b.spreadsheet_id,p_data->>'binding');
   RETURN result;
 END IF;
 IF p_op='monthly_finish_sheets' THEN
   IF NOT EXISTS(SELECT 1 FROM private.gi_monthly_travel_markers m
     WHERE (m.project_id,m.receipt_id,m.owner_id)=(p_project,p_receipt,p_owner)
       AND (m.policy_id,m.month_key,m.spreadsheet_id)=(j.monthly_policy_id,v_month,b.spreadsheet_id)
       AND m.marker_id::text=p_data->>'id' AND m.binding=p_data->>'binding') THEN RETURN NULL; END IF;
   RETURN to_jsonb(private.gi_real_advance_receipt_delivery(p_project,p_receipt,p_lease,'sheets_recorded',NULL));
 END IF;
 RETURN NULL;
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
   'kind',d.kind,'travel_mode',d.travel_mode,'monthly',d.monthly_snapshot,'travel_ready',d.travel_ready,'travel',d.travel,'route_key',d.route_key,'state',d.state,'lease_id',d.lease_id,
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
   AND (d.travel_mode='legacy' OR private.gi_monthly_travel_job_valid(d.project_id,d.receipt_id))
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
       AND (d.travel_mode='legacy' OR private.gi_monthly_travel_job_valid(d.project_id,d.receipt_id))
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
      'kind',d.kind,'travel_mode',d.travel_mode,'travel_ready',d.travel_ready,'journey_id',d.journey_id,'submitted_at',d.submitted_at,
      'processing_at',d.processing_at,'drive_stored_at',d.drive_stored_at,
      'sheets_recorded_at',d.sheets_recorded_at,
      'drive_file_id',CASE WHEN d.drive_stored_at IS NOT NULL AND d.drive_ref COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$' THEN d.drive_ref END,
      'travel_sheet_id',CASE WHEN d.state='sheets_recorded'
        AND (d.workspace_sheet_target->>'spreadsheetId') COLLATE "C" ~ '^[A-Za-z0-9_-]{1,128}$'
        THEN d.workspace_sheet_target->>'spreadsheetId' END,
      'retry_after',CASE WHEN d.attempt_count<5 THEN d.retry_after END)) ELSE '{}'::jsonb END
  FROM private.gi_real_expenses e
  LEFT JOIN private.gi_real_receipt_delivery d ON d.project_id=e.project_id AND d.receipt_id=e.id
  WHERE e.project_id=p_project AND (p_id IS NULL OR e.id=p_id) AND (p_after IS NULL OR e.id>p_after)
    AND ((SELECT private.gi_real_expense_access(p_project,'review'))
      OR (e.author_id=auth.uid() AND (SELECT private.gi_real_expense_access(p_project,'submit'))))
  ORDER BY e.id LIMIT 25
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
