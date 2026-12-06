import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../pilot/app.js',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const expired=section('  const expiredSession=','  function endExpiredSession');
const access=section('  function transientAccessFailure','  async function fetchProfile');
const recovery=section('  function recoverWorkspace','  function toast');
const refresh=section('  async function refreshWorkspace','  const panelTitles=');

function harness(responses,{online=true}={}){
  const elements=new Map(),events=[];
  const $=id=>{
    if(!elements.has(id))elements.set(id,{hidden:false,setAttribute(){},querySelector(){return {textContent:''};}});
    return elements.get(id);
  };
  let requests=0;
  const context={tr:value=>value,$,navigator:{onLine:online},currentUser:{id:'synthetic-director'},savedMapSeq:0,feedbackSubmitEpoch:0,
    navigation:{clear:()=>events.push('counts cleared'),refresh:async()=>{}},
    closeMapWorkspace:()=>events.push('map workspace cleared'),
    incidentLocation:{closeView:()=>events.push('map cleared')},
    realCases:{clear:()=>events.push('receipt draft cleared')},thread:{clear:()=>events.push('thread cleared')},
    teamHours:{clear:()=>events.push('hours cleared')},clearFeedbackImage:()=>events.push('image cleared'),
    showLoggedOut(){events.push('signed out');context.currentUser=null;},selectAuthMode(){},
    notice:(text)=>events.push(text),
    client:{rpc:async()=>{
      const response=responses[Math.min(requests++,responses.length-1)];
      return typeof response==='function'?response():response;
    },auth:{signOut:async()=>{events.push('token removed');}}}
  };
  runInNewContext(expired+access+recovery+'\nthis.check=checkAccessState;this.recover=recoverWorkspace;',context);
  return {context,elements,events,$,requests:()=>requests};
}

test('one transient access read is retried before any receipt draft is cleared',async()=>{
  const h=harness([{error:{message:'TypeError: Load failed'}},{data:'active'}]);
  assert.equal(await h.context.check(),true);assert.equal(h.requests(),2);
  assert.equal(h.$('workspace').hidden,false);assert.deepEqual(h.events,[]);
});

test('confirmed suspension and sign-in requirement do not retry',async()=>{
  for(const state of ['suspended','sign_in_required']){
    const h=harness([{data:state},{data:'active'}]);
    assert.equal(await h.context.check(),false);assert.equal(h.requests(),1);
    assert.equal(h.context.currentUser,null);assert.ok(h.events.includes('signed out'));
    assert.ok(h.events.includes('token removed'));
  }
});

test('invalid states, forbidden responses and expired tokens fail closed without retries',async()=>{
  for(const response of [{data:'unknown'},{error:{code:'42501',message:'Permission denied'},status:403},
    {error:{code:'PGRST301',message:'JWT expired'},status:401},{error:{code:'P0001',message:'Business rule'},status:400}]){
    const h=harness([response,{data:'active'}]);
    await assert.rejects(h.context.check());assert.equal(h.requests(),1);
    assert.equal(h.$('workspace').hidden,true);assert.ok(h.events.includes('receipt draft cleared'));
    assert.ok(h.events.includes('counts cleared'));assert.ok(h.events.includes('map workspace cleared'));
  }
});

test('persistent transport failure stops after two reads and keeps a working retry shell',async()=>{
  const h=harness([{error:{message:'Failed to fetch'}}]);
  let error;try{await h.context.check();}catch(caught){error=caught;}
  assert.ok(error);assert.equal(error.accessCheck,true);assert.equal(h.requests(),2);
  assert.equal(h.$('workspace').hidden,true);assert.ok(h.events.includes('receipt draft cleared'));
  h.context.recover(error);
  assert.equal(h.$('workspaceRetry').hidden,false);
  assert.match(h.events.at(-1),/paskyros prieigos/);
  assert.doesNotMatch(h.events.at(-1),/nėra interneto|Nutrūko ryšys/);
});

test('offline wording requires browser evidence and account switches do not retry the old identity',async()=>{
  const offline=harness([{error:{message:'Load failed'}}],{online:false});
  let error;try{await offline.context.check();}catch(caught){error=caught;}
  assert.equal(offline.requests(),1);offline.context.recover(error);
  assert.match(offline.events.at(-1),/nėra interneto ryšio/);
  const switched=harness([()=>{switched.context.currentUser={id:'different-user'};return {error:{message:'Load failed'}};}]);
  assert.equal(await switched.context.check(),false);assert.equal(switched.requests(),1);
  assert.deepEqual(switched.events,[]);
});

test('ordinary dataset refresh failure preserves the verified workspace and an unfinished receipt',async()=>{
  const h=harness([]),ctx=h.context;
  Object.assign(ctx,{loading:false,profile:{role:'admin',display_name:'Synthetic director',registration_state:'active'},
    activePanel:'realCases',roleNames:{admin:'Administratorius'},panelTitles:{},pendingReceiptLink:false,
    captureWorkspaceUi:()=>({}),fetchProfile:async()=>{},approved:()=>true,staff:()=>true,admin:()=>true,
    canWriteDocuments:()=>true,openPanel:()=>{},TASK_PAGE_SIZE:50,taskFilter:'all',searchText:'',ownerFilter:'',dueFilter:'all',taskCursor:null,
    checkAccessState:async()=>true,
    incidentLocation:{isThreadView:()=>true,closeView:()=>h.events.push('map cleared')},
    realCases:{gate:async()=>true,navigationLabel:()=> 'Išlaidos',clear:()=>h.events.push('receipt draft cleared')},
    client:{rpc:async()=>({error:{message:'Synthetic feedback service error',status:503}})},
    endExpiredSession:()=>assert.fail('unrelated data failure ended session')});
  runInNewContext(refresh+'\nthis.refresh=refreshWorkspace;',ctx);
  assert.equal(await ctx.refresh(),false);
  assert.equal(h.$('workspace').hidden,false);
  assert.ok(!h.events.includes('receipt draft cleared'));
  assert.ok(!h.events.includes('hours cleared'));
  assert.equal(h.$('workspaceRetry').hidden,false);assert.equal(ctx.loading,false);
});
