// Actual migrations and authorization in a disposable database. CI uses the
// existing PostgreSQL 17 loopback fixture inside ROLLBACK; PGlite is a local
// alternative. Never accepts a hosted database or production credentials.
import assert from 'node:assert/strict';
import {verifyProfileNames} from './profile_names.mjs';
import {verifySystemAccounts} from './system_accounts.mjs';
import {readFile,readdir} from 'node:fs/promises';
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
   await connection.unsafe('SAVEPOINT gi_navigation_assertion');
   try{return {rows:await connection.unsafe(query,args.map(value=>
    value!==null&&typeof value==='object'?connection.json(value):value))};}
   catch(error){await connection.unsafe('ROLLBACK TO SAVEPOINT gi_navigation_assertion');throw error;}
   finally{await connection.unsafe('RELEASE SAVEPOINT gi_navigation_assertion');}
  },
  close:async()=>{try{await connection.unsafe('ROLLBACK');}finally{await connection.end({timeout:5});}}};
} else {
 const {PGlite}=await import(process.env.GI_PGLITE_MODULE||'@electric-sql/pglite');
 db=new PGlite();
}
const migrationDir=new URL('../../supabase/migrations/',import.meta.url);
const migration=name=>readFile(new URL(name,migrationDir),'utf8');
const current='20261204223400_gi_navigation_counts_and_map_tasks.sql';
const expensePolicy='20261204205159_gi_expense_volunteers_and_director.sql';
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const chief=uid(1),coordinator=uid(2),volunteer=uid(3),other=uid(4),candidate=uid(5),
 pending=uid(6),unverified=uid(7),rejected=uid(8),suspended=uid(9),
 unverifiedStaff=uid(10),inactive=uid(11),unappointed=uid(12),stale=uid(13),
 pendingSuspended=uid(14),worker=uid(15),project=uid(20),otherProject=uid(21);
