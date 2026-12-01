import test from 'node:test';
import assert from 'node:assert/strict';
import {createReceiptScanHandler} from '../supabase/functions/receipt-scan/scan.mjs';
test('unconfigured receipt scan remains disabled',async()=>{const r=await createReceiptScanHandler()(new Request('https://example.invalid',{method:'POST'}));assert.equal(r.status,503);});
