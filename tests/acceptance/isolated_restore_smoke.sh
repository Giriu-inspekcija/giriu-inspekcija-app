#!/usr/bin/env bash
# End-to-end backup / encrypted archive / restore on TWO disposable local
# Supabase projects only. Never reads hosted production URLs or sends data offsite.
set -Eeuo pipefail
umask 077
if [[ $# -ne 3 ]]; then
  echo "Usage: isolated_restore_smoke.sh SOURCE_LOOPBACK_DB SOURCE_LOOPBACK_API LOCAL_SERVICE_ROLE_KEY" >&2
  exit 2
fi
source_db="$1"; source_api="$2"; source_key="$3"
case "$source_db" in *127.0.0.1*|*localhost*) ;; *) echo "REFUSED non-local source DB" >&2; exit 2;; esac
case "$source_api" in http://127.0.0.1:*) ;; *) echo "REFUSED non-local source Storage" >&2; exit 2;; esac
repo="$(pwd)"
tmp="$(mktemp -d)"
cleanup() {
  (cd "$tmp/restore" && supabase stop --no-backup >/dev/null 2>&1) || true
  rm -rf "$tmp"
}
trap cleanup EXIT
# Only a stage and line number: never print commands or local credentials.
trap 'rc=$?; echo "GI_RESTORE_DIAGNOSTIC: shell line $LINENO exit=$rc" >&2' ERR
mkdir -p "$tmp/snapshot/storage-export" "$tmp/restore"
for needed in supabase age psql python3 sha256sum; do command -v "$needed" >/dev/null || { echo "Missing $needed" >&2; exit 2; }; done
# Seed spent OCR slots only in the loopback source, then verify the restored
# duplicate decision without calling any provider or enabling production OCR.
psql "$source_db" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
DO $$
DECLARE
  owner_id uuid := 'b0000000-0000-4000-8000-000000000001';
  project_id uuid := 'b0000000-0000-4000-8000-000000000002';
BEGIN
  FOR slot IN 0..1 LOOP
    IF receipt_scan_private.reserve(owner_id, project_id, repeat('a',64), slot) IS DISTINCT FROM 'reserved' THEN
      RAISE EXCEPTION 'Cannot seed synthetic spent OCR slot';
    END IF;
  END LOOP;
