import {frameSize} from './video-project.mjs';
import {check, validateSource} from './video-plan.mjs';
import {Input, MP4, QTFF, BlobSource, Output, Mp4OutputFormat, BufferTarget,
  CanvasSink, CanvasSource, EncodedPacketSink, EncodedAudioPacketSource, canEncodeVideo}
  from './vendor/mediabunny-1.66.8.min.mjs';

export async function scan(file) {
  const input=new Input({formats:[MP4,QTFF],source:new BlobSource(file)});
  try {
    const {date,creationTime}=await input.getMetadataTags();
    const track=await input.getPrimaryVideoTrack();
    check(track,'codec');
    return {file,date:date??creationTime,from:0,
      duration:await track.computeDuration()-await track.getFirstTimestamp(),
      width:await track.getDisplayWidth(),height:await track.getDisplayHeight()};
  } finally { input.dispose(); }
}
function audioKey(config) {
  if (!config) return 'silent';
  const desc = config.description;
  const bytes = ArrayBuffer.isView(desc) ? new Uint8Array(desc.buffer,desc.byteOffset,desc.byteLength) : new Uint8Array(desc);
  return JSON.stringify([config.codec,config.numberOfChannels,config.sampleRate,Array.from(bytes)]);
}
async function inspect(input) {
  const track = await input.getPrimaryVideoTrack();
  check(track && await track.canDecode(), 'codec');
  const first = await track.getFirstTimestamp();
  const audio = await input.getPrimaryAudioTrack();
  const config = await audio?.getDecoderConfig();
  const audioCodec = await audio?.getCodec();
  const color = await track.getColorSpace();
  return {track, first, audio, config, audioCodec, width:await track.getDisplayWidth(),height:await track.getDisplayHeight(),
    duration:await track.computeDuration()-first,
    hdr:await track.hasHighDynamicRange() || ['smpte2084','arib-std-b67'].includes(color.transfer)};
}
// Text is laid out for the picture's shorter side so every shape reads the same.
// *Words between asterisks* are highlighted.
export function runs(line){
  const out=[];
  line.split('*').forEach((part,i)=>{for(const word of part.split(' '))if(word)out.push({word,strong:i%2===1});});
  return out;
}
function label(ctx, line, y, title, W, H) {
  const k = Math.min(W,H)/1080, max = W*(W>H?.62:.763);
  ctx.font = 'bold '+Math.round((title ? 68 : 57)*k)+'px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const space = ctx.measureText(' ').width, lines = [[]];
  const width = l => l.reduce((n,w)=>n+ctx.measureText(w.word).width,0)+space*Math.max(0,l.length-1);
  for (const w of runs(line)) {
    const last = lines.at(-1);
    if (last.length && width([...last,w]) > max) lines.push([w]);
    else last.push(w);
  }
  check(lines.length <= 4 && lines.every(l => width(l) < W*.95),'caption');
  let at = y - (lines.length-1)*44*k;
  for (const l of lines) {
    const w = width(l);
    ctx.fillStyle = 'rgba(7,22,18,.83)';
    ctx.fillRect(W/2-w/2-21*k,at-43*k,w+42*k,86*k);
    let x = W/2-w/2;
    for (const part of l) {
      ctx.fillStyle = title || part.strong ? '#ffeaab' : '#fff';
      ctx.fillText(part.word,x,at);
      x += ctx.measureText(part.word).width+space;
    }
    at += 88*k;
  }
}
// Copy complete AAC packets only. Never include conversation from outside a selected cut.
// Keep the original timestamps relative to each cut to avoid cumulative sync drift.
async function addSound(source, clip, info, signal, fps) {
  const sink = new EncodedPacketSink(info.audio);
  const start = info.first+clip.from, end = info.first+clip.to;
  const first = await sink.getPacket(start) ?? await sink.getFirstPacket();
  check(first,'audio');
  let count = 0, last = start;
  for await (const packet of sink.packets(first)) {
    signal.throwIfAborted();
    if (packet.timestamp >= end) break;
    if (packet.timestamp < start || packet.timestamp+packet.duration > end) continue;
    check(packet.timestamp-last < 0.10, 'audio');
    const timestamp = clip.start/fps+(packet.timestamp-start);
    await source.add(packet.clone({timestamp}),count++ ? undefined : {decoderConfig:info.config});
    last = packet.timestamp+packet.duration;
  }
  check(count && end-last < 0.10,'audio');
}
export async function render(plan, clips, signal, progress, mode='full') {
  const proxy=mode==='proxy';
  let {width,height,bitrate,fps}=frameSize(mode,plan.aspect,plan.frames/30);
  const cutaways=clips.cutaways||[];
  if(proxy && clips[0].width>clips[0].height) [width,height]=[height,width];
  check(globalThis.VideoEncoder && globalThis.VideoDecoder &&
    await canEncodeVideo('avc',{width,height,bitrate}),'codec');
  const inputs = new Map(), canvas = document.createElement('canvas');
  canvas.width=width;
  canvas.height=height;
  const ctx=canvas.getContext('2d',{alpha:false});
  check(ctx,'codec');
  let output;
  try {
    let audioFormat;
    const open = async file => {
      if (!inputs.has(file)) {
        const input = new Input({formats:[MP4,QTFF],source:new BlobSource(file)});
        inputs.set(file,{input});
        inputs.get(file).info = await inspect(input, false);
      }
      return inputs.get(file).info;
    };
    const verify = (clip,info) => {
      if (mode==='full') validateSource({...clip,to:clip.to??clip.from+clip.count/fps},info);
      else {
        check(!info.hdr,'hdr');
        check(Math.abs(clip.duration-info.duration)<=0.15 && (clip.to??clip.from+clip.count/fps)<=info.duration+0.035,'duration');
        if(!proxy) check(Math.min(info.width,info.height)>=720 && Math.max(info.width,info.height)>=1280,'small');
      }
    };
    for (const clip of clips) {
      signal.throwIfAborted();
      const info = await open(clip.file);
      verify(clip,info);
      // Only clips heard in the film need matching sound. Cutaways lend their picture.
      check(!info.audio || (info.config && info.audioCodec === 'aac'),'audio');
      audioFormat ??= audioKey(info.config);
      check(audioFormat === audioKey(info.config),'audio');
    }
    for (const cut of cutaways) {
      signal.throwIfAborted();
      verify(cut, await open(cut.file));
    }
    output = new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
    const video = new CanvasSource(canvas,{codec:'avc',bitrate,keyFrameInterval:2});
    const sound = audioFormat === 'silent' ? null : new EncodedAudioPacketSource('aac');
    output.addVideoTrack(video,{frameRate:fps});
    if (sound) output.addAudioTrack(sound);
    await output.start();
    // A fresh sink per run: frame buffers of clips already used can be freed,
    // so memory does not grow with the number of sources.
    const sink = file => new CanvasSink(inputs.get(file).info.track,{width,height,fit:proxy?'contain':'cover',poolSize:2});
    const titleY = height*(380/1920), captionY = height*(height>width?1350/1920:.8);
    let written = 0;
    for (const clip of clips) {
      const {info} = inputs.get(clip.file);
      if (sound) await addSound(sound,clip,info,signal,fps);
      // Each film frame takes its picture from the main clip or from a cutaway.
      const frames = Array.from({length:clip.count},(_,i) => {
        const f = clip.start+i, cut = cutaways.find(c => c.at<=f && f<c.at+c.count);
        return cut ? {file:cut.file,time:cut.from+(f-cut.at)/fps,f} : {file:clip.file,time:clip.from+i/fps,f};
      });
      for (let a=0; a<frames.length;) {
        let b=a;
        while (b<frames.length && frames[b].file===frames[a].file) b++;
        const run = frames.slice(a,b), src = inputs.get(run[0].file).info;
        let i=0;
        for await (const frame of sink(run[0].file).canvasesAtTimestamps(run.map(x => src.first+x.time))) {
          signal.throwIfAborted();
          check(frame,'codec');
          const t = run[i].f/fps;
          ctx.drawImage(frame.canvas,0,0);
          if (plan.title && t<2.5) label(ctx,plan.title,titleY,true,width,height);
          const caption = plan.captions.find(([a,b]) => a<=t && t<b);
          if (caption) label(ctx,caption[2],captionY,false,width,height);
          await video.add(t,1/fps);
          progress((++written)/plan.frames);
          i++;
        }
        check(i===run.length,'codec');
        a=b;
      }
    }
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    return new File([output.target.buffer],'GI-Video.mp4',{type:'video/mp4'});
  } finally {
    if (output?.state === 'started') await output.cancel().catch(()=>{});
    for (const {input} of inputs.values()) input.dispose();
    canvas.width=canvas.height=1;
  }
}

