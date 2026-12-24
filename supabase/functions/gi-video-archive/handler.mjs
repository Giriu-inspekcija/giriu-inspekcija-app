// Only the staff app may create a run. Drive references and credentials never come from the client.
import {identity,drive,step} from './drive.mjs'
const uuid=x=>typeof x==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x)
const origin='https://komanda.giriuinspekcija.lt'
const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS',
 'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Cache-Control':'private, no-store',Vary:'Origin'}
const json=(data,status=200)=>Response.json(data,{headers,status})
function requireOK(ok,code='invalid'){if(!ok)throw Error(code)}
const fields='id,title,demo,folder,created_at,recipe,gi_video_assets(slot,filename,sha,bytes,drive_id),gi_video_outbox(channel,status,result_url)'
export function validAsset(a){
 return /^(source(?:[0-9]|1[0-9]|2[0-3])|master|preview|recipe|srt)$/.test(a.slot) &&
  Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=21474836480&&/^[a-f0-9]{64}$/.test(a.sha)&&
  typeof a.filename==='string' && a.filename.length<=210 && !/[/\\\x00-\x1f]/.test(a.filename) &&
  (a.slot==='recipe'?a.bytes<=120000&&/\.json$/i.test(a.filename):a.slot==='srt'?a.bytes<=500000&&/\.srt$/i.test(a.filename):
   a.slot.startsWith('source')?/\.(mov|mp4|m4v)$/i.test(a.filename):/\.mp4$/i.test(a.filename))
}
function summary(r){
 return {id:r.id,title:r.title,demo:r.demo,folder:r.folder,created:r.created_at,
  assets:r.gi_video_assets,distribution:r.gi_video_outbox,options:r.recipe}
}
export function ready(run){
 const has=slot=>run.gi_video_assets.some(a=>a.slot===slot&&a.drive_id)
 return !run.demo && run.recipe?.quality==='full' && has('preview') && has('master') && has('recipe') &&
  (!run.recipe.cues||has('srt')) && run.recipe.count>=1 && run.recipe.count<=24 &&
  Array.from({length:run.recipe.count},(_,i)=>has('source'+i)).every(Boolean)
}
export async function serve(req,env,client){
 if(req.headers.get('origin')&&req.headers.get('origin')!==origin)return json({error:'origin'},403)
 if(req.method==='OPTIONS')return new Response(null,{headers,status:204})
 if(req.method!=='POST')return json({error:'method'},405)
 const auth=req.headers.get('authorization')||''
 if(!/^Bearer [\w.-]+$/.test(auth))return json({error:'login'},401)
 if(Number(req.headers.get('content-length'))>5800000)return json({error:'invalid'},413)
 try{
  const url=env('SUPABASE_URL'),opts={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}}
  const user=client(url,env('SUPABASE_ANON_KEY'),{...opts,global:{headers:{Authorization:auth}}})
  const [rights,account]=await Promise.all([user.rpc('gi_video_can_edit'),user.auth.getUser(auth.slice(7))])
  const owner=account.data?.user?.id
  if(rights.error||rights.data!==true||!uuid(owner)||account.error)return json({error:'denied'},403)
  const b=await req.json()
  const db=client(url,env('SUPABASE_SERVICE_ROLE_KEY'),opts)
  const query=async q=>{const {data,error}=await q;requireOK(!error,'db');return data}
  const runs=()=>db.from('gi_video_runs'),assets=()=>db.from('gi_video_assets')
  const visible=()=>runs().select(fields).or('owner_id.eq.'+owner+',demo.eq.true')
  if(b.op==='list'){
   const page=Number.isInteger(b.page)&&b.page>=0&&b.page<10000?b.page:0
   const rows=await query(visible().order('demo',{ascending:false}).order('created_at',{ascending:false}).order('title').range(page*12,page*12+11))
   const cfg=await query(db.from('gi_video_config').select('metricool_ready').single())
   return json({runs:rows.map(summary),automated:!!cfg.metricool_ready})
  }
  requireOK(uuid(b.id))
  const config=await query(db.from('gi_video_config').select('root,worker_email,metricool_ready').single())
  requireOK(config.root&&config.worker_email===env('GI_RECEIPT_GOOGLE_EMAIL'),'config')
  let run=await query(visible().eq('id',b.id).maybeSingle())
  const google=async()=>drive(await identity(env))
  if(b.op==='begin'){
   requireOK(!run?.demo && typeof b.title==='string'&&b.title.length>0&&b.title.length<=150)
   const {count,cues,quality,duration}=b.options||{}
   requireOK(Number.isInteger(count)&&count>0&&count<=24&&Number.isInteger(cues)&&cues>=0&&cues<=300&&
    Number.isFinite(duration)&&duration>=0&&['sources','light','full'].includes(quality))
   if(!run){
    await query(runs().upsert({id:b.id,title:b.title,owner_id:owner,recipe:{count,cues,quality,duration}},{onConflict:'id',ignoreDuplicates:true}))
    run=await query(visible().eq('id',b.id).single())
   }
   requireOK(!run.demo&&run.recipe.count===count&&run.recipe.quality===quality)
   if(!run.folder){
    const d=await google()
    const folder=await d.folder(config.root,run.title.replace(/[/\\\x00-\x1f]/g,'-')+' · '+run.id.slice(0,8))
    await query(runs().update({folder}).eq('id',b.id).eq('owner_id',owner).is('folder',null))
    run=await query(visible().eq('id',b.id).single())
   }
   return json(summary(run))
  }
  requireOK(run?.folder,'denied')
  if(b.op==='read'){
   const a=run.gi_video_assets.find(a=>a.slot===b.slot)
   requireOK(a?.drive_id&&Number.isSafeInteger(b.offset)&&b.offset>=0&&b.offset<a.bytes)
   const d=await google()
   if(!b.offset){
    const m=await d.meta(a.drive_id)
    requireOK(!m.trashed&&m.sha256Checksum===a.sha&&Number(m.size)===a.bytes,'integrity')
   }
   const end=Math.min(b.offset+step,a.bytes)-1
   const r=await d.read(a.drive_id,b.offset,end)
   return new Response(r.body,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Length':String(end-b.offset+1)}})
  }
  requireOK(!run.demo,'denied')
  if(b.op==='cancel'){
   requireOK(['facebook','instagram','youtube','tiktok'].includes(b.channel))
   const cancelled=await query(db.from('gi_video_outbox').update({status:'cancelled'}).eq('run_id',b.id).eq('channel',b.channel).eq('status','approved').is('claimed_at',null).select('id'))
   return json({cancelled:cancelled.length===1})
  }
  if(b.op==='approve'){
   requireOK(b.publish===true&&config.metricool_ready===true,'config')
   requireOK(/^[a-f0-9]{64}$/.test(b.sha))
   const demo=await query(assets().select('id,gi_video_runs!inner(demo)').eq('sha',b.sha).eq('gi_video_runs.demo',true).limit(1))
   requireOK(demo.length===0,'denied')
   if(b.posts?.youtube)requireOK(typeof b.youtubeTitle==='string'&&b.youtubeTitle.trim()&&b.youtubeTitle.length<=100&&typeof b.kids==='boolean')
   requireOK(ready(run)&&b.confirm===true&&b.sha===run.gi_video_assets.find(a=>a.slot==='master').sha)
   const posts=Object.entries(b.posts||{})
   requireOK(posts.length>0&&posts.every(([k,v])=>['facebook','instagram','youtube','tiktok'].includes(k)&&typeof v==='string'&&v.trim()&&v.length<=2000))
   const d=await google()
   for(const a of run.gi_video_assets.filter(a=>['master','preview'].includes(a.slot))){
    const m=await d.meta(a.drive_id)
    requireOK(!m.trashed&&m.parents?.includes(run.folder)&&m.sha256Checksum===a.sha&&Number(m.size)===a.bytes,'integrity')
   }
   const added=await query(db.from('gi_video_outbox').upsert(posts.map(([channel,caption])=>({
    channel,caption,run_id:b.id,confirmed_sha:b.sha,
    youtube_title:channel==='youtube'?b.youtubeTitle:null,made_for_kids:channel==='youtube'?b.kids:null
   })),{onConflict:'run_id,channel',ignoreDuplicates:true}).select('channel'))
   return json({approved:added.map(x=>x.channel),automated:true})
  }
  requireOK(['asset','chunk'].includes(b.op)&&validAsset(b))
  if(b.slot.startsWith('source'))requireOK(+b.slot.slice(6)<run.recipe.count)
  else requireOK(run.recipe.quality!=='sources'&&(b.slot!=='master'||run.recipe.quality==='full'))
  if(b.op==='asset'){
   await query(assets().upsert({run_id:b.id,slot:b.slot,sha:b.sha,bytes:b.bytes,filename:b.filename},{onConflict:'run_id,slot',ignoreDuplicates:true}))
  }
  const a=await query(assets().select('*').eq('run_id',b.id).eq('slot',b.slot).single())
  requireOK(a.sha===b.sha&&a.bytes===b.bytes&&a.filename===b.filename,'integrity')
  if(a.drive_id)return json({next:a.bytes,done:true})
  const d=await google()
  const finish=async id=>{
   await query(assets().update({drive_id:id,upload_url:null}).eq('id',a.id).is('drive_id',null))
   return json({next:a.bytes,done:true})
  }
  let state
  if(b.op==='asset'){
   if(!a.upload_url && a.slot.startsWith('source')){
    const [existing]=await query(assets().select('drive_id,gi_video_runs!inner(owner_id)').eq('gi_video_runs.owner_id',owner)
     .eq('sha',a.sha).eq('bytes',a.bytes).like('slot','source%').not('drive_id','is',null).limit(1))
    if(existing){
     const m=await d.meta(existing.drive_id).catch(()=>null)
     if(m&&!m.trashed&&m.sha256Checksum===a.sha)return finish(m.id)
    }
   }
   if(a.upload_url){
    try{state=await d.send(a)}
    catch(e){if(!['drive_404','drive_410'].includes(e.message))throw e}
   }
   if(!state){
    const upload_url=await d.start(run.folder,a)
    const update=assets().update({upload_url}).eq('id',a.id).is('drive_id',null)
    await query((a.upload_url?update.eq('upload_url',a.upload_url):update.is('upload_url',null)).select('id').single())
    return json({next:0})
   }
  }else{
   requireOK(a.upload_url&&Number.isSafeInteger(b.offset)&&b.offset>=0&&typeof b.data==='string'&&b.data.length<=5592408)
   const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(b.data):Uint8Array.from(atob(b.data),c=>c.charCodeAt(0))
   state=await d.send(a,b.offset,bytes)
  }
  return state.drive_id?finish(state.drive_id):json({next:state.next})
 }catch(e){
  const code=['integrity','invalid','denied','config','identity','drive_403','drive_404','drive_429','db'].includes(e.message)?e.message:'network'
  return json({error:code},({denied:403,invalid:400,integrity:409,config:503})[code]||502)
 }
}