END $$;
SQL
# The source must already contain the completed synthetic real-case fixture.
# Capture fingerprints, not row contents, and never open the gate in this test.
real_case_snapshot() {
  psql "$1" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
DO $check$
DECLARE
  rel record;
  populated boolean;
  has_private_rows boolean := false;
BEGIN
  IF (SELECT count(*) = 1 AND bool_and(singleton IS TRUE AND enabled IS FALSE)
      FROM private.gi_real_case_gate) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Expected exactly one closed real-case gate row';
  END IF;
  IF NOT EXISTS (SELECT FROM public.gi_real_cases)
     OR NOT EXISTS (SELECT FROM public.gi_real_incidents)
     OR NOT EXISTS (SELECT FROM public.gi_real_case_contacts)
     OR NOT EXISTS (SELECT FROM public.gi_real_case_events)
     OR NOT EXISTS (SELECT FROM public.gi_real_links)
     OR NOT EXISTS (SELECT FROM public.gi_real_incident_locations)
     OR (SELECT count(*) FROM public.gi_real_evidence
         WHERE uploaded_at IS NOT NULL AND uploaded_bytes > 0) < 5 THEN
    RAISE EXCEPTION 'Completed synthetic real-case fixture is missing';
  END IF;
  IF (SELECT count(DISTINCT receipt_mime) FROM private.gi_real_expenses
      WHERE receipt_mime IN ('image/jpeg', 'image/png', 'application/pdf')
        AND octet_length(receipt_bytes) > 0) <> 3 THEN
    RAISE EXCEPTION 'Expected nonempty JPEG, PNG and PDF receipt originals';
  END IF;
  IF NOT EXISTS (SELECT FROM public.gi_real_letter_versions WHERE action = 'approve')
     OR NOT EXISTS (SELECT FROM private.gi_real_letter_enabled_volunteers) THEN
    RAISE EXCEPTION 'Expected approved letter history and volunteer letter enablement';
  END IF;
  IF NOT EXISTS (
    SELECT FROM private.gi_real_response_details d
    JOIN public.gi_real_links l ON l.id = d.link_id
    WHERE l.purpose = 'response' AND l.removed_at IS NULL AND d.work_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Expected an active typed response linked to work';
  END IF;
  IF NOT EXISTS (SELECT FROM storage.buckets
                 WHERE id = 'gi-real-evidence' AND public IS FALSE) THEN
    RAISE EXCEPTION 'Expected the private gi-real-evidence bucket';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND left(c.relname, 8) = 'gi_real_'
      AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'A public real-case table has RLS disabled';
  END IF;
  FOR rel IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'private' AND left(c.relname, 8) = 'gi_real_'
      AND c.relkind IN ('r', 'p') AND c.relname <> 'gi_real_case_gate'
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT FROM private.%I)', rel.relname) INTO populated;
    IF populated THEN
      has_private_rows := true;
      EXIT;
    END IF;
  END LOOP;
  IF NOT has_private_rows THEN
    RAISE EXCEPTION 'Synthetic private real-case rows are missing';
  END IF;
END;
$check$;
SELECT format(
  'SELECT %L, count(*), md5(coalesce(string_agg(to_jsonb(t)::text, chr(10) ORDER BY to_jsonb(t)::text COLLATE "C"), %L)) FROM %I.%I t',
  n.nspname || '.' || c.relname, '', n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'private') AND left(c.relname, 8) = 'gi_real_'
  AND c.relkind IN ('r', 'p')
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec
DO $receipts$
DECLARE missing_receipt_policies text[];
BEGIN
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'gi-real-receipts'
      AND public IS FALSE AND file_size_limit = 10485760
      AND allowed_mime_types @> ARRAY['image/jpeg','image/png','application/pdf']
      AND allowed_mime_types <@ ARRAY['image/jpeg','image/png','application/pdf']) THEN
    RAISE EXCEPTION 'Expected private receipt Storage bucket and upload limits';
  END IF;
  IF (SELECT count(DISTINCT receipt_mime) FROM private.gi_real_expenses
      WHERE receipt_object IS NOT NULL AND receipt_size > 0) <> 3 THEN
    RAISE EXCEPTION 'Expected finalized JPEG, PNG and PDF Storage originals from the synthetic journey';
  END IF;
  IF EXISTS (
    SELECT FROM private.gi_real_expenses e
    LEFT JOIN private.gi_real_receipt_reservations r ON r.object_name = e.receipt_object
    LEFT JOIN storage.objects o ON o.bucket_id = 'gi-real-receipts' AND o.name = e.receipt_object
    WHERE e.receipt_object IS NOT NULL AND (
      (r.project_id,r.id,r.author_id,r.filename,r.mime_type,r.byte_count,r.claimed_sha256)
        IS DISTINCT FROM (e.project_id,e.id,e.author_id,e.receipt_filename,e.receipt_mime,e.receipt_size,e.receipt_claimed_sha256)
      OR o.metadata->>'size' IS DISTINCT FROM e.receipt_size::text
      OR o.metadata->>'mimetype' IS DISTINCT FROM e.receipt_mime)
  ) THEN
    RAISE EXCEPTION 'Finalized receipt reservation or Storage metadata mismatch';
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass) IS NOT TRUE THEN
    RAISE EXCEPTION 'Receipt Storage: RLS is disabled on storage.objects';
  END IF;
  SELECT ARRAY(
    SELECT required.name FROM unnest(ARRAY['gi_real_receipt_insert','gi_real_receipt_insert_guard',
      'gi_real_receipt_download','gi_real_receipt_read_guard','gi_real_receipt_update_guard',
      'gi_real_receipt_delete_guard','gi_real_receipt_anon_guard']) AS required(name)
    WHERE NOT EXISTS (SELECT FROM pg_policies p WHERE p.schemaname = 'storage'
      AND p.tablename = 'objects' AND p.policyname = required.name)
    ORDER BY required.name
  ) INTO missing_receipt_policies;
  IF cardinality(missing_receipt_policies) <> 0 THEN
    RAISE EXCEPTION 'Receipt Storage: missing scoped policies: %', missing_receipt_policies;
  END IF;
