/* Exercise the actual app submit function with authenticated-service fakes.
   This is not a browser or database RLS test. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import attachments from '../pilot/feedback-attachments.js';

if(!globalThis.crypto)globalThis.crypto=webcrypto;
const source=fs.readFileSync(new URL('../pilot/app.js',import.meta.url),'utf8');
const start=source.indexOf('  async function submitFeedback(form,origin,button){');
const end=source.indexOf("  $('feedbackForm').addEventListener('submit'",start);
assert.ok(start>=0&&end>start,'submitFeedback must remain a callable submission boundary');
const submitSource=source.slice(start,end);
const owner='11111111-1111-4111-8111-111111111111';
const png=new Blob([new Uint8Array([137,80,78,71,13,10,26,10,1])],{type:'image/png'});

function harness({file=null,available=true,module=attachments,uploadFailure=null,ambiguousInsert=false,missingSchema=false}={}){
  const trace=[],messages=[],records=new Map(),objects=new Map();
  let uuidCount=0,insertCalls=0,lookupCalls=0,restoreCount=0;
  const fileInput={files:file?[file]:[],disabled:false};
  const controls=[fileInput,{disabled:false},{disabled:false}];
  const form={values:{message:'Aiški sintetinė pastaba',category:'klaida'},resetCount:0,
    querySelector(selector){assert.equal(selector,'input[name="screenshot"]');return fileInput;},
    querySelectorAll(selector){assert.equal(selector,'input,select,textarea');return controls;},
    reset(){this.resetCount++;this.values={message:'',category:'klaida'};fileInput.files=[];}};
  const dialog={open:true,closeCount:0,close(){this.open=false;this.closeCount++;}};
  const client={storage:{from(name){assert.equal(name,'gi-feedback-images');return {
    async upload(path,image,options){
      trace.push(['upload',path]);assert.equal(options.upsert,false);
      if(uploadFailure)return {error:uploadFailure};
      if(objects.has(path))return {error:{statusCode:'409',message:'Already exists'}};
      objects.set(path,image);return {data:{path}};
    },
    async download(path){trace.push(['download',path]);return objects.has(path)?{data:objects.get(path)}:{error:{statusCode:'404'}};}
  };}},from(table){assert.equal(table,'gi_feedback');return {
    async insert(payload){
      trace.push(['insert',{...payload}]);insertCalls++;
      if(records.has(payload.id))return {error:{code:'23505',message:'Duplicate'},status:409};
      records.set(payload.id,{...payload});
      if(ambiguousInsert&&insertCalls===1)return {error:{message:'Failed to fetch'},status:503};
      return {data:null,error:null,status:201};
    },
    select(fields){
      const filters={};
      const query={eq(key,value){filters[key]=value;return query;},
        async limit(count){assert.equal(count,0);trace.push(['probe',fields]);return missingSchema?{error:{code:'42703'}}:{data:[],error:null};},
        async maybeSingle(){
          trace.push(['lookup',fields,filters.id]);lookupCalls++;
          if(ambiguousInsert&&lookupCalls===1)return {error:{message:'Failed to fetch'}};
          const row=records.get(filters.id);
          if(row?.reporter_id!==filters.reporter_id)return {data:null};
          if(missingSchema&&fields.includes('attachment_path'))return {error:{code:'42703'}};
          return {data:row,error:null};
        }};return query;
    }
  };}};
  const context={tr:value=>value,
    currentUser:{id:owner},approved:()=>true,feedbackSending:false,feedbackRetry:null,feedbackSubmitEpoch:0,
    feedbackImages:module,feedbackAttachmentAvailable:available,feedbackAttachmentOwner:available?owner:null,
    activePanel:'tasks',mutationInFlight:false,feedbackOrigin:'feedback',client,
    FormData:class{constructor(f){this.values=f.values;}get(key){return this.values[key];}},
    crypto:{randomUUID:()=>`a1111111-1111-4111-8111-${String(++uuidCount).padStart(12,'0')}`},
    busy:()=>()=>{restoreCount++;},toast:(message,error=false)=>messages.push({message,error}),
    navigator:{onLine:true},setTimeout:fn=>{fn();return 0;},
    syncFeedbackImageFields(){trace.push(['sync']);},
    async refreshWorkspace(){trace.push(['refresh']);},
    $:id=>{assert.equal(id,'quickFeedbackDialog');return dialog;}
  };
  vm.runInNewContext(submitSource+'\nglobalThis.submitForTest=submitFeedback;',context);
  return {context,form,fileInput,controls,trace,messages,records,objects,dialog,
    run:()=>context.submitForTest(form,'Komanda',{}),
    get restoreCount(){return restoreCount;}};
}

test('legacy text-only feedback works without module or new column',async()=>{
  const h=harness({module:undefined,available:false,missingSchema:true});
  // Default parameters treat undefined as the normal module; explicitly exercise
  // the old asset-missing path after the harness is constructed.
  h.context.feedbackImages=undefined;
  await h.run();
  assert.equal(h.records.size,1);
  const payload=[...h.records.values()][0];
  assert.equal(payload.message,'[Komanda] Aiški sintetinė pastaba');
  assert.equal(Object.hasOwn(payload,'attachment_path'),false);
  assert.equal(h.trace.some(x=>x[0]==='upload'||x[0]==='probe'),false);
  assert.equal(h.form.resetCount,1);
  assert.equal(h.context.feedbackSending,false);
});

test('selected image is confirmed in Storage before its feedback link is inserted',async()=>{
  const h=harness({file:png});await h.run();
  const upload=h.trace.findIndex(x=>x[0]==='upload'),insert=h.trace.findIndex(x=>x[0]==='insert');
  assert.ok(upload>=0&&insert>upload);
  const payload=[...h.records.values()][0];
  assert.equal(payload.attachment_path,h.trace[upload][1]);
  assert.equal(h.objects.size,1);assert.equal(h.form.resetCount,1);
  assert.equal(h.dialog.closeCount,1);assert.equal(h.context.feedbackRetry,null);
});

test('unresolved INSERT response and explicit retry keep one report ID and exact image bytes',async()=>{
  const h=harness({file:png,ambiguousInsert:true});
  await h.run();
  assert.equal(h.records.size,1,'first INSERT reached the server despite its lost response');
  assert.equal(h.form.resetCount,0,'ambiguous lookup must retain draft');
  const firstId=h.context.feedbackRetry.id;
  assert.equal(h.fileInput.files[0],png);
  assert.ok(h.messages.at(-1).error);
  await h.run();
  assert.equal(h.records.size,1);assert.equal(h.objects.size,1);
  assert.equal([...h.records.keys()][0],firstId);
  assert.ok(h.trace.filter(x=>x[0]==='insert').every(x=>x[1].id===firstId));
  assert.ok(h.trace.some(x=>x[0]==='download'),'retry must verify existing bytes');
  assert.equal(h.form.resetCount,1);assert.equal(h.context.feedbackRetry,null);
  assert.equal(h.restoreCount,2);
});

test('failed image upload keeps both inputs and never silently sends a text-only report',async()=>{
  const h=harness({file:png,uploadFailure:{statusCode:'403',message:'Denied'}});await h.run();
  assert.equal(h.records.size,0);
  assert.equal(h.trace.some(x=>x[0]==='insert'),false);
  assert.equal(h.form.resetCount,0);assert.equal(h.fileInput.files[0],png);
  assert.equal(h.form.values.message,'Aiški sintetinė pastaba');
  assert.ok(h.messages.at(-1).error);assert.equal(h.context.feedbackSending,false);
  assert.ok(h.controls.every(c=>!c.disabled));
});

test('selected image with absent migration remains a draft while text-only still works',async()=>{
  const h=harness({file:png,available:false,missingSchema:true});await h.run();
  assert.equal(h.records.size,0);assert.equal(h.objects.size,0);
  assert.equal(h.form.resetCount,0);assert.equal(h.fileInput.files[0],png);
  assert.equal(h.trace.filter(x=>x[0]==='probe').length,1);
  assert.ok(h.messages.at(-1).error);
  h.fileInput.files=[];
  await h.run();
  assert.equal(h.records.size,1);assert.equal(h.form.resetCount,1);
  assert.equal(Object.hasOwn([...h.records.values()][0],'attachment_path'),false);
});

test('invalid file is rejected before upload and prevents an incomplete feedback submission',async()=>{
  const h=harness({file:new Blob(['<svg/>'],{type:'image/svg+xml'})});await h.run();
  assert.equal(h.records.size,0);assert.equal(h.objects.size,0);assert.equal(h.form.resetCount,0);
  assert.equal(h.trace.some(x=>x[0]==='upload'||x[0]==='insert'),false);
  assert.match(h.messages.at(-1).message,/JPG/);
});

test('a concurrent second submit is suppressed while asynchronous image preparation runs',async()=>{
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  const module={...attachments,prepare:async file=>{await waiting;return attachments.prepare(file);}};
  const h=harness({file:png,module});
  const first=h.run();
  assert.equal(h.context.feedbackSending,true);
  await h.run();release();await first;
  assert.equal(h.trace.filter(x=>x[0]==='insert').length,1);
  assert.equal(h.records.size,1);assert.equal(h.objects.size,1);
});

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
function sameAccountRelogin(h){
  // Mirror the epoch and draft reset performed by showLoggedOut, then establish
  // a fresh session for the very same account while the old request is pending.
  h.context.currentUser=null;
  h.context.feedbackSubmitEpoch++;
  h.context.feedbackRetry=null;
  h.fileInput.files=[];
  h.context.currentUser={id:owner};
  h.form.values.message='Naujos sesijos nepateikta pastaba';
}
test('same-account relogin while image preparation is pending cannot resume the old submission',async()=>{
  const entered=deferred(),resume=deferred();
  const module={...attachments,prepare:async file=>{
    entered.resolve();await resume.promise;return attachments.prepare(file);
  }};
  const h=harness({file:png,module}),pending=h.run();
  await entered.promise;sameAccountRelogin(h);resume.resolve();await pending;
  assert.equal(h.records.size,0);assert.equal(h.objects.size,0);
  assert.equal(h.trace.some(x=>x[0]==='insert'||x[0]==='upload'),false);
  assert.equal(h.context.feedbackRetry,null);
  assert.equal(h.form.resetCount,0);
  assert.equal(h.form.values.message,'Naujos sesijos nepateikta pastaba');
  assert.equal(h.messages.some(x=>x.message.startsWith('Pastaba išsiųsta.')),false);
});
test('same-account relogin during Storage upload prevents a later feedback INSERT',async()=>{
  const h=harness({file:png}),entered=deferred(),resume=deferred();
  const from=h.context.client.storage.from.bind(h.context.client.storage);
  h.context.client.storage.from=name=>{
    const bucket=from(name);
    return {...bucket,upload:async(...args)=>{
      const response=await bucket.upload(...args);entered.resolve();await resume.promise;return response;
    }};
  };
  const pending=h.run();await entered.promise;sameAccountRelogin(h);resume.resolve();await pending;
  assert.equal(h.objects.size,1,'already accepted in-flight upload may remain private');
  assert.equal(h.records.size,0);
  assert.equal(h.trace.some(x=>x[0]==='insert'||x[0]==='lookup'),false);
  assert.equal(h.context.feedbackRetry,null);assert.equal(h.form.resetCount,0);
  assert.equal(h.form.values.message,'Naujos sesijos nepateikta pastaba');
  assert.equal(h.messages.some(x=>x.error||x.message.startsWith('Pastaba išsiųsta.')),false);
});
test('an INSERT error arriving after same-account relogin cannot retry or read under the new session',async()=>{
  const h=harness({file:png,ambiguousInsert:true}),entered=deferred(),resume=deferred();
  const from=h.context.client.from.bind(h.context.client);
  h.context.client.from=table=>{
    const query=from(table);
    return {...query,insert:async payload=>{
      const response=await query.insert(payload);entered.resolve();await resume.promise;return response;
    }};
  };
  const pending=h.run();await entered.promise;sameAccountRelogin(h);resume.resolve();await pending;
  assert.equal(h.records.size,1,'the original in-flight INSERT cannot be revoked retroactively');
  assert.equal(h.trace.filter(x=>x[0]==='insert').length,1);
  assert.equal(h.trace.some(x=>x[0]==='lookup'),false,'no stale reconciliation under the fresh login');
  assert.equal(h.context.feedbackRetry,null);assert.equal(h.form.resetCount,0);
  assert.equal(h.form.values.message,'Naujos sesijos nepateikta pastaba');
  assert.equal(h.messages.some(x=>x.error||x.message.startsWith('Pastaba išsiųsta.')),false);
});
