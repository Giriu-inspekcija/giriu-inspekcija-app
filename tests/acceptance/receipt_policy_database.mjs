// Disposable PostgreSQL acceptance for receipt authorization. CI reuses the
// existing loopback gi_receipt_adapter database inside a rollback transaction.
// Local alternative: @electric-sql/pglite@0.3.15 in memory, or GI_PGLITE_MODULE
// pointing to that installation. Hosted databases are never accepted.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
let db;
if(process.env.GI_RECEIPT_TEST_DB_URL) {
 const address=new URL(process.env.GI_RECEIPT_TEST_DB_URL);
 assert.ok(['postgres:','postgresql:'].includes(address.protocol));
 assert.ok(['127.0.0.1','[::1]'].includes(address.hostname));
 assert.equal(address.pathname,'/gi_receipt_adapter');
 assert.equal(address.search,'');assert.equal(address.hash,'');
 const {default:postgres}=await import('postgres');
 const connection=postgres(address.href,{prepare:false,max:1,ssl:false,connect_timeout:5});
 const [server]=await connection`SELECT current_database() AS database,current_setting('server_version_num')::integer AS version`;
 assert.equal(server.database,'gi_receipt_adapter');assert.equal(Math.floor(server.version/10000),17);
 await connection.unsafe('BEGIN');
 db={exec:query=>connection.unsafe(query.replace(/^\s*(BEGIN|COMMIT);/gm,'')),
   query:async(query,args=[])=>{
     await connection.unsafe('SAVEPOINT gi_policy_assertion');
     try {return {rows:await connection.unsafe(query,args.map(value=>
       value!==null&&typeof value==='object'?connection.json(value):value))};}
     catch(error){await connection.unsafe('ROLLBACK TO SAVEPOINT gi_policy_assertion');throw error;}
     finally{await connection.unsafe('RELEASE SAVEPOINT gi_policy_assertion');}
   },
   close:async()=>{try{await connection.unsafe('ROLLBACK');}finally{await connection.end({timeout:5});}}};
} else {
 const {PGlite}=await import(process.env.GI_PGLITE_MODULE||'@electric-sql/pglite');
 db=new PGlite();
}
const migration=name=>readFile(new URL('../../supabase/migrations/'+name,import.meta.url),'utf8');
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const chief=uid(1),volunteer=uid(2),coordinator=uid(3),candidate=uid(4),pending=uid(5),
  rejected=uid(6),suspended=uid(7),worker=uid(8),newMember=uid(9),project=uid(20),otherProject=uid(21);
