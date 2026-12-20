import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readPlan,bindOriginals,validateSource} from '../pilot/video-plan.mjs';
const a={file:'GI-PROXY-Test1.MOV.m4v',in:0.31,out:1.31,duration:3};
const b={file:'GI-PROXY-Test2.mp4',in:1.1,out:2.6,duration:3};
const base={version:1,format:'reel',clips:[a,b],captions:[[0.5,2,'Miško garsai']]};
const plan=opts=>readPlan(JSON.stringify({...base,...opts}));
const first={name:'Test1.MOV'},second={name:'Test2.mp4'};
test('plan binds names instead of picker order, sums frames and retains source time',()=>{
  const p=plan();
  assert.equal(p.frames,75);
  const cuts=bindOriginals(p,[second,first]);
  assert.equal(cuts[0].file,first);
  assert.equal(cuts[0].from,0.31);
  assert.equal(cuts[1].file,second);
  assert.equal(cuts[1].start,30);
});
test('refuse ambiguous, missing or proxy sources, even when extensions change',()=>{
  for(const other of ['Test1.mp4','GI-PROXY-Test2.mov','Other.mov','../Test2.mov']){
    assert.throws(()=>bindOriginals(plan(),[first,{name:other}]));
  }
  assert.throws(()=>bindOriginals(plan(),[first]));
  assert.equal(bindOriginals(plan({clips:[a,a]}),[first]).length,2);
});
test('small, HDR and time mismatched clips cannot be silently exported',()=>{
  const original={width:1080,height:1920,duration:3,hdr:false};
  const cut=plan().clips[0];
  validateSource(cut,original);
  for(const bad of [{width:540},{duration:3.2},{hdr:true},{height:720}])
    assert.throws(()=>validateSource(cut,{...original,...bad}));
});
test('reject unsupported edits, invalid or excessive durations and overlapping subtitles',()=>{
  for (const bad of [{version:0},{support:{}},{clips:[]},{clips:[{...a,in:-1}]},
    {clips:[{...a,out:4}]},{clips:[{...a,audio:'mute'}]},{clips:[{...a,in:'0'}]},
    {clips:[{...a,duration:240,out:190}]},{aspect:'3:2'},{format:'story',aspect:'1:1'},{format:'story',clips:[{...a,duration:30,out:20}]},
    {captions:[[0,1,'A'],[0.9,1.3,'B']]},{captions:[[0,4,'A']]}])
      assert.throws(()=>plan(bad));
});
test('local renderer uses pinned bundle, no remote scripts, uploads or persisted video',()=>{
  const read=p=>readFileSync(new URL('../pilot/'+p,import.meta.url),'utf8');
  assert.match(read('video.html'),/connect-src 'none'/);
  assert.doesNotMatch(read('video.html'),/<script[^>]+https?:/);
  const bundle='vendor/mediabunny-1.66.8.min.mjs';
  assert.equal(createHash('sha256').update(read(bundle)).digest('hex'),'e3792bdb58f6ea8de3d74a30b380057661a7621447a54df21090a0b3c8da8d8b');
  for(const file of ['video.mjs','video-plan.mjs','video-render.mjs']){
    assert.doesNotMatch(read(file),/fetch\(|XMLHttpRequest|sendBeacon|\.setItem\(|indexedDB|innerHTML/);
    assert.ok(read('sw.js').includes(file));
  }
});

test('link loads the test edit or a validated UTF-8 plan, never arbitrary URLs',async()=>{
  const {planFromLink}=await import('../pilot/video-plan.mjs');
  const encode=p=>'#p='+Buffer.from(JSON.stringify(p)).toString('base64url');
  assert.equal(readPlan(planFromLink('#test')).frames,120);
  assert.deepEqual(readPlan(planFromLink(encode(base))),plan());
  assert.equal(planFromLink(''),'');
  for(const hash of ['#p=bad!','#p=AAA','#https://example.org',encode({version:2}),'#p='+'a'.repeat(65000)])
    assert.throws(()=>planFromLink(hash));
});

import {batchInfo,localDay,draft,proxyPlan,estimate} from '../pilot/video-project.mjs';
function row(name, duration){
  return {file:{name,size:125000},duration,from:0,date:new Date(2026,1,1,10)};
}
test('batch date comes from media only and is uncertain for different or missing days',()=>{
  const rows=[row('A.mov',12),row('B.mov',24)];
  assert.deepEqual(batchInfo(rows),{day:'2026-02-01',certain:true,seconds:36,bytes:250000});
  rows[0].date=new Date(2026,0,31,20);
  assert.equal(batchInfo(rows).certain,false);
  assert.equal(batchInfo(rows).day,'2026-01-31');
  assert.equal(localDay(new Date(NaN)),'');
  assert.equal(batchInfo([{...rows[0],date:null}]).day,'');
});
test('local edits balance shots, preserve custom starts, and stop at selected frame budget',()=>{
  const rows=[row('A.mov',3),{...row('B.mp4',31),from:2},row('C.mov',60)];
  const p=draft(rows,15,' Rytas ');
  assert.equal(p.title,'Rytas');
  assert.equal(p.frames,450);
  assert.deepEqual(p.clips.map(c=>[c.from,c.to]),[[0,3],[2,8],[0,6]]);
  assert.equal(draft([rows[0]],30,'').frames,90);
  assert.throws(()=>draft([{...rows[0],from:4}],15,''));
  assert.throws(()=>draft(rows,120,''));
});
test('reject ambiguous selection and protect originals',()=>{
  const r=row('A.mov',2);
  for(const name of ['GI-PROXY-B.mp4','a.mp4','../B.mov','B.txt']) assert.throws(()=>batchInfo([r,row(name,1)]));
  assert.throws(()=>batchInfo(Array(25).fill(r)));
});
test('editing copies keep full source time regardless of draft edits',()=>{
  const r={...row('A.mov',120.01),from:30};
  assert.deepEqual([proxyPlan(r).clips[0].from,proxyPlan(r).clips[0].to],[0,120.01]);
  assert.equal(proxyPlan(r).frames,1801);
  assert.ok(estimate(30,'full')>estimate(30,'light') && estimate(30,'light')>estimate(30,'proxy'));
});

import {makeRecipe,readRecipe,restoreRows} from '../pilot/video-recipes.mjs';
import {versions} from '../pilot/video-desk.mjs';
const sources=()=>[{...row('Test2.mov',3),from:.5},row('Test1.mov',4)];
const recipe=()=>makeRecipe(sources(),{project:'1234feab',revision:2,brief:'Bandymas',title:'Upelis',
  day:'2026-03-19',mode:'light',length:15,posts:{instagram:'IG'},captions:[[0,2,'Pirmas tekstas']]});
test('reopen with original order, times and separate texts without copying any media or approval',()=>{
  const r=readRecipe(JSON.stringify(recipe()));
  assert.deepEqual(Object.keys(r.clips[0]).sort(),['duration','from','name','size']);
  assert.deepEqual(restoreRows(r,sources().reverse()),sources());
  assert.equal(r.posts.instagram,'IG');
  assert.deepEqual(draft(sources(),r.length,r.title,r.captions).captions,r.captions);
  assert.throws(()=>restoreRows(r,[row('Test1.mov',4)]));
  const other=sources();other[1].file.size++;
  assert.throws(()=>restoreRows(r,other));
  assert.throws(()=>restoreRows(r,[row('Test1.mov',3),row('Test2.mov',3)]));
});
test('reject unrecognised data in project imports, only known networks and valid timing',()=>{
  const r=recipe();
  for(const extra of [{approved:true},{posts:{linkedin:'no'}},{posts:{facebook:'x'.repeat(2001)}},
    {project:'../path'},{day:'2026-02-31'},{mode:'proxy'},{clips:[{...r.clips[0],file:'x'}]},
    {clips:[{...r.clips[0],from:-1}]},{clips:[{...r.clips[0],size:0}]},{captions:[[0,12,'bad']]},
    {captions:[[0,2,'first'],[1,3,'overlap']]},{brief:'a'.repeat(1601)},{revision:-1}]){
    assert.throws(()=>readRecipe(JSON.stringify({...r,...extra})));
  }
});
test('version interface limits inserts, rejects switched sessions and late responses',async()=>{
  let active='synthetic',attempts=0;
  const api=versions({from(name){
    assert.equal(name,'gi_video_versions');attempts++;
    return {insert(value){
      assert.deepEqual(value,{owner_id:'synthetic',recipe:recipe()});return this;
    },select(){return this;},single(){active='different';return Promise.resolve({data:{id:'version'}});}};
  }},'synthetic',()=>active);
  await assert.rejects(api.save(JSON.stringify(recipe())),/session/);
  await assert.rejects(api.list(0),/session/);
  await assert.rejects(api.remove('version'),/session/);
  assert.equal(attempts,1);
});
test('editor and project modules only use local resources and remain in the cached shell',()=>{
  for(const f of ['video-recipes.mjs','video-desk.mjs','video-project.mjs']){
    const js=readFileSync(new URL('../pilot/'+f,import.meta.url),'utf8');
    assert.doesNotMatch(js,/fetch\(|XMLHttpRequest|sendBeacon|\.setItem\(|indexedDB|innerHTML/);
    assert.ok(readFileSync(new URL('../pilot/sw.js',import.meta.url),'utf8').includes(f));
  }
});
