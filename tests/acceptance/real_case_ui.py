"""Focused browser contract for scoped-case UI with synthetic mocked SDK.
General authorization is exercised by real_case_core.py. The default invocation
requires a bootstrapped disposable Supabase stack and runs the real Storage
journey before the mocked SDK suite. Use --real-receipt-storage for the real
journey alone or --mocked-sdk-only for standalone SDK fixture checks.
The real journey requires GI_RECEIPT_ fixture values:
API_URL, ANON_KEY, DB_PORT, DB_PASSWORD, SUBMIT_TOKEN and REVIEW_TOKEN.
Optional SUBMIT_USER_ID and REVIEW_USER_ID must match the access token subjects.
Require the real private receipt Storage PASS marker; a green mocked SDK run
 does not verify this contract.
"""
from base64 import b64decode, b64encode
from pathlib import Path
from uuid import UUID
from playwright.sync_api import sync_playwright

JS=Path(__file__).resolve().parents[2]/'pilot'/'scoped-cases.js'

def open_expense_history(page):
    summary=page.locator('.expense-review > summary')
    summary.wait_for()
    if not summary.evaluate('(element) => element.parentElement.open'):
        summary.click()


def run_real_receipt_storage(page, api_url, anon_key, submit_token, review_token, project_id, revoke_review):
    """Use a fresh page and an empty disposable project. Revoke only review access."""
    from hashlib import sha256
    from urllib.parse import urlsplit
    from uuid import uuid4

    origin=urlsplit(api_url)
    assert origin.scheme in ('http','https') and origin.hostname in ('127.0.0.1','localhost','::1')
    assert not (origin.username or origin.password or origin.query or origin.fragment) and origin.path in ('','/')
    landing=api_url.rstrip('/')+'/__gi_receipt_acceptance__'
    page.set_viewport_size({'width':375,'height':667})
    page.route(landing,lambda route:route.fulfill(content_type='text/html',body='<main id="root"></main>'))
    page.goto(landing)
    page.add_script_tag(path=str(JS))
    page.evaluate('''({key,submit,review}) => {
      let token=submit,loseFinalize=true;
      window.trace=[];
      const liveFetch=(path,options={})=>fetch(path,{...options,cache:'no-store',redirect:'error',
        headers:{apikey:key,Authorization:'Bearer '+token,...options.headers}});
      window.realRpc=async (name,args)=>{
        const r=await liveFetch('/rest/v1/rpc/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args??{})});
        const value=await r.json();
        return r.ok?{data:value,error:null}:{data:null,error:value};
      };
      const object='/storage/v1/object/';
      window.receiptGet=path=>liveFetch(object+'authenticated/gi-real-receipts/'+path);
      const client={
        auth:{getSession:async()=>({error:null,data:{session:{access_token:token,user:{id:token===submit
          ?window.workspaceMobile?.submitter??'submitter':window.workspaceMobile?.reviewer??'reviewer'}}}})},
        functions:{invoke:async(name,{method,headers,body})=>{
          if(name!=='receipt-workspace')throw Error('Unexpected Edge function');
          // No default Authorization here: verify what the production UI passes to invoke.
          const r=await fetch('/functions/v1/'+name,{method,redirect:'error',cache:'no-store',
            headers:{apikey:key,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
          return r.ok?{data:await r.json(),error:null}:{data:null,error:{message:'Synthetic delivery failure'}};
        }},rpc:async(name,args)=>{
        const mobile=window.workspaceMobile;
        if(mobile&&['gi_real_reserve_receipt','gi_real_finalize_receipt','gi_real_submit_expense_receipt',
                    'gi_real_submit_workspace_receipt'].includes(name))mobile.writes.push([name,args]);
        const result=await realRpc(name,args);
        if(mobile?.loseFuel&&name==='gi_real_submit_workspace_receipt'&&args.p_kind==='fuel'&&
           !result.error&&result.data===args.p_id){
          mobile.loseFuel=false;
          return {data:null,error:{message:'Synthetic lost Workspace acknowledgement'}};
        }
        if(!result.error&&['gi_real_reserve_receipt','gi_real_finalize_receipt'].includes(name))trace.push([name,args,result.data]);
        if(!result.error&&name==='gi_real_finalize_receipt'&&loseFinalize){
          loseFinalize=false;return {data:null,error:{message:'Synthetic lost finalize response'}};
        }
        return result;
      },storage:{from:bucket=>({
        upload:async(path,file,{upsert})=>{
          const body=new FormData();body.append('cacheControl','3600');body.append('',file);
          const r=await liveFetch(object+bucket+'/'+path,{method:'POST',headers:{'x-upsert':String(upsert)},body});
          if(r.ok){
            trace.push(['upload',path]);
            // Storage has accepted the bytes, but the expense is not finalized yet.
            const pending=await receiptGet(path);
            if(![400,403,404].includes(pending.status))throw Error('Pending receipt GET was not denied');
            const [,reservation]=trace.find(([step,,reservedPath])=>step==='gi_real_reserve_receipt'&&reservedPath===path);
            const lookup=await realRpc('gi_real_project_expenses',{
              p_project:reservation.p_project,p_id:reservation.p_id,p_after:null
            });
            if(lookup.error||!Array.isArray(lookup.data)||lookup.data.length!==0)
              throw Error('Pending receipt appeared in exact expense lookup');
          }
          return {error:r.ok?null:{message:'Storage upload rejected'}};
        },download:async path=>{
          if(bucket!=='gi-real-receipts')throw Error('Unexpected bucket');
          const r=await receiptGet(path);return r.ok?{data:await r.blob(),error:null}:{error:{message:'Storage download denied'}};
        }
      })}};
      const ui=giRealCases({client,user:()=>({id:token===submit
        ?window.workspaceMobile?.submitter??'submitter':window.workspaceMobile?.reviewer??'reviewer'}),
        isStaff:()=>token===review,volunteers:()=>[],root:document.querySelector('#root')});
      window.asReceiptReviewer=()=>{token=review;return ui.open();};
      window.asReceiptSubmitter=(reopen=false)=>{token=submit;if(reopen)return ui.open();};
      return ui.open();
    }''',{'key':anon_key,'submit':submit_token,'review':review_token})
    png=b64decode(page.evaluate('''() => {
      const canvas=document.createElement('canvas');canvas.width=640;canvas.height=480;
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,640,480);
      ctx.fillStyle='black';ctx.font='24px sans-serif';ctx.fillText('Synthetic receipt',32,40);
      const patch=ctx.createImageData(256,256),noise=crypto.getRandomValues(new Uint8Array(65536));
      for(let i=0;i<noise.length;i++){
        patch.data[4*i]=noise[i];patch.data[4*i+1]=(noise[i]+i)%256;patch.data[4*i+2]=noise[i^255];patch.data[4*i+3]=255;
      }
      ctx.putImageData(patch,32,64);return canvas.toDataURL('image/png').split(',')[1];
    }'''))
    assert 65536<len(png)<=10485760
    query={'p_project':project_id,'p_id':None,'p_after':None}
    list_rows=lambda:page.evaluate("args=>realRpc('gi_real_project_expenses',args)",query)
    case_gate=page.evaluate("realRpc('gi_real_workspace_enabled')")
    assert case_gate['error'] is None and isinstance(case_gate['data'],bool)
    assert page.evaluate("realRpc('gi_real_expense_workspace_enabled')")=={'data':True,'error':None}
    assert list_rows()=={'data':[],'error':None}
    original={'p_filename':'original.png','p_mime':'image/png','p_size':len(png),'p_sha256':sha256(png).hexdigest()}
    for size in (0,10485761):
        invalid={**original,'p_project':project_id,'p_id':str(uuid4()),'p_size':size}
        result=page.evaluate("args=>realRpc('gi_real_reserve_receipt',args)",invalid)
        assert result['data'] is None and result['error']['code']=='23514'
    page.get_by_role('heading',name='Pateikti kvitą',exact=True).wait_for()
    page.get_by_label('Projektas',exact=True).select_option(project_id)
    page.get_by_label('Suma (EUR)',exact=True).fill('12,30')
    page.get_by_label('Išlaidų paskirtis',exact=True).fill('Synthetic private receipt')
    camera=page.get_by_label('Čekio nuotrauka arba PDF',exact=True)
    submit=page.get_by_role('button',name='Pateikti išlaidas',exact=True)
    writes=[]

    def record_write(request):
        path=urlsplit(request.url).path
        if request.method=='POST' and (path.startswith('/storage/v1/object/') or path.rsplit('/',1)[-1] in (
            'gi_real_reserve_receipt','gi_real_finalize_receipt','gi_real_submit_expense_receipt')):
            writes.append(path)

    page.on('request',record_write)
    for size in (0,10485761):
        camera.evaluate('''(input,size)=>{
          const transfer=new DataTransfer();
          transfer.items.add(new File([new Uint8Array(size)],'invalid.png',{type:''}));
          input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
        }''',size)
        submit.click()
        page.get_by_role('status').filter(has_text='Kvito failas negali būti tuščias arba didesnis nei 10 MiB.').wait_for()
        assert camera.is_enabled() and submit.is_enabled() and not writes
    page.remove_listener('request',record_write)
    camera.evaluate('''(input,encoded)=>{
      const file=new File([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],'original.png',{type:''});
      const transfer=new DataTransfer();transfer.items.add(file);input.files=transfer.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }''',b64encode(png).decode())
    # Simulate the mobile native file provider's arrayBuffer rejection; FileReader must preserve the bytes.
    camera.evaluate("input=>Object.defineProperty(input.files[0],'arrayBuffer',{value:async()=>{throw new TypeError('Load failed')}})")
    page.get_by_role('button',name='Pateikti išlaidas',exact=True).click()
    retry=page.get_by_role('button',name='Pakartoti tą patį pateikimą',exact=True)
    retry.wait_for()
    assert page.evaluate('trace.map(([step])=>step)')==[
        'gi_real_reserve_receipt','upload','gi_real_finalize_receipt'
    ], 'Expected Storage and finalize to succeed before the synthetic response loss'
    committed,=list_rows()['data']
    retry.click()
    success=page.get_by_role('status').filter(has_text='Išlaidos pateiktos serveryje.')
    success.wait_for()
    reserve,upload,finalize,reserve_again,finalize_again=page.evaluate('trace')
    receipt_id,path=reserve[1]['p_id'],reserve[2]
    assert UUID(path).version==4 and receipt_id in success.inner_text()
    assert reserve_again==reserve==['gi_real_reserve_receipt',{**original,'p_project':project_id,'p_id':receipt_id},path]
    assert upload==['upload',path] and finalize_again==finalize==['gi_real_finalize_receipt',{
        'p_project':project_id,'p_id':receipt_id,'p_amount_eur_cents':1230,
        'p_purpose':'Synthetic private receipt','p_request_compensation':False},receipt_id]
    assert list_rows()['data']==[committed] and committed['id']==receipt_id
    assert committed['receipt_storage'] is True and committed['receipt_size']==len(png)
    assert not {'receipt_base64','png_base64','receipt_storage_path'}.intersection(committed)
    page.evaluate('asReceiptReviewer()')
    lookup=page.evaluate("args=>realRpc('gi_real_project_expenses',args)",{**query,'p_id':receipt_id})
    assert lookup['error'] is None
    detail,=lookup['data']
    assert detail['id']==receipt_id and detail['receipt_storage_path']==path
    assert detail['receipt_filename']==original['p_filename'] and detail['receipt_mime']==original['p_mime']
    assert not {'receipt_base64','png_base64'}.intersection(detail)
    open_expense_history(page)
    page.get_by_label('Rodyti išlaidas',exact=True).select_option(project_id)
    page.locator('.expense-item > summary').click()
    with page.expect_download() as downloaded:
        page.get_by_role('button',name='Atsisiųsti kvito originalą',exact=True).click()
    assert downloaded.value.suggested_filename=='original.png' and downloaded.value.path().read_bytes()==png
    get_status=lambda:page.evaluate('async path=>(await receiptGet(path)).status',path)
    assert get_status()==200
    unexpected_downloads=[]
    page.on('download',lambda download:unexpected_downloads.append(download.suggested_filename))
    object_url=api_url.rstrip('/')+'/storage/v1/object/authenticated/gi-real-receipts/'+path

    def revoke_before_object_get(route):
        # The UI already received the authorized lookup; let Storage decide again.
        assert route.request.method=='GET'
        revoke_review()
        route.continue_()

    page.route(object_url,revoke_before_object_get,times=1)
    receipt=page.get_by_role('button',name='Atsisiųsti kvito originalą',exact=True)
    denied=page.get_by_text('Nepavyko gauti kvito originalo. Bandykite dar kartą.',exact=True)
    with page.expect_response(object_url) as object_response:
        receipt.click()
    assert object_response.value.status in (400,403,404)
    denied.wait_for()
    assert receipt.is_enabled() and not unexpected_downloads
    # A subsequent click from the same open pane must fail at the lookup too.
    with page.expect_response(api_url.rstrip('/')+'/rest/v1/rpc/gi_real_project_expenses') as lookup:
        receipt.click()
    assert lookup.value.ok and lookup.value.json()==[]
    denied.wait_for()
    assert receipt.is_enabled() and not unexpected_downloads
    assert page.evaluate("realRpc('gi_real_expense_workspace_enabled')")=={'data':False,'error':None}
    assert list_rows()=={'data':[],'error':None} and get_status() in (400,403,404)
    page.evaluate('asReceiptSubmitter()')
    assert page.evaluate("realRpc('gi_real_workspace_enabled')")==case_gate
    assert page.evaluate("realRpc('gi_real_expense_workspace_enabled')")=={'data':True,'error':None}
    assert get_status()==200 and list_rows()['data']==[committed]
    print('PASS real private receipt Storage: invalid size, same-id retry, original bytes, revoked object GET')


