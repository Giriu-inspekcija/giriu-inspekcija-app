import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {MAX_RECEIPT_BYTES, createReceiptScanHandler, createSupabaseAuthenticator, createOpenAIReceiptScanner} from '../supabase/functions/receipt-scan/scan.mjs';

const project = '00000000-0000-4000-8000-000000000001';
const jwt = 'synthetic.jwt.only';
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0);
const pdf = new TextEncoder().encode('%PDF-1.7\nsynthetic');
const valid = {receipt_on: '2024-02-29', amount_eur_cents: 1250, merchant: 'Synthetic shop', item_summary: 'Sintetinis laidas',
  currency: 'EUR', receipt_number: 'SYN-1', category: 'non_fuel', fuel_litres: null, uncertainty: false};
function request({body = png, mime = 'image/png', headers = {}} = {}) {
  return new Request('https://example.invalid', {method: 'POST', body, duplex: 'half',
    headers: {authorization: `Bearer ${jwt}`, 'x-receipt-project': project, 'content-type': mime, ...headers}});
}
function harness(overrides = {}) {
  const calls = [];
  const handler = createReceiptScanHandler({enabled: true, cryptoImpl: webcrypto,
    authenticate: async token => { calls.push('auth'); assert.equal(token, jwt); return true; },
    authorize: async scope => { calls.push('scope'); return scope.jwt === jwt && scope.project === project; },
    reserve: async args => {
      calls.push('reserve');
      assert.deepEqual(Object.keys(args).sort(), ['attempt', 'hash', 'jwt', 'project']);
      assert.equal(args.jwt, jwt);
      assert.equal(args.project, project);
      assert.match(args.hash, /^[0-9a-f]{64}$/);
      return 'reserved';
    },
    scan: async () => { calls.push('scan'); return valid; }, ...overrides});
  return {handler, calls};
}

test('disabled and incomplete configuration do not invoke dependencies', async () => {
  for (const overrides of [{enabled: false}, {reserve: undefined}]) {
    const {handler, calls} = harness(overrides);
    assert.equal((await handler(request())).status, 503);
    assert.deepEqual(calls, []);
  }
});

test('auth and cross-project denial precede file processing and reservation', async () => {
  const denied = harness({authenticate: async () => false});
  assert.equal((await denied.handler(request())).status, 401);
  assert.deepEqual(denied.calls, []);
  const cross = harness();
  assert.equal((await cross.handler(request({headers: {'x-receipt-project': '00000000-0000-4000-8000-000000000002'}}))).status, 403);
  assert.deepEqual(cross.calls, ['auth', 'scope']);
});

test('mismatched signatures and oversized originals never reserve or scan', async () => {
  const {handler, calls} = harness();
  const stream = new ReadableStream({start(controller) {controller.enqueue(new Uint8Array(MAX_RECEIPT_BYTES + 1));}});
  for (const [input, status] of [
    [request({body: pdf}), 415],
    [request({body: new TextEncoder().encode('%PDF-fake'), mime: 'application/pdf'}), 415],
    [request({headers: {'content-length': String(MAX_RECEIPT_BYTES + 1)}}), 413],
    [request({body: stream}), 413],
  ]) {
    const result = await handler(input);
    assert.equal(result.status, status);
    assert.equal((await result.json()).manual_fallback, true);
  }
  assert.deepEqual(calls, Array.from({length: 4}, () => ['auth', 'scope']).flat());
});

test('quota, duplicate, premature retry, stale scope and unknown reservations never call provider', async () => {
  for (const [decision, status] of [['quota_exhausted', 429], ['duplicate', 409], ['invalid_attempt', 400], ['forbidden', 403], [null, 503]]) {
    const {handler, calls} = harness({reserve: async () => decision});
    const result = await handler(request());
    assert.equal(result.status, status);
    assert.equal((await result.json()).manual_fallback, true);
    assert.deepEqual(calls, ['auth', 'scope']);
  }
});

