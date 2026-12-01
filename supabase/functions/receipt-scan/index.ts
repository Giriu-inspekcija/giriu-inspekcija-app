import {createReceiptScanEdgeHandler} from './scan.mjs';

// Remains fail-closed until the existing scoped authorization adapter is wired.
Deno.serve(createReceiptScanEdgeHandler({
  readEnv: (name: string) => Deno.env.get(name),
  fetchImpl: globalThis.fetch.bind(globalThis),
  cryptoImpl: globalThis.crypto,
}));
