import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';

const source=readFileSync(new URL('../pilot/scoped-cases.js',import.meta.url),'utf8');
const first='00000000-0000-4000-8000-000000000001';
const second='00000000-0000-4000-8000-000000000002';
const car='00000000-0000-4000-8000-000000000003';
const uuid=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

// Small DOM double for event/data behavior. This is not a layout or browser test.
class Element {
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.parentElement=null;this.listeners={};this.attributes={};this.dataset={};this.style={};this._text='';this._value=undefined;this.hidden=false;this.disabled=false;this.checked=false;this.open=false;this.files=[];}
  get textContent(){return this._text+this.children.map(x=>x.textContent).join('');}
  set textContent(value){this._text=String(value??'');this.replaceChildren();}
  get value(){return this._value??(this.tagName==='SELECT'?this.children[0]?.value:'')??'';}
  set value(value){this._value=String(value);}
  get options(){return this.children;}
  get isConnected(){return this._connected===true||this.parentElement?.isConnected===true;}
  append(...items){for(const item of items){item.remove();item.parentElement=this;this.children.push(item);}}
  prepend(...items){for(const item of items.reverse()){item.remove();item.parentElement=this;this.children.unshift(item);}}
  insertBefore(item,before){item.remove();item.parentElement=this;const at=this.children.indexOf(before);this.children.splice(at<0?this.children.length:at,0,item);}
  after(...items){for(const item of items.reverse())this.parentElement.insertBefore(item,this.parentElement.children[this.parentElement.children.indexOf(this)+1]);}
  replaceChildren(...items){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...items);}
  remove(){if(this.parentElement){const siblings=this.parentElement.children;siblings.splice(siblings.indexOf(this),1);this.parentElement=null;}}
  setAttribute(name,value){this.attributes[name]=String(value);}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
  dispatchEvent(event){for(const fn of this.listeners[event.type]||[])fn(event);return true;}
  click(){this.dispatchEvent({type:'click',preventDefault(){}});}
  querySelector(){return null;}
  reset(){this.dispatchEvent({type:'reset',preventDefault(){}});}
}
const tree=root=>[root,...root.children.flatMap(tree)];
const byClass=(root,cls)=>tree(root).filter(x=>x.className?.split(' ').includes(cls));
const field=(root,name)=>tree(root).find(x=>x.attributes['aria-label']===name||x.parentElement?.tagName==='LABEL'&&x.parentElement._text===name);
const button=(root,text)=>tree(root).find(x=>x.tagName==='BUTTON'&&x.textContent===text);
const change=(input,value)=>{input.value=value;input.dispatchEvent({type:'change',preventDefault(){}});};
const edit=(input,value)=>{input.value=value;input.dispatchEvent({type:'input',preventDefault(){}});};
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const row=(n,overrides={})=>({id:uuid(n),project_id:first,author_id:'other',purpose:'Synthetic expense '+n,
  amount_eur_cents:599,submitted_at:'2026-12-01T10:00:00Z',state:'submitted',receipt_filename:'synthetic.png',...overrides});

async function harness({rows=[],projects=[{project_id:first,label:'Synthetic project',can_review:true}],rpc:custom,invoke,storage,uid='reviewer',people=[],onExpensesChanged=()=>{}}={}){
  const root=new Element('main');root._connected=true;
  const calls=[];let currentUser=uid;
  class FixedDate extends Date {constructor(...args){super(...(args.length?args:['2026-12-02T15:00:00Z']));}}
  const client={rpc:async(name,args)=>{
    calls.push([name,args]);
    if(custom){const result=await custom(name,args);if(result!==undefined)return result;}
    let data=[];
    if(name==='gi_real_workspace_enabled')data=false;
    if(name==='gi_real_expense_workspace_enabled')data=true;
    if(name==='gi_receipt_inbox_enabled')data=false;
    if(name==='gi_real_my_expense_projects')data=projects;
    if(name==='gi_real_project_expenses')data=rows.filter(x=>x.id>(args.p_after||'')).slice(0,25);
    return {data,error:null};
  },auth:{getSession:async()=>({data:{session:{user:{id:currentUser},access_token:'synthetic'}}})},
  functions:{invoke:invoke??(async()=>({data:{status:'not_claimed'}}))},storage};
  const context={window:{},document:{createElement:tag=>new Element(tag),createTextNode:text=>{const el=new Element('#text');el.textContent=text;return el;}},
    Date:FixedDate,Intl,crypto:webcrypto,queueMicrotask,Event,Uint8Array,Blob,File,URL,btoa,atob,setTimeout,TextDecoder,TextEncoder};
  runInNewContext(source,context);
  const ui=context.window.giRealCases({client,user:()=>({id:currentUser}),isStaff:()=>true,volunteers:()=>people,onExpensesChanged,root});
  await ui.open();await settle();
  return {root,ui,calls,setUser:id=>{currentUser=id;}};
}

