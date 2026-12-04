"""Real receipt browser acceptance, isolated local stack only; no external credentials."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from json import loads, dumps
from uuid import uuid4
from pathlib import Path
from subprocess import run
from pilot import BASE, KEY, fixture, sql, rpc
from real_case_ui import run_real_receipt_storage, open_expense_history
from playwright.sync_api import sync_playwright

def verify_scan_reservations(project, submit_id, submit_token, review_token):
    # This fixture runs only on the disposable loopback stack. No OCR provider.
    sql(f"INSERT INTO private.gi_real_project_registry VALUES ('synthetic-scan-{project}','{project}','active');"
        f"INSERT INTO private.gi_real_receipt_routes VALUES ('{project}','{submit_id}','synthetic_scan');")
    files = [sha256(data).hexdigest() for data in (b"test original A", b"test original B")]

    def reserve(digest, attempt, token=submit_token):
        return rpc('receipt_scan_reserve', {'p_project': project, 'p_hash': digest, 'p_attempt': attempt}, token)

    assert reserve(files[0], 0, review_token) == 'forbidden'
    assert reserve(files[0], 1) == 'invalid_attempt'
    with ThreadPoolExecutor(max_workers=4) as pool:
        for attempt in (0, 1):
            for digest in files:
                results = list(pool.map(lambda _: reserve(digest, attempt), range(4)))
                assert results.count('reserved') == 1 and results.count('duplicate') == 3, results
    # Moving the disposable ledger to yesterday simulates a new daily window.
    sql(f"UPDATE receipt_scan_private.reservations SET utc_day=current_date-1 WHERE owner_id='{submit_id}'")
    assert all(reserve(digest, attempt) == 'duplicate' for digest in files for attempt in (0, 1))
    assert sql(f"SELECT count(*) FROM receipt_scan_private.reservations WHERE owner_id='{submit_id}'") == '4'
    print('PASS receipt scan: four lifetime slots, concurrent replay denied, UTC rollover preserves duplicates')

def check_receipt_inbox(page, project, submit_id, review_id, submit_token, review_token):
    # The earlier legacy Storage checks ran without an approval policy. Enable
    # the current policy using only this disposable project's synthetic users.
    assert sql("SELECT count(*) FROM private.gi_expense_policy") == '0'
    assert sql("SELECT scan_budget FROM private.gi_receipt_inbox_config WHERE singleton") == '0'
    assert sql("SELECT has_function_privilege('authenticated',"
               "'private.gi_receipt_inbox_worker(uuid,uuid,text,text,uuid,uuid,text,jsonb)','EXECUTE')") == 'f'
    registry=f'synthetic-scan-{project}'
    car=str(uuid4())
    sql(f"UPDATE public.gi_profiles SET role='admin' WHERE id='{review_id}';"
        f"DELETE FROM private.gi_real_expense_members WHERE project_id='{project}' AND permission='review';"
        f"INSERT INTO private.gi_real_receipt_routes VALUES('{project}','{review_id}','synthetic-director');"
        f"INSERT INTO private.gi_expense_policy(director_id,default_project) VALUES('{review_id}','{project}');"
        f"INSERT INTO private.gi_expense_project_config(project_id,open_submission,template_route_key) "
        f"VALUES('{project}',true,'synthetic-director');"
        f"INSERT INTO private.gi_real_receipt_vehicles VALUES('{project}','{car}','{submit_id}','Synthetic car',true);"
        f"INSERT INTO private.gi_real_receipt_fuel_sheets VALUES('{project}','{submit_id}','synthetic_scan',true,"
        "'{\"spreadsheetId\":\"SyntheticSheet\"}');"
        "UPDATE private.gi_receipt_inbox_config SET enabled=true;")
    # New members receive submission access via the profile trigger. A
    # coordinator has no approval permission until it is expressly delegated.
    new_id, _, new_token=fixture('receipt-new-volunteer')
    coordinator_id, _, coordinator_token=fixture('receipt-new-coordinator')
    sql(f"UPDATE public.gi_profiles SET role='volunteer' WHERE id='{new_id}';"
        f"UPDATE public.gi_profiles SET role='coordinator' WHERE id='{coordinator_id}';")
    for uid,token,director in [(submit_id,submit_token,False),(new_id,new_token,False),
                               (coordinator_id,coordinator_token,False),(review_id,review_token,True)]:
        projects=rpc('gi_real_my_expense_projects',{},token)
        current=next(p for p in projects if p['project_id']==project)
        assert (current['can_submit'],current['can_review'],current['is_default'],current['auto_approve_own']) == (True,director,True,director)
        assert rpc('gi_real_expense_workspace_enabled',{},token) is True
        assert rpc('gi_receipt_inbox_enabled',{},token) is True
    print('PASS current and newly approved volunteer submission; coordinator approval disabled; director sole reviewer')

    landing=BASE.rstrip('/')+'/__gi_inbox_acceptance__'
    page.set_viewport_size({'width':375,'height':667})
    page.route(landing,lambda route:route.fulfill(content_type='text/html',body='<main id="root"></main>'))
    page.goto(landing)
    page.add_script_tag(path=str(Path(__file__).resolve().parents[2]/'pilot'/'scoped-cases.js'))
    def open_as(token, uid, receipt=None):
        page.evaluate('''({key,token,uid,fragment})=>{
      location.hash=fragment;
      const headers={apikey:key,authorization:'Bearer '+token};
      const user=()=>({id:uid});
      const client={
        auth:{getSession:async()=>({data:{session:{user:{id:uid},access_token:token}}})},
        rpc:async(name,args)=>{
          const r=await fetch('/rest/v1/rpc/'+name,{method:'POST',
            headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(args??{})});
          return r.ok?{data:await r.json()}:{error:await r.json()};
        },
        functions:{invoke:async(name,options)=>{
          if(name!=='receipt-workspace-inbox')throw Error('Unexpected Edge request');
          if(options.body.inboxReview){
            const r=await client.rpc('gi_receipt_inbox_review',options.body.inboxReview);
            return r.error?r:{data:{status:r.data}};
          }
          if(!options.body.inboxSubmit)throw Error('Unexpected command');
          // Real DB/Auth/Storage for the durable transaction. OCR and delivery
          // are synthetic and separately exercised by the Edge worker tests.
          return client.rpc('gi_receipt_inbox_submit',options.body.inboxSubmit);
        }},
        storage:{from:bucket=>({
          upload:async(path,file,options)=>{
            const data=new FormData();data.append('cacheControl','3600');data.append('',file);
            const r=await fetch('/storage/v1/object/'+bucket+'/'+path,{method:'POST',
               headers:{...headers,'x-upsert':String(options.upsert)},body:data});
            return r.ok?{error:null}:{error:await r.json()};
          }
        })}
      };
      document.querySelector('#root').replaceChildren();
      return giRealCases({client,apiUrl:location.origin,publishableKey:key,user,root:document.querySelector('#root'),volunteers:()=>[],isStaff:()=>false}).open();
    }''',{'key':KEY,'token':token,'uid':uid,'fragment':f'kvitas/{project}/{receipt}' if receipt else ''})
        page.get_by_role('heading',name='Pateikti kvitą',exact=True).wait_for()

    def fill(name,kind,purpose,route=None):
        page.get_by_label('Čekio nuotrauka arba PDF',exact=True).set_input_files({
          'name':name+'.pdf','mimeType':'application/pdf','buffer':b'%PDF-1.4\n'+name.encode()+b'\n%%EOF\n'})
        page.get_by_label('Išlaidos rūšis',exact=True).select_option(kind)
        if route:
            page.get_by_label('Maršrutas',exact=True).fill(route)
        page.get_by_label('Kelionės tikslas' if route else 'Pirkimo paskirtis',exact=True).fill(purpose)

    def submit(approved=False):
        with page.expect_response(lambda response:response.request.method=='POST' and response.url.endswith('/rpc/gi_receipt_inbox_submit')) as reply:
            page.get_by_role('button',name='Pateikti kvitą',exact=True).click()
        assert reply.value.ok
        result=reply.value.json()
        assert result['state']=='queued' and result['duplicate'] is False
        assert result['approved'] is approved and result['approval_state']==('approved' if approved else 'pending')
        page.get_by_text('Kvitas išsaugotas ir automatiškai patvirtintas.' if approved else 'Kvitas išsaugotas ir perduotas apdoroti.',exact=False).wait_for()
        return result['id']

    def worker(receipt=None,lease=None,op='claim',data=None,owner=submit_id):
        route=sql(f"SELECT route_key FROM private.gi_real_receipt_routes WHERE project_id='{project}' AND user_id='{owner}'")
        key="'"+receipt+"'" if receipt else 'NULL'
        lease_sql="'"+lease+"'" if lease else 'NULL'
        payload="'"+dumps(data).replace("'","''")+"'::jsonb" if data is not None else 'NULL'
        raw=sql(f"SELECT private.gi_receipt_inbox_worker('{project}','{owner}',"
                f"'{route}','{registry}',{key},{lease_sql},'{op}',{payload})")
        return loads(raw) if raw else None

    def claim_verified(receipt,owner=submit_id):
        claim=worker(receipt,owner=owner)
        assert claim['id']==receipt and claim['status']=='leased'
        assert worker(receipt,claim['lease'],'verify',owner=owner)=='verified'
        return claim

    open_as(submit_token,submit_id)
    for old in ['Kvito data','Suma (EUR)','Transporto priemonė','Kuro kiekis (l)']:
        assert page.get_by_label(old,exact=True).count()==0
    assert page.get_by_role('button',name='Pateikti be automatinio nuskaitymo',exact=True).count()==0
    assert not page.get_by_label('Projektas',exact=True).is_visible()
    fill('cable','other','Synthetic cable')
    assert not page.get_by_label('Maršrutas',exact=True).is_visible()
    cable_id=submit()
    fill('fuel','fuel','Synthetic inspection','A – B')
    page.get_by_label('Prašau kompensacijos',exact=True).check()
    fuel_id=submit()
    rows=rpc('gi_receipt_inbox_list',{'p_project':project},submit_token)
    assert len(rows)==2 and all(r['state']=='queued' and r['path'] is None and not r['approved'] and not r['can_confirm'] for r in rows),rows
    assert {r['purpose']:r['compensation'] for r in rows}=={'Synthetic cable':False,'Synthetic inspection':True}
    assert sql(f"SELECT count(*) FROM private.gi_real_expenses WHERE project_id='{project}' "
               "AND description IN ('Synthetic cable','Synthetic inspection')")=='0'
    fuel=next(r for r in rows if r['id']==fuel_id)
    replay=rpc('gi_receipt_inbox_submit',{'p_project':project,'p_id':fuel_id,'p_purpose':fuel['purpose'],
               'p_route':fuel['route'],'p_compensation':True,'p_allow_scan':True},submit_token)
    assert replay=={'id':fuel_id,'duplicate':True,'state':'queued','approved':False,'approval_state':'pending'}
    assert worker(str(uuid4())) is None
    for receipt,kind in [(fuel_id,'fuel'),(cable_id,'non_fuel')]:
        job=claim_verified(receipt)
        assert job['kind']==kind and job['requires_review'] and not job['auto_approve_own']
        assert worker(receipt,job['lease'],'reserve')=='scan_limit'
        assert worker(receipt,job['lease'],'review',{'reason':'scan_limit'})=='scan_limit'
    seen=rpc('gi_receipt_inbox_list',{'p_project':project},review_token)
    assert len(seen)==2 and all(r['state']=='review' and r['verified'] and r['path'] and r['can_confirm'] and not r['own_submission'] for r in seen),seen
    assert rpc('gi_receipt_inbox_list',{'p_project':project},coordinator_token)==[]
    for token in [submit_token,coordinator_token]:
        args={'p_project':project,'p_id':fuel_id,'p_date':'2026-11-16','p_cents':3592,'p_litres':35.42}
        assert rpc('gi_receipt_inbox_review',args,token,{403})['code']=='42501'
    open_as(review_token,review_id)
    open_expense_history(page)
    card=page.locator('details.expense-item').filter(has_text='Synthetic inspection')
    card.locator(':scope > summary').wait_for()
    assert page.get_by_label('Išlaidų būsena',exact=True).input_value()=='pending'
    page.get_by_label('Savanoris',exact=True).select_option(submit_id)
    card.locator(':scope > summary').click()
    with page.expect_download() as downloaded:
        card.get_by_role('button',name='Atsisiųsti kvitą peržiūrai').click()
    assert Path(downloaded.value.path()).read_bytes()==b'%PDF-1.4\nfuel\n%%EOF\n'
    card.get_by_label('Data iš kvito').fill('2026-11-16')
    card.get_by_label('Suma iš kvito (EUR)').fill('35,92')
    card.get_by_label('Litrai iš kvito').fill('35,42')
    card.get_by_role('button',name='Patvirtinti kvito duomenis').click()
    card.get_by_role('button',name='Patvirtinti kvito duomenis').wait_for(state='hidden')
    for receipt,cents,litres in [(fuel_id,3592,35.42),(cable_id,599,None)]:
        args={'p_project':project,'p_id':receipt,'p_date':'2026-11-16','p_cents':cents,'p_litres':litres}
        assert rpc('gi_receipt_inbox_review',args,review_token)=='posted'
        assert rpc('gi_receipt_inbox_review',args,review_token)=='posted'
        assert sql(f"SELECT decision='accepted' AND reviewer_id='{review_id}' AND NOT auto_approved "
                   f"FROM private.gi_real_expenses WHERE project_id='{project}' AND id='{receipt}'")=='t'
    assert rpc('gi_receipt_inbox_list',{'p_project':project},submit_token)==[]
    assert sql(f"SELECT count(*) FROM private.gi_real_receipt_delivery WHERE project_id='{project}' "
               f"AND receipt_id IN ('{fuel_id}','{cable_id}') AND receipt_on=DATE '2026-11-16'")=='2'
    assert sql(f"SELECT travel->>'route' FROM private.gi_real_receipt_delivery WHERE receipt_id='{fuel_id}'")=='A – B'
    assert sql("SELECT count(*) FROM receipt_scan_private.reservations")=='4'
    print('PASS one-submit receipts: real private originals, preserved replay, no uploader amounts, director review once')

    # The 100 additional reservations never expire and have no daily throttle.
    # Browser submissions are real; no OCR or Google provider is ever called.
    sql("UPDATE private.gi_receipt_inbox_config SET scan_budget=1,additional_scans=100,scan_until='infinity' WHERE singleton")
    legacy={'p_project':project,'p_hash':sha256(b'legacy cannot spend a new slot').hexdigest(),'p_attempt':0}
    assert rpc('receipt_scan_reserve',legacy,submit_token)=='quota_exhausted'
    open_as(review_token,review_id)
    fill('director-auto','other','Synthetic director automatic')
    own_id=submit(approved=True)
    own=claim_verified(own_id,review_id)
    assert own['auto_approve_own'] and not own['requires_review'] and not own['named_review']
    assert worker(own_id,own['lease'],'reserve',owner=review_id)=='reserved_batch'
    assert worker(own_id,own['lease'],'reserve',owner=review_id)=='scan_limit'
    assert worker(own_id,own['lease'],'post',{'category':'non_fuel','receipt_on':'2026-11-16',
                  'amount_eur_cents':599,'fuel_litres':None},review_id)=='posted'
    assert sql(f"SELECT decision='accepted' AND reviewer_id=author_id AND auto_approved "
               f"FROM private.gi_real_expenses WHERE project_id='{project}' AND id='{own_id}'")=='t'
    print('PASS director receipt approved on submission and posted automatically without another reviewer')
    open_expense_history(page)
    status_filter=page.get_by_label('Išlaidų būsena',exact=True)
    assert status_filter.input_value()=='pending'
    status_filter.select_option('accepted')
    own_card=page.locator('details.expense-item').filter(has_text='Synthetic director automatic')
    own_card.locator(':scope > summary').wait_for()
    page.get_by_label('Savanoris',exact=True).select_option(review_id)
    assert own_card.is_visible()
    status_filter.select_option('pending')
    assert not own_card.is_visible()
    status_filter.select_option('accepted')
    page.get_by_label('Savanoris',exact=True).select_option(submit_id)
    assert not own_card.is_visible()
    assert page.locator('details.expense-item').filter(has_text='Synthetic inspection').is_visible()
    print('PASS pending-first expense view; approved entries require selection; author filter uses real authenticated IDs')

    fill('director-repair','fuel','Synthetic director repair','Synthetic route')
    repair_id=submit(approved=True)
    repair=claim_verified(repair_id,review_id)
    assert worker(repair_id,repair['lease'],'reserve',owner=review_id)=='reserved_batch'
    assert worker(repair_id,repair['lease'],'suggest',{'date':'2026-11-16','cents':None,'litres':None,'reason':'missing_amount'},review_id)=='review'
    own_row=next(r for r in rpc('gi_receipt_inbox_list',{'p_project':project},review_token) if r['id']==repair_id)
    assert own_row['approved'] and own_row['can_confirm'] and own_row['own_submission']
    # Retrying the same original consumes exactly one distinct retry reservation.
    sql(f"UPDATE private.gi_receipt_inbox SET review_owner=owner_id,retry_requested=true,"
        f"previous_scan_reason=reason WHERE project_id='{project}' AND id='{repair_id}'")
    repaired=claim_verified(repair_id,review_id)
    assert repaired['auto_approve_own'] and not repaired['requires_review'] and not repaired['named_review']
    assert worker(repair_id,repaired['lease'],'reserve',owner=review_id)=='reserved_batch'
    assert worker(repair_id,repaired['lease'],'reserve',owner=review_id)=='scan_limit'
    assert worker(repair_id,repaired['lease'],'suggest',{'date':'2026-11-16','cents':None,'litres':None,'reason':'missing_amount'},review_id)=='review'
    open_as(review_token,review_id,repair_id)
    card=page.locator('details.expense-item').filter(has_text='Synthetic director repair')
    card.get_by_role('button',name='Išsaugoti kvito duomenis').wait_for()
    assert card.evaluate('element=>element.open')
    assert 'Patvirtinta' in card.locator(':scope > summary').inner_text()
    assert 'kitas įgaliotas' not in card.inner_text()
    assert card.get_by_label('Data iš kvito').input_value()=='2026-11-16'
    assert card.get_by_label('Suma iš kvito (EUR)').input_value()==''
    assert card.get_by_label('Litrai iš kvito').input_value()==''
    card.get_by_label('Suma iš kvito (EUR)').fill('5,00')
    card.get_by_role('button',name='Išsaugoti kvito duomenis').click()
    card.get_by_role('button',name='Išsaugoti kvito duomenis').wait_for(state='hidden')
    args={'p_project':project,'p_id':repair_id,'p_date':'2026-11-16','p_cents':500,'p_litres':None}
    assert rpc('gi_receipt_inbox_review',args,review_token)=='posted'
    assert sql(f"SELECT confirmed_by='{review_id}' AND confirmed_at IS NOT NULL AND "
               f"previous_scan_reason='missing_amount' FROM private.gi_receipt_inbox WHERE id='{repair_id}'")=='t'
    assert sql(f"SELECT kind='fuel' AND NOT travel_ready AND journey_id IS NULL AND vehicle_id IS NULL AND fuel_litres IS NULL "
               f"FROM private.gi_real_receipt_delivery WHERE receipt_id='{repair_id}'")=='t'
    print('PASS own incomplete OCR stays approved; director repairs own data; optional litres create no invented travel')

    open_as(new_token,new_id)
    fill('new-volunteer','other','Synthetic new volunteer receipt')
    member_id=submit()
    member=claim_verified(member_id,new_id)
    assert member['requires_review'] and not member['auto_approve_own']
    assert worker(member_id,member['lease'],'reserve',owner=new_id)=='reserved_batch'
    assert worker(member_id,member['lease'],'post',{'category':'non_fuel','receipt_on':'2026-11-16',
                  'amount_eur_cents':500,'fuel_litres':None},new_id) is None
    assert worker(member_id,member['lease'],'suggest',{'date':'2026-11-16','cents':500,'litres':None,'reason':None},new_id)=='review'
    args={'p_project':project,'p_id':member_id,'p_date':'2026-11-16','p_cents':500,'p_litres':None}
    for token in [new_token,coordinator_token]:
        assert rpc('gi_receipt_inbox_review',args,token,{403})['code']=='42501'
    open_as(new_token,new_id,member_id)
    card=page.locator('details.expense-item').filter(has_text='Synthetic new volunteer receipt')
    card.locator(':scope > summary').wait_for()
    assert 'Laukia patvirtinimo' in card.locator(':scope > summary').inner_text()
    assert card.get_by_role('button',name='Patvirtinti kvito duomenis').count()==0
    open_as(review_token,review_id,member_id)
    card=page.locator('details.expense-item').filter(has_text='Synthetic new volunteer receipt')
    card.get_by_role('button',name='Patvirtinti kvito duomenis').wait_for()
    assert card.get_by_label('Suma iš kvito (EUR)').input_value()=='5,00'
    card.get_by_role('button',name='Patvirtinti kvito duomenis').click()
    card.get_by_role('button',name='Patvirtinti kvito duomenis').wait_for(state='hidden')
    assert sql(f"SELECT decision='accepted' AND reviewer_id='{review_id}' AND NOT auto_approved "
               f"FROM private.gi_real_expenses WHERE id='{member_id}'")=='t'
    print('PASS newly approved volunteer uploads; readable OCR still awaits director; volunteer/coordinator cannot approve')

    open_as(new_token,new_id)
    fill('declined','other','Synthetic declined receipt')
    declined_id=submit()
    declined=claim_verified(declined_id,new_id)
    assert worker(declined_id,declined['lease'],'review',{'reason':'scan_limit'},new_id)=='scan_limit'
    decline_args={'p_project':project,'p_id':declined_id,'p_note':'Synthetic duplicate purchase'}
    for token in [new_token,coordinator_token]:
        assert rpc('gi_receipt_inbox_decline',decline_args,token,{403})['code']=='42501'
    open_as(review_token,review_id,declined_id)
    card=page.locator('details.expense-item').filter(has_text='Synthetic declined receipt')
    card.locator(':scope > details > summary').click()
    card.get_by_label('Atmetimo priežastis').fill(decline_args['p_note'])
    card.get_by_role('button',name='Atmesti kvitą',exact=True).click()
    page.get_by_text('Atmetimo priežastis: '+decline_args['p_note'],exact=True).wait_for()
    assert rpc('gi_receipt_inbox_decline',decline_args,review_token) is True
    assert worker(declined_id,owner=new_id) is None
    assert worker(declined_id,declined['lease'],'post',{'category':'non_fuel','receipt_on':'2026-11-16',
                  'amount_eur_cents':500,'fuel_litres':None},new_id) is None
    rejected=next(r for r in rpc('gi_receipt_inbox_list',{'p_project':project},new_token) if r['id']==declined_id)
    assert rejected['state']=='declined' and rejected['approval_state']=='declined' and not rejected['approved'] and not rejected['can_confirm']
    assert rejected['decline_note']==decline_args['p_note']
    assert sql(f"SELECT count(*) FROM private.gi_real_expenses WHERE id='{declined_id}'")=='0'
    assert sql(f"SELECT count(*) FROM storage.objects s JOIN private.gi_receipt_inbox q ON q.object_name=s.name "
               f"WHERE s.bucket_id='gi-real-receipts' AND q.id='{declined_id}'")=='1'
    print('PASS real inbox decline with reason; original retained, posting/retry blocked, no expense created')

    # Fill only the disposable ledger, then race two actual verified jobs for
    # the final reservation. Moving them all to today crosses both old limits.
    open_as(submit_token,submit_id)
    last=[]
    for name in ['batch-final-a','batch-final-b']:
        fill(name,'other',name)
        receipt=submit()
        last.append((receipt,claim_verified(receipt)['lease']))
    used=int(sql("SELECT count(*) FROM receipt_scan_private.reservations"))
    assert used==8,used
    remaining=103-used
    sql("UPDATE receipt_scan_private.reservations SET utc_day=current_date;"
        "INSERT INTO receipt_scan_private.reservations(owner_id,project_id,file_hash,attempt,utc_day) "
        f"SELECT '{submit_id}','{project}',md5('synthetic-filler-'||n::text)||md5(n::text),0,current_date "
        f"FROM generate_series(1,{remaining}) n")
    def reserve_job(job):
        return worker(job[0],job[1],'reserve')
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(reserve_job,last))==['reserved_batch','scan_limit']
    sql("UPDATE private.gi_receipt_inbox_config SET additional_scans=100 WHERE singleton")
    assert all(reserve_job(job)=='scan_limit' for job in last)
    assert sql("SELECT count(*) FROM receipt_scan_private.reservations")=='104'
    print('PASS 100 additional slots: legacy four retained, no daily/expiry limit, concurrent last slot serialized, reactivation idempotent')

def main():
    scheduler = Path(__file__).resolve().parents[2] / 'ops' / 'receipt-scheduler'
    run(['node', '--test', str(scheduler / 'worker.test.mjs')], check=True)
    run(['node', str(scheduler / 'isolated-auth-gateway.mjs')], check=True, timeout=150)
    # pilot.py checks ALL endpoints are loopback before importing these helpers.
    assert sql("SELECT count(*) FROM private.gi_real_case_gate WHERE singleton AND NOT enabled AND NOT expenses_enabled") == '1'
    submit_id, _, submit_token = fixture('receipt-browser-submit')
    review_id, _, review_token = fixture('receipt-browser-review')
    sql(f"UPDATE public.gi_profiles SET role='volunteer' WHERE id='{submit_id}';"
        f"UPDATE public.gi_profiles SET role='coordinator' WHERE id='{review_id}';")
    project = str(uuid4())
    sql(f"INSERT INTO private.gi_real_expense_projects(id,label) VALUES ('{project}','Synthetic Receipt Browser');"
        f"INSERT INTO private.gi_real_expense_members(project_id,user_id,permission) VALUES "
        f"('{project}','{submit_id}','submit'),('{project}','{review_id}','review');")
    assert rpc('gi_real_workspace_enabled',{},submit_token) is False
    assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is False
    sql("UPDATE private.gi_real_case_gate SET expenses_enabled=true WHERE singleton AND NOT enabled")
    try:
        # Exercise the actual receipt-only release configuration, not case access.
        assert rpc('gi_real_workspace_enabled',{},submit_token) is False
        assert rpc('gi_real_workspace_enabled',{},review_token) is False
        assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is True
        assert rpc('gi_real_expense_workspace_enabled',{},review_token) is True
        def revoke_review():
            assert sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{project}' "
                       f"AND user_id='{review_id}' AND permission='review' RETURNING 1") == '1'
        with sync_playwright() as playwright:
            browser=playwright.chromium.launch()
            try:
                run_real_receipt_storage(browser.new_page(accept_downloads=True),BASE,KEY,submit_token,review_token,project,revoke_review)
            finally:
                browser.close()
        verify_scan_reservations(project, submit_id, submit_token, review_token)
        with sync_playwright() as playwright:
            browser=playwright.chromium.launch()
            try:
                check_receipt_inbox(browser.new_page(),project,submit_id,review_id,submit_token,review_token)
            finally:
                browser.close()
    finally:
        sql("UPDATE private.gi_receipt_inbox_config SET enabled=false WHERE singleton;"
            "UPDATE private.gi_real_case_gate SET expenses_enabled=false WHERE singleton")
    assert rpc('gi_real_workspace_enabled',{},submit_token) is False
    assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is False
    assert sql("SELECT count(*) FROM private.gi_real_case_gate WHERE singleton AND NOT enabled AND NOT expenses_enabled") == '1'

if __name__ == '__main__':
    main()
