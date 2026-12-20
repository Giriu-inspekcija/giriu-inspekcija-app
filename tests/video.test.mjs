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
    {clips:[{...a,duration:120,out:70}]},{format:'story',clips:[{...a,duration:30,out:20}]},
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
