import {sizes} from './video-project.mjs';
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
  check(!audio || (config && await audio.getCodec() === 'aac'), 'audio');
  const color = await track.getColorSpace();
  return {track, first, audio, config, width:await track.getDisplayWidth(),height:await track.getDisplayHeight(),
    duration:await track.computeDuration()-first,
    hdr:await track.hasHighDynamicRange() || ['smpte2084','arib-std-b67'].includes(color.transfer)};
}
function label(ctx, line, y, title) {
  ctx.font = 'bold '+(title ? 68 : 57)+'px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = [''];
  for (const word of line.split(' ')) {
    const joined = (lines.at(-1)+' '+word).trim();
    if (lines.at(-1) && ctx.measureText(joined).width > 824) lines.push(word);
    else lines[lines.length-1] = joined;
  }
  check(lines.length <= 4 && lines.every(s => ctx.measureText(s).width < 1100),'caption');
  let at = y - (lines.length-1)*44;
  for (const s of lines) {
    const w = Math.min(824,ctx.measureText(s).width)+42;
    ctx.fillStyle = 'rgba(7,22,18,.83)';
    ctx.fillRect(510-w/2,at-43,w,86);
    ctx.fillStyle = title ? '#ffeaab' : '#fff';
    ctx.fillText(s,510,at,824);
    at += 88;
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
  let {width,height,bitrate,fps}=sizes[mode];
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
    for (const clip of clips) {
      signal.throwIfAborted();
      if (!inputs.has(clip.file)) {
        const input = new Input({formats:[MP4,QTFF],source:new BlobSource(clip.file)});
        inputs.set(clip.file,{input});
        inputs.get(clip.file).info = await inspect(input);
      }
      const {info} = inputs.get(clip.file);
      if (mode==='full') validateSource(clip,info);
      else {
        check(!info.hdr,'hdr');
        check(Math.abs(clip.duration-info.duration)<=0.15 && clip.to<=info.duration+0.035,'duration');
        if(!proxy) check(Math.min(info.width,info.height)>=720 && Math.max(info.width,info.height)>=1280,'small');
      }
      audioFormat ??= audioKey(info.config);
      check(audioFormat === audioKey(info.config),'audio');
    }
    output = new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
    const video = new CanvasSource(canvas,{codec:'avc',bitrate,keyFrameInterval:2});
    const sound = audioFormat === 'silent' ? null : new EncodedAudioPacketSource('aac');
    output.addVideoTrack(video,{frameRate:fps});
    if (sound) output.addAudioTrack(sound);
    await output.start();
    for (const clip of clips) {
      const {info} = inputs.get(clip.file);
      if (sound) await addSound(sound,clip,info,signal,fps);
      const sink = new CanvasSink(info.track,{width,height,fit:proxy?'contain':'cover',poolSize:2});
      const times = Array.from({length:clip.count},(_,i) => info.first+clip.from+i/fps);
      let i=0;
      for await (const frame of sink.canvasesAtTimestamps(times)) {
        signal.throwIfAborted();
        check(frame,'codec');
        const t = (clip.start+i)/fps;
        ctx.drawImage(frame.canvas,0,0);
        ctx.save();
        ctx.scale(width/1080,height/1920);
        if (plan.title && t<2.5) label(ctx,plan.title,380,true);
        const caption = plan.captions.find(([a,b]) => a<=t && t<b);
        if (caption) label(ctx,caption[2],1350,false);
        ctx.restore();
        await video.add(t,1/fps);
        progress((clip.start+(++i))/plan.frames);
      }
      check(i===clip.count,'codec');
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
