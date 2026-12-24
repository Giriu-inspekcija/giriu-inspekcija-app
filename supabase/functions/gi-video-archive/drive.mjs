// Workload identity federation. No Google private keys or tokens leave the worker.
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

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
    throw new Error('Incomplete GI federation configuration');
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
    if (identity.user?.id !== subject || !accessToken(identity.access_token)) throw new Error('Wrong GI identity');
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
    if (!accessToken(credential.accessToken)) throw new Error('Invalid GI service credential');
    return credential.accessToken;
  };
}


let cache,expires=0
export async function identity(env){
 const googleEmail=env('GI_RECEIPT_GOOGLE_EMAIL')
 if(!/^[a-z0-9._-]+@[a-z0-9.-]+\.iam\.gserviceaccount\.com$/.test(googleEmail))throw Error('config')
 if(!cache||Date.now()>expires){
  const token=configureFederation({api:env('SUPABASE_URL'),anonKey:env('SUPABASE_ANON_KEY'),googleEmail,fetcher:fetch,
    federation:Object.fromEntries(['audience','subject','email','password'].map(k=>[k,env('GI_RECEIPT_WIF_'+k.toUpperCase())]))})
  expires=Date.now()+480000
  cache=token(AbortSignal.timeout(16000)).catch(()=>{cache=null;throw Error('identity')})
 }
 return await cache
}
const base='https://www.googleapis.com'
const options='supportsAllDrives=true&fields=id,parents,size,sha256Checksum,trashed'
export const step=4*1024*1024
export function drive(token,transport=fetch){
 const api=async (url,init={})=>{
  const u=new URL(url)
  if(u.origin!==base||!(u.pathname.startsWith('/drive/v3/files')||u.pathname.startsWith('/upload/drive/v3/files')))throw Error('host')
  const r=await transport(url,{...init,redirect:'manual',signal:AbortSignal.timeout(110000),headers:{...init.headers,Authorization:'Bearer '+token}})
  if(!r.ok&&r.status!==308)throw Error('drive_'+r.status)
  return r
 }
 const meta=async id=>(await api(base+'/drive/v3/files/'+id+'?'+options)).json()
 const folder=async (parent,name)=> (await (await api(base+'/drive/v3/files?'+options,{method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({name,parents:[parent],mimeType:'application/vnd.google-apps.folder'})})).json()).id
 const start=async (parent,a)=>{
  const type=a.slot==='recipe'?'application/json':a.slot==='srt'?'text/plain':/\.mov$/i.test(a.filename)?'video/quicktime':'video/mp4'
  const r=await api(base+'/upload/drive/v3/files?uploadType=resumable&'+options,{method:'POST',
   headers:{'Content-Type':'application/json','X-Upload-Content-Length':String(a.bytes),'X-Upload-Content-Type':type},
   body:JSON.stringify({name:a.filename,mimeType:type,parents:[parent],appProperties:{giAsset:a.id}})})
  const url=r.headers.get('Location')
  if(!url||!url.startsWith(base+'/upload/drive/v3/files?'))throw Error('location')
  return url
 }
 const send=async(a,offset=0,body=null)=>{
  if(body&&(!body.byteLength||body.byteLength>step||offset+body.byteLength>a.bytes||
    (offset+body.byteLength!==a.bytes&&body.byteLength%262144)))throw Error('size')
  const range=body?offset+'-'+(offset+body.byteLength-1):'*'
  const r=await api(a.upload_url,{method:'PUT',body:body||new Uint8Array(),headers:{'Content-Range':'bytes '+range+'/'+a.bytes,'Content-Type':'application/octet-stream'}})
  if(r.status===308){
   const h=r.headers.get('Range'),match=/^bytes=0-(\d+)$/.exec(h||'')
   if(h&&!match)throw Error('range')
   const next=match?Number(match[1])+1:0
   if(next>=a.bytes)throw Error('range')
   return {next}
  }
  const done=await r.json()
  if(!done.id||Number(done.size)!==a.bytes||done.sha256Checksum!==a.sha)throw Error('integrity')
  return {next:a.bytes,drive_id:done.id}
 }
 const read=async(id,from,to)=>{
  const r=await api(base+'/drive/v3/files/'+id+'?supportsAllDrives=true&alt=media',{headers:{Range:'bytes='+from+'-'+to}})
  if(r.status!==206||!r.headers.get('content-range')?.startsWith('bytes '+from+'-'+to+'/'))throw Error('range')
  return r
 }
 const stream=async(id,from,to,size)=>{
  const all=from===0&&to===size-1
  const r=await api(base+'/drive/v3/files/'+id+'?supportsAllDrives=true&alt=media',
    all?{}:{headers:{Range:'bytes='+from+'-'+to}})
  if(all?r.status!==200:r.status!==206||r.headers.get('content-range')!=='bytes '+from+'-'+to+'/'+size)throw Error('range')
  return r.body
 }
 return {start,send,read,meta,folder,stream}
}
