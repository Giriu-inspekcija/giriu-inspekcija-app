import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {createSchedulerGate} from '../../supabase/functions/receipt-workspace/scheduler-gate.mjs';
import {sweep} from './worker.mjs';

// The CI harness obtains these from the disposable Supabase CLI stack only.
const base = new URL(process.env.API_URL ?? 'http://127.0.0.1:54321');
assert.ok(base.protocol === 'http:' && ['127.0.0.1','localhost'].includes(base.hostname) &&
  base.port === '54321' && base.pathname === '/' && !base.username && !base.password &&
  !base.search && !base.hash, 'Disposable Supabase endpoint required');
const publicKey = process.env.ANON_KEY;
const fixtureServiceKey = process.env.SERVICE_ROLE_KEY;
assert.ok(publicKey && fixtureServiceKey, 'Missing disposable Auth fixture configuration');
const account = 'scheduler-' + randomUUID() + '@example.invalid';
const password = randomBytes(24).toString('base64url') + 'Az!1';
const fixture = await fetch(new URL('/auth/v1/admin/users',base),{
  method:'POST', redirect:'error',
  headers:{apikey:fixtureServiceKey,authorization:'Bearer '+fixtureServiceKey,'content-type':'application/json'},
  body:JSON.stringify({email:account,password,email_confirm:true,user_metadata:{full_name:'Synthetic Scheduler'}}),
});
assert.ok(fixture.ok,'Could not create disposable worker identity');
const identity=(await fixture.json()).id;
const proof=randomBytes(32).toString('hex');
let hits=0, refresh;
const edge = new URL('/functions/v1/gi-ci-receipt-gateway-probe',base);
let available=false;
const statuses=new Set();
for (let i=0;i<42;i++){
  try {
    const r=await fetch(edge,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(2500),
      headers:{apikey:publicKey,'x-gi-receipt-recovery':proof,'content-type':'application/json'},
      body:JSON.stringify({sweep:true}),
    });
    statuses.add(r.status);
    if(r.status===401){available=true;break;}
    assert.ok([404,502,503,504].includes(r.status),'Gateway must reject a proof without a bearer');
  } catch(e) { if(e.name!=='TimeoutError' && !(e instanceof TypeError)) throw e; }
  await new Promise(resolve=>setTimeout(resolve,1500));
}
assert.ok(available,'Active JWT gateway did not become ready; received status codes: '+[...statuses].join(', '));
const transport=async(url, init)=>{
  const target=new URL(url);
  assert.equal(target.origin,'https://synthetic.supabase.co');
  const path=target.pathname+target.search;
  assert.equal(init.redirect,'manual');
  assert.equal(init.headers.apikey,publicKey);
  if (path === '/functions/v1/receipt-workspace-inbox') {
    // Only the receipt endpoint is simulated. Auth signs and verifies a real
    // short-lived bearer on the disposable stack. No receipt/provider requests.
    hits++;
    assert.deepEqual(JSON.parse(init.body),{sweep:true});
    assert.ok(init.headers['x-gi-receipt-recovery']===proof,'Missing scheduled proof');
    const check=await fetch(new URL('/auth/v1/user',base),{
      headers:{apikey:publicKey,authorization:init.headers.authorization},redirect:'error',
    });
    assert.ok(check.ok,'Disposable Auth did not verify worker bearer');
    assert.ok((await check.json()).id===identity,'Wrong verified identity');
    const result = await fetch(edge,init);
    assert.ok(result.status===204,'JWT gateway rejected the disposable worker session');
    return result;
  }
  assert.ok(path==='/auth/v1/token?grant_type=password'||path==='/auth/v1/logout?scope=local');
  const response=await fetch(new URL(path,base),init);
  if (path.endsWith('password') && response.ok) refresh=(await response.clone().json()).refresh_token;
  return response;
};
const result=await sweep({
  SUPABASE_ORIGIN:'https://synthetic.supabase.co',SUPABASE_PUBLIC_KEY:publicKey,
  RECOVERY_ACCOUNT:account,RECOVERY_PASSWORD:password,RECOVERY_USER_ID:identity,RECOVERY_PROOF:proof,
},transport);
assert.equal(result,'ok');
assert.equal(hits,1);
assert.ok(typeof refresh==='string' && refresh.length>0,'Expected local refresh token');
const reuse=await fetch(new URL('/auth/v1/token?grant_type=refresh_token',base),{
  method:'POST', redirect:'error',headers:{apikey:publicKey,'content-type':'application/json'},
  body:JSON.stringify({refresh_token:refresh}),
});
assert.ok(reuse.status>=400 && reuse.status<500,'Worker refresh session should be revoked');
console.log('PASS isolated scheduler: real Auth sign-in, verified identity, JWT gateway accepted the synthetic sweep, local session revoked');

const storageEmail='storage-'+randomUUID()+'@example.invalid';
const storagePassword=randomBytes(24).toString('base64url')+'Az!1';
const storageFixture=await fetch(new URL('/auth/v1/admin/users',base),{
  method:'POST',redirect:'error',
  headers:{apikey:fixtureServiceKey,authorization:'Bearer '+fixtureServiceKey,'content-type':'application/json'},
  body:JSON.stringify({email:storageEmail,password:storagePassword,email_confirm:true,user_metadata:{full_name:'Synthetic Storage'}}),
});
assert.ok(storageFixture.ok,'Could not create separate disposable Storage identity');
const storageId=(await storageFixture.json()).id;
const internalProof=randomBytes(32).toString('hex');
let workerEntered=0;
const gate=createSchedulerGate({supabaseUrl:base.href,anonKey:publicKey,schedulerUserId:identity,
  proofHash:createHash('sha256').update(proof).digest('hex'),
  recovery:{authUserId:storageId,storageEmail,storagePassword,secret:internalProof},
  handler:async(req)=>{
    workerEntered++;
    assert.ok(req.headers.get('x-gi-receipt-recovery')===internalProof,'External proof must not reach the worker');
    const who=await fetch(new URL('/auth/v1/user',base),{redirect:'error',
      headers:{apikey:publicKey,authorization:req.headers.get('authorization')}});
    assert.ok(who.ok&&((await who.json()).id===storageId),'Worker must use the separate live Auth identity');
    assert.deepEqual(await req.json(),{sweep:true});
    return new Response(null,{status:204});
  },
});
const cronResult=await sweep({
  SUPABASE_ORIGIN:'https://synthetic.supabase.co',SUPABASE_PUBLIC_KEY:publicKey,
  RECOVERY_ACCOUNT:account,RECOVERY_PASSWORD:password,RECOVERY_USER_ID:identity,RECOVERY_PROOF:proof,
},async (url,init)=>{
  const path=new URL(url).pathname+new URL(url).search;
  if(path==='/functions/v1/receipt-workspace-inbox'){
    const admitted=await fetch(edge,init);
    assert.equal(admitted.status,204,'Disposable JWT gateway rejected the cron-only user');
    return gate(new Request(new URL(path,base),init));
  }
  assert.ok(path==='/auth/v1/token?grant_type=password'||path==='/auth/v1/logout?scope=local');
  return fetch(new URL(path,base),init);
});
assert.equal(cronResult,'ok');
assert.equal(workerEntered,1);
console.log('PASS isolated scheduler separation: real distinct Supabase Auth sessions for cron and private Storage worker');