const sql=(query,args=[])=>db.query(query,args);
const one=async(query,args=[])=>Object.values((await sql(query,args)).rows[0]??{})[0];
const asUser=async(user)=>{
  await db.exec('RESET ROLE');
  await sql("SELECT set_config('request.jwt.claim.sub',$1,false)",[user]);
  await sql("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user,exp:9999999999})]);
  await db.exec('SET ROLE authenticated');
};
const admin=()=>db.exec('RESET ROLE');
async function submit(user,number,{fuel=false,proj=project}={}) {
  await asUser(user);
  const id=uid(number),hash=createHash('sha256').update('synthetic-'+number).digest('hex');
  const path=await one('SELECT public.gi_real_reserve_receipt($1,$2,$3,$4,$5,$6)',[proj,id,'synthetic.jpg','image/jpeg',9,hash]);
  await db.exec("SET storage.operation='object.upload'");
  await sql("INSERT INTO storage.objects(bucket_id,name,metadata,owner) VALUES('gi-real-receipts',$1,'{\"size\":9,\"mimetype\":\"image/jpeg\"}',$2)",[path,user]);
  const result=await one('SELECT public.gi_receipt_inbox_submit($1,$2,$3,$4,$5,$6)',[proj,id,'Synthetic purchase',fuel?'A – B':null,true,true]);
  await admin();
  const route=await one('SELECT route_key FROM private.gi_real_receipt_routes WHERE project_id=$1 AND user_id=$2',[proj,user]);
  const registry=await one('SELECT external_id FROM private.gi_real_project_registry WHERE project_id=$1',[proj]);
  return {id,user,path,result,route,registry,proj};
}
async function work(item,op,data=null,lease=null) {
  await admin();
  await db.exec('SET ROLE gi_receipt_recovery');
  const result=await one('SELECT private.gi_receipt_inbox_worker($1,$2,$3,$4,$5,$6,$7,$8)',
    [item.proj,item.user,item.route,item.registry,item.id,lease,op,data]);
  await admin();
  return result;
}
async function scanned(item) {
  const job=await work(item,'claim');
  assert.equal(await work(item,'verify',null,job.lease),'verified');
  assert.equal(await work(item,'reserve',null,job.lease),'reserved_batch');
  return job;
}
const extracted={category:'non_fuel',receipt_on:'2026-11-16',amount_eur_cents:599,fuel_litres:null};
try {
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE gi_receipt_recovery; CREATE ROLE gi_receipt_worker;
 CREATE SCHEMA auth; CREATE SCHEMA private; CREATE SCHEMA storage;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,email_confirmed_at timestamptz);
 CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
 CREATE TABLE public.gi_profiles(id uuid PRIMARY KEY,display_name text,role text,registration_state text);
 CREATE TABLE private.gi_access_controls(user_id uuid PRIMARY KEY,suspended boolean);
 CREATE FUNCTION private.gi_access_session_ok() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.gi_access_controls WHERE user_id=auth.uid() AND suspended) $$;
 CREATE FUNCTION private.gi_role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT role FROM public.gi_profiles WHERE id=auth.uid() AND registration_state='active' $$;
 CREATE TABLE private.gi_real_case_gate(singleton boolean PRIMARY KEY,enabled boolean,expenses_enabled boolean);
 INSERT INTO private.gi_real_case_gate VALUES(true,false,true);
 CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text,metadata jsonb,owner uuid,UNIQUE(bucket_id,name));
 ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
 GRANT INSERT,SELECT ON storage.objects TO authenticated;
 GRANT USAGE ON SCHEMA public,private,auth,storage TO authenticated;
 GRANT USAGE ON SCHEMA private TO gi_receipt_recovery;
 GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO authenticated;`);
 const base=await migration('20261201123612_gi_scoped_workspace.sql');
 await db.exec(base.slice(base.indexOf('-- Project membership'),base.indexOf('-- III.1:')));
 for(const name of ['20261202004300_receipt_scan_quota.sql','20261202154646_gi_receipt_authenticated_info_paths.sql',
  '20261202160014_gi_receipt_legacy_info_paths.sql','20261202215044_gi_fuel_route_purpose.sql',
  '20261203141500_gi_receipt_inbox.sql','20261204094856_gi_receipt_exact_kickoff.sql',
  '20261204152321_gi_receipt_review_diagnostics.sql','20261204155504_gi_receipt_ocr_batch.sql',
  '20261204164848_gi_receipt_named_review.sql']) await db.exec(await migration(name));
 for(const [id,role,state] of [[chief,'admin','active'],[volunteer,'volunteer','active'],[coordinator,'coordinator','active'],
   [candidate,'candidate','active'],[pending,'pending','active'],[rejected,'volunteer','rejected'],[suspended,'volunteer','active']]) {
  await sql('INSERT INTO auth.users VALUES($1,now())',[id]);
  await sql('INSERT INTO public.gi_profiles VALUES($1,$2,$3,$4)',[id,'Synthetic '+role,role,state]);
 }
 await sql('INSERT INTO auth.users VALUES($1,now())',[worker]);
 await sql('INSERT INTO private.gi_access_controls VALUES($1,true)',[suspended]);
 await sql('INSERT INTO private.gi_real_expense_projects VALUES($1,$2)',[project,'Synthetic general']);
 await sql("INSERT INTO private.gi_real_project_registry VALUES('synthetic-general',$1,'active')",[project]);
 await sql("INSERT INTO private.gi_real_expense_members VALUES($1,$2,'submit'),($1,$2,'review')",[project,chief]);
 await sql("INSERT INTO private.gi_real_receipt_routes VALUES($1,$2,'synthetic-chief')",[project,chief]);
 await sql("INSERT INTO private.gi_real_receipt_recovery_readers VALUES($1,$2,$3,'synthetic-chief')",[worker,project,chief]);
 await db.exec("UPDATE private.gi_receipt_inbox_config SET enabled=true,scan_until='infinity',scan_budget=1,additional_scans=100");
 await db.exec(await migration('20261204205159_gi_expense_volunteers_and_director.sql'));
 await db.exec(await migration('20261204233306_gi_monthly_shared_travel.sql'));
 await db.exec(`GRANT USAGE ON SCHEMA private TO gi_receipt_worker;
 GRANT EXECUTE ON FUNCTION private.gi_real_run_original(uuid,uuid,uuid,uuid,text,jsonb) TO gi_receipt_worker;`);
 assert.equal(await one('SELECT director_id FROM private.gi_expense_policy'),chief);
 assert.equal(await one("SELECT count(*)::int FROM private.gi_real_expense_members WHERE permission='submit'"),3);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_real_receipt_recovery_readers'),3);
 for(const [user,allowed] of [[chief,true],[volunteer,true],[coordinator,true],[candidate,false],[pending,false],[rejected,false],[suspended,false]]) {
   await asUser(user);
   assert.equal(await one('SELECT public.gi_real_expense_workspace_enabled()'),allowed);
   const projects=(await sql('SELECT * FROM public.gi_real_my_expense_projects()')).rows;
   assert.equal(projects.length,allowed?1:0);
   if(allowed)assert.deepEqual([projects[0].is_default,projects[0].can_review,projects[0].auto_approve_own],[true,user===chief,user===chief]);
 }
 await admin();
 await sql("INSERT INTO public.gi_profiles VALUES($1,'Synthetic new','pending','active')",[newMember]);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_real_expense_members WHERE user_id=$1',[newMember]),0);
 await sql("UPDATE public.gi_profiles SET role='volunteer' WHERE id=$1",[newMember]);
 assert.equal(await one("SELECT count(*)::int FROM private.gi_real_expense_members WHERE user_id=$1 AND permission='submit'",[newMember]),1);
 console.log('PASS approved/current/future volunteer access; candidates, pending, rejected and suspended denied; sole director review');

 const own=await submit(chief,100);
 assert.equal(own.result.approved,true);assert.equal(own.result.approval_state,'approved');
 const ownJob=await scanned(own);
 assert.equal(ownJob.auto_approve_own,true);assert.equal(ownJob.requires_review,false);
 assert.equal(await work(own,'post',extracted,ownJob.lease),'posted');
 const ownRow=(await sql('SELECT decision,reviewer_id,auto_approved FROM private.gi_real_expenses WHERE id=$1',[own.id])).rows[0];
 assert.deepEqual(ownRow,{decision:'accepted',reviewer_id:chief,auto_approved:true});

 const other=await submit(volunteer,101);
 assert.equal(other.result.approved,false);assert.equal(other.result.approval_state,'pending');
 const otherJob=await scanned(other);
 assert.equal(otherJob.requires_review,true);
 await asUser(worker);
 await sql("SELECT set_config('request.method','GET',false)");
 await sql("SELECT set_config('request.path',$1,false)",['/object/authenticated/gi-real-receipts/'+other.path]);
 await sql("SELECT set_config('request.headers',$1,false)",[JSON.stringify({'x-gi-receipt-lease':otherJob.lease})]);
 assert.equal((await sql('SELECT name FROM storage.objects WHERE name=$1',[other.path])).rows.length,1);
 await sql("SELECT set_config('request.headers',$1,false)",[JSON.stringify({'x-gi-receipt-lease':uid(999)})]);
 assert.equal((await sql('SELECT name FROM storage.objects WHERE name=$1',[other.path])).rows.length,0);
 await admin();
 assert.equal(await work(other,'post',extracted,otherJob.lease),null,'worker must never self-approve another member');
 assert.equal(await work(other,'suggest',{date:'2026-11-16',cents:599,litres:null,reason:null},otherJob.lease),'review');
 for(const user of [volunteer,coordinator]) {
   await asUser(user);
   await assert.rejects(()=>sql('SELECT public.gi_receipt_inbox_review($1,$2,$3,$4,$5)',[project,other.id,'2026-11-16',599,null]),/unavailable/);
 }
 await asUser(chief);
 const listed=await one('SELECT public.gi_receipt_inbox_list($1)',[project]);
 assert.equal(listed[0].can_confirm,true);assert.equal(listed[0].submitter_name,'Synthetic volunteer');
 assert.equal(listed[0].suggestion.cents,599);
 assert.equal(await one('SELECT public.gi_receipt_inbox_review($1,$2,$3,$4,$5)',[project,other.id,'2026-11-16',599,null]),'posted');
 await admin();
 assert.deepEqual((await sql('SELECT decision,reviewer_id,auto_approved FROM private.gi_real_expenses WHERE id=$1',[other.id])).rows[0],
   {decision:'accepted',reviewer_id:chief,auto_approved:false});
 console.log('PASS director autoapproval and mandatory director confirmation of other receipts; actual suggestion preserved');

 const fuel=await submit(chief,102,{fuel:true});
 const fuelJob=await scanned(fuel);
 assert.equal(await work(fuel,'post',{...extracted,category:'fuel'},fuelJob.lease),'posted');
 const fuelRow=(await sql('SELECT kind,travel_ready,journey_id,vehicle_id,fuel_litres FROM private.gi_real_receipt_delivery WHERE receipt_id=$1',[fuel.id])).rows[0];
 assert.deepEqual(fuelRow,{kind:'fuel',travel_ready:false,journey_id:null,vehicle_id:null,fuel_litres:null});
 assert.equal(await one("SELECT travel->>'route' FROM private.gi_real_receipt_delivery WHERE receipt_id=$1",[fuel.id]),'A – B');
 const delivery=await one("SELECT private.gi_real_run_original($1,$2,$3,NULL,'claim',NULL)",[project,fuel.id,chief]);
 assert.equal(delivery.receipt_id,fuel.id,'archive worker must accept this fuel without invented travel');
 assert.equal(delivery.travel_ready,false);
 const invoke=(op,data)=>one('SELECT private.gi_real_run_original($1,$2,$3,$4,$5,$6)',[project,fuel.id,chief,delivery.lease_id,op,data]);
 assert.equal(await invoke('pin',['SyntheticDrive','SyntheticRoot']),true);
 assert.equal(await invoke('check',null),true);
 const allocation=await invoke('reserve',{id:'SyntheticReceipt',key:JSON.stringify(['receipt-workspace:v1','expense',`${project}_${fuel.id}`]),
   binding:JSON.stringify(['SyntheticDrive','SyntheticRoot','SyntheticMonth','2026-11-16','image/jpeg',9,createHash('sha256').update('synthetic-102').digest('hex')])});
 assert.equal(allocation.id,'SyntheticReceipt');
 assert.equal(await invoke('finish',{id:'SyntheticReceipt'}),true);
 assert.equal(await one('SELECT state FROM private.gi_real_receipt_delivery WHERE receipt_id=$1',[fuel.id]),'drive_stored');
 console.log('PASS fuel archives fully with optional litres/car, keeps true fuel kind/route, and creates no invented journey');

 const repair=await submit(chief,106);
 const repairJob=await scanned(repair);
 assert.equal(await work(repair,'suggest',{date:'2026-11-16',cents:null,litres:null,reason:'missing_amount'},repairJob.lease),'review');
 await asUser(chief);
 const repairRow=(await one('SELECT public.gi_receipt_inbox_list($1)',[project])).find(r=>r.id===repair.id);
 assert.equal(repairRow.approved,true);assert.equal(repairRow.can_confirm,true);
 assert.equal(repairRow.suggestion.date,'2026-11-16');assert.equal(repairRow.reason,'missing_amount');
 assert.equal(await one('SELECT public.gi_receipt_inbox_review($1,$2,$3,$4,$5)',[project,repair.id,'2026-11-16',599,null]),'posted');
 console.log('PASS own OCR missing amount remains approved and director can complete it without another reviewer');

 const declined=await submit(volunteer,103);
 const declineJob=await scanned(declined);
 await asUser(chief);
 assert.equal(await one('SELECT public.gi_receipt_inbox_decline($1,$2,$3)',[project,declined.id,'Duplicate receipt']),true);
 await admin();
 assert.equal(await work(declined,'suggest',{reason:null,date:'2026-11-16',cents:599,litres:null},declineJob.lease),null);
 assert.equal(await work(declined,'claim'),null,'declined jobs cannot restart');
 await asUser(chief);
 const rejectedList=await one('SELECT public.gi_receipt_inbox_list($1)',[project]);
 assert.equal(rejectedList[0].approval_state,'declined');assert.equal(rejectedList[0].can_confirm,false);
 assert.equal(rejectedList[0].decline_note,'Duplicate receipt');
 await admin();
 assert.equal(await one('SELECT count(*)::int FROM private.gi_real_expenses WHERE id=$1',[declined.id]),0);
 console.log('PASS decline stops an in-flight lease, blocks posting/retry, and retains original plus decision note');

 // New genuine projects are enabled only by a trusted mapping; no client-supplied paths.
 await sql('INSERT INTO private.gi_real_expense_projects VALUES($1,$2)',[otherProject,'Synthetic grant project']);
 await sql("INSERT INTO private.gi_real_project_registry VALUES('synthetic-grant',$1,'active')",[otherProject]);
 await sql("INSERT INTO private.gi_expense_project_config(project_id,open_submission,template_route_key,root_id) VALUES($1,true,'synthetic-chief','SyntheticRoot')",[otherProject]);
 assert.equal(await one("SELECT count(*)::int FROM private.gi_real_expense_members WHERE project_id=$1 AND permission='submit'",[otherProject]),4);
 const projectOwn=await submit(chief,104,{proj:otherProject});
 const projectJob=await scanned(projectOwn);
 assert.equal(await work(projectOwn,'post',extracted,projectJob.lease),'posted');
 const job=await one('SELECT private.gi_real_claim_due_original($1,$2,$3,$4)',[otherProject,chief,projectOwn.route,projectOwn.registry]);
 assert.equal(await one("SELECT private.gi_real_run_original($1,$2,$3,$4,'pin',$5)",[otherProject,projectOwn.id,chief,job.lease_id,[null,'WrongRoot']]),null);
 assert.equal(await one("SELECT private.gi_real_run_original($1,$2,$3,$4,'pin',$5)",[otherProject,projectOwn.id,chief,job.lease_id,[null,'SyntheticRoot']]),true);
 const routes=await one('SELECT private.gi_receipt_routes(NULL,NULL)');
 const configured=routes.find(r=>r.projectId===otherProject&&r.ownerId===volunteer);
 assert.equal(configured.rootId,'SyntheticRoot');assert.equal(configured.driveId,null);
 assert.equal(configured.templateRouteKey,'synthetic-chief');
 assert.equal(await one("SELECT has_function_privilege('authenticated','private.gi_receipt_routes(uuid,uuid)','EXECUTE')"),false);
 assert.equal(await one("SELECT has_function_privilege('anon','public.gi_receipt_inbox_decline(uuid,uuid,text)','EXECUTE')"),false);
 assert.equal(await one("SELECT has_table_privilege('authenticated','private.gi_expense_policy','SELECT')"),false);
 const waiting=await submit(volunteer,105);
 await admin();
 assert.ok((await one('SELECT private.gi_receipt_routes($1,$2)',[project,volunteer]))[0].pendingSince);
 assert.equal(await one("SELECT count(*)::int FROM receipt_scan_private.reservations"),6,'budget charged only for actual scan reservations');
 await asUser(volunteer);
 await assert.rejects(()=>sql('SELECT public.gi_real_reserve_receipt($1,$2,$3,$4,$5,$6)',[project,own.id,'synthetic.jpg','image/jpeg',9,'a'.repeat(64)]),/conflicts/);
 console.log('PASS configured project routing, exact My Drive pin, worker-only route discovery, live pending priority, budget and cross-user isolation');

 // Exposed legacy manual RPCs must not bypass the same approval rule.
 const legacy=uid(107);
 assert.equal(await one('SELECT public.gi_real_submit_workspace_receipt($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
   [project,legacy,volunteer,599,'Synthetic legacy expense',true,'non_fuel',
     {receipt_confirmed:true,receipt_on:'2026-11-16'},Buffer.from('%PDF-1.4\nSynthetic\n%%EOF\n').toString('base64'),'application/pdf','synthetic.pdf']),legacy);
 await admin();
 assert.equal(await one('SELECT private.gi_real_claim_receipt_delivery($1,$2)',[project,legacy]),null);
 assert.equal(await one("SELECT private.gi_real_run_original($1,$2,$3,NULL,'claim',NULL)",[project,legacy,volunteer]),null);
 await asUser(chief);
 assert.equal(await one('SELECT public.gi_real_review_expense($1,$2,$3,$4)',[project,legacy,'accepted','Synthetic authorized decision']),true);
 await admin();
 assert.equal((await one('SELECT private.gi_real_claim_receipt_delivery($1,$2)',[project,legacy])).receipt_id,legacy);
 console.log('PASS legacy manual uploads cannot reach accounting until an authorized approval');

 // Future coordinator delegation is explicit and scoped; it does not create
 // self-approval rights or permissions on another project.
 await sql("INSERT INTO private.gi_real_expense_members VALUES($1,$2,'review')",[project,coordinator]);
 const waitingJob=await work(waiting,'claim');
 assert.equal(await work(waiting,'verify',null,waitingJob.lease),'verified');
 assert.equal(await work(waiting,'review',{reason:'not_scanned'},waitingJob.lease),'not_scanned');
 await asUser(coordinator);
 assert.equal(await one('SELECT public.gi_receipt_inbox_review($1,$2,$3,$4,$5)',[project,waiting.id,'2026-11-16',599,null]),'posted');
 const delegatedProjects=(await sql('SELECT * FROM public.gi_real_my_expense_projects()')).rows;
 assert.equal(delegatedProjects.find(p=>p.project_id===otherProject).can_review,false);
 assert.equal(delegatedProjects.every(p=>!p.auto_approve_own),true);
 const coordinatorOwn=await submit(coordinator,108);
 const coordinatorJob=await work(coordinatorOwn,'claim');
 assert.equal(await work(coordinatorOwn,'verify',null,coordinatorJob.lease),'verified');
 await work(coordinatorOwn,'review',{reason:'not_scanned'},coordinatorJob.lease);
 await asUser(coordinator);
 await assert.rejects(()=>sql('SELECT public.gi_receipt_inbox_review($1,$2,$3,$4,$5)',[project,coordinatorOwn.id,'2026-11-16',599,null]),/unavailable/);
 await admin();
 await sql('UPDATE private.gi_access_controls SET suspended=false WHERE user_id=$1',[suspended]);
 await asUser(suspended);
 assert.equal(await one('SELECT public.gi_real_expense_workspace_enabled()'),true);
 console.log('PASS later coordinator delegation is scoped, denies own approvals, and restored volunteers are provisioned');

 // New accounting policy is explicit and shared by both projects. Every earlier
 // assertion ran with the v2 migration installed but the policy unconfigured.
 await admin();
 const oldTerminal=await one('SELECT to_jsonb(d) FROM private.gi_real_receipt_delivery d WHERE receipt_id=$1',[fuel.id]);
 const scope=uid(30),drive='SyntheticAccountingDrive',root='SyntheticAccountingRoot';
 const headers=['Data','Vardas ir pavardė','Maršrutas','Kelionės tikslas','Kuro litrai'];
 await sql('INSERT INTO private.gi_monthly_travel_policy(id,drive_id,root_id) VALUES($1,$2,$3)',[scope,drive,root]);
 await sql('UPDATE private.gi_expense_project_config SET monthly_policy_id=$1,drive_id=$2,root_id=$3',[scope,drive,root]);
 await sql('INSERT INTO private.gi_receipt_full_names(owner_id,full_name) VALUES($1,$2)',[chief,'Synthetic Chief Surname']);
 await sql("UPDATE public.gi_profiles SET display_name='Synthetic Volunteer Surname' WHERE id=$1",[volunteer]);
 await sql('UPDATE private.gi_monthly_travel_policy SET enabled=true WHERE id=$1',[scope]);
 async function monthlyPost(user,number,{proj=project,date='2026-11-16',litres=null}={}) {
   const item={...await submit(user,number,{fuel:true,proj}),number};
   const job=await scanned(item);
   if(user===chief) assert.equal(await work(item,'post',{...extracted,category:'fuel',receipt_on:date,fuel_litres:litres},job.lease),'posted');
   else {
     assert.equal(await work(item,'suggest',{date,cents:599,litres,reason:null},job.lease),'review');
     await asUser(chief);
     assert.equal(await one('SELECT public.gi_receipt_inbox_review($1,$2,$3,$4,$5)',[proj,item.id,date,599,litres]),'posted');
     await admin();
   }
   return item;
 }
 async function original(item,lease,op,data=null,owner=item.user) {
   await admin();await db.exec('SET ROLE gi_receipt_worker');
   try {return await one('SELECT private.gi_real_run_original($1,$2,$3,$4,$5,$6)',[item.proj,item.id,owner,lease,op,data]);}
   finally {await admin();}
 }
 async function checkpoint(item,job,folder) {
   assert.equal(await original(item,job.lease_id,'pin',[drive,root]),true);
   const id='SyntheticDriveReceipt'+item.number;
   const allocation=await original(item,job.lease_id,'reserve',{id,
     key:JSON.stringify(['receipt-workspace:v1','expense',`${item.proj}_${item.id}`]),
     binding:JSON.stringify([drive,root,folder,job.receipt_on,'image/jpeg',9,
       createHash('sha256').update('synthetic-'+item.number).digest('hex')])});
   assert.equal(allocation.id,id);
   assert.equal(await original(item,job.lease_id,'checkpoint_drive',{id:'AnotherReceipt'}),null);
   assert.equal(await original(item,job.lease_id,'checkpoint_drive',{id}),true);
 }
 async function dueAgain(item) {
   await sql("UPDATE private.gi_real_receipt_delivery SET retry_after=clock_timestamp()-interval '1 second' WHERE receipt_id=$1 AND state='retry'",[item.id]);
   return original(item,null,'claim');
 }
 const first=await monthlyPost(chief,200);
 const second=await monthlyPost(volunteer,201,{proj:otherProject,litres:11.7});
 let firstJob=await original(first,null,'claim');
 assert.deepEqual(firstJob.monthly,{template:'fuel-monthly-a-e-v2',scopeId:scope,driveId:drive,rootId:root,
   monthKey:'2026-11',date:'2026-11-16',fullName:'Synthetic Chief Surname',route:'A – B',purpose:'Synthetic purchase',litres:null});
 assert.equal(firstJob.travel_mode,'monthly_v2');assert.equal(firstJob.travel_ready,false);
 assert.equal(firstJob.vehicle_id,null);assert.equal(firstJob.journey_id,null);
 const secondJob=await original(second,null,'claim');
 assert.equal(secondJob.monthly.fullName,'Synthetic Volunteer Surname');assert.equal(secondJob.monthly.litres,11.7);
 assert.equal(await original(first,firstJob.lease_id,'check',null,volunteer),null,'different owner is denied');
 assert.equal(await original(first,firstJob.lease_id,'pin',['OtherDrive','OtherRoot']),null,'monthly original destination is pinned');
 assert.equal(await original(first,firstJob.lease_id,'finish',{id:'anything'}),null,'old runtime cannot complete v2 as archive-only');
 assert.equal(await original(first,firstJob.lease_id,'monthly_acquire',{monthFolderId:'SyntheticNovember',monthKey:'2026-11'}),null,'original must be checkpointed first');
 await sql("UPDATE public.gi_profiles SET display_name='Changed later' WHERE id=$1",[volunteer]);
 assert.equal(await one("SELECT monthly_snapshot->>'fullName' FROM private.gi_real_receipt_delivery WHERE receipt_id=$1",[second.id]),'Synthetic Volunteer Surname');
 await assert.rejects(()=>sql("UPDATE private.gi_real_receipt_delivery SET monthly_snapshot=jsonb_set(monthly_snapshot,'{litres}','99') WHERE receipt_id=$1",[first.id]),/immutable/);
 await assert.rejects(()=>sql("UPDATE private.gi_real_receipt_delivery SET travel_mode='legacy',monthly_policy_id=NULL,monthly_snapshot=NULL WHERE receipt_id=$1",[first.id]),/immutable/);
 await assert.rejects(()=>sql("UPDATE private.gi_monthly_travel_policy SET root_id='DifferentRoot' WHERE id=$1",[scope]),/immutable/);
 await checkpoint(first,firstJob,'SyntheticNovember');await checkpoint(second,secondJob,'SyntheticNovember');
 const november={monthFolderId:'SyntheticNovember',monthKey:'2026-11'};
 assert.equal(await original(first,firstJob.lease_id,'monthly_acquire',{...november,monthFolderId:'OtherMonthFolder'}),null);
 assert.equal(await original(first,firstJob.lease_id,'monthly_acquire',{...november,monthKey:'2026-12'}),null);
 let preparation=await original(first,firstJob.lease_id,'monthly_acquire',november);
 assert.equal(preparation.status,'prepare');assert.equal(preparation.creationStarted,false);
 assert.equal(preparation.spreadsheetId,null);
 const token=preparation.creationToken;
 assert.match(token,/^[a-f0-9-]{36}$/);
 assert.deepEqual(await original(second,secondJob.lease_id,'monthly_acquire',november),{status:'busy'});
 assert.equal(await original(first,firstJob.lease_id,'defer_monthly'),null,'creator cannot refund its own attempt');
 assert.equal(await original(second,secondJob.lease_id,'defer_monthly'),true);
 assert.equal(await original(second,secondJob.lease_id,'defer_monthly'),null,'one receipt lease cannot be refunded twice');
 assert.equal(await one('SELECT attempt_count FROM private.gi_real_receipt_delivery WHERE receipt_id=$1',[second.id]),0);
 const secondWaiting=await dueAgain(second);
 assert.deepEqual(await original(second,secondWaiting.lease_id,'monthly_acquire',november),{status:'busy'});
 assert.equal(await original(second,secondWaiting.lease_id,'defer_monthly'),true);
 assert.equal(await one('SELECT attempt_count FROM private.gi_real_receipt_delivery WHERE receipt_id=$1',[second.id]),0);
 assert.equal(await original(first,firstJob.lease_id,'monthly_register',{...november,spreadsheetId:'SyntheticNovemberSheet',sheetId:null}),null,'cannot register before a durable creation intent');
 assert.equal(await original(first,firstJob.lease_id,'monthly_start_create',november),true);
 assert.equal(await original(first,firstJob.lease_id,'monthly_start_create',november),false);
 console.log('PASS monthly snapshots, exact archive/month pin, all-volunteer two-project sharing, and non-consuming busy deferral');

 // A lost native-Sheets create acknowledgement must never authorize another POST.
 assert.equal(await original(first,firstJob.lease_id,'retry'),true);
 firstJob=await dueAgain(first);
 preparation=await original(first,firstJob.lease_id,'monthly_acquire',november);
 assert.equal(preparation.creationToken,token);assert.equal(preparation.creationStarted,true);
 assert.equal(preparation.spreadsheetId,null);
 assert.equal(await original(first,firstJob.lease_id,'monthly_start_create',november),false);
 await assert.rejects(()=>sql('UPDATE private.gi_monthly_travel_books SET creation_started_at=NULL WHERE policy_id=$1 AND month_key=$2',[scope,'2026-11']),/immutable/);
 assert.equal(await original(first,firstJob.lease_id,'monthly_register',{...november,spreadsheetId:'SyntheticNovemberSheet',sheetId:null}),true);
 assert.equal(await original(first,firstJob.lease_id,'monthly_register',{...november,spreadsheetId:'ReplacementSheet',sheetId:0}),null);
 assert.equal(await original(first,firstJob.lease_id,'monthly_register',{...november,spreadsheetId:'SyntheticNovemberSheet',sheetId:0}),true);
 assert.equal(await original(first,firstJob.lease_id,'monthly_register',{...november,spreadsheetId:'SyntheticNovemberSheet',sheetId:1}),null);
 const target={...november,spreadsheetId:'SyntheticNovemberSheet',sheetId:0,title:'Kelionės',headerRow:1,headers,
   templateFingerprint:createHash('sha256').update(JSON.stringify(['fuel-monthly-a-e-v2','SyntheticNovemberSheet',0,'Kelionės',1,headers])).digest('hex')};
 assert.equal(await original(first,firstJob.lease_id,'monthly_ready',{...target,headers:['Data','Wrong','Route','Purpose','Litres']}),null);
 assert.equal(await original(first,firstJob.lease_id,'monthly_ready',target),true);
 const ready=await original(first,firstJob.lease_id,'monthly_acquire',november);
 assert.equal(ready.status,'ready');assert.equal(ready.creationToken,token);
 assert.deepEqual(ready.headers,headers);assert.equal(ready.template,'fuel-monthly-a-e-v2');
 await assert.rejects(()=>sql("UPDATE private.gi_monthly_travel_books SET spreadsheet_id='ReplacementSheet' WHERE policy_id=$1 AND month_key=$2",[scope,'2026-11']),/immutable/);
 await assert.rejects(()=>sql("UPDATE private.gi_real_receipt_delivery SET workspace_sheet_target='{}' WHERE receipt_id=$1",[first.id]),/immutable/);
 assert.equal(await original(first,firstJob.lease_id,'reserve_sheet',{book:'SyntheticNovemberSheet',binding:'a'.repeat(64)}),null,'legacy journey marker is not a monthly row');
 assert.equal(await original(first,firstJob.lease_id,'monthly_reserve_sheet',{book:'WrongBook',binding:'a'.repeat(64)}),null);
 const firstMarker=await original(first,firstJob.lease_id,'monthly_reserve_sheet',{book:'SyntheticNovemberSheet',binding:'a'.repeat(64)});
 assert.ok(Number.isInteger(firstMarker.id)&&firstMarker.id>0);
 assert.deepEqual(await original(first,firstJob.lease_id,'monthly_reserve_sheet',{book:'SyntheticNovemberSheet',binding:'a'.repeat(64)}),firstMarker);
 assert.equal(await original(first,firstJob.lease_id,'monthly_reserve_sheet',{book:'SyntheticNovemberSheet',binding:'b'.repeat(64)}),null);
 assert.equal(await original(first,firstJob.lease_id,'monthly_finish_sheets',{...firstMarker,binding:'b'.repeat(64)}),null);
 assert.equal(await original(first,firstJob.lease_id,'monthly_finish_sheets',firstMarker),true);
 assert.equal(await original(first,null,'claim'),null,'completed monthly receipts cannot replay');
 console.log('PASS durable unknown-create recovery, immutable provider ID/target, exact five headers, and receipt-scoped atomic row marker');

 const secondResume=await dueAgain(second);
 const sameBook=await original(second,secondResume.lease_id,'monthly_acquire',november);
 assert.equal(sameBook.spreadsheetId,'SyntheticNovemberSheet');assert.equal(sameBook.scopeId,scope);
 assert.equal(await original(second,secondResume.lease_id,'monthly_finish_sheets',firstMarker),null,'another project/owner cannot reuse the first row marker');
 const secondMarker=await original(second,secondResume.lease_id,'monthly_reserve_sheet',{book:sameBook.spreadsheetId,binding:'b'.repeat(64)});
 assert.notEqual(secondMarker.id,firstMarker.id);
 assert.equal(await original(second,secondResume.lease_id,'monthly_finish_sheets',secondMarker),true);
 const third=await monthlyPost(chief,202,{litres:7.25});
 const thirdJob=await original(third,null,'claim');await checkpoint(third,thirdJob,'SyntheticNovember');
 assert.equal((await original(third,thirdJob.lease_id,'monthly_acquire',november)).spreadsheetId,sameBook.spreadsheetId);
 const thirdMarker=await original(third,thirdJob.lease_id,'monthly_reserve_sheet',{book:sameBook.spreadsheetId,binding:'c'.repeat(64)});
 assert.notEqual(thirdMarker.id,firstMarker.id,'two receipts of the same owner get two rows even without a journey');
 assert.equal(await original(third,thirdJob.lease_id,'monthly_finish_sheets',thirdMarker),true);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_monthly_travel_books'),1);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_monthly_travel_markers'),3);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_real_receipt_vehicles'),0);
 assert.deepEqual(await one('SELECT to_jsonb(d) FROM private.gi_real_receipt_delivery d WHERE receipt_id=$1',[fuel.id]),oldTerminal,'legacy terminal archive is unchanged');

 // A provider-verified seed needs no create token on the actual Google file.
 const december={template:'fuel-monthly-a-e-v2',scopeId:scope,driveId:drive,rootId:root,
   monthFolderId:'SyntheticDecember',monthKey:'2026-12',spreadsheetId:'SyntheticSeededDecember',sheetId:0,
   title:'Kelionės',headerRow:1,headers,templateFingerprint:'d'.repeat(64)};
 await sql('INSERT INTO private.gi_monthly_travel_books(policy_id,month_key,month_folder_id,spreadsheet_id,sheet_id,target) VALUES($1,$2,$3,$4,$5,$6)',
   [scope,december.monthKey,december.monthFolderId,december.spreadsheetId,december.sheetId,december]);
 const fourth=await monthlyPost(volunteer,203,{date:'2026-12-01',litres:19.2});
 const fourthJob=await original(fourth,null,'claim');await checkpoint(fourth,fourthJob,'SyntheticDecember');
 const seeded=await original(fourth,fourthJob.lease_id,'monthly_acquire',{monthFolderId:'SyntheticDecember',monthKey:'2026-12'});
 assert.equal(seeded.status,'ready');assert.equal(seeded.spreadsheetId,'SyntheticSeededDecember');
 assert.equal(seeded.creationStarted,false);
 assert.equal(await original(fourth,fourthJob.lease_id,'monthly_start_create',{monthFolderId:'SyntheticDecember',monthKey:'2026-12'}),null);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_monthly_travel_books'),2);
 console.log('PASS one book across projects/owners, two distinct rows for one owner, seeded next month, and unchanged legacy terminal records');

 await asUser(worker);
 await sql("SELECT set_config('request.method','GET',false)");
 await sql("SELECT set_config('request.path',$1,false)",['/object/authenticated/gi-real-receipts/'+fourth.path]);
 await sql("SELECT set_config('request.headers',$1,false)",[JSON.stringify({'x-gi-receipt-lease':fourthJob.lease_id})]);
 assert.equal((await sql('SELECT name FROM storage.objects WHERE name=$1',[fourth.path])).rows.length,1);
 await sql("SELECT set_config('request.headers',$1,false)",[JSON.stringify({'x-gi-receipt-lease':uid(999)})]);
 assert.equal((await sql('SELECT name FROM storage.objects WHERE name=$1',[fourth.path])).rows.length,0);
 await admin();
 await sql('UPDATE private.gi_access_controls SET suspended=true WHERE user_id=$1',[volunteer]);
 // Volunteer had no access-control row yet.
 await sql('INSERT INTO private.gi_access_controls(user_id,suspended) VALUES($1,true) ON CONFLICT(user_id) DO UPDATE SET suspended=true',[volunteer]);
 assert.equal(await original(fourth,fourthJob.lease_id,'check'),null);
 await sql('UPDATE private.gi_access_controls SET suspended=false WHERE user_id=$1',[volunteer]);
 assert.equal(await original(fourth,fourthJob.lease_id,'check'),true);
 for(const role of ['anon','authenticated','gi_receipt_worker','gi_receipt_recovery']) {
   assert.equal(await one("SELECT has_function_privilege($1,'private.gi_real_run_original_legacy_v1(uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE')",[role]),false);
   for(const table of ['gi_monthly_travel_policy','gi_receipt_full_names','gi_monthly_travel_books','gi_monthly_travel_markers'])
     assert.equal(await one('SELECT has_table_privilege($1,$2,$3)',[role,'private.'+table,'SELECT,INSERT,UPDATE,DELETE']),false);
 }
 await asUser(volunteer);
 const ownMonthly=await one('SELECT private.gi_real_project_expenses($1,$2,NULL)',[otherProject,second.id]);
 assert.equal(ownMonthly.delivery.drive_file_id,'SyntheticDriveReceipt201');
 assert.equal(ownMonthly.delivery.travel_sheet_id,'SyntheticNovemberSheet');
 assert.equal(await one('SELECT private.gi_real_project_expenses($1,$2,NULL)',[project,first.id]),undefined,'a member cannot read another member accounting links');
 const pendingSheet=await one('SELECT private.gi_real_project_expenses($1,$2,NULL)',[project,fourth.id]);
 assert.equal(pendingSheet.delivery.drive_file_id,'SyntheticDriveReceipt203');assert.equal(pendingSheet.delivery.travel_sheet_id,null);
 await admin();
 console.log('PASS monthly Storage remains exact-lease/owner scoped, suspension enforced, private helpers/tables inaccessible, and links are owner/reviewer scoped');
} finally { await db.close(); }