def deliver_workspace_receipt(project, receipt, *, claim, advance, destination, request, read_original):
    """Disposable server candidate. No HTTP client or credentials are provided here.

    request(method, path, query, headers, body, timeout) returns (status, payload).
    destination resolves a server route and durable, non-recycled file/row slots.
    read_original reads only the exact claimed private object and honors its timeout.
    """
    from datetime import datetime, timezone
    from hashlib import sha256
    from json import dumps
    from re import fullmatch
    from uuid import uuid4

    job=claim(project,receipt)
    if job is None:
        return 'not_claimed'
    lease=job['lease_id']
    deadline=datetime.fromisoformat(job['lease_until'])

    def timeout():
        remaining=(deadline-datetime.now(timezone.utc)).total_seconds()-2
        if remaining<=0:
            raise TimeoutError('Receipt lease budget exhausted')
        return min(10,remaining)

    def google(method,path,query=None,headers=None,body=None):
        return request(method,path,query or {},headers or {},body,timeout())

    def change(state,ref=None):
        return advance(project,receipt,lease,state,ref)

    def slot(tab,row,width,values):
        if type(row) is not int or row<2 or not tab or len(values)!=ord(width)-ord('A')+1:
            raise ValueError('Invalid receipt sheet slot')
        quoted=tab.replace("'","''")
        return {'range':f"'{quoted}'!A{row}:{width}{row}",'values':[values]}

    try:
        journey=job['journey_id']
        dest=destination(job['route_key'],project,receipt,journey)
        drive,folder,sheet=(dest[key] for key in ('drive_id','folder_id','sheet_id'))
        if any(not fullmatch(r'[A-Za-z0-9_-]{1,180}',value) for value in (drive,folder,sheet)):
            raise ValueError('Invalid destination ID')
        rows=[slot(dest['receipt_tab'],dest['receipt_row'],'H',
                   [project,receipt,journey or '',job['kind'],job['amount_eur_cents'],
                    job['purpose'],job['request_compensation'],drive])]
        if journey:
            if dest['journey_tab']==dest['receipt_tab']:
                raise ValueError('Journey and receipt tabs must differ')
            travel=job['travel']
            rows.append(slot(dest['journey_tab'],dest['journey_row'],'G',
                             [project,receipt,journey,travel['travel_on'],travel['origin'],
                              travel['destination'],travel['distance_m']]))
        if job['state']=='processing':
            original=(b64decode(job['original_base64']) if job['storage_object'] is None
                      else read_original('gi-real-receipts',job['storage_object'],timeout()))
            mime=job['mime']
            signature=(mime=='application/pdf' and original.startswith(b'%PDF-') and original.rstrip().endswith(b'%%EOF')
                       or mime=='image/png' and original.startswith(bytes.fromhex('89504e470d0a1a0a0000000d49484452')) and original.endswith(bytes.fromhex('0000000049454e44ae426082'))
                       or mime=='image/jpeg' and original.startswith(bytes.fromhex('ffd8ff')) and original.endswith(bytes.fromhex('ffd9')))
            if not signature or len(original)!=job['size'] or sha256(original).hexdigest()!=job['sha256']:
                raise ValueError('Original does not match claim')
            props={'project_id':project,'receipt_id':receipt}
            path='/drive/v3/files/'+drive
            query={'fields':'id,parents,appProperties,mimeType,trashed','supportsAllDrives':'true'}
            status,metadata=google('GET',path,query)
            if status==404:
                boundary=uuid4().hex
                metadata={'id':drive,'name':job['filename'],'parents':[folder],'appProperties':props,'mimeType':mime}
                prefix=(f'--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+dumps(metadata)
                        +f'\r\n--{boundary}\r\nContent-Type: {mime}\r\n\r\n').encode()
                status,_=google('POST','/upload/drive/v3/files',{'uploadType':'multipart','supportsAllDrives':'true'},
                                {'Content-Type':'multipart/related; boundary='+boundary},
                                prefix+original+f'\r\n--{boundary}--\r\n'.encode())
                if status not in (200,201,409):
                    raise OSError('Drive create not confirmed')
                status,metadata=google('GET',path,query)
            if (status!=200 or metadata.get('id')!=drive or metadata.get('parents')!=[folder]
                or metadata.get('appProperties')!=props or metadata.get('mimeType')!=mime or metadata.get('trashed') is not False):
                raise OSError('Drive destination or identity not confirmed')
            status,stored=google('GET',path,{'alt':'media','supportsAllDrives':'true'})
            if status!=200 or stored!=original:
                raise OSError('Drive original not confirmed')
            if not change('drive_stored',drive):
                return 'lease_lost'
        elif job['state']!='drive_stored' or job['drive_ref']!=drive:
            raise ValueError('Drive checkpoint does not match destination')
        status,result=google('POST','/v4/spreadsheets/'+sheet+'/values:batchUpdate',
                             headers={'Content-Type':'application/json'},
                             body=dumps({'valueInputOption':'RAW','data':rows}).encode())
        if (status!=200 or len(result.get('responses',[]))!=len(rows)
            or any(entry.get('updatedCells')!=len(row['values'][0]) for entry,row in zip(result['responses'],rows))):
            raise OSError('Sheets batch not confirmed')
    except (OSError,ValueError,KeyError,TypeError,AttributeError):
        return 'retry' if change('retry') else 'lease_lost'
    return 'sheets_recorded' if change('sheets_recorded') else 'lease_lost'


