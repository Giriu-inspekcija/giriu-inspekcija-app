// Listen to the originals on the phone and send only short speech fragments.
// A 400 MB clip becomes a few hundred kB of 16 kHz mono speech. Silence,
// video, file names and metadata never leave the device.
import {check,fps} from './video-plan.mjs';

export const rate=16000;
const frame=320;              // 20 ms analysis window
const longest=12;             // seconds per fragment
const perRequest=50;          // seconds of audio per request (< 2 MB raw)
const perClip=240;            // listen to at most the first 4 minutes of a clip
export const limits={longest,perRequest,perClip,fragments:12};

// Voice activity on 20 ms frames. Returns [start,end] pairs in seconds.
export function utterances(pcm,sampleRate=rate){
  const step=Math.round(sampleRate*frame/rate);
  const level=[];
  for(let i=0;i<pcm.length;i+=step){
    let energy=0;
    const end=Math.min(pcm.length,i+step);
    for(let j=i;j<end;j++)energy+=pcm[j]**2;
    level.push(Math.sqrt(energy/Math.max(1,end-i)));
  }
  if(!level.length)return [];
  const sorted=[...level].sort((a,b)=>a-b);
  const floor=sorted[Math.floor(level.length*.15)];
  const threshold=Math.max(.004,Math.min(floor*3,sorted.at(-1)*.15));
  const t=i=>i*step/sampleRate;
  const raw=[];
  let open=-1;
  level.forEach((v,i)=>{
    if(v>threshold && open<0)open=i;
    if(v<=threshold && open>=0){raw.push([open,i]);open=-1;}
  });
  if(open>=0)raw.push([open,level.length]);
  // Merge short pauses, then pad so first and last syllables are not clipped.
  const merged=[];
  for(const [a,b] of raw){
    const last=merged.at(-1);
    if(last && t(a)-t(last[1])<.45)last[1]=b;
    else merged.push([a,b]);
  }
  const total=t(level.length),out=[];
  for(const [a,b] of merged){
    if(t(b)-t(a)<.3 || !syllabic(level,a,b,step/sampleRate))continue;
    let from=Math.max(0,t(a)-.15);
    const to=Math.min(total,t(b)+.2);
    // Split long speech at the quietest moment between 8 and 12 s.
    while(to-from>longest){
      const lo=Math.ceil((from+8)*sampleRate/step),hi=Math.floor((from+longest)*sampleRate/step);
      let cut=hi;
      for(let i=lo;i<=hi;i++)if(level[i]<level[cut])cut=i;
      out.push([round(from),round(t(cut))]);
      from=t(cut);
    }
    if(to-from>=.35)out.push([round(from),round(to)]);
    else if(out.length)out.at(-1)[1]=round(to);
  }
  return out;
}
const round=x=>Math.round(x*1000)/1000;
// Speech rises and falls with syllables (about 2–8 times a second). A stream,
// wind, an engine or a steady tone stays flat. Compare the level with its
// own 0.25 s average; speech moves far more around it than steady noise.
export function syllabic(level,a,b,seconds=.02){
  const span=b-a,window=Math.max(3,Math.round(.25/seconds));
  if(span<window)return true;
  let moved=0,sum=0;
  for(let i=a;i<b;i++){
    let local=0,n=0;
    for(let j=Math.max(a,i-window);j<Math.min(b,i+window);j++){local+=level[j];n++;}
    local/=n;
    moved+=Math.abs(level[i]-local);sum+=local;
  }
  return moved/sum>.18;
}

// Group fragments into small requests that can be retried one by one.
export function packs(fragments){
  const groups=[];
  let group=[],seconds=0;
  for(const f of fragments){
    const length=f.b-f.a;
    check(length>0 && length<=longest+.5,'time');
    if(group.length && (group.length>=limits.fragments || seconds+length>perRequest)){
      groups.push(group);group=[];seconds=0;
    }
    group.push(f);seconds+=length;
  }
  if(group.length)groups.push(group);
  return groups;
}

export function pcmBase64(pcm,a,b,sampleRate=rate){
  const from=Math.max(0,Math.floor(a*sampleRate)),to=Math.min(pcm.length,Math.ceil(b*sampleRate));
  const view=new DataView(new ArrayBuffer((to-from)*2));
  for(let i=from;i<to;i++)view.setInt16((i-from)*2,Math.round(32767*Math.max(-1,Math.min(1,pcm[i]))),true);
  const bytes=new Uint8Array(view.buffer);
  let raw='';
  for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(raw);
}

// Whisper-like models sometimes invent a sign-off for noise. Drop those.
const phantom=/^(ačiū(,)? (kad|už) (žiūrėjote|dėmesį)|subtitrai|thank you for watching|thanks for watching|\.+|…)[.!]?$/iu;
export function cleanText(text){
  if(typeof text!=='string')return '';
  const s=text.replace(/\s+/gu,' ').trim();
  return s.length>400 || phantom.test(s) ? '' : s;
}

function wrap(text,width=42){
  const lines=[''];
  for(const word of text.split(' ')){
    const joined=(lines.at(-1)+' '+word).trim();
    if(lines.at(-1) && joined.length>width)lines.push(word);
    else lines[lines.length-1]=joined;
  }
  return lines.filter(Boolean);
}

