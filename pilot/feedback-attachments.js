/* Optional private images attached to GI feedback. No public object URLs. */
(() => {
  'use strict';
  const tr=(text,params={})=>(globalThis.giI18n||globalThis.window?.giI18n)?.t(text,params) ?? String(text).replace(/\{(\w+)\}/g,(all,key)=>Object.hasOwn(params,key)?String(params[key]):all);
  const bucketName='gi-feedback-images';
  const maxBytes=5*1024*1024;
  const types=new Set(['image/jpeg','image/png','image/webp']);
  const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const uuidPattern=new RegExp('^'+uuid+'$');
  const pathPattern=new RegExp('^'+uuid+'/'+uuid+'/image$');
  function fileType(bytes){
    if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n))return 'image/png';
    if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
    if(bytes.length>=12&&String.fromCharCode(...bytes.slice(0,4))==='RIFF'
      &&String.fromCharCode(...bytes.slice(8,12))==='WEBP')return 'image/webp';
    return null;
  }
  function validate(file){
    if(!file||typeof file.arrayBuffer!=='function'||!Number.isInteger(file.size)||file.size<1)
      throw Error(tr('Pasirinkite paveikslėlį.'));
    if(!types.has(file.type))throw Error(tr('Tinka JPG, PNG arba WebP paveikslėlis.'));
    if(file.size>maxBytes)throw Error(tr('Paveikslėlis turi būti ne didesnis kaip 5 MB.'));
  }
  async function digest(file){
    const bytes=await file.arrayBuffer();
    if(bytes.byteLength!==file.size||bytes.byteLength<1||bytes.byteLength>maxBytes)
      throw Error(tr('Nepavyko perskaityti viso paveikslėlio. Pasirinkite jį dar kartą.'));
    return {bytes,sha256:[...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes))]
      .map(x=>x.toString(16).padStart(2,'0')).join('')};
  }
  async function prepare(file){
    if(!file)return null;
    validate(file);
    const {bytes,sha256}=await digest(file);
    if(fileType(new Uint8Array(bytes))!==file.type)
      throw Error(tr('Failas neatitinka pasirinkto paveikslėlio formato. Pasirinkite JPG, PNG arba WebP.'));
    return Object.freeze({file,mime:file.type,size:file.size,sha256,
      signature:file.type+':'+file.size+':'+sha256});
  }
  function objectPath(owner,id){
    if(!uuidPattern.test(String(owner))||!uuidPattern.test(String(id)))throw Error(tr('Neteisingas pastabos priedo adresas.'));
    return owner+'/'+id+'/image';
  }
  function isPath(path){return typeof path==='string'&&pathPattern.test(path);}
  async function checkAvailability(client,{isCurrent}){
    current(isCurrent);
    let result;
    try{result=await client.from('gi_feedback').select('attachment_path').limit(0);}
    catch(_){current(isCurrent);return {available:false,reason:'unavailable'};}
    current(isCurrent);
    if(!result.error)return {available:true,reason:null};
    return {available:false,reason:['42703','PGRST204'].includes(result.error.code)?'schema_missing':'unavailable'};
  }
  function current(check){
    if(typeof check!=='function'||!check()){
      const error=Error(tr('Prisijungimas pasikeitė. Bandykite dar kartą.'));
      error.code='GI_SESSION_CHANGED';throw error;
    }
  }
  function uncertain(error){
    const status=Number(error?.statusCode??error?.status??0);
    return [0,408,409,429,500,502,503,504].includes(status)
      ||/duplicate|already exists|failed to fetch|networkerror|load failed|fetch failed|timeout/i.test(error?.message||'');
  }
  async function upload(client,{owner,id,prepared,isCurrent}){
    if(!prepared)return null;
    current(isCurrent);
    validate(prepared.file);
    if(prepared.mime!==prepared.file.type||prepared.size!==prepared.file.size
      ||!/^[0-9a-f]{64}$/.test(prepared.sha256))throw Error(tr('Paruoškite paveikslėlį dar kartą.'));
    const path=objectPath(owner,id),bucket=client.storage.from(bucketName);
    let result;
    try{
      result=await bucket.upload(path,prepared.file,{contentType:prepared.mime,cacheControl:'0',upsert:false});
    }catch(error){result={error};}
    current(isCurrent);
    if(!result.error)return path;
    if(!uncertain(result.error))throw result.error;
    // One bounded reconciliation, not another upload: a response may have been lost
    // after Storage accepted the image. Never replace an existing object.
    let prior;
    try{prior=await bucket.download(path);}catch(_){throw result.error;}
    current(isCurrent);
    if(prior.error||!prior.data||prior.data.size!==prepared.size)throw result.error;
    const checked=await digest(prior.data);
    current(isCurrent);
    if(checked.sha256!==prepared.sha256||fileType(new Uint8Array(checked.bytes))!==prepared.mime)
      throw Error(tr('Prie šios pastabos jau yra kitas paveikslėlis. Jis nepakeistas.'));
    return path;
  }
  async function signedUrl(client,path,{isCurrent}){
    if(!isPath(path))throw Error(tr('Neteisingas pastabos priedo adresas.'));
    current(isCurrent);
    const result=await client.storage.from(bucketName).createSignedUrl(path,120);
    current(isCurrent);
    if(result.error)throw result.error;
    const url=result.data?.signedUrl;
    let parsed;
    try{parsed=new URL(url);}catch(_){throw Error(tr('Nepavyko atidaryti paveikslėlio.'));}
    if(parsed.protocol!=='https:'&&!(parsed.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(parsed.hostname)))
      throw Error(tr('Nepavyko atidaryti paveikslėlio.'));
    return url;
  }
  const api={bucketName,maxBytes,prepare,objectPath,isPath,checkAvailability,upload,signedUrl};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else window.giFeedbackAttachments=api;
})();
