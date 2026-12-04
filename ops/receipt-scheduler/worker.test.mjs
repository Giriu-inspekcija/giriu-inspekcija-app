import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker, {sweep} from './worker.mjs';
const id = 'a0111700-0000-4000-8000-000000000001';
const env = {SUPABASE_ORIGIN:'https://synthetic.supabase.co',SUPABASE_PUBLIC_KEY:'synthetic-publishable',RECOVERY_ACCOUNT:'scheduler@example.invalid',RECOVERY_PASSWORD:'synthetic-only',RECOVERY_USER_ID:id,RECOVERY_PROOF:'a'.repeat(64)};
const records=(config={})=>{
  const calls=[];
  const send=async(url,data)=>{
    calls.push({url,data});
    if (url.includes('/token?')) return new Response(JSON.stringify({user:{id:config.identity??id},expires_in:900,access_token:'abc.def.ghi'}),{status:config.auth??200});
    if (url.includes('/logout?')) return new Response(null,{status:config.logout??204});
    if (config.throwSweep) throw new Error('do not surface provider details');
    return new Response(null,{status:config.sweep??200});
  };
  return {calls,send};
};
test('one tick signs in, sends only the shared authenticated sweep, then revokes only its own session', async()=>{
  const {calls,send}=records();
  assert.equal(await sweep(env,send),'ok');
  assert.equal(calls.length,3);
  assert.deepEqual(JSON.parse(calls[1].data.body),{sweep:true});
  assert.equal(calls[1].data.headers.authorization,'Bearer abc.def.ghi');
  assert.equal(calls[1].data.headers['x-gi-receipt-recovery'],env.RECOVERY_PROOF);
  assert.ok(calls.every(({data})=>data.redirect==='manual'));
  assert.ok(calls[2].url.endsWith('logout?scope=local'));
  assert.equal(worker.fetch,undefined);
});
test('rejects invalid URL and proof without sending anything', async()=>{
  const {calls,send}=records();
  assert.equal(await sweep({...env,SUPABASE_ORIGIN:'https://example.invalid'},send),'invalid_configuration');
  assert.equal(await sweep({...env,RECOVERY_PROOF:'bad'},send),'invalid_configuration');
  assert.deepEqual(calls,[]);
});
test('refuses other Auth account and revokes temporary session',async()=>{
  const {calls,send}=records({identity:'different-user'});
  assert.equal(await sweep(env,send),'identity_mismatch');
  assert.equal(calls.length,2);
  assert.ok(calls[1].url.includes('/logout?'));
});
test('auth failure does not reach processing',async()=>{
  const {calls,send}=records({auth:403});
  assert.equal(await sweep(env,send),'login_failed');
  assert.equal(calls.length,1);
});
test('processing failure remains generic and revokes the one temporary session',async()=>{
  const {calls,send}=records({sweep:503});
  assert.equal(await sweep(env,send),'sweep_failed');
  assert.ok(calls[2].url.includes('/logout?'));
});
test('transport exception still revokes the session',async()=>{
  const {calls,send}=records({throwSweep:true});
  await assert.rejects(sweep(env,send));
  assert.ok(calls[2].url.includes('/logout?'));
});

test('a provider redirect is never followed or treated as a successful response',async()=>{
  for(const [settings,expected,n] of [[{auth:302},'login_failed',1],[{sweep:307},'sweep_failed',3]]){
    const {calls,send}=records(settings);
    assert.equal(await sweep(env,send),expected);
    assert.equal(calls.length,n);
    assert.ok(calls.every(({url,data})=>new URL(url).origin===env.SUPABASE_ORIGIN&&data.redirect==='manual'));
  }
  const {calls,send}=records({logout:307});
  await assert.rejects(sweep(env,send),/session_cleanup_failed/);
  assert.equal(calls.length,3);
  assert.equal(calls.at(-1).data.redirect,'manual');
});