test('expense summaries start collapsed, retain review drafts and do not request originals',async()=>{
  const h=await harness({rows:[row(1),row(2,{submitted_at:'2026-11-30T21:59:59Z'}),row(3,{project_id:second})]});
  const items=byClass(h.root,'expense-item');
  assert.equal(items.length,2);assert.ok(items.every(x=>x.open===false));
  assert.match(items[0].children[0].textContent,/Synthetic expense 1/);
  assert.match(items[0].children[0].textContent,/5,99 €/);
  assert.ok(h.calls.filter(([name])=>name==='gi_real_project_expenses').every(([,args])=>args.p_id===null));
  const note=field(items[0],'Peržiūros pastaba');edit(note,'Unfinished review');items[0].open=true;
  change(field(h.root,'Pateikimo laikotarpis'),'previous');await settle();
  assert.equal(items[0].hidden,true);assert.equal(items[1].hidden,false);
  change(field(h.root,'Pateikimo laikotarpis'),'month');await settle();
  assert.equal(items[0].hidden,false);assert.equal(items[0].open,true);assert.equal(note.value,'Unfinished review');
  assert.equal(byClass(h.root,'expense-item')[0],items[0]);
});

test('submission date filtering uses Lithuania midnight, Monday week and inclusive custom dates',async()=>{
  const h=await harness({rows:[row(1,{submitted_at:'2026-11-30T21:59:59Z'}),row(2,{submitted_at:'2026-11-30T22:00:00Z'}),
    row(3,{submitted_at:'2026-11-29T22:00:00Z'}),row(4,{submitted_at:null})]});
  const visible=()=>byClass(h.root,'expense-item').filter(x=>!x.hidden).map(x=>x.children[0].textContent);
  change(field(h.root,'Pateikimo laikotarpis'),'month');await settle();
  assert.equal(visible().length,1);assert.match(visible()[0],/expense 2/);
  change(field(h.root,'Pateikimo laikotarpis'),'week');await settle();assert.equal(visible().length,3);
  change(field(h.root,'Pateikimo laikotarpis'),'custom');change(field(h.root,'Pateikta nuo'),'2026-12-01');change(field(h.root,'Pateikta iki'),'2026-12-01');await settle();
  assert.equal(visible().length,1);
  change(field(h.root,'Pateikta nuo'),'2026-12-02');await settle();assert.equal(visible().length,0);
  assert.match(h.root.textContent,/Patikrinkite laikotarpį/);
});

test('filtered UUID pages continue past empty matches and disclose bounded incomplete coverage',async()=>{
  const rows=Array.from({length:400},(_,i)=>row(i+1,{submitted_at:i===360?'2026-12-02T12:00:00Z':'2026-11-20T12:00:00Z'}));
  const h=await harness({rows});
  assert.equal(h.calls.filter(([n])=>n==='gi_real_project_expenses').length,5);
  change(field(h.root,'Pateikimo laikotarpis'),'month');await settle();
  assert.equal(h.calls.filter(([n])=>n==='gi_real_project_expenses').length,10);
  assert.equal(byClass(h.root,'expense-item').filter(x=>!x.hidden).length,0);
  assert.match(h.root.textContent,/Sąrašas dar ne visas/);
  button(h.root,'Ieškoti daugiau šiuo laikotarpiu').click();await settle();
  assert.equal(byClass(h.root,'expense-item').filter(x=>!x.hidden).length,1);
  assert.match(h.root.textContent,/Sąrašas dar ne visas/);
  button(h.root,'Ieškoti daugiau šiuo laikotarpiu').click();await settle();
  assert.match(h.root.textContent,/Rodoma išlaidų: 1\./);
  assert.equal(button(h.root,'Ieškoti daugiau šiuo laikotarpiu').hidden,true);
});

