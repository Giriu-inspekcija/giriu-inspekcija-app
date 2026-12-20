"""English/Lithuanian browser acceptance for the actual PWA, with synthetic SDK data.

No production data, credentials, OCR or external API calls are used. Every external
request is intercepted; unexpected requests and unknown SDK operations fail the test.
Run from the repository root: python tests/acceptance/i18n.py
"""
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import re
import threading
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
SDK = r"""
(() => {
  const uid='00000000-0000-4000-8000-000000000001';
  const taskId='00000000-0000-4000-8000-000000000002';
  const projectId='00000000-0000-4000-8000-000000000003';
  const stamp='2026-12-01T10:00:00Z';
  const user={id:uid,email:'volunteer@example.test',app_metadata:{providers:['email']}};
  const profile={id:uid,display_name:'Alice Example',role:'volunteer',registration_state:'active',
    membership_intent:'existing_volunteer',volunteer_rank:null,can_prepare_documents:false};
  const task={id:taskId,title:'Darbai',details:'Išsaugoti',status:'assigned',priority:'normal',
    assigned_to:uid,created_by:uid,created_at:stamp,updated_at:stamp,due_at:null,archived_at:null};
  const logs=[];
  let signedIn=sessionStorage.getItem('gi-i18n-fixture-user')==='signed-in';
  window.__giCalls=[];window.__giUnexpected=[];
  const record=(name,args)=>window.__giCalls.push({name,args:structuredClone(args??null)});
  const unexpected=name=>{window.__giUnexpected.push(name);throw Error('Unexpected mocked SDK operation: '+name);};
  const session=()=>signedIn?{user,access_token:'synthetic-local-token'}:null;
  const result=data=>({data,error:null});
  function query(table){
    let single=false;
    const q={
      select(){return q;},eq(){return q;},is(){return q;},in(){return q;},order(){return q;},
      limit(){return q;},gte(){return q;},lte(){return q;},gt(){return q;},
      maybeSingle(){single=true;return q;},single(){single=true;return q;},
      then(resolve,reject){
        let data;
        if(table==='gi_profiles')data=single?profile:[profile];
        else if(table==='gi_tasks')data=single?task:[task];
        else if(table==='gi_work_logs')data=logs;
        else if(['gi_feedback','gi_incidents','gi_documents','gi_cases'].includes(table))data=[];
        else return Promise.reject(Error('Unexpected table '+table)).then(resolve,reject);
        return Promise.resolve({...result(structuredClone(data)),count:0}).then(resolve,reject);
      }
    };return q;
  }
  const client={
    auth:{
      getUser:async()=>result({user:signedIn?user:null}),
      getSession:async()=>result({session:session()}),
      onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
      signInWithPassword:async args=>{record('auth.signInWithPassword',{email:args.email});
        signedIn=true;sessionStorage.setItem('gi-i18n-fixture-user','signed-in');return result({user,session:session()});},
      signUp:async args=>{record('auth.signUp',args.options?.data);return result({user:null,session:null});},
      signOut:async()=>{signedIn=false;sessionStorage.removeItem('gi-i18n-fixture-user');return result(null);}
    },
    from:query,
    rpc:async(name,args)=>{
      record(name,args);
      switch(name){
        case 'gi_my_access_state':return result('active');
        case 'gi_password_needed':return result(false);
        case 'gi_my_profile_name':return result({full_name:profile.display_name,needs_completion:false});
        case 'gi_real_workspace_enabled':return result(false);
        case 'gi_real_expense_workspace_enabled':return result(true);
        case 'gi_receipt_inbox_enabled':return result(true);
        case 'gi_navigation_counts':return result({tasks:1,time:0,incidents:0,expenses:0,team:0,feedback:0,documents:0});
        case 'gi_list_tasks_page':case 'gi_search_tasks_page':return result([structuredClone(task)]);
        case 'gi_deadline_counts':return result([{overdue:0,upcoming:0}]);
        case 'gi_my_time_totals':return result([{submitted:logs.reduce((sum,row)=>sum+row.minutes,0),approved:0}]);
        case 'gi_real_my_expense_projects':return result([{project_id:projectId,label:'Darbai',can_submit:true,can_review:false,is_default:true}]);
        case 'gi_real_workspace_receipt_projects':return result([projectId]);
        case 'gi_real_project_expenses':case 'gi_receipt_inbox_list':return result([]);
        case 'gi_task_action':
          if(args.p_id!==taskId||args.p_action!=='accept')return unexpected(name+':'+args.p_action);
          task.status='accepted';return result(taskId);
        case 'gi_record_dated_time':
          logs.push({id:args.p_request,volunteer_id:uid,task_id:args.p_task_id,minutes:args.p_minutes,
            activity_title:args.p_activity_title,note:args.p_note,work_date:args.p_date,
            review_status:'submitted',created_at:stamp,general_activity:true});
          return result(args.p_request);
        case 'gi_real_reserve_receipt':return result(args.p_id);
        default:return unexpected(name);
      }
    },
    storage:{from:bucket=>({upload:async(path,file,options)=>{
      record('storage.upload',{bucket,path,name:file.name,size:file.size,type:file.type,upsert:options.upsert});
      return {data:{path},error:null};
    }})},
    functions:{invoke:async(name,options)=>{
      if(name!=='receipt-workspace-inbox'||!options.body.inboxSubmit)return unexpected('function:'+name);
      const args=options.body.inboxSubmit;record('receipt.submit',args);
      return result({id:args.p_id,state:'queued',duplicate:false,approved:false,approval_state:'pending'});
    }}
  };
  window.supabase={createClient:()=>client};
})();
"""


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def assert_mobile_width(page, width):
    measurement = page.evaluate('''() => ({viewport:innerWidth,
      page:document.documentElement.scrollWidth,body:document.body.scrollWidth})''')
    assert measurement['viewport'] == width, measurement
    assert max(measurement['page'], measurement['body']) <= width + 1, measurement
    control = page.locator('[data-language-select]')
    expect(control).to_be_visible()
    box = control.bounding_box()
    assert box['width'] >= 44 and box['height'] >= 44, box
    assert box['x'] >= 0 and box['x'] + box['width'] <= width + 1, box
    header = page.locator('header').first.bounding_box()
    assert header['height'] <= 65, header


