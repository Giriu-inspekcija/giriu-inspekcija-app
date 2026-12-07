import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../pilot/workspace-navigation.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../pilot/index.html',import.meta.url),'utf8');
const keys=['tasks','time','incidents','expenses','team','feedback','documents'];
const counts=overrides=>({...Object.fromEntries(keys.map(key=>[key,0])),...overrides});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

function harness(feedbackPendingCount){
  const requests=[];
  const buttons=Object.fromEntries(['tasks','time','incidents','map','realCases','documents','team','feedback'].map(key=>{
    const badge=key==='map'?null:{textContent:'',hidden:true};
    const description=key==='map'?null:{textContent:''};
    return [key,{dataset:{nav:key},badge,description,title:'',querySelector:selector=>
      selector==='[data-nav-count]'?badge:selector==='[data-nav-description]'?description:null}];
  }));
  const state={actor:'first-user',role:'admin',approved:true};
  const context={window:{}};runInNewContext(source,context);
  const ui=context.window.giWorkspaceNavigation({root:{querySelectorAll:()=>Object.values(buttons)},
    client:{rpc:async name=>{assert.equal(name,'gi_navigation_counts');const request=deferred();requests.push(request);return request.promise;}},
    user:()=>state.actor?{id:state.actor}:null,role:()=>state.role,isApproved:()=>state.approved,feedbackPendingCount});
  const reply=(index,values)=>requests[index].resolve({data:values,error:null});
  return {ui,state,buttons,requests,reply};
}

test('badges render complete counts, preserve full accessible numbers and clear resolved queues',async()=>{
  const h=harness();let pending=h.ui.refresh();
  h.reply(0,counts({tasks:125,time:1,expenses:2,team:3,feedback:4,documents:5}));await pending;
  assert.equal(h.buttons.tasks.badge.textContent,'99+');assert.equal(h.buttons.tasks.badge.hidden,false);
  assert.equal(h.buttons.tasks.description.textContent,'Laukia veiksmų: 125.');
  assert.equal(h.buttons.realCases.badge.textContent,'2');assert.equal(h.buttons.time.badge.textContent,'1');
  assert.equal(h.buttons.incidents.badge.hidden,true);assert.equal(h.buttons.map.badge,null);
  pending=h.ui.refresh();h.reply(1,counts());await pending;
  for(const button of Object.values(h.buttons).filter(x=>x.badge)){
    assert.equal(button.badge.hidden,true);assert.equal(button.description.textContent,'');
    assert.equal(button.title,'');assert.equal(button.dataset.countState,'ready');
  }
});

test('later refresh wins over older success and older failure',async()=>{
  const h=harness();const older=h.ui.refresh(),newer=h.ui.refresh();
  h.reply(1,counts({tasks:2}));await newer;
  h.reply(0,counts({tasks:99}));await older;
  assert.equal(h.buttons.tasks.badge.textContent,'2');
  const failing=h.ui.refresh(),latest=h.ui.refresh();
  h.reply(3,counts({tasks:3}));await latest;
  h.requests[2].reject(Error('Late failed request'));await failing;
  assert.equal(h.buttons.tasks.badge.textContent,'3');assert.equal(h.buttons.tasks.dataset.countState,'ready');
});

test('user or role changes clear prior counts immediately and stale requests never restore them',async()=>{
  const h=harness();let pending=h.ui.refresh();h.reply(0,counts({team:12}));await pending;
  const old=h.ui.refresh();h.state.actor='second-user';h.state.role='volunteer';
  pending=h.ui.refresh();assert.equal(h.buttons.team.badge.hidden,true);
  h.reply(2,counts({tasks:1}));await pending;
  h.reply(1,counts({team:20}));await old;
  assert.equal(h.buttons.team.badge.hidden,true);assert.equal(h.buttons.tasks.badge.textContent,'1');
  h.state.role='coordinator';pending=h.ui.refresh();assert.equal(h.buttons.tasks.badge.hidden,true);
  h.reply(3,counts({time:4}));await pending;assert.equal(h.buttons.time.badge.textContent,'4');
});

