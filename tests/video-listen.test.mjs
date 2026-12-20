import test from 'node:test';
import assert from 'node:assert/strict';
import {utterances,packs,pcmBase64,cleanText,speechCaptions,rate,limits,listen,heard,forget} from '../pilot/video-listen.mjs';
import {failure} from '../pilot/video-desk.mjs';
import {draft} from '../pilot/video-project.mjs';
import {readRecipe,makeRecipe,restoreRows} from '../pilot/video-recipes.mjs';
import {applyCut,fitSentences,budget} from '../pilot/video-assist.mjs';
import {validate,normalize,transcribeFragments} from '../supabase/functions/gi-video-ai/edit.mjs';
import {handler} from '../supabase/functions/gi-video-ai/handler.mjs';
import {readPlan} from '../pilot/video-plan.mjs';

// Synthetic audio: quiet noise with tone bursts where "speech" happens.
function audio(seconds,bursts){
  const pcm=new Float32Array(Math.round(seconds*rate));
  let seed=7;
  for(let i=0;i<pcm.length;i++){seed=(seed*16807)%2147483647;pcm[i]=(seed/2147483647-.5)*.002;}
  // Syllables: a voiced tone that rises and falls about 4 times a second.
  for(const [a,b] of bursts)for(let i=Math.floor(a*rate);i<Math.floor(b*rate);i++)
    pcm[i]+=.3*Math.abs(Math.sin(Math.PI*4*i/rate))*Math.sin(i/5);
  return pcm;
}

test('only speech is kept: silence is dropped, short pauses merge, long speech splits',()=>{
  const u=utterances(audio(30,[[1,3],[3.2,5],[9,9.1],[12,28.5]]));
  assert.ok(Math.abs(u[0][0]-.85)<.05 && Math.abs(u[0][1]-5.2)<.05,'pause under .45 s merges');
  assert.ok(!u.some(([a,b])=>a>8.5 && b<9.5),'a 0.1 s click is ignored');
  for(const [a,b] of u){assert.ok(b-a<=limits.longest+1e-6 && b-a>=.35);}
  const spoken=u.reduce((n,[a,b])=>n+b-a,0);
  assert.ok(spoken<22,'silence is not sent: '+spoken);
  assert.deepEqual(utterances(audio(5,[])),[],'no speech, nothing to send');
  const steady=new Float32Array(10*rate);
  for(let i=0;i<steady.length;i++)steady[i]=.3*Math.sin(i/5)+(i%7)*.0003;
  assert.deepEqual(utterances(steady),[],'a steady tone, stream or engine is not speech');
});

test('requests stay small and can be retried one by one',()=>{
  const fragments=Array.from({length:30},(_,i)=>({a:i*12,b:i*12+11}));
  const groups=packs(fragments);
  assert.equal(groups.flat().length,30);
  for(const g of groups){
    assert.ok(g.length<=limits.fragments && g.reduce((n,f)=>n+f.b-f.a,0)<=limits.perRequest);
    const raw=g.reduce((n,f)=>n+(f.b-f.a)*rate*2,0);
    assert.ok(raw<=1_632_000);
  }
  assert.throws(()=>packs([{a:0,b:20}]));
  const b64=pcmBase64(new Float32Array(rate).fill(.5),0,.5);
  assert.equal(Buffer.from(b64,'base64').length,rate);
});

test('hallucinated sign-offs are removed, real words stay',()=>{
  assert.equal(cleanText('Ačiū, kad žiūrėjote!'),'');
  assert.equal(cleanText('Thanks for watching.'),'');
  assert.equal(cleanText('  Šis  ąžuolas auga\nšimtą metų. '),'Šis ąžuolas auga šimtą metų.');
  assert.equal(cleanText(null),'');
});

test('cut end points keep whole sentences and survive save and restore',()=>{
  const rows=[{file:{name:'A.mov',size:10},duration:20,from:2,to:6},{file:{name:'B.mov',size:11},duration:8,from:0}];
  const p=draft(rows,30,'');
  assert.equal(p.clips[0].count,120,'A stops at 6 s');
  assert.equal(p.clips[1].count,240,'B gets the rest of its length');
  for(const bad of [{to:2.1},{to:21},{to:'6'}])assert.throws(()=>draft([{...rows[0],...bad}],30,''));
  const fields={project:'abcdef12',revision:1,brief:'',title:'',mode:'full',day:'',length:30,captions:[],posts:{}};
  const r=readRecipe(JSON.stringify(makeRecipe(rows,fields)));
  assert.equal(r.clips[0].to,6);
  assert.equal(r.clips[1].to,undefined);
  const back=restoreRows(r,rows.map(x=>({...x,from:0,to:undefined})));
  assert.equal(back[0].to,6);
  assert.equal(back[1].to,undefined);
});

