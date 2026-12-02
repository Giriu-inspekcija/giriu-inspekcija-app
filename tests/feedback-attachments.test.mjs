import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import attachments from '../pilot/feedback-attachments.js';

if(!globalThis.crypto)globalThis.crypto=webcrypto;
const owner='11111111-1111-4111-8111-111111111111';
const id='22222222-2222-4222-8222-222222222222';
const png=(tail=1)=>new Blob([new Uint8Array([137,80,78,71,13,10,26,10,tail])],{type:'image/png'});
const current=()=>true;
function client(overrides={}){
  const calls=[];
  const bucket={
    upload:async(...args)=>{calls.push(['upload',...args]);return {data:{path:args[0]},error:null};},
    download:async(...args)=>{calls.push(['download',...args]);return {data:png(),error:null};},
    createSignedUrl:async(...args)=>{calls.push(['sign',...args]);return {data:{signedUrl:'https://example.invalid/object/sign/token'},error:null};},
    ...overrides
  };
  return {calls,storage:{from(name){assert.equal(name,'gi-feedback-images');return bucket;}}};
}
test('no attachment is optional; image identity uses bytes and type, not a local filename',async()=>{
  assert.equal(await attachments.prepare(null),null);
  const a=await attachments.prepare(png()),b=await attachments.prepare(png());
  assert.equal(a.signature,b.signature);
  assert.equal(a.sha256.length,64);
  assert.notEqual(a.signature,(await attachments.prepare(png(2))).signature);
});
test('rejects non-image, oversized, and incorrectly declared files before a network call',async()=>{
  await assert.rejects(attachments.prepare(new Blob([],{type:'image/png'})),/Pasirinkite/);
  await assert.rejects(attachments.prepare(new Blob(['<svg/>'],{type:'image/svg+xml'})),/JPG/);
  await assert.rejects(attachments.prepare(new Blob(['not a png'],{type:'image/png'})),/formato/);
  await assert.rejects(attachments.prepare({size:attachments.maxBytes+1,type:'image/png',arrayBuffer:async()=>new ArrayBuffer(1)}),/5 MB/);
  await assert.rejects(attachments.prepare({size:5,type:'image/png',arrayBuffer:async()=>new ArrayBuffer(3)}),/viso/);
});
test('capability probe distinguishes missing migration and network failure without blocking text feedback',async()=>{
  const fake=result=>({from(name){assert.equal(name,'gi_feedback');return {select(field){assert.equal(field,'attachment_path');return {limit(n){assert.equal(n,0);return Promise.resolve(result);}};}};}});
  assert.deepEqual(await attachments.checkAvailability(fake({data:[],error:null}),{isCurrent:current}),{available:true,reason:null});
  assert.deepEqual(await attachments.checkAvailability(fake({error:{code:'42703'}}),{isCurrent:current}),{available:false,reason:'schema_missing'});
  assert.deepEqual(await attachments.checkAvailability(fake({error:{code:'PGRST204'}}),{isCurrent:current}),{available:false,reason:'schema_missing'});
  assert.deepEqual(await attachments.checkAvailability(fake({error:{message:'Failed to fetch'}}),{isCurrent:current}),{available:false,reason:'unavailable'});
});
test('only canonical per-user and per-feedback object names are accepted',()=>{
  assert.equal(attachments.objectPath(owner,id),owner+'/'+id+'/image');
  assert.equal(attachments.isPath(owner+'/'+id+'/image'),true);
  for(const path of [owner+'/'+id+'/image.png','../'+id+'/image',owner+'/'+id+'/image?x=1'])assert.equal(attachments.isPath(path),false);
  assert.throws(()=>attachments.objectPath('../other',id),/adresas/);
});
test('successful upload is immutable, explicitly typed and scoped to one feedback record',async()=>{
  const c=client(),prepared=await attachments.prepare(png());
  assert.equal(await attachments.upload(c,{owner,id,prepared,isCurrent:current}),owner+'/'+id+'/image');
  assert.equal(c.calls.length,1);
  assert.deepEqual(c.calls[0][3],{contentType:'image/png',cacheControl:'0',upsert:false});
});
test('lost upload response is reconciled by downloading and hashing the existing bytes',async()=>{
  let uploads=0,downloads=0;
  const c=client({upload:async()=>{uploads++;throw new TypeError('Failed to fetch');},
    download:async()=>{downloads++;return {data:png()};}});
  assert.equal(await attachments.upload(c,{owner,id,prepared:await attachments.prepare(png()),isCurrent:current}),owner+'/'+id+'/image');
  assert.equal(uploads,1);assert.equal(downloads,1);
});
test('same-id retry accepts exactly the same image and never overwrites a different image',async()=>{
  const c=client({upload:async()=>({error:{statusCode:'409',message:'The resource already exists'}})});
  assert.equal(await attachments.upload(c,{owner,id,prepared:await attachments.prepare(png()),isCurrent:current}),owner+'/'+id+'/image');
  await assert.rejects(attachments.upload(c,{owner,id,prepared:await attachments.prepare(png(2)),isCurrent:current}),/kitas paveikslėlis/);
});
test('permission failure does not trigger a retry or reconciliation read',async()=>{
  const c=client({upload:async()=>({error:{statusCode:'403',message:'Unauthorized'}})});
  await assert.rejects(attachments.upload(c,{owner,id,prepared:await attachments.prepare(png()),isCurrent:current}),e=>e.statusCode==='403');
  assert.equal(c.calls.length,0);
});
test('sign-out during an upload prevents a later feedback write by rejecting the upload result',async()=>{
  let active=true;
  const c=client({upload:async()=>{active=false;return {data:{}};}});
  await assert.rejects(attachments.upload(c,{owner,id,prepared:await attachments.prepare(png()),isCurrent:()=>active}),e=>e.code==='GI_SESSION_CHANGED');
});
test('viewer link is signed for two minutes only and session changes discard it',async()=>{
  const c=client(),path=attachments.objectPath(owner,id);
  assert.match(await attachments.signedUrl(c,path,{isCurrent:current}),/^https:/);
  assert.deepEqual(c.calls[0],['sign',path,120]);
  let active=true;
  const changed=client({createSignedUrl:async()=>{active=false;return {data:{signedUrl:'https://example.invalid/token'}};}});
  await assert.rejects(attachments.signedUrl(changed,path,{isCurrent:()=>active}),e=>e.code==='GI_SESSION_CHANGED');
});
test('returned executable URLs and noncanonical object paths cannot be used for viewing',async()=>{
  const c=client({createSignedUrl:async()=>({data:{signedUrl:'javascript:alert(1)'}})});
  await assert.rejects(attachments.signedUrl(c,attachments.objectPath(owner,id),{isCurrent:current}),/atidaryti/);
  await assert.rejects(attachments.signedUrl(c,'../image',{isCurrent:current}),/adresas/);
  const insecure=client({createSignedUrl:async()=>({data:{signedUrl:'http://example.invalid/object/sign/token'}})});
  await assert.rejects(attachments.signedUrl(insecure,attachments.objectPath(owner,id),{isCurrent:current}),/atidaryti/);
  const local=client({createSignedUrl:async()=>({data:{signedUrl:'http://127.0.0.1:54321/storage/v1/object/sign/token'}})});
  assert.match(await attachments.signedUrl(local,attachments.objectPath(owner,id),{isCurrent:current}),/^http:\/\/127\.0\.0\.1:/);
});
