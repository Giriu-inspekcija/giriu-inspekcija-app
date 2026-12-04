// Edge transport and durable receipt worker. No credentials or route data come from the request.
import {deliverReceipt} from './workspace.mjs';
import {processReceiptInbox} from './inbox.mjs';
import {commitReceiptThenKickoff} from './submit.mjs';
import {resolveReceiptRoutes} from './routes.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const providerId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const oauthUrl = 'https://oauth2.googleapis.com/token';
const utf8 = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');

async function readBounded(body, limit) {
  if (!body) throw new Error('Missing response body');
  const reader = body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('Body exceeds limit'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength; }
  return bytes;
}

export function configureFederation({federation, api, anonKey, googleEmail, fetcher}) {
  const {audience, subject, email, password} = federation;
  const provider = /^\/\/iam\.googleapis\.com\/projects\/[0-9]+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/;
  if (!provider.test(audience ?? '') || !uuid(subject) || !email || !password) {
    throw new Error('Incomplete receipt federation configuration');
  }
  async function post(url, body, headers, signal) {
    const response = await fetcher(url, {method:'POST', redirect:'error', signal,
      headers:{'content-type':'application/json', ...headers}, body:JSON.stringify(body)});
    if (!response.ok) throw new Error('Receipt identity exchange failed');
    return JSON.parse(new TextDecoder().decode(await readBounded(response.body, 65536)));
  }
  const accessToken = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{1,8192}$/.test(value);
  return async signal => {
    const identity = await post(api+'/auth/v1/token?grant_type=password', {email,password}, {apikey:anonKey}, signal);
    if (identity.user?.id !== subject || !accessToken(identity.access_token)) throw new Error('Wrong receipt identity');
    const exchanged = await post('https://sts.googleapis.com/v1/token', {
      audience, grantType:'urn:ietf:params:oauth:grant-type:token-exchange',
      subjectTokenType:'urn:ietf:params:oauth:token-type:jwt', subjectToken:identity.access_token,
      requestedTokenType:'urn:ietf:params:oauth:token-type:access_token',
      scope:'https://www.googleapis.com/auth/cloud-platform'
    }, {}, signal);
    if (!accessToken(exchanged.access_token) || exchanged.token_type?.toLowerCase() !== 'bearer') {
      throw new Error('Invalid federated credential');
    }
    const credential = await post('https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+
      googleEmail+':generateAccessToken', {scope:['https://www.googleapis.com/auth/drive'], lifetime:'600s'},
      {authorization:'Bearer '+exchanged.access_token}, signal);
    if (!accessToken(credential.accessToken)) throw new Error('Invalid receipt service credential');
    return credential.accessToken;
  };
}

// Each 15-minute recovery slot advances to the next bounded subset of the
// approved map. The slot length must match the fallback cron cadence.
export function receiptSweepRoutes(routes, now = Date.now()) {
  const configured = [...routes.values()];
  if (configured.some(route => route && Object.hasOwn(route,'pendingSince'))) {
    const pending = configured.filter(route => route.pendingSince != null)
      .sort((a,b) => Date.parse(a.pendingSince)-Date.parse(b.pendingSince) || a.routeKey.localeCompare(b.routeKey))
      .map(route => route.routeKey);
    // A blocked oldest route must never starve another volunteer's receipt.
    if (pending.length <= 4) return pending;
    const offset = (Math.floor(now / (15 * 60000)) * 4) % pending.length;
    return Array.from({length:4}, (_, i) => pending[(offset+i)%pending.length]);
  }
  const keys = [...routes.keys()].sort();
  const maxRoutes = 4;
  if (keys.length <= maxRoutes) return keys;
  const offset = (Math.floor(now / (15 * 60000)) * maxRoutes) % keys.length;
  return Array.from({length:maxRoutes}, (_, i) => keys[(offset+i)%keys.length]);
}

/** @param {{worker?: (args: any) => Promise<any>, supabaseUrl?: string, anonKey?: string,
 * appOrigin?: string, routesJson?: string, googleEmail?: string, googleKey?: string,
 * federation?: {audience?: string, subject?: string, email?: string, password?: string},
 * defer?: (promise: Promise<any>) => void, fetcher?: typeof fetch, crypto?: Crypto}} [options] */