test('speech becomes readable subtitles on the film timeline, only inside the cut',()=>{
  const rows=[{file:{name:'A.mov'},duration:20,from:4,to:10},{file:{name:'B.mov'},duration:5,from:0}];
  const p=draft(rows,15,'');
  const speech=[[[1,3,'Prieš kirtimą.'],[4.2,9.8,'Šis miškas auga daugiau nei šimtą metų ir čia peri juodieji gandrai.']],
    [[.5,2.5,'Ką galime padaryti?']]];
  const lines=speechCaptions(p.clips,speech);
  assert.ok(!lines.some(l=>l[2].includes('Prieš')),'speech outside the cut is not shown');
  assert.ok(lines.every(([a,b,s])=>b>a && s.length<=90));
  for(let i=1;i<lines.length;i++)assert.ok(lines[i][0]>=lines[i-1][1]-1e-9,'no overlap');
  const last=lines.at(-1);
  assert.equal(last[2],'Ką galime padaryti?');
  assert.ok(Math.abs(last[0]-6.5)<.01,'second clip starts at 6 s, speech .5 s later');
  readPlan(JSON.stringify({version:1,format:'reel',clips:p.clips.map(c=>({file:c.name+'.mov',in:c.from,out:c.to,duration:c.duration})),captions:lines}));
});

test('AI cut with speech: end points and subtitles from what was said',()=>{
  const rows=[{file:{name:'A.mov'},duration:20,from:0},{file:{name:'B.mov'},duration:6,from:0}];
  const result={title:'Vajų upelis',transcript:'',shots:[{clip:2,start:0,end:4,caption:''},{clip:1,start:4,end:10,caption:''}],
    posts:{facebook:'a',instagram:'b',tiktok:'c',story:'d'}};
  const cut=applyCut(rows,15,result,[[[4.2,9.8,'Šis miškas auga šimtą metų.']],[[.5,3.5,'Čia planuojamas kirtimas.']]]);
  assert.equal(cut.ordered[0].file.name,'B.mov');
  assert.equal(cut.ordered[0].to,4);
  assert.ok(cut.spoken && cut.captions[0][2].startsWith('Čia'));
  const noSpeech=applyCut(rows,15,{...result,shots:result.shots.map(s=>({...s,caption:'Užrašas'}))});
  assert.ok(!noSpeech.spoken && noSpeech.captions.every(c=>c[2]==='Užrašas'));
});

const frame={time:.3,image:'data:image/jpeg;base64,/9j/AAAA'};
const base={brief:'',length:30,language:'lt',feedback:'',voice:null,shots:[{duration:20,from:0,frames:[frame]}]};
test('server accepts bounded transcripts and clamps end points to the source',()=>{
  validate({...base,shots:[{...base.shots[0],speech:[[1,3,'Labas']]}]});
  for(const speech of [[[3,1,'x']],[[0,30,'x']],[[0,1,'']],[[0,1,'a'.repeat(401)]],'x',Array(81).fill([0,1,'a'])])
    assert.throws(()=>validate({...base,shots:[{...base.shots[0],speech}]}));
  const answer={title:'T',shots:[{clip:1,start:2,end:8.04,caption:''}],posts:{facebook:'',instagram:'',tiktok:'',story:''}};
  assert.equal(normalize(answer,base).shots[0].end,8);
  assert.equal(normalize({...answer,shots:[{clip:1,start:2,end:50,caption:''}]},base).shots[0].end,20);
  assert.equal(normalize({...answer,shots:[{clip:1,start:2,end:2.1,caption:''}]},base).shots[0].end,20);
});

