// Read-only CI completion gate. No AI calls, credentials, commits or deployment.
export const repo='Giriu-inspekcija/giriu-inspekcija-app';
export const branch='feat/stage2c-case-management-20261129';
export const required=['.github/workflows/ci.yml','.github/workflows/pilot-acceptance.yml','.github/workflows/gi-time-project-defaults.yml'];
const fullSha=s=>typeof s==='string'&&/^[0-9a-f]{40}$/.test(s);
const path=r=>String(r?.path||'').split('@')[0];
const trusted=(r,sha)=>r?.event==='pull_request'&&r.head_sha===sha&&r.head_branch===branch&&r.head_repository?.full_name===repo&&r.repository?.full_name===repo&&required.includes(path(r));
export function decide({pr,event,runs,control,claimedHead=null}){
 const skip=reason=>({action:'WAIT',reason});
 if(pr?.number!==94||pr.state!=='open'||!pr.draft||pr.head?.ref!==branch||pr.head?.repo?.full_name!==repo||pr.base?.ref!=='main'||!fullSha(pr.head?.sha))return skip('UNTRUSTED_PR');
 const sha=pr.head.sha;
 if(control?.status!=='free')return skip('CONTROL_HELD');
 if(!trusted(event,sha)||event.status!=='completed')return skip('STALE_OR_UNTRUSTED_EVENT');
 if(claimedHead===sha)return skip('ALREADY_CLAIMED');
 const latest=required.map(p=>(runs||[]).filter(r=>trusted(r,sha)&&path(r)===p).sort((a,b)=>Number(b.id)-Number(a.id)||Number(b.run_attempt)-Number(a.run_attempt))[0]);
 if(latest.some(r=>!r||r.status!=='completed'))return skip('CI_INCOMPLETE');
 if(!latest.some(r=>r.id===event.id&&r.run_attempt===event.run_attempt))return skip('SUPERSEDED_ATTEMPT');
 const evidence=latest.map(r=>({id:r.id,path:path(r),conclusion:r.conclusion}));
 if(latest.some(r=>!['success','failure'].includes(r.conclusion)))return {action:'BLOCKED',reason:'CI_CANCELLED_OR_UNEXPECTED',sha,evidence};
 return {action:latest.some(r=>r.conclusion==='failure')?'REPAIR':'NEXT_PACKAGE',sha,evidence};
}

// Explicit one-day authorization window, not a standing schedule.
export const windowEnd='2026-11-30T13:00:00+02:00';
export const windowStart='2026-11-30T10:26:00+02:00';
export function withinWindow(now){
 const t=Date.parse(now);return Number.isFinite(t)&&t>=Date.parse(windowStart)&&t<Date.parse(windowEnd);
}
export function pollDecision({now,pr,runs,control,claimedHead=null}){
 if(!withinWindow(now))return {action:'STOP',reason:'OUTSIDE_AUTHORIZED_WINDOW'};
 const sha=pr?.head?.sha;
 const event=(runs||[]).filter(r=>trusted(r,sha)&&r.status==='completed').sort((a,b)=>Number(b.id)-Number(a.id)||Number(b.run_attempt)-Number(a.run_attempt))[0];
 if(!event)return {action:'WAIT',reason:'CI_INCOMPLETE'};
 return decide({pr,event,runs,control,claimedHead});
}