const sql=(query,args=[])=>db.query(query,args);
const one=async(query,args=[])=>Object.values((await sql(query,args)).rows[0]??{})[0];
const admin=()=>db.exec('RESET ROLE');
const asUser=async(user)=>{
 await admin();
 await sql("SELECT set_config('request.jwt.claim.sub',$1,false)",[user??'']);
 await sql("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user,exp:9999999999})]);
 await db.exec('SET ROLE authenticated');
};
const counts=async(user)=>{await asUser(user);return one('SELECT public.gi_navigation_counts()');};
const empty={tasks:0,time:0,incidents:0,expenses:0,team:0,feedback:0,documents:0};
const mapTask=(request,{title=null,details=null,destination='proposed',assignee=null,points=[[55.5,24.5]]}={})=>
 one('SELECT public.gi_create_map_task($1,$2,$3,$4,$5,$6)',[request,title,details,destination,assignee,points]);
async function expense(number,owner,proj=project,decision=null) {
 await sql(`INSERT INTO private.gi_real_expenses(project_id,id,author_id,amount_eur_cents,description,
  receipt_bytes,receipt_mime,receipt_filename,request_compensation,decision,reviewer_id,review_note,reviewed_at)
  VALUES($1,$2,$3,599,'Synthetic expense',decode('1234','hex'),'image/jpeg','synthetic.jpg',true,$4,
   CASE WHEN $4::text IS NULL THEN NULL ELSE $5::uuid END,
   CASE WHEN $4::text IS NULL THEN NULL ELSE 'Synthetic decision' END,
   CASE WHEN $4::text IS NULL THEN NULL ELSE now() END)`,[proj,uid(number),owner,decision,chief]);
}
async function inbox(number,owner,{proj=project,state='review',approved=false,date='2026-01-01'}={}) {
 const id=uid(number),hash=createHash('sha256').update('synthetic-'+number).digest('hex'),path='synthetic-'+number;
 await sql(`INSERT INTO private.gi_real_receipt_reservations(project_id,id,author_id,object_name,
  filename,mime_type,byte_count,claimed_sha256) VALUES($1,$2,$3,$4,'synthetic.jpg','image/jpeg',9,decode($5,'hex'))`,
  [proj,id,owner,path,hash]);
 await sql(`INSERT INTO private.gi_receipt_inbox(project_id,id,owner_id,route_key,registry_id,object_name,
  content_hash,purpose,compensation,allow_scan,state,confirmed_by,confirmed_at,submitted_at)
  SELECT $1,$2,$3,r.route_key,m.external_id,$4,decode($5,'hex'),'Synthetic purchase',true,false,$6,
   CASE WHEN $7 THEN $8::uuid ELSE NULL END,CASE WHEN $7 THEN now() ELSE NULL END,$9::timestamptz
  FROM private.gi_real_receipt_routes r JOIN private.gi_real_project_registry m ON m.project_id=r.project_id
  WHERE r.project_id=$1 AND r.user_id=$3`,[proj,id,owner,path,hash,state,approved,chief,date]);
 return id;
}
try {
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE gi_receipt_recovery;
 CREATE SCHEMA auth; CREATE SCHEMA storage;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,
  encrypted_password text,raw_user_meta_data jsonb DEFAULT '{}',created_at timestamptz DEFAULT now());
 CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz);
 CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid,provider text);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
 CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text,metadata jsonb,owner uuid,UNIQUE(bucket_id,name));
 ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
 GRANT INSERT,SELECT ON storage.objects TO authenticated;
 GRANT USAGE ON SCHEMA public,auth,storage TO authenticated;
 GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO authenticated;`);
 // pg_cron scheduling is unrelated to these APIs; all application tables,
 // policies, guards and functions are loaded verbatim from actual migrations.
 const cronOnly=new Set(['20261123013500_gi_feedback_ai_queue_15min.sql','20261123014500_gi_ai_weekly_audit_gate.sql']);
 for(const name of (await readdir(migrationDir)).filter(n=>n.endsWith('.sql')&&n<expensePolicy&&!cronOnly.has(n)).sort()) {
  try {await db.exec(await migration(name));}
  catch(error){throw new Error(`Migration ${name}: ${error.message}`,{cause:error});}
 }
 for(const [id,role,state,confirmed] of [
  [chief,'admin','active',true],[coordinator,'coordinator','active',true],
  [volunteer,'volunteer','active',true],[other,'volunteer','active',true],
  [candidate,'candidate','active',true],[pending,'pending','active',true],
  [unverified,'pending','active',false],[rejected,'pending','rejected',true],
  [suspended,'volunteer','active',true],[unverifiedStaff,'admin','active',true],
  [inactive,'coordinator','withdrawn',true],[unappointed,'coordinator','active',true],
  [stale,'coordinator','active',true],[pendingSuspended,'pending','active',true],
  [worker,'pending','active',false]]) {
  await sql('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,CASE WHEN $3 THEN now() ELSE NULL END)',
   [id,`synthetic-${id.slice(-2)}@example.invalid`,confirmed]);
  await sql("UPDATE public.gi_profiles SET display_name=$2,role=$3,registration_state=$4 WHERE id=$1",
   [id,'Synthetic '+role,role,state]);
 }
 await sql('UPDATE auth.users SET email_confirmed_at=NULL WHERE id=$1',[unverifiedStaff]);
 for(const user of [suspended,pendingSuspended]) await sql('INSERT INTO private.gi_access_controls(user_id,changed_by) VALUES($1,$2)',[user,chief]);
 await sql('INSERT INTO private.gi_access_controls(user_id,suspended,changed_by) VALUES($1,false,$2)',[stale,chief]);
 await sql("INSERT INTO private.gi_time_reviewers VALUES('chief',$1),('coordinator',$2)",[chief,coordinator]);
 await sql('INSERT INTO private.gi_real_expense_projects VALUES($1,$2)',[project,'Synthetic general']);
 await sql("INSERT INTO private.gi_real_project_registry VALUES('synthetic-general',$1,'active')",[project]);
 await sql("INSERT INTO private.gi_real_expense_members VALUES($1,$2,'submit'),($1,$2,'review')",[project,chief]);
 await sql("INSERT INTO private.gi_real_receipt_routes VALUES($1,$2,'synthetic-chief')",[project,chief]);
 await sql("INSERT INTO private.gi_real_receipt_recovery_readers VALUES($1,$2,$3,'synthetic-chief')",[worker,project,chief]);
 await db.exec('UPDATE private.gi_real_case_gate SET expenses_enabled=true');
 await db.exec(await migration(expensePolicy));
 await sql('INSERT INTO private.gi_real_expense_projects VALUES($1,$2)',[otherProject,'Synthetic second project']);
 await sql("INSERT INTO private.gi_real_project_registry VALUES('synthetic-second',$1,'active')",[otherProject]);
 await sql("INSERT INTO private.gi_expense_project_config(project_id,open_submission,template_route_key) VALUES($1,true,'synthetic-chief')",[otherProject]);
 await sql('SELECT private.gi_provision_expense_user(id) FROM public.gi_profiles');
 await db.exec(await migration(current));

 // Every actionable stage, closed/archived records, and owner boundaries.
 for(const [i,status] of ['proposed','pool','assigned','accepted','in_progress','submitted','returned','approved','cancelled'].entries()) {
  await sql(`INSERT INTO public.gi_tasks(id,title,details,status,assigned_to,created_by)
   VALUES($1,'Synthetic task','Synthetic task details',$2,$3,$4)`,[uid(100+i),status,volunteer,chief]);
 }
 await sql(`INSERT INTO public.gi_tasks(id,title,details,status,assigned_to,created_by,candidate_safe,task_kind,archived_at,archived_by,archive_reason)
  VALUES($1,'Synthetic own result','Synthetic task details','submitted',$2,$2,false,'other',NULL,NULL,NULL),
   ($3,'Synthetic archived','Synthetic task details','assigned',$4,$2,false,'other',now(),$2,'Synthetic archive'),
   ($5,'Synthetic candidate','Synthetic task details','assigned',$6,$2,true,'other',NULL,NULL,NULL),
   ($7,'Synthetic unsafe','Synthetic task details','assigned',$6,$2,false,'other',NULL,NULL,NULL)`,
  [uid(110),chief,uid(111),volunteer,uid(112),candidate,uid(113)]);
 await sql(`INSERT INTO public.gi_work_logs(volunteer_id,minutes,activity_title,note,review_status)
  SELECT $1,30,'Synthetic activity','Synthetic note','submitted' FROM generate_series(1,60)`,[volunteer]);
 for(const [owner,status] of [[chief,'submitted'],[coordinator,'submitted'],[candidate,'submitted'],[volunteer,'returned'],[volunteer,'approved'],[other,'returned']]) {
  await sql(`INSERT INTO public.gi_work_logs(volunteer_id,minutes,activity_title,note,review_status,general_activity)
   VALUES($1,30,'Synthetic activity','Synthetic note',$2,true)`,[owner,status]);
 }
 for(const [number,owner,status] of [[200,volunteer,'draft'],[201,other,'draft'],[202,volunteer,'submitted'],[203,other,'submitted']]) {
  await sql("INSERT INTO public.gi_incidents(id,reporter_id,description,category,event_state,status) VALUES($1,$2,'Synthetic observation','other','needs_check',$3)",[uid(number),owner,status]);
 }
 await sql('INSERT INTO public.gi_cases(incident_id,opened_by) VALUES($1,$2)',[uid(203),chief]);
 await sql('UPDATE public.gi_profiles SET can_prepare_documents=true WHERE id=$1',[volunteer]);
 for(const [owner,phase] of [[volunteer,'review'],[chief,'review'],[volunteer,'changes'],[other,'changes'],[chief,'changes'],[volunteer,'ready']]) {
  await sql("INSERT INTO public.gi_documents(author_id,title,body,phase) VALUES($1,'Synthetic document','Synthetic body',$2)",[owner,phase]);
 }
 for(const [number,message] of [[250,'Synthetic unresolved'],[251,'Synthetic assigned feedback'],[252,'Synthetic resolved feedback']]) {
  await sql("INSERT INTO public.gi_feedback(id,reporter_id,category,message) VALUES($1,$2,'klaida',$3)",[uid(number),volunteer,message]);
 }
 await sql('UPDATE public.gi_feedback_review SET task_id=$1 WHERE example_id=$2',[uid(100),uid(251)]);
 await sql('UPDATE public.gi_feedback_review SET resolved_at=now() WHERE example_id=$1',[uid(252)]);
 await expense(300,volunteer);await expense(301,other,otherProject);
 await expense(302,chief);await expense(303,volunteer,project,'accepted');
 await expense(304,volunteer,project,'declined');await expense(305,coordinator);
 await inbox(310,volunteer);await inbox(311,other,{proj:otherProject});
 await inbox(312,chief,{approved:true});await inbox(313,volunteer,{state:'posted'});
 await inbox(314,volunteer,{state:'declined',approved:true});await inbox(315,coordinator);
 await inbox(316,volunteer,{state:'queued'});
 await expense(317,volunteer);await inbox(317,volunteer); // same receipt, one badge

 assert.deepEqual(await counts(chief),{tasks:8,time:62,incidents:1,expenses:7,team:1,feedback:2,documents:2});
 assert.deepEqual(await counts(coordinator),{tasks:9,time:61,incidents:1,expenses:0,team:1,feedback:2,documents:2});
 assert.equal((await counts(unappointed)).time,0,'coordinator role alone does not appoint a time reviewer');
 assert.deepEqual(await counts(volunteer),{...empty,tasks:3,time:1,incidents:1,documents:1});
 assert.deepEqual(await counts(candidate),{...empty,tasks:1});
 assert.deepEqual(await counts(other),{...empty,time:1,incidents:1});
 for(const user of [pending,unverified,rejected,suspended,unverifiedStaff,inactive,stale,null]) {
  assert.deepEqual(await counts(user),empty,'inactive, unconfirmed, stale or absent identities receive no workspace counts');
 }
 await admin();
 await sql("INSERT INTO private.gi_real_expense_members VALUES($1,$2,'review')",[project,coordinator]);
 assert.equal((await counts(coordinator)).expenses,3,'explicit coordinator delegation includes only its project and never own receipts');
 await asUser(chief);
 assert.equal((await sql('SELECT * FROM public.gi_review_queue()')).rows.length,51);
 assert.equal((await one('SELECT public.gi_navigation_counts()')).time,62,'badges exceed a review page without truncation');
 console.log('PASS complete role/status scoped counts, pagination independence, exact appointments, expense delegation and deduplication');

 // Recent auto-approved receipts must not hide an older waiting receipt.
 await admin();
 for(let i=0;i<55;i++) await inbox(400+i,chief,{approved:true,date:'2026-12-01'});
 await asUser(chief);
 const listed=await one('SELECT public.gi_receipt_inbox_list($1)',[project]);
 assert.equal(listed.length,50);
 assert.ok(listed.some(row=>row.id===uid(310)));
 assert.equal(listed[0].approval_state,'pending');
 assert.ok(listed.every(row=>typeof row.author_id==='string'));
 const lastPending=listed.findLastIndex(row=>row.approval_state==='pending');
 assert.ok(listed.slice(0,lastPending+1).every(row=>row.approval_state==='pending'));
 await asUser(volunteer);
 const owned=await one('SELECT public.gi_receipt_inbox_list($1)',[project]);
 assert.ok(owned.length>0&&owned.every(row=>row.author_id===volunteer&&row.own_submission));
 assert.ok(owned.every(row=>!row.can_confirm&&row.suggestion===null&&row.path===null));
 await asUser(unappointed);
 assert.deepEqual(await one('SELECT public.gi_receipt_inbox_list($1)',[project]),[]);
 await asUser(suspended);
 assert.deepEqual(await one('SELECT public.gi_receipt_inbox_list($1)',[project]),[]);
 console.log('PASS inbox stable author identity, pending-before-limit priority and unchanged owner/reviewer isolation');

 await asUser(chief);
 const proposed=await mapTask(uid(500));
 assert.equal(proposed.status,'proposed');
 const pool=await mapTask(uid(501),{destination:'pool',title:'Synthetic map inspection',details:'Synthetic optional details',points:[[55.123,24.456],[55.2,24.6]]});
 assert.equal(pool.status,'pool');
 const assigned=await mapTask(uid(502),{destination:'assigned',assignee:volunteer,points:Array.from({length:20},(_,i)=>[55+i/100,24+i/100])});
 assert.equal(assigned.status,'assigned');
 await admin();
 const linked=(await sql(`SELECT t.title,t.details,t.assigned_to,t.case_id,c.incident_id,i.event_state,i.status,
  i.latitude::float8 AS latitude,i.longitude::float8 AS longitude,i.extra_points
  FROM public.gi_tasks t JOIN public.gi_cases c ON c.id=t.case_id JOIN public.gi_incidents i ON i.id=c.incident_id
  WHERE t.id=$1`,[pool.task_id])).rows[0];
 assert.deepEqual(linked,{title:'Synthetic map inspection',details:'Synthetic optional details',assigned_to:null,
  case_id:pool.case_id,incident_id:pool.incident_id,event_state:'needs_check',status:'submitted',
  latitude:55.123,longitude:24.456,extra_points:[[55.2,24.6]]});
 assert.equal(await one('SELECT jsonb_array_length(extra_points) FROM public.gi_incidents WHERE id=$1',[assigned.incident_id]),19);
 assert.equal(await one('SELECT title FROM public.gi_tasks WHERE id=$1',[proposed.task_id]),'Apžiūrėti mišką');
 await asUser(volunteer);
 await sql("SELECT public.gi_task_action($1,'accept',NULL)",[assigned.task_id]);
 await asUser(chief);
 const repeated=await mapTask(uid(502),{destination:'assigned',assignee:volunteer,points:Array.from({length:20},(_,i)=>[55+i/100,24+i/100])});
 assert.deepEqual(repeated,{...assigned,status:'accepted'});
 await assert.rejects(()=>mapTask(uid(502),{destination:'assigned',assignee:volunteer,title:'Different payload'}),/panaudotas/);
 await asUser(coordinator);
 assert.equal((await mapTask(uid(500))).status,'proposed','request keys are scoped to each authenticated creator');
 await asUser(chief);
 // Concurrent callers queued through one backend must all receive the same
 // result. This checks queued retries, not multi-session lock contention.
 const retries=await Promise.all(Array.from({length:6},()=>mapTask(uid(503))));
 assert.ok(retries.every(result=>JSON.stringify(result)===JSON.stringify(retries[0])));
 await admin();
 assert.equal(await one('SELECT count(*)::int FROM private.gi_map_task_requests'),5);
 assert.equal(await one("SELECT count(*)::int FROM public.gi_tasks WHERE source_ref LIKE '%:map:%'"),5);
 assert.equal(await one('SELECT count(*)::int FROM public.gi_task_events WHERE task_id=$1',[retries[0].task_id]),1);
 console.log('PASS atomic proposed/pool/assigned map tasks, linked actual coordinates, default title and owner-scoped retry after progression');

 // Invalid identities and payloads cannot create partial incidents/cases/tasks.
 for(const user of [volunteer,candidate,pending,suspended,unverifiedStaff,inactive,stale,null]) {
  await asUser(user);await assert.rejects(()=>mapTask(uid(600)),/kuria/);
 }
 await asUser(chief);
 for(const assignee of [candidate,pending,unverified,unverifiedStaff,inactive,suspended]) {
  await assert.rejects(()=>mapTask(uid(600),{destination:'assigned',assignee}),/komandos narį/);
 }
 for(const points of [[],Array.from({length:21},()=>[55,24]),[[91,24]],[[55,181]],[['55',24]],[[55]],null,{}]) {
  await assert.rejects(()=>mapTask(uid(600),{points}),/vietų|koordinatės/);
 }
 await assert.rejects(()=>mapTask(uid(600),{destination:'assigned'}),/paskyrimą/);
 await assert.rejects(()=>mapTask(uid(600),{destination:'pool',assignee:volunteer}),/paskyrimą/);
 await admin();
 const beforeFailure=await one(`SELECT jsonb_build_array((SELECT count(*) FROM public.gi_incidents),
  (SELECT count(*) FROM public.gi_cases),(SELECT count(*) FROM public.gi_tasks),(SELECT count(*) FROM private.gi_map_task_requests))`);
 await db.exec(`CREATE FUNCTION public.synthetic_reject_map_task() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Synthetic downstream task failure'; END $$;
  CREATE TRIGGER synthetic_reject_map_task BEFORE INSERT ON public.gi_tasks FOR EACH ROW EXECUTE FUNCTION public.synthetic_reject_map_task();`);
 await asUser(chief);
 await assert.rejects(()=>mapTask(uid(601)),/Synthetic downstream task failure/);
 await admin();
 assert.deepEqual(await one(`SELECT jsonb_build_array((SELECT count(*) FROM public.gi_incidents),
  (SELECT count(*) FROM public.gi_cases),(SELECT count(*) FROM public.gi_tasks),(SELECT count(*) FROM private.gi_map_task_requests))`),beforeFailure);
 await db.exec('DROP TRIGGER synthetic_reject_map_task ON public.gi_tasks; DROP FUNCTION public.synthetic_reject_map_task()');
 for(const signature of ['public.gi_navigation_counts()','public.gi_receipt_inbox_list(uuid)','public.gi_create_map_task(uuid,text,text,text,uuid,jsonb)']) {
  assert.equal(await one("SELECT has_function_privilege('anon',$1,'EXECUTE')",[signature]),false);
  assert.equal(await one("SELECT prosecdef FROM pg_proc WHERE oid=$1::regprocedure",[signature]),false);
 }
 assert.equal(await one("SELECT has_table_privilege('authenticated','private.gi_map_task_requests','SELECT')"),false);
 assert.equal(await one("SELECT relrowsecurity FROM pg_class WHERE oid='private.gi_map_task_requests'::regclass"),true);
 await asUser(volunteer);
 await assert.rejects(()=>sql('SELECT * FROM private.gi_map_task_requests'),/permission denied/);
 await admin();await db.exec('SET ROLE anon');
 await assert.rejects(()=>sql('SELECT public.gi_navigation_counts()'),/permission denied/);
 console.log('PASS authorization, strict map payload limits, transactional rollback, private request storage and anonymous API denial');
 await verifyProfileNames({db,sql,one,admin,asUser,uid,migration,expense,
   chief,coordinator,volunteer,candidate,pending,unverified,rejected,suspended,
   unverifiedStaff,inactive,stale,pendingSuspended,project});
 await verifySystemAccounts({db,sql,one,admin,asUser,uid,migration,
   chief,coordinator,volunteer,candidate,pending,unverified,project});
} finally { await db.close(); }