export async function createReceiptEdgeHandler({worker, supabaseUrl, anonKey, appOrigin, routesJson,
  googleEmail, googleKey, federation, defer, fetcher = globalThis.fetch, crypto = globalThis.crypto} = {}) {
  const secureOrigin = raw => {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || ![url.origin,url.origin+'/'].includes(raw)) throw new Error('Invalid origin');
    return url.origin;
  };
  let origin, api, routes, key, federatedToken;
  try {
    origin = secureOrigin(appOrigin);
    api = secureOrigin(supabaseUrl);
    if (typeof worker !== 'function' || typeof anonKey !== 'string' || !anonKey.trim() ||
        typeof googleEmail !== 'string' || !/^[a-z0-9._-]+@[a-z0-9.-]+\.iam\.gserviceaccount\.com$/.test(googleEmail)) {
      throw new Error('Missing worker configuration');
    }
    const entries = JSON.parse(routesJson);
    if (!Array.isArray(entries) || !entries.length) throw new Error('Missing approved routes');
    routes = new Map();
    for (const route of entries) {
      if (!/^[a-z0-9_-]{1,64}$/.test(route.routeKey ?? '') || routes.has(route.routeKey) ||
          !uuid(route.projectId) || !uuid(route.ownerId) ||
          typeof route.registryId !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,179}$/.test(route.registryId) ||
          ![route.driveId,route.rootId].every(providerId)) throw new Error('Invalid approved route');
      routes.set(route.routeKey,route);
    }
    if (federation) {
      federatedToken = configureFederation({federation, api, anonKey, googleEmail, fetcher});
    } else {
      const pem = googleKey?.trim().match(/^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----$/);
      if (!pem) throw new Error('Missing Google signing key');
      key = await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem[1]),c=>c.charCodeAt(0)),
        {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
    }
  } catch { key = null; }

  const handle = async (request, recovery, verifiedScheduler = false, exactReceipt = null, deliveryOnly = false, resolvedRoutes = null) => {
    const headers = {'cache-control':'no-store','vary':'Origin'};
    const reply = (status, code) => Response.json({status:code},{status,headers});
    const callerOrigin = request.headers.get('origin');
    if (callerOrigin !== null && callerOrigin !== origin) return reply(403,'unauthorized');
    if (callerOrigin) headers['access-control-allow-origin'] = origin;
    if (request.method === 'OPTIONS') return new Response(null,{status:204,headers:{...headers,
      'access-control-allow-methods':'POST, OPTIONS',
      'access-control-allow-headers':'authorization, apikey, content-type, x-client-info'}});
    if (request.method !== 'POST') return reply(405,'invalid_request');
    const schedulerProof = request.headers.get('x-gi-receipt-recovery');
    const scheduled = schedulerProof !== null;
    const token = request.headers.get('authorization')?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i)?.[1];
    if (!token || token.length > 8192) return reply(401,'unauthorized');
    const supabase = (path,init = {}) => fetcher(`${api}${path}`,{signal:AbortSignal.timeout(8000),
      ...init,headers:{apikey:anonKey,authorization:`Bearer ${token}`,...init.headers},redirect:'error'});
    let job, input, recoveryRoute;
    const trustedRoutes = async (projectId=null,ownerId=null) => typeof recovery?.routes === 'function'
      ? resolveReceiptRoutes(routes, await recovery.routes(projectId,ownerId)) : routes;
    if (scheduled) {
      // The gateway requires a JWT. In addition, check the exact dedicated Auth
      // identity and private scheduler proof before accessing the job queue.
      if (callerOrigin !== null) return reply(403,'unauthorized');
      if (!recovery || !/^[a-f0-9]{64}$/.test(recovery.secret ?? '') ||
          !uuid(recovery.authUserId) ||
          ![recovery.claimDue,recovery.worker].every(fn=>typeof fn==='function')) return reply(503,'not_configured');
      if (!/^[a-f0-9]{64}$/.test(schedulerProof)) return reply(403,'unauthorized');
      let mismatch = 0;
      for (let i=0;i<64;i++) mismatch |= schedulerProof.charCodeAt(i) ^ recovery.secret.charCodeAt(i);
      if (mismatch) return reply(403,'unauthorized');
      if (!verifiedScheduler) try {
        const identity = await supabase('/auth/v1/user');
        if ([400,401,403].includes(identity.status)) return reply(403,'unauthorized');
        if (!identity.ok) return reply(502,'unconfirmed');
        const {id} = await identity.json();
        if (id !== recovery.authUserId) return reply(403,'unauthorized');
      } catch { return reply(502,'unconfirmed'); }
    }
    try { input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBounded(request.body,scheduled?512:8192))); }
    catch { return reply(400,'invalid_request'); }
    async function startExact(projectId,receiptId,ownerId,deliveryOnly) {
      const currentRoutes=await trustedRoutes(projectId,ownerId);
      const allowed=[...currentRoutes.entries()].filter(([,scope])=>scope.projectId===projectId&&scope.ownerId===ownerId);
      if(allowed.length!==1||!recovery?.storageEmail||!recovery.storagePassword||
        !uuid(recovery.authUserId)||!/^[a-f0-9]{64}$/.test(recovery.secret??''))return;
      const grant=await fetcher(api+'/auth/v1/token?grant_type=password',{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(8000),headers:{apikey:anonKey,'content-type':'application/json'},
        body:JSON.stringify({email:recovery.storageEmail,password:recovery.storagePassword})});
      if(!grant.ok)return;
      const session=JSON.parse(new TextDecoder().decode(await readBounded(grant.body,65536)));
      if(typeof session.access_token!=='string'||session.access_token.length>8192||
        !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(session.access_token))return;
      const headers={apikey:anonKey,authorization:'Bearer '+session.access_token};
      try {
        if(session.user?.id!==recovery.authUserId)return;
        await handle(new Request(request.url,{method:'POST',
          headers:{...headers,'x-gi-receipt-recovery':recovery.secret},
          body:JSON.stringify({routeKey:allowed[0][0]})}),recovery,false,receiptId,deliveryOnly,currentRoutes);
      } finally {
        await fetcher(api+'/auth/v1/logout?scope=local',{method:'POST',headers,
          redirect:'error',signal:AbortSignal.timeout(5000)}).catch(()=>undefined);
      }
    }
    if (!scheduled && input && Object.hasOwn(input,'inboxReview')) {
      const args=input.inboxReview;
      if (Object.keys(input).length!==1 || !args || Object.keys(args).length!==5 ||
          !['p_project','p_id','p_date','p_cents','p_litres'].every(k=>Object.hasOwn(args,k)) ||
          !uuid(args.p_project) || !uuid(args.p_id)) return reply(400,'invalid_request');
      try {
        const post=(path,body)=>supabase('/rest/v1/rpc/'+path,{method:'POST',
          headers:{'content-type':'application/json'},body:JSON.stringify(body)});
        // The transaction enforces the configured director/delegated reviewer and original integrity.
        const decision=await post('gi_receipt_inbox_review',args);
        if ([401,403].includes(decision.status)) return reply(403,'unauthorized');
        if (!decision.ok) return reply(502,'unconfirmed');
        const result=await decision.json();
        if (result!=='posted') return reply(200,['configuration','duplicate','validation_failed',
          'classification','file_mismatch'].includes(result)?result:'unconfirmed');
        if (typeof defer==='function') {
          const deliver=async()=>{
            const detail=await post('gi_real_project_expenses',{p_project:args.p_project,p_id:args.p_id,p_after:null});
            if (!detail.ok) return;
            const rows=await detail.json();
            if (Array.isArray(rows) && rows.length===1 && rows[0].id===args.p_id &&
                rows[0].project_id===args.p_project && uuid(rows[0].author_id) &&
                rows[0].delivery?.state==='submitted') {
              await startExact(args.p_project,args.p_id,rows[0].author_id,true);
            }
          };
          try { defer(deliver().catch(()=>undefined)); } catch { /* Recovery retains the posted job. */ }
        }
        return reply(200,'posted');
      } catch {return reply(502,'unconfirmed');}
    }
    if (!scheduled && input && Object.hasOwn(input,'inboxSubmit')) {
      if (Object.keys(input).length!==1) return reply(400,'invalid_request');
      try {
        const identity=await supabase('/auth/v1/user');
        if ([400,401,403].includes(identity.status)) return reply(403,'unauthorized');
        if (!identity.ok) return reply(502,'unconfirmed');
        const {id:ownerId}=await identity.json();
        if (!uuid(ownerId)) return reply(403,'unauthorized');
        const outcome=await commitReceiptThenKickoff({input:input.inboxSubmit,defer,
          submit:async args=>{
            const result=await supabase('/rest/v1/rpc/gi_receipt_inbox_submit',{method:'POST',
              headers:{'content-type':'application/json'},body:JSON.stringify(args)});
            if ([401,403].includes(result.status)) return null;
            if (!result.ok) throw Error('Receipt submission not confirmed');
            return result.json();
          },kickoff:ids=>startExact(ids.projectId,ids.receiptId,ownerId,false)
        });
        return Response.json(outcome.result,{status:outcome.status,headers});
      } catch {return reply(502,'unconfirmed');}
    }
    if (!key && !federatedToken) return reply(503,'not_configured');
    let activeRoutes;
    try { activeRoutes=resolvedRoutes ?? await trustedRoutes(scheduled?null:input?.projectId); }
    catch { return reply(503,'not_configured'); }
    const runInbox=(route,receiptId=null)=>processReceiptInbox({
      route,receiptId,work:recovery.inbox,scan:recovery.scanFor?.(route),crypto,
      read:async(path,lease,signal,maxBytes)=>{
        const response=await supabase(`/storage/v1/object/authenticated/gi-real-receipts/${path}`,{signal,
          headers:{'x-gi-receipt-lease':lease}});
        if(!response.ok)throw Error('Private queued receipt unavailable');
        return readBounded(response.body,maxBytes);
      }});
    if (scheduled) {
      if (!verifiedScheduler && input?.sweep === true && Object.keys(input).length === 1) {
        const batch = receiptSweepRoutes(activeRoutes);
        // Keep the worker pool bounded. Each route keeps the same owner,
        // registry, storage lease, and downstream idempotency checks.
        let errors = 0;
        for (let i=0;i<batch.length;i+=2) {
          const results = await Promise.allSettled(batch.slice(i,i+2).map(routeKey =>
            handle(new Request(request.url, {method:'POST',
              headers:{authorization:`Bearer ${token}`,'x-gi-receipt-recovery':schedulerProof},
              body:JSON.stringify({routeKey})}),recovery,true,null,false,activeRoutes)));
          errors += results.filter(result=>result.status==='rejected' || !result.value.ok).length;
        }
        // Do not return path, owner or provider data in sweep responses.
        return reply(errors ? 502 : 202,errors ? 'sweep_incomplete' : 'sweep_checked');
      }
      const route = activeRoutes.get(input?.routeKey);
      if (!route || Object.keys(input).length !== 1) return reply(400,'invalid_request');
      try {
        if (exactReceipt!==null) {
          if (!uuid(exactReceipt)||typeof recovery.inbox!=='function')return reply(400,'invalid_request');
          if (!deliveryOnly) {
            const result=await runInbox(route,exactReceipt);
            if(result!=='inbox_posted')return reply(result==='unconfirmed'?502:202,result);
          }
          job=await recovery.worker({p_project:route.projectId,p_owner:route.ownerId,p_receipt:exactReceipt,
            p_lease:null,p_op:'claim',p_data:null});
          if(!job)return reply(202,'inbox_posted');
        } else job=await recovery.claimDue(route);
      } catch { return reply(502,'unconfirmed'); }
      recoveryRoute=route;
      if(job!=null){
        if (job.project_id !== route.projectId || job.owner_id !== route.ownerId ||
            job.route_key !== route.routeKey || job.registry_external_id !== route.registryId ||
            (exactReceipt!==null&&job.receipt_id!==exactReceipt) || !uuid(job.receipt_id) || !uuid(job.lease_id)) return reply(502,'unconfirmed');
        input = {projectId:job.project_id,receiptId:job.receipt_id};
      }
    } else if (!uuid(input?.projectId) || !uuid(input?.receiptId) || Object.keys(input).length !== 2) {
      return reply(400,'invalid_request');
    }
    if (scheduled&&job==null) {
      if(typeof recovery.inbox!=='function')return reply(202,'not_claimed');
      try{
        const result=await runInbox(recoveryRoute);
        return reply(result==='unconfirmed'?502:202,result);
      }catch{return reply(502,'unconfirmed');}
    }
    let tokenPromise;
    async function googleAccessToken(signal) {
      if (federatedToken) return federatedToken(signal);
      const iat = Math.floor(Date.now()/1000);
      const assertion = [ {alg:'RS256',typ:'JWT'}, {iss:googleEmail,aud:oauthUrl,iat,exp:iat+300,
        scope:'https://www.googleapis.com/auth/drive'} ].map(part=>b64url(utf8.encode(JSON.stringify(part)))).join('.');
      const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,utf8.encode(assertion));
      const response = await fetcher(oauthUrl,{method:'POST',redirect:'error',signal,
        body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion:`${assertion}.${b64url(new Uint8Array(signature))}`})});
      if (!response.ok) throw new Error('Google token exchange unavailable');
      const value = await response.json();
      if (value.token_type?.toLowerCase() !== 'bearer' || !/^[A-Za-z0-9._~-]{1,8192}$/.test(value.access_token ?? '') ||
          !Number.isFinite(value.expires_in) || value.expires_in < 300) throw new Error('Invalid Google token response');
      return value.access_token;
    }
    // The scheduler already holds a lease. Its claim shim is local to this
    // request; all subsequent operations still go through scoped SQL checks.
    const run = createOriginalReceiptRuntime({routes:activeRoutes,crypto,
      worker:scheduled ? async args => {
        if (args.p_project !== job.project_id || args.p_receipt !== job.receipt_id || args.p_owner !== job.owner_id) return null;
        if (args.p_op === 'claim') return args.p_lease === null ? job : null;
        return args.p_lease === job.lease_id ? recovery.worker(args) : null;
      } : worker,
      authorize:async (_token,projectId,receiptId) => {
        if (scheduled) return projectId === job.project_id && receiptId === job.receipt_id ? job.owner_id : null;
        const identity = await supabase('/auth/v1/user');
        if ([400,401,403].includes(identity.status)) return null;
        if (!identity.ok) throw new Error('Auth unavailable');
        const {id} = await identity.json();
        if (!uuid(id)) return null;
        const access = await supabase('/rest/v1/rpc/gi_real_can_trigger_receipt',{method:'POST',
          headers:{'content-type':'application/json'},body:JSON.stringify({p_project:projectId,p_receipt:receiptId})});
        if ([401,403].includes(access.status)) return null;
        if (!access.ok) throw new Error('Receipt authorization unavailable');
        return await access.json() === true ? id : null;
      },
      storageRead:async (bucket,path,signal) => {
        if (bucket !== 'gi-real-receipts' || !uuid(path)) throw new Error('Invalid private original reference');
        const headers = scheduled ? {'x-gi-receipt-lease':job.lease_id} : {};
        const response = await supabase(`/storage/v1/object/authenticated/gi-real-receipts/${path}`,{signal,headers});
        if (!response.ok) throw new Error('Private original unavailable');
        return readBounded(response.body,10485760);
      },
      transport:async (url,init) => {
        if (!['https://www.googleapis.com','https://sheets.googleapis.com'].includes(new URL(url).origin)) {
          throw new Error('Unexpected Google origin');
        }
        const access = await (tokenPromise ??= googleAccessToken(init.signal));
        return fetcher(url,{...init,redirect:'error',headers:{...init.headers,authorization:`Bearer ${access}`}});
      }
    });
    try {
      const outcome = await run({token,projectId:input.projectId,receiptId:input.receiptId});
      return reply(({unauthorized:403,invalid_request:400,not_configured:503,unconfirmed:502,
        retry:202,not_claimed:202,drive_stored:200,sheets_recorded:200,operator_attention:200})[outcome] ?? 502,outcome);
    } catch { return reply(502,'unconfirmed'); }
  };
  return (request, recovery) => handle(request, recovery);
}

