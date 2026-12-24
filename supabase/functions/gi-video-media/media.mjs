// Capability for a single approved master, issued by the queue consumer.
// The random 256-bit bearer ticket expires and only its digest is stored.
export function rangeFor(raw,size){
 if(!raw)return [0,size-1]
 const m=/^bytes=(\d*)-(\d*)$/.exec(raw)
 if(!m||(!m[1]&&!m[2]))return null
 const first=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
 const last=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
 return Number.isSafeInteger(first)&&Number.isSafeInteger(last)&&first<=last&&first<size?[first,last]:null
}
export async function media(request,lookup,open){
 const deny=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store'}})
 const ticket=/\/gi-video-media\/([0-9a-f]{64})\.mp4$/.exec(new URL(request.url).pathname)?.[1]
 if(!ticket||!['GET','HEAD'].includes(request.method))return deny()
 try{
  const sum=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ticket))
  const hash=Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')
  const job=await lookup(hash)
  if(!job||!['sending','scheduled','unknown'].includes(job.status)||!(Date.parse(job.expires_at)>Date.now())||
    job.gi_video_runs?.demo!==false||job.gi_video_runs?.recipe?.quality!=='full')return deny()
  const run=job.gi_video_runs
  const a=run.gi_video_assets.find(a=>a.slot==='master'&&a.drive_id&&a.sha===job.confirmed_sha)
  if(!a||!Number.isSafeInteger(a.bytes)||a.bytes<1)return deny()
  const raw=request.headers.get('range'),range=rangeFor(raw,a.bytes)
  if(!range)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+a.bytes}})
  const d=await open()
  const check=await d.meta(a.drive_id)
  if(check.trashed||check.sha256Checksum!==a.sha||Number(check.size)!==a.bytes||!check.parents?.includes(run.folder))return deny()
  const [from,to]=range
  const headers={'Cache-Control':'private, no-store','Content-Type':'video/mp4','Content-Length':String(to-from+1),
   'Accept-Ranges':'bytes','Content-Disposition':'inline; filename="GI.mp4"','X-Content-Type-Options':'nosniff',
   'X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'no-referrer'}
  if(raw)headers['Content-Range']='bytes '+from+'-'+to+'/'+a.bytes
  const body=request.method==='HEAD'?null:await d.stream(a.drive_id,from,to,a.bytes)
  return new Response(body,{status:raw?206:200,headers})
 }catch{return deny()}
}