test('listen: fragments are size checked and sent as WAV, nothing else',async()=>{
  const seg=n=>Buffer.alloc(n).toString('base64');
  const calls=[];
  const transport=async(url,opts)=>{
    calls.push({url,file:opts.body.get('file'),model:opts.body.get('model'),lang:opts.body.getAll('languages[]')});
    return Response.json({text:'Tekstas '+calls.length});
  };
  const r=await transcribeFragments({operation:'listen',language:'lt',segments:[seg(16000),seg(32000)]},'k',transport,AbortSignal.timeout(5000));
  assert.equal(r.texts.length,2);
  assert.ok(calls.every(c=>c.url==='https://api.openai.com/v1/audio/transcriptions' && c.file.type==='audio/wav' && c.lang[0]==='lt'));
  assert.equal(calls[0].file.size,16044);
  for(const bad of [{segments:[]},{segments:Array(13).fill(seg(16000))},{segments:[seg(100)]},{segments:[seg(403202)]},
    {segments:Array(5).fill(seg(400000))},{language:'de'},{model:'x'},{segments:['%%%%']}])
    await assert.rejects(transcribeFragments({operation:'listen',language:'lt',segments:[seg(16000)],...bad},'k',transport,AbortSignal.timeout(5000)));
});

test('handler routes listen requests after the staff check',async()=>{
  const env=k=>({SUPABASE_URL:'https://test.invalid',SUPABASE_ANON_KEY:'pub',GI_VIDEO_OPENAI_API_KEY:'secret'})[k];
  const seen=[];
  const transport=async url=>{seen.push(url);return url.includes('gi_video_can_edit')?Response.json(true):Response.json({text:'Labas'});};
  const body={operation:'listen',language:'lt',segments:[Buffer.alloc(16000).toString('base64')]};
  const res=await handler({env,transport})(new Request('https://test.invalid/gi-video-ai',{method:'POST',
    headers:{authorization:'Bearer synthetic','content-type':'application/json'},body:JSON.stringify(body)}));
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).result.texts,['Labas']);
  assert.ok(seen[0].endsWith('/rest/v1/rpc/gi_video_can_edit'));
});

test('a dropped connection is retried, finished fragments are not sent again',async()=>{
  forget();
  const row={file:{name:'A.mov',size:5,lastModified:1},duration:30,from:0};
  const decoder=async()=>audio(30,[[1,4],[6,9],[12,16]]);
  let calls=0,fail=2;
  const send=async body=>{
    calls++;
    if(fail-->0)throw Error('network');
    return {result:{texts:body.segments.map(()=>'Žodis')}};
  };
  const waits=[];
  const r=await listen([row],'lt',send,new AbortController().signal,()=>{},{decoder,wait:async ms=>waits.push(ms)});
  assert.equal(calls,3);
  assert.deepEqual(waits,[2000,6000]);
  assert.equal(r.speech[0].length,3);
  assert.ok(r.sent<400000,'about 11 s of speech, not the 30 s clip (960 kB): '+r.sent);
  assert.deepEqual(heard(row,'lt'),r.speech[0]);
  const again=await listen([row],'lt',async()=>{throw Error('should not send')},new AbortController().signal,()=>{},{decoder});
  assert.deepEqual(again.speech,r.speech);
  for(const code of ['denied','unavailable','invalid']){
    forget();
    await assert.rejects(listen([row],'lt',async()=>{throw Error(code)},new AbortController().signal,()=>{},{decoder,wait:async()=>assert.fail('no retry')}),new RegExp(code));
  }
  forget();
  assert.equal(heard(row,'lt'),null,'a new project forgets old transcripts');
});

test('server errors are classified for retrying',async()=>{
  const http=(status,body)=>({name:'FunctionsHttpError',context:new Response(JSON.stringify(body),{status})});
  assert.equal(await failure({name:'FunctionsFetchError'}),'network');
  assert.equal(await failure({name:'FunctionsRelayError'}),'network');
  assert.equal(await failure(http(429,{error:'limited'})),'limited');
  assert.equal(await failure(http(502,{error:'edit'})),'busy');
  assert.equal(await failure(http(503,{error:'session'})),'busy');
  assert.equal(await failure(http(503,{error:'unavailable'})),'unavailable');
  assert.equal(await failure(http(403,{error:'denied'})),'denied');
  assert.equal(await failure(http(413,{error:'invalid'})),'invalid');
  assert.equal(await failure(new Error('x')),'unavailable');
});

