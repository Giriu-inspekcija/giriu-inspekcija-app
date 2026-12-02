// Real driver boundary regression: run only against a disposable PostgreSQL 17
// database named gi_receipt_adapter on loopback. No hosted credentials or APIs.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import postgres from 'postgres';
import {createReceiptWorker} from '../../supabase/functions/receipt-workspace/database.mjs';

const rawUrl = process.env.GI_RECEIPT_TEST_DB_URL;
assert.ok(rawUrl, 'GI_RECEIPT_TEST_DB_URL is required for the disposable adapter test');
const url = new URL(rawUrl);
assert.ok(['postgres:', 'postgresql:'].includes(url.protocol), 'PostgreSQL URL required');
assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname), 'Only literal loopback is allowed');
assert.equal(url.pathname, '/gi_receipt_adapter', 'Only the disposable adapter database is allowed');
assert.equal(url.search, '', 'Connection URL options are not allowed');
assert.equal(url.hash, '', 'Connection URL fragments are not allowed');

const packageInfo = JSON.parse(await readFile(
  new URL('../package.json', import.meta.resolve('postgres')), 'utf8'));
assert.equal(packageInfo.name, 'postgres');
assert.equal(packageInfo.version, '3.4.7', 'Exercise the exact production driver version');

const sql = postgres(rawUrl, {
  prepare: false, max: 2, connect_timeout: 5, idle_timeout: 20, ssl: false,
});
const scope = Object.freeze({
  p_project: '00000000-0000-4000-8000-000000000001',
  p_receipt: '00000000-0000-4000-8000-000000000002',
  p_owner: '00000000-0000-4000-8000-000000000003',
  p_lease: '00000000-0000-4000-8000-000000000004',
});
let ownsSchema = false;
let ownsFunction = false;
try {
  const [server] = await sql`SELECT current_database() AS database,
    current_setting('server_version_num')::integer AS version`;
  assert.equal(server.database, 'gi_receipt_adapter');
  assert.equal(Math.floor(server.version / 10000), 17, 'PostgreSQL 17 required');

  // CREATE without IF NOT EXISTS refuses to replace any existing private schema.
  await sql`CREATE SCHEMA private`;
  ownsSchema = true;
  await sql`CREATE FUNCTION private.gi_real_run_original(
    p_project uuid, p_receipt uuid, p_owner uuid, p_lease uuid, p_op text, p_data jsonb
  ) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
  BEGIN
    CASE p_op
      WHEN 'inspect' THEN
        RETURN pg_catalog.jsonb_build_object(
          'project', p_project, 'receipt', p_receipt, 'owner', p_owner, 'lease', p_lease,
          'op', p_op, 'data_type', pg_catalog.jsonb_typeof(p_data),
          'data_is_sql_null', p_data IS NULL, 'data', p_data,
          'statement_timeout', pg_catalog.current_setting('statement_timeout'));
      WHEN 'pin' THEN
        IF pg_catalog.jsonb_typeof(p_data) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
        IF pg_catalog.jsonb_array_length(p_data) <> 2 THEN RETURN NULL; END IF;
        RETURN 'true'::jsonb;
      WHEN 'finish' THEN
        IF pg_catalog.jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
        IF p_data->>'id' IS NULL THEN RETURN NULL; END IF;
        RETURN 'true'::jsonb;
      WHEN 'false_result' THEN RETURN 'false'::jsonb;
      WHEN 'json_null_result' THEN RETURN 'null'::jsonb;
      WHEN 'sql_null_result' THEN RETURN NULL;
      ELSE RAISE EXCEPTION 'Unexpected adapter harness operation';
    END CASE;
  END;
  $$`;
  ownsFunction = true;

  const worker = createReceiptWorker(sql);
  assert.equal(typeof worker, 'function');
  const destination = ['synthetic-drive', 'synthetic-root'];
  const allocation = {
    id: 'synthetic-original', key: 'receipt-workspace:v1',
    nested: {allowed: true, count: 2}, values: [1, false, null],
  };

  // Demonstrate the production failure with the actual driver, not a mock:
  // untyped JSON text is inferred as jsonb and JSON.stringify runs a second time.
  for (const [value, operation] of [[destination, 'pin'], [allocation, 'finish']]) {
    const [oldType] = await sql`SELECT pg_catalog.jsonb_typeof(
      ${JSON.stringify(value)}::jsonb) AS data_type`;
    assert.equal(oldType.data_type, 'string', 'Legacy parameter must reproduce double encoding');
    const [oldCall] = await sql`SELECT private.gi_real_run_original(
      ${scope.p_project}::uuid, ${scope.p_receipt}::uuid, ${scope.p_owner}::uuid,
      ${scope.p_lease}::uuid, ${operation}::text, ${JSON.stringify(value)}::jsonb) AS result`;
    assert.equal(oldCall.result, null, 'Legacy JSON strings must fail the array/object contract');
  }

  // Execute the imported production adapter, including its real transaction,
  // scoped UUID parameters, statement timeout and Postgres.js JSONB conversion.
  for (const [value, expectedType] of [[destination, 'array'], [allocation, 'object'], [null, null]]) {
    const actual = await worker({...scope, p_op: 'inspect', p_data: value});
    assert.deepEqual(actual, {
      project: scope.p_project, receipt: scope.p_receipt, owner: scope.p_owner,
      lease: scope.p_lease, op: 'inspect', data_type: expectedType,
      data_is_sql_null: value === null, data: value, statement_timeout: '5s',
    });
  }
  assert.equal(await worker({...scope, p_op: 'pin', p_data: destination}), true);
  assert.equal(await worker({...scope, p_op: 'finish', p_data: allocation}), true);
  assert.equal(await worker({...scope, p_op: 'false_result', p_data: null}), false);
  assert.equal(await worker({...scope, p_op: 'json_null_result', p_data: null}), null);
  assert.equal(await worker({...scope, p_op: 'sql_null_result', p_data: null}), null);
  const noLease = await worker({...scope, p_lease: null, p_op: 'inspect', p_data: null});
  assert.equal(noLease.lease, null, 'Initial claim must retain a nullable lease UUID');
  assert.equal(noLease.data_is_sql_null, true);
} finally {
  try {
    if (ownsFunction) await sql`DROP FUNCTION private.gi_real_run_original(uuid, uuid, uuid, uuid, text, jsonb)`;
    if (ownsSchema) await sql`DROP SCHEMA private`;
  } finally {
    await sql.end({timeout: 5});
  }
}
console.log('PASS: postgres@3.4.7 real JSONB boundary: legacy strings rejected; array/object/null, UUID scope and boolean/null results preserved');