test('late expense responses after a project or user switch never render',async()=>{
  let release;
  const h=await harness({projects:[{project_id:first,label:'First',can_review:true},{project_id:second,label:'Second',can_review:true}],
    rpc:(name,args)=>name==='gi_real_project_expenses'&&args.p_project===first?new Promise(resolve=>{release=resolve;}):undefined});
  change(field(h.root,'Rodyti išlaidas'),first);await settle();
  change(field(h.root,'Rodyti išlaidas'),second);await settle();
  release({data:[row(1)],error:null});await settle();assert.equal(byClass(h.root,'expense-item').length,0);
  change(field(h.root,'Rodyti išlaidas'),first);await settle();h.setUser('different');
  release({data:[row(2)],error:null});await settle();assert.equal(byClass(h.root,'expense-item').length,0);
});

test('repeated server cursor stops the batch and does not create duplicate cards',async()=>{
  const repeated=Array.from({length:25},(_,i)=>row(i+1));
  const h=await harness({rpc:(name)=>name==='gi_real_project_expenses'?{data:repeated,error:null}:undefined});
  assert.equal(h.calls.filter(([n])=>n==='gi_real_project_expenses').length,2);
  change(field(h.root,'Pateikimo laikotarpis'),'month');await settle();
  assert.equal(h.calls.filter(([n])=>n==='gi_real_project_expenses').length,3);
  assert.equal(byClass(h.root,'expense-item').length,25);
  assert.match(h.root.textContent,/Nepavyko įkelti viso sąrašo/);
});

test('separate fuel route and purpose retain confirmation and exact stored journey snapshots',async()=>{
  const saved={journey_id:uuid(98),vehicle_id:car,purpose:'Synthetic purpose',travel:{route:'A – B – A',travel_on:'2026-12-01',confirmed:true}};
  const h=await harness({uid:'submitter',projects:[{project_id:first,label:'Synthetic',can_submit:true,can_review:false}],
    rpc:(name)=>{
      if(name==='gi_real_workspace_receipt_projects')return {data:[first],error:null};
      if(name==='gi_real_workspace_receipt_vehicles')return {data:[{vehicle_id:car,label:'Synthetic car'}],error:null};
      if(name==='gi_real_workspace_receipt_journeys')return {data:[saved],error:null};
    }});
  change(field(h.root,'Kvito kategorija'),'fuel');await settle();
  const route=field(h.root,'Maršrutas'),purpose=field(h.root,'Kelionės tikslas');
  edit(route,'New A – New B');edit(purpose,'Different purpose');
  edit(route,'Revised A – B');
  edit(field(h.root,'Išvykimo vieta'),'A');assert.equal(route.disabled,true);
  edit(field(h.root,'Išvykimo vieta'),'');assert.equal(route.disabled,false);
  change(field(h.root,'Patvirtinta kelionė'),saved.journey_id);
  assert.equal(route.value,saved.travel.route);assert.equal(purpose.value,saved.purpose);
  assert.equal(route.readOnly,true);assert.equal(purpose.readOnly,true);
  change(field(h.root,'Patvirtinta kelionė'),'');
  assert.equal(route.value,'');assert.equal(purpose.value,'');assert.equal(route.readOnly,false);
  assert.equal(h.calls.some(([name])=>name==='gi_real_submit_workspace_receipt'),false);
});

test('fuel submit keeps route separate, rejects blank route and reuses an ambiguous write unchanged',async()=>{
  let lost=true;
  const h=await harness({uid:'submitter',projects:[{project_id:first,label:'Synthetic',can_submit:true,can_review:false}],
    rpc:(name,args)=>{
      if(name==='gi_real_workspace_receipt_projects')return {data:[first],error:null};
      if(name==='gi_real_workspace_receipt_vehicles')return {data:[{vehicle_id:car,label:'Synthetic car'}],error:null};
      if(name==='gi_real_submit_workspace_receipt'){
        if(lost){lost=false;return {data:null,error:new Error('Synthetic response lost')};}
        return {data:args.p_id,error:null};
      }
    }});
  change(field(h.root,'Kvito kategorija'),'fuel');await settle();
  edit(field(h.root,'Suma (EUR)'),'35,92');edit(field(h.root,'Kelionės tikslas'),'Synthetic field visit');
  const bytes=new TextEncoder().encode('%PDF-1.4\nSynthetic receipt\n%%EOF\n');
  field(h.root,'Čekio nuotrauka arba PDF').files=[{name:'synthetic.pdf',type:'application/pdf',size:bytes.length,arrayBuffer:async()=>bytes.buffer}];
  edit(field(h.root,'Kvito data'),'2026-12-01');
  edit(field(h.root,'Kuro kiekis (l)'),'35,420');
  const form=byClass(h.root,'expense-intake')[0].children.find(x=>x.tagName==='FORM');
  form.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  assert.equal(h.calls.some(([name])=>name==='gi_real_submit_workspace_receipt'),false);
  edit(field(h.root,'Maršrutas'),'Synthetic A – B – A');
  form.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  const firstWrite=h.calls.find(([name])=>name==='gi_real_submit_workspace_receipt')[1];
  assert.equal(firstWrite.p_purpose,'Synthetic field visit');assert.equal(firstWrite.p_travel.route,'Synthetic A – B – A');
  assert.equal(firstWrite.p_travel.distance_m,undefined);assert.equal(firstWrite.p_request_compensation,false);
  assert.equal(firstWrite.p_travel.fuel_litres,35.42);assert.equal(firstWrite.p_expected_user,'submitter');
  assert.equal(field(h.root,'Maršrutas').parentElement.parentElement.parentElement.disabled,true);
  form.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  const writes=h.calls.filter(([name])=>name==='gi_real_submit_workspace_receipt');
  assert.equal(writes.length,2);assert.deepEqual(writes[1][1],firstWrite);
});

