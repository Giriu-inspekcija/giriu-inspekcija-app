import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handler} from '../supabase/functions/gi-video-ai/handler.mjs';
import {normalize,validate,createEditor} from '../supabase/functions/gi-video-ai/edit.mjs';
import {sampleTimes,applyCut} from '../pilot/video-assist.mjs';
import {versions} from '../pilot/video-desk.mjs';
import {draft} from '../pilot/video-project.mjs';

const rows=[1,2].map(n=>({file:{name:'Test'+n+'.mov'},from:0,duration:3}));
const input={brief:'Spalvos',length:15,language:'lt',feedback:'',voice:null,shots:rows.map(()=>({
  duration:3,from:0,frames:[{time:.3,image:'data:image/jpeg;base64,/9j/AAAA'}]}))};
const answer={title:'Spalvos',shots:[{clip:2,start:0,caption:'Mėlyna'},{clip:1,start:7.5,caption:'Raudona'}],
  posts:{facebook:'Bandomos spalvos',instagram:'Spalvos',tiktok:'Kuri spalva?',story:'Spalvos'}};
const env=k=>({SUPABASE_URL:'https://test.invalid',SUPABASE_ANON_KEY:'synthetic-public',GI_VIDEO_OPENAI_API_KEY:'synthetic-private'})[k];
const make=(body=input,extra={})=>new Request('https://test.invalid/gi-video-ai',{
  method:'POST',headers:{authorization:'Bearer synthetic','content-type':'application/json',...extra},body:JSON.stringify(body)});