END;
$receipts$;
SELECT 'storage-policy', to_jsonb(p) FROM pg_policies p
WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
ORDER BY p.policyname COLLATE "C";
-- Compare every ACL item, including grantor and grant options, independent of array order.
SELECT 'receipt-access-function', n.nspname, p.oid::regprocedure, md5(pg_get_functiondef(p.oid)),
  CASE WHEN p.proacl IS NOT NULL THEN
    ARRAY(SELECT item::text FROM unnest(p.proacl) AS acl(item) ORDER BY item::text COLLATE "C")
  END
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE (n.nspname='private' AND p.proname IN (
  'gi_real_receipt_upload_allowed','gi_real_receipt_download_allowed','gi_real_expense_access',
  'gi_real_cases_enabled','gi_real_staff','gi_real_claim_receipt_delivery','gi_real_advance_receipt_delivery'))
OR (n.nspname IN ('private','public') AND p.proname IN (
  'gi_real_resolve_expense_project','gi_real_workspace_receipt_projects','gi_real_submit_workspace_receipt'))
ORDER BY n.nspname COLLATE "C", (p.oid::regprocedure::text) COLLATE "C";
-- Hash the stored originals themselves, independently of the generated digest column.
SELECT 'receipt-original', project_id, id, octet_length(receipt_bytes),
       encode(pg_catalog.sha256(receipt_bytes), 'hex')
FROM private.gi_real_expenses
ORDER BY project_id, id;
SELECT 'rls', n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'private') AND left(c.relname, 8) = 'gi_real_'
  AND c.relkind IN ('r', 'p')
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C";
SELECT 'policy', to_jsonb(p) FROM pg_policies p
WHERE p.schemaname IN ('public', 'private') AND left(p.tablename, 8) = 'gi_real_'
ORDER BY p.schemaname COLLATE "C", p.tablename COLLATE "C", p.policyname COLLATE "C";
-- Exercise actual Storage RLS with an existing project reviewer and receipt.
-- Transaction-local SQL context only: no token, grants, or gate changes.
SELECT set_config('request.jwt.claims', jsonb_build_object(
         'sub', m.user_id, 'role', 'authenticated')::text, true) AS receipt_claims,
       set_config('request.path', '/object/authenticated/gi-real-receipts/' || e.receipt_object,
         true) AS receipt_path
FROM private.gi_real_expenses e
JOIN private.gi_real_expense_members m ON m.project_id = e.project_id AND m.permission = 'review'
WHERE e.receipt_object IS NOT NULL AND m.user_id <> e.author_id
ORDER BY e.project_id, e.id, m.user_id LIMIT 1
\gset
SET LOCAL request.method = 'GET';
SET LOCAL ROLE authenticated;
DO $closed_receipts$
BEGIN
  IF auth.uid() IS NULL OR NOT row_security_active('storage.objects'::regclass) THEN
    RAISE EXCEPTION 'Receipt reviewer RLS probe is not active';
  END IF;
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id = 'gi-real-receipts'
      AND '/object/authenticated/gi-real-receipts/' || name = current_setting('request.path')) THEN
    RAISE EXCEPTION 'Project reviewer can read a receipt with the full gate closed';
  END IF;
END;
$closed_receipts$;
COMMIT;
-- Refresh only the test lease inside a rollback-only transaction. Archive age
-- must not make the advance denial pass merely because the lease expired.
BEGIN;
DO $registry$
DECLARE
  registry regclass := 'private.gi_real_project_registry'::regclass;
  reader text;
  sig text;
  queued private.gi_real_receipt_delivery%ROWTYPE;
  leased private.gi_real_receipt_delivery%ROWTYPE;