test('switching project clears the separate trip route and purpose and invalidates confirmation',async()=>{
  const h=await harness({uid:'submitter',projects:[{project_id:first,label:'First',can_submit:true},{project_id:second,label:'Second',can_submit:true}],
    rpc:(name,args)=>{
      if(name==='gi_real_workspace_receipt_projects')return {data:[first,second],error:null};
      if(name==='gi_real_workspace_receipt_vehicles')return {data:[{vehicle_id:car,label:'Synthetic car'}],error:null};
    }});
  change(field(h.root,'Projektas'),first);change(field(h.root,'Kvito kategorija'),'fuel');await settle();
  edit(field(h.root,'Maršrutas'),'A – B');edit(field(h.root,'Kelionės tikslas'),'Field visit');
  change(field(h.root,'Projektas'),second);await settle();
  assert.equal(field(h.root,'Maršrutas').value,'');assert.equal(field(h.root,'Kelionės tikslas').value,'');
});

test('intake is visible with one private file picker, and history waits for opening',async()=>{
  const h=await harness({projects:[{project_id:first,label:'Synthetic',can_submit:true,can_review:true}]});
  const intake=byClass(h.root,'expense-intake')[0],history=byClass(h.root,'expense-review')[0];
  const form=intake.children.find(x=>x.tagName==='FORM');
  assert.equal(intake.tagName,'DIV');
  assert.equal(form.children[0].children[0].type,'file');
  assert.equal(history.open,false);
  assert.ok(!h.calls.some(([name])=>name==='gi_real_project_expenses'));
  history.open=true;history.dispatchEvent({type:'toggle'});await settle();
  assert.ok(h.calls.some(([name])=>name==='gi_real_project_expenses'));
});

test('one scan opt-in prefills editable non-fuel fields; compensation is optional and creates no trip',async()=>{
  const events=[];
  const h=await harness({uid:'submitter',projects:[{project_id:first,label:'Synthetic',can_submit:true}],
    invoke:async(name,options)=>{
      events.push([name,options]);
      return name==='receipt-scan'?{data:{suggestions:{receipt_on:'2026-12-01',amount_eur_cents:599,
        currency:'EUR',category:'non_fuel',item_summary:'Laidas'}}}:{data:{status:'drive_stored'}};
    },rpc:(name,args)=>{
      if(name==='gi_real_workspace_receipt_projects')return {data:[first],error:null};
      if(name==='gi_real_submit_workspace_receipt')return {data:args.p_id,error:null};
    }});
  const bytes=new TextEncoder().encode('%PDF-1.4\nSynthetic receipt\n%%EOF\n');
  const picker=field(h.root,'Čekio nuotrauka arba PDF');
  picker.files=[{name:'synthetic.pdf',type:'application/pdf',size:bytes.length,arrayBuffer:async()=>bytes.buffer}];
  picker.dispatchEvent({type:'change'});await settle();
  assert.equal(events.length,0);
  assert.equal(field(h.root,'Maršrutas').parentElement.parentElement.hidden,true);
  button(h.root,'Sutinku siųsti „OpenAI“ ir nuskaityti').click();await settle();
  assert.equal(events.length,1);assert.equal(events[0][0],'receipt-scan');
  assert.equal(field(h.root,'Suma (EUR)').value,'5.99');
  assert.equal(field(h.root,'Kvito data').value,'2026-12-01');
  assert.equal(field(h.root,'Išlaidų paskirtis').value,'Laidas');
  const compensation=field(h.root,'Prašau kompensacijos');
  assert.equal(compensation.checked,false);compensation.checked=true;
  edit(field(h.root,'Išlaidų paskirtis'),'Laidas įrangai');
  byClass(h.root,'expense-intake')[0].children.find(x=>x.tagName==='FORM').dispatchEvent({type:'submit',preventDefault(){}});
  await settle();
  const [,args]=h.calls.find(([name])=>name==='gi_real_submit_workspace_receipt');
  assert.equal(args.p_request_compensation,true);assert.equal(args.p_kind,'non_fuel');
  assert.equal(args.p_purpose,'Laidas įrangai');assert.equal(args.p_travel.receipt_confirmed,true);
  assert.equal(args.p_travel.travel_on,undefined);assert.equal(args.p_travel.vehicle_id,undefined);
  assert.equal(events[1][0],'receipt-workspace');
});