def run_disposable_receipt_browser():
    """Use an already bootstrapped local stack and two authenticated synthetic fixtures."""
    from os import environ
    from subprocess import run
    from uuid import uuid4

    def fixture(name):
        key='GI_RECEIPT_'+name
        value=environ.get(key)
        if not value:
            raise SystemExit(f'Missing disposable receipt fixture setting: {key}')
        return value

    def fixture_user(kind,token):
        from json import loads

        # Read only the fixture ID; Supabase verifies the token on every request.
        try:
            _,payload,_=token.split('.')
            claims=loads(b64decode(payload+'='*(-len(payload)%4),altchars=b'-_',validate=True))
            subject=UUID(claims['sub'])
            explicit=environ.get(f'GI_RECEIPT_{kind}_USER_ID')
            if explicit is not None and UUID(explicit)!=subject:
                raise ValueError('fixture mismatch')
        except (ValueError,KeyError,TypeError,AttributeError):
            raise SystemExit(f'Invalid or mismatched disposable receipt {kind} fixture identity') from None
        return str(subject)

    submit_token,review_token=fixture('SUBMIT_TOKEN'),fixture('REVIEW_TOKEN')
    project=str(uuid4())
    submitter=fixture_user('SUBMIT',submit_token)
    reviewer=fixture_user('REVIEW',review_token)
    assert submitter!=reviewer
    port=int(fixture('DB_PORT'))
    assert 1<=port<=65535
    api_url,anon_key=fixture('API_URL'),fixture('ANON_KEY')
    db_env={'PATH':environ['PATH'],'PGHOST':'127.0.0.1','PGPORT':str(port),
            'PGDATABASE':'postgres','PGUSER':'postgres','PGPASSWORD':fixture('DB_PASSWORD'),
            'PGCONNECT_TIMEOUT':'5'}

    def sql(statement):
        result=run(['psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1'],
                   input=statement,text=True,capture_output=True,env=db_env,timeout=15)
        if result.returncode!=0:
            raise RuntimeError('Local receipt fixture SQL failed; check disposable stack setup')
        return result.stdout.strip()

    sql(f"""BEGIN;
        INSERT INTO private.gi_real_expense_projects(id,label)
          VALUES ('{project}','Synthetic Receipt Browser');
        INSERT INTO private.gi_real_expense_members(project_id,user_id,permission)
          VALUES ('{project}','{submitter}','submit'),('{project}','{reviewer}','review');
        COMMIT;""")

    def revoke_review():
        assert sql(f"""DELETE FROM private.gi_real_expense_members
          WHERE project_id='{project}' AND user_id='{reviewer}' AND permission='review'
          RETURNING 1;""")=='1'

    with sync_playwright() as playwright:
        browser=playwright.chromium.launch()
        try:
            page=browser.new_page(accept_downloads=True)
            edge_url=api_url.rstrip('/')+'/functions/v1/receipt-workspace'
            invocations=[]

            def fake_edge(route):
                req=route.request
                invocations.append((req.method,req.headers.get('authorization')=='Bearer '+submit_token,
                                    req.post_data_json))
                failed=len(invocations)==1
                route.fulfill(status=503 if failed else 202,
                              json={'status':'not_configured' if failed else 'retry'})

            page.route(edge_url,fake_edge)
            run_real_receipt_storage(page,api_url,anon_key,submit_token,review_token,project,revoke_review)
            assert invocations==[], 'Legacy submission must not trigger Workspace delivery'
            # realRpc still points at the loopback disposable stack, as the submitter.
            original=b'%PDF-1.4\nSynthetic Workspace receipt\n%%EOF\n'
            common={'p_project':project,'p_id':str(uuid4()),'p_expected_user':submitter,
                    'p_amount_eur_cents':1230,'p_purpose':'Synthetic Workspace receipt',
                    'p_request_compensation':False,'p_kind':'non_fuel',
                    'p_travel':{'receipt_confirmed':True,'receipt_on':'2026-01-03'},
                    'p_receipt_base64':b64encode(original).decode(),'p_mime':'application/pdf',
                    'p_filename':'workspace.pdf'}
            submit=lambda args:page.evaluate("args=>realRpc('gi_real_submit_workspace_receipt',args)",args)
            lookup=lambda rid:page.evaluate("args=>realRpc('gi_real_project_expenses',args)",
                                            {'p_project':project,'p_id':rid,'p_after':None})
            registry_key='synthetic-browser-'+project
            sql(f"INSERT INTO private.gi_real_project_registry VALUES ('{registry_key}','{project}','active');"
                f"INSERT INTO private.gi_real_receipt_routes VALUES ('{project}','{reviewer}','synthetic_other');")
            assert submit(common)['error']['code']=='42501'  # Active binding, no submitter route.
            assert lookup(common['p_id'])=={'data':[],'error':None}
            sql(f"INSERT INTO private.gi_real_receipt_routes VALUES ('{project}','{submitter}','synthetic_owner');"
                f"DELETE FROM private.gi_real_project_registry WHERE external_id='{registry_key}';")
            assert page.evaluate("realRpc('gi_real_workspace_receipt_projects')")=={'data':[],'error':None}
            assert submit(common)['error']['code']=='42501'  # Route and membership, no binding.
            assert lookup(common['p_id'])=={'data':[],'error':None}
            sql(f"INSERT INTO private.gi_real_project_registry VALUES ('{registry_key}','{project}','active');")
            assert page.evaluate("realRpc('gi_real_workspace_receipt_projects')")=={'data':[project],'error':None}
            assert submit({**common,'p_expected_user':reviewer})['error']['code']=='42501'

            # Exercise the public SQL RPC as authenticated, not the HTTP gateway's JWT filter.
            # Preserve the fixture's identity and session claims; shorten only its expiry for this transaction.
            claims_hex=b64decode(submit_token.split('.')[1]+'===' ,altchars=b'-_').hex()
            stale_id=common['p_id']
            encoded=common['p_receipt_base64']
            sql(f"""BEGIN;
                SET LOCAL ROLE authenticated;
                DO $test$
                DECLARE expiry numeric:=extract(epoch FROM clock_timestamp())+2;
                BEGIN
                  PERFORM set_config('request.jwt.claims',(
                    convert_from(decode('{claims_hex}','hex'),'UTF8')::jsonb
                    || jsonb_build_object('exp',expiry))::text,true);
                  IF auth.uid() IS DISTINCT FROM '{submitter}'::uuid
                     OR ('{project}'::uuid=ANY(public.gi_real_workspace_receipt_projects())) IS NOT TRUE
                     OR extract(epoch FROM clock_timestamp())>=expiry THEN
                    RAISE EXCEPTION 'Fresh receipt session was not authorized';
                  END IF;
                  PERFORM pg_sleep(greatest(0,expiry-extract(epoch FROM clock_timestamp()))::double precision+0.05);
                  BEGIN
                    PERFORM public.gi_real_submit_workspace_receipt('{project}','{stale_id}','{submitter}',
                      1230,'Synthetic Workspace receipt',false,'non_fuel',NULL,
                      '{encoded}','application/pdf','workspace.pdf');
                  EXCEPTION WHEN insufficient_privilege THEN
                    IF SQLERRM='Receipt Workspace submission unavailable' THEN RETURN; END IF;
                    RAISE;
                  END;
                  RAISE EXCEPTION 'Stale receipt session was accepted';
                END $test$;
                COMMIT;""")
            assert sql(f"""SELECT
                (SELECT count(*) FROM private.gi_real_expenses WHERE project_id='{project}' AND id='{stale_id}'),
                (SELECT count(*) FROM private.gi_real_receipt_delivery WHERE project_id='{project}' AND receipt_id='{stale_id}');""")=='0|0'
            print('PASS disposable Receipt Workspace stale session: intake denied, no expense or delivery row')
            travel={'confirmed':True,'travel_on':'2026-01-02','origin':'Synthetic A',
                    'destination':'Synthetic B','distance_m':12000}
            vehicle_id=str(uuid4())
            sql(f"INSERT INTO private.gi_real_receipt_vehicles VALUES "
                f"('{project}','{vehicle_id}','{submitter}','Synthetic browser vehicle',true);")
            intake={**common['p_travel'],**travel,'fuel_litres':12.345,'vehicle_id':vehicle_id}
            fuel={**common,'p_id':str(uuid4()),'p_kind':'fuel','p_travel':intake}
            for invalid in ({**common,'p_travel':{**common['p_travel'],**travel}},
                            {**fuel,'p_travel':None},
                            {**fuel,'p_travel':{**intake,'confirmed':False}},
                            {**fuel,'p_travel':{**intake,'distance_m':'12000'}}):
                assert submit(invalid)['error']['code']=='22023'
                assert lookup(invalid['p_id'])=={'data':[],'error':None}
            for args in (common,fuel):
                rid=args['p_id']
                assert submit(args)=={'data':rid,'error':None}
                row,=lookup(rid)['data']
                delivery=row['delivery']
                assert delivery['state']=='submitted' and delivery['kind']==args['p_kind'] and delivery['submitted_at']
                assert all(delivery[key] is None for key in ('processing_at','drive_stored_at','sheets_recorded_at','retry_after'))
                assert set(delivery)=={'state','kind','journey_id','submitted_at','processing_at',
                                       'drive_stored_at','sheets_recorded_at','retry_after'}
                if args is fuel:
                    assert UUID(delivery['journey_id']).version==4
                else:
                    assert delivery['journey_id'] is None
                assert b64decode(row['receipt_base64'])==original
                assert submit(args)=={'data':rid,'error':None}
                assert lookup(rid)=={'data':[row],'error':None}
            before=lookup(fuel['p_id'])
            for changed in ({'distance_m':13000},{'receipt_on':'2026-01-04'},{'fuel_litres':12.346}):
                assert submit({**fuel,'p_travel':{**intake,**changed}})['error']['code']=='22023'
                assert lookup(fuel['p_id'])==before

            # Exercise the private state machine, not a Google adapter. Only the local DB fixture calls it.
            from json import loads
            rid=fuel['p_id']
            key=f"'{project}','{rid}'"
            target=f"WHERE project_id='{project}' AND receipt_id='{rid}'"
            claim=lambda:sql(f'SELECT private.gi_real_claim_receipt_delivery({key});')
            for role in ('anon','authenticated','service_role'):
                assert sql(f"SELECT has_function_privilege('{role}', 'private.gi_real_claim_receipt_delivery(uuid,uuid)', 'EXECUTE'), has_function_privilege('{role}', 'private.gi_real_advance_receipt_delivery(uuid,uuid,uuid,text,text)', 'EXECUTE');")=='f|f'

            def advance(lease,state,drive=None):
                lease=str(UUID(lease))
                ref="'SyntheticDriveRef'" if drive else 'NULL'
                return sql(f"SELECT private.gi_real_advance_receipt_delivery({key},'{lease}','{state}',{ref});")

            job=loads(claim())
            first=job['lease_id']
            assert job['state']=='processing' and job['travel']==travel and job['route_key']=='synthetic_owner'
            assert b64decode(job['original_base64'])==original and claim()==''
            assert lookup(rid)['data'][0]['delivery']['state']=='processing'
            assert advance(first,'sheets_recorded')=='f'
            sql(f"UPDATE private.gi_real_receipt_delivery SET lease_until=clock_timestamp()-interval '1 second' {target};")
            second=loads(claim())['lease_id']
            assert second!=first and advance(first,'drive_stored',True)=='f'
            assert advance(second,'drive_stored',True)=='t'
            stored=lookup(rid)['data'][0]['delivery']
            assert stored['state']=='drive_stored' and stored['drive_stored_at'] and not stored['sheets_recorded_at']
            assert advance(second,'retry')=='t' and claim()==''
            waiting=lookup(rid)['data'][0]['delivery']
            assert waiting['state']=='retry' and waiting['retry_after'] and waiting['drive_stored_at']==stored['drive_stored_at']
            sql(f"UPDATE private.gi_real_receipt_delivery SET retry_after=clock_timestamp()-interval '1 second' {target};")
            resumed=loads(claim())
            assert resumed['state']=='drive_stored' and resumed['drive_ref']=='SyntheticDriveRef'
            assert advance(second,'sheets_recorded')=='f' and advance(resumed['lease_id'],'sheets_recorded')=='t'
            assert claim()=='' and advance(resumed['lease_id'],'retry')=='f'
            completed,=lookup(rid)['data']
            delivered=completed['delivery']
            assert delivered['state']=='sheets_recorded' and delivered['sheets_recorded_at'] and delivered['retry_after'] is None
            assert delivered['journey_id']==job['journey_id'] and delivered['drive_stored_at']==stored['drive_stored_at']
            assert not {'lease_id','drive_ref','route_key'}.intersection(delivered)
            assert b64decode(completed['receipt_base64'])==original
            assert submit(fuel)=={'data':rid,'error':None} and lookup(rid)=={'data':[completed],'error':None}
            # Reopen as the owner: the list must recover server delivery state,
            # not infer it from the expense decision or a prior submit response.
            page.evaluate('asReceiptSubmitter(true)')
            open_expense_history(page)
            page.get_by_label('Rodyti išlaidas',exact=True).select_option(project)
            cards=page.locator('.expense-item')
            fuel_card=cards.filter(has=page.get_by_text('Kvito ID: '+rid,exact=True))
            fuel_card.locator('summary').click()
            fuel_card.get_by_text('Kvito pristatymas: Įrašyta Sheets',exact=True).wait_for()
            assert fuel_card.get_by_text('Pateikta',exact=True).is_visible()
            assert fuel_card.get_by_text('Kelionės ID: '+delivered['journey_id'],exact=True).is_visible()
            common_id=common['p_id']
            ordinary=cards.filter(has=page.get_by_text('Kvito ID: '+common_id,exact=True))
            ordinary.locator('summary').click()
            ordinary.get_by_text('Kvito pristatymas: Pateikta pristatyti',exact=True).wait_for()
            assert ordinary.get_by_text('Kelionės ID:',exact=False).count()==0
            legacy=cards.filter(has=page.get_by_text('Kvito failas: original.png',exact=True))
            legacy.locator('summary').click()
            assert legacy.get_by_text('Pateikta',exact=True).is_visible()
            assert legacy.get_by_text('Kvito pristatymas:',exact=False).count()==0
            claimed=loads(sql(f"SELECT private.gi_real_claim_receipt_delivery('{project}','{common_id}');"))
            assert claimed['state']=='processing'
            page.get_by_role('button',name='Atnaujinti sąrašą',exact=True).click()
            ordinary.get_by_text('Kvito pristatymas: Apdorojama',exact=True).wait_for()
            assert ordinary.get_by_text('Pateikta',exact=True).is_visible()
            ordinary_target=f"WHERE project_id='{project}' AND receipt_id='{common_id}'"
            expire_ordinary=lambda:sql("UPDATE private.gi_real_receipt_delivery "
                                       f"SET lease_until=clock_timestamp()-interval '1 second' {ordinary_target};")
            for _ in range(4):
                expire_ordinary()
                assert loads(sql(f"SELECT private.gi_real_claim_receipt_delivery('{project}','{common_id}');"))['state']=='processing'
            assert lookup(common_id)['data'][0]['delivery']['state']=='processing'
            expire_ordinary()
            page.get_by_role('button',name='Atnaujinti sąrašą',exact=True).click()
            ordinary.get_by_text('Kvito pristatymas: Reikia administratoriaus pagalbos',exact=True).wait_for()
            assert ordinary.get_by_text('Pateikta',exact=True).is_visible() and ordinary.locator('time').count()==0
            assert fuel_card.get_by_text('Kvito pristatymas: Įrašyta Sheets',exact=True).is_visible()
            print('PASS disposable Receipt Workspace delivery: private leases, retry, stable IDs, original bytes and scoped browser refresh')

            # Exercise provider calls through the worker, not fixture-supplied success transitions.
            from email import policy
            from email.parser import BytesParser

            worker_args={**fuel,'p_id':str(uuid4()),'p_purpose':'=Synthetic literal text'}
            worker_id=worker_args['p_id']
            assert submit(worker_args)=={'data':worker_id,'error':None}
            worker_journey=lookup(worker_id)['data'][0]['delivery']['journey_id']
            worker_key=f"'{project}','{worker_id}'"
            drive_path='/drive/v3/files/SyntheticDriveRef'
            uploaded={}
            written={}
            attempts=[]
            expected_rows={"'Receipts'!A2:H2":[project,worker_id,worker_journey,'fuel',1230,
                                                '=Synthetic literal text',False,'SyntheticDriveRef'],
                           "'Journeys'!A3:G3":[project,worker_id,worker_journey,'2026-01-02',
                                                'Synthetic A','Synthetic B',12000]}

            def provider(method,path,query,headers,body,timeout):
                assert 0<timeout<=10
                attempts.append((method,path,query.get('alt')))
                if method=='GET' and path==drive_path:
                    assert query['supportsAllDrives']=='true'
                    if not uploaded:
                        return 404,None
                    return 200,uploaded['bytes'] if query.get('alt')=='media' else uploaded['metadata']
                if method=='POST' and path=='/upload/drive/v3/files':
                    assert not uploaded and query=={'uploadType':'multipart','supportsAllDrives':'true'}
                    envelope=('Content-Type: '+headers['Content-Type']+'\r\n\r\n').encode()+body
                    meta,part=list(BytesParser(policy=policy.default).parsebytes(envelope).iter_parts())
                    metadata=loads(meta.get_payload(decode=True))
                    assert metadata=={'id':'SyntheticDriveRef','name':'workspace.pdf','parents':['SyntheticFolder'],
                                      'appProperties':{'project_id':project,'receipt_id':worker_id},'mimeType':'application/pdf'}
                    assert part.get_content_type()=='application/pdf' and part.get_payload(decode=True)==original
                    uploaded.update(bytes=part.get_payload(decode=True),metadata={**metadata,'trashed':False})
                    raise TimeoutError('Synthetic Drive response lost after commit')
                assert method=='POST' and path=='/v4/spreadsheets/SyntheticSheet/values:batchUpdate'
                payload=loads(body)
                assert payload['valueInputOption']=='RAW' and len(payload['data'])==2
                assert {item['range']:item['values'][0] for item in payload['data']}==expected_rows
                first_write=not written
                written.update(expected_rows)
                if first_write:
                    raise TimeoutError('Synthetic Sheets response lost after commit')
                return 200,{'responses':[{'updatedCells':len(item['values'][0])} for item in payload['data']]}

            def claim_worker(p,r):
                assert (p,r)==(project,worker_id)
                raw=sql(f'SELECT private.gi_real_claim_receipt_delivery({worker_key});')
                return loads(raw) if raw else None

            def advance_worker(p,r,lease,state,ref):
                assert (p,r)==(project,worker_id) and state in ('drive_stored','sheets_recorded','retry')
                assert ref is None or ref=='SyntheticDriveRef'
                ref_sql="'SyntheticDriveRef'" if ref else 'NULL'
                return sql(f"SELECT private.gi_real_advance_receipt_delivery({worker_key},'{UUID(lease)}','{state}',{ref_sql});")=='t'

            def worker_destination(route,p,r,j):
                assert (route,p,r,j)==('synthetic_owner',project,worker_id,worker_journey)
                return {'drive_id':'SyntheticDriveRef','folder_id':'SyntheticFolder','sheet_id':'SyntheticSheet',
                        'receipt_tab':'Receipts','receipt_row':2,'journey_tab':'Journeys','journey_row':3}

            def no_storage(*_):
                raise AssertionError('Inline original must not read Storage')

            def deliver():
                return deliver_workspace_receipt(project,worker_id,claim=claim_worker,advance=advance_worker,
                                                 destination=worker_destination,request=provider,read_original=no_storage)

            def due():
                sql(f"UPDATE private.gi_real_receipt_delivery SET retry_after=clock_timestamp()-interval '1 second' WHERE project_id='{project}' AND receipt_id='{worker_id}';")

            assert deliver()=='retry' and uploaded['bytes']==original and not written
            waiting=lookup(worker_id)['data'][0]['delivery']
            assert waiting['state']=='retry' and not waiting['drive_stored_at'] and deliver()=='not_claimed'
            due()
            assert deliver()=='retry' and written==expected_rows
            checkpoint=lookup(worker_id)['data'][0]['delivery']
            assert checkpoint['state']=='retry' and checkpoint['drive_stored_at'] and not checkpoint['sheets_recorded_at']
            due()
            assert deliver()=='sheets_recorded' and deliver()=='not_claimed'
            finished,=lookup(worker_id)['data']
            assert finished['delivery']['state']=='sheets_recorded' and finished['delivery']['journey_id']==worker_journey
            assert finished['delivery']['drive_stored_at']==checkpoint['drive_stored_at']
            assert b64decode(finished['receipt_base64'])==original and written==expected_rows
            sheets_path='/v4/spreadsheets/SyntheticSheet/values:batchUpdate'
            assert attempts==[('GET',drive_path,None),('POST','/upload/drive/v3/files',None),
                              ('GET',drive_path,None),('GET',drive_path,'media'),
                              ('POST',sheets_path,None),('POST',sheets_path,None)]
            print('PASS disposable Receipt Workspace worker: exact Drive bytes, RAW Sheets rows, ambiguous commit recovery')

            # Drive the routed form through real loopback intake, not a direct submit RPC.
            from hashlib import sha256

            page.evaluate('ids=>{window.workspaceMobile={...ids,writes:[],loseFuel:true};return asReceiptSubmitter(true)}',
                          {'submitter':submitter,'reviewer':reviewer})
            page.get_by_role('heading',name='Pateikti kvitą',exact=True).wait_for()
            field=lambda title:page.get_by_label(title,exact=True)
            category=page.get_by_label('Kvito kategorija')
            send=page.get_by_role('button',name='Pateikti išlaidas',exact=True)
            success=page.get_by_role('status').filter(has_text='Išlaidos pateiktos serveryje.')
            writes=lambda:page.evaluate('workspaceMobile.writes')
            workspace_rpc='gi_real_submit_workspace_receipt'

            def fill_receipt(body):
                field('Projektas').select_option(project)
                field('Suma (EUR)').fill('12,30')
                field('Išlaidų paskirtis').fill('  Synthetic Workspace receipt  ')
                field('Čekio nuotrauka arba PDF').set_input_files({
                    'name':'workspace.pdf','mimeType':'application/pdf','buffer':body})
                date=field('Kvito data')
                date.fill('')
                before_writes=writes()
                send.click()
                page.get_by_role('status').filter(has_text='Įveskite kvito datą.').wait_for()
                assert writes()==before_writes
                date.fill(common['p_travel']['receipt_on'])
                if len(body)>65536:
                    category.select_option('fuel')
                    select=field('Transporto priemonė')
                    select.select_option(vehicle_id)
                    assert select.locator('option').all_text_contents()==[
                        'Pasirinkite transporto priemonę','Synthetic browser vehicle']
                    field('Kuro kiekis (l)').fill('12,345')

            fill_receipt(original)
            category.wait_for()
            assert category.input_value()=='non_fuel' and not field('Kelionės data').is_visible()
            send.click()
            success.wait_for()
            ordinary_id=writes()[0][1]['p_id']
            assert UUID(ordinary_id).version==4 and ordinary_id in success.inner_text()
            ordinary_write=[workspace_rpc,{**common,'p_id':ordinary_id}]
            assert writes()==[ordinary_write]
            ordinary_row,=lookup(ordinary_id)['data']
            assert ordinary_row['delivery']['journey_id'] is None
            assert b64decode(ordinary_row['receipt_base64'])==original
            success.filter(has_text='Pristatymas nepatvirtintas.').wait_for()
            assert ordinary_id in success.inner_text() and send.is_enabled()
            assert page.get_by_role('button',name='Pakartoti tą patį pateikimą',exact=True).count()==0
            inline_call=('POST',True,{'projectId':project,'receiptId':ordinary_id})
            assert invocations==[inline_call]
            assert lookup(ordinary_id)=={'data':[ordinary_row],'error':None}

            large=original.removesuffix(b'%%EOF\n')+b'%'+b'x'*65536+b'\n%%EOF\n'
            fill_receipt(large)
            category.select_option('fuel')
            field('Kelionės data').fill(travel['travel_on'])
            page.get_by_text('Papildomi kelionės duomenys',exact=True).click()
            field('Išvykimo vieta').fill('  Synthetic A  ')
            field('Atvykimo vieta').fill('  Synthetic B  ')
            distance=field('Atstumas (km)')
            distance.fill('12,001')
            field('Atvykimo vieta').fill('')
            distance.fill('12,000')
            trace_start=page.evaluate('trace.length')
            send.click()
            page.get_by_role('status').filter(has_text='Patikrinkite kelionės datą ir maršrutą.').wait_for()
            assert writes()==[ordinary_write] and page.evaluate('trace.length')==trace_start
            field('Atvykimo vieta').fill('  Synthetic B  ')
            send.click()
            retry=page.get_by_role('button',name='Pakartoti tą patį pateikimą',exact=True)
            retry.wait_for()
            _,reserve,fuel_write=writes()
            mobile_id=fuel_write[1]['p_id']
            assert UUID(mobile_id).version==4 and mobile_id!=ordinary_id
            assert reserve==['gi_real_reserve_receipt',{'p_project':project,'p_id':mobile_id,
                'p_filename':'workspace.pdf','p_mime':'application/pdf','p_size':len(large),
                'p_sha256':sha256(large).hexdigest()}]
            assert fuel_write==[workspace_rpc,{**fuel,'p_id':mobile_id,
                'p_receipt_base64':None,'p_mime':None,'p_filename':None}]
            committed,=lookup(mobile_id)['data']
            assert committed['delivery']['state']=='submitted' and UUID(committed['delivery']['journey_id']).version==4
            assert field('Maršrutas').is_disabled() and category.is_disabled()
            assert invocations==[inline_call], 'Unconfirmed intake must not trigger delivery, even after SQL commits'
            with page.expect_response(edge_url) as edge:
                retry.click()
            assert edge.value.status==202
            assert invocations==[inline_call,('POST',True,{'projectId':project,'receiptId':mobile_id})]
            success.wait_for()
            assert mobile_id in success.inner_text() and lookup(mobile_id)=={'data':[committed],'error':None}
            assert writes()==[ordinary_write,reserve,fuel_write,reserve,fuel_write]
            path=committed['receipt_storage_path']
            assert page.evaluate('start=>trace.slice(start).filter(([step])=>step===\'upload\')',trace_start)==[['upload',path]]
            open_expense_history(page)
            field('Rodyti išlaidas').select_option(project)
            card=page.locator('.expense-item').filter(has=page.get_by_text('Kvito ID: '+mobile_id,exact=True))
            card.locator('summary').click()
            with page.expect_download() as downloaded:
                card.get_by_role('button',name='Atsisiųsti kvito originalą',exact=True).click()
            assert downloaded.value.suggested_filename=='workspace.pdf' and downloaded.value.path().read_bytes()==large
            # The final failed attempt must retain its Drive checkpoint, not advertise a sixth attempt.
            sql(f"UPDATE private.gi_real_receipt_delivery SET attempt_count=4 "
                f"WHERE project_id='{project}' AND receipt_id='{mobile_id}';")
            mobile_key=f"'{project}','{mobile_id}'"
            last=UUID(loads(sql(f'SELECT private.gi_real_claim_receipt_delivery({mobile_key});'))['lease_id'])
            assert sql(f"SELECT private.gi_real_advance_receipt_delivery({mobile_key},'{last}',"
                       "'drive_stored','SyntheticMobileDriveRef');")=='t'
            checkpoint=lookup(mobile_id)['data'][0]['delivery']['drive_stored_at']
            assert checkpoint
            worker_call=f"private.gi_real_run_original({mobile_key},'{submitter}'"
            assert loads(sql(f"SELECT {worker_call},'{last}','retry',NULL);"))=='operator_attention'
            # Even when the backoff is due, the worker cannot grant another lease.
            sql(f"UPDATE private.gi_real_receipt_delivery SET retry_after=clock_timestamp()-interval '1 second' "
                f"WHERE project_id='{project}' AND receipt_id='{mobile_id}';")
            assert sql(f"SELECT {worker_call},NULL,'claim',NULL);")==''
            exhausted=lookup(mobile_id)['data'][0]['delivery']
            assert exhausted['state']=='operator_attention' and exhausted['retry_after'] is None
            assert exhausted['drive_stored_at']==checkpoint and exhausted['sheets_recorded_at'] is None
            assert not {'lease_id','drive_ref','attempt_count'}.intersection(exhausted)
            page.get_by_role('button',name='Atnaujinti sąrašą',exact=True).click()
            card.get_by_text('Kvito pristatymas: Reikia administratoriaus pagalbos',exact=True).wait_for()
            assert card.get_by_text('Originalas jau išsaugotas Drive.',exact=True).is_visible()
            assert card.get_by_text('Pateikta',exact=True).is_visible() and card.locator('time').count()==0
            assert card.get_by_text('Kvito pristatymas: Laukiama pakartotinio bandymo',exact=True).count()==0
            journey=committed['delivery']['journey_id']
            second_original=b'%PDF-1.4\nDistinct synthetic fuel receipt\n%%EOF\n'
            fill_receipt(second_original)
            category.select_option('fuel')
            field('Kelionės tikslas').fill('Replace with saved journey purpose')
            page.get_by_text('Papildomi kelionės duomenys',exact=True).click()
            field('Patvirtinta kelionė').select_option(journey)
            assert field('Kelionės tikslas').input_value()==common['p_purpose']
            for label,value in [('Kelionės data',travel['travel_on']),('Išvykimo vieta',travel['origin']),
                                ('Atvykimo vieta',travel['destination']),('Atstumas (km)','12')]:
                assert field(label).input_value()==value and not field(label).is_editable()
            assert field('Transporto priemonė').input_value()==vehicle_id
            assert field('Transporto priemonė').is_disabled()
            field('Kvito data').fill('2026-02-01')
            field('Kuro kiekis (l)').fill('8,25')
            page.route(edge_url,lambda route:route.fulfill(status=200,json={'status':'operator_attention'}),times=1)
            with page.expect_response(edge_url) as linked_edge:
                send.click()
            attention=success.filter(has_text='Pristatymui reikia administratoriaus pagalbos.')
            attention.wait_for()
            name,args=writes()[-1]
            linked_id=args['p_id']
            assert UUID(linked_id).version==4 and linked_id!=mobile_id
            assert name==workspace_rpc and args=={**fuel,'p_id':linked_id,
                'p_travel':{**intake,'journey_id':journey,'receipt_on':'2026-02-01','fuel_litres':8.25},
                'p_receipt_base64':b64encode(second_original).decode()}
            request=linked_edge.value.request
            assert request.method=='POST' and request.headers.get('authorization')=='Bearer '+submit_token
            assert request.post_data_json=={'projectId':project,'receiptId':linked_id}
            assert linked_id in attention.inner_text() and 'Pristatymas nepatvirtintas.' not in attention.inner_text()
            assert 'Laukiama pakartotinio' not in attention.inner_text()
            linked_row,=lookup(linked_id)['data']
            assert linked_row['delivery']['journey_id']==journey and b64decode(linked_row['receipt_base64'])==second_original
            assert lookup(mobile_id)['data'][0]['receipt_storage_path']==path
            list_journeys=lambda project_id:page.evaluate(
                "args=>realRpc('gi_real_workspace_receipt_journeys',args)",{'p_project':project_id})
            choices=list_journeys(project)
            assert choices['error'] is None
            assert [j for j in choices['data'] if j['journey_id']==journey]==[
                {'journey_id':journey,'vehicle_id':vehicle_id,'purpose':common['p_purpose'],'travel':travel}]
            assert list_journeys(str(uuid4()))=={'data':[],'error':None}
            print('PASS disposable Receipt Workspace mobile form: confirmation, routed payloads, identical retry and original bytes')
            print('PASS disposable receipt journey picker: distinct originals share one confirmed journey; immediate operator attention')
            note='Synthetic A via B to C'
            short_purpose='Synthetic consultation'
            compact={**fuel,'p_id':str(uuid4()),'p_purpose':short_purpose,'p_travel':{
                **common['p_travel'],'confirmed':True,'travel_on':travel['travel_on'],
                'vehicle_id':vehicle_id,'fuel_litres':2.5,'route':note}}
            for changes in ({'route':''},{'route':'x'*501},{'route':'A\nB'},{'origin':'Unexpected'},{'distance_m':0}):
                assert submit({**compact,'p_travel':{**compact['p_travel'],**changes}})['error']['code']=='22023'
            assert submit(compact)=={'data':compact['p_id'],'error':None}
            assert submit(compact)=={'data':compact['p_id'],'error':None}
            compact_journey=next(j for j in list_journeys(project)['data'] if j['purpose']==short_purpose)
            assert compact_journey['travel']=={'confirmed':True,'travel_on':travel['travel_on'],'route':note}
            page.evaluate('asReceiptReviewer()')
            assert list_journeys(project)=={'data':[],'error':None}
            assert submit({**fuel,'p_expected_user':reviewer})['error']['code']=='42501'
            assert lookup(fuel['p_id'])=={'data':[],'error':None}
            print('PASS disposable Receipt Workspace intake: mapping, fuel validation, stable IDs and original bytes')
        finally:
            browser.close()