// authorize must verify the JWT with Supabase Auth and ask the owner-check RPC
// under the same JWT. worker must use the dedicated private SQL boundary.
export function createOriginalReceiptRuntime({authorize, worker, routes, storageRead, transport,
  crypto = globalThis.crypto, now = Date.now} = {}) {
  const configured = routes instanceof Map && routes.size > 0 && crypto?.subtle &&
    [authorize, worker, storageRead, transport].every(fn => typeof fn === 'function');
  return async function run({token, projectId, receiptId} = {}) {
    if (!configured) return 'not_configured';
    if (!uuid(projectId) || !uuid(receiptId)) return 'invalid_request';
    if (typeof token !== 'string' || !token) return 'unauthorized';
    const owner = await authorize(token, projectId, receiptId);
    if (!uuid(owner)) return 'unauthorized';
    let lease = null;
    const call = (op, data = null) => worker({p_project:projectId, p_receipt:receiptId,
      p_owner:owner, p_lease:lease, p_op:op, p_data:data});
    const job = await call('claim');
    if (!job) return 'not_claimed';
    if (job.project_id !== projectId || job.receipt_id !== receiptId || job.owner_id !== owner ||
        !['non_fuel','fuel'].includes(job.kind) || !uuid(job.lease_id)) throw new Error('Invalid receipt delivery claim');
    lease = job.lease_id;
    const deadline = Date.parse(job.lease_until);
    const signal = () => {
      const remaining = Math.floor(deadline - now() - 2000);
      if (!Number.isFinite(remaining) || remaining < 1) throw new Error('Receipt lease budget exhausted');
      return AbortSignal.timeout(Math.min(remaining,10000));
    };
    const check = async () => {
      signal();
      if (await call('check') !== true) throw new Error('Receipt delivery scope changed');
      return signal();
    };
    try {
      const route = routes.get(job.route_key);
      if (route?.projectId !== projectId || route.ownerId !== owner ||
          route.registryId !== job.registry_external_id || !providerId(route.rootId) ||
          !(route.driveId === null || providerId(route.driveId))) {
        throw new Error('No approved receipt route');
      }
      const {driveId,rootId} = route;
      const monthlyFacts = job.travel_mode === 'monthly_v2' ? job.monthly : null;
      if (job.travel_mode === 'monthly_v2' && (job.kind !== 'fuel' || !monthlyFacts ||
          monthlyFacts.template !== 'fuel-monthly-a-e-v2' || monthlyFacts.driveId !== driveId ||
          monthlyFacts.rootId !== rootId || monthlyFacts.date !== job.receipt_on ||
          monthlyFacts.monthKey !== job.receipt_on?.slice(0,7))) {
        throw new Error('Monthly travel destination or snapshot changed');
      }
      signal();
      if (await call('pin',[driveId,rootId]) !== true) throw new Error('Receipt destination changed');
      // The expense UUID is unique only within a project.
      const expenseId = `${projectId}_${receiptId}`;
      const readOriginal = async () => {
        const requestSignal = await check();
        let bytes;
        if (job.storage_object !== null) {
          if (job.storage_bucket !== 'gi-real-receipts' || !uuid(job.storage_object) || job.original_base64 !== null) {
            throw new Error('Invalid private original reference');
          }
          bytes = await storageRead('gi-real-receipts',job.storage_object,requestSignal);
        } else {
          if (job.storage_bucket !== null || typeof job.original_base64 !== 'string' ||
              job.original_base64.length > 90000) throw new Error('Invalid inline original');
          bytes = Uint8Array.from(atob(job.original_base64),c=>c.charCodeAt(0));
        }
        const at = (start,signature) => signature.every((b,i)=>bytes[start+i]===b);
        const valid = bytes instanceof Uint8Array && (job.mime === 'application/pdf'
          ? at(0,[37,80,68,70,45]) && new TextDecoder().decode(bytes.slice(-1024)).trimEnd().endsWith('%%EOF')
          : job.mime === 'image/jpeg' ? at(0,[255,216,255]) && at(bytes.length-2,[255,217])
          : job.mime === 'image/png' && bytes.length>=45 && at(0,[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]) &&
            at(bytes.length-12,[0,0,0,0,73,69,78,68,174,66,96,130]));
        if (!valid) throw new Error('Invalid original format markers');
        return bytes;
      };
      const receipt = {expenseId, ownerId:owner, confirmedReceiptDate:job.receipt_on,
        mimeType:job.mime, size:job.size, sha256:job.sha256, readOriginal};
      const deps = {driveId,rootId,crypto,
        loadAuthorizedReceipt:async id => id === expenseId ? receipt : null,
        transport:async (url,init) => transport(url,{...init,signal:await check()}),
        reserveDriveId:async (key,binding,generate) => {
          await check();
          const existing = await call('reserve',{key,binding});
          if (existing) return existing;
          const id = await generate();
          await check();
          return call('reserve',{key,binding,id});
        }
      };
      if (monthlyFacts) {
        let marker;
        const {deliverMonthlyFuelReceipt} = await import('./monthly.mjs');
        await deliverMonthlyFuelReceipt({...deps,
          loadMonthlyFacts:async (o,id) => o === owner && id === expenseId ? {
            receiptDate:monthlyFacts.date,fullName:monthlyFacts.fullName,
            route:monthlyFacts.route,purpose:monthlyFacts.purpose,litres:monthlyFacts.litres
          } : null,
          monthly:async (op,data) => {
            await check();
            return call(`monthly_${op}`,data);
          },
          reserveSheetMarker:async (key,book,binding) => {
            if (key !== JSON.stringify(['fuel-receipt-monthly:v2',expenseId])) return null;
            await check();
            return marker = await call('monthly_reserve_sheet',{book,binding});
          },
          onDriveVerified:async ({driveFileId:id}) => {
            await check();
            if ((job.drive_ref !== null && job.drive_ref !== id) || await call('checkpoint_drive',{id}) !== true) {
              throw new Error('Drive checkpoint not confirmed');
            }
          }
        },expenseId);
        await check();
        return await call('monthly_finish_sheets',{id:marker.id,binding:marker.binding}) === true ? 'sheets_recorded' : 'unconfirmed';
      }
      if (job.kind === 'fuel' && job.travel_ready !== false) {
        const travel = job.travel;
        if (!uuid(job.journey_id) || !uuid(job.vehicle_id) || travel?.confirmed !== true) throw new Error('Invalid fuel snapshot');
        const shortRoute = Object.hasOwn(travel,'route');
        const hasPlace = value => typeof value === 'string' && value.trim().length > 0;
        if (shortRoute ? !hasPlace(travel.route) || travel.route.trim().length > 500 || /[\u0000-\u001f\u007f]/.test(travel.route) ||
            ['origin','destination','distance_m'].some(field => Object.hasOwn(travel,field))
          : !hasPlace(travel.origin) || !hasPlace(travel.destination)) throw new Error('Invalid fuel route');
        const metres = travel.distance_m;
        if (Object.hasOwn(travel,'distance_m') && (!Number.isInteger(metres) || metres < 1 || metres > 9999999)) {
          throw new Error('Invalid fuel distance');
        }
        const sheet = await call('fuel_target');
        if (!sheet) throw new Error('No approved fuel destination');
        const journeyId = `${projectId}_${job.journey_id}`;
        Object.assign(receipt,{journeyId, fuelLitres:job.fuel_litres});
        let marker;
        const {deliverFuelReceipt} = await import('./workspace.mjs');
        await deliverFuelReceipt({...deps,
          loadFuelJourney:async (o,j) => o === owner && j === journeyId ? {id:j, ownerId:o,
            actualDate:travel.travel_on, purpose:job.purpose, route:shortRoute ? travel.route : `${travel.origin} → ${travel.destination}`,
            // Legacy short-route records stored purpose and route in one field.
            // New intake keeps them separate; retain both in the existing Sheets cell.
            routeIncludesPurpose:shortRoute && typeof job.purpose === 'string'
              && travel.route.trim() === job.purpose.trim(),
            actualKm:metres === undefined ? null : metres/1000, vehicleId:job.vehicle_id} : null,
          loadVerifiedVehicle:async (o,id) => o === owner && id === job.vehicle_id && await check()
            ? {id,ownerId:o,verified:true} : null,
          loadPersonalSheet:async o => o === owner ? {...sheet,ownerId:o} : null,
          reserveSheetMarker:async (key,book,binding) => {
            if (key !== JSON.stringify(['fuel-journey:v1',journeyId]) || book !== sheet.spreadsheetId) return null;
            await check();
            return marker = await call('reserve_sheet',{book,binding});
          },
          onDriveVerified:async ({driveFileId:id}) => {
            await check();
            if ((job.drive_ref !== null && job.drive_ref !== id) || await call('checkpoint_drive',{id}) !== true) {
              throw new Error('Drive checkpoint not confirmed');
            }
          }
        },expenseId);
        await check();
        return await call('finish_sheets',{id:marker.id,binding:marker.binding}) === true ? 'sheets_recorded' : 'unconfirmed';
      }
      const result = await deliverReceipt(deps,expenseId);
      if (job.drive_ref !== null && job.drive_ref !== result.driveFileId) throw new Error('Drive checkpoint mismatch');
      if (await call('finish',{id:result.driveFileId}) === true) return 'drive_stored';
      return 'unconfirmed';
    } catch (error) {
      // Neither provider response bodies nor receipt contents leave this boundary.
      if (error?.code === 'MONTHLY_BUSY' && await call('defer_monthly').catch(()=>false) === true) return 'retry';
      const failure = await call('retry').catch(()=>null);
      if (failure === 'operator_attention') return failure;
      if (failure === true) return 'retry';
      return 'unconfirmed';
    }
  };
}