test('a long AI selection is shortened at a pause, never mid-sentence',()=>{
  const rows=[{file:{name:'A.mov'},duration:30,from:0,to:10},{file:{name:'B.mov'},duration:30,from:0,to:10},
    {file:{name:'C.mov'},duration:8,from:0}];
  const heardLines=[[[.5,4.2,'Pirmas sakinys.'],[4.8,9.6,'Antras sakinys.']],[[.3,5.1,'Trečias.'],[5.5,9.9,'Ketvirtas.']],[]];
  const fit=fitSentences(rows,heardLines,15);
  assert.equal(fit[2].to,3,'a picture without speech keeps at least 3 s');
  assert.equal(fit[0].to,4.2);
  assert.equal(fit[1].to,5.1,'the last utterance is dropped whole when it does not fit');
  const p=draft(fit,15,'');
  assert.ok(p.frames<=450);
  const caps=speechCaptions(p.clips,heardLines);
  assert.ok(caps.some(c=>c[2]==='Pirmas sakinys.') && !caps.some(c=>c[2].includes('Antras')),'kept sentences are whole');
  assert.ok(caps.some(c=>c[2]==='Trečias.') && !caps.some(c=>c[2].includes('Ketvirtas')));
});

test('a sentence that does not fit lengthens the film instead of being cut',()=>{
  const rows=[{file:{name:'A.mov'},duration:12,from:0},{file:{name:'B.mov'},duration:12,from:0}];
  const result={title:'',transcript:'',shots:[{clip:1,start:0,end:10,caption:''},{clip:2,start:0,end:10,caption:''}],
    posts:{facebook:'',instagram:'',tiktok:'',story:''}};
  const cut=applyCut(rows,15,result,[[[.2,9.8,'Vienas ilgas sakinys apie mišką.']],[[.2,9.8,'Antras ilgas sakinys.']]]);
  assert.ok(cut.extended);
  assert.equal(cut.length,30);
  assert.equal(draft(cut.ordered,cut.length,'').frames,588,'both sentences end with the speech at 9.8 s');
  assert.deepEqual(cut.captions.map(c=>c[2]).join(' '),'Vienas ilgas sakinys apie mišką. Antras ilgas sakinys.');
  const silent=applyCut(rows,15,result);
  assert.ok(!silent.extended && silent.length===15,'without speech the chosen length is kept');
});

test('long transcripts are shared fairly within the server limit',()=>{
  const many=Array.from({length:5},()=>Array.from({length:120},(_,i)=>[i,i+.9,'ž'.repeat(60)]));
  const kept=budget(many);
  const chars=kept.flat().reduce((n,l)=>n+l[2].length,0);
  assert.ok(chars<=22000 && kept.every(l=>l.length<=80 && l.length>0));
  validate({...base,shots:kept.map(lines=>({duration:200,from:0,frames:[frame],speech:lines}))});
  const small=[[[0,1,'Labas']]];
  assert.equal(budget(small),small);
});

test('partial server success keeps good fragments and retries only failed ones',async()=>{
  let n=0;
  const transport=async()=>{n++;return n===2?new Response('',{status:429}):Response.json({text:'Gerai '+n});};
  const seg=Buffer.alloc(16000).toString('base64');
  const r=await transcribeFragments({operation:'listen',language:'lt',segments:[seg,seg,seg]},'k',transport,AbortSignal.timeout(5000));
  assert.equal(r.texts.filter(t=>t===null).length,1);
  await assert.rejects(transcribeFragments({operation:'listen',language:'lt',segments:[seg]},'k',async()=>new Response('',{status:429}),AbortSignal.timeout(5000)),/limited/);
  forget();
  const row={file:{name:'P.mov',size:9,lastModified:2},duration:20,from:0};
  const sentCounts=[];
  let first=true;
  const send=async body=>{
    sentCounts.push(body.segments.length);
    const texts=body.segments.map((_,i)=>first && i===0?null:'Tekstas');
    first=false;
    return {result:{texts}};
  };
  const out=await listen([row],'lt',send,new AbortController().signal,()=>{},{decoder:async()=>audio(20,[[1,4],[6,9],[12,15]])});
  assert.deepEqual(sentCounts,[3,1],'only the failed fragment is sent again');
  assert.equal(out.speech[0].length,3);
});