def gis_fixture(route, url):
    headers = {'access-control-allow-origin': '*'}
    if url.hostname == 'tile.openstreetmap.org':
        route.fulfill(headers=headers, content_type='image/svg+xml',
                      body='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>')
        return
    fixture = {'features': []}
    if url.path.endswith('/lkmp_data/FeatureServer/0'):
        fixture = {'fields': [{'name': 'galioja_nuo', 'alias': 'Galioja nuo'}]}
    elif url.path.endswith('/lkmp_data/FeatureServer/0/query'):
        fixture['features'] = [{'attributes': row} for row in [
            {'id': 'QA-LT-1', 'kirtimo_rusis': 'Atvejinių miško kirtimų paskutinis atvejis',
             'leid_busena': 'ISSUED', 'tipas': 'biržė', 'nuosavybes_forma': 'Privati',
             'galioja_nuo': '2020-04-05', 'galioja_iki': '2021-04-05', 'kertamas_plotas': 1.25},
            {'id': 'QA-LT-2', 'kirtimo_rusis': 'Atrankinis sanitarinis kirtimas',
             'leid_busena': 'EXTENDED', 'tipas': 'sklypas',
             'galioja_nuo': '2020-04-05', 'galioja_iki': '2021-04-05', 'kertamas_plotas': 0.75},
            # Catalogue keys in other UI contexts must not affect unknown provider values.
            {'id': 'QA-LT-3', 'kirtimo_rusis': 'Darbai', 'tipas': 'Oficialus kitas tipas',
             'galioja_nuo': '2020-04-05', 'galioja_iki': '2021-04-05', 'kertamas_plotas': 0.5},
        ]]
    elif url.hostname == 'services.stvk.lt' or url.path.endswith('/vstt_stk'):
        fixture['type'] = 'FeatureCollection'
    route.fulfill(headers=headers, json=fixture)


def exercise_permits(page, base):
    for language, kinds, values, filter_label in [
        ('en', ('Final shelterwood cut', 'Selective sanitary felling'),
         (('Issued', 'Felling site'), ('Extended', 'Parcel')), 'All'),
        ('lt', ('Atvejinių miško kirtimų paskutinis atvejis', 'Atrankinis sanitarinis kirtimas'),
         (('ISSUED', 'biržė'), ('EXTENDED', 'sklypas')), 'Visi'),
    ]:
        page.goto(base + '?lang=' + language)
        expect(page.locator('html')).to_have_attribute('lang', language)
        page.locator('#workspaceNav [data-nav="map"]').click()
        page.locator('#incidentMap').press('Enter')
        filter_control = page.locator('#mapPermitFilter')
        filter_control.select_option('all')
        expect(filter_control.locator('option:checked')).to_have_text(filter_label)
        details = page.locator('#forestPermitDetails')
        expect(details).to_be_visible()
        for kind in kinds:
            expect(details.locator('#forestPermitPreview')).to_contain_text(kind)
        details.locator(':scope > summary').click()
        rows = details.locator('.forest-permit-entry')
        expect(rows).to_have_count(3)
        for i, (kind, (status, type_name)) in enumerate(zip(kinds, values)):
            for label in (f'QA-LT-{i+1}', kind, status, type_name):
                expect(rows.nth(i).locator('dd', has_text=label)).to_be_visible()
        for label in ('QA-LT-3', 'Darbai', 'Oficialus kitas tipas'):
            expect(rows.last.locator('dd', has_text=label)).to_be_visible()


def exercise(browser, base, width):
    context = browser.new_context(viewport={'width': width, 'height': 820}, locale='en-US',
                                  timezone_id='Europe/Vilnius', service_workers='block')
    unexpected_requests = []

    def route(request):
        url = urlsplit(request.request.url)
        if url.hostname == '127.0.0.1' and request.request.url.startswith(base.split('/pilot/')[0] + '/'):
            request.continue_()
        elif url.hostname == 'cdn.jsdelivr.net' and '/@supabase/supabase-js@' in url.path:
            request.fulfill(content_type='application/javascript', body=SDK)
        elif url.hostname == 'mkhxokzuietqgjdpkcqq.supabase.co' and url.path == '/auth/v1/settings':
            cors = {'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS',
                    'access-control-allow-headers': 'apikey'}
            if request.request.method == 'OPTIONS':
                request.fulfill(status=204, headers=cors, body='')
            else:
                request.fulfill(json={'external': {'google': False}}, headers=cors)
        elif url.hostname in ('tile.openstreetmap.org', 'www.geoportal.lt', 'services6.arcgis.com',
                              'osp-sdg.stat.gov.lt', 'services.stvk.lt'):
            gis_fixture(request, url)
        else:
            unexpected_requests.append(request.request.url)
            request.abort()

    context.route('**/*', route)
    page = context.new_page()
    page_errors, dialogs = [], []
    accept_dialogs = [False]
    page.on('pageerror', lambda error: page_errors.append(str(error)))

    def dialog_handler(dialog):
        dialogs.append({'type': dialog.type, 'message': dialog.message})
        dialog.accept() if accept_dialogs[0] else dialog.dismiss()

    page.on('dialog', dialog_handler)
    try:
        page.goto(base)
        expect(page.locator('html')).to_have_attribute('lang', 'en')
        expect(page.locator('#authTitle')).to_have_text('Sign in')
        expect(page.locator('#authSubmit')).to_have_text('Sign in')
        expect(page.locator('#email')).to_have_attribute('placeholder', 'your.email@gmail.com')
        assert_mobile_width(page, width)

        # Real signup validation executes, but no account is ever created.
        page.locator('#showSignup').click()
        page.locator('#fullName').fill('J Smith')
        page.locator('#membershipIntent').select_option('new_candidate')
        page.locator('#email').fill('volunteer@example.test')
        page.locator('#emailConfirm').fill('volunteer@example.test')
        page.locator('#signupPassword').fill('synthetic-password')
        page.locator('#signupPasswordConfirm').fill('synthetic-password')
        page.locator('#authSubmit').click()
        expect(page.locator('#notice')).to_contain_text('Enter your full first and last name, not initials.')
        assert not page.evaluate("__giCalls.some(x=>x.name==='auth.signUp')")
        page.locator('#fullName').fill('Alice Example')
        page.locator('#emailConfirm').fill('different@example.test')
        page.locator('#authSubmit').click()
        expect(page.locator('#notice')).to_contain_text('The email addresses do not match.')
        assert not page.evaluate("__giCalls.some(x=>x.name==='auth.signUp')")

        page.locator('#showLogin').click()
        page.locator('#email').fill('volunteer@example.test')
        page.locator('#password').fill('synthetic-password')
        page.locator('#authSubmit').click()
        expect(page.locator('#workspace')).to_be_visible()
        expect(page.locator('#tasksHeading')).to_have_text('My tasks')
        for key, label in [('tasks', 'Tasks'), ('time', 'Hours'), ('incidents', 'Incidents'),
                           ('map', 'Map'), ('realCases', 'Expenses'), ('feedback', 'Feedback')]:
            expect(page.locator(f'#workspaceNav [data-nav="{key}"] [data-nav-label]')).to_have_text(label)
        assert_mobile_width(page, width)

        # A completed login is clean: switching languages does not request draft confirmation.
        page.locator('[data-language-select]').select_option('lt')
        expect(page.locator('html')).to_have_attribute('lang', 'lt')
        expect(page.locator('#workspace')).to_be_visible()
        expect(page.locator('#tasksHeading')).to_have_text('Mano užduotys')
        assert not dialogs, dialogs
        page.locator('[data-language-select]').select_option('en')
        expect(page.locator('html')).to_have_attribute('lang', 'en')
        expect(page.locator('#workspace')).to_be_visible()
        expect(page.locator('#tasksHeading')).to_have_text('My tasks')
        assert page.evaluate("localStorage.getItem('gi-language-v1')") == 'en'
        page.reload()
        expect(page.locator('#workspace')).to_be_visible()
        expect(page.locator('#tasksHeading')).to_have_text('My tasks')
        expect(page.locator('[data-language-select]')).to_have_value('en')

        # These user strings deliberately equal UI catalogue keys. They must stay Lithuanian.
        card = page.locator('#taskList article.task').first
        expect(card.locator('h3')).to_have_text('Darbai')
        expect(card.locator('.task-description')).to_have_text('Išsaugoti')
        expect(card.locator('.tag').first).to_have_text('Assigned')
        card.locator('[data-step="accept"]').click()
        expect(card.locator('.tag').first).to_have_text('Accepted')
        assert page.evaluate("__giCalls.some(x=>x.name==='gi_task_action' && x.args.p_action==='accept')")

        # Submit synthetic time through the actual volunteer form; enum and content are preserved.
        page.locator('#workspaceNav [data-nav="time"]').click()
        page.locator('#timeEntryPanel > summary').click()
        page.locator('#manualTimeTask').select_option('')
        page.locator('#manualTimeActivity').fill('Darbai')
        page.locator('#manualTimeNote').fill('Išsaugoti')
        page.locator('#manualTimeHours').fill('1')
        page.locator('#manualTimeMinutes').fill('15')
        page.locator('#manualTimeForm button[type="submit"]').click()
        expect(page.locator('#workLogsList')).to_contain_text('Darbai')
        expect(page.locator('#workLogsList')).to_contain_text('Išsaugoti')
        expect(page.locator('#workLogsList')).to_contain_text('Submitted')
        logged = page.evaluate("__giCalls.filter(x=>x.name==='gi_record_dated_time').map(x=>x.args)")
        assert len(logged) == 1 and logged[0]['p_minutes'] == 75
        assert logged[0]['p_activity_title'] == 'Darbai' and logged[0]['p_note'] == 'Išsaugoti'
        assert logged[0]['p_general'] is True and logged[0]['p_project'] is None

        page.locator('#workspaceNav [data-nav="realCases"]').click()
        form = page.locator('[data-receipt-intake] form')
        expect(page.get_by_role('heading', name='Submit receipt', exact=True)).to_be_visible()
        expect(form.get_by_label('Purchase purpose', exact=True)).to_be_visible()
        expect(form.get_by_label('Route', exact=True)).to_be_hidden()
        assert_mobile_width(page, width)
        receipt = {'name': 'synthetic-receipt.pdf', 'mimeType': 'application/pdf',
                   'buffer': b'%PDF-1.4\nSynthetic receipt for language acceptance\n%%EOF\n'}
        picker = form.get_by_label('Receipt photo or PDF', exact=True)
        picker.set_input_files(receipt)
        form.get_by_label('Purchase purpose', exact=True).fill('Išsaugoti')

        # Cancelling a language change keeps the selected original and the written purpose.
        page.locator('[data-language-select]').select_option('lt')
        expect(page.locator('html')).to_have_attribute('lang', 'en')
        expect(form.get_by_label('Purchase purpose', exact=True)).to_have_value('Išsaugoti')
        expect(page.locator('[data-language-select]')).to_have_value('en')
        assert picker.evaluate('input=>input.files[0].name') == receipt['name']
        assert dialogs[-1]['type'] == 'confirm'
        assert 'Unsaved form entries and selected files will be lost' in dialogs[-1]['message']
        assert page.evaluate("localStorage.getItem('gi-language-v1')") == 'en'
        form.get_by_role('button', name='Submit receipt', exact=True).click()
        expect(form.get_by_role('status')).to_have_text('Receipt saved and sent for processing. The director will approve it.')

        form.get_by_label('Expense type', exact=True).select_option('fuel')
        expect(form.get_by_label('Trip purpose', exact=True)).to_be_visible()
        expect(form.get_by_label('Route', exact=True)).to_be_visible()
        picker.set_input_files(receipt)
        form.get_by_label('Route', exact=True).fill('Anykščiai – Kaunas – Vepriai')
        form.get_by_label('Trip purpose', exact=True).fill('Darbai')
        form.get_by_role('button', name='Submit receipt', exact=True).click()
        expect(form.get_by_role('status')).to_have_text('Receipt saved and sent for processing. The director will approve it.')
        receipts = page.evaluate("__giCalls.filter(x=>x.name==='receipt.submit').map(x=>x.args)")
        assert len(receipts) == 2, receipts
        assert receipts[0]['p_purpose'] == 'Išsaugoti' and receipts[0]['p_route'] is None
        assert receipts[1]['p_purpose'] == 'Darbai' and receipts[1]['p_route'] == 'Anykščiai – Kaunas – Vepriai'
        assert all(row['p_allow_scan'] is True for row in receipts)
        assert_mobile_width(page, width)

        page.locator('#workspaceNav [data-nav="feedback"]').click()
        expect(page.get_by_role('heading', name='Found a problem or have an idea?', exact=True)).to_be_visible()
        expect(page.locator('#feedbackForm textarea')).to_have_attribute('placeholder', re.compile('For example'))
        assert_mobile_width(page, width)

        screenshot_folder = os.environ.get('GI_I18N_SCREENSHOTS')
        if screenshot_folder:
            target = Path(screenshot_folder);target.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(target/f'i18n-english-{width}.png'), full_page=True)
        exercise_permits(page, base)
        assert not page_errors, page_errors
        assert not unexpected_requests, unexpected_requests
        assert page.evaluate('__giUnexpected') == []
        print(f'PASS English real PWA {width}px: signup validation, persisted LT/EN, tasks, time, both receipts, preserved user content, permit values and cancelled draft switch', flush=True)
    finally:
        context.close()


def exercise_video(browser, base):
    context = browser.new_context(viewport={'width': 375, 'height': 820}, service_workers='block')
    requests = []
    errors = []
    def local(route):
        url = urlsplit(route.request.url)
        requests.append((url.hostname, route.request.method))
        if url.hostname == '127.0.0.1' and route.request.method == 'GET':
            route.continue_()
        else:
            route.abort()
    context.route('**/*', local)
    try:
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(base+'video.html', wait_until='load')
        page.wait_for_function("typeof window.giVideoAttach === 'function'")
        expect(page.locator('#assistant')).to_be_hidden()
        expect(page.locator('#includeVoice')).not_to_be_checked()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert page.evaluate("""async () => {
          const {applyCut,sampleTimes}=await import('./video-assist.mjs');
          const {versions}=await import('./video-desk.mjs');
          const api=versions({functions:{invoke:async (name,options)=>{
            if (name!=='gi-video-ai' || !options.body.check) throw Error('unexpected');
            return {data:{ready:false}};
          }}},'fixture',()=> 'fixture');
          const state=await api.suggest({check:true},new AbortController().signal);
          const cut=applyCut([1,2].map(n=>({file:{name:'Clip'+n+'.mov'},from:0,duration:3})),15,{
            title:'Test',transcript:'',posts:{facebook:'F',instagram:'I',tiktok:'T',story:'S'},
            shots:[{clip:2,start:0,caption:'Blue'},{clip:1,start:0,caption:'Red'}]
          });
          return state.ready===false && sampleTimes(3,2).length===2 &&
            cut.ordered[0].file.name==='Clip2.mov' && cut.captions[1][0]===3;
        }""")
        assert not errors, errors
        assert all(host=='127.0.0.1' and method=='GET' for host,method in requests)
        print('PASS video editor: mobile layout, no outbound requests, AI setup gate, checked timeline',flush=True)
    finally:
        context.close()


