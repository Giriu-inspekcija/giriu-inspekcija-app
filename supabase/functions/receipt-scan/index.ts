import {createReceiptScanEdgeHandler} from './scan.mjs';

const scan = createReceiptScanEdgeHandler({
  readEnv: (name: string) => Deno.env.get(name),
  fetchImpl: globalThis.fetch.bind(globalThis),
  cryptoImpl: globalThis.crypto,
});

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== 'https://komanda.giriuinspekcija.lt') {
    return new Response(null, {status: 403});
  }
  const headers = {
    'Access-Control-Allow-Origin': 'https://komanda.giriuinspekcija.lt',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-receipt-project, x-receipt-attempt',
    'Vary': 'Origin',
  };
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  const result = await scan(request);
  for (const [name, value] of Object.entries(headers)) result.headers.set(name, value);
  return result;
});
