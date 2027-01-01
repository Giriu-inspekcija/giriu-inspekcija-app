// Access tokens stay in Supabase. Only a scoped 60-second proof can be passed to the GI site.
const app='https://komanda.giriuinspekcija.lt'
const audience='gi-contracts:v1:https://giriuinspekcija.lt'
const director='d45cfc8e8ca86c29b8b694763a8528356ec8b058dd115f1f0791a08364ef9812'
const headers={'Access-Control-Allow-Origin':app,'Access-Control-Allow-Methods':'POST, OPTIONS',
 'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'private, no-store',Vary:'Origin'}
const json=(data,status=200)=>Response.json(data,{status,headers})
const bytes=s=>new TextEncoder().encode(s)
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('')
const allowed=(action,id)=>Number.isSafeInteger(id)&&((['list','probe'].includes(action)&&id===0)||(['open','refresh'].includes(action)&&id>0&&id<2147483648))
async function scopedKey(env){
 const material=env('SUPABASE_SERVICE_ROLE_KEY')
 if(!material||material.length<32)throw Error('configuration')
 const master=await crypto.subtle.importKey('raw',bytes(material),'HKDF',false,['deriveKey'])
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(env('SUPABASE_URL')),info:bytes(audience)},master,
   {name:'HMAC',hash:'SHA-256',length:256},false,['sign','verify'])
}
async function issue(env,action,id){
 const prefix=String(Math.floor(Date.now()/1000))+'.'+hex(crypto.getRandomValues(new Uint8Array(24)))
 const tag=await crypto.subtle.sign('HMAC',await scopedKey(env),bytes([audience,action,id,prefix].join('|')))
 return prefix+'.'+hex(tag)
}
async function verify(env,action,id,pass){
 if(typeof pass!=='string'||!/^\d{10}\.[0-9a-f]{48}\.[0-9a-f]{64}$/.test(pass))return false
 const [ts,nonce,tag]=pass.split('.'),age=Math.floor(Date.now()/1000)-Number(ts)
 if(age< -5||age>60)return false
 return crypto.subtle.verify('HMAC',await scopedKey(env),Uint8Array.from(tag.match(/../g),v=>parseInt(v,16)),bytes([audience,action,id,ts+'.'+nonce].join('|')))
}
export async function serve(req,env,transport=fetch){
 if(req.headers.get('origin')&&req.headers.get('origin')!==app)return json({error:'origin'},403)
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers})
 if(req.method!=='POST'||Number(req.headers.get('content-length'))>2048)return json({error:'request'},400)
 try{
  const {action,id,pass}=await req.json()
  if(!allowed(action,id))return json({error:'scope'},400)
  if(pass!==undefined)return json({valid:await verify(env,action,id,pass)})
  // Non-privileged handshake used to test the bridge, cannot request data or open a signing URL.
  if(action==='probe')return json({pass:await issue(env,action,id)})
  const authorization=req.headers.get('authorization')||''
  if(!/^Bearer [A-Za-z0-9_.-]{30,8192}$/.test(authorization))return json({error:'login'},401)
  const get=path=>transport(env('SUPABASE_URL')+path,{headers:{authorization,apikey:env('SUPABASE_ANON_KEY')},redirect:'error',signal:AbortSignal.timeout(6000)})
  const user=await get('/auth/v1/user')
  if(!user.ok)return json({error:'login'},401)
  const u=await user.json()
  if(!u.id||u.is_anonymous||!u.email_confirmed_at||hex(await crypto.subtle.digest('SHA-256',bytes(u.id)))!==director)return json({error:'role'},403)
  const result=await get('/rest/v1/gi_profiles?select=id,role,registration_state&id=eq.'+encodeURIComponent(u.id))
  if(!result.ok)return json({error:'profile'},403)
  const [p]=await result.json()
  if(p?.id!==u.id||p.role!=='admin'||p.registration_state!=='active')return json({error:'role'},403)
  return json({pass:await issue(env,action,id)})
 }catch{return json({error:'unavailable'},503)}
}
