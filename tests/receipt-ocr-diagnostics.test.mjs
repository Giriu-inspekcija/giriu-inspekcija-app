import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpenAIReceiptScanner} from '../supabase/functions/receipt-scan/scan.mjs';
const input = {mime:'image/jpeg',bytes:new Uint8Array([0xff,0xd8])};
const cases=[[401,'invalid_api_key','authentication'],[403,'bad','permission'],[404,'model_not_found','model_access'],[429,'insufficient_quota','quota'],[429,'unknown','rate_limit'],[502,'secret do not log','upstream'],[400,'invalid_request_error','request_rejected']];
for (const [status, code, kind] of cases) test(kind,async()=>{
  const seen=[];
  const scan=createOpenAIReceiptScanner({apiKey:'mock',model:'mock',fetchImpl:async()=>new Response(JSON.stringify({error:{code,message:'private'}}),{status,headers:{'content-type':'application/json'}}),reportFailure:x=>seen.push(x)});
  await assert.rejects(scan(input),{message:'provider_unavailable'});
  assert.deepEqual(seen,[kind]);
});
test('timeout',async()=>{const seen=[];const scan=createOpenAIReceiptScanner({apiKey:'mock',model:'mock',fetchImpl:async()=>{throw new DOMException('private','TimeoutError')},reportFailure:x=>seen.push(x)});await assert.rejects(scan(input),{message:'provider_unavailable'});assert.deepEqual(seen,['timeout']);});