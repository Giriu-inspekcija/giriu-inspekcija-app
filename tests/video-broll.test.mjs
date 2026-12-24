import test from 'node:test';
import assert from 'node:assert/strict';
import {readPlan,bindOriginals} from '../pilot/video-plan.mjs';
import {draft,frameSize,estimate} from '../pilot/video-project.mjs';
import {readRecipe,makeRecipe,restoreRows,cutawaysOf,handoff} from '../pilot/video-recipes.mjs';
import {applyCut,emphasize} from '../pilot/video-assist.mjs';
import {normalize,validate} from '../supabase/functions/gi-video-ai/edit.mjs';

const A={file:{name:'Ekspertas.mov',size:10},duration:20,from:2,to:12};
const B={file:{name:'Kirtaviete.mov',size:11},duration:8,from:0,skip:true};
const C={file:{name:'Upelis.mov',size:12},duration:6,from:0};

test('a cutaway shows another clip while the speaker is heard',()=>{
  const p=draft([A,B,C],30,'',[],{cutaways:[{row:B,at:3,from:1,length:4}]});
  assert.equal(p.clips.length,2,'the picture-only clip is not in the sequence');
  assert.deepEqual(p.cutaways[0],{name:'kirtaviete',at:90,count:120,from:1,duration:8});
  const bound=bindOriginals(p,[A.file,B.file,C.file]);
  assert.equal(bound.cutaways[0].file,B.file);
  assert.throws(()=>bindOriginals(p,[A.file,C.file]),/files/,'the picture source must be selected too');
});

test('cutaways must stay inside the film and the source, never overlap',()=>{
  for(const bad of [{at:-1},{at:28},{length:.2},{from:5},{at:3.5,length:1}]){
    const list=[{row:B,at:3,from:1,length:4}];
    if(bad.at===3.5)list.push({row:C,at:3.5,from:0,length:1});
    else Object.assign(list[0],bad);
    assert.throws(()=>draft([A,B,C],30,'',[],{cutaways:list}),undefined,JSON.stringify(bad));
  }
});

test('longer films, picture shapes and smaller files for long films',()=>{
  const long={file:{name:'Ilgas.mov',size:1},duration:200,from:0};
  assert.equal(draft([long],180,'').frames,5400);
  assert.throws(()=>draft([long],45,''));
  assert.equal(readPlan(JSON.stringify({version:1,format:'reel',aspect:'16:9',clips:[{file:'A.mov',in:0,out:2,duration:3}]})).aspect,'16:9');
  assert.deepEqual([frameSize('full','16:9',30).width,frameSize('full','16:9',30).height],[1920,1080]);
  assert.deepEqual([frameSize('light','4:5',30).width,frameSize('light','4:5',30).height],[720,900]);
  assert.ok(frameSize('full','9:16',120).bitrate<frameSize('full','9:16',30).bitrate);
  assert.ok(estimate(180,'full')<235 && frameSize('full','9:16',180).bitrate===10000000,'3 min at 10 Mbps fits 235 MB');
  assert.equal(draft([C],15,'',[],{aspect:'1:1'}).aspect,'1:1','a 15 s square post is allowed');
});

test('projects keep skipped clips, cutaways and the shape',()=>{
  const fields={project:'abcdef12',revision:2,brief:'',title:'',mode:'full',day:'',length:60,captions:[[1,2,'*Svarbu* tai']],posts:{},
    aspect:'4:5',cutaways:[{row:B,at:3,from:1,length:4}]};
  const r=readRecipe(JSON.stringify(makeRecipe([A,B,C],fields)));
  assert.equal(r.aspect,'4:5');
  assert.deepEqual(r.clips[1].shows,[[3,1,4]]);
  assert.equal(r.clips[1].skip,true);
  const rows=restoreRows(r,[{...A,from:0,to:undefined},{...B,skip:undefined},C]);
  assert.equal(rows[1].skip,true);
  const cuts=cutawaysOf(r,rows);
  assert.equal(cuts[0].row,rows[1]);
  const plain=readRecipe(JSON.stringify(makeRecipe([C],{...fields,aspect:'9:16',cutaways:[],captions:[]})));
  assert.ok(!('aspect' in plain),'the default shape is not stored, so older versions stay valid');
});