// Exercise both halves of the real export path without Photos, microphone or network.
export async function selfTest(signal,progress,en=false){
  const settings={width:1080,height:1920,bitrate:2500000};
  check(globalThis.VideoEncoder && globalThis.VideoDecoder && await canEncodeVideo('avc',settings),'codec');
  const output=new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
  const canvas=document.createElement('canvas');
  canvas.width=settings.width;canvas.height=settings.height;
  const ctx=canvas.getContext('2d',{alpha:false});
  check(ctx,'codec');
  const source=new CanvasSource(canvas,{codec:'avc',bitrate:settings.bitrate,keyFrameInterval:1});
  output.addVideoTrack(source,{frameRate:30});
  try{
    await output.start();
    for(let i=0;i<60;i++){
      signal.throwIfAborted();
      ctx.fillStyle='#153f33';ctx.fillRect(0,0,1080,1920);
      ctx.strokeStyle='#6b9b79';ctx.lineWidth=4;
      for(let j=0;j<9;j++){
        ctx.beginPath();ctx.arc(540,845,315+37*j+i/2,0,2*Math.PI);ctx.stroke();
      }
      ctx.lineWidth=26;ctx.lineCap='round';ctx.strokeStyle='#e7e88f';
      ctx.beginPath();ctx.arc(540,845,260,-Math.PI/2,2*Math.PI*(i+1)/60-Math.PI/2);ctx.stroke();
      ctx.fillStyle='#fff';ctx.font='bold 92px system-ui';ctx.textAlign='center';ctx.fillText('GI',540,876);
      await source.add(i/30,1/30);
      progress((i+1)/120);
    }
    await output.finalize();
    signal.throwIfAborted();
    const file=new File([output.target.buffer],'GI-check.mp4',{type:'video/mp4'});
    const plan={frames:60,title:'',captions:[[0,2,en?'1080p · Silent test':'1080p · Bandymas be garso']]};
    return await render(plan,[{file,from:0,to:2,start:0,count:60,duration:2}],signal,p=>progress(.5+p*.5));
  } finally{
    if(output.state==='started') await output.cancel().catch(()=>{});
    canvas.width=canvas.height=1;
  }
}

