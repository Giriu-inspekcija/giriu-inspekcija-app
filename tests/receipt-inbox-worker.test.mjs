import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {processReceiptInbox,createInboxScanSelector} from '../supabase/functions/receipt-workspace/inbox.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const route={projectId:id(1),ownerId:id(2),routeKey:'synthetic',registryId:'synthetic-registry'};
const original=Uint8Array.of(137,80,78,71,13,10,26,10,23);
const base={status:'leased',id:id(3),lease:id(4),path:id(5),project_id:route.projectId,owner_id:route.ownerId,
  route_key:route.routeKey,registry_id:route.registryId,kind:'fuel',mime:'image/png',allow_scan:true,
  sha256:createHash('sha256').update(original).digest('hex'),bytes:original.length};
const suggestions={category:'fuel',uncertainty:false,currency:'EUR',receipt_on:'2026-12-01',amount_eur_cents:3592,fuel_litres:35.42};
function fixture({job={},data=suggestions,quota='reserved',bytes=original,failure=false}={}){
  const events=[];
  const opts={route,crypto:webcrypto,work:async(r,receipt,lease,op,input)=>{
    assert.deepEqual(r,route);events.push([op,input]);
    if(op==='claim')return {...base,...job};
    assert.deepEqual([receipt,lease],[base.id,base.lease]);
    return ({verify:'verified',reserve:quota,post:'posted',suggest:'review',review:input?.reason})[op];
  },read:async(path,lease)=>{
    assert.equal(path,base.path);assert.equal(lease,base.lease);
    events.push(['download']);return bytes;
  },scan:async({mime,bytes})=>{
    events.push(['scan']);assert.equal(mime,'image/png');assert.deepEqual(bytes,original);
    if(failure)throw Error('Synthetic OCR unavailable');
    return data;
  }};
  return {opts,events};
}
test('queue verifies the scoped original, reserves once, and posts only valid extracted fields',async()=>{
  const {opts,events}=fixture();
  assert.equal(await processReceiptInbox(opts),'inbox_posted');
  assert.deepEqual(events,[['claim',null],['download'],['verify',null],['reserve',null],['scan'],['post',{
    category:'fuel',receipt_on:'2026-12-01',amount_eur_cents:3592,fuel_litres:35.42
  }]]);
});
test('refused consent or exhausted quota stores review status without calling the provider',async()=>{
  for(const [fixtureOptions,reason] of [[{job:{allow_scan:false}},'not_scanned'],[{quota:'scan_limit'},'scan_limit']]){
    const {opts,events}=fixture(fixtureOptions);
    assert.equal(await processReceiptInbox(opts),'inbox_review');
    assert.deepEqual(events.at(-1),['review',{reason}]);
    assert.ok(!events.some(([op])=>op==='scan'||op==='post'));
  }
});
test('misclassification, missing amount, bad calendar date, or failed provider never posts',async()=>{
  for(const [fixtureOptions,reason] of [[{data:{...suggestions,category:'non_fuel',fuel_litres:null}},'classification'],
    [{data:{...suggestions,receipt_on:null,uncertainty:true}},'missing_date'],
    [{data:{...suggestions,amount_eur_cents:null}},'missing_amount'],
    [{data:{...suggestions,fuel_litres:null,uncertainty:true}},'scan_uncertain'],
    [{data:{...suggestions,receipt_on:'2026-02-29'}},'validation_failed'],
    [{data:{...suggestions,uncertainty:true}},'scan_uncertain'],[{data:null},'scan_response'],
    [{data:{}},'scan_response'],[{failure:true},'scan_service']]){
    const {opts,events}=fixture(fixtureOptions);
    assert.equal(await processReceiptInbox(opts),'inbox_review');
    assert.equal(events.at(-1)[0],fixtureOptions.failure?'review':'suggest');
    assert.equal(events.at(-1)[1].reason,reason);
    assert.ok(!events.some(([op])=>op==='post'));
  }
});
test('mismatched hash and cross-owner claims cannot spend or post',async()=>{
  const first=fixture({bytes:Uint8Array.from(original,(n,i)=>i===8?99:n)});
  assert.equal(await processReceiptInbox(first.opts),'inbox_review');
  assert.deepEqual(first.events.at(-1),['review',{reason:'file_mismatch'}]);
  assert.ok(!first.events.some(([op])=>op==='reserve'||op==='scan'||op==='post'));
  const second=fixture({job:{owner_id:id(7)}});
  assert.equal(await processReceiptInbox(second.opts),'unconfirmed');
  assert.deepEqual(second.events,[['claim',null]]);
});
test('non-fuel receipt never supplies any fuel fields',async()=>{
  const {opts,events}=fixture({job:{kind:'non_fuel'},data:{...suggestions,category:'non_fuel',fuel_litres:null}});
  assert.equal(await processReceiptInbox(opts),'inbox_posted');
  assert.deepEqual(events.at(-1),['post',{category:'non_fuel',receipt_on:'2026-12-01',amount_eur_cents:3592,fuel_litres:null}]);
});