test('quota RPC uses caller scope and only a successful scalar reservation reaches the provider', async () => {
  const {createSupabaseReceiptReservation} = await import('../supabase/functions/receipt-scan/scan.mjs');
  const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', png)).toString('hex');
  for (const [reply, status] of [
    [Response.json('reserved'), 200], [Response.json('duplicate'), 409],
    [Response.json('quota_exhausted'), 429], [Response.json('forbidden'), 403],
    [Response.json({status: 'reserved'}), 503], [new Response(null, {status: 403}), 403],
    [new Response(null, {status: 502}), 503],
  ]) {
    const requests = [];
    const reserve = createSupabaseReceiptReservation({url: 'https://auth.example.invalid', publicKey: 'synthetic-public',
      fetchImpl: async (url, init) => {
        requests.push({url: String(url), method: init.method, redirect: init.redirect, headers: init.headers, body: JSON.parse(init.body)});
        return reply;
      }});
    const {handler, calls} = harness({reserve});
    assert.equal((await handler(request({headers: {'x-receipt-attempt': '1'}}))).status, status);
    assert.deepEqual(requests, [{url: 'https://auth.example.invalid/rest/v1/rpc/receipt_scan_reserve',
      method: 'POST', redirect: 'error', headers: {apikey: 'synthetic-public', Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json'},
      body: {p_project: project, p_hash: digest, p_attempt: 1}}]);
    assert.deepEqual(calls, status === 200 ? ['auth', 'scope', 'scan'] : ['auth', 'scope']);
  }
});

test('a failed provider call is not retried; replay of a reserved slot stays unpaid', async () => {
  const seen = new Set();
  let paid = 0;
  const {handler} = harness({reserve: async ({hash, attempt}) => {
    const digest = await webcrypto.subtle.digest('SHA-256', png);
    assert.equal(hash, Buffer.from(digest).toString('hex'));
    const key = `${hash}:${attempt}`;
    if (seen.has(key)) return 'duplicate';
    seen.add(key);
    return 'reserved';
  }, scan: async () => { paid++; throw new Error('synthetic provider details'); }});
  const failed = await handler(request());
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), {status: 'unavailable', manual_fallback: true});
  assert.equal((await handler(request())).status, 409);
  const retry = () => request({headers: {'x-receipt-attempt': '1'}});
  assert.equal((await handler(retry())).status, 503);
  assert.equal((await handler(retry())).status, 409);
  assert.equal((await handler(request({headers: {'x-receipt-attempt': '2'}}))).status, 400);
  assert.equal(paid, 2);
});

test('strict validation rejects impossible dates, currency conversion, extra fields and invalid types', async () => {
  for (const result of [{...valid, receipt_on: '2025-02-29'}, {...valid, currency: 'USD'},
    {...valid, distance_km: 10}, {...valid, amount_eur_cents: '1250'}, {...valid, fuel_litres: 2},
    {...valid, merchant: 'shop\nnext line'}, {...valid, uncertainty: undefined}]) {
    const response = await harness({scan: async () => result}).handler(request());
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), {status: 'unreadable', manual_fallback: true});
  }
});

test('uncertainty and missing values require manual handling without inventing data', async () => {
  for (const result of [{...valid, uncertainty: true}, {...valid, receipt_on: null, merchant: null}, {...valid, item_summary: null},
    {...valid, category: 'fuel', item_summary: null, fuel_litres: null}, {...valid, category: 'unknown', item_summary: null}]) {
    const response = await harness({scan: async () => result}).handler(request());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {status: 'manual_required', manual_fallback: true, suggestions: result});
  }
});

