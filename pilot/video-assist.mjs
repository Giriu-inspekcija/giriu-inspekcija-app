import {check,fps} from './video-plan.mjs';
import {draft} from './video-project.mjs';
import {networks} from './video-recipes.mjs';
import {speechCaptions} from './video-listen.mjs';

export function sampleTimes(duration,n){
  const fractions=duration<1?[.5]:duration<4||n>16?[.2,.75]:[.1,.5,.88];
  return fractions.map(f=>Math.floor(f*duration*1000)/1000);
}
// When the chosen shots run longer than the film, shorten them without cutting
// a sentence. Pictures matter too: a shot without speech keeps at least 3 s
// (or its whole length if shorter). Then drop the last utterance of the
// longest spoken shot. Even trimming in draft() is only the fallback.
const pictureSeconds=3;
export function fitSentences(ordered,heard,seconds){
  const shots=ordered.map((r,i)=>({...r,to:Number.isFinite(r.to)?r.to:r.duration,lines:heard[i]||[]}));
  const total=()=>shots.reduce((n,r)=>n+r.to-r.from,0);
  const spoken=r=>r.lines.filter(([a,b])=>b>r.from+.3 && a<r.to);
  for(const r of shots){
    const over=total()-seconds;
    if(over<=0)break;
    if(!spoken(r).length)r.to=Math.max(r.from+Math.min(pictureSeconds,r.to-r.from),r.to-over);
  }
  while(total()>seconds+1e-6){
    const options=shots.map((r,i)=>{
      const ends=spoken(r).map(([,b])=>b).filter(b=>b>r.from+1 && b<r.to-.05);
      return {i,end:ends.length?Math.max(...ends):null,length:r.to-r.from};
    }).filter(o=>o.end!==null).sort((x,y)=>y.length-x.length);
    if(!options.length)break;
    shots[options[0].i].to=Math.round(options[0].end*1000)/1000;
  }
  return shots.map(({lines,...r},i)=>({...r,to:r.to>=ordered[i].duration-1e-6?undefined:r.to}));
}
// Wrap the first appearance of each key phrase in *asterisks* for the renderer.
export function emphasize(captions,phrases){
  const done=new Set();
  return captions.map(([a,b,text])=>{
    let line=text;
    for(const phrase of phrases){
      if(done.has(phrase) || line.includes('*'))continue;
      const i=line.toLocaleLowerCase('lt').indexOf(phrase.toLocaleLowerCase('lt'));
      const marked=i<0?null:line.slice(0,i)+'*'+line.slice(i,i+phrase.length)+'*'+line.slice(i+phrase.length);
      if(marked && marked.length<=90){line=marked;done.add(phrase);}
    }
    return [a,b,line];
  });
}
// speech is indexed like rows: transcript lines in source time, or empty.
// Returns the sequence, clips left out (kept for pictures), cutaways and texts.
export function applyCut(rows,length,result,speech=[]) {
  check(result && typeof result.title==='string' && result.title.length<=60 &&
      Array.isArray(result.shots) && result.shots.length>=1 && result.shots.length<=rows.length,'answer');
  const seen=new Set();
  let ordered=result.shots.map(s=>{
    check(Number.isInteger(s?.clip) && s.clip>=1 && s.clip<=rows.length && !seen.has(s.clip),'answer');
    check(typeof s.caption==='string' && s.caption.length<=90,'answer');
    seen.add(s.clip);
    const row=rows[s.clip-1];
    const to=Number.isFinite(s.end) && s.end>=s.start+.2 && s.end<=row.duration+1e-8?s.end:undefined;
    const next={...row,from:s.start,to};
    delete next.skip;
    return next;
  });
  const title=result.title.trim();
  let captions=[],extended=false,dropped=[];
  const heard=result.shots.map(s=>speech[s.clip-1]||[]);
  if(heard.some(lines=>lines.length)){
    ordered=fitSentences(ordered,heard,length);
    const total=ordered.reduce((n,r)=>n+(Number.isFinite(r.to)?r.to:r.duration)-r.from,0);
    const longer=[15,30,60,90,180].find(l=>l>=total-1e-6);
    if(total>length+1e-6 && longer){length=longer;extended=true;}
    // Even 3 min is too short: leave out the last shots whole, never cut sentences.
    if(total>length+1e-6 && !longer){
      length=180;extended=true;
      let sum=total;
      while(sum>180+1e-6 && ordered.length>1){
        const last=ordered.pop();heard.pop();
        dropped.push(last);
        sum-=(Number.isFinite(last.to)?last.to:last.duration)-last.from;
      }
      // One clip longer than 3 min: stop after the last sentence that fits.
      if(sum>180+1e-6){
        const only=ordered[0],ends=heard[0].map(([,b])=>b).filter(b=>b>only.from+.5 && b<=only.from+180);
        if(ends.length)ordered[0]={...only,to:Math.max(...ends)};
      }
    }
  }
  const plan=draft(ordered,length,title);
  if(heard.some(lines=>lines.length)) captions=speechCaptions(plan.clips,heard);
  else plan.clips.forEach((c,i)=>{
    const line=result.shots[i].caption.trim();
    const a=c.start/fps,b=Math.min((c.start+c.count)/fps,a+4);
    if(line && b-a>=Math.max(.7,line.length/22))captions.push([Math.round(a*1000)/1000,Math.round(b*1000)/1000,line]);
  });
  const highlights=Array.isArray(result.highlights)?result.highlights.filter(h=>typeof h==='string' && h.length<=40):[];
  captions=emphasize(captions,highlights);
  // Clips not in the sequence stay in the project, marked skip, for pictures.
  const keep=new Set(ordered.map(r=>r.file));
  const left=rows.filter(r=>!keep.has(r.file)).map(r=>{const d=dropped.find(x=>x.file===r.file);return {...(d||r),skip:true};});
  const all=[...ordered,...left];
  // Place each cutaway on the film timeline inside its shot, never overlapping.
  const cutaways=[];
  for(const c of Array.isArray(result.cutaways)?result.cutaways:[]){
    const shot=plan.clips[c?.over-1],row=rows[c?.clip-1];
    if(!shot || !row || ![c.start,c.offset,c.length].every(Number.isFinite))continue;
    const source=all.find(r=>r.file===row.file);
    const shotStart=shot.start/fps,shotEnd=(shot.start+shot.count)/fps;
    const at=Math.round((shotStart+Math.max(0,c.offset))*fps)/fps;
    const len=Math.floor(Math.min(c.length,shotEnd-at,row.duration-c.start)*fps)/fps;
    if(len<1 || c.start<0)continue;
    if(cutaways.some(o=>at<o.at+o.length && o.at<at+len))continue;
    cutaways.push({row:source,at,from:c.start,length:len});
  }
  cutaways.sort((a,b)=>a.at-b.at);
  draft(all,length,title,captions,{cutaways});
  const posts={};
  for(const [k,n] of Object.entries(networks)){
    if(k==='youtube' && result.posts?.youtube===undefined)continue;
    check(typeof result.posts?.[k]==='string' && result.posts[k].length<=n,'answer');
    posts[k]=result.posts[k];
  }
  check(typeof result.transcript==='string' && result.transcript.length<=3600,'answer');
  return {ordered:all,title,captions,cutaways,posts,transcript:result.transcript,spoken:heard.some(l=>l.length),length,extended,dropped:dropped.length};
}
// The server accepts at most 24 000 characters and 80 lines per clip.
// Give every clip a fair share, starting around its current start point.
export function budget(speech,limit=22000){
  if(!speech)return speech;
  const total=speech.reduce((n,lines)=>n+lines.reduce((m,l)=>m+l[2].length,0),0);
  if(total<=limit && speech.every(lines=>lines.length<=80))return speech;
  const share=Math.floor(limit/Math.max(1,speech.filter(l=>l.length).length));
  return speech.map(lines=>{
    const kept=[];let used=0;
    for(const line of lines){
      if(kept.length>=80 || used+line[2].length>share)break;
      kept.push(line);used+=line[2].length;
    }
    return kept;
  });
}
async function voiceData(blob){
  if(!blob)return null;
  const type=blob.type.split(';')[0];
  check(['audio/mp4','audio/webm','audio/ogg'].includes(type) && blob.size<=2100000,'noteSize');
  const audio=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(Error('noteSize'));
    reader.readAsDataURL(blob);
  });
  return {type,audio};
}
export async function samples(rows,voice,signal,progress,speech=null){
  const {Input,BlobSource,MP4,QTFF,CanvasSink}=await import('./vendor/mediabunny-1.66.8.min.mjs');
  const shots=[];
  for(const row of rows){
    signal.throwIfAborted();
    const input=new Input({formats:[MP4,QTFF],source:new BlobSource(row.file)});
    try{
      const track=await input.getPrimaryVideoTrack();
      check(track && await track.canDecode(),'codec');
      check(!await track.hasHighDynamicRange(),'hdr');
      const first=await track.getFirstTimestamp();
      const sink=new CanvasSink(track,{width:288,height:288,fit:'contain',poolSize:1});
      const frames=[];
      for(const time of sampleTimes(row.duration,rows.length)){
        signal.throwIfAborted();
        const sample=await sink.getCanvas(first+time);
        check(sample,'codec');
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=288;
        canvas.getContext('2d').drawImage(sample.canvas,0,0);
        const image=canvas.toDataURL('image/jpeg',.68);
        canvas.width=canvas.height=1;
        check(image.startsWith('data:image/jpeg;base64,') && image.length<=130000,'codec');
        frames.push({time,image});
      }
      const said=budget(speech)?.[shots.length];
      shots.push({duration:row.duration,from:row.from,frames,...(said?.length?{speech:said}:{})});
      progress(shots.length,rows.length);
    }finally{input.dispose();}
  }
  return {shots,voice:await voiceData(voice)};
}