BEGIN
  IF (SELECT relrowsecurity FROM pg_class WHERE oid=registry) IS NOT TRUE OR EXISTS (
    SELECT FROM (VALUES ('external_id','p'),('project_id','u')) AS k(col,kind)
    WHERE NOT EXISTS (
      SELECT FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid
      JOIN pg_index i ON i.indexrelid=c.conindid
      WHERE c.conrelid=registry AND a.attname=k.col AND c.conkey=ARRAY[a.attnum]
        AND c.contype::text=k.kind AND i.indisunique AND i.indisvalid)) THEN
    RAISE EXCEPTION 'Registry RLS or binding uniqueness is missing';
  END IF;
  FOREACH reader IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_any_column_privilege(reader,registry,'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_table_privilege(reader,registry,'DELETE,TRUNCATE,TRIGGER') THEN
      RAISE EXCEPTION 'Client has direct registry privileges';
    END IF;
  END LOOP;
  FOREACH sig IN ARRAY ARRAY['private.gi_real_resolve_expense_project(text,text)',
    'public.gi_real_resolve_expense_project(text,text)',
    'private.gi_real_workspace_receipt_projects()', 'public.gi_real_workspace_receipt_projects()',
    'private.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text)',
    'public.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text)'] LOOP
    IF has_function_privilege('anon',sig,'EXECUTE')
       OR NOT has_function_privilege('authenticated',sig,'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected registry or Workspace client RPC grants: %', sig;
    END IF;
  END LOOP;
  FOREACH sig IN ARRAY ARRAY['private.gi_real_claim_receipt_delivery(uuid,uuid)',
                             'private.gi_real_advance_receipt_delivery(uuid,uuid,uuid,text,text)'] LOOP
    FOREACH reader IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(reader,sig,'EXECUTE') THEN
        RAISE EXCEPTION 'Unexpected receipt worker grant';
      END IF;
    END LOOP;
  END LOOP;
  SELECT d.* INTO STRICT queued FROM private.gi_real_receipt_delivery d
    JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
    JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
    JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(e.project_id,e.author_id,d.route_key)
    WHERE m.external_id='synthetic-registry-a' AND m.state='active' AND d.state='submitted'
    ORDER BY d.receipt_id LIMIT 1;
  UPDATE private.gi_real_receipt_delivery d SET lease_until=clock_timestamp()+interval '5 minutes'
    FROM private.gi_real_expenses e JOIN private.gi_real_receipt_routes r
      ON (r.project_id,r.user_id)=(e.project_id,e.author_id)
    WHERE d.project_id=queued.project_id AND d.registry_external_id=queued.registry_external_id
      AND (d.project_id,d.receipt_id,d.route_key)=(e.project_id,e.id,r.route_key)
      AND d.state='drive_stored' AND d.lease_id IS NOT NULL
    RETURNING d.* INTO STRICT leased;
  IF private.gi_real_claim_receipt_delivery(queued.project_id,queued.receipt_id) IS NOT NULL
     OR private.gi_real_advance_receipt_delivery(leased.project_id,leased.receipt_id,leased.lease_id,
        'sheets_recorded') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Closed gate allowed receipt worker operations';
  END IF;
END;
$registry$;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub',m.user_id,'role','authenticated',
  'iat',floor(extract(epoch FROM now())), 'exp',floor(extract(epoch FROM now()))+300)::text,true) AS registry_claims
FROM private.gi_real_project_registry r JOIN private.gi_real_expense_members m ON m.project_id=r.project_id
WHERE r.external_id='synthetic-registry-a' AND r.state='active' AND m.permission='review'
ORDER BY m.user_id LIMIT 1
\gset
SET LOCAL ROLE authenticated;
DO $closed_registry$
BEGIN
  IF auth.uid() IS NULL OR public.gi_real_resolve_expense_project('synthetic-registry-a','review') IS NOT NULL THEN
    RAISE EXCEPTION 'Closed registry resolver probe failed';
  END IF;
END;
$closed_registry$;
RESET ROLE;
-- Use the project B submitter who successfully queued a receipt before closure.
-- Require all non-gate prerequisites to exist in both the source and restore.
SELECT set_config('request.jwt.claims', jsonb_build_object('sub',e.author_id,'role','authenticated',
  'iat',floor(extract(epoch FROM now())), 'exp',floor(extract(epoch FROM now()))+300)::text,true) AS workspace_claims,
  set_config('gi_test.workspace_project',d.project_id::text,true) AS workspace_project
