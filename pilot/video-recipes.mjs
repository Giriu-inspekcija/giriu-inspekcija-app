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
    only(c,['name','size','duration','from']);
    check(short(c.name,190) && Number.isSafeInteger(c.size) && c.size>0,'recipe');
    return {file:{name:c.name,size:c.size},duration:c.duration,from:c.from};
  });
  batchInfo(inputs);
  draft(inputs,r.length,r.title,r.captions);
  only(r.posts,Object.keys(networks));
  for (const [k,v] of Object.entries(r.posts)) check(short(v,networks[k]),'recipe');
  return r;
}
export function makeRecipe(rows,fields) {
  const clips=rows.map(({file,duration,from})=>({name:file.name,size:file.size,duration,from}));
  return readRecipe(JSON.stringify({...fields,schema:1,clips}));
}
export function restoreRows(r,rows){
  batchInfo(rows);
  const files=new Map(rows.map(row=>[key(row.file.name),row]));
  check(files.size===r.clips.length,'mismatch');
  const ordered=r.clips.map(c=>{
    const row=files.get(key(c.name));
    check(row && row.file.size===c.size && Math.abs(row.duration-c.duration)<=0.035,'mismatch');
    return {...row,from:c.from};
  });
  draft(ordered,r.length,r.title,r.captions);
  return ordered;
}
