// Extract only the rendered timeline, never the originals or the voice brief.
import {check} from './video-plan.mjs';
const rate=16000,step=320;
export function activity(pcm){
  const level=[];
  for(let i=0;i<pcm.length;i+=step){
    let energy=0;
    for(let j=i;j<Math.min(pcm.length,i+step);j++)energy+=pcm[j]**2;
    level.push(Math.sqrt(energy/step));
  }
  const sorted=[...level].sort((a,b)=>a-b);
  const min=Math.max(.001,Math.min(sorted[Math.floor(level.length*.15)]*2.5,sorted.at(-1)*.12));
  const indices=[];
  for(let i=0;i<level.length;i++) if(level[i]>min)indices.push(i);
  check(indices.length>=8,'silent');
  return indices;
}
export async function speechSample(file,seconds,signal){
  check(seconds>=.2 && seconds<=60,'length');
  const {Input,BlobSource,MP4,AudioBufferSink}=await import('./vendor/mediabunny-1.66.8.min.mjs');
  const input=new Input({source:new BlobSource(file),formats:[MP4]});
  try{
    const audio=await input.getPrimaryAudioTrack();
    check(audio,'silent');check(await audio.canDecode(),'codec');
    const count=Math.ceil(seconds*rate);
    const ctx=new OfflineAudioContext(1,count,rate);
    for await(const {buffer,timestamp} of new AudioBufferSink(audio).buffers()){
      signal.throwIfAborted();
      if(timestamp>=seconds)break;
      const node=ctx.createBufferSource();
      node.buffer=buffer;node.connect(ctx.destination);
      node.start(Math.max(0,timestamp),Math.max(0,-timestamp));
    }
    const pcm=(await ctx.startRendering()).getChannelData(0);
    signal.throwIfAborted();
    const timing=activity(pcm);
    const samples=new DataView(new ArrayBuffer(pcm.length*2));
    for(let i=0;i<pcm.length;i++)samples.setInt16(i*2,Math.round(32767*Math.max(-1,Math.min(1,pcm[i]))),true);
    const bytes=new Uint8Array(samples.buffer);
    let raw='';
    for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
    return {timing,pcm16:btoa(raw)};
  }finally{input.dispose();}
}
// The model returns text. Distribute phrase boundaries over active audio,
// favouring pauses. These times are estimates for review, not word timestamps.
export function timedLines(text,indices,seconds){
  check(typeof text==='string' && text.trim() && text.length<=4500 && !text.includes('\0'),'silent');
  const words=text.trim().split(/\s+/u),lines=[];
  let line='';
  for(const word of words){
    check(word.length<=60,'caption');
    if(line && (line.length+word.length>=53 || (line.length>=15 && /[.!?…]$/u.test(line)))){
      lines.push(line);line='';
    }
    line=(line+' '+word).trim();
  }
  lines.push(line);
  check(lines.length<=120 && indices.length>=lines.length && seconds>0 && seconds<=60,'caption');
  const total=lines.reduce((n,s)=>n+s.length,0);
  let length=0,from=0;
  return lines.map((s,i)=>{
    length+=s.length;
    const end=indices.length-(lines.length-i-1);
    let next=Math.min(end,Math.max(from+1,Math.round(length/total*indices.length)));
    if(i<lines.length-1){
      let gap=4;
      const radius=Math.min(22,Math.floor((next-from)*.42));
      const last=Math.min(end,next+radius);
      for(let j=Math.max(from+1,next-radius);j<=last;j++){
        const span=indices[j]-indices[j-1];
        if(span>gap){next=j;gap=span;}
      }
    }
    const a=indices[from],b=indices[next-1]+1;
    from=next;
    return [Math.max(0,(a-(i?0:4))*20)/1000,Math.min(Math.floor(seconds*1000)/1000,
      (b+(i===lines.length-1?10:Math.min(8,indices[next]-b)))*20/1000),s];
  });
}