FROM private.gi_real_receipt_delivery d
JOIN private.gi_real_project_registry m ON (m.project_id,m.external_id)=(d.project_id,d.registry_external_id)
JOIN private.gi_real_expenses e ON (e.project_id,e.id)=(d.project_id,d.receipt_id)
JOIN private.gi_real_receipt_routes r ON (r.project_id,r.user_id,r.route_key)=(e.project_id,e.author_id,d.route_key)
JOIN private.gi_real_expense_members a ON (a.project_id,a.user_id)=(e.project_id,e.author_id)
WHERE m.external_id='synthetic-registry-b' AND m.state='active' AND a.permission='submit' AND d.state='submitted'
ORDER BY d.receipt_id LIMIT 1
\gset
SET LOCAL ROLE authenticated;
DO $closed_workspace$
DECLARE project uuid := current_setting('gi_test.workspace_project')::uuid;
BEGIN
  IF auth.uid() IS NULL
     OR public.gi_real_resolve_expense_project('synthetic-registry-b','submit') IS NOT NULL
     OR public.gi_real_workspace_receipt_projects() IS DISTINCT FROM '{}'::uuid[] THEN
    RAISE EXCEPTION 'Closed gate exposed an eligible Workspace project';
  END IF;
  BEGIN
    PERFORM public.gi_real_submit_workspace_receipt(project,gen_random_uuid(),auth.uid(),
      100,'Synthetic restore gate probe',false,'non_fuel',NULL,
      encode(convert_to('%PDF-1.4','UTF8'),'base64'),'application/pdf','synthetic.pdf');
    RAISE EXCEPTION 'Closed gate allowed Workspace intake';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Receipt Workspace submission unavailable' THEN RAISE; END IF;
  END;
END;
$closed_workspace$;
ROLLBACK;
SQL
}
real_case_snapshot "$source_db" > "$tmp/real-case-source.txt"
psql "$source_db" -XAtq -v ON_ERROR_STOP=1 -c "
  SELECT jsonb_object_agg(object_name, uploaded_bytes)
  FROM public.gi_real_evidence WHERE uploaded_at IS NOT NULL AND uploaded_bytes > 0
" > "$tmp/real-case-evidence.json"

# Bind the archive inventory to finalized receipt records, not to draft uploads.
psql "$source_db" -XAtq -v ON_ERROR_STOP=1 -c "
  SELECT jsonb_object_agg(receipt_object, jsonb_build_object(
    'size', receipt_size, 'sha256', encode(receipt_claimed_sha256, 'hex')))
  FROM private.gi_real_expenses WHERE receipt_object IS NOT NULL
" > "$tmp/real-case-receipts.json"

# Export precisely the five database components used by the live backup.
supabase db dump --db-url "$source_db" --role-only -f "$tmp/snapshot/roles.sql"
supabase db dump --db-url "$source_db" -f "$tmp/snapshot/schema.sql"
# Managed schemas can be omitted by the default dump. Archive ALL source storage.objects
# policy DDL in this disposable fixture, not the prototype SQL (which would reseed tables).
# The snapshot compares ALL storage.objects policies, including older app policies.
# Leave already-dumped policies intact; source/target fingerprints check their definitions.
psql "$source_db" -XAtq -v ON_ERROR_STOP=1 >> "$tmp/snapshot/schema.sql" <<'SQL'
SET search_path = pg_catalog;
SELECT format('DO %L;', format(
  'BEGIN IF NOT EXISTS (SELECT FROM pg_catalog.pg_policies WHERE schemaname = ''storage'' AND tablename = ''objects'' AND policyname = %L) THEN %s; END IF; END;',
  p.policyname,
  format('CREATE POLICY %I ON storage.objects AS %s FOR %s TO %s%s%s',
    p.policyname, p.permissive, p.cmd,
    (SELECT string_agg(CASE WHEN r = 'public' THEN 'PUBLIC' ELSE quote_ident(r) END,
                       ', ' ORDER BY r) FROM unnest(p.roles) AS role_names(r)),
    CASE WHEN p.qual IS NOT NULL THEN ' USING (' || p.qual || ')' ELSE '' END,
    CASE WHEN p.with_check IS NOT NULL THEN ' WITH CHECK (' || p.with_check || ')' ELSE '' END)))