test('AI: weak clips left out, pictures over speech, key phrases highlighted',()=>{
  const rows=[{file:{name:'Ekspertas.mov'},duration:20,from:0},{file:{name:'Kirtaviete.mov'},duration:8,from:0},{file:{name:'Neryskus.mov'},duration:5,from:0}];
  const speech=[[[.4,9.6,'Čia buvo daugiau nei šimto metų ąžuolai ir juos iškirto per vieną savaitę.']],[],[]];
  const result={title:'Vajų upelis',transcript:'',shots:[{clip:1,start:0,end:10,caption:''}],
    cutaways:[{clip:2,start:1,over:1,offset:4,length:4},{clip:2,start:5,over:1,offset:5,length:3},{clip:9,start:0,over:1,offset:1,length:2}],
    highlights:['šimto metų ąžuolai'],posts:{facebook:'',instagram:'',tiktok:'',story:''}};
  const cut=applyCut(rows,30,result,speech);
  assert.equal(cut.ordered.filter(r=>!r.skip).length,1);
  assert.deepEqual(cut.ordered.filter(r=>r.skip).map(r=>r.file.name),['Kirtaviete.mov','Neryskus.mov']);
  assert.equal(cut.cutaways.length,1,'overlapping and unknown cutaways are dropped');
  assert.equal(cut.cutaways[0].at,4);
  assert.equal(cut.cutaways[0].row,cut.ordered[1]);
  assert.ok(cut.captions.some(c=>c[2].includes('*šimto metų ąžuolai*')));
  const p=draft(cut.ordered,cut.length,cut.title,cut.captions,{cutaways:cut.cutaways});
  assert.equal(p.cutaways.length,1);
});

test('highlights never exceed the subtitle length and SRT has no markers',()=>{
  assert.deepEqual(emphasize([[0,1,'a'.repeat(89)]],['aaa']),[[0,1,'a'.repeat(89)]]);
  assert.deepEqual(emphasize([[0,1,'Miškas auga']],['MIŠKAS']),[[0,1,'*Miškas* auga']]);
  const movie=new File([new Uint8Array(4)],'GI-2026-12-20-abcdef12-v1.mp4',{type:'video/mp4'});
  const srt=handoff(movie,{},[[0,1.5,'*Svarbu* tai']]).find(f=>f.name.endsWith('.srt'));
  return srt.text().then(t=>assert.ok(t.includes('Svarbu tai') && !t.includes('*')));
});

test('server keeps only valid cutaways and highlights',()=>{
  const frame={time:.3,image:'data:image/jpeg;base64,/9j/AAAA'};
  const data=validate({brief:'',length:90,language:'lt',feedback:'',voice:null,
    shots:[{duration:20,from:0,frames:[frame]},{duration:8,from:0,frames:[frame]}]});
  const r=normalize({title:'T',shots:[{clip:1,start:0,end:10,caption:''}],
    cutaways:[{clip:2,start:1,over:1,offset:2,length:3},{clip:2,start:7,over:1,offset:2,length:3},{clip:3,start:0,over:1,offset:0,length:2},{clip:2,start:0,over:2,offset:0,length:2}],
    highlights:['šimtas metų','x','*bad*'],posts:{facebook:'',instagram:'',tiktok:'',story:''}},data);
  assert.deepEqual(r.cutaways,[{clip:2,start:1,over:1,offset:2,length:3}]);
  assert.deepEqual(r.highlights,['šimtas metų']);
  assert.equal(r.shots.length,1,'not every clip has to be in the sequence');
});

test('more speech than 3 min: last shots are left out whole, sentences never cut',()=>{
  const rows=Array.from({length:24},(_,i)=>({file:{name:'K'+i+'.mov'},duration:10,from:0}));
  const speech=rows.map(()=>[[.2,9.8,'Vienas vientisas sakinys apie mišką.']]);
  const result={title:'',transcript:'',shots:rows.map((_,i)=>({clip:i+1,start:0,end:10,caption:''})),cutaways:[],highlights:[],
    posts:{facebook:'',instagram:'',tiktok:'',story:''}};
  const cut=applyCut(rows,30,result,speech);
  assert.equal(cut.length,180);
  assert.ok(cut.dropped>0);
  const seq=cut.ordered.filter(r=>!r.skip);
  const p=draft(cut.ordered,180,'',cut.captions);
  assert.equal(p.frames,seq.length*294,'every kept shot ends with its sentence at 9.8 s');
  assert.equal(cut.ordered.filter(r=>r.skip).length,cut.dropped);
  assert.ok(cut.captions.every(c=>c[2]==='Vienas vientisas sakinys apie mišką.' || c[2].length<=42));
});

test('one clip longer than 3 min ends after the last sentence that fits',()=>{
  const rows=[{file:{name:'Ilgas.mov'},duration:240,from:0}];
  const speech=[Array.from({length:24},(_,i)=>[i*10+.2,i*10+9.7,'Sakinys '+i+'.'])];
  const result={title:'',transcript:'',shots:[{clip:1,start:0,end:240,caption:''}],cutaways:[],highlights:[],posts:{facebook:'',instagram:'',tiktok:'',story:''}};
  const minute=applyCut(rows,60,result,speech);
  assert.equal(minute.ordered[0].to,59.7,'a 1 min film stops after the last sentence that fits');
  const cut=applyCut(rows,180,result,speech);
  assert.equal(cut.length,180);
  assert.equal(cut.ordered[0].to,179.7);
  assert.equal(cut.captions.at(-1)[2],'Sakinys 17.');
});
