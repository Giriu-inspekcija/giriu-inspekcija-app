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
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE gi_receipt_recovery;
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
} finally { await db.close(); }