FROM pg_policies p
WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
ORDER BY p.policyname COLLATE "C";
SQL
# The source snapshot already requires these effective grants. Reapply the
# exact client contract after the schema dump so target defaults cannot retain
# PUBLIC/anon EXECUTE. Leave other principals and private worker grants alone.
cat >> "$tmp/snapshot/schema.sql" <<'SQL'
REVOKE EXECUTE ON FUNCTION public.gi_real_resolve_expense_project(text,text),
  public.gi_real_workspace_receipt_projects(),
  public.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gi_real_resolve_expense_project(text,text),
  public.gi_real_workspace_receipt_projects(),
  public.gi_real_submit_workspace_receipt(uuid,uuid,uuid,integer,text,boolean,text,jsonb,text,text,text)
  TO authenticated;
SQL
# Probe the restored public route after the privileged byte checks below.
verify_private_receipt_routes() {
  GI_TEST_ANON_KEY="${ANON_KEY:-${PUBLISHABLE_KEY:-}}" python3 - "$target_api" "$tmp/real-case-receipts.json" <<'PY'
import json, os, sys
from urllib.parse import quote
import requests

key = os.environ['GI_TEST_ANON_KEY']
if not key:
    raise SystemExit('Missing disposable target anonymous API key')
with open(sys.argv[2], encoding='utf-8') as f:
    receipts = json.load(f)
with requests.Session() as session:
    session.trust_env = False
    for name in receipts:
        for route in ('object/public', 'object'):
            url = f'{sys.argv[1]}/storage/v1/{route}/gi-real-receipts/{quote(name, safe="/")}'
            response = session.get(url, headers={'apikey': key}, timeout=(10, 30), allow_redirects=False)
            if response.status_code not in {400, 401, 403, 404}:
                raise SystemExit(f'Restored receipt anonymous GET was not denied: HTTP {response.status_code}')
PY
}
# The existing EXIT cleanup stays in place; call this check before reporting success.
supabase db dump --db-url "$source_db" --use-copy --data-only \
  -x storage.buckets_vectors -x storage.vector_indexes -f "$tmp/snapshot/data.sql"
supabase db dump --db-url "$source_db" --schema supabase_migrations -f "$tmp/snapshot/migration-schema.sql"
supabase db dump --db-url "$source_db" --schema supabase_migrations --use-copy --data-only \
  -f "$tmp/snapshot/migration-data.sql"
GI_SUPABASE_URL="$source_api" GI_SUPABASE_SERVICE_ROLE_KEY="$source_key" \
  python3 "$repo/scripts/gi_backup_storage.py" backup --directory "$tmp/snapshot/storage-export"
(cd "$tmp/snapshot" && sha256sum roles.sql schema.sql data.sql migration-schema.sql \
  migration-data.sql storage-export/storage-manifest.json > CHECKSUMS.sha256)
printf 'GI disposable restore acceptance test. All data synthetic.\n' > "$tmp/snapshot/README.txt"
tar -C "$tmp" -czf "$tmp/test-backup.tar.gz" snapshot
age-keygen -o "$tmp/ephemeral-identity.txt" >/dev/null 2>&1
recipient="$(age-keygen -y "$tmp/ephemeral-identity.txt")"
age -r "$recipient" -o "$tmp/test-backup.tar.gz.age" "$tmp/test-backup.tar.gz"

