import test from 'node:test';
import assert from 'node:assert/strict';
import {activity,timedLines} from '../pilot/video-speech.mjs';
import {handoff} from '../pilot/video-recipes.mjs';
import {handler} from '../supabase/functions/gi-video-ai/handler.mjs';
import {transcribePreview} from '../supabase/functions/gi-video-ai/edit.mjs';

const phrase='Šiandien atvykome į mišką. Čia teka nedidelis upelis.';
const request={operation:'speech',language:'lt',pcm16:Buffer.alloc(6400,7).toString('base64')};
test('speech timestamps use the pause and stay inside the cut',()=>{
  const pcm=new Float32Array(16000*6);
  assert.throws(()=>activity(pcm),/silent/);
  pcm.fill(.8,8000,40000);pcm.fill(.5,52000,90000);
  const a=timedLines(phrase,activity(pcm),6);
  assert.equal(a.length,2);
  assert.equal(a.map(l=>l[2]).join(' '),phrase);
  assert.ok(a[0][0]>=0 && a[0][1]<3 && a[1][0]>3 && a.at(-1)[1]<=6);
  for(const n of [10,100,999,3000]){
    const lines=timedLines('Žodis '.repeat(60),Array.from({length:Math.max(n,10)},(_,i)=>i),60);
    assert.ok(lines.every(([a,b,s],i)=>a<b && b<=60 && (!i||lines[i-1][1]<=a) && s.length<=53));
  }
});
test('speech handler rejects other payloads and constructs a bounded WAV',async()=>{
  for(const changes of [{file:'A.mov'},{language:'xx'},{operation:'publish'},{pcm16:''},{pcm16:'!'.repeat(8800)},
    {pcm16:'A'.repeat(2560004)},{pcm16:Buffer.alloc(6601).toString('base64')}]){
    await assert.rejects(transcribePreview({...request,...changes},'test',()=>assert.fail()),/invalid/);
  }
  const edge=handler({env:k=>k==='SUPABASE_URL'?'https://test.invalid':'synthetic',transport:async(url,opts)=>{
    if(url.endsWith('gi_video_can_edit'))return Response.json(true);
    assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(opts.body.get('languages[]'),'lt');
    const blob=opts.body.get('file');
    assert.equal(blob.name,'preview.wav');
    const wave=Buffer.from(await blob.arrayBuffer());
    assert.equal(wave.length,6444);
    assert.equal(wave.readUInt32LE(24),16000);
    assert.equal(wave.subarray(44).toString('base64'),request.pcm16);
    return Response.json({text:phrase});
  }});
  const result=await edge(new Request('https://test.invalid/',{method:'POST',
    headers:{authorization:'Bearer test','content-type':'application/json'},body:JSON.stringify(request)}));
  assert.deepEqual(await result.json(),{result:{text:phrase}});
});
test('approved handoff contains exact render, selected copy and subtitle file only',async()=>{
  const f=new File(['synthetic'],'GI-2026-12-20-ef012345-v2.mp4',{type:'video/mp4'});
  const files=handoff(f,{facebook:'Žinutė',instagram:'',voice:'private',original:'secret',tiktok:'Klipas'},[[0,1.35,'Žodžiai']]);
  assert.equal(files[0],f);
  assert.equal(files.length,4);
  assert.equal(await files[1].text(),'Žinutė');
  assert.match(await files[3].text(),/00:00:00,000 --> 00:00:01,350\r\nŽodžiai/);
  assert.ok(files.every(file=>file.name.startsWith('GI-2026-12-20-ef012345-v2')));
});