test('bounded sampling and checked offsets are relative to each original file',()=>{
  for(let n=1;n<=24;n++){
    const times=sampleTimes(80,n);
    assert.ok(n*times.length<=48 && times.every(t=>t>=0 && t<80));
  }
  const a=applyCut(rows,15,{...normalize(answer,validate(input)),transcript:'Blue first.'});
  assert.equal(a.ordered[0].file.name,'Test2.mov');
  assert.equal(a.ordered[1].from,0);
  assert.deepEqual(a.captions,[[0,3,'Mėlyna'],[3,6,'Raudona']]);
  assert.equal(draft(a.ordered,15,a.title,a.captions).frames,180);
  assert.deepEqual(rows.map(r=>r.file.name),['Test1.mov','Test2.mov']);
  for(const shots of [[],[answer.shots[0],answer.shots[0]],[answer.shots[0],{clip:3,start:0,caption:''}]])
    assert.throws(()=>normalize({...answer,shots},input));
});
test('reject raw media, arbitrary URLs, unknown controls, file names and unsupported notes',()=>{
  for(const change of [{file:'A.mov'},{publish:true},{model:'other'},{length:7},{brief:'a'.repeat(1601)},
    {shots:[{...input.shots[0],name:'Test1.mov'}]},{language:'other'},{shots:[]},
    {shots:[{from:0,duration:2,frames:[{time:0,image:'https://example.invalid/a.jpg'}]}]},
    {voice:{type:'video/mp4',audio:'A'.repeat(90)}}])assert.throws(()=>validate({...input,...change}));
});
test('a provider request is private, structured and cannot invoke publishing',async()=>{
  const calls=[];
  const edit=createEditor({key:'synthetic',transport:async(url,opts)=>{
    calls.push(url);
    if(url.endsWith('transcriptions')){
      assert.equal(opts.body.get('file').name,'note.m4a');
      return Response.json({text:'Blue first.'});
    }
    const data=JSON.parse(opts.body);
    assert.equal(data.store,false);assert.equal(data.text.format.strict,true);
    assert.ok(opts.body.includes('Blue first.'));
    assert.ok(!opts.body.includes('Test1.mov'));
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(answer)}]}]});
  }});
  const result=await edit({...input,voice:{type:'audio/mp4',audio:'A'.repeat(32)}});
  assert.equal(result.transcript,'Blue first.');
  assert.deepEqual(calls,['https://api.openai.com/v1/audio/transcriptions','https://api.openai.com/v1/responses']);
  assert.ok(!Object.hasOwn(result,'approved'));
});
test('refuse foreign origins, missing user, inactive roles and oversized requests',async()=>{
  let count=0;
  const edge=handler({env,transport:async url=>{
    count++;assert.ok(url.endsWith('/rest/v1/rpc/gi_video_can_edit'));return Response.json(false);
  }});
  assert.equal((await edge(make(input,{origin:'https://other.invalid'}))).status,403);
  assert.equal((await edge(make(input,{authorization:''}))).status,401);
  assert.equal(count,0);
  assert.equal((await edge(make())).status,403);
  assert.equal(count,1);
  const allow=handler({env,transport:async()=>Response.json(true)});
  assert.equal((await allow(make(input,{'content-length':'6500000'}))).status,413);
});
test('no OCR fallback, no provider call without the dedicated server secret',async()=>{
  const edge=handler({env:k=>k.startsWith('GI_VIDEO_')?undefined:env(k)||'synthetic-other',transport:async url=>{
    assert.equal(url,'https://test.invalid/rest/v1/rpc/gi_video_can_edit');
    return Response.json(true);
  }});
  assert.deepEqual(await (await edge(make({check:true}))).json(),{ready:false});
  assert.equal((await edge(make())).status,503);
});
test('a change of account invalidates pending suggestions',async()=>{
  let id='owner';
  const api=versions({functions:{invoke:async()=>{id='new';return {data:{result:answer}};}}},id,()=>id);
  await assert.rejects(api.suggest(input,new AbortController().signal),/session/);
});
test('local preview only has an explicit, optional AI bridge',()=>{
  const read=p=>readFileSync(new URL('../pilot/'+p,import.meta.url),'utf8');
  assert.match(read('video.html'),/id="assistant" hidden/);
  assert.match(read('video.html'),/id="includeVoice">/);
  assert.match(read('sw.js'),/video-assist\.mjs/);
  assert.doesNotMatch(read('video-assist.mjs'),/fetch\(|sendBeacon|\.setItem\(|indexedDB|innerHTML|\.file\.name/);
  for(const p of ['video.mjs','video-desk.mjs','video-assist.mjs'])assert.doesNotMatch(read(p),/OPENAI_API_KEY|api\.openai\.com/);
});

test('Claude decides the cut; OpenAI is the fallback and stays for speech',async()=>{
  const seen=[];
  const claude=JSON.stringify({...answer,cutaways:[],highlights:[]});
  const ok=async(url,opts)=>{
    seen.push(url);
    if(url.includes('anthropic')){
      const body=JSON.parse(opts.body);
      assert.equal(body.model,'claude-sonnet-5-5');
      assert.equal(opts.headers['x-api-key'],'claude-secret');
      assert.ok(body.messages[0].content.some(b=>b.type==='image' && b.source.media_type==='image/jpeg' && !b.source.data.startsWith('data:')));
      assert.equal(body.output_config.format.type,'json_schema');
      return Response.json({stop_reason:'end_turn',content:[{type:'text',text:claude}]});
    }
    throw Error('OpenAI should not be called');
  };
  const r=await createEditor({key:'openai-secret',claudeKey:'claude-secret',transport:ok})(input,AbortSignal.timeout(5000));
  assert.equal(r.provider,'claude');
  assert.deepEqual(seen,['https://api.anthropic.com/v1/messages']);
  const down=async url=>url.includes('anthropic')?new Response('',{status:400}):Response.json({status:'completed',output:[{content:[{type:'output_text',text:claude}]}]});
  assert.equal((await createEditor({key:'o',claudeKey:'c',transport:down})(input,AbortSignal.timeout(5000))).provider,'openai','no credits yet: OpenAI takes over');
  await assert.rejects(createEditor({claudeKey:'c',transport:down})(input,AbortSignal.timeout(5000)),/provider/);
  const onlyClaude=handler({env:k=>k==='GI_VIDEO_OPENAI_API_KEY'?undefined:k==='GI_VIDEO_ANTHROPIC_API_KEY'?'c':env(k),transport:async()=>Response.json(true)});
  assert.deepEqual(await (await onlyClaude(make({check:true}))).json(),{ready:true});
  assert.equal((await onlyClaude(make({operation:'listen',language:'lt',segments:[Buffer.alloc(16000).toString('base64')]}))).status,503,'speech needs the OpenAI key');
});