const inboxProjects=[
  {project_id:first,label:'Synthetic general',can_submit:true,can_review:true,is_default:true,auto_approve_own:true},
  {project_id:second,label:'Synthetic project',can_submit:true,can_review:true,is_default:false,auto_approve_own:true}
];
const inboxRpc=(name,args)=>{
  if(name==='gi_receipt_inbox_enabled')return {data:true,error:null};
  if(name==='gi_real_workspace_receipt_projects')return {data:[first,second],error:null};
  if(name==='gi_real_reserve_receipt')return {data:args.p_id,error:null};
};
const tick=async()=>{await new Promise(resolve=>setImmediate(resolve));await settle();};
const until=async(predicate)=>{for(let i=0;i<100&&!predicate();i++)await tick();assert.ok(predicate(),'operation completed');};
const receiptFile=()=>new File(['%PDF-1.4\nSynthetic receipt\n%%EOF\n'],'synthetic.pdf',{type:'application/pdf'});
const submitForm=root=>byClass(root,'expense-intake')[0].children.find(x=>x.tagName==='FORM').dispatchEvent({type:'submit',preventDefault(){}});

test('one receipt action defaults to general expenses and makes project assignment optional',async()=>{
  const writes=[],uploads=[];
  const h=await harness({projects:inboxProjects,rpc:inboxRpc,
    storage:{from:bucket=>({upload:async(path,file,options)=>{uploads.push({bucket,path,file,options});return {error:null};}})},
    invoke:async(name,options)=>{writes.push(options.body.inboxSubmit);return {data:{id:options.body.inboxSubmit.p_id,state:'queued',duplicate:false,approved:false,approval_state:'pending'}};}});
  const project=field(h.root,'Projektas'),related=field(h.root,'Išlaida susijusi su projektu');
  assert.equal(related.checked,false);assert.equal(project.value,first);assert.equal(project.parentElement.hidden,true);
  assert.equal(button(h.root,'Pateikti be automatinio nuskaitymo'),undefined);
  assert.equal(field(h.root,'Suma (EUR)'),undefined);assert.equal(field(h.root,'Kvito data'),undefined);
  related.checked=true;related.dispatchEvent({type:'change'});
  assert.equal(project.parentElement.hidden,false);assert.equal(project.value,'');
  const original=receiptFile();field(h.root,'Čekio nuotrauka arba PDF').files=[original];
  edit(field(h.root,'Pirkimo paskirtis'),'Synthetic equipment');
  submitForm(h.root);await settle();assert.equal(writes.length,0);assert.match(h.root.textContent,/Pasirinkite projektą/);
  change(project,second);submitForm(h.root);
  await until(()=>writes.length===1&&button(h.root,'Pateikti kvitą')?.disabled===false);
  assert.equal(writes[0].p_project,second);assert.equal(writes[0].p_allow_scan,true);
  assert.equal(writes[0].p_purpose,'Synthetic equipment');assert.equal(writes[0].p_route,null);
  assert.equal(uploads.length,1);assert.notEqual(uploads[0].file,original);assert.equal(uploads[0].options.upsert,false);
  assert.deepEqual(await uploads[0].file.arrayBuffer(),await original.arrayBuffer());
  assert.equal(uploads[0].file.name,original.name);assert.equal(uploads[0].file.type,original.type);
  assert.equal(related.checked,false);assert.equal(project.value,first);assert.equal(project.parentElement.hidden,true);
  assert.match(h.root.textContent,/Jį patvirtins vadovas/);
});