// Place speech that falls inside each cut on the film timeline.
// clips come from draft(): {start,count,from,to}; speech is per clip, source time.
export function speechCaptions(clips,speech){
  const out=[];
  clips.forEach((clip,i)=>{
    const filmStart=clip.start/fps,filmEnd=(clip.start+clip.count)/fps;
    const cutEnd=clip.from+clip.count/fps;
    for(const [a,b,text] of speech[i]||[]){
      if(!text)continue;
      const oa=Math.max(a,clip.from),ob=Math.min(b,cutEnd);
      if(ob-oa<.3)continue;
      const words=text.split(' ');
      const i0=Math.floor(words.length*(oa-a)/(b-a)),i1=Math.ceil(words.length*(ob-a)/(b-a));
      const part=words.slice(i0,Math.max(i0+1,i1)).join(' ');
      const lines=wrap(part),chars=lines.reduce((n,s)=>n+s.length,0);
      let at=filmStart+(oa-clip.from);
      const span=ob-oa;
      for(const line of lines){
        const length=span*line.length/chars;
        out.push([round(at),round(Math.min(filmEnd,at+length)),line]);
        at+=length;
      }
    }
  });
  // Merge lines too short to read and keep them in order without overlap.
  const merged=[];
  for(const [a,b,s] of out.sort((x,y)=>x[0]-y[0])){
    const last=merged.at(-1);
    if(last && (b-a<.8 || last[1]-last[0]<.8) && (last[2]+' '+s).length<=90 && a-last[1]<.3){
      last[1]=Math.max(last[1],b);last[2]+=' '+s;continue;
    }
    if(last && a<last[1])last[1]=a;
    if(!last || last[1]>last[0])merged.push([Math.max(a,last?.[1]??0),b,s]);
    else {merged.pop();merged.push([a,b,s]);}
  }
  return merged.filter(([a,b])=>b-a>=.25).slice(0,300);
}

// Browser only: decode one original into 16 kHz mono for listening.
export async function decode(file,duration,signal){
  const {Input,BlobSource,MP4,QTFF,AudioBufferSink}=await import('./vendor/mediabunny-1.66.8.min.mjs');
  const input=new Input({source:new BlobSource(file),formats:[MP4,QTFF]});
  try{
    const audio=await input.getPrimaryAudioTrack();
    if(!audio)return null;
    check(await audio.canDecode(),'codec');
    const seconds=Math.min(duration,perClip);
    const ctx=new OfflineAudioContext(1,Math.max(1,Math.ceil(seconds*rate)),rate);
    // Cut times count from the first video frame, so speech must too.
    const video=await input.getPrimaryVideoTrack();
    const first=video?await video.getFirstTimestamp():await audio.getFirstTimestamp();
    for await(const {buffer,timestamp} of new AudioBufferSink(audio).buffers()){
      signal.throwIfAborted();
      const at=timestamp-first;
      if(at>=seconds)break;
      const node=ctx.createBufferSource();
      node.buffer=buffer;node.connect(ctx.destination);
      node.start(Math.max(0,at),Math.max(0,-at));
    }
    return (await ctx.startRendering()).getChannelData(0);
  }finally{input.dispose();}
}

// Transcribe clip by clip, then free its audio, so only one clip is held in
// memory. Results are cached per file for this project: a dropped connection
// resumes where it stopped instead of starting over.
const memory=new Map();
const retryable=['network','limited','busy','answer'];
const fileKey=(row,language)=>[row.file.name,row.file.size,row.file.lastModified||0,row.duration.toFixed(3),language].join('|');
export function forget(){memory.clear();}
export function heard(row,language){
  const state=memory.get(fileKey(row,language));
  return state?.done?state.lines:null;
}
export async function listen(rows,language,send,signal,progress,{wait=ms=>new Promise(r=>setTimeout(r,ms)),decoder=decode}={}){
  const speech=[];
  let sent=0;
  for(const [i,row] of rows.entries()){
    signal.throwIfAborted();
    const key=fileKey(row,language);
    let state=memory.get(key);
    if(!state?.done){
      let pcm=null;
      if(!state || state.fragments.some(f=>f.text===null)){
        progress({phase:'decode',clip:i+1,clips:rows.length});
        pcm=await decoder(row.file,row.duration,signal);
      }
      if(!state){
        state={fragments:pcm?utterances(pcm).map(([a,b])=>({a,b,text:null})):[],done:false,lines:[]};
        memory.set(key,state);
      }
      for(let round=0;round<3 && state.fragments.some(f=>f.text===null);round++){
      const groups=packs(state.fragments.filter(f=>f.text===null));
      for(const [g,group] of groups.entries()){
        signal.throwIfAborted();
        const segments=group.map(f=>pcmBase64(pcm,f.a,f.b));
        const bytes=segments.reduce((n,x)=>n+x.length*3/4,0);
        progress({phase:'send',clip:i+1,clips:rows.length,done:g,total:groups.length,sent});
        let texts;
        for(let attempt=0;;attempt++){
          try{
            const answer=await send({operation:'listen',language,segments},signal);
            texts=answer?.result?.texts;
            check(Array.isArray(texts) && texts.length===group.length && texts.every(t=>t===null || typeof t==='string'),'answer');
            break;
          }catch(e){
            if(signal.aborted || attempt>=3 || !retryable.includes(e.message))throw e;
            progress({phase:'retry',clip:i+1,clips:rows.length,done:g,total:groups.length,sent});
            await wait([2000,6000,15000][attempt]);
            signal.throwIfAborted();
          }
        }
        // null means that fragment failed on the server: it is sent again.
        group.forEach((f,j)=>{if(texts[j]!==null)f.text=cleanText(texts[j]);});
        sent+=bytes;
      }
      }
      check(!state.fragments.some(f=>f.text===null),'busy');
      state.lines=state.fragments.filter(f=>f.text).map(f=>[f.a,f.b,f.text]);
      state.done=true;
      pcm=null;
    }
    speech.push(state.lines);
  }
  return {speech,sent};
}