// Rendered masters and review copies must both be seekable AVC MP4. Keep a
// complete, unedited SDR master bit for bit when it already satisfies this.
export async function qualityCheck(file,plan,mode,needsAudio=false) {
  const input=new Input({formats:[MP4],source:new BlobSource(file)});
  try {
    const info=await inspect(input);
    const {width,height}=frameSize(mode,plan.aspect);
    check(info.width===width && info.height===height && !info.hdr && await info.track.getCodec()==='avc','codec');
    check(Math.abs(info.duration-plan.frames/30)<0.075,'duration');
    if(needsAudio)check(info.audio,'audio');
    if(info.audio){
      const seconds=await info.audio.computeDuration()-await info.audio.getFirstTimestamp();
      check(info.audioCodec==='aac' && Math.abs(seconds-info.duration)<0.16,'audio');
    }
    const header=new TextDecoder('latin1').decode(await file.slice(0,1048576).arrayBuffer());
    check(header.indexOf('moov')>0 && (header.indexOf('mdat')<0||header.indexOf('moov')<header.indexOf('mdat')),'codec');
    return true;
  } finally {input.dispose();}
}
export async function passthrough(plan,clips){
  const first=clips[0];
  if(clips.length!==1||first.from!==0||Math.abs(first.duration-plan.frames/30)>0.001||
    plan.title||plan.captions.length||clips.cutaways?.length||!/\.mp4$/i.test(first.file.name))return null;
  try {await qualityCheck(first.file,plan,'full');return first.file;}
  catch{return null;}
}
