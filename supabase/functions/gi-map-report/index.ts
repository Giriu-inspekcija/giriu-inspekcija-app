import {createClient} from 'npm:@supabase/supabase-js@2.90.1'
const root=Deno.env.get("SUPABASE_URL")!,key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const api=createClient(root,key,{auth:{persistSession:false,autoRefreshToken:false}})
const bucket='gi-map-private'
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
// Only accept bounded, browser-produced JPEGs. Remove APP/COM segments preceding the scan.
async function image(file:File){
 if(file.type!=='image/jpeg'||file.size>900000||file.size<100)throw Error('photo')
 const b=new Uint8Array(await file.arrayBuffer()),end=b.length
 if(b[0]!==255||b[1]!==216||b[end-2]!==255||b[end-1]!==217)throw Error('photo')
 let i=2,frame=false
 const parts:Uint8Array[]=[b.slice(0,2)]
 while(i+4<end&&b[i]===255){
  const t=b[i+1],len=b[i+2]*256+b[i+3]
  if(len<2||i+2+len>end)break
  if(t===192||t===194){
   const h=b[i+5]*256+b[i+6],w=b[i+7]*256+b[i+8]
   if(!w||!h||w>2048||h>2048||len<8)break
   frame=true
  }
  if(t===218&&frame){parts.push(b.slice(i));return new Blob(parts,{type:'image/jpeg'})}
  if(t<224)parts.push(b.slice(i,i+2+len))
  i+=2+len
 }
 throw Error('photo')
}
Deno.serve(async req=>{
 const origin=req.headers.get('origin')||''
 const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store','Vary':'Origin'}
 const reply=(status:number,error?:string)=>Response.json(error?{error}:{ok:true},{status,headers})
 if(!['https://giriuinspekcija.lt','https://www.giriuinspekcija.lt'].includes(origin))return new Response(null,{status:403})
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers})
 if(req.method!=='POST'||!req.headers.get('content-type')?.startsWith('multipart/form-data'))return reply(400,'format')
 if(Number(req.headers.get('content-length'))>9400000)return reply(413,'size')
 const saved:string[]=[]
 try{
  const addr=(req.headers.get('x-forwarded-for')||req.headers.get('cf-connecting-ip')||'unknown').split(',')[0].trim()
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key+'|map|'+new Date().toISOString().slice(0,13)+'|'+addr))
  const tag=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('')
  const rate=await api.rpc('gi_map_limit',{p_tag:tag})
  if(rate.error)return reply(503,'busy')
  if(!rate.data)return reply(429,'limit')
  const form=await req.formData()
  const val=(k:string)=>String(form.get(k)??'').trim()
  const id=val('id'),description=val('description'),email=val('email')||null,permit=val('permit')||null
  const latitude=Number(val('lat')),longitude=Number(val('lng'))
  const files=form.getAll('photo')
  if(!uuid.test(id)||val('website')||!description||description.length>2000||description.includes('\0')||
   !(latitude>=53&&latitude<=57&&longitude>=20&&longitude<=27)||
   (email&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))||
   (permit&&!/^\d{4,15}$/.test(permit))||files.length>10||files.some(f=>!(f instanceof File)))return reply(422,'fields')
  const photos=await Promise.all((files as File[]).map(image))
  const find=()=>api.from('gi_map_reports').select('id').eq('id',id).maybeSingle()
  const before=await find()
  if(before.error)throw Error('lookup')
  if(before.data)return reply(200)
  if(photos.length){
   const check=await api.storage.getBucket(bucket)
   if(check.error){
    const c=await api.storage.createBucket(bucket,{public:false,fileSizeLimit:900000,allowedMimeTypes:['image/jpeg']})
    if(c.error&&!(await api.storage.getBucket(bucket)).data)throw Error('bucket')
   }else if(check.data?.public)throw Error('bucket')
   const results=await Promise.allSettled(photos.map(async(photo,i)=>{
    const path=id+'/'+(i+1)+'.jpg'
    const {error}=await api.storage.from(bucket).upload(path,photo,{contentType:'image/jpeg',cacheControl:'0',upsert:false})
    if(error)throw Error('upload')
    saved.push(path)
   }))
   if(results.some(r=>r.status==='rejected'))throw Error('upload')
  }
  const {error}=await api.from('gi_map_reports').insert({id,latitude,longitude,email,permit,description,photo_count:photos.length})
  if(error)throw Error('store')
  return reply(201)
 }catch(e){
  if(saved.length){
   const {data,error}=await api.from('gi_map_reports').select('id').eq('id',saved[0].split('/')[0]).maybeSingle()
   if(data)return reply(200)
   if(!error)await api.storage.from(bucket).remove(saved)
  }
  return (e instanceof Error&&e.message==='photo')?reply(422,'photo'):reply(503,'retry')
 }
})