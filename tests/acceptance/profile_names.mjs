// Runs inside navigation_database's disposable actual-migration database.
import assert from 'node:assert/strict';

export async function verifyProfileNames({db,sql,one,admin,asUser,uid,migration,expense,
 chief,coordinator,volunteer,candidate,pending,unverified,rejected,suspended,
 unverifiedStaff,inactive,stale,pendingSuspended,project}) {
 await admin();
 await db.exec(await migration('20261204233306_gi_monthly_shared_travel.sql'));
 await sql("UPDATE public.gi_profiles SET display_name='Jonas' WHERE id=$1",[volunteer]);
 await sql("UPDATE public.gi_profiles SET display_name='Ieva D.' WHERE id=$1",[candidate]);
 await sql('INSERT INTO private.gi_receipt_full_names(owner_id,full_name) VALUES($1,$2)',[chief,'Synthetic Chief Surname']);
 const profiles=()=>one('SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.gi_profiles p');
 const names=()=>one('SELECT jsonb_agg(to_jsonb(n) ORDER BY owner_id) FROM private.gi_receipt_full_names n');
 const beforeProfiles=await profiles(),beforeNames=await names();
 await db.exec(await migration('20261205062935_gi_profile_full_names.sql'));
 assert.deepEqual(await profiles(),beforeProfiles);assert.deepEqual(await names(),beforeNames);
 const valid=['Ąžuolas Žemaitis','Jonas Petras Jonaitis','Ona Petraitienė-Jonaitienė',
   'Anne-Marie O’Neil',"Jean D'Arc",'Ana OʼNeil','Ludwig van Beethoven','Іван Петренко',
   'Αλέξανδρος Παπαδόπουλος','山田 太郎','A'.repeat(49)+' '+'B'.repeat(50)];
 const invalid=[null,'','  ','Jonas','J Jonaitis','Jonas J','Ieva D.','J. J.','J-P Dupont',
   'Anna B-C','Anna -Marie','Anna Marie-','Anna Marie--Claire',"Anna 'Marie",'Anna Marie’','Anna ʼʼ',
   'Jonas Jonaitis2','=Jonas Jonaitis','<Jonas> Jonaitis','Jonas / Jonaitis','Jonas\nJonaitis',
   '\tJonas Jonaitis','Jonas Jonaitis\r','Jonas\u200b Jonaitis','Jonas\u200d Jonaitis',
   'Jonas\u202e Jonaitis','Jonas\ufeff Jonaitis','Jonas\u2028Jonaitis','Jonas\u2029Jonaitis',
   'A'.repeat(50)+' '+'B'.repeat(50)];
 for(const name of valid)assert.equal(await one('SELECT private.gi_valid_full_name($1)',[name]),true,name);
 for(const name of invalid)assert.equal(await one('SELECT private.gi_valid_full_name($1)',[name]),false,JSON.stringify(name));
 assert.equal(await one('SELECT private.gi_normalize_full_name($1)',
   ['\u3000A\u0328z\u030cuolas\u00a0\u202fZ\u030cemaitis\u2009 ']),'Ąžuolas Žemaitis');
 console.log('PASS profile migration preserves legacy data and full-name grammar handles Unicode, initials, controls and limits');

 const get=()=>one('SELECT public.gi_my_profile_name()');
 const save=name=>one('SELECT public.gi_update_my_full_name($1)',[name]);
 await asUser(chief);assert.deepEqual(await get(),{full_name:'Synthetic Chief Surname',needs_completion:false});
 await asUser(volunteer);assert.deepEqual(await get(),{full_name:'Jonas',needs_completion:true});
 await asUser(candidate);assert.deepEqual(await get(),{full_name:'Ieva D.',needs_completion:true});
 for(const user of [unverified,rejected,suspended,unverifiedStaff,inactive,stale,pendingSuspended,null]){
   await asUser(user);await assert.rejects(get,/unavailable/);await assert.rejects(()=>save('Synthetic Person'),/unavailable/);
 }
 await admin();
 const protectedState=()=>one(`SELECT jsonb_build_array(
   (SELECT jsonb_agg(to_jsonb(p)-'display_name' ORDER BY id) FROM public.gi_profiles p),
   (SELECT jsonb_agg(to_jsonb(m) ORDER BY project_id,user_id,permission) FROM private.gi_real_expense_members m),
   (SELECT jsonb_agg(to_jsonb(c) ORDER BY singleton) FROM private.gi_expense_policy c))`);
 const beforeProtected=await protectedState();
 await asUser(volunteer);
 for(const name of invalid)await assert.rejects(()=>save(name),/pilną vardą/);
 assert.deepEqual(await get(),{full_name:'Jonas',needs_completion:true});
 assert.deepEqual(await save('  Živilė\u00a0Petraitienė-Jonaitienė  '),
   {full_name:'Živilė Petraitienė-Jonaitienė',needs_completion:false});
 await assert.rejects(()=>sql('UPDATE public.gi_profiles SET display_name=$1 WHERE id=$2',['Wrong Other',chief]),/permission denied/);
 await assert.rejects(()=>sql('INSERT INTO private.gi_receipt_full_names VALUES($1,$2)',[coordinator,'Wrong Other']),/permission denied/);
 await admin();assert.deepEqual(await protectedState(),beforeProtected);
 assert.equal(await one('SELECT display_name FROM public.gi_profiles WHERE id=$1',[chief]),
   beforeProfiles.find(p=>p.id===chief).display_name);
 const afterSave=await profiles(),afterNames=await names();
 await asUser(volunteer);await save('Živilė Petraitienė-Jonaitienė');
 await admin();assert.deepEqual(await profiles(),afterSave);assert.deepEqual(await names(),afterNames);
 for(const user of [candidate,pending,coordinator]) {
   await asUser(user);assert.equal((await save('Synthetic Named Member')).needs_completion,false);
 }
 await admin();assert.deepEqual(await protectedState(),beforeProtected);
 for(const signature of ['public.gi_my_profile_name()','public.gi_update_my_full_name(text)']) {
   assert.equal(await one("SELECT has_function_privilege('anon',$1,'EXECUTE')",[signature]),false);
   assert.equal(await one("SELECT has_function_privilege('service_role',$1,'EXECUTE')",[signature]),false);
   assert.equal(await one("SELECT prosecdef FROM pg_proc WHERE oid=$1::regprocedure",[signature]),false);
 }
 await db.exec('SET ROLE anon');await assert.rejects(get,/permission denied/);
 console.log('PASS owner-only profile correction, blocked/stale sessions, pending completion and unchanged roles/review rights');

 await admin();
 let sequence=800;
 for(const full_name of [null,'Jonas','Ieva D.','Anna ʼʼ']) {
   await assert.rejects(()=>sql('INSERT INTO auth.users(id,raw_user_meta_data) VALUES($1,$2)',
     [uid(sequence++),{full_name}]),/pilną vardą/);
 }
 const registered=uid(sequence++);
 await sql('INSERT INTO auth.users(id,raw_user_meta_data) VALUES($1,$2)',[registered,
   {full_name:'  Ona\u00a0Petraitienė  ',role:'admin',can_prepare_documents:true,
    membership_intent:'existing_volunteer',preferred_activity:'field'}]);
 assert.deepEqual(await one(`SELECT jsonb_build_object('display_name',display_name,'role',role,
   'documents',can_prepare_documents,'intent',membership_intent) FROM public.gi_profiles WHERE id=$1`,[registered]),
   {display_name:'Ona Petraitienė',role:'pending',documents:false,intent:'existing_volunteer'});
 assert.equal(await one('SELECT full_name FROM private.gi_receipt_full_names WHERE owner_id=$1',[registered]),'Ona Petraitienė');
 await asUser(registered);await assert.rejects(get,/unavailable/);
 console.log('PASS direct Auth signup rejects incomplete names and cannot promote metadata to permissions');

 await admin();
 const scope=uid(850);
 await sql("INSERT INTO private.gi_monthly_travel_policy(id,enabled,drive_id,root_id) VALUES($1,true,'SyntheticDrive','SyntheticRoot')",[scope]);
 await sql("UPDATE private.gi_expense_project_config SET monthly_policy_id=$1,drive_id='SyntheticDrive',root_id='SyntheticRoot' WHERE project_id=$2",[scope,project]);
 async function snapshot(number) {
   await expense(number,volunteer,project,'accepted');
   await sql(`INSERT INTO private.gi_real_receipt_delivery(project_id,receipt_id,registry_external_id,
     route_key,kind,travel,receipt_on,travel_ready) SELECT $1,$2,m.external_id,r.route_key,'fuel',
     '{"route":"Synthetic route","confirmed":true}','2026-12-01',false
     FROM private.gi_real_project_registry m JOIN private.gi_real_receipt_routes r ON r.project_id=m.project_id
     WHERE m.project_id=$1 AND r.user_id=$3`,[project,uid(number),volunteer]);
   return one('SELECT to_jsonb(d) FROM private.gi_real_receipt_delivery d WHERE receipt_id=$1',[uid(number)]);
 }
 const oldReceipt=await snapshot(860);
 assert.equal(oldReceipt.monthly_snapshot.fullName,'Živilė Petraitienė-Jonaitienė');
 await asUser(volunteer);await save('Živilė Jonaitienė');await admin();
 const nextReceipt=await snapshot(861);
 assert.equal(nextReceipt.monthly_snapshot.fullName,'Živilė Jonaitienė');
 assert.deepEqual(await one('SELECT to_jsonb(d) FROM private.gi_real_receipt_delivery d WHERE receipt_id=$1',[uid(860)]),oldReceipt);
 console.log('PASS saved full name reaches future monthly receipt snapshots without rewriting history');
}