def exercise_winter(browser, base):
    context = browser.new_context(viewport={'width': 320, 'height': 820},
                                  timezone_id='Europe/Vilnius', service_workers='block',
                                  reduced_motion='no-preference')
    # The decorations and native hit testing are local and need no third-party service.
    context.route('**/*', lambda route: route.continue_()
                  if urlsplit(route.request.url).hostname == '127.0.0.1' else route.abort())
    try:
        page = context.new_page()
        page.clock.set_fixed_time(datetime(2026, 12, 7, 12, tzinfo=timezone.utc))
        page.goto(base, wait_until='domcontentloaded')
        snow = page.locator('#winterSnow')
        snowbank = page.locator('#winterSnowbank')
        toggle = page.locator('#winterToggle')
        expect(snowbank).to_be_visible()
        expect(snowbank).to_have_css('pointer-events', 'none')
        expect(toggle).to_be_visible()
        expect(snow).to_be_visible()
        expect(page.locator('#brandSpark')).to_be_visible()
        expect(snow).to_have_css('pointer-events', 'none')
        expect(snow).to_have_css('overflow', 'hidden')
        flake = snow.locator('span').first
        expect(flake).to_have_css('animation-iteration-count', 'infinite')
        expect(flake).to_have_css('animation-duration', '9.4s')
        star = page.locator('#brandSpark').bounding_box()
        frame = snow.bounding_box()
        assert frame['y'] == 0 and frame['height'] <= 820 / 4, frame
        assert star['x'] + star['width'] < frame['width'] * .23 - 4, (star, frame)
        assert page.locator('[data-language-select]').evaluate("""el => {
            const r=el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }""")
        assert snowbank.bounding_box()['height'] == 9
        assert page.evaluate('''() => {
            const button = document.createElement('button');
            button.style.cssText = 'position:fixed;bottom:0;left:100px;height:20px;z-index:1';
            document.body.append(button);
            const hit = document.elementFromPoint(110, innerHeight-3) === button;
            button.remove();
            return hit;
        }''')
        toggle.click()
        expect(snow).to_be_hidden()
        page.reload(wait_until='domcontentloaded')
        expect(snow).to_be_hidden()
        toggle.click()
        expect(snow).to_be_visible()
        page.emulate_media(reduced_motion='reduce')
        expect(snow).to_be_hidden()
        expect(toggle).to_be_hidden()
        expect(snowbank).to_be_visible()
        expect(page.locator('#brandSpark')).to_be_visible()
        page.emulate_media(reduced_motion='no-preference')
        page.clock.set_fixed_time(datetime(2027, 1, 7, 12, tzinfo=timezone.utc))
        page.reload(wait_until='domcontentloaded')
        expect(snow).to_be_hidden()
        expect(page.locator('#brandSpark')).to_be_hidden()
        expect(snowbank).to_be_hidden()
        expect(toggle).to_be_hidden()
        print('PASS winter garnish: clipped looping snowfall, persistent pause, no hit interception, reduced motion and season cutoff', flush=True)
    finally:
        context.close()


def main():
    assert (ROOT/'pilot/translations-en.js').is_file(), 'Build the actual English catalogue before browser acceptance'
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/pilot/'
    try:
        with sync_playwright() as playwright:
            options = {}
            if os.environ.get('GI_TEST_CHROMIUM'):
                options['executable_path'] = os.environ['GI_TEST_CHROMIUM']
            browser = playwright.chromium.launch(**options)
            try:
                exercise_video(browser, base)
                exercise_winter(browser, base)
                for width in (320, 375):
                    exercise(browser, base, width)
            finally:
                browser.close()
    finally:
        server.shutdown();server.server_close()


if __name__ == '__main__':
    main()