test('an authorized nonexpiring batch is still bound to the approved caller and permanent reservation',async()=>{
  let calls=0;
  const selector=createInboxScanSelector(async()=>++calls,{project:route.projectId,owner:route.ownerId,end:1},()=>2);
  assert.equal(selector({...route,ownerId:id(10)}),undefined);
  assert.equal(selector({...route,projectId:id(10)}),undefined);
  const scanner=selector(route);
  assert.throws(()=>scanner({},'reserved'),/pilot_expired/);
  assert.throws(()=>scanner({},undefined),/pilot_expired/);
  assert.equal(await scanner({},'reserved_batch'),1);
});
test('a named receipt can produce partial or complete suggestions, never an accounting post',async()=>{
  for(const [data,reason,litres] of [[suggestions,null,35.42],[{...suggestions,fuel_litres:null},null,null]]){
    const {opts,events}=fixture({job:{named_review:true},data,quota:'reserved_batch'});
    assert.equal(await processReceiptInbox(opts),'inbox_review');
    assert.deepEqual(events.at(-1),['suggest',{reason,date:suggestions.receipt_on,cents:suggestions.amount_eur_cents,litres}]);
    assert.ok(!events.some(([op])=>op==='post'));
  }
});
test('volunteer extraction waits for the director while their configured route may use the finite batch',async()=>{
  const {opts,events}=fixture({job:{requires_review:true,auto_approve_own:false}});
  assert.equal(await processReceiptInbox(opts),'inbox_review');
  assert.deepEqual(events.at(-1),['suggest',{reason:null,date:suggestions.receipt_on,cents:suggestions.amount_eur_cents,litres:suggestions.fuel_litres}]);
  assert.ok(!events.some(([op])=>op==='post'));
  let scanned=0;
  const selector=createInboxScanSelector(async()=>++scanned,{project:route.projectId,owner:route.ownerId,end:1},()=>2);
  const scan=selector({...route,ownerId:id(50),scanAuthorized:true});
  assert.equal(await scan({},'reserved_batch'),1);
  assert.throws(()=>scan({},'reserved'),/pilot_expired/);
  assert.equal(selector({...route,ownerId:id(50)}),undefined);
});
test('optional litres do not block an approved receipt; missing amount retains other reliable fields',async()=>{
  const fuel=fixture({job:{auto_approve_own:true},data:{...suggestions,fuel_litres:null}});
  assert.equal(await processReceiptInbox(fuel.opts),'inbox_posted');
  assert.equal(fuel.events.at(-1)[1].fuel_litres,null);
  const partial=fixture({job:{auto_approve_own:true},data:{...suggestions,amount_eur_cents:null}});
  assert.equal(await processReceiptInbox(partial.opts),'inbox_review');
  assert.deepEqual(partial.events.at(-1),['suggest',{reason:'missing_amount',date:suggestions.receipt_on,cents:null,litres:suggestions.fuel_litres}]);
});
