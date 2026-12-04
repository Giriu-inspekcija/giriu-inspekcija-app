const id = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const signatures = new Map([
  ['image/jpeg', [255, 216, 255]], ['image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
  ['application/pdf', [37, 80, 68, 70, 45]],
]);
const maxScanBytes=5*1024*1024;
function complete(v,kind) {
  if(!v || v.uncertainty!==false || v.category!==kind || v.currency!=='EUR' ||
     !Number.isInteger(v.amount_eur_cents) || v.amount_eur_cents<1 || v.amount_eur_cents>10000000 ||
     typeof v.receipt_on!=='string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v.receipt_on))return false;
  const date=new Date(v.receipt_on);
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===v.receipt_on&&
    (kind==='fuel'?/^\d{1,4}(?:\.\d{1,3})?$/.test(String(v.fuel_litres))&&typeof v.fuel_litres==='number'&&v.fuel_litres>0:v.fuel_litres===null);
}
// At most one job per existing authenticated recovery call. A crashed scan is
// routed to accounting after lease expiry; it is not silently paid for twice.
export async function processReceiptInbox({route, receiptId=null, work, read, scan, crypto=globalThis.crypto}) {
  if(typeof work!=='function')return 'not_claimed';
  if(receiptId!==null&&!id(receiptId))return 'unconfirmed';
  const job=await work(route,receiptId,null,'claim',null);
  if(!job)return 'not_claimed';
  if(job.status==='review')return 'inbox_review';
  if(job.status!=='leased'||job.project_id!==route.projectId||job.owner_id!==route.ownerId||
     job.route_key!==route.routeKey||job.registry_id!==route.registryId||
     (receiptId!==null&&job.id!==receiptId)||![job.id,job.lease,job.path].every(id)||!['fuel','non_fuel'].includes(job.kind)||
     !Number.isInteger(job.bytes)||job.bytes<1||job.bytes>10485760||
     typeof job.allow_scan!=='boolean'||!signatures.has(job.mime)||!/^[0-9a-f]{64}$/.test(job.sha256??''))return 'unconfirmed';
  const run=(op,payload)=>work(route,job.id,job.lease,op,payload);
  const review=async reason=>await run('review',{reason})===reason?'inbox_review':'unconfirmed';
  let original;
  try { original=await read(job.path,job.lease,AbortSignal.timeout(8000),10485760); }
  catch { return review('configuration'); }
  if(!(original instanceof Uint8Array)||original.length!==job.bytes||
      !signatures.get(job.mime).every((n,i)=>original[i]===n))return review('file_mismatch');
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',original));
  if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==job.sha256)return review('file_mismatch');
  if(job.mime==='application/pdf'&&!/^%PDF-[12]\.\d[\r\n]$/.test(new TextDecoder().decode(original.subarray(0,9))))return review('file_mismatch');
  if(await run('verify',null)!=='verified')return 'unconfirmed';
  if(!job.allow_scan)return review('not_scanned');
  if(job.bytes>maxScanBytes)return review('unreadable');
  if(typeof scan!=='function')return review('configuration');
  const reserved=await run('reserve',null);
  if(reserved!=='reserved')return reserved==='scan_limit'?review('scan_limit'):'unconfirmed';
  let data;
  try {data=await scan({mime:job.mime,bytes:original});}catch {return review('unreadable');}
  if(data?.category!==job.kind&&['fuel','non_fuel'].includes(data?.category))return review('classification');
  if(!complete(data,job.kind))return review('unreadable');
  const result=await run('post',{category:data.category,receipt_on:data.receipt_on,
    amount_eur_cents:data.amount_eur_cents,fuel_litres:data.fuel_litres});
  return result==='posted'?'inbox_posted':typeof result==='string'?'inbox_review':'unconfirmed';
}