# Start second local Supabase project on DIFFERENT loopback ports. No secrets leave runner.
(cd "$tmp/restore" && supabase init --yes >/dev/null)
python3 - "$tmp/restore/supabase/config.toml" <<'PY'
from pathlib import Path
import re,sys
path=Path(sys.argv[1])
config=path.read_text()
# Default local API/db/mail ports are 5432x. Move all of them away from the source.
config=re.sub(r'(?<![0-9])543([0-9]{2})(?![0-9])', lambda m: '544'+m.group(1), config)
path.write_text(config)
PY
(cd "$tmp/restore" && supabase start -x studio,vector,logflare,imgproxy,realtime,edge-runtime >/dev/null)
(cd "$tmp/restore" && supabase status -o env > "$tmp/target.env")
# Local test credentials only (do not print env vars).
set -a
source "$tmp/target.env"
set +a
target_db="$DB_URL"; target_api="$API_URL"; target_key="$SERVICE_ROLE_KEY"
case "$target_db" in *127.0.0.1*|*localhost*) ;; *) echo "REFUSED remote target DB" >&2; exit 2;; esac
case "$target_api" in http://127.0.0.1:*) ;; *) echo "REFUSED remote target Storage" >&2; exit 2;; esac
[[ "$target_db" != "$source_db" && "$target_api" != "$source_api" ]] || { echo "REFUSED same source and target" >&2; exit 2; }

# Run the real restore entrypoint, not a hand-simulated set of SQL operations.
GI_AGE_IDENTITY="$tmp/ephemeral-identity.txt" \
GI_RESTORE_CONFIRM=RESTORE_TO_ISOLATED_GI_TEST GI_RESTORE_ALLOW_LOOPBACK=YES \
GI_RESTORE_DB_URL="$target_db" GI_RESTORE_SUPABASE_URL="$target_api" \
GI_RESTORE_SERVICE_ROLE_KEY="$target_key" \
  bash "$repo/scripts/gi_restore.sh" "$tmp/test-backup.tar.gz.age" --restore-isolated

real_case_snapshot "$target_db" > "$tmp/real-case-target.txt"
[[ "$(<"$tmp/real-case-source.txt")" == "$(<"$tmp/real-case-target.txt")" ]] || {
  echo 'Restore mismatch: real-case table inventory, row fingerprints, or RLS state/policies' >&2
  # Preserve the exact comparison. Report only counts by safe section, never raw rows/ACLs.
  python3 - "$tmp/real-case-source.txt" "$tmp/real-case-target.txt" <<'PY'
from collections import Counter
from pathlib import Path
import sys
left, right = (Counter(Path(p).read_text().splitlines()) for p in sys.argv[1:])
def section(line):
    prefix = line.split('|', 1)[0]
    if prefix in {'storage-policy','receipt-access-function','receipt-original','rls','policy'}: return prefix
    if prefix.startswith(('private.gi_real_', 'public.gi_real_')): return 'table-fingerprint'
    return 'other'
a = Counter(); b = Counter()
for row, count in (left-right).items(): a[section(row)] += count
for row, count in (right-left).items(): b[section(row)] += count
for name in sorted(a.keys() | b.keys()):
    print(f'GI_RESTORE_DIAGNOSTIC: snapshot section {name} source_only={a[name]} target_only={b[name]}', file=sys.stderr)
PY
  exit 1
}

# Compare actual database rows, RLS state and RESTORed object bytes.
for table in gi_tasks gi_incidents gi_cases gi_documents gi_document_versions gi_work_logs gi_thread_entries; do
  source_count="$(psql "$source_db" -XAtq -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM public.$table")"
  target_count="$(psql "$target_db" -XAtq -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM public.$table")"
  [[ "$source_count" == "$target_count" ]] || { echo "Restore row mismatch: $table" >&2; exit 1; }
done
test "$(psql "$target_db" -XAtq -c "SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.gi_cases'::regclass,'public.gi_incidents'::regclass,'public.gi_documents'::regclass,'public.gi_work_logs'::regclass)")" = "t"
psql "$target_db" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
DO $$
BEGIN
  FOR slot IN 0..1 LOOP
    IF receipt_scan_private.reserve('b0000000-0000-4000-8000-000000000001',
         'b0000000-0000-4000-8000-000000000002', repeat('a',64), slot) IS DISTINCT FROM 'duplicate' THEN
      RAISE EXCEPTION 'Restoring the archive reopened a spent OCR slot';
    END IF;
  END LOOP;
  IF has_schema_privilege('authenticated','receipt_scan_private','usage') OR
     has_schema_privilege('anon','receipt_scan_private','usage') THEN
    RAISE EXCEPTION 'Private OCR ledger exposed after restore';
  END IF;
