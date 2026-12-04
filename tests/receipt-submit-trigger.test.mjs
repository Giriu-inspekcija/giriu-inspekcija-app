import test from 'node:test';
import assert from 'node:assert/strict';
import {commitReceiptThenKickoff} from '../supabase/functions/receipt-workspace/submit.mjs';
const a='74ff735f-eb3e-45bd-bd14-53744ced074e', b='de54b834-edcb-405f-aa67-cf7c77f8b5a2';
const input={p_project:a,p_id:b,p_purpose:'Synthetic purchase',p_route:null,p_compensation:false,p_allow_scan:true};
const queued={id:b,state:'queued',duplicate:false};
test('queue commit is confirmed before waking the exact receipt; response does not wait for OCR',async()=>{
  let finish;
  const provider=new Promise(resolve=>{finish=resolve;});
  let pending; const calls=[];
  const result=await commitReceiptThenKickoff({input,submit:async args=>{
    assert.equal(args.p_allow_scan,true);calls.push('committed');return queued;
  },defer:p=>{pending=p;},kickoff:args=>{calls.push(args);return provider;}});
  assert.equal(result.status,200);
  assert.deepEqual(calls,['committed',{projectId:a,receiptId:b}]);
  finish();
  await pending;
});
test('malformed, uncommitted and duplicate results never wake a second scan',async()=>{
  let called=0;
  const opts={input,submit:async()=>{called++;return {id:a,state:'queued',duplicate:true};},
    defer:()=>assert.fail('duplicate kicked off'),kickoff:()=>assert.fail('unexpected work')};
  assert.equal((await commitReceiptThenKickoff({...opts,input:{...input,other:true}})).status,400);
  assert.equal(called,0);
  assert.deepEqual(await commitReceiptThenKickoff(opts),{status:200,result:{id:a,state:'queued',duplicate:true}});
  assert.equal((await commitReceiptThenKickoff({...opts,submit:async()=>null})).status,502);
  assert.equal((await commitReceiptThenKickoff({...opts,submit:async()=>({...queued,id:a})})).status,502);
});
test('failed kickoff leaves durable receipt accepted and does not expose failure details',async()=>{
  let pending;
  const result=await commitReceiptThenKickoff({input,submit:async()=>queued,
    defer:p=>{pending=p;},kickoff:async()=>{throw Error('private provider error');}});
  assert.deepEqual(result,{status:200,result:queued});
  await assert.doesNotReject(pending);
});
