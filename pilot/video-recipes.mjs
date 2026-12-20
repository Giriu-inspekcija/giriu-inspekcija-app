import {check} from './video-plan.mjs';
import {batchInfo,draft} from './video-project.mjs';

export const networks = {facebook:2000,instagram:2000,tiktok:1500,story:160};
const short=(v,n)=>typeof v==='string' && v.length<=n && !v.includes('\0');
const key=s=>s.normalize('NFC').toLowerCase();
function only(o,keys){
  check(o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k)),'recipe');
}
// Reconstruct a small allow-list of fields. Neither Files, URLs nor approvals can round-trip.
export function readRecipe(raw){
  check(typeof raw==='string' && raw.length<=98000,'recipe');
  const r=JSON.parse(raw);
  only(r,['schema','project','revision','clips','title','brief','day','length','mode','captions','posts']);
  check(r.schema===1 && typeof r.project==='string' && /^[a-f0-9]{8}$/.test(r.project)
    && Number.isSafeInteger(r.revision) && r.revision>=0 && r.revision<=999999
    && short(r.title,60) && short(r.brief,1600) && short(r.day,10)
    && (!r.day || (/^\d{4}-\d{2}-\d{2}$/.test(r.day) && new Date(r.day).toISOString().slice(0,10)===r.day))
    && ['full','light'].includes(r.mode) && Array.isArray(r.clips) && r.clips.length<=24
    && Array.isArray(r.captions),'recipe');
  const inputs=r.clips.map(c=>{
    only(c,['name','size','duration','from','to']);
    check(short(c.name,190) && Number.isSafeInteger(c.size) && c.size>0,'recipe');
    return {file:{name:c.name,size:c.size},duration:c.duration,from:c.from,...(c.to===undefined?{}:{to:c.to})};
  });
  batchInfo(inputs);
  draft(inputs,r.length,r.title,r.captions);
  only(r.posts,Object.keys(networks));
  for (const [k,v] of Object.entries(r.posts)) check(short(v,networks[k]),'recipe');
  return r;
}
export function makeRecipe(rows,fields) {
  const clips=rows.map(({file,duration,from,to})=>({name:file.name,size:file.size,duration,from,...(Number.isFinite(to)?{to}:{})}));
  return readRecipe(JSON.stringify({...fields,schema:1,clips}));
}
export function restoreRows(r,rows){
  batchInfo(rows);
  const files=new Map(rows.map(row=>[key(row.file.name),row]));
  check(files.size===r.clips.length,'mismatch');
  const ordered=r.clips.map(c=>{
    const row=files.get(key(c.name));
    check(row && row.file.size===c.size && Math.abs(row.duration-c.duration)<=0.035,'mismatch');
    return c.to===undefined?{...row,from:c.from}:{...row,from:c.from,to:c.to};
  });
  draft(ordered,r.length,r.title,r.captions);
  return ordered;
}

// A handoff contains the final MP4 and public-facing copy only.
// Keep briefs, source metadata, voice notes and the private project out.
export function handoff(movie,posts,lines){
  check(movie.type==='video/mp4' && /^GI-(?:\d{4}-\d{2}-\d{2}-)?[a-f0-9]{8}-v\d+\.mp4$/.test(movie.name),'name');
  const base=movie.name.slice(0,-4), files=[movie];
  for(const [key,name] of Object.entries({facebook:'Facebook',instagram:'Instagram',tiktok:'TikTok',story:'Story-FB-IG'})){
    const text=posts[key]?.trim();
    if(text && short(text,networks[key]))files.push(new File([text],base+'-'+name+'.txt',{type:'text/plain'}));
  }
  if(lines.length){
    const stamp=seconds=>new Date(Math.round(seconds*1000)).toISOString().slice(11,23).replace('.',',');
    const srt=lines.map(([a,b,s],i)=>(i+1)+'\r\n'+stamp(a)+' --> '+stamp(b)+'\r\n'+s.replace(/\s+/gu,' ').trim()+'\r\n').join('\r\n');
    files.push(new File([srt],base+'.srt',{type:'text/plain'}));
  }
  return files;
}