test('a lost authorization while awaiting either a reply or rejection clears the shell',async()=>{
  for(const failure of [false,true]){
    const h=harness();let pending=h.ui.refresh();h.reply(0,counts({expenses:7}));await pending;
    pending=h.ui.refresh();h.state.approved=false;
    if(failure)h.requests[1].reject(Error('Rejected after access revoked'));else h.reply(1,counts({expenses:8}));
    await pending;
    assert.equal(h.buttons.realCases.badge.hidden,true);assert.equal(h.buttons.realCases.dataset.countState,'idle');
    await h.ui.refresh();assert.equal(h.requests.length,2,'unapproved users make no count request');
  }
});

test('clear invalidates outstanding work across sign-out and same-user sign-in',async()=>{
  const h=harness(),old=h.ui.refresh();h.ui.clear();h.state.actor=null;
  await h.ui.refresh();assert.equal(h.requests.length,1);
  h.state.actor='first-user';const current=h.ui.refresh();
  h.reply(1,counts({tasks:1}));await current;h.reply(0,counts({tasks:9}));await old;
  assert.equal(h.buttons.tasks.badge.textContent,'1');
});

test('errors and malformed payloads stay distinct from a confirmed zero',async()=>{
  const malformed=[null,[],[counts(),counts()],{},counts({time:null}),counts({expenses:'2'}),
    counts({team:-1}),counts({tasks:1.5}),counts({feedback:Number.MAX_SAFE_INTEGER+1}),counts({documents:true})];
  for(const value of malformed){
    const h=harness();const pending=h.ui.refresh();h.reply(0,value);await pending;
    assert.equal(h.buttons.tasks.badge.hidden,true);assert.equal(h.buttons.tasks.dataset.countState,'unavailable');
    assert.equal(h.buttons.tasks.description.textContent,'Skaitiklio nepavyko atnaujinti.');
  }
  const h=harness();let pending=h.ui.refresh();h.requests[0].resolve({data:null,error:{message:'Access denied'}});await pending;
  assert.equal(h.buttons.time.dataset.countState,'unavailable');
  pending=h.ui.refresh();h.reply(1,[counts()]);await pending;
  assert.equal(h.buttons.time.dataset.countState,'ready');assert.equal(h.buttons.time.description.textContent,'');
});

test('badge markup keeps stable navigation names and associates screen-reader descriptions',()=>{
  for(const key of ['tasks','time','incidents','realCases','documents','team','feedback']){
    const button=html.match(new RegExp('<button[^>]*data-nav="'+key+'"[^>]*>[\\s\\S]*?</button>'))?.[0];
    assert.ok(button,key+' navigation exists');
    assert.match(button,/aria-label="[^"]+"/);
    const description=button.match(/aria-describedby="([^"]+)"/)?.[1];assert.ok(description);
    assert.match(button,/data-nav-count[^>]*aria-hidden="true"/);
    assert.ok(button.includes('data-nav-description id="'+description+'"'));
  }
});

test('feedback badge ignores the old total, hides for volunteers, and isolates count errors',async()=>{
  let result=2;
  const h=harness(()=>result);
  for(const [index,value,visible,state] of [
    [0,2,true,'ready'],[1,0,false,'ready'],[2,0,false,'ready'],[3,null,false,'unavailable'],
  ]){
    result=value;
    const pending=h.ui.refresh();h.reply(index,counts({tasks:1,feedback:99}));await pending;
    h.ui.refreshFeedback();
    assert.equal(h.buttons.feedback.badge.hidden,!visible);
    assert.equal(h.buttons.feedback.description.textContent,visible?'Laukia veiksmų: 2.':state==='unavailable'?'Skaitiklio nepavyko atnaujinti.':'');
    assert.equal(h.buttons.feedback.dataset.countState,state);
    assert.equal(h.buttons.tasks.badge.textContent,'1');
  }
  result=42;h.state.approved=false;h.ui.refreshFeedback();assert.equal(h.buttons.feedback.badge.hidden,true);
});