END $$;
ROLLBACK;
SQL
echo "PASS restored OCR original and retry reservations remain spent and private"
# Account access state and audit are included in the encrypted archive.
for table in gi_access_controls gi_access_events; do
  source_hash="$(psql "$source_db" -XAtq -v ON_ERROR_STOP=1 -c "SELECT md5(coalesce(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text),'')) FROM private.$table t")"
  target_hash="$(psql "$target_db" -XAtq -v ON_ERROR_STOP=1 -c "SELECT md5(coalesce(string_agg(to_jsonb(t)::text,'' ORDER BY to_jsonb(t)::text),'')) FROM private.$table t")"
  [[ "$source_hash" == "$target_hash" ]] || { echo "Restore mismatch: $table" >&2; exit 1; }
done
test "$(psql "$target_db" -XAtq -v ON_ERROR_STOP=1 -c "SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('private.gi_access_controls'::regclass,'private.gi_access_events'::regclass)")" = "t"
GI_SUPABASE_URL="$target_api" GI_SUPABASE_SERVICE_ROLE_KEY="$target_key" \
 python3 - "$tmp/snapshot/storage-export/storage-manifest.json" "$tmp/real-case-evidence.json" "$tmp/real-case-receipts.json" <<'PY'
import hashlib,json,os,sys
from urllib.parse import quote
import requests
manifest=json.load(open(sys.argv[1],encoding='utf-8'))
with open(sys.argv[3],encoding='utf-8') as f:
    receipts=json.load(f)
if not isinstance(receipts,dict) or not receipts:
    raise SystemExit('Expected finalized synthetic receipt Storage originals')
receipt_keys=set()
for item in manifest['objects']:
    if item['bucket']!='gi-real-receipts' or item['key'] not in receipts:
        continue
    original=receipts[item['key']]
    if (item['key'] in receipt_keys or item['size']<=0 or item['size']!=original['size']
            or item['sha256']!=original['sha256']):
        raise SystemExit('Duplicate receipt original or manifest size/SHA-256 mismatch')
    receipt_keys.add(item['key'])
if receipt_keys!=set(receipts):
    raise SystemExit('Storage backup is missing finalized receipt originals')
# The existing restored-object GET loop checks actual bytes against these manifest hashes.
with open(sys.argv[2],encoding='utf-8') as f:
    expected=json.load(f)
if not isinstance(expected,dict) or len(expected)<5:
    raise SystemExit('Expected the five finalized synthetic evidence rows')
matched=set()
for item in manifest['objects']:
    if item['bucket']!='gi-real-evidence':
        continue
    object_name=item['key']
    if object_name in expected:
        if object_name in matched or item['size']!=expected[object_name]:
            raise SystemExit('Duplicate evidence object or manifest size mismatch')
        matched.add(object_name)
if matched!=set(expected):
    raise SystemExit('Storage backup is missing finalized real-case evidence objects')
api=os.environ['GI_SUPABASE_URL']
key=os.environ['GI_SUPABASE_SERVICE_ROLE_KEY']
session=requests.Session()
session.trust_env=False
headers={'apikey':key}
if not key.startswith('sb_secret_'): headers['Authorization']='Bearer '+key
for item in manifest['objects']:
    target=api+'/storage/v1/object/'+quote(item['bucket'],safe='')+'/'+quote(item['key'],safe='/')
    resp=session.get(target,headers=headers,timeout=(10,40))
    resp.raise_for_status()
    assert len(resp.content)==item['size']
    assert hashlib.sha256(resp.content).hexdigest()==item['sha256']
assert len(manifest['objects'])>0, 'Acceptance fixture must contain a real private Storage object'
PY
verify_private_receipt_routes
echo 'PASS registry uniqueness, effective grants and closed-gate resolution and worker checks'
echo 'PASS isolated FULL SQL/roles/migration/Storage restore: rows, RLS, object bytes and hashes'
