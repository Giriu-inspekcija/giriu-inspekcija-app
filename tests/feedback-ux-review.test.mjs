import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const html=readFileSync(new URL('../pilot/index.html',import.meta.url),'utf8');
const app=readFileSync(new URL('../pilot/app.js',import.meta.url),'utf8');
const thread=readFileSync(new URL('../pilot/team-thread.js',import.meta.url),'utf8');

test('contextual feedback opens a native-styled in-app sheet from any workspace and full case card',()=>{
  for(const id of ['quickFeedbackDialog','quickFeedbackForm','quickFeedbackContext','quickFeedbackSend','quickFeedbackClose','threadQuickFeedback','quickFeedback']){
    assert.match(html,new RegExp('id="'+id+'"'));
  }
  assert.match(app,/function openQuickFeedback\(\)/);
  assert.match(app,/if\(!dialog\.open\)dialog\.showModal\(\)/);
  assert.match(app,/threadQuickFeedback'\)\.addEventListener\('click',openQuickFeedback\)/);
  assert.match(app,/quickFeedbackForm'\)\.addEventListener\('submit'/);
  assert.match(app,/client\.from\('gi_feedback'\)\.insert/);
  assert.match(app,/if\(activePanel==='feedback'&&!mutationInFlight\)await refreshWorkspace\(\)/);
  assert.match(app,/if\(\$\('quickFeedbackDialog'\)\.open\)\$\('quickFeedbackDialog'\)\.close/);
});

test('mobile UI avoids native prompt/confirm/alert dialogs and provides tap feedback',()=>{
  assert.doesNotMatch(app,/(?:window\.)?(?:confirm|prompt|alert)\s*\(/);
  assert.doesNotMatch(thread,/(?:window\.)?(?:confirm|prompt|alert)\s*\(/);
  assert.match(html,/button:active:not\(:disabled\)/);
  assert.match(html,/#decision,#quickFeedbackDialog/);
  assert.match(html,/position:fixed;inset:auto 0 0/);
  assert.match(app,/button\.setAttribute\('aria-busy','true'\)/);
});

test('feedback queue and archive are compact by default with on-demand expansion',()=>{
  assert.match(html,/id="feedbackQueuePanel" hidden/);
  assert.match(html,/id="feedbackArchive"/);
  assert.match(html,/id="feedbackResolvedToggle"/);
  assert.match(html,/id="feedbackMore"/);
  assert.match(app,/feedbackVisibleCount=4/);
  assert.match(app,/feedback\.slice\(0,feedbackVisibleCount\)/);
  assert.match(app,/feedbackGroups\.filter\(g=>!g\.resolved_at&&g\.task_id/);
  assert.match(app,/class="feedback-item"/);
  assert.match(app,/escapeHTML\(item\.message\)|escapeHTML\(message\)/);
  assert.match(app,/feedbackVisibleCount\+=10/);
});

test('task history is collapsed and only latest five events render until expanded',()=>{
  assert.match(thread,/class="thread-events"/);
  assert.match(thread,/historyItems\(history\.slice\(0,5\)\)/);
  assert.match(thread,/data-expand-history="1"/);
  assert.match(thread,/historyItems\(active\.history\|\|\[\]\)/);
});

test('approving suggested tasks does not prompt twice and still calls authenticated RPC',()=>{
  const start=app.indexOf("$('aiProposalList').addEventListener");
  const end=app.indexOf('// ChatGPT-generated proposals',start);
  const handler=app.slice(start,end);
  assert.match(handler,/gi_task_action/);
  assert.match(handler,/p_action:'publish'/);
  assert.doesNotMatch(handler,/await ask\(/);
});

test('coordinator creates feedback-based tasks with one inline form, not sequential prompts',()=>{
  assert.match(app,/data-feedback-start/);
  assert.match(app,/data-feedback-create/);
  assert.match(app,/form\.hidden=!form\.hidden/);
  assert.match(app,/p_action:'task'/);
  assert.match(app,/gi_review_feedback_group/);
  assert.doesNotMatch(app,/Koks užduoties pavadinimas\?/);
});

test('new feedback is filtered before paging and shows its exact count inside the feedback panel',async()=>{
  const existing=Array.from({length:60},(_,i)=>({id:i,resolved_at:i%2?i+1:null,task_id:i%2?null:'task',last_report_at:100+i}));
  existing.push({id:'older',resolved_at:null,task_id:null,last_report_at:1});
  const context={FEEDBACK_PAGE_SIZE:60,feedbackAttachmentAvailable:false};
  const readPage=runInNewContext('('+app.slice(app.indexOf('async function loadNewFeedbackPage'),app.indexOf('  async function openNewFeedbackPage'))+')',Object.assign(context,{
    client:{from(table){
      assert.equal(table,'gi_feedback_review');let rows=existing.slice();
      const query={
        select(fields,opts){assert.equal(opts.count,'exact');return this;},
        is(key,value){rows=rows.filter(row=>row[key]===value);return this;},
        order(key,{ascending}){assert.equal(ascending,true);if(key==='last_report_at')rows.sort((a,b)=>a[key]-b[key]);return this;},
        range(start,end){return {count:rows.length,data:rows.slice(start,end+1)};}
      };return query;
    }}
  }));
  const result=await readPage(0);
  assert.equal(result.count,1);assert.equal(result.data[0].id,'older');
  assert.match(app,/feedbackPendingCount:\(\)=>staff\(\)\?feedbackNewCount:0/);
  assert.match(app,/feedbackQueueCount'\)\.textContent=feedbackNewCount/);
  assert.match(app,/groups=\[\.\.\.feedbackNewRows,\.\.\.linked/);
  for(let i=0;i<60;i++)existing.push({id:'new'+i,resolved_at:null,task_id:null,last_report_at:200+i});
  const first=await readPage(0),last=await readPage(1);
  assert.equal(first.count,61);assert.equal(first.data.length,60);
  assert.equal(last.count,61);assert.equal(last.data.length,1);assert.equal(last.data[0].id,'new59');
  existing.length=0;const empty=await readPage(1);assert.equal(empty.page,0);assert.equal(empty.count,0);
});
