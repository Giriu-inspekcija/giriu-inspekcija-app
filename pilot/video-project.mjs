import {check, fps, readPlan} from './video-plan.mjs';

export const sizes = {
  full:{width:1080,height:1920,bitrate:12000000,fps},
  light:{width:720,height:1280,bitrate:3500000,fps},
  proxy:{width:540,height:960,bitrate:850000,fps:15}
};
export function localDay(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.valueOf()) || date.getFullYear()<1990) return '';
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
}
export function batchInfo(rows) {
  check(rows.length && rows.length<=24,'files');
  const names=new Set();
  for(const r of rows) {
    const name=r.file.name.normalize('NFC').toLowerCase();
    check(/^[^/\\\x00-\x1f]{1,180}\.(mp4|mov|m4v)$/.test(name),'name');
    check(!name.startsWith('gi-proxy-'),'proxy');
    const key=name.replace(/\.[^.]+$/,'');
    check(!names.has(key),'duplicate');
    names.add(key);
    check(Number.isFinite(r.duration) && r.duration>=0.2 && r.duration<=86400,'time');
  }
  const days=rows.map(r=>localDay(r.date)).filter(Boolean).sort();
  return {day:days[0]||'',certain:days.length===rows.length && days[0]===days.at(-1),
    seconds:rows.reduce((n,r)=>n+r.duration,0),bytes:rows.reduce((n,r)=>n+r.file.size,0)};
}
// Water-fill in whole frames so short shots return unused time to longer ones.
export function draft(rows,seconds,title,captions=[]) {
  check([15,30,60].includes(seconds),'length');
  // An optional end point lets a cut keep a complete spoken sentence.
  const ends=rows.map(r=>{
    check(Number.isFinite(r.from) && r.from>=0 && r.from+0.2<=r.duration+1e-8,'time');
    if(r.to===undefined || r.to===null) return r.duration;
    check(Number.isFinite(r.to) && r.to>=r.from+0.2 && r.to<=r.duration+1e-8,'time');
    return r.to;
  });
  const available=rows.map((r,i)=>Math.floor((ends[i]-r.from)*fps+1e-6));
  const take=available.map(()=>0);
  let remaining=seconds*fps;
  while (remaining>0) {
    const before=remaining;
    for(let i=0;i<take.length && remaining;i++) {
      if(take[i]<available[i]) { take[i]++; remaining--; }
    }
    if(before===remaining) break;
  }
  return readPlan(JSON.stringify({version:1,format:seconds===15?'story':'reel',
    title:title.trim()||undefined,captions,clips:rows.map((r,i)=>({
      file:r.file.name,duration:r.duration,in:r.from,out:Math.min(ends[i],r.from+take[i]/fps)
    }))}));
}
export function proxyPlan(row) {
  // A review copy keeps the full composition, not the vertical export crop.
  return {frames:Math.ceil(row.duration*sizes.proxy.fps),title:'',captions:[],
    clips:[{file:row.file,from:0,to:row.duration,duration:row.duration,start:0,count:Math.ceil(row.duration*sizes.proxy.fps)}]};
}
export function estimate(seconds,mode) {
  return Math.ceil(seconds*(sizes[mode].bitrate+160000)/8e6);
}