test('injected Auth and Responses transports handle only caller authentication and one attachment after reservation', async () => {
  for (const [mime, bytes] of [['image/png', png], ['image/jpeg', Uint8Array.of(255, 216, 255, 0)], ['application/pdf', pdf]]) {
    const events = [];
    const fetchImpl = async (url, init) => {
      assert.equal(init.redirect, 'error');
      if (String(url) === 'https://auth.example.invalid/auth/v1/user') {
        events.push('auth');
        assert.equal(init.method, 'GET');
        assert.equal(init.headers.Authorization, `Bearer ${jwt}`);
        assert.equal(init.headers.apikey, 'synthetic-public');
        return Response.json({id: '00000000-0000-4000-8000-000000000003'});
      }
      events.push('provider');
      assert.equal(String(url), 'https://api.openai.com/v1/responses');
      const payload = JSON.parse(init.body);
      assert.equal(init.headers.Authorization, 'Bearer synthetic-scan-key');
      assert.equal(payload.store, false);
      assert.equal(payload.service_tier, 'default');
      assert.equal(payload.max_output_tokens, 850);
      assert.equal(payload.text.format.strict, true);
      assert.equal(payload.text.format.schema.additionalProperties, false);
      assert.equal(payload.tools, undefined);
      assert.equal(payload.input[0].content.length, 1);
      const [attachment] = payload.input[0].content;
      const expected = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      assert.deepEqual(attachment, mime === 'application/pdf'
        ? {type: 'input_file', filename: 'receipt.pdf', file_data: expected}
        : {type: 'input_image', image_url: expected, detail: 'high'});
      return Response.json({status: 'completed', output: [{type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text: JSON.stringify(valid)}]}]});
    };
    const {handler} = harness({authenticate: createSupabaseAuthenticator({url: 'https://auth.example.invalid', publicKey: 'synthetic-public', fetchImpl}),
      authorize: async () => { events.push('scope'); return true; }, reserve: async () => { events.push('reserve'); return 'reserved'; },
      scan: createOpenAIReceiptScanner({apiKey: 'synthetic-scan-key', model: 'synthetic-model', fetchImpl})});
    const response = await handler(request({mime, body: bytes}));
    assert.deepEqual(await response.json(), {status: 'review_required', manual_fallback: false, suggestions: valid});
    assert.deepEqual(events, ['auth', 'scope', 'reserve', 'provider']);
  }
});