from contextlib import nullcontext
from os import environ
import sys
if __name__=='__main__':
    required=environ.get('GI_RECEIPT_REQUIRED','0')
    if required not in ('0','1'):
        raise SystemExit('GI_RECEIPT_REQUIRED must be 0 or 1')
    mode=sys.argv[1:]
    if mode not in ([],['--real-receipt-storage'],['--mocked-sdk-only']):
        raise SystemExit('Usage: real_case_ui.py [--real-receipt-storage | --mocked-sdk-only]')
    if mode==['--mocked-sdk-only']:
        if required=='1':
            raise SystemExit('Mocked-only mode conflicts with required receipt Storage')
    else:
        run_disposable_receipt_browser()
    if mode==['--real-receipt-storage']:
        raise SystemExit(0)

with (sync_playwright() if __name__=='__main__' else nullcontext()) as p:
    for engine in ((p.chromium,p.webkit) if p else ()):
        browser=engine.launch()
        from travel_intake import check_travel_form
        travel_page=browser.new_page()
        check_travel_form(travel_page)
        travel_page.close()
        page=browser.new_page()
        page.set_content('<main id="root"></main>')
        page.add_script_tag(path=str(JS))
        page.evaluate("""() => {
          window.calls=[]; window.on=true; window.staff=true; window.full=false; window.cats=[];
          window.visible=true; window.uid='member'; window.created=false; window.failContact=true;
          window.pendingEvidence=null; window.failFinalize=true; window.sourceLinks=[];
          const scope={id:'event-id',scope_kind:'incident',cursor_key:'incident:event-id',label:'Synthetic event',description_visible:true};
          const client={
            rpc:async(name,args)=>{calls.push([name,args]);let data=[];
              if(name==='gi_real_workspace_enabled'){
                if(window.holdLetterGate){
                  window.holdLetterGate=false;
                  return new Promise(resolve=>{window.releaseLetterGate=()=>resolve({data:on,error:null});});
                }
                data=on;
              }
              if(name==='gi_real_expense_workspace_enabled')data=(on||window.expenseOnly===true)&&['expense-reviewer','expense-volunteer'].includes(uid);
              if(name==='gi_receipt_inbox_enabled')data=false;
              if(name==='gi_real_my_expense_projects'&&(on||window.expenseOnly===true)){
                if(uid==='expense-reviewer'&&staff)data=[
                  {project_id:'00000000-0000-4000-8000-000000000001',label:'Synthetic transit',can_submit:false,can_review:true},
                  {project_id:'00000000-0000-4000-8000-000000000002',label:'Synthetic review only',can_submit:false,can_review:true}];
                if(uid==='expense-volunteer'&&!staff)data=[
                  {project_id:'00000000-0000-4000-8000-000000000001',label:'Synthetic transit',can_submit:true,can_review:false}];
              }
              if(name==='gi_real_submit_expense_receipt'){
                if(!on||staff||uid!=='expense-volunteer'||args.p_project!=='00000000-0000-4000-8000-000000000001')throw Error('Unexpected expense write');
                const attempt=JSON.stringify(args);
                if(!window.savedExpense){window.savedExpense=attempt;return {data:null,error:{message:'Response lost after submission'}};}
                if(args.p_id===JSON.parse(savedExpense).p_id&&attempt!==savedExpense)throw Error('Expense retry changed');
                data=args.p_id;
              }
              if(name==='gi_real_project_expenses'||name==='gi_real_review_expense'){
                const transit='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
                const reviewer=on&&staff&&uid==='expense-reviewer'&&[transit,other].includes(args.p_project)&&
                  !(args.p_project===transit&&window.transitReviewRevoked);
                const owner=on&&!staff&&uid==='expense-volunteer'&&args.p_project===transit;
                const saved=JSON.parse(window.savedExpense||'null');
                const source=saved&&args.p_project===transit?saved:null;
                const row=source&&{id:source.p_id,project_id:transit,author_id:'expense-volunteer',purpose:source.p_purpose,
                  amount_eur_cents:source.p_amount_eur_cents,request_compensation:source.p_request_compensation,
                  state:window.expenseDecision?.p_decision||'submitted',review_note:window.expenseDecision?.p_note??null};
                if(name==='gi_real_review_expense'){
                  if(!reviewer||!row||args.p_id!==row.id||!['accepted','declined'].includes(args.p_decision)||!args.p_note?.trim())throw Error('Unexpected review');
                  if(!window.expenseDecision){window.expenseDecision=args;return {data:null,error:{message:'Response lost after decision'}};}
                  if(JSON.stringify(args)!==JSON.stringify(expenseDecision))throw Error('Review retry changed');
                  data=true;
                }else if((reviewer||owner)&&row&&(args.p_id===null||args.p_id===row.id)){
                  data=[args.p_id===null?row:{...row,receipt_base64:source.p_receipt_base64,receipt_mime:source.p_mime,receipt_filename:source.p_filename}];
                  if(args.p_id!==null&&window.holdReceipt){
                    window.holdReceipt=false;
                    return new Promise(resolve=>{window.releaseReceipt=()=>resolve({data,error:null});});
                  }
                }
              }
              if(name==='gi_real_scope_letters'&&staff&&args.p_scope==='incident'&&args.p_target==='event-id'){
                data=window.letter?[window.letter]:[];
              }
              if(name==='gi_real_letter_change'){
                if(!staff||!on||args.p_scope!=='incident'||args.p_target!=='event-id')throw Error('Unexpected letter write');
                const old=window.letter;
                if(old&&uid===old.actor_id&&args.p_request===old.request_id){
                  if(JSON.stringify(args)!==old.request_args)throw Error('Retry changed the reviewed request');
                  return {data:old.revision,error:null};
                }
                if(args.p_revision!==(old?.revision??0)||(old&&args.p_letter!==old.letter_id))throw Error('Stale letter revision');
                const action=args.p_action;
                if(!((action==='save'&&!old)||(action==='submit'&&old?.action==='save'&&old.author_id===uid)||
                     (action==='approve'&&old?.action==='submit'&&old.author_id!==uid)))throw Error('Unexpected letter transition');
                window.letter={letter_id:args.p_letter,revision:args.p_revision+1,action,author_id:old?.author_id??uid,
                  actor_id:uid,recorded_at:'2026-01-01T00:00:00Z',recipient:args.p_recipient??old?.recipient,
                  subject:args.p_subject??old?.subject,body:args.p_body??old?.body,note:args.p_note,
                  request_id:args.p_request,request_args:JSON.stringify(args)};
                if(action==='approve')return {data:null,error:{message:'Response lost after approval'}};
                data=window.letter.revision;
              }
              if(name==='gi_real_scope_list') data=visible?(created?[scope,{id:'case-id',scope_kind:'case',cursor_key:'case:case-id',label:'Synthetic case',description_visible:true}]:[scope]):[];
              if(name==='gi_real_scope_list'&&args.p_search==='older search'){
                return new Promise(resolve=>{window.finishOlderSearch=()=>resolve({data:[{...scope,label:'Older match'}],error:null});});
              }
              if(name==='gi_real_scope_list'&&args.p_search==='latest search')data=[{...scope,label:'Latest match'}];
              if(name==='gi_real_scope_list'&&args.p_search==='paged search'){
                const item=i=>({...scope,id:'page-'+i,cursor_key:'incident:page-'+i,label:'Paged match '+i});
                if(args.p_after===null)data=Array.from({length:30},(_,i)=>item(i+1));
                else if(args.p_after==='incident:page-30'){
                  const attempts=calls.filter(([rpc,a])=>rpc===name&&a.p_search==='paged search'&&a.p_after!==null).length;
                  if(attempts<=2)return {data:null,error:{message:'Synthetic pagination failure'}};
                  data=[item(31)];
                }else throw Error('Unexpected pagination cursor');
              }
              if(name==='gi_real_scope_work'&&staff&&args.p_scope==='incident'&&args.p_target==='event-id'){
                data=[{id:'assigned-work',title:'Assigned task',instructions:'Staff view',revoked_at:window.workRevokedAt||null}];
              }
              if(name==='gi_real_revoke_work'){
                if(!staff||!on||args.p_id!=='assigned-work')throw Error('Unexpected work revocation');
                if(!window.workRevokedAt){
                  window.workRevokedAt='2026-01-01T00:00:00Z';
                  return {data:null,error:{message:'Response lost after revocation'}};
                }
                data=false;
              }
              if(name==='gi_real_scope_work'&&!staff&&args.p_scope==='incident'&&args.p_target==='event-id'){
                const work=Array.from({length:31},(_,i)=>({id:'work-'+(i+1),title:'Synthetic task '+(i+1),instructions:'Read only'}));
                const start=args.p_after===null?0:work.findIndex(x=>x.id===args.p_after)+1;
                data=work.slice(start,start+args.p_limit);
              }
              if(name==='gi_real_create_case'){created=true;data='case-id'}
              if(name==='gi_real_add_incident_with_points')data=args.p_id;
              if(name==='gi_real_add_incident_contact'&&failContact){failContact=false;return {data:null,error:{message:'Network ambiguity'}}}
              if(name==='gi_real_add_incident_contact')data=args.p_id;
              if(name==='gi_real_scope_work'&&staff&&args.p_scope==='case'&&args.p_target==='case-id'){
                data=[{id:'case-work',case_id:'case-id',incident_id:null,title:'Reply follow-up',instructions:'Synthetic work'},
                  {id:'child-work',case_id:'case-id',incident_id:'event-id',title:'Child-only work',instructions:'Synthetic child work'}];
              }
              if(name==='gi_real_add_response'){
                if(!staff||!on||args.p_scope!=='case'||args.p_target!=='case-id'||args.p_work!=='case-work')throw Error('Unexpected response write');
                const old=sourceLinks.find(x=>x.id===args.p_id);
                if(old){
                  if(old.request!==JSON.stringify(args))throw Error('Response retry changed');
                }else{
                  if(sourceLinks.some(x=>x.case_id===args.p_target&&x.purpose==='response'&&!x.removed_at&&
                    x.source_kind===args.p_kind&&x.external_id===args.p_external))return {data:null,error:{code:'GI001'}};
                  sourceLinks.push({id:args.p_id,case_id:args.p_target,title:args.p_title,source_kind:args.p_kind,
                    external_id:args.p_external,purpose:'response',removed_at:null,request:JSON.stringify(args)});
                  return {data:null,error:{message:'Response lost after saving'}};
                }
                data=args.p_id;
              }
              if(name==='gi_real_response_details'&&on){
                data=sourceLinks.filter(x=>args.p_ids.includes(x.id)&&x.request&&!x.removed_at&&(staff||cats.includes('emails'))).map(x=>{
                  const a=JSON.parse(x.request);
                  return {link_id:x.id,response_type:a.p_type,sender:a.p_sender,received_on:a.p_received,
                    work_title:staff||cats.includes('tasks')?'Reply follow-up':null};
                });
              }
              if(name==='gi_real_add_link'){
                sourceLinks.push({id:args.p_id,[args.p_scope+'_id']:args.p_target,title:args.p_title,
                  source_kind:args.p_kind,external_id:args.p_external,purpose:args.p_purpose,removed_at:null});
                data=args.p_id;
              }
              if(name==='gi_real_remove_link'){const link=sourceLinks.find(x=>x.id===args.p_id);data=!!link&&!link.removed_at;if(data)link.removed_at='2026-01-01T00:00:00Z';}
              if(name==='gi_real_finalize_evidence'){
                data=!failFinalize;
                failFinalize=false;
                if(data)pendingEvidence.uploaded_at='2026-01-01T00:00:00Z';
              }
              if(name==='gi_real_full_access_state') data=[{direct_access:full,inherited_access:false}];
              if(name==='gi_real_partial_access_state') data=[{direct_categories:cats,inherited_categories:[]}];
              if(name==='gi_real_set_full_access'){full=args.p_grant;data=full}
              if(name==='gi_real_set_partial_access'){cats=args.p_categories;data=cats}
              return {data,error:null}
            },
            storage:{from:(bucket)=>({download:async(name)=>{
              if(bucket!=='gi-real-evidence'||name!==pendingEvidence?.object_name)throw Error('Unexpected evidence object');
              if(name==='unavailable.pdf')return {data:null,error:{message:'Synthetic storage failure'}};
              return {data:new Blob(['%PDF-1.4\\nsynthetic\\n%%EOF\\n']),error:null};
            }})},
            from:(name)=>({filters:[],select(){return this},eq(key,value){this.filters.push([key,value]);return this},
              lt(key,value){this.before=[key,value];return this},
              order(key,{ascending}){return {limit:async n=>{
                const saved=calls.find(([rpc,a])=>rpc==='gi_real_letter_change'&&a.p_action==='save')?.[1];
                if(!staff||!on||name!=='gi_real_letter_versions'||!saved||key!=='revision'||ascending||n!==10||
                   JSON.stringify(this.filters)!==JSON.stringify([['letter_id',saved.p_letter]])||
                   this.before[0]!=='revision'||this.before[1]!==3)throw Error('Unexpected letter history query');
                return {data:[{revision:1,action:'save',recipient:saved.p_recipient,subject:saved.p_subject,body:saved.p_body,
                  actor_id:'letter-author',recorded_at:'2026-01-01T00:00:00Z'}],error:null};
              }}},
              limit(){return Promise.resolve({data:name==='gi_real_cases'?[{id:'case-id',summary:'Synthetic case description',external_ref:'QA-12345',status:'new',revision:1}]:name==='gi_real_evidence'&&pendingEvidence?[pendingEvidence]:name==='gi_real_links'?sourceLinks.filter(link=>this.filters.every(([key,value])=>link[key]===value)):[],error:null})}})
          };
          window.receiptFixtureClient=client;
          window.ui=giRealCases({client,user:()=>({id:uid}),isStaff:()=>staff,volunteers:()=>[{id:'vol',display_name:'Test volunteer'}],root:document.querySelector('#root'),pickMap:(points,done)=>{window.initialPoints=points;done([[55.1,24.2],[55.2,24.3]]);return true;}});
        }""")
        page.evaluate("ui.open()")
        page.locator('summary').filter(has_text='Sukurti atvejį').click()
        page.get_by_label('Registro ID',exact=True).fill('QA-12345')
        page.get_by_label('Atvejo pavadinimas',exact=True).fill('Synthetic case')
        page.get_by_label('Atvejo aprašymas',exact=True).fill('Synthetic case description')
        page.get_by_role('button',name='Sukurti atvejį',exact=True).click()
        page.get_by_role('heading',name='Synthetic case',exact=True).wait_for()
        assert page.evaluate("calls.find(x=>x[0]==='gi_real_create_case')[1].p_sensitivity")== 'restricted'
        response_summary=page.locator('summary').filter(has_text='Registruoti atsakymą')
        response_form=response_summary.locator('..').locator('form')
        response_source=response_form.get_by_label('Originali nuoroda arba ID',exact=True)
        response_title=response_form.get_by_label('Nuorodos pavadinimas',exact=True)
        save_response=response_form.get_by_role('button',name='Registruoti atsakymą',exact=True)
        typed_calls="calls.filter(([name])=>name==='gi_real_add_response').map(([,args])=>args)"
        response_calls="calls.filter(([name])=>name==='gi_real_add_link').map(([,args])=>args)"
        raw_title='Fictional municipality '.ljust(180,'x')

        def open_reply(source):
            response_summary.click()
            response_form.get_by_label('Atsakymo tipas',exact=True).select_option('decision')
            response_form.get_by_label('Siuntėjas',exact=True).fill('Fictional municipality')
            response_form.get_by_label('Gavimo data',exact=True).fill('2026-01-02')
            response_form.get_by_label('Šaltinis',exact=True).select_option('gmail_thread')
            picker=response_form.get_by_label('Susieta užduotis',exact=True)
            assert picker.locator('option').all_text_contents()==['Be užduoties','Reply follow-up']
            picker.select_option('case-work')
            response_title.fill(raw_title)
            response_source.fill(source)

        open_reply('https://drive.google.com/file/d/SyntheticResponse123/view')
        save_response.click()
        invalid=response_form.get_by_text('Patikrinkite įvestus duomenis.',exact=True)
        invalid.wait_for()
        assert page.evaluate(typed_calls)==[]
        response_source.fill('https://mail.google.com/mail/u/1/#inbox/SyntheticResponse123')
        assert response_title.get_attribute('maxlength')=='180'
        # Set a value past the native input limit and verify it doesn't reach the RPC.
        response_title.evaluate('(input, value) => { input.form.querySelector("[role=status]").textContent=""; input.value=value; input.form.requestSubmit(); }',raw_title+'!')
        invalid.wait_for()
        assert page.evaluate(typed_calls)==[]
        response_title.fill(raw_title)
        save_response.click()
        response_form.get_by_role('status').filter(has_text='Nepavyko patvirtinti išsaugojimo.').wait_for()
        response_title.fill('Changed during ambiguous save')
        save_response.click()
        response_form.get_by_role('status').filter(has_text='Atkurkite ankstesnes reikšmes').wait_for()
        assert len(page.evaluate(typed_calls))==1
        response_title.fill(raw_title)
        save_response.click()
        response_link=page.get_by_role('link',name=raw_title,exact=True)
        response_link.wait_for()
        assert response_link.inner_text()==raw_title
        assert response_link.get_attribute('href')=='https://mail.google.com/mail/u/0/#all/SyntheticResponse123'
        assert response_link.get_attribute('rel')=='noopener noreferrer'
        response_link.locator('..').locator('span').get_by_text('· Institucijos atsakymas',exact=True).wait_for()
        metadata=page.get_by_text('Sprendimas · Siuntėjas: Fictional municipality · Gauta: 2026-01-02',exact=True)
        linked_work=page.get_by_text('Susieta užduotis: Reply follow-up',exact=True)
        metadata.wait_for()
        linked_work.wait_for()
        response_args,retry_args=page.evaluate(typed_calls)
        assert retry_args==response_args and UUID(response_args['p_id']).version==4
        assert response_args=={'p_id':response_args['p_id'],'p_scope':'case','p_target':'case-id',
                              'p_kind':'gmail_thread','p_external':'SyntheticResponse123','p_title':raw_title,
                              'p_type':'decision','p_sender':'Fictional municipality','p_received':'2026-01-02',
                              'p_work':'case-work'}
        open_reply('SyntheticResponse123')
        response_title.fill('Duplicate with a different title')
        save_response.click()
        response_form.get_by_text('Šis originalas jau užregistruotas kaip atsakymas šiame objekte.',exact=True).wait_for()
        duplicate=page.evaluate(typed_calls)[-1]
        assert duplicate['p_external']==response_args['p_external'] and duplicate['p_id']!=response_args['p_id']
        assert response_link.count()==1 and page.get_by_role('link',name='Duplicate with a different title').count()==0
        remove_reply=response_link.locator('..').get_by_role('button',name='Pašalinti nuorodą',exact=True)
        page.once('dialog',lambda dialog:dialog.dismiss())
        remove_reply.click()
        assert page.evaluate("!calls.some(([name])=>name==='gi_real_remove_link')")
        page.evaluate("staff=false; cats=['emails']; ui.refresh()")
        metadata.wait_for()
        assert response_link.count()==1 and linked_work.count()==0
        assert response_summary.count()==0 and remove_reply.count()==0
        assert page.evaluate(typed_calls)==[response_args,retry_args,duplicate]
        page.evaluate("staff=true; cats=[]; ui.refresh()")
        linked_work.wait_for()
        page.get_by_text('Pridėti failą',exact=True).click()
        evidence_file=page.get_by_label('Originalus failas (iki 10 MB)',exact=True)
        evidence_file.set_input_files({'name':'synthetic.pdf','mimeType':'application/pdf',
                                       'buffer':b'%PDF-1.4\nsynthetic\n%%EOF\n'})
        upload=page.get_by_role('button',name='Įkelti originalą',exact=True)
        page.evaluate('on=false')
        upload.click()
        page.get_by_text('Atvejų darbo vieta šiuo metu neaktyvi. Failas neįkeltas.',exact=True).wait_for()
        assert upload.is_enabled() and evidence_file.is_enabled()
        assert evidence_file.evaluate('(input) => input.files[0]?.name')=='synthetic.pdf'
        assert page.evaluate("!calls.some(x=>x[0]==='gi_real_reserve_evidence')")
        page.evaluate('on=true')
        page.locator('summary').filter(has_text='Pridėti įvykį').click()
        page.get_by_label('Įvykio aprašymas',exact=True).fill('Synthetic event with picked points')
        page.get_by_role('button',name='Pasirinkti taškus žemėlapyje / GPS').click()
        assert page.evaluate('initialPoints')==[]
        assert page.locator('[name=points]').input_value()=='55.100000, 24.200000\n55.200000, 24.300000'
        page.get_by_role('button',name='Pridėti įvykį',exact=True).click()
        page.wait_for_function("calls.some(x=>x[0]==='gi_real_add_incident_with_points')")
        assert page.evaluate("calls.find(x=>x[0]==='gi_real_add_incident_with_points')[1].p_points")==[[55.1,24.2],[55.2,24.3]]
        page.get_by_role('button',name='← Atvejų sąrašas').click()
        page.get_by_role('button',name='Įvykis: Synthetic event').click()
        page.locator('summary').filter(has_text='Pridėti kontaktą').click()
        assert response_link.count()==0
        contact=page.get_by_label('Kontaktinė informacija',exact=True)
        contact.fill('Synthetic contact')
        submit_contact=page.get_by_role('button',name='Pridėti kontaktą',exact=True)
        page.evaluate("on=false")
        submit_contact.click()
        page.get_by_text('Atvejų darbo vieta šiuo metu neaktyvi. Pakeitimai neišsaugoti.',exact=True).wait_for()
        assert submit_contact.is_enabled()
        assert contact.input_value()=='Synthetic contact'
        assert page.evaluate("!calls.some(x=>x[0]==='gi_real_add_incident_contact')")
        page.evaluate("on=true")
        submit_contact.click()
        page.get_by_text('Nepavyko patvirtinti išsaugojimo.',exact=False).wait_for()
        page.get_by_role('button',name='Pridėti kontaktą',exact=True).click()
        page.wait_for_function("calls.filter(x=>x[0]==='gi_real_add_incident_contact').length===2")
        assert page.evaluate("new Set(calls.filter(x=>x[0]==='gi_real_add_incident_contact').map(x=>x[1].p_id)).size")==1
        # The retry RPC can finish before the old, open contact form is replaced.
        contact.wait_for(state='hidden')
        # Original links accept pasted URLs, but only persist the provider ID.
        original_summary=page.locator('summary').filter(has_text='Pridėti originalo nuorodą')
        original_form=original_summary.locator('..').locator('form:visible')

        def open_original_form():
            original_summary.wait_for()
            original_summary.click()
            original_form.wait_for()
            original_form.get_by_role('combobox',name='Šaltinis',exact=True).wait_for()

        source_kind=original_form.locator('select[name="kind"]')
        samples=[
            ('gmail_thread','https://mail.google.com/mail/u/1/#inbox/SyntheticThread123','SyntheticThread123','https://mail.google.com/mail/u/0/#all/SyntheticThread123'),
            ('drive_file','https://drive.google.com/file/d/SyntheticFile123/view?usp=sharing','SyntheticFile123','https://drive.google.com/open?id=SyntheticFile123'),
            ('drive_folder','https://drive.google.com/drive/u/1/folders/SyntheticFolder123','SyntheticFolder123','https://drive.google.com/drive/folders/SyntheticFolder123'),
            ('google_doc','https://docs.google.com/document/d/SyntheticDoc123/edit','SyntheticDoc123','https://docs.google.com/document/d/SyntheticDoc123'),
            ('google_sheet','https://docs.google.com/spreadsheets/d/SyntheticSheet123/edit#gid=0','SyntheticSheet123','https://docs.google.com/spreadsheets/d/SyntheticSheet123'),
            ('google_slides','https://docs.google.com/presentation/d/SyntheticSlides123/edit','SyntheticSlides123','https://docs.google.com/presentation/d/SyntheticSlides123'),
            ('drive_file','SyntheticRaw123','SyntheticRaw123','https://drive.google.com/open?id=SyntheticRaw123')]
        open_original_form()
        source_kind.select_option('drive_file')
        original_form.get_by_label('Nuorodos pavadinimas',exact=True).fill('Rejected original')
        source=original_form.get_by_label('Originali nuoroda arba ID',exact=True)
        submit_original=original_form.get_by_role('button',name='Pridėti originalo nuorodą',exact=True)
        add_link_calls="calls.filter(([name])=>name==='gi_real_add_link').length"
        before_invalid_links=page.evaluate(add_link_calls)
        for bad in ('https://drive.google.com.evil.example/file/d/SyntheticFile123/view',
                    'https://drive.google.com@evil.example/file/d/SyntheticFile123/view',
                    'http://drive.google.com/file/d/SyntheticFile123/view',
                    'https://docs.google.com/document/d/SyntheticDoc123/edit',
                    'https://drive.google.com/open?id=First123&id=Second123'):
            source.fill(bad)
            submit_original.click()
            page.get_by_text('Įklijuokite pasirinkto Google šaltinio originalią HTTPS nuorodą arba galiojantį ID.',exact=True).wait_for()
            assert page.evaluate(add_link_calls)==before_invalid_links
        for i,(kind,url,external,href) in enumerate(samples):
            if i:open_original_form()
            source_kind.select_option(kind)
            title='Original '+str(i)
            original_form.get_by_label('Nuorodos pavadinimas',exact=True).fill(title)
            source.fill(url)
            submit_original.click()
            link=page.get_by_role('link',name=title,exact=True)
            link.wait_for()
            assert link.get_attribute('href')==href
            assert link.get_attribute('rel')=='noopener noreferrer'
            assert link.locator('..').get_by_text('· Institucijos atsakymas',exact=True).count()==0
            ordinary_args=page.evaluate(response_calls)[-1]
            assert ordinary_args['p_external']==external and ordinary_args['p_purpose']=='reference'
        first_link=page.get_by_role('link',name='Original 0',exact=True)
        remove_link=first_link.locator('..').get_by_role('button',name='Pašalinti nuorodą')
        page.once('dialog',lambda dialog:dialog.dismiss())
        remove_link.click()
        assert page.evaluate("!calls.some(x=>x[0]==='gi_real_remove_link')")
        page.once('dialog',lambda dialog:dialog.accept())
        remove_link.click()
        surviving_link=page.get_by_role('link',name='Original 1',exact=True)
        surviving_link.wait_for()
        first_link.wait_for(state='hidden')
        assert surviving_link.count()==1
        assert page.evaluate("""() => {
          const removedId=calls.find(([name])=>name==='gi_real_remove_link')[1].p_id;
          const removed=sourceLinks.find(link=>link.id===removedId);
          const response=sourceLinks.find(link=>link.case_id==='case-id'&&link.external_id==='SyntheticResponse123');
          return removed?.incident_id==='event-id'&&removed.title==='Original 0'&&
            Boolean(removed.removed_at)&&response?.removed_at===null;
        }""")
        page.get_by_label('Pasirinkti savanorį').wait_for()
        page.get_by_label('Pasirinkti savanorį').select_option('vol')
        page.get_by_role('button',name='Suteikti visą prieigą',exact=True).click()
        page.get_by_role('button',name='Atšaukti visą prieigą',exact=True).wait_for()
        assert page.evaluate("calls.filter(x=>x[0]==='gi_real_set_full_access').length")==1
        page.get_by_text('Pasirinktinė prieiga',exact=True).click()
        page.get_by_label('Kontaktai',exact=True).check()
        page.get_by_role('button',name='Išsaugoti pasirinktinę prieigą').click()
        page.wait_for_function("cats.includes('contacts')")
        page.get_by_role('button',name='Atšaukti visą prieigą',exact=True).click()
        page.get_by_role('button',name='Suteikti visą prieigą',exact=True).wait_for()
        assert page.evaluate("cats.includes('contacts')")
        page.get_by_label('Kontaktai',exact=True).wait_for()
        assert page.get_by_label('Kontaktai',exact=True).is_checked()
        # Staff controls read and change the exact flag, independently of other sharing.
        page.evaluate("""() => {
          const client=receiptFixtureClient,original=client.rpc;
          let enabled=false;
          window.letterGrantWrites=[];
          client.rpc=async(name,args)=>{
            if(!['gi_real_letter_access_state','gi_real_set_letter_enabled'].includes(name))return original(name,args);
            if(!args.p_user&&name==='gi_real_letter_access_state')return {data:false,error:null};
            if(!staff||!on||args.p_user!=='vol'||args.p_scope!=='incident'||args.p_target!=='event-id')throw Error('Unexpected letter grant scope');
            if(name==='gi_real_letter_access_state')return {data:enabled,error:null};
            letterGrantWrites.push(args);
            if(letterGrantWrites.length===1)return {data:null,error:null};
            enabled=args.p_enabled;
            return {data:enabled,error:null};
          };
          window.restoreLetterGrantRpc=()=>{client.rpc=original;};
        }""")
        member=page.get_by_label('Pasirinkti savanorį')
        member.select_option('')
        member.select_option('vol')
        grant_letters=page.get_by_role('button',name='Leisti rengti raštus',exact=True)
        revoke_letters=page.get_by_role('button',name='Atšaukti raštų rengimo leidimą',exact=True)
        grant_letters.click()
        page.get_by_text('Nepavyko patvirtinti pakeitimo. Atnaujinkite ir bandykite dar kartą.',exact=True).wait_for()
        assert revoke_letters.count()==0 and grant_letters.is_enabled()
        grant_letters.click()
        revoke_letters.click()
        grant_letters.wait_for()
        scope_args={'p_user':'vol','p_scope':'incident','p_target':'event-id'}
        assert page.evaluate('letterGrantWrites')==[
            {**scope_args,'p_enabled':True},{**scope_args,'p_enabled':True},{**scope_args,'p_enabled':False}]
        assert page.evaluate("!full && cats.includes('contacts')")
        page.evaluate('restoreLetterGrantRpc()')
        print('PASS scoped letter enablement '+engine.name+' grant, revoke and unconfirmed write')
        revoke_work=page.get_by_role('button',name='Atšaukti užduotį',exact=True)
        page.evaluate('on=false')
        revoke_work.click()
        page.get_by_text('Atvejų darbo vieta šiuo metu neaktyvi. Atšaukimas neatliktas.',exact=True).wait_for()
        assert revoke_work.is_enabled()
        assert page.evaluate("!calls.some(([name])=>name==='gi_real_revoke_work')")
        page.evaluate('on=true')
        revoke_work.click()
        page.get_by_text('Nepavyko patvirtinti užduoties atšaukimo. Bandykite dar kartą.',exact=True).wait_for()
        assert revoke_work.is_enabled()
        revoke_work.click()
        page.get_by_text('Assigned task · Staff view (atšaukta)',exact=True).wait_for()
        assert revoke_work.count()==0
        assert page.evaluate("calls.filter(([name])=>name==='gi_real_revoke_work').map(([,args])=>args)")==[
            {'p_id':'assigned-work'},{'p_id':'assigned-work'}]
        page.evaluate("staff=false; ui.refresh()")
        more_work=page.get_by_role('button',name='Rodyti daugiau užduočių',exact=True)
        more_work.wait_for()
        first_task=page.get_by_text('Synthetic task 1 · Read only',exact=True)
        last_task=page.get_by_text('Synthetic task 31 · Read only',exact=True)
        assert first_task.count()==1 and last_task.count()==0
        assert page.get_by_label('Pasirinkti savanorį').count()==0
        assert page.get_by_text('Priskirti užduotį',exact=True).count()==0
        assert revoke_work.count()==0
        assert page.get_by_role('button',name='Pašalinti nuorodą',exact=True).count()==0
        more_work.click()
        last_task.wait_for()
        more_work.wait_for(state='hidden')
        assert first_task.count()==1
        assert page.evaluate("calls.filter(x=>x[0]==='gi_real_scope_work').at(-1)[1]")=={
            'p_scope':'incident','p_target':'event-id','p_after':'work-30','p_limit':30}
        page.evaluate("""pendingEvidence={id:'evidence-id',filename:'Unavailable original.pdf',
          object_name:'unavailable.pdf',mime_type:'application/pdf',uploaded_at:'2026-01-01T00:00:00Z'};
          ui.refresh()""")
        download=page.get_by_role('button',name='Unavailable original.pdf',exact=True)
        download.click()
        page.get_by_role('status').filter(has_text='Nepavyko atsisiųsti priedo. Bandykite dar kartą.').wait_for()
        assert download.is_enabled()
        page.evaluate("visible=false; staff=false; ui.refresh()")
        page.get_by_text('Nėra prieinamų atvejų.').wait_for()
        assert page.get_by_text('Sukurti atvejį',exact=True).count()==0
        assert page.get_by_text('Synthetic event').count()==0
        search=page.get_by_role('searchbox',name='Ieškoti atvejų')
        search.fill('older search')
        search.press('Enter')
        page.wait_for_function("typeof window.finishOlderSearch==='function'")
        search.fill('latest search')
        search.press('Enter')
        latest_match=page.get_by_role('button',name='Įvykis: Latest match',exact=True)
        latest_match.wait_for()
        assert page.evaluate("calls.filter(x=>x[0]==='gi_real_scope_list').at(-1)[1]")=={
            'p_after':None,'p_search':'latest search','p_limit':30}
        # Yield one browser task so the released RPC and its UI continuation settle.
        page.evaluate("async () => { finishOlderSearch(); await new Promise(resolve=>setTimeout(resolve,0)); }")
        assert latest_match.count()==1
        assert page.get_by_role('button',name='Įvykis: Older match',exact=True).count()==0
        search.fill('paged search')
        search.press('Enter')
        more_cases=page.get_by_role('button',name='Rodyti daugiau',exact=True)
        first_case=page.get_by_role('button',name='Įvykis: Paged match 1',exact=True)
        last_case=page.get_by_role('button',name='Įvykis: Paged match 31',exact=True)
        list_error=page.get_by_role('status').filter(has_text='Nepavyko gauti atvejų sąrašo.')
        for attempt in (1,2):
            more_cases.click()
            page.wait_for_function("n=>calls.filter(([name,a])=>name==='gi_real_scope_list'&&a.p_search==='paged search'&&a.p_after!==null).length===n",arg=attempt)
            list_error.wait_for()
            assert page.get_by_text('Nepavyko gauti atvejų sąrašo. Bandykite dar kartą.',exact=True).count()==1
            assert first_case.count()==1 and last_case.count()==0
            assert more_cases.is_enabled()
        more_cases.click()
        last_case.wait_for()
        more_cases.wait_for(state='hidden')
        assert list_error.count()==0 and first_case.count()==1
        assert page.evaluate("calls.filter(([name,a])=>name==='gi_real_scope_list'&&a.p_search==='paged search').map(([,a])=>a.p_after)")==[None]+['incident:page-30']*3
        # Official letters: a narrow viewport, two staff identities and an interrupted review.
        page.set_viewport_size({'width':375,'height':667})
        page.evaluate("visible=true; staff=true; uid='letter-author'; ui.clear(); ui.open()")
        page.get_by_role('button',name='Įvykis: Synthetic event',exact=True).click()
        letters=page.locator('section').filter(has=page.get_by_role('heading',name='Oficialūs raštai',exact=True))
        letters.locator('summary').and_(letters.get_by_text('Kurti rašto juodraštį',exact=True)).click()
        assert page.evaluate("!calls.some(([name])=>name==='gi_real_letter_change')")
        letters.get_by_label('Adresatas',exact=True).fill('Fictional municipality')
        letters.get_by_label('Tema',exact=True).fill('Synthetic official letter')
        letters.get_by_label('Rašto tekstas',exact=True).fill('Synthetic text for separate review.')
        letters.get_by_role('button',name='Kurti rašto juodraštį',exact=True).click()
        letters.get_by_text('Synthetic official letter · Juodraštis',exact=True).click()
        assert letters.get_by_text('Synthetic text for separate review.',exact=True).is_visible()
        submit_letter='Pateikti šią išsaugotą versiją peržiūrai'
        letters.locator('summary').and_(letters.get_by_text(submit_letter,exact=True)).click()
        letters.get_by_role('button',name=submit_letter,exact=True).click()
        submitted=letters.get_by_text('Synthetic official letter · Pateikta peržiūrai',exact=True)
        submitted.click()
        assert letters.get_by_text('Patvirtinti v2',exact=True).count()==0

        page.evaluate("uid='letter-reviewer'; ui.refresh()")
        submitted.click()
        approval_summary=letters.locator('summary').and_(letters.get_by_text('Patvirtinti v2',exact=True))
        approval_summary.click()
        approve=letters.get_by_role('button',name='Patvirtinti v2',exact=True)
        confirmation=letters.get_by_label('Peržiūrėtos versijos patvirtinimas',exact=True)
        approval_calls="calls.filter(([name,a])=>name==='gi_real_letter_change'&&a.p_action==='approve')"
        assert letters.get_by_text('Synthetic text for separate review.',exact=True).is_visible()
        approve.click()
        assert page.evaluate(approval_calls)==[]
        confirmation.select_option('yes')
        page.evaluate('window.holdLetterGate=true')
        approve.click()
        page.wait_for_function("typeof window.releaseLetterGate==='function'")
        page.evaluate("async () => { uid='fresh-reviewer'; releaseLetterGate(); await new Promise(resolve=>setTimeout(resolve,0)); }")
        assert page.evaluate(approval_calls)==[]
        assert page.evaluate('letter.revision')==2

        page.evaluate('ui.refresh()')
        submitted.click()
        approval_summary.click()
        confirmation.select_option('yes')
        approve.click()
        letters.get_by_role('status').filter(has_text='Nepavyko patvirtinti rašto veiksmo.').wait_for()
        assert confirmation.is_disabled() and confirmation.input_value()=='yes'
        retry=letters.get_by_role('button',name='Pakartoti tą patį veiksmą',exact=True)
        retry.click()
        letters.get_by_text('Synthetic official letter · Patvirtinta (nepasirašyta)',exact=True).wait_for()
        attempts=page.evaluate(approval_calls)
        assert len(attempts)==2 and attempts[0]==attempts[1]
        assert attempts[0][1]['p_revision']==2 and attempts[0][1]['p_request']
        assert page.evaluate('letter.revision')==3

        # Both export paths use the chosen saved snapshot, not the current review state.
        page.add_script_tag(path=str(JS.with_name('document-export.js')))
        page.evaluate("""() => {
          const area=document.createElement('div');area.id='printDocument';document.body.append(area);
          window.letterExports=[];
          giDocumentExport.docx=(title,body)=>letterExports.push([title,body]);
          window.print=()=>letterExports.push([...area.children].map(el=>el.textContent));
        }""")
        letters.get_by_text('Synthetic official letter · Patvirtinta (nepasirašyta)',exact=True).click()
        letters.get_by_role('button',name='Rodyti ankstesnes versijas',exact=True).click()
        historical_docx=letters.get_by_role('button',name='Atsisiųsti v1 (DOCX)',exact=True)
        historical_docx.focus()
        historical_docx.press('Enter')
        letters.get_by_role('button',name='Spausdinti v3',exact=True).click()
        expected_body=('Autorius: letter-author\nBūsena: {}\nAdresatas: Fictional municipality\n'
                       'Tema: Synthetic official letter\n\nSynthetic text for separate review.')
        assert page.evaluate('letterExports')==[
            ['Rašto projektas – v1',expected_body.format('Juodraštis')],
            ['Rašto projektas – v3',expected_body.format('Patvirtinta (nepasirašyta)')]]
        assert page.evaluate('getComputedStyle(document.querySelector("#printDocument div")).whiteSpace')=='pre-wrap'
        page.evaluate("dispatchEvent(new Event('afterprint'))")
        assert page.locator('#printDocument').inner_text()==''
        assert page.evaluate(approval_calls)==attempts
        page.evaluate("staff=false; uid='letter-volunteer'; ui.refresh()")
        first_task.wait_for()
        assert letters.count()==0

        # Keep the case visible while toggling only the volunteer's effective letter permission.
        page.evaluate("""() => {
          const client=receiptFixtureClient,original=client.rpc;
          let own=null;
          window.volunteerLetterAccess=true;window.volunteerLetterWrites=[];
          const foreign={...letter,incident_id:'event-id'};
          client.rpc=async(name,a)=>{
            if(!['gi_real_letter_access_state','gi_real_scope_letters','gi_real_letter_change'].includes(name))return original(name,a);
            if(name==='gi_real_letter_change')volunteerLetterWrites.push(a);
            if(staff||uid!=='letter-volunteer'||a.p_scope!=='incident'||a.p_target!=='event-id'||Object.hasOwn(a,'p_user'))throw Error('Wrong volunteer or scope');
            if(name==='gi_real_letter_access_state')return {data:volunteerLetterAccess,error:null};
            if(!volunteerLetterAccess)throw Error('Revoked letter access');
            if(name==='gi_real_scope_letters'){
              // Deliberately inject foreign rows to test the UI filter independently of REST RLS.
              return {data:[{...foreign,letter_id:'staff-draft',action:'save',subject:'Hidden staff draft'},
                {...foreign,letter_id:'staff-submitted',action:'submit',subject:'Hidden staff submission'},...(own?[own]:[])],error:null};
            }
            if(!own&&a.p_action==='save'&&a.p_revision===0){
              own={letter_id:a.p_letter,incident_id:'event-id',author_id:uid,action:'save',revision:1,
                recipient:a.p_recipient,subject:a.p_subject,body:a.p_body};
              return {data:1,error:null};
            }
            if(!own||a.p_action!=='submit'||a.p_letter!==own.letter_id||a.p_revision!==1||
               [a.p_recipient,a.p_subject,a.p_body,a.p_note].some(v=>v!==null))throw Error('Unexpected volunteer transition');
            if(own.action==='save'){
              own={...own,action:'submit',revision:2,request:JSON.stringify(a)};
              return {data:null,error:{message:'Synthetic acknowledgement lost after submit'}};
            }
            if(own.request!==JSON.stringify(a))throw Error('Volunteer retry changed');
            return {data:2,error:null};
          };
          window.restoreVolunteerLetterRpc=()=>{client.rpc=original;};
        }""")
        page.evaluate('ui.refresh()')
        draft_title='Kurti rašto juodraštį'
        letters.locator('summary').and_(letters.get_by_text(draft_title,exact=True)).click()
        assert letters.get_by_text('Hidden staff',exact=False).count()==0
        assert letters.get_by_text('Grąžinti taisyti',exact=True).count()==0
        assert letters.get_by_text('Patvirtinti v',exact=False).count()==0
        letters.get_by_label('Adresatas',exact=True).fill('Fictional municipality')
        letters.get_by_label('Tema',exact=True).fill('Synthetic volunteer letter')
        letters.get_by_label('Rašto tekstas',exact=True).fill('Synthetic volunteer draft body')
        letters.get_by_role('button',name=draft_title,exact=True).click()
        letters.get_by_text('Synthetic volunteer letter · Juodraštis',exact=True).click()
        assert letters.get_by_text('Synthetic volunteer draft body',exact=True).is_visible()
        saved,=page.evaluate('volunteerLetterWrites')
        assert UUID(saved['p_letter']).version==4 and UUID(saved['p_request']).version==4
        assert saved=={'p_scope':'incident','p_target':'event-id','p_letter':saved['p_letter'],
                       'p_request':saved['p_request'],'p_revision':0,'p_action':'save',
                       'p_recipient':'Fictional municipality','p_subject':'Synthetic volunteer letter',
                       'p_body':'Synthetic volunteer draft body','p_note':None}
        letters.locator('summary').and_(letters.get_by_text(submit_letter,exact=True)).click()
        submit_own=letters.get_by_role('button',name=submit_letter,exact=True)
        denied=letters.get_by_text('Raštų rengimo leidimas nepatvirtintas. Pakeitimai neišsaugoti.',exact=True)
        page.evaluate('volunteerLetterAccess=false')
        submit_own.click()
        denied.wait_for()
        assert page.evaluate('volunteerLetterWrites')==[saved]
        page.evaluate('volunteerLetterAccess=true')
        submit_own.click()
        retry.wait_for()
        first_submit=page.evaluate('volunteerLetterWrites')[-1]
        assert UUID(first_submit['p_request']).version==4 and first_submit['p_request']!=saved['p_request']
        assert first_submit=={**saved,'p_request':first_submit['p_request'],'p_revision':1,'p_action':'submit',
                              'p_recipient':None,'p_subject':None,'p_body':None}
        page.evaluate('volunteerLetterAccess=false')
        retry.click()
        denied.wait_for()
        assert page.evaluate('volunteerLetterWrites')==[saved,first_submit]
        page.evaluate('volunteerLetterAccess=true')
        retry.click()
        letters.get_by_text('Synthetic volunteer letter · Pateikta peržiūrai',exact=True).click()
        assert page.evaluate('volunteerLetterWrites')==[saved,first_submit,first_submit]
        assert letters.get_by_text('Hidden staff',exact=False).count()==0
        assert letters.get_by_text('Patvirtinti v',exact=False).count()==0
        assert letters.get_by_text('Grąžinti taisyti',exact=True).count()==0
        assert letters.get_by_text(submit_letter,exact=True).count()==0
        page.evaluate('volunteerLetterAccess=false; ui.refresh()')
        assert letters.count()==0 and first_task.is_visible()
        page.evaluate('restoreVolunteerLetterRpc()')
        print('PASS scoped volunteer letters '+engine.name+' own draft and submit, hidden staff controls, no revoked writes or retry')

        # The narrow viewport stays in effect. Staff alone do not get the expense UI.
        page.evaluate("staff=true; uid='staff-without-expense-membership'; ui.open()")
        assert page.get_by_role('heading',name='Išlaidos',exact=True).count()==0
        page.evaluate("uid='expense-reviewer'; ui.open()")
        reviewer_projects=page.get_by_label('Rodyti išlaidas',exact=True)
        reviewer_projects.wait_for()
        assert reviewer_projects.locator('option').all_text_contents()==[
            'Pasirinkite projektą','Synthetic transit','Synthetic review only']
        assert page.get_by_text('Pateikti kvitą',exact=True).count()==0
        page.evaluate("staff=false; uid='expense-volunteer'; ui.open()")
        expenses=page.locator('section').filter(has=page.get_by_role('heading',name='Išlaidos',exact=True))
        expenses.get_by_role('heading',name='Pateikti kvitą',exact=True).wait_for()
        project=expenses.get_by_label('Projektas',exact=True)
        project.and_(expenses.get_by_role('combobox',name='Projektas',exact=True)).wait_for()
        assert project.locator('option').all_text_contents()==['Pasirinkite projektą','Synthetic transit']
        project_id='00000000-0000-4000-8000-000000000001'
        project.select_option(project_id)
        amount=expenses.get_by_label('Suma (EUR)',exact=True)
        purpose=expenses.get_by_label('Išlaidų paskirtis',exact=True)
        purpose.fill('Synthetic transit receipt')
        compensation=expenses.get_by_label('Prašau kompensacijos',exact=True)
        compensation.check()
        camera=expenses.get_by_label('Čekio nuotrauka arba PDF',exact=True)
        assert camera.get_attribute('capture') is None
        assert expenses.locator('input[type=file]').count()==1
        picker=camera
        pdf=b'%PDF-1.4\nsynthetic\n%%EOF\n'
        picker.set_input_files({'name':'receipt.pdf','mimeType':'application/pdf','buffer':pdf})
        send=expenses.get_by_role('button',name='Pateikti išlaidas',exact=True)
        status=expenses.locator('[data-receipt-intake]').get_by_role('status')
        expense_calls="calls.filter(([name])=>name==='gi_real_submit_expense_receipt').map(([,args])=>args)"
        amount.fill('12,345')
        send.click()
        status.filter(has_text='ne daugiau kaip du skaitmenis').wait_for()
        assert page.evaluate(expense_calls)==[]
        amount.fill('12,30')
        # A plausible extension never overrides the bytes or an explicit MIME type.
        for mime,body in (('application/octet-stream',b'not a supported receipt'),('image/png',pdf)):
            picker.set_input_files({'name':'receipt.pdf','mimeType':mime,'buffer':body})
            send.click()
            status.filter(has_text='Failo turinys neatitinka').wait_for()
            assert page.evaluate(expense_calls)==[] and send.is_enabled()
        # Model a mobile document provider returning a generic MIME type. The same
        # original must survive submission, retry and the reviewer download below.
        picker.set_input_files({'name':'receipt.pdf','mimeType':'application/octet-stream','buffer':pdf})
        assert picker.evaluate('(input) => input.files[0].type')=='application/octet-stream'
        page.evaluate('on=false')
        send.click()
        status.filter(has_text='Užklausa nesiųsta.').wait_for()
        assert page.evaluate(expense_calls)==[] and amount.is_enabled()
        page.evaluate('on=true')
        send.click()
        status.filter(has_text='Nepavyko patvirtinti pateikimo.').wait_for()
        assert all(field.is_disabled() for field in (project,amount,purpose,compensation,picker,camera))
        expenses.get_by_role('button',name='Pakartoti tą patį pateikimą',exact=True).click()
        status.filter(has_text='Išlaidos pateiktos serveryje.').wait_for()
        attempts=page.evaluate(expense_calls)
        assert len(attempts)==2 and attempts[0]==attempts[1] and attempts[0]['p_id']
        assert attempts[0]=={'p_id':attempts[0]['p_id'],'p_project':project_id,'p_amount_eur_cents':1230,
                            'p_purpose':'Synthetic transit receipt','p_request_compensation':True,
                            'p_mime':'application/pdf','p_filename':'receipt.pdf',
                            'p_receipt_base64':b64encode(pdf).decode()}
        assert attempts[0]['p_id'] in status.inner_text()
        assert amount.input_value()=='' and picker.input_value()=='' and not compensation.is_checked()

        # Exercise the camera input with an image over the RPC's byte limit.
        png=b64decode(page.evaluate("""() => {
          const canvas=document.createElement('canvas');canvas.width=640;canvas.height=480;
          const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,640,480);
          const patch=ctx.createImageData(180,180),noise=crypto.getRandomValues(new Uint8Array(180*180));
          for(let i=0;i<noise.length;i++){
            patch.data[i*4]=noise[i];patch.data[i*4+1]=(noise[i]+i)%256;
            patch.data[i*4+2]=(noise[i]*3+i)%256;patch.data[i*4+3]=255;
          }
          ctx.putImageData(patch,20,20);return canvas.toDataURL('image/png').split(',')[1];
        }"""))
        assert len(png)>65536
        project.select_option(project_id)
        amount.fill('0.01')
        purpose.fill('Synthetic photographed receipt')
        from hashlib import sha256
        expected_hash=sha256(png).hexdigest()
        page.evaluate("""({encoded,hash}) => {
          const client=receiptFixtureClient,rpc=client.rpc,from=client.storage.from;
          const path='00000000-0000-4000-8000-000000000098',original=atob(encoded);
          const same=bytes=>bytes.length===original.length&&bytes.every((v,i)=>v===original.charCodeAt(i));
          const shim=!crypto.subtle; // set_content can leave this test on an insecure origin
          if(shim)Object.defineProperty(crypto,'subtle',{configurable:true,value:{digest:async (algorithm,bytes)=>{
            if(algorithm!=='SHA-256'||!same(bytes))throw Error('Wrong digest input');
            return Uint8Array.from(hash.match(/../g),v=>parseInt(v,16)).buffer;
          }}});
          window.receiptWrites=[];let uploaded=false;
          client.rpc=async(name,args)=>{
            if(name==='gi_real_reserve_receipt'||name==='gi_real_finalize_receipt'){
              receiptWrites.push([name,args]);
              return {data:name==='gi_real_reserve_receipt'?path:uploaded?args.p_id:null,error:null};
            }
            return rpc(name,args);
          };
          client.storage.from=bucket=>bucket!=='gi-real-receipts'?from(bucket):{upload:async (name,file,options)=>{
            if(name!==path||!(file instanceof File)||file.type!=='image/png'||file.name!=='original.png'||
               options.contentType!=='image/png'||options.upsert!==false||!same(new Uint8Array(await file.arrayBuffer())))
              throw Error('Original upload contract violated');
            receiptWrites.push(['upload',name]);uploaded=true;
            return {error:{message:'Synthetic response lost after Storage accepted the original'}};
          }};
          window.restoreReceiptWrites=()=>{client.rpc=rpc;client.storage.from=from;if(shim)delete crypto.subtle;};
          window.chooseReceiptBytes=(input,n)=>{
            const bytes=n===null?Uint8Array.from(original,c=>c.charCodeAt(0)):new Uint8Array(n);
            const transfer=new DataTransfer();transfer.items.add(new File([bytes],'original.png',{type:''}));
            input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
          };
        }""",{'encoded':b64encode(png).decode(),'hash':expected_hash})
        for size in (0,10485761):
            camera.evaluate('(input,n) => chooseReceiptBytes(input,n)',size)
            send.click()
            status.filter(has_text='Kvito failas negali būti tuščias arba didesnis nei 10 MiB.').wait_for()
            assert page.evaluate('receiptWrites')==[] and camera.is_enabled() and send.is_enabled()
        camera.evaluate('input => chooseReceiptBytes(input,null)')
        assert camera.evaluate('input => input.files[0].type')==''
        send.click()
        status.filter(has_text='Nepavyko patvirtinti pateikimo.').wait_for()
        assert camera.is_disabled()
        expenses.get_by_role('button',name='Pakartoti tą patį pateikimą',exact=True).click()
        status.filter(has_text='Išlaidos pateiktos serveryje.').wait_for()
        first,upload_call,second,finalized=page.evaluate('receiptWrites')
        args=first[1]
        assert UUID(args['p_id']).version==4 and args['p_id'] in status.inner_text()
        assert first==second==['gi_real_reserve_receipt',{'p_project':project_id,'p_id':args['p_id'],
            'p_filename':'original.png','p_mime':'image/png','p_size':len(png),'p_sha256':expected_hash}]
        assert upload_call==['upload','00000000-0000-4000-8000-000000000098']
        assert finalized==['gi_real_finalize_receipt',{'p_project':project_id,'p_id':args['p_id'],
            'p_amount_eur_cents':1,'p_purpose':'Synthetic photographed receipt','p_request_compensation':False}]
        assert page.evaluate(expense_calls)==attempts and camera.input_value()==''
        page.evaluate('restoreReceiptWrites()')
        project.select_option(project_id)
        amount.fill('0.01')
        purpose.fill('Synthetic photographed receipt')

        small_png=b64decode(page.evaluate("""() => {
          const canvas=document.createElement('canvas');canvas.width=32;canvas.height=24;
          const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,32,24);
          ctx.fillStyle='black';ctx.fillRect(4,6,24,2);ctx.fillRect(4,12,16,2);
          return canvas.toDataURL('image/png').split(',')[1];
        }"""))
        assert 45<=len(small_png)<=65536
        camera.set_input_files({'name':'camera.png','mimeType':'image/png','buffer':small_png})
        send.click()
        status.filter(has_text='Išlaidos pateiktos serveryje.').wait_for()
        attempts=page.evaluate(expense_calls)
        assert len(attempts)==3 and attempts[2]['p_id'] and attempts[2]['p_id']!=attempts[0]['p_id']
        assert attempts[2]['p_id'] in status.inner_text()
        assert attempts[2]=={'p_id':attempts[2]['p_id'],'p_project':project_id,'p_amount_eur_cents':1,
                            'p_purpose':'Synthetic photographed receipt','p_request_compensation':False,
                            'p_mime':'image/png','p_filename':'camera.png',
                            'p_receipt_base64':b64encode(small_png).decode()}

        # Owners see their submission state but cannot review; lists never request bytes.
        open_expense_history(page)
        list_project=expenses.get_by_label('Rodyti išlaidas',exact=True)
        approval=expenses.get_by_label('Išlaidų būsena',exact=True)
        pending=expenses.get_by_text('Pateikta',exact=True)
        assert list_project.locator('option').all_text_contents()==['Pasirinkite projektą','Synthetic transit']
        list_project.select_option(project_id)
        pending.wait_for()
        assert approval.input_value()=='pending'
        assert expenses.get_by_label('Sprendimas',exact=True).count()==0
        downloads=[]
        page.on('download',lambda download:downloads.append(download.suggested_filename))
        page.evaluate("staff=true; uid='expense-reviewer'; ui.open()")
        open_expense_history(page)
        list_project.select_option(project_id)
        pending.wait_for()
        assert page.evaluate("calls.filter(([n])=>n==='gi_real_project_expenses').every(([,a])=>a.p_id===null)")
        assert not downloads

        # An in-flight receipt must not download after switching projects.
        expenses.locator('.expense-item > summary').click()
        receipt=expenses.get_by_role('button',name='Atsisiųsti kvito originalą',exact=True)
        page.evaluate('window.holdReceipt=true')
        receipt.click()
        page.wait_for_function("typeof window.releaseReceipt==='function'")
        list_project.select_option('00000000-0000-4000-8000-000000000002')
        expenses.get_by_text('Nepatvirtintų išlaidų pagal pasirinktus filtrus nėra. Patvirtintas rasite pasirinkę „Patvirtintos“.',exact=True).wait_for()
        page.evaluate("async () => { releaseReceipt(); await new Promise(resolve=>setTimeout(resolve,0)); }")
        assert pending.count()==0 and receipt.count()==0 and not downloads
        list_project.select_option(project_id)
        pending.wait_for()
        with page.expect_download() as original:
            receipt.click()
        assert original.value.suggested_filename=='receipt.pdf'
        assert original.value.path().read_bytes()==pdf
        assert page.evaluate("calls.filter(([n,a])=>n==='gi_real_project_expenses'&&a.p_id!==null).map(([,a])=>a)")==[
            {'p_project':project_id,'p_id':attempts[0]['p_id'],'p_after':None}]*2

        decision=expenses.get_by_label('Sprendimas',exact=True)
        note=expenses.get_by_label('Peržiūros pastaba',exact=True)
        review=expenses.get_by_role('button',name='Įrašyti sprendimą',exact=True)
        review_calls="calls.filter(([n])=>n==='gi_real_review_expense').map(([,a])=>a)"
        decision.select_option('declined')
        note.fill('   ')
        review.click()
        expenses.get_by_text('Pasirinkite sprendimą ir įrašykite pastabą.',exact=True).wait_for()
        assert page.evaluate(review_calls)==[]
        note.fill('Synthetic receipt needs clarification')
        review.click()
        expenses.get_by_text('Nepavyko patvirtinti sprendimo.',exact=False).wait_for()
        assert pending.is_visible() and note.input_value()=='Synthetic receipt needs clarification' and note.is_disabled()
        assert decision.input_value()=='declined' and decision.is_disabled()
        expenses.get_by_role('button',name='Pakartoti tą patį sprendimą',exact=True).click()
        declined=expenses.get_by_text('Atmesta',exact=True)
        declined.wait_for(state='attached')
        # A confirmed decision removes the expense from the default pending view.
        assert pending.count()==0 and approval.input_value()=='pending'
        assert not declined.is_visible() and expenses.locator('.expense-item:visible').count()==0
        approval.select_option('declined')
        declined.wait_for()
        expenses.get_by_text('Peržiūros pastaba: Synthetic receipt needs clarification',exact=True).wait_for()
        assert page.evaluate(review_calls)==[{'p_project':project_id,'p_id':attempts[0]['p_id'],
            'p_decision':'declined','p_note':'Synthetic receipt needs clarification'}]*2
        assert downloads==['receipt.pdf']
        # Revoke project permission without changing the staff role, UID or open pane.
        page.evaluate('window.transitReviewRevoked=true')
        receipt.click()
        expenses.get_by_text('Nepavyko gauti kvito originalo. Bandykite dar kartą.',exact=True).wait_for()
        assert declined.is_visible() and receipt.is_enabled() and downloads==['receipt.pdf']
        assert page.evaluate("calls.filter(([n,a])=>n==='gi_real_project_expenses'&&a.p_id!==null).at(-1)[1]")=={
            'p_project':project_id,'p_id':attempts[0]['p_id'],'p_after':None}
        page.evaluate("staff=false; uid='expense-volunteer'; ui.open()")
        open_expense_history(page)
        list_project.select_option(project_id)
        declined.wait_for(state='attached')
        assert approval.input_value()=='pending' and not declined.is_visible()
        approval.select_option('declined')
        declined.wait_for()
        assert expenses.get_by_label('Sprendimas',exact=True).count()==0

        # Exercise the Storage-backed download branch without replacing the legacy checks.
        page.evaluate("""encoded => {
          const client=receiptFixtureClient,rpc=client.rpc,from=client.storage.from;
          const path='00000000-0000-4000-8000-000000000099';
          const blob=new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/png'});
          const metadata={receipt_storage:true,receipt_size:blob.size,receipt_filename:'storage-original.png',receipt_mime:'image/png'};
          window.storageReceiptReads=[];
          client.rpc=async(name,args)=>{
            const result=await rpc(name,args);
            if(name!=='gi_real_project_expenses'||result.error)return result;
            return {...result,data:result.data.map(({receipt_base64,...row})=>({...row,...metadata,
              ...(args.p_id===null?{}:{receipt_storage_path:path})}))};
          };
          client.storage.from=bucket=>bucket!=='gi-real-receipts'?from(bucket):{download:async name=>{
            storageReceiptReads.push([bucket,name]);
            if(name!==path||window.denyReceiptStorage)return {data:null,error:{message:'Storage denied'}};
            const result={data:blob,error:null};
            if(window.holdReceiptStorage)return new Promise(resolve=>{window.releaseStorageReceipt=()=>resolve(result);});
            return result;
          }};
        }""",b64encode(png).decode())
        page.evaluate('ui.open()')
        open_expense_history(page)
        list_project.select_option(project_id)
        declined.wait_for(state='attached')
        assert approval.input_value()=='pending' and not declined.is_visible()
        approval.select_option('declined')
        declined.wait_for()
        expenses.locator('.expense-item').filter(has=page.get_by_text('Kvito failas: storage-original.png',exact=True)).locator('summary').click()
        expenses.get_by_text('Kvito failas: storage-original.png',exact=True).wait_for()
        assert page.evaluate('storageReceiptReads')==[]
        with page.expect_download() as stored:
            receipt.click()
        assert stored.value.suggested_filename=='storage-original.png'
        assert stored.value.path().read_bytes()==png
        page.evaluate('window.denyReceiptStorage=true')
        receipt.click()
        expenses.get_by_text('Nepavyko gauti kvito originalo. Bandykite dar kartą.',exact=True).wait_for()
        assert receipt.is_enabled() and downloads==['receipt.pdf','storage-original.png']
        page.evaluate('window.denyReceiptStorage=false; window.holdReceiptStorage=true')
        receipt.click()
        page.wait_for_function("typeof window.releaseStorageReceipt==='function'")
        page.evaluate("async () => { uid='different-session'; releaseStorageReceipt(); await new Promise(resolve=>setTimeout(resolve,0)); }")
        assert downloads==['receipt.pdf','storage-original.png']
        assert page.evaluate('storageReceiptReads')==[['gi-real-receipts','00000000-0000-4000-8000-000000000099']]*3
        assert page.evaluate("calls.filter(([n])=>n==='gi_real_project_expenses').slice(-3).map(([,a])=>a)")==[
            {'p_project':project_id,'p_id':attempts[0]['p_id'],'p_after':None}]*3

        page.evaluate("on=false; ui.open()")
        page.get_by_text('Šiuo metu išlaidų ar atvejų modulis nepasiekiamas.').wait_for()
        assert expenses.count()==0
        page.evaluate("calls=[]; uid='expense-volunteer'; staff=false; window.expenseOnly=true; ui.open()")
        page.get_by_role('heading',name='Išlaidos',exact=True).wait_for()
        open_expense_history(page)
        page.get_by_role('heading',name='Išlaidų peržiūra',exact=True).wait_for()
        assert page.get_by_label('Projektas',exact=True).input_value()==project_id
        assert page.get_by_label('Rodyti išlaidas',exact=True).input_value()==project_id
        assert page.get_by_role('heading',name='Atvejai ir įvykiai',exact=True).count()==0
        assert page.evaluate("!calls.some(([name])=>['gi_real_scope_list','gi_real_my_work','gi_real_create_case'].includes(name))")
        page.evaluate("window.expenseOnly=false; ui.clear()")
        assert page.locator('#root').inner_text()==''
        # Test the existing review and work contracts together on a narrow viewport.
        mobile=browser.new_page(viewport={'width':375,'height':667},timezone_id='Europe/Vilnius')
        mobile.set_content('<main id="root"></main>')
        mobile.add_script_tag(path=str(JS))
        mobile.evaluate("""() => {
          const scope={id:'retention-case',scope_kind:'case',label:'Synthetic retention case',description_visible:true};
          const state=window.fixture={staff:true,visible:true,reviews:[],attempts:[],work:null,reads:0};
          const client={
            async rpc(name,a){
              let data=[];
              if(name==='gi_real_workspace_enabled')data=true;
              if(name==='gi_real_scope_list'){
                if(!state.staff)(state.volunteerSearches??=[]).push(a.p_search);
                data=state.visible?[scope]:[];
              }
              if(name==='gi_real_record_retention_review'){
                if(!state.staff||a.p_case!==scope.id)throw Error('Unexpected review access');
                state.attempts.push(a);
                if(state.attempts.length===1){
                  state.reviews.push({reviewer_id:'reviewer',reviewed_at:'2026-01-01T12:00:00Z',note:a.p_note,next_review_on:a.p_next_review_on});
                  return {data:null,error:{message:'Lost review response'}};
                }
                if(JSON.stringify(a)!==JSON.stringify(state.attempts[0]))throw Error('Changed retry');
                data=a.p_request;
              }
              if(name==='gi_real_grant_work'){
                if(!state.staff||a.p_case!==scope.id||a.p_assignee!=='vol')throw Error('Unexpected assignment');
                state.work={id:a.p_id,title:a.p_title,instructions:a.p_instructions,due_at:a.p_due};data=a.p_id;
              }
              if(name==='gi_real_scope_work'&&state.staff&&a.p_scope==='case'&&a.p_target===scope.id&&state.work)data=[state.work];
              if(name==='gi_real_my_work'&&!state.staff&&state.work)data=[state.work];
              return {data,error:null};
            },
            from(name){return {filter:null,ordering:[],select(){return this},eq(k,v){this.filter=[k,v];return this},
              order(k,o){this.ordering.push([k,o.ascending]);return this},async limit(n){
                if(name!=='gi_real_retention_reviews')return {data:[],error:null};
                state.reads++;
                if(!state.staff||n!==20||String(this.filter)!=='case_id,retention-case'||
                   String(this.ordering)!=='reviewed_at,false,request_id,false')throw Error('Unexpected review query');
                const result={data:state.reviews.slice(),error:null};
                if(state.hold)return new Promise(resolve=>{state.release=()=>resolve(result);});
                return result;
              }};}
          };
          window.workspace=giRealCases({client,user:()=>({id:state.staff?'reviewer':'vol'}),isStaff:()=>state.staff,
            volunteers:()=>[{id:'vol',display_name:'Test volunteer'}],root:document.querySelector('#root')});
        }""")
        mobile.evaluate('workspace.open()')
        mobile.get_by_role('button',name='Atvejis: Synthetic retention case',exact=True).click()
        review_title='Įrašyti saugojimo peržiūrą'
        mobile.locator('summary').get_by_text(review_title,exact=True).click()
        mobile.get_by_label('Saugojimo peržiūros pastaba',exact=True).fill('  Synthetic retention decision  ')
        mobile.get_by_label('Kita peržiūros data',exact=True).fill('2026-04-15')
        save_review=mobile.get_by_role('button',name=review_title,exact=True)
        save_review.click()
        mobile.get_by_role('status').filter(has_text='Nepavyko patvirtinti išsaugojimo.').wait_for()
        save_review.click()
        saved_note=mobile.get_by_text('Synthetic retention decision',exact=True)
        saved_note.wait_for()
        assert mobile.get_by_text('Kita peržiūra: 2026-04-15',exact=True).is_visible()
        first,second=mobile.evaluate('fixture.attempts')
        assert first==second=={'p_case':'retention-case','p_request':first['p_request'],
                              'p_note':'Synthetic retention decision','p_next_review_on':'2026-04-15'}
        assert UUID(first['p_request']).version==4 and saved_note.count()==1

        mobile.locator('summary').get_by_text('Priskirti užduotį',exact=True).click()
        mobile.get_by_label('Atsakingas savanoris',exact=True).select_option('vol')
        mobile.get_by_label('Užduoties pavadinimas',exact=True).fill('Synthetic deadline task')
        mobile.get_by_label('Užduoties instrukcijos',exact=True).fill('Review the synthetic checklist')
        mobile.get_by_label('Terminas (vietos laiku)',exact=True).fill('2026-01-15T10:30')
        mobile.get_by_role('button',name='Priskirti užduotį',exact=True).click()
        deadline=mobile.locator('time[datetime="2026-01-15T08:30:00.000Z"]')
        deadline.wait_for()
        assert mobile.evaluate('fixture.work.due_at')=='2026-01-15T08:30:00.000Z'

        refresh_card=mobile.get_by_role('button',name='Atnaujinti atvejo kortelę',exact=True)
        mobile.evaluate('fixture.hold=true')
        refresh_card.click()
        mobile.wait_for_function("typeof fixture.release==='function'")
        mobile.evaluate('fixture.staff=false; fixture.visible=false')
        refresh_card.click()
        mobile.get_by_text('Nėra prieinamų atvejų.',exact=True).wait_for()
        assert mobile.evaluate('fixture.volunteerSearches')==['']
        assert refresh_card.count()==0
        mine=mobile.locator('section').filter(has=mobile.get_by_role('heading',name='Mano užduotys',exact=True))
        mine.get_by_text('Synthetic deadline task · Review the synthetic checklist',exact=True).wait_for()
        assert mine.locator('time').get_attribute('datetime')=='2026-01-15T08:30:00.000Z'
        reads=mobile.evaluate('fixture.reads')
        mobile.evaluate('async () => { fixture.release(); await new Promise(resolve=>setTimeout(resolve,0)); }')
        assert mobile.evaluate('fixture.reads')==reads
        assert saved_note.count()==0 and save_review.count()==0
        assert mobile.get_by_role('heading',name='Saugojimo peržiūra',exact=True).count()==0
        mobile.evaluate('fixture.work=null')
        mobile.get_by_role('button',name='Atnaujinti',exact=True).click()
        mine.get_by_text('Priskirtų užduočių nėra.',exact=True).wait_for()
        assert deadline.count()==0
        mobile.close()
        browser.close()
        print('PASS scoped cases UI '+engine.name+' one-click full/revoke, independent choices, stale scope removal, closed gate')