test('lost inbox reply retries the same stored original and shows server-confirmed director approval',async()=>{
  const writes=[],uploads=[];let lost=true;
  const h=await harness({projects:inboxProjects,rpc:inboxRpc,
    storage:{from:bucket=>({upload:async(path,file)=>{uploads.push({bucket,path,file});return {error:null};}})},
    invoke:async(name,options)=>{
      writes.push(options.body.inboxSubmit);
      if(lost){lost=false;return {error:Error('Synthetic lost reply')};}
      return {data:{id:options.body.inboxSubmit.p_id,state:'queued',duplicate:false,approved:true,approval_state:'approved'}};
    }});
  field(h.root,'Čekio nuotrauka arba PDF').files=[receiptFile()];edit(field(h.root,'Pirkimo paskirtis'),'Synthetic purchase');
  submitForm(h.root);await until(()=>!!button(h.root,'Pakartoti tą patį pateikimą'));
  assert.equal(field(h.root,'Išlaida susijusi su projektu').disabled,true);
  assert.equal(field(h.root,'Pirkimo paskirtis').disabled,true);
  submitForm(h.root);await until(()=>writes.length===2&&!!button(h.root,'Pateikti kvitą'));
  assert.deepEqual(writes[0],writes[1]);assert.equal(uploads.length,1);
  assert.match(h.root.textContent,/automatiškai patvirtintas/);
  assert.doesNotMatch(h.root.textContent,/Jį patvirtins vadovas/);
});

test('mobile original is read once and upload receives the same verified bytes',async()=>{
  const bytes=new TextEncoder().encode('%PDF-1.4\nSynthetic mobile original\n%%EOF\n');
  let reads=0,uploaded=null;
  const h=await harness({projects:inboxProjects,rpc:inboxRpc,
    storage:{from:()=>({upload:async(path,file)=>{uploaded=new Uint8Array(await file.arrayBuffer());return {error:null};}})},
    invoke:async(name,options)=>({data:{id:options.body.inboxSubmit.p_id,state:'queued',duplicate:false,approved:true}})});
  field(h.root,'Čekio nuotrauka arba PDF').files=[{name:'synthetic-mobile.pdf',type:'application/pdf',size:bytes.length,
    arrayBuffer:async()=>{if(++reads>1)throw Error('Provider no longer readable');return bytes.buffer;}}];
  edit(field(h.root,'Pirkimo paskirtis'),'Synthetic mobile purchase');submitForm(h.root);
  await until(()=>!!uploaded&&button(h.root,'Pateikti kvitą')?.disabled===false);
  assert.equal(reads,1);assert.deepEqual(uploaded,bytes);
  assert.match(h.root.textContent,/automatiškai patvirtintas/);
});

test('unavailable module permission read does not become a false permission or discard an expense draft',async()=>{
  let unavailable=false;
  const h=await harness({projects:inboxProjects,rpc:(name,args)=>{
    if(unavailable&&name==='gi_real_expense_workspace_enabled')return {error:{message:'Load failed'}};
    return inboxRpc(name,args);
  }});
  const purpose=field(h.root,'Pirkimo paskirtis');edit(purpose,'Synthetic unfinished purchase');
  unavailable=true;await assert.rejects(h.ui.gate());
  assert.equal(field(h.root,'Pirkimo paskirtis'),purpose);assert.equal(purpose.value,'Synthetic unfinished purchase');
});

test('director own receipt data can be repaired while approval remains clearly complete',async()=>{
  const h=await harness({projects:[inboxProjects[0]],rpc:(name,args)=>{
    if(name==='gi_receipt_inbox_list')return {data:[{id:uuid(71),purpose:'Synthetic own receipt',state:'review',
      path:uuid(72),verified:true,own_submission:true,can_confirm:true,approved:true,approval_state:'approved',
      suggestion:{date:'2026-12-01',cents:599,litres:null},reason:'missing_litres'}],error:null};
    return inboxRpc(name,args);
  }});
  const history=byClass(h.root,'expense-review')[0];history.open=true;history.dispatchEvent({type:'toggle'});await settle();
  assert.match(h.root.textContent,/Patvirtinta · reikia papildyti duomenis/);
  assert.ok(button(h.root,'Išsaugoti kvito duomenis'));
  assert.ok(button(h.root,'Atšaukti'));
  assert.equal(field(h.root,'Suma iš kvito (EUR)').value,'5,99');
  assert.doesNotMatch(h.root.textContent,/kitas įgaliotas projekto peržiūrėtojas/);
});

