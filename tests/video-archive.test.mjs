import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {put,checksum,retrieve} from '../pilot/video-v4.mjs'
import {ready,validAsset,serve} from '../supabase/functions/gi-video-archive/handler.mjs'
import {drive,step} from '../supabase/functions/gi-video-archive/drive.mjs'
import {versions} from '../pilot/video-desk.mjs'
globalThis.sha256=createRequire(import.meta.url)('../pilot/vendor/sha256.js')
const signal=new AbortController().signal
const bytes=new Uint8Array(step+31).fill(17)
const movie=new File([bytes],'source.mov')
const sha=createHash('sha256').update(bytes).digest('hex')
const asset={slot:'source0',filename:movie.name,bytes:movie.size,sha,drive_id:'test'}
test('checksum and retry after losing a successful PUT response',async()=>{
 assert.equal(await checksum(movie),sha)
 const offsets=[]
 let pos=0
 const api=async b=>{
  if(b.op==='asset')return {next:pos}
  assert.equal(pos,b.offset)
  offsets.push(pos)
  pos+=Buffer.from(b.data,'base64').length
  if(pos===step)throw Error('network')
  return {next:pos,done:true}
 }
 const result=await put(api,'run','source0',movie,()=>{},signal)
 assert.deepEqual(offsets,[0,step])
 assert.equal(result.sha,sha)
})
test('restoration verifies both lengths and final digest',async()=>{
 const api=async b=>movie.slice(b.offset,b.offset+step)
 const run={id:'run',assets:[asset]}
 const file=await retrieve(api,run,'source0',()=>{},signal)
 assert.equal(file.name,movie.name)
 await assert.rejects(retrieve(api,{...run,assets:[{...asset,sha:'a'.repeat(64)}]},'source0',()=>{},signal),/integrity/)
 await assert.rejects(retrieve(async()=>movie,run,'source0',()=>{},signal),/integrity/)
})
test('Drive returns the committed range, checks media identity and prevents off-host transfer',async()=>{
 const a={...asset,upload_url:'https://www.googleapis.com/upload/drive/v3/files?upload_id=test'}
 const worker=drive('test',async (_url,opts)=>{
  if(opts.headers['Content-Range'].startsWith('bytes *'))return new Response(null,{status:308,headers:{Range:'bytes=0-'+(step-1)}})
  return Response.json({id:'example',size:String(movie.size),sha256Checksum:sha})
 })
 assert.equal((await worker.send(a)).next,step)
 assert.equal((await worker.send(a,step,bytes.slice(step))).drive_id,'example')
 await assert.rejects(worker.send({...a,sha:'0'.repeat(64)},step,bytes.slice(step)),/integrity/)
 await assert.rejects(worker.send({...a,upload_url:'https://example.invalid/'}),/host/)
 await assert.rejects(worker.send(a,0,new Uint8Array(9)),/size/)
})
test('handoff requires every file, full quality and a non-demo run',()=>{
 const run={recipe:{count:1,cues:1,quality:'full'},gi_video_assets:['source0','master','recipe','preview','srt'].map(slot=>({slot,drive_id:'ok'}))}
 assert.equal(ready(run),true)
 assert.equal(ready({...run,demo:true}),false)
 for(const a of run.gi_video_assets)assert.equal(ready({...run,gi_video_assets:run.gi_video_assets.filter(item=>item!==a)}),false)
 assert.equal(ready({...run,recipe:{...run.recipe,quality:'light'}}),false)
 assert.ok(validAsset(asset))
 for(const m of [{slot:'source24'},{slot:'master'},{filename:'../clip.mov'},{sha:'bad'},{bytes:0}])assert.equal(validAsset({...asset,...m}),false)
})
test('invalid origin and non-staff fail closed before any service role request',async()=>{
 const request=h=>new Request('https://example.invalid/',{method:'POST',headers:h,body:'{}'})
 const guard=k=>{assert.notEqual(k,'SUPABASE_SERVICE_ROLE_KEY');return 'demo'}
 assert.equal((await serve(request({origin:'https://example.invalid'}),guard)).status,403)
 assert.equal((await serve(request({}),guard)).status,401)
 const denied=()=>({rpc:async()=>({data:false}),auth:{getUser:async()=>({data:{}})}})
 assert.equal((await serve(request({authorization:'Bearer test'}),guard,denied)).status,403)
})
test('discard archive responses after account change',async()=>{
 let owner='a'
 const api=versions({functions:{invoke:async()=>{owner='b';return {data:{private:true}}}}},'a',()=>owner)
 await assert.rejects(api.archive({op:'list'},signal),/session/)
 await assert.rejects(api.archive({op:'list'},signal),/session/)
})
import {media,rangeFor} from '../supabase/functions/gi-video-media/media.mjs'
test('MP4 handoff supports streaming, probes and byte ranges only for the approved file',async()=>{
 const ticket='a'.repeat(64),hash=createHash('sha256').update(ticket).digest('hex')
 const job={status:'sending',expires_at:new Date(Date.now()+90000).toISOString(),confirmed_sha:sha,
  gi_video_runs:{demo:false,recipe:{quality:'full'},folder:'folder',gi_video_assets:[{...asset,slot:'master'}]}}
 const server=async()=>({meta:async()=>({parents:['folder'],size:bytes.length,sha256Checksum:sha}),
  stream:async(id,from,to)=>{assert.equal(id,asset.drive_id);return bytes.slice(from,to+1)}})
 const call=(j=job,method='GET',t=ticket)=>media(new Request('https://example.invalid/gi-video-media/'+t+'.mp4',
  {method,headers:{Range:'bytes=0-8'}}),async digest=>digest===hash?j:null,server)
 const result=await call()
 assert.equal(result.status,206)
 assert.equal((await result.arrayBuffer()).byteLength,9)
 assert.equal((await call(job,'HEAD')).body,null)
 assert.equal((await call(job,'GET','b'.repeat(64))).status,404)
 for(const change of [{confirmed_sha:'bad'},{status:'approved'},{status:'cancelled'},{expires_at:'2000-01-01'},
  {gi_video_runs:{...job.gi_video_runs,demo:true}}])assert.equal((await call({...job,...change})).status,404)
 assert.deepEqual(rangeFor('bytes=-2',9),[7,8])
 assert.equal(rangeFor('bytes=9-10',9),null)
 assert.equal(rangeFor('bytes=1-2,9-20',100),null)
})
