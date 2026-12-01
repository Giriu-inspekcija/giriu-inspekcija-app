import test from 'node:test';
import assert from 'node:assert/strict';
import {repo,branch,required,decide} from '../scripts/gi-ci-continuation.mjs';
const sha='a'.repeat(40);
const sample=()=>{const runs=required.map((path,i)=>({id:i+1,run_attempt:1,path,event:'pull_request',head_sha:sha,head_branch:branch,head_repository:{full_name:repo},repository:{full_name:repo},status:'completed',conclusion:'success'}));return {pr:{number:94,state:'open',draft:true,head:{ref:branch,sha,repo:{full_name:repo}},base:{ref:'main'}},runs,event:runs[2],control:{status:'free'}}};
test('exact all-green head advances and failing head repairs',()=>{const x=sample();assert.equal(decide(x).action,'NEXT_PACKAGE');x.runs[0].conclusion='failure';assert.equal(decide(x).action,'REPAIR')});
test('pending, missing, wrong ref, old attempt and duplicate claims cannot advance',()=>{for(const alter of [x=>x.runs.pop(),x=>x.runs[0].status='in_progress',x=>x.event={...x.event,head_sha:'b'.repeat(40)},x=>x.event={...x.event,head_repository:{full_name:'other/repo'}},x=>x.runs.push({...x.event,run_attempt:2}),x=>x.claimedHead=sha,x=>x.control.status='held',x=>x.pr.draft=false]){const x=sample();alter(x);assert.equal(decide(x).action,'WAIT')}});
test('cancelled or neutral result requires intervention',()=>{const x=sample();x.runs[0].conclusion='cancelled';assert.equal(decide(x).action,'BLOCKED')});

import {pollDecision,withinWindow} from '../scripts/gi-ci-continuation.mjs';
test('five-minute fallback cannot start new work after the authorized window',()=>{
 const x=sample();assert.equal(withinWindow('2026-11-30T12:59:59+02:00'),true);
 assert.equal(withinWindow('2026-11-30T13:00:00+02:00'),false);
 assert.equal(withinWindow('2026-12-01T11:00:00+02:00'),false);
 assert.equal(pollDecision({...x,now:'2026-11-30T13:00:00+02:00'}).action,'STOP');
 assert.equal(pollDecision({...x,now:'2026-11-30T11:05:00+02:00'}).action,'NEXT_PACKAGE');
 assert.equal(pollDecision({...x,now:'2026-11-30T11:05:00+02:00',claimedHead:sha}).action,'WAIT');
 x.runs[0].status='in_progress';assert.equal(pollDecision({...x,now:'2026-11-30T11:05:00+02:00'}).action,'WAIT');
});
