"""Real receipt browser acceptance, isolated local stack only; no external credentials."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from uuid import uuid4
from pathlib import Path
from subprocess import run
from pilot import BASE, KEY, fixture, sql, rpc
from real_case_ui import run_real_receipt_storage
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
    # Runs after the four prior synthetic reservations. No provider or Drive calls.
    assert sql("SELECT scan_budget FROM private.gi_receipt_inbox_config WHERE singleton") == '0'
    assert sql("SELECT has_function_privilege('authenticated',"
               "'private.gi_receipt_inbox_worker(uuid,uuid,text,text,uuid,uuid,text,jsonb)','EXECUTE')") == 'f'
    registry=f'synthetic-scan-{project}'
    car=str(uuid4())
    sql(f"INSERT INTO private.gi_real_expense_members VALUES('{project}','{review_id}','review') ON CONFLICT DO NOTHING;"
        f"INSERT INTO private.gi_real_receipt_vehicles VALUES('{project}','{car}','{submit_id}','Synthetic car',true);"
        f"INSERT INTO private.gi_real_receipt_fuel_sheets VALUES('{project}','{submit_id}','synthetic_scan',true,"
        "'{\"spreadsheetId\":\"SyntheticSheet\"}');"
        "UPDATE private.gi_receipt_inbox_config SET enabled=true;")
    assert rpc('gi_receipt_inbox_enabled',{},submit_token) is True
    landing=BASE.rstrip('/')+'/__gi_inbox_acceptance__'
    page.set_viewport_size({'width':375,'height':667})
    page.route(landing,lambda route:route.fulfill(content_type='text/html',body='<main id="root"></main>'))
    page.goto(landing)
    page.add_script_tag(path=str(Path(__file__).resolve().parents[2]/'pilot'/'scoped-cases.js'))
    def open_as(token, uid):
        page.evaluate('''({key,token,uid})=>{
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
          // This browser acceptance uses real DB/Auth for the durable transaction.
          // Background Edge handling is tested separately with synthetic services.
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
    }''',{'key':KEY,'token':token,'uid':uid})
    open_as(submit_token,submit_id)
    page.get_by_role('heading',name='Pateikti kvitą',exact=True).wait_for()
    def fill(name,kind,purpose,route=None):
        page.get_by_label('Čekio nuotrauka arba PDF',exact=True).set_input_files({
          'name':name+'.pdf','mimeType':'application/pdf','buffer':b'%PDF-1.4\n'+name.encode()+b'\n%%EOF\n'})
        page.get_by_label('Išlaidos rūšis',exact=True).select_option(kind)
        if route:
            page.get_by_label('Maršrutas',exact=True).fill(route)
        page.get_by_label('Kelionės tikslas' if route else 'Pirkimo paskirtis',exact=True).fill(purpose)
    for old in ['Kvito data','Suma (EUR)','Transporto priemonė','Kuro kiekis (l)']:
        assert page.get_by_label(old,exact=True).count()==0
    fill('cable','other','Synthetic cable')
    assert not page.get_by_label('Maršrutas',exact=True).is_visible()
    page.get_by_role('button',name='Pateikti kvitą',exact=True).click()
    page.get_by_text('Kvitas išsaugotas ir perduotas apdoroti.',exact=False).wait_for()
    fill('fuel','fuel','Synthetic inspection','A – B')
    page.get_by_label('Prašau kompensacijos',exact=True).check()
    page.get_by_role('button',name='Pateikti be automatinio nuskaitymo',exact=True).click()
    page.get_by_text('Kvitas išsaugotas ir perduotas apdoroti.',exact=False).wait_for()
    rows=rpc('gi_receipt_inbox_list',{'p_project':project},submit_token)
    assert len(rows)==2 and all(r['state']=='queued' and r['path'] is None for r in rows),rows
    assert {r['purpose']:r['compensation'] for r in rows}=={'Synthetic cable':False,'Synthetic inspection':True}
    assert sql(f"SELECT count(*) FROM private.gi_real_expenses WHERE project_id='{project}' "
               "AND description IN ('Synthetic cable','Synthetic inspection')")=='0'
    # Repeat the very same request after a simulated lost response.
    fuel=next(r for r in rows if r['route'])
    replay=rpc('gi_receipt_inbox_submit',{'p_project':project,'p_id':fuel['id'],'p_purpose':fuel['purpose'],
               'p_route':fuel['route'],'p_compensation':True,'p_allow_scan':False},submit_token)
    assert replay=={'id':fuel['id'],'duplicate':True,'state':'queued'}
    from json import loads
    def worker(receipt='NULL',lease='NULL',op='claim',data='NULL'):
        raw=sql(f"SELECT private.gi_receipt_inbox_worker('{project}','{submit_id}',"
                f"'synthetic_scan','{registry}',{receipt},{lease},'{op}',{data})")
        return loads(raw) if raw else None
    ids={}
    fuel_id=next(r['id'] for r in rows if r['purpose']=='Synthetic inspection')
    assert worker("'"+str(uuid4())+"'") is None
    for n in range(2):
        claim=worker("'"+fuel_id+"'") if n==0 else worker()
        assert claim['kind']==('fuel' if n==0 else 'non_fuel')
        key="'"+str(claim['id'])+"'"
        lease="'"+str(claim['lease'])+"'"
        assert worker(key,lease,'verify')=='verified'
        assert worker(key,lease,'reserve')=='scan_limit'
        reason='scan_limit' if claim['allow_scan'] else 'not_scanned'
        assert worker(key,lease,'review',"'{" + '"reason":"' + reason + '"}' + "'::jsonb")==reason
        ids[claim['kind']]=claim['id']
    seen=rpc('gi_receipt_inbox_list',{'p_project':project},review_token)
    assert len(seen)==2 and all(r['state']=='review' and r['verified'] and r['path'] for r in seen),seen
    assert all(r['own_submission'] is False for r in seen)
    open_as(review_token,review_id)
    card=page.locator('details.expense-item').filter(has_text='Synthetic inspection')
    card.locator('summary').click()
    with page.expect_download() as downloaded:
        card.get_by_role('button',name='Atsisiųsti kvitą peržiūrai').click()
    assert Path(downloaded.value.path()).read_bytes()==b'%PDF-1.4\nfuel\n%%EOF\n'
    card.get_by_label('Data iš kvito').fill('2026-11-16')
    card.get_by_label('Suma iš kvito (EUR)').fill('35,92')
    card.get_by_label('Litrai iš kvito').fill('35,42')
    card.get_by_role('button',name='Patvirtinti kvito duomenis').click()
    page.get_by_role('button',name='Patvirtinti kvito duomenis').first.wait_for(state='hidden')
    assert all(r['own_submission'] for r in rpc('gi_receipt_inbox_list',{'p_project':project},submit_token))
    for kind,receipt in ids.items():
        args={'p_project':project,'p_id':receipt,'p_date':'2026-11-16',
              'p_cents':3592 if kind=='fuel' else 599,'p_litres':35.42 if kind=='fuel' else None}
        assert rpc('gi_receipt_inbox_review',args,review_token)=='posted'
        assert rpc('gi_receipt_inbox_review',args,review_token)=='posted'
    assert sql(f"SELECT count(*) FROM private.gi_real_receipt_delivery WHERE project_id='{project}' "
               f"AND receipt_id IN ('{ids['fuel']}','{ids['non_fuel']}') AND receipt_on=DATE '2026-11-16'")=='2'
    assert rpc('gi_receipt_inbox_list',{'p_project':project},submit_token)==[]
    assert sql(f"SELECT count(*) FROM private.gi_real_receipt_delivery WHERE project_id='{project}' "
               f"AND receipt_id IN ('{ids['fuel']}','{ids['non_fuel']}')")=='2'
    assert sql(f"SELECT travel->>'route' FROM private.gi_real_receipt_delivery WHERE receipt_id='{ids['fuel']}'")=='A – B'
    assert sql(f"SELECT count(*) FROM receipt_scan_private.reservations WHERE owner_id='{submit_id}'")=='4'
    print('PASS one-submit receipts: real private originals, no uploader amounts/dates, review once, no extra scan reservations')

    # Exercise the production reservation function, with two distinct consented
    # originals competing for the final slot. No request goes to an OCR service.
    assert sql("SELECT additional_scans FROM private.gi_receipt_inbox_config")=='0'
    assert sql("SELECT count(*) FROM receipt_scan_private.reservations")=='4'
    sql("UPDATE private.gi_receipt_inbox_config SET scan_budget=1,additional_scans=100,"
        "scan_until=now()+interval '1 day' WHERE singleton")
    legacy={'p_project':project,'p_hash':sha256(b'legacy cannot spend a new slot').hexdigest(),'p_attempt':0}
    assert rpc('receipt_scan_reserve',legacy,submit_token)=='quota_exhausted'
    open_as(submit_token,submit_id)
    leases=[]
    for name in ('batch-first','batch-final-a','batch-final-b'):
        if name=='batch-first':
            fill(name,'fuel',name,'Synthetic route')
        else:
            fill(name,'other',name)
        with page.expect_response(lambda response:'/rpc/gi_receipt_inbox_submit' in response.url) as reply:
            page.get_by_role('button',name='Pateikti kvitą',exact=True).click()
        key="'"+reply.value.json()['id']+"'"
        claim=worker(key)
        lease="'"+claim['lease']+"'"
        assert worker(key,lease,'verify')=='verified'
        leases.append((key,lease))
    def reserve_job(job):
        return worker(*job,'reserve')
    first,*last=leases
    assert reserve_job(first)=='reserved' and reserve_job(first)=='scan_limit'
    # All older reservations are charged to today in this synthetic stack.
    # This crosses both former day limits while still enforcing the lifetime ceiling.
    sql("UPDATE receipt_scan_private.reservations SET utc_day=current_date;"
        "UPDATE private.gi_receipt_inbox_config SET scan_until='infinity';"
        "INSERT INTO receipt_scan_private.reservations(owner_id,project_id,file_hash,attempt,utc_day) "
        f"SELECT '{submit_id}','{project}',md5(n::text)||md5(n::text),0,current_date "
        "FROM generate_series(1,97) n")
    from json import dumps
    as_json=lambda payload:"'"+dumps(payload)+"'::jsonb"
    key,lease=first
    assert worker(key,lease,'review',as_json({'reason':'unreadable'}))=='unreadable'
    sql(f"UPDATE public.gi_profiles SET role='admin' WHERE id='{submit_id}';"
        f"INSERT INTO private.gi_real_expense_members VALUES('{project}','{submit_id}','review')")
    receipt_id=key.strip("'")
    args={'p_project':project,'p_id':receipt_id,'p_date':'2026-11-16','p_cents':500,'p_litres':2}
    assert rpc('gi_receipt_inbox_review',args,submit_token,{403})['code']=='42501'
    sql(f"UPDATE private.gi_receipt_inbox SET review_owner=owner_id,retry_requested=true,"
        f"previous_scan_reason=reason WHERE project_id='{project}' AND id={key}")
    assert rpc('gi_receipt_inbox_review',args,review_token,{403})['code']=='42501'
    claim=worker(key)
    assert claim['named_review'] is True
    second_lease="'"+claim['lease']+"'"
    assert worker(key,second_lease,'verify')=='verified'
    assert worker(key,second_lease,'reserve')=='reserved_batch'
    assert worker(key,second_lease,'reserve')=='scan_limit'
    assert worker(key,second_lease,'post',as_json({'category':'fuel','receipt_on':'2026-11-16',
                  'amount_eur_cents':500,'fuel_litres':2})) is None
    assert worker(key,second_lease,'suggest',as_json({'date':'2026-11-16','cents':500,'litres':2,'reason':None}))=='review'
    assert sql(f"SELECT count(*) FROM private.gi_real_expenses WHERE project_id='{project}' AND id={key}")=='0'
    page.evaluate("fragment=>{location.hash=fragment}",f'kvitas/{project}/{receipt_id}')
    open_as(submit_token,submit_id)
    card=page.locator('details.expense-item').filter(has_text='batch-first')
    card.get_by_role('button',name='Patvirtinti kvito duomenis').wait_for()
    assert card.evaluate('element=>element.open')
    assert card.get_by_label('Data iš kvito').input_value()=='2026-11-16'
    assert card.get_by_label('Suma iš kvito (EUR)').input_value()=='5,00'
    assert card.get_by_label('Litrai iš kvito').input_value()=='2'
    card.get_by_role('button',name='Patvirtinti kvito duomenis').click()
    page.wait_for_function("()=>!document.querySelector('.expense-item[open] form')")
    assert rpc('gi_receipt_inbox_review',args,submit_token)=='posted'
    assert sql(f"SELECT confirmed_by='{submit_id}' AND confirmed_at IS NOT NULL AND "
               f"previous_scan_reason='unreadable' FROM private.gi_receipt_inbox WHERE id={key}")=='t'
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(reserve_job,last))==['reserved_batch','scan_limit']
    sql("UPDATE private.gi_receipt_inbox_config SET additional_scans=100 WHERE singleton")
    assert all(reserve_job(job)=='scan_limit' for job in last)
    assert sql("SELECT count(*) FROM receipt_scan_private.reservations")=='104'
    print('PASS 100 additional slots: existing four retained, legacy isolated, last slot serialized, reactivation idempotent')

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