test('Responses refusal, incomplete output, and HTTP failure fall back without a second request', async () => {
  const output = [{type: 'message', role: 'assistant', status: 'completed', content: [{type: 'refusal', refusal: 'synthetic'}]}];
  for (const [providerResponse, status] of [[Response.json({status: 'completed', output}), 422],
    [Response.json({status: 'incomplete', output}), 422], [new Response(null, {status: 429}), 503]]) {
    let count = 0;
    const scan = createOpenAIReceiptScanner({apiKey: 'synthetic', model: 'synthetic', fetchImpl: async () => { count++; return providerResponse; }});
    const response = await harness({scan}).handler(request());
    assert.equal(response.status, status);
    assert.equal((await response.json()).manual_fallback, true);
    assert.equal(count, 1);
  }
});
test('runtime reaches Responses only after caller auth, scope, and a fresh reservation', async () => {
  const {createReceiptScanEdgeHandler} = await import('../supabase/functions/receipt-scan/scan.mjs');
  const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', png)).toString('hex');
  const other = '00000000-0000-4000-8000-000000000002';
  const deadline = '2027-01-01T12:00:00Z';
  for (const [scenario, status, expected] of [
    ['disabled', 503, []], ['non-exact flag', 503, []], ['missing publishable key', 503, []],
    ['scope unavailable', 503, ['auth', 'scope']],
    ['invalid JWT', 401, ['auth']], ['cross-project', 403, ['auth']],
    ['other owner', 401, ['auth']], ['other routing', 403, ['auth', 'scope']],
    ['missing manifest', 503, []], ['too many files', 503, []], ['unreviewed model', 503, []],
    ['invalid deadline', 503, []], ['expired', 403, ['auth']],
    ['other file', 403, ['auth', 'scope']], ['expiry during reservation', 503, ['auth','scope','reserve']],
    ['forbidden', 403, ['auth', 'scope', 'reserve']],
    ['duplicate', 409, ['auth', 'scope', 'reserve']],
    ['quota_exhausted', 429, ['auth', 'scope', 'reserve']],
    ['reserved', 200, ['auth', 'scope', 'reserve', 'provider']],
  ]) {
    const events = [];
    const outbound = [];
    const publicKey = 'sb_publishable_synthetic';
    const env = {
      RECEIPT_SCAN_ENABLED: scenario === 'disabled' ? undefined : scenario === 'non-exact flag' ? 'TRUE' : 'true',
      SUPABASE_URL: 'https://auth.example.invalid',
      RECEIPT_SCAN_SUPABASE_PUBLISHABLE_KEY: scenario === 'missing publishable key' ? undefined : publicKey,
      RECEIPT_SCAN_OPENAI_API_KEY: 'synthetic-scan-key',
      RECEIPT_SCAN_OPENAI_MODEL: scenario === 'unreviewed model' ? 'other' : 'gpt-5.4-nano-2026-03-17',
      RECEIPT_SCAN_PILOT: scenario === 'missing manifest' ? undefined : JSON.stringify({
        owner: project, project, expires: scenario === 'invalid deadline' ? '2027-02-31T12:00:00Z' : deadline,
        hashes: scenario === 'too many files' ? [digest, 'a'.repeat(64), 'b'.repeat(64)] :
          [scenario === 'other file' ? 'a'.repeat(64) : digest],
      }),
    };
    const handler = createReceiptScanEdgeHandler({readEnv: name => {
      if (scenario === 'disabled' || scenario === 'non-exact flag') assert.equal(name, 'RECEIPT_SCAN_ENABLED');
      return env[name];
    }, cryptoImpl: webcrypto,
      now: () => Date.parse(deadline) - (scenario === 'expired' ||
        (scenario === 'expiry during reservation' && events.includes('reserve')) ? 0 : 1000),
      fetchImpl: async (url, init) => {
        const target = String(url);
        outbound.push({target, headers: init.headers});
        if (target === 'https://auth.example.invalid/auth/v1/user') {
          events.push('auth');
          return scenario === 'invalid JWT' ? new Response(null, {status: 401}) : Response.json({id: scenario === 'other owner' ? other : project});
        }
        if (target.endsWith('/rpc/gi_real_workspace_receipt_projects')) {
          events.push('scope');
          return scenario === 'scope unavailable' ? new Response(null, {status: 503}) : Response.json(scenario === 'other routing' ? [] : [project]);
        }
        if (target === 'https://auth.example.invalid/rest/v1/rpc/receipt_scan_reserve') {
          events.push('reserve');
          return Response.json(scenario === 'expiry during reservation' ? 'reserved' : scenario);
        }
        events.push('provider');
        return Response.json({status: 'completed', output: [{type: 'message', role: 'assistant',
          status: 'completed', content: [{type: 'output_text', text: JSON.stringify(valid)}]}]});
      },
    });
    const requestedProject = scenario === 'cross-project' ? '00000000-0000-4000-8000-000000000002' : project;
    const response = await handler(request({headers: {'x-receipt-project': requestedProject}}));
    assert.equal(response.status, status, scenario);
    assert.equal((await response.json()).manual_fallback, status !== 200, scenario);
    assert.deepEqual(events, expected, scenario);
    for (const {target, headers} of outbound) {
      if (target === 'https://api.openai.com/v1/responses') {
        assert.equal(headers.Authorization, 'Bearer synthetic-scan-key');
        assert.equal(headers.apikey, undefined);
      } else {
        assert.ok(['https://auth.example.invalid/auth/v1/user', 'https://auth.example.invalid/rest/v1/rpc/gi_real_workspace_receipt_projects',
          'https://auth.example.invalid/rest/v1/rpc/receipt_scan_reserve'].includes(target));
        assert.equal(headers.Authorization, `Bearer ${jwt}`);
        assert.equal(headers.apikey, publicKey);
      }
    }
  }
});

test('unconfigured receipt scan remains disabled',async()=>{const r=await createReceiptScanHandler()(new Request('https://example.invalid',{method:'POST'}));assert.equal(r.status,503);});
