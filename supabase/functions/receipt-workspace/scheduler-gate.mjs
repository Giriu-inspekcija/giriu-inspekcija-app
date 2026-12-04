const proofHeader = 'x-gi-receipt-recovery';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const tokenOk = value => typeof value === 'string' && value.length < 8192 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value);
const reply = (status, code) => Response.json({status:code},{status,headers:{'cache-control':'no-store'}});

/** Authenticates a sweep-only external caller before acquiring a distinct, leased Storage identity. */
export function createSchedulerGate({handler,recovery,supabaseUrl,anonKey,schedulerUserId,proofHash,
  fetcher=globalThis.fetch,crypto=globalThis.crypto}) {
  const requestAuth = (path, headers, init = {}) => fetcher(new URL(path,supabaseUrl),{
    signal:AbortSignal.timeout(8000), ...init, headers:{apikey:anonKey,...headers},redirect:'error'
  });
  return async request => {
    const proof=request.headers.get(proofHeader);
    if(proof===null)return handler(request,recovery);
    if(request.method!=='POST'||request.headers.has('origin'))return reply(403,'unauthorized');
    if(!uuid(schedulerUserId)||!uuid(recovery?.authUserId)||schedulerUserId===recovery.authUserId||
      !hex(proofHash)||!hex(recovery.secret)||!recovery.storageEmail||!recovery.storagePassword){
      return reply(503,'not_configured');
    }
    const token=request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if(!tokenOk(token)||!hex(proof))return reply(403,'unauthorized');
    try {
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof)));
      let mismatch=0;
      for(let i=0;i<32;i++)mismatch|=digest[i]^Number.parseInt(proofHash.slice(i*2,i*2+2),16);
      if(mismatch!==0)return reply(403,'unauthorized');
      const caller=await requestAuth('/auth/v1/user',{authorization:'Bearer '+token});
      if(!caller.ok||(await caller.json()).id!==schedulerUserId)return reply(403,'unauthorized');

      // Inspect a small, single-purpose command without accepting arbitrary route IDs.
      const body=request.body?.getReader();
      if(!body)return reply(400,'invalid_request');
      let raw='',size=0;
      try {
        const decoder=new TextDecoder('utf-8',{fatal:true});
        while(true){
          const {value,done}=await body.read();
          if(done){raw+=decoder.decode();break;}
          size+=value.byteLength;
          if(size>64){await body.cancel().catch(()=>{});return reply(400,'invalid_request');}
          raw+=decoder.decode(value,{stream:true});
        }
      } catch {return reply(400,'invalid_request');}
      finally {body.releaseLock();}
      let input;
      try {input=JSON.parse(raw);}catch{return reply(400,'invalid_request');}
      if(!input||Object.keys(input).length!==1||input.sweep!==true)return reply(400,'invalid_request');

      const grant=await requestAuth('/auth/v1/token?grant_type=password',{'content-type':'application/json'},
        {method:'POST',body:JSON.stringify({email:recovery.storageEmail,password:recovery.storagePassword})});
      if(!grant.ok)return reply(503,'not_configured');
      const session=await grant.json();
      if(!tokenOk(session.access_token))return reply(503,'not_configured');
      const storageHeaders={authorization:'Bearer '+session.access_token};
      try {
        if(session.user?.id!==recovery.authUserId||session.access_token===token)return reply(403,'unauthorized');
        // In process only. The core verifies this distinct user and checks private leases.
        return await handler(new Request(request.url,{method:'POST',
          headers:{...storageHeaders,[proofHeader]:recovery.secret,'content-type':'application/json'},
          body:'{"sweep":true}'}),recovery);
      } finally {
        await requestAuth('/auth/v1/logout?scope=local',storageHeaders,{method:'POST'}).catch(()=>undefined);
      }
    } catch {return reply(502,'unconfirmed');}
  };
}
