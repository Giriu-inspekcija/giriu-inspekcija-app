import {createReceiptScanEdgeHandler} from './scan.mjs';

Deno.serve(createReceiptScanEdgeHandler({
  readEnv: (name: string) => Deno.env.get(name),
  fetchImpl: globalThis.fetch.bind(globalThis),
  cryptoImpl: globalThis.crypto,
}));