test('review controls require explicit server permission even for a staff-looking client',async()=>{
  const h=await harness({projects:[inboxProjects[0]],rpc:(name,args)=>{
    if(name==='gi_receipt_inbox_list')return {data:[{id:uuid(71),purpose:'Synthetic restricted receipt',state:'review',
      path:uuid(72),verified:true,own_submission:true,can_confirm:false,approved:false,approval_state:'pending'}],error:null};
    return inboxRpc(name,args);
  }});
  const history=byClass(h.root,'expense-review')[0];history.open=true;history.dispatchEvent({type:'toggle'});await settle();
  assert.match(h.root.textContent,/Laukia patvirtinimo/);
  assert.equal(button(h.root,'Patvirtinti kvito duomenis'),undefined);
  assert.equal(button(h.root,'Išsaugoti kvito duomenis'),undefined);
  assert.equal(button(h.root,'Atmesti kvitą'),undefined);
});

test('rejecting an inbox receipt keeps the reason through an ambiguous response and ends review',async()=>{
  let declined=false,lost=true;
  const h=await harness({projects:[inboxProjects[0]],rpc:(name,args)=>{
    if(name==='gi_receipt_inbox_list')return {data:[{id:uuid(71),purpose:'Synthetic rejected receipt',state:declined?'declined':'review',
      path:uuid(72),verified:true,own_submission:false,submitter_name:'Synthetic volunteer',can_confirm:!declined,approved:false,approval_state:declined?'declined':'pending',
      decline_note:declined?'Synthetic wrong purchase':null}],error:null};
    if(name==='gi_receipt_inbox_decline'){
      if(lost){lost=false;return {error:Error('Synthetic lost rejection reply')};}
      declined=true;return {data:true,error:null};
    }
    return inboxRpc(name,args);
  }});
  const history=byClass(h.root,'expense-review')[0];history.open=true;history.dispatchEvent({type:'toggle'});await settle();
  assert.match(h.root.textContent,/Pateikė: Synthetic volunteer/);
  const reject=button(h.root,'Atmesti kvitą'),rejectForm=reject.parentElement;
  rejectForm.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  assert.equal(h.calls.filter(([name])=>name==='gi_receipt_inbox_decline').length,0);
  edit(field(h.root,'Atmetimo priežastis'),'Synthetic wrong purchase');
  rejectForm.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  assert.ok(button(h.root,'Pakartoti atmetimą'));assert.equal(field(h.root,'Atmetimo priežastis').disabled,true);
  rejectForm.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  const calls=h.calls.filter(([name])=>name==='gi_receipt_inbox_decline');
  assert.equal(calls.length,2);assert.deepEqual(calls[0][1],calls[1][1]);
  assert.equal(button(h.root,'Patvirtinti kvito duomenis'),undefined);
  assert.equal(button(h.root,'Atmesti kvitą'),undefined);
  assert.match(h.root.textContent,/Atmetimo priežastis: Synthetic wrong purchase/);
});

test('fuel receipt review accepts an absent optional litre value',async()=>{
  const decisions=[];
  const h=await harness({projects:[inboxProjects[0]],invoke:async(name,options)=>{
    decisions.push(options.body.inboxReview);return {data:{status:'posted'}};
  },rpc:(name,args)=>{
    if(name==='gi_receipt_inbox_list')return {data:decisions.length?[]:[{id:uuid(71),purpose:'Synthetic fuel',state:'review',route:'Synthetic A – B',
      path:uuid(72),verified:true,own_submission:false,can_confirm:true,approved:false,approval_state:'pending',
      suggestion:{date:'2026-12-01',cents:599,litres:null}}],error:null};
    return inboxRpc(name,args);
  }});
  const history=byClass(h.root,'expense-review')[0];history.open=true;history.dispatchEvent({type:'toggle'});await settle();
  assert.equal(field(h.root,'Litrai iš kvito').placeholder,'Neprivaloma');
  button(h.root,'Patvirtinti kvito duomenis').parentElement.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  assert.equal(decisions.length,1);assert.equal(decisions[0].p_litres,null);
  assert.equal(decisions[0].p_cents,599);assert.equal(decisions[0].p_date,'2026-12-01');
});


