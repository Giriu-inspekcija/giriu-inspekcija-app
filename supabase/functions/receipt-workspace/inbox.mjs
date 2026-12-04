const id = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const signatures = new Map([
  ['image/jpeg', [255, 216, 255]], ['image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
  ['application/pdf', [37, 80, 68, 70, 45]],
]);
const maxScanBytes=5*1024*1024;
// A batch reservation comes only from the leased database worker. The old
// scanner still uses the original manifest deadline for a legacy reservation.
export function createInboxScanSelector(scan, pilot, now=Date.now) {
  return ({projectId,ownerId,scanAuthorized=false})=>{
    const legacy=pilot&&projectId===pilot.project&&ownerId===pilot.owner;
    if(!scan||(!legacy&&scanAuthorized!==true))return undefined;
    return (input,reservation)=>{
      if(reservation!=='reserved_batch' && (reservation!=='reserved'||!legacy||now()>=pilot.end))
        throw Error('pilot_expired');
      return scan(input);
    };
  };
}
function isReceiptDate(value) {
  if(typeof value!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value);
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
}
const isAmount=value=>Number.isInteger(value)&&value>=1&&value<=10000000;
const isLitres=value=>typeof value==='number'&&value>0&&/^\d{1,4}(?:\.\d{1,3})?$/.test(String(value));
// Only fixed, content-free reason codes can leave this boundary.
function reviewReason(data, kind) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'scan_response';
  if (!['category','receipt_on','amount_eur_cents','fuel_litres','currency','uncertainty']
    .every(field => Object.hasOwn(data,field))) return 'scan_response';
  if (data.category !== kind && ['fuel', 'non_fuel'].includes(data.category)) return 'classification';
  if (data.receipt_on == null) return 'missing_date';
  if (data.amount_eur_cents == null) return 'missing_amount';
  if (data.uncertainty === true || data.category === 'unknown') return 'scan_uncertain';
  if (!isReceiptDate(data.receipt_on) || data.currency !== 'EUR' || !isAmount(data.amount_eur_cents) ||
      data.uncertainty !== false || data.category !== kind ||
      (kind==='fuel' ? data.fuel_litres!==null&&!isLitres(data.fuel_litres) : data.fuel_litres!==null)) return 'validation_failed';
  return null;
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
  if(job.bytes>maxScanBytes)return review('scan_size');
  if(typeof scan!=='function')return review('configuration');
  const reserved=await run('reserve',null);
  if(reserved!=='reserved'&&reserved!=='reserved_batch')return reserved==='scan_limit'?review('scan_limit'):'unconfirmed';
  let data;
  try {
    data=await scan({mime:job.mime,bytes:original},reserved);
  } catch (error) {
    return review(error?.message === 'pilot_expired' ? 'scan_limit' : 'scan_service');
  }
  const reason=reviewReason(data,job.kind);
  if(job.requires_review===true||job.named_review===true||reason){
    const sameKind=data?.category===job.kind;
    if(!sameKind||data.uncertainty!==false||reason==='validation_failed'||reason==='scan_response')
      return await run('suggest',{reason,date:null,cents:null,litres:null})==='review'?'inbox_review':'unconfirmed';
    const draft={reason,date:isReceiptDate(data?.receipt_on)?data.receipt_on:null,
      cents:data?.currency==='EUR'&&isAmount(data.amount_eur_cents)?data.amount_eur_cents:null,
      litres:sameKind&&job.kind==='fuel'&&isLitres(data?.fuel_litres)?data.fuel_litres:null};
    return await run('suggest',draft)==='review'?'inbox_review':'unconfirmed';
  }
  const result=await run('post',{category:data.category,receipt_on:data.receipt_on,
    amount_eur_cents:data.amount_eur_cents,fuel_litres:data.fuel_litres});
  return result==='posted'?'inbox_posted':typeof result==='string'?'inbox_review':'unconfirmed';
}
