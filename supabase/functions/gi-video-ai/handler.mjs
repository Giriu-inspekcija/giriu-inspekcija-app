import {createEditor,transcribePreview,transcribeFragments} from './edit.mjs';
const allowedOrigin='https://komanda.giriuinspekcija.lt';
const maxBody=6_000_000;
const headers={
  'Access-Control-Allow-Origin':allowedOrigin,
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
  'Cache-Control':'no-store','Vary':'Origin'
};
const response=(body,status=200)=>Response.json(body,{status,headers});
async function read(request){
  if(!request.body || Number(request.headers.get('content-length'))>maxBody)throw Error('size');
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let text='',size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>maxBody){await reader.cancel();throw Error('size');}
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{reader.releaseLock();}
}
export function handler({env,transport=fetch}){
  return async request=>{
    const origin=request.headers.get('origin');
    if(origin && origin!==allowedOrigin)return response({error:'origin'},403);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
    if(request.method!=='POST')return response({error:'method'},405);
    const auth=request.headers.get('authorization');
    if(!/^Bearer [\w.-]+$/.test(auth||''))return response({error:'login'},401);
    if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return response({error:'type'},415);
    // The gateway verifies the JWT. Recheck role and session using the same signed-in identity.
    try{
      const url=env('SUPABASE_URL'),apikey=env('SUPABASE_ANON_KEY');
      if(!url||!apikey)return response({error:'config'},503);
      const permission=await transport(url+'/rest/v1/rpc/gi_video_can_edit',{
        method:'POST',headers:{apikey,authorization:auth,'Content-Type':'application/json'},
        body:'{}',redirect:'error',signal:AbortSignal.timeout(7000)
      });
      if(!permission.ok||await permission.json()!==true)return response({error:'denied'},403);
    }catch{return response({error:'session'},503);}
    let input;
    try{input=await read(request);}catch(e){return response({error:'invalid'},e.message==='size'?413:400);}
    // Separate GI Video secrets: OpenAI for speech, Claude for editing decisions.
    const key=env('GI_VIDEO_OPENAI_API_KEY'),claudeKey=env('GI_VIDEO_ANTHROPIC_API_KEY');
    if(input?.check===true)return response({ready:Boolean(key||claudeKey)});
    const speech=['speech','listen'].includes(input?.operation);
    if(speech?!key:!(key||claudeKey))return response({error:'unavailable'},503);
    try{
      const edit=createEditor({key,claudeKey,transport});
      const signal=AbortSignal.any([request.signal,AbortSignal.timeout(80000)]);
      const result=input?.operation==="speech"?await transcribePreview(input,key,transport,signal)
        :input?.operation==="listen"?await transcribeFragments(input,key,transport,signal)
        :await edit(input,signal);
      return response({result});
    }catch(e){
      if(e.message==='invalid')return response({error:'invalid'},400);
      if(e.message==='limited')return response({error:'limited'},429);
      return response({error:'edit'},502);
    }
  };
}
