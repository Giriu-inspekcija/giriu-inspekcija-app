// Runs against actual migrations in navigation_database's disposable database.
import assert from 'node:assert/strict';

export async function verifySystemAccounts({db,sql,one,admin,asUser,uid,migration,
 chief,coordinator,volunteer,candidate,pending,unverified,project}) {
 await admin();
 const system=[uid(900),uid(901),uid(902)],lookalike=uid(903),spoofed=uid(904);
 const emails=['gi-receipt-cron@giriuinspekcija.invalid',
   'receipts-recovery@giriuinspekcija.lt','receipts-tech@giriuinspekcija.lt'];
 for(const [index,id] of [...system,lookalike,spoofed].entries()) {
   await sql(`INSERT INTO auth.users(id,email,email_confirmed_at,raw_user_meta_data)
     VALUES($1,$2,now(),$3)`,[id,emails[index]||`receipts-tech-${index}@example.invalid`,
     {full_name:'Synthetic Technical Person',...(id===spoofed?
       {is_system_account:true,account_type:'system'}:{})}]);
 }
 // The recovery identity already has a distinct, narrowly scoped original
 // reader grant; classification must leave this grant and all human roles alone.
 await sql(`INSERT INTO private.gi_real_receipt_recovery_readers(auth_user_id,project_id,owner_id,route_key)
   SELECT $1,project_id,user_id,route_key FROM private.gi_real_receipt_routes
   WHERE project_id=$2 AND user_id=$3`,[system[1],project,chief]);
 const protectedState=()=>one(`SELECT jsonb_build_object(
   'auth',(SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM auth.users u),
   'profiles',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.gi_profiles p),
   'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY project_id,user_id,permission) FROM private.gi_real_expense_members m),
   'routes',(SELECT jsonb_agg(to_jsonb(r) ORDER BY project_id,user_id) FROM private.gi_real_receipt_routes r),
   'readers',(SELECT jsonb_agg(to_jsonb(r) ORDER BY auth_user_id,project_id,owner_id,route_key) FROM private.gi_real_receipt_recovery_readers r),
   'expenses',(SELECT jsonb_agg(to_jsonb(e) ORDER BY project_id,id) FROM private.gi_real_expenses e),
   'inbox',(SELECT jsonb_agg(to_jsonb(q) ORDER BY project_id,id) FROM private.gi_receipt_inbox q),
   'receipt_functions',(SELECT jsonb_agg(jsonb_build_array(p.oid,p.prosrc,p.proacl) ORDER BY p.oid)
     FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname IN ('private','public') AND
       (p.proname LIKE 'gi_receipt_%' OR p.proname LIKE 'gi_real_receipt_%' OR p.proname='gi_real_expense_access')),
   'storage_policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY policyname) FROM pg_policies p
     WHERE schemaname='storage'))`);
 const beforeProtected=await protectedState(),beforeCounts=[];
 for(const user of [chief,coordinator]) {
   await asUser(user);beforeCounts.push(await one('SELECT public.gi_navigation_counts()'));
 }
 await admin();
 await db.exec(await migration('20261205124940_gi_system_accounts.sql'));
 assert.deepEqual(await protectedState(),beforeProtected,
   'classification preserves Auth identities, roles, expense data and recovery permissions');
 assert.deepEqual((await sql('SELECT user_id FROM private.gi_system_accounts ORDER BY user_id')).rows.map(r=>r.user_id),system,
   'only the exact known confirmed technical accounts are classified');
 assert.equal(await one("SELECT relrowsecurity FROM pg_class WHERE oid='private.gi_system_accounts'::regclass"),true);

 for(const [index,user] of [chief,coordinator].entries()) {
   await asUser(user);
   const visible=(await sql('SELECT id FROM public.gi_profiles')).rows.map(r=>r.id);
   assert.ok(system.every(id=>!visible.includes(id)),'technical accounts are absent from staff people queries');
   assert.ok([pending,unverified,candidate,volunteer,lookalike,spoofed].every(id=>visible.includes(id)),
     'real pending/candidate members, unconfirmed registrations and email lookalikes remain visible');
   const found=(await sql('SELECT * FROM public.gi_member_emails($1::uuid[])',
     ['{'+[...system,pending,unverified,candidate,lookalike,spoofed].join(',')+'}'])).rows;
   assert.ok(system.every(id=>!found.some(row=>row.user_id===id)),'email RPC does not re-expose technical accounts');
   assert.ok([pending,unverified,candidate,lookalike,spoofed].every(id=>found.some(row=>row.user_id===id)));
   assert.equal(found.find(row=>row.user_id===unverified).verified,false);
   assert.deepEqual(await one('SELECT public.gi_navigation_counts()'),
     {...beforeCounts[index],team:beforeCounts[index].team-system.length},
     'only the three technical registrations are removed from the actionable badge');
   assert.equal(await one('SELECT private.gi_is_system_account($1)',[spoofed]),false,
     'self-reported metadata cannot classify or hide a person');
 }
 console.log('PASS exact system-account classification, staff people/email filtering and matching team badge with real registrations preserved');

 for(const user of system) {
   await asUser(user);
   assert.deepEqual([...(await sql('SELECT id FROM public.gi_profiles')).rows],[{id:user}],
     'each technical identity retains its own profile access');
   assert.equal(await one('SELECT private.gi_is_system_account($1)',[user]),true);
   assert.equal(await one('SELECT private.gi_role()'),'pending');
   assert.deepEqual([...(await sql('SELECT * FROM public.gi_real_my_expense_projects()')).rows],[]);
 }
 await asUser(chief);
 assert.equal((await sql('SELECT * FROM public.gi_real_my_expense_projects()')).rows
   .find(row=>row.project_id===project).can_review,true);
 await asUser(volunteer);
 assert.equal((await sql('SELECT * FROM public.gi_real_my_expense_projects()')).rows
   .find(row=>row.project_id===project).can_submit,true);
 await asUser(null);
 assert.equal(await one('SELECT private.gi_is_system_account($1)',[system[0]]),false);
 console.log('PASS technical self-profile access, no added membership/review rights and unchanged human expense access');

 for(const role of ['authenticated','anon']) {
   await admin();
   for(const privilege of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) {
     assert.equal(await one('SELECT has_table_privilege($1,$2,$3)',
       [role,'private.gi_system_accounts',privilege]),false);
   }
   if(role==='authenticated')await asUser(chief);
   else await db.exec('SET ROLE anon');
   await assert.rejects(()=>sql('SELECT * FROM private.gi_system_accounts'),/permission denied/);
   await assert.rejects(()=>sql('INSERT INTO private.gi_system_accounts(user_id,purpose) VALUES($1,$2)',
     [pending,'Untrusted classification']),/permission denied/);
   await assert.rejects(()=>sql('UPDATE private.gi_system_accounts SET purpose=$1 WHERE user_id=$2',
     ['Untrusted change',system[0]]),/permission denied/);
   await assert.rejects(()=>sql('DELETE FROM private.gi_system_accounts WHERE user_id=$1',[system[0]]),/permission denied/);
 }
 await admin();
 assert.deepEqual(await protectedState(),beforeProtected);
 assert.equal(await one('SELECT count(*)::int FROM private.gi_system_accounts'),system.length);
 console.log('PASS private registry denies client reads/writes and rejected mutations preserve identities and recovery grants');
}
