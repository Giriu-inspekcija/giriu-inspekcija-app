import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const app=read('pilot/app.js'),map=read('pilot/incident-location.js'),thread=read('pilot/team-thread.js'),html=read('pilot/index.html');
function pick(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i+1);assert.ok(i>=0&&j>i);return s.slice(i,j);}
test('optional incident instructions retain the existing server validation and description',()=>{
 const c={};vm.runInNewContext(pick(app,'  function incidentTaskDetails(', '  function incidentPeopleOptions(')+';this.details=incidentTaskDetails;',c);
 assert.equal(c.details('  ','Miško patikros aprašymas'),'Miško patikros aprašymas');
 assert.equal(c.details('  Patikrinti leidimą  ','Įvykis'),'Patikrinti leidimą');
 assert.equal(c.details('',''),'Patikrinti susietą įvykį.');
 assert.match(app,/incidentTaskDetails\(\$\('incidentReviewDetails'\).value,desc\)/);
 assert.match(thread,/incidentTaskDetails\(data.get\('details'\),active.row.description\)/);
 assert.match(app,/incidentReviewDetails'\).required=false/);
});
test('permit preview never substitutes the start of validity for the issue date',()=>{
 const c={tr:value=>value,locale:()=> 'lt-LT'};vm.runInNewContext(pick(map,'  function attribute(', '  function protectionText(')+pick(map,'  function permitDate(', '  let permitRows=')+pick(map,'  function permitIssueField(', '  let permitSchema=')+pick(map,'  function permitPreview(', '  function permitFacts(')+';this.issue=permitIssueField;this.preview=permitPreview;',c);
 assert.equal(c.issue([{name:'galioja_nuo',alias:'Galioja nuo'},{name:'issue_dt',alias:'Leidimo išdavimo data'}]),'issue_dt');
 assert.equal(c.issue([{name:'galioja_nuo',alias:'Galioja nuo'}]),null);
 assert.equal(c.issue([{name:'bad,field',alias:'Išdavimo data'}]),null);
 assert.match(c.preview({kirtimo_rusis:'Plyni',kertamas_plotas:1.25,issue_date:Date.UTC(2026,10,20)}),/Plyni · 1.25 ha · Išduota 2026-11-20/);
 assert.match(c.preview({kirtimo_rusis:'Plyni',galioja_nuo:Date.UTC(2026,10,20)}),/Išdavimo data nenurodyta/);
 assert.match(html,/id="forestPermitPreview"/);
});
test('member filter and thread back remain explicit, user-scoped interactions',()=>{
 assert.match(app,/chooseTaskOwner\(target.id,\{navigate:true\}\)/);
 const choice=pick(app,'    ownerFilter=choice===','    searchText=\'\';dueFilter=');
 for(const [input,owner,filter] of [['mine','mine','all'],['member-id','member-id','all'],['unassigned','','unassigned'],['','','all']]){
   const context={choice:input};vm.runInNewContext(choice,context);
   assert.deepEqual([context.ownerFilter,context.taskFilter],[owner,filter]);
 }
 assert.match(app,/taskClearOwner'\).addEventListener\('click',\(\)=>chooseTaskOwner\(''\)\)/);
 assert.match(html,/id="taskClearOwner"/);
 assert.match(thread,/trail.push\(\{kind:active.kind,id:active.id,scroll:dialog.scrollTop\}\)/);
 assert.match(thread,/if\(!trail.length\|\|!await mayLeave\(\)\)return/);
 assert.match(thread,/trail.length=0/);
 assert.match(thread,/class="thread-related"/);
});
