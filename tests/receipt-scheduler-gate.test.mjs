import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {createSchedulerGate} from '../supabase/functions/receipt-workspace/scheduler-gate.mjs';

const cron='40000000-0000-4000-8000-000000000001';
const storage='40000000-0000-4000-8000-000000000002';
const proof='13'.repeat(32);
const storageProof='24'.repeat(32);
const api='https://synthetic.example.test';
const endpoint=api+'/functions/v1/receipt-workspace-inbox';
const header='x-gi-receipt-recovery';
const digest=createHash('sha256').update(proof).digest('hex');
function setup({storageGrant=storage,schedulerUserId=cron}={}) {
  const calls=[];
  const recovery={authUserId:storage,secret:storageProof,storageEmail:'fixture@example.test',storagePassword:'fixture-only'};
  const gate=createSchedulerGate({recovery,supabaseUrl:api,anonKey:'fixture-public',schedulerUserId,
    proofHash:digest,crypto:webcrypto,
    handler:async(req,config)=>{
      assert.equal(config,recovery);
      if(!req.headers.has(header)){calls.push('interactive');return new Response(null,{status:204});}
      calls.push('storage-handler');
      assert.equal(req.headers.get('authorization'),'Bearer storage.fixture.jwt');
      assert.equal(req.headers.get(header),storageProof);
      assert.deepEqual(await req.json(),{sweep:true});
      return new Response(null,{status:202});
    },
    fetcher:async(url,init)=>{
      assert.equal(url.origin,api);assert.equal(init.redirect,'error');assert.equal(init.headers.apikey,'fixture-public');
      const path=url.pathname+url.search;
      calls.push(path);
      if(path==='/auth/v1/user')return Response.json({id:init.headers.authorization==='Bearer cron.fixture.jwt'?cron:storage});
      if(path==='/auth/v1/token?grant_type=password'){
        assert.deepEqual(JSON.parse(init.body),{email:recovery.storageEmail,password:recovery.storagePassword});
        return Response.json({access_token:'storage.fixture.jwt',user:{id:storageGrant}});
      }
      assert.equal(path,'/auth/v1/logout?scope=local');
      assert.equal(init.headers.authorization,'Bearer storage.fixture.jwt');
      return new Response(null,{status:204});
    }});
  const run=({p=proof,token='cron.fixture.jwt',origin,body='{"sweep":true}'}={})=>gate(new Request(endpoint,{method:'POST',
    headers:{...(p===false?{}:{[header]:p}),...(token?{authorization:'Bearer '+token}:{}),...(origin?{origin}:{})},body}));
  return {run,calls};
}
test('only the separate verified caller can start a sweep; leased storage session stays inside the handler',async()=>{
  const {run,calls}=setup();
  assert.equal((await run()).status,202);
  assert.deepEqual(calls,['/auth/v1/user','/auth/v1/token?grant_type=password','storage-handler','/auth/v1/logout?scope=local']);
});
test('wrong proof, browser origin and missing bearer never acquire access; user cannot choose a route',async()=>{
  const {run,calls}=setup();
  for(const opts of [{p:storageProof},{origin:'https://synthetic.example.test'},{token:''}]){
    assert.equal((await run(opts)).status,403);
  }
  assert.deepEqual(calls,[]);
  assert.equal((await run({token:'storage.fixture.jwt'})).status,403);
  for(const body of ['{"routeKey":"chosen"}','{"sweep":true,"routeKey":"chosen"}','['+' '.repeat(64)+']']){
    assert.equal((await run({body})).status,400);
  }
  assert.deepEqual(calls,Array(4).fill('/auth/v1/user'));
  assert.equal((await run({p:false})).status,204);
  assert.equal(calls.at(-1),'interactive');
});
test('the scheduling identity must be distinct and an unexpected storage identity is revoked',async()=>{
  const a=setup({schedulerUserId:storage});
  assert.equal((await a.run()).status,503);
  assert.deepEqual(a.calls,[]);
  const b=setup({storageGrant:cron});
  assert.equal((await b.run()).status,403);
  assert.deepEqual(b.calls,['/auth/v1/user','/auth/v1/token?grant_type=password','/auth/v1/logout?scope=local']);
});