test('approval and volunteer filters include inbox and posted expenses without hiding pending entries',async()=>{
  const alpha=uuid(90),beta=uuid(91);
  const pendingInbox={id:uuid(72),author_id:beta,submitter_name:'Synthetic beta',purpose:'Pending inbox',state:'review',
    own_submission:false,can_confirm:false,approved:false,approval_state:'pending',submitted_at:'2026-12-01T09:00:00Z'};
  const approvedInbox={...pendingInbox,id:uuid(73),author_id:alpha,submitter_name:'Synthetic alpha',purpose:'Approved inbox',approved:true,approval_state:'approved'};
  const h=await harness({projects:[{...inboxProjects[0],can_submit:false}],rows:[
    row(1,{author_id:alpha,submitter_name:'Synthetic alpha',purpose:'Pending alpha'}),
    row(2,{author_id:beta,submitter_name:'Synthetic beta',purpose:'Approved beta',state:'accepted',submitted_at:'2026-12-02T12:00:00Z'}),
    row(3,{author_id:alpha,submitter_name:'Synthetic alpha',purpose:'Rejected alpha',state:'declined'})
  ],rpc:(name,args)=>name==='gi_receipt_inbox_list'?{data:[approvedInbox,pendingInbox],error:null}:inboxRpc(name,args)});
  const visible=()=>byClass(h.root,'expense-item').filter(x=>!x.hidden).map(x=>x.children[0].textContent);
  const approval=field(h.root,'Išlaidų būsena'),person=field(h.root,'Savanoris');
  assert.equal(approval.value,'pending');assert.equal(person.parentElement.hidden,false);
  assert.deepEqual(visible().map(x=>x.startsWith('Pending')), [true,true]);
  assert.equal(visible().length,2);
  assert.doesNotMatch(h.root.textContent,/Projekto išlaidos\. Sprendimas neatlieka mokėjimo/);
  change(person,beta);assert.equal(visible().length,1);assert.match(visible()[0],/Pending inbox/);
  change(approval,'accepted');assert.equal(visible().length,1);assert.match(visible()[0],/Approved beta/);
  change(person,alpha);assert.equal(visible().length,1);assert.match(visible()[0],/Approved inbox/);
  change(approval,'declined');assert.equal(visible().length,1);assert.match(visible()[0],/Rejected alpha/);
  change(approval,'all');change(person,'');
  assert.equal(visible().length,5);assert.ok(visible()[0].startsWith('Pending'));assert.ok(visible()[1].startsWith('Pending'));
  change(person,alpha);button(h.root,'Atnaujinti sąrašą').click();await settle();
  assert.equal(field(h.root,'Savanoris').value,alpha);assert.equal(visible().length,3);
});

test('a confirmed decision leaves the pending list and notifies navigation exactly once',async()=>{
  let changed=0;
  const h=await harness({rows:[row(1)],onExpensesChanged:()=>{changed++;},rpc:(name)=>
    name==='gi_real_review_expense'?{data:true,error:null}:undefined});
  const item=byClass(h.root,'expense-item')[0];
  change(field(item,'Sprendimas'),'accepted');edit(field(item,'Peržiūros pastaba'),'Synthetic approval');
  button(item,'Įrašyti sprendimą').parentElement.dispatchEvent({type:'submit',preventDefault(){}});await settle();
  assert.equal(item.hidden,true);assert.equal(changed,1);
  change(field(h.root,'Išlaidų būsena'),'accepted');assert.equal(item.hidden,false);
  assert.match(item.children[0].textContent,/Priimta/);assert.equal(button(item,'Įrašyti sprendimą'),undefined);
});

test('ordinary submitters cannot filter other volunteers or reveal their expenses',async()=>{
  const h=await harness({uid:'submitter',projects:[{project_id:first,label:'Synthetic',can_submit:true,can_review:false}],
    rows:[row(1,{author_id:'submitter',state:'accepted'}),row(2,{author_id:'other'})]});
  const history=byClass(h.root,'expense-review')[0];history.open=true;history.dispatchEvent({type:'toggle'});await settle();
  const person=field(h.root,'Savanoris');assert.equal(person.disabled,true);assert.equal(person.parentElement.hidden,true);
  assert.equal(byClass(h.root,'expense-item').length,1);assert.equal(byClass(h.root,'expense-item')[0].hidden,true);
  change(field(h.root,'Išlaidų būsena'),'accepted');assert.equal(byClass(h.root,'expense-item')[0].hidden,false);
});
