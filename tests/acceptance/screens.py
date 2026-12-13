"""Exercise the actual PWA against the disposable Supabase API in three browser contexts."""
from functools import partial
import csv
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import threading
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright, expect
from pilot import BASE, KEY

class App(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.split('?')[0]=='/pilot/app.js':
            body=Path('pilot/app.js').read_text()
            # Only the loopback copy is pointed at the isolated Auth/PostgREST stack.
            import re
            body=re.sub(r"const URL = '[^']+';",f"const URL = '{BASE}';",body,count=1)
            body=re.sub(r"const KEY = '[^']+';",f"const KEY = '{KEY}';",body,count=1)
            self.send_response(200);self.send_header('Content-Type','text/javascript');self.end_headers()
            self.wfile.write(body.encode());return
        super().do_GET()

    def log_message(self,*args):
        pass

def open_incident_editor(page):
    page.locator('#workspaceNav [data-nav="incidents"]').click()
    if not page.locator('#incidentEditor').evaluate('element=>element.open'):
        page.locator('#incidentEditor > summary').click()

def test_profile_name(browser,device,sdk,base,chief_email,chief_password):
    """Complete a legacy name through the real UI for one disposable volunteer."""
    import re
    from pilot import AUTH, PASSWORD as fixture_password, fixture, request, rpc, sql

    uid,email,_=fixture('profile-browser')
    chief=request('POST',AUTH+'/token?grant_type=password',None,
        {'email':chief_email,'password':chief_password})['access_token']
    rpc('gi_approve_volunteer',{'p_user':uid},chief)
    # The helper only permits the disposable loopback database. Reproduce one
    # old one-name account; do not alter the coordinator or shared fixtures.
    sql(f"UPDATE public.gi_profiles SET display_name='Živilė' WHERE id='{uid}';"
        f"DELETE FROM private.gi_receipt_full_names WHERE owner_id='{uid}';")
    ctx=browser.new_context(**device,timezone_id='Europe/Vilnius',service_workers='block',locale='lt-LT')
    ctx.route('https://cdn.jsdelivr.net/**',lambda route:route.fulfill(content_type='text/javascript',body=sdk))
    try:
        page=ctx.new_page()
        page.goto(base)
        page.locator('#email').fill(email)
        page.locator('#password').fill(fixture_password)
        page.locator('#authSubmit').click()
        expect(page.locator('#workspace')).to_be_visible(timeout=20000)
        expect(page.locator('#profileNameReminder')).to_be_visible()
        expect(page.locator('#editProfileName')).to_be_visible()
        page.locator('#completeProfileName').click()
        dialog=page.locator('#profileNameDialog')
        field=page.locator('#profileFullName')
        expect(dialog).to_be_visible()
        expect(field).to_be_enabled()
        expect(field).to_have_value('Živilė')
        updates=[]
        page.on('request',lambda req:updates.append(req.post_data_json)
            if '/rpc/gi_update_my_full_name' in req.url else None)
        for invalid in ['Živilė','Ž. Bandomoji','Živilė B.']:
            field.fill(invalid)
            page.locator('#profileNameSave').click()
            expect(page.locator('#profileNameStatus')).to_contain_text('vardą ir pavardę')
            assert not field.evaluate('(input)=>input.checkValidity()')
            assert not updates, 'Invalid profile name must not send an update'
        full_name='Živilė Bandomoji-Pavardė'
        field.fill('  Živilė  Bandomoji-Pavardė  ')
        with page.expect_response(re.compile(r'/rpc/gi_update_my_full_name$')) as saved:
            page.locator('#profileNameSave').click()
        assert saved.value.ok
        assert saved.value.json()=={'full_name':full_name,'needs_completion':False}
        assert updates==[{'p_full_name':full_name}], 'The UI must only submit its own name'
        expect(dialog).to_be_hidden()
        expect(page.locator('#roleName')).to_contain_text(full_name)
        expect(page.locator('#profileNameReminder')).to_be_hidden()
        page.reload()
        expect(page.locator('#workspace')).to_be_visible(timeout=20000)
        expect(page.locator('#roleName')).to_contain_text(full_name)
        page.locator('#editProfileName').click()
        expect(field).to_be_enabled()
        expect(field).to_have_value(full_name)
        expect(page.locator('#profileNameReminder')).to_be_hidden()
        page.locator('#profileNameClose').click()
        print('PASS browser legacy full-name reminder, local validation, own save and persisted Unicode/hyphen name',flush=True)
    finally:
        ctx.close()

def test_registration_name(page,email,password):
    """Invalid names cannot reach Auth, and leaving signup cannot block login."""
    signup_requests=[]
    page.on('request',lambda req:signup_requests.append(1) if '/auth/v1/signup' in req.url else None)
    # Abort any unexpected request so a broken validator cannot create a user.
    page.route('**/auth/v1/signup**',lambda route:route.abort())
    page.locator('#email').fill('full-name-check@example.test')
    page.locator('#emailConfirm').fill('full-name-check@example.test')
    page.locator('#membershipIntent').select_option('new_candidate')
    page.locator('#signupPassword').fill(password)
    page.locator('#signupPasswordConfirm').fill(password)
    field=page.locator('#fullName')
    for invalid in ['Jonas','J. Bandomasis','Jonas B.']:
        field.fill(invalid)
        page.locator('#authSubmit').click()
        expect(page.locator('#notice')).to_contain_text('vardą ir pavardę')
        assert not field.evaluate('(input)=>input.checkValidity()')
        assert not signup_requests, 'Invalid signup name must not reach Auth'
    page.locator('#showLogin').click()
    expect(page.locator('#fullNameField')).to_be_hidden()
    assert field.evaluate('(input)=>input.validationMessage')=='', 'Hidden signup validation must not block login'
    page.locator('#email').fill(email)
    page.locator('#password').fill(password)
    page.locator('#authSubmit').click()
    expect(page.locator('#workspace')).to_be_visible(timeout=20000)
    assert not signup_requests
    page.unroute('**/auth/v1/signup**')
    print('PASS browser signup rejects first name/initials without Auth requests and can return to login',flush=True)

def exercise(user,password):
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(App,directory=os.getcwd()))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_port}/pilot/'
    tomorrow=datetime.now(ZoneInfo('Europe/Vilnius'))+timedelta(days=2)
    date=tomorrow.strftime('%Y-%m-%d')
    sdk=Path(os.environ['GI_TEST_SDK']).read_text()
    try:
        with sync_playwright() as p:
            for name,engine,device,zone in [
                ('desktop',p.chromium,'Desktop Chrome','America/Los_Angeles'),
                ('android',p.chromium,'Pixel 7','Asia/Tokyo'),
                ('iphone',p.webkit,'iPhone 13','Europe/Vilnius')
            ]:
                browser=engine.launch()
                ctx=browser.new_context(**p.devices[device],timezone_id=zone,service_workers='block',locale='lt-LT')
                ctx.route('https://cdn.jsdelivr.net/**',lambda route:route.fulfill(content_type='text/javascript',body=sdk))
                page=ctx.new_page();page.on('dialog',lambda d:d.accept())
                def sign_in():
                    page.goto(base)
                    page.locator('#email').fill(user);page.locator('#password').fill(password)
                    page.locator('#authSubmit').click()
                    expect(page.locator('#tasksHeading')).to_be_visible()
                sign_in()
                if name=='desktop':
                    test_profile_name(browser,p.devices[device],sdk,base,user,password)
                    test_time_report(page)
                title='Naršyklės terminas '+name
                page.get_by_text('Sukurti naują užduotį',exact=True).click()
                form=page.locator('#proposalForm')
                form.locator('[name=title]').fill(title)
                form.locator('[name=details]').fill('Demonstracinė užduoties termino patikra.')
                form.locator('[name=due]').fill(date+'T09:05')
                form.locator('button').click()
                card=page.locator('article.task').filter(has=page.get_by_role('heading',name=title,exact=True))
                expect(card).to_contain_text('09:05')
                # The coordinator's secondary actions are intentionally collapsed on mobile.
                management=card.locator('details[data-ui-key^="manage-"]')
                if management.count() and not management.is_visible():
                    raise AssertionError('Task management toggle must be visible')
                if management.count() and not management.evaluate('(element) => element.open'):
                    management.locator(':scope > summary').click()
                card.get_by_text('Keisti terminą',exact=True).click()
                field=card.get_by_label('Užduoties terminas')
                expect(field).to_have_value(date+'T09:05')
                field.fill(date+'T18:45')
                # Re-fetch with a focused date input, as happens after a mobile sync.
                # The field, draft date and viewport must not jump or lose focus.
                before=field.evaluate("""el => {
                    el.focus({preventScroll:true});
                    return {scroll:scrollY,top:el.getBoundingClientRect().top};
                }""")
                page.evaluate("""() => {
                    window.__giOldTaskCard=document.querySelector('#taskList article.task');
                    document.querySelector('#refresh').click();
                }""")
                page.wait_for_function(
                    "() => window.__giOldTaskCard !== document.querySelector('#taskList article.task')",
                    timeout=20000)
                expect(field).to_have_value(date+'T18:45')
                expect(field).to_be_focused()
                after=field.evaluate(
                    "el => ({scroll:scrollY,top:el.getBoundingClientRect().top})")
                assert abs(after['top']-before['top'])<18, (
                    'Focus/viewport jumped during refresh '+name+': '+str((before,after)))
                deadline_requests=[]
                page.on('request',lambda req: deadline_requests.append(1) if '/rpc/gi_change_task_due' in req.url else None)
                save=card.get_by_role('button',name='Išsaugoti terminą')
                save.evaluate('(button)=>{button.click();button.click()}')
                expect(card).to_contain_text('18:45')
                assert len(deadline_requests)==1
                # A fresh context enforces a new password login and a DB reread.
                ctx.close()
                ctx=browser.new_context(**p.devices[device],timezone_id=zone,service_workers='block',locale='lt-LT')
                ctx.route('https://cdn.jsdelivr.net/**',lambda route:route.fulfill(content_type='text/javascript',body=sdk))
                page=ctx.new_page();page.on('dialog',lambda d:d.accept())
                sign_in()
                card=page.locator('article.task').filter(has=page.get_by_role('heading',name=title,exact=True))
                expect(card).to_contain_text('18:45')
                # The coordinator's secondary actions are intentionally collapsed on mobile.
                management=card.locator('details[data-ui-key^="manage-"]')
                if management.count() and not management.is_visible():
                    raise AssertionError('Task management toggle must be visible')
                if management.count() and not management.evaluate('(element) => element.open'):
                    management.locator(':scope > summary').click()
                card.get_by_text('Keisti terminą',exact=True).click()
                due_button=card.get_by_role('button',name='Išsaugoti terminą')
                field=card.get_by_label('Užduoties terminas')
                field.fill('')
                due_button.click()
                expect(page.locator('#actionToast')).to_contain_text('Pasirinkite datą')
                field.fill(date+'T19:30')
                page.route('**/rpc/gi_change_task_due',lambda route:route.abort())
                due_button.click()
                expect(page.locator('#actionToast')).to_contain_text('Nepavyko')
                expect(field).to_have_value(date+'T19:30')
                page.unroute('**/rpc/gi_change_task_due')
                card.get_by_role('button',name='Pašalinti terminą').click()
                page.locator('#decisionSubmit').click()
                expect(card.get_by_text('Nustatyti terminą',exact=True)).to_be_visible()
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Horizontal overflow '+name
                print('PASS browser '+name+' create, edit, fresh login, validation, network failure and clear',flush=True)
                # v25: a proposed task can be assigned directly from the card without publishing first.
                expect(page.locator('#appVersion')).to_have_text('v'+__import__('json').loads(__import__('pathlib').Path('package.json').read_text())['version'])
                proposal_title='Tiesioginis paskyrimas '+name
                create=page.locator('#proposalForm')
                if not create.is_visible():
                    page.get_by_text('Sukurti naują užduotį',exact=True).click()
                create.locator('[name=title]').fill(proposal_title)
                create.locator('[name=details]').fill('Sintetinė tiesioginio paskyrimo patikra. '*5+'Aprašymo pabaiga.')
                create.locator('[name=destination]').select_option('proposed')
                create.locator('button[type=submit]').click()
                direct=page.locator('#taskList article.task').filter(has=page.get_by_role('heading',name=proposal_title,exact=True))
                description=direct.locator('.task-description-toggle')
                expect(description.locator('.description-full')).to_be_hidden()
                description.locator('summary').click()
                expect(description.locator('.description-full')).to_be_visible()
                expect(description.locator('.description-full')).to_contain_text('Aprašymo pabaiga.')
                description.locator('summary').click()
                expect(description.locator('.description-full')).to_be_hidden()
                expect(direct.locator('[data-assign-self]')).to_be_visible()
                expect(direct.locator('summary[aria-label="Priskirti savanoriui"]')).to_be_visible()
                direct.locator('[data-assign-self]').click()
                expect(direct).to_contain_text('Paskirta man')
                owner=page.locator('#taskQuickOwner')
                owner.select_option('unassigned')
                expect(direct).to_have_count(0)
                expect(page.locator('#taskStatusFilter')).to_have_value('unassigned')
                page.locator('#taskClearOwner').click()
                expect(direct).to_be_visible()
                page.locator('#ownerLookup summary').click()
                page.locator('#ownerLookupName').fill('other-staff')
                page.locator('#ownerLookupResults').get_by_role('button',name='QA other-staff',exact=True).click()
                expect(direct).to_have_count(0)
                expect(owner.locator('option:checked')).to_have_text('QA other-staff')
                page.locator('#taskClearOwner').click()
                expect(direct).to_be_visible()
                if name=='android':
                    owner.select_option('mine')
                    expect(page.locator('[data-task-view="mine"]')).to_have_attribute('aria-pressed','true')
                    page.locator('[data-nav="team"]').click()
                    page.locator('#memberSearch').fill('other-staff')
                    page.locator('#memberSearchForm button[type=submit]').click()
                    member=page.locator('#pendingMembers article').filter(has_text='QA other-staff').get_by_role('button',name='Darbai ir terminai ↗')
                    member.click()
                    page.locator('#returnToMember').click()
                    expect(page.locator('#teamSection')).to_be_visible()
                    expect(page.locator('#memberSearch')).to_have_value('other-staff')
                    expect(member).to_be_focused()
                    page.locator('#clearMemberSearch').click()
                    page.locator('[data-nav="tasks"]').click()
                    expect(owner).to_have_value('mine')
                    page.locator('#taskClearOwner').click()
                    # The old card stays visible while chooseTaskOwner awaits the
                    # preceding team refresh. Wait for the new render before
                    # opening its menu or measuring mobile action geometry.
                    expect(page.locator('[data-task-view="all"]')).to_have_attribute('aria-pressed','true')
                    expect(direct).to_be_visible()
                expect(direct.locator('[data-assign-self]')).to_have_count(0)
                expect(direct.locator('[data-step="accept"]')).to_be_visible()
                expect(direct.locator('[data-time-for-task]')).to_be_visible()
                expect(direct.locator('[data-step="decline"]')).to_be_hidden()
                expect(direct.locator('.task-overflow > summary')).to_be_visible()
                direct.locator('.task-overflow > summary').click()
                expect(direct.locator('[data-step="decline"]')).to_be_visible()
                direct.locator('.task-overflow > summary').click()
                expect(direct.locator('[data-step="decline"]')).to_be_hidden()
                if name!='desktop':
                    a=direct.locator('[data-step="accept"]').bounding_box()
                    b=direct.locator('[data-time-for-task]').bounding_box()
                    assert abs(a['y']-b['y'])<3, 'Primary actions must fit one mobile row'
                print('PASS browser '+name+' visible version and direct proposed assignment',flush=True)
                if name=='desktop':
                    # A staff member can record own task time directly in its card.
                    direct.locator('h3 a').click()
                    thread=page.locator('#threadDialog')
                    expect(thread.locator('[data-time-summary]')).to_contain_text('Iš viso')
                    thread.get_by_text('Pridėti darbo laiką',exact=True).click()
                    time=thread.locator('form[data-thread-time]')
                    time.locator('[name=hours]').fill('0')
                    time.locator('[name=minutes]').fill('17')
                    time.locator('[name=note]').fill('Sintetinė laiko kortelės patikra.')
                    thread.locator('textarea[name=body]').fill('Nepaskelbtas papildymas')
                    time.get_by_role('button',name='Įrašyti laiką').click()
                    expect(thread.locator('#threadStatus')).to_contain_text('Laikas pateiktas')
                    expect(thread.locator('[data-time-summary]')).to_contain_text('17 min.')
                    expect(thread.locator('textarea[name=body]')).to_have_value('Nepaskelbtas papildymas')
                    thread.locator('textarea[name=body]').fill('')
                    thread.get_by_role('button',name='Uždaryti').click()
                    # Archive via the compact X, verify disappearance, restore
                    # through the archive, and confirm historical time is intact.
                    direct.locator('[data-lifecycle="archive"]').click()
                    page.locator('#decisionSubmit').click()
                    expect(direct).to_have_count(0)
                    page.locator('#taskArchiveView').click()
                    expect(direct).to_be_visible()
                    expect(direct).to_contain_text('Archyvuota')
                    expect(direct.locator('[data-time-for-task]')).to_have_count(0)
                    direct.locator('h3 a').click()
                    expect(thread.locator('[data-time-summary]')).to_contain_text('17 min.')
                    expect(thread.locator('form[data-thread-time]')).to_have_count(0)
                    thread.get_by_role('button',name='Uždaryti').click()
                    direct.locator('.task-overflow > summary').click()
                    direct.locator('[data-lifecycle="restore"]').click()
                    page.locator('#decisionSubmit').click()
                    expect(direct).to_have_count(0)
                    page.locator('#taskArchiveView').click()
                    expect(direct).to_be_visible()
                    expect(direct.locator('[data-time-for-task]')).to_be_visible()
                    # Batch selection only affects explicitly checked cards.
                    page.locator('#taskBulkToggle').click()
                    direct.locator('[data-select-task]').check()
                    expect(page.locator('#taskBulkArchive')).to_contain_text('(1)')
                    page.locator('#taskBulkArchive').click()
                    page.locator('#decisionSubmit').click()
                    expect(direct).to_have_count(0)
                    page.locator('#taskArchiveView').click()
                    expect(direct).to_be_visible()
                    direct.locator('.task-overflow > summary').click()
                    direct.locator('[data-lifecycle="restore"]').click()
                    page.locator('#decisionSubmit').click()
                    expect(direct).to_have_count(0)
                    page.locator('#taskArchiveView').click()
                    expect(direct).to_be_visible()
                    direct.locator('.task-overflow > summary').click()
                    direct.locator('[data-lifecycle="cancel"]').click()
                    page.locator('#decisionInput').fill('Baigta sintetinė atšaukimo patikra')
                    page.locator('#decisionSubmit').click()
                    expect(direct).to_have_count(0)
                    page.locator('#taskFilterPanel > summary').click()
                    page.locator('#taskStatusFilter').select_option('cancelled')
                    page.locator('#taskSearchForm button[type=submit]').click()
                    expect(direct).to_be_visible()
                    expect(direct).to_contain_text('Atšaukta')
                    expect(direct.locator('[data-time-for-task]')).to_have_count(0)
                    page.locator('#taskQuickViews [data-task-view=all]').click()
                    expect(direct).to_have_count(0)
                    print('PASS browser archive, restore, selection, cancellation and historical time',flush=True)
                    test_forms(page)
                    test_map_workspace(page,name)
                    page.route('**/rest/v1/gi_profiles?**',lambda route:route.fulfill(status=401,
                        content_type='application/json',body='{"message":"JWT expired"}'))
                    page.locator('[data-nav=tasks]').click()
                    page.locator('#refresh').click()
                    expect(page.locator('#notice')).to_contain_text('Prisijungimo laikas baigėsi')
                    expect(page.locator('#workspace')).to_be_hidden()
                    page.unroute('**/rest/v1/gi_profiles?**')
                    ctx.clear_cookies()
                    page.evaluate('localStorage.clear()')
                    page.goto(base)
                    page.locator('#showSignup').click()
                    field=page.locator('#email')
                    field.fill('neteisingas-adresas')
                    assert not field.evaluate('(field)=>field.checkValidity()')
                    test_registration_name(page,user,password)
                    print('PASS J double click, invalid date/email, disconnected API, simulated expired session and role denials')
                else:
                    test_phone_permits(page)
                    test_map_workspace(page,name)
                browser.close()
    finally:
        server.shutdown()

def test_phone_permits(page):
    import re
    from urllib.parse import parse_qs, urlsplit

    gis=re.compile(r'^https://(?:tile\.openstreetmap\.org|www\.geoportal\.lt|services6\.arcgis\.com|osp-sdg\.stat\.gov\.lt|services\.stvk\.lt)/')
    layer='/lkmp_data/FeatureServer/0'
    admin_layers={
        '/vtpsi_vmt_valst_reiksmes_miskai/MapServer/1/query':[
            {'murp_pav':'Ukmergės','murp_kod':'58'}],
        '/vtpsi_vmt_valst_reiksmes_miskai/MapServer/2/query':[
            {'pavadinimas':'Pašilės','gir_kod':'3','murp_kod':'58'}],
    }
    protected_layers={
        '/vstt_stvk/MapServer/6/query':[
            {'pavadinimas':'Sintetinis botaninis draustinis'}],
        '/am_bigis_spalvotas/MapServer/2/query':[
            {'BIGISDBAnketos.BuveinesTipas':'9010'}],
    }
    wfs_layers={
        'savivaldybiu_draustiniai':[
            {'id':'0210200009001','pavadinimas':'Sintetinis savivaldybės draustinis','gkodas':'nd2','reiksme':2}],
        'kpfz_draustiniai':[
            {'id':'0210700009002','pavadinimas':'Sintetinis parko draustinis','gkodas':'nz5','reiksme':3}],
        'kpfz_rezervatai':[
            {'id':'0110000009003','pavadinimas':'Sintetinis parko rezervatas','gkodas':'nz4','reiksme':2}],
    }
    habitats=[{'type':'Feature','geometry':None,'properties':{
        'Pavadinimas (užpildomas automatiškai)':'Registruota sintetinė buveinė',
        'Rūšis':'NULL','Steigimo tikslas':'Išsaugoti gerą būklę'}}]
    long_type='SintetinisDokumentoTipas'*3
    rows=[
        dict(id='QA-PERMIT-A',kirtimo_rusis='Plynasis',issue_stamp=1583101800000,
             galioja_nuo='2020-04-05',galioja_iki='2021-04-05',leid_busena='Išduotas',
             tipas=long_type,kertamas_plotas=1.25,nuosavybes_forma='Privati'),
        dict(id='QA-PERMIT-B',kirtimo_rusis='Atrankinis',galioja_nuo='2020-06-07',
             galioja_iki='2021-06-07',leid_busena='Užregistruotas',tipas='Pranešimas',
             kertamas_plotas=0.5,nuosavybes_forma='Privati'),
    ]

    def mock_gis(route):
        url=urlsplit(route.request.url)
        headers={'access-control-allow-origin':'*'}
        if url.hostname=='tile.openstreetmap.org':
            route.fulfill(headers=headers,content_type='image/svg+xml',
                          body='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>')
            return
        payload={'features':[]}
        if url.hostname in ('www.geoportal.lt','osp-sdg.stat.gov.lt'):
            if url.path.endswith('/vstt_stk'):
                feature_type=parse_qs(url.query).get('typeName',[''])[0]
                payload={'type':'FeatureCollection','features':[
                    {'type':'Feature','geometry':None,'properties':row}
                    for row in wfs_layers.get(feature_type,[])]}
            else:
                for path,attributes in {**admin_layers,**protected_layers}.items():
                    if url.path.endswith(path):
                        payload={'features':[{'attributes':row} for row in attributes]}
                        break
        elif url.hostname=='services.stvk.lt':
            assert parse_qs(url.query)['QUERY_LAYERS']==['eb_buveines']
            payload={'type':'FeatureCollection','features':habitats}
        elif url.hostname=='services6.arcgis.com':
            if url.path.endswith(layer):
                payload={'fields':[{'name':'galioja_nuo','alias':'Galioja nuo'},
                                   {'name':'issue_stamp','alias':'Leidimo išdavimo data'}]}
            elif url.path.endswith(layer+'/query'):
                fields=parse_qs(url.query)['outFields'][0].split(',')
                payload={'features':[{'attributes':{k:row[k] for k in fields if k in row}} for row in rows]}
        route.fulfill(headers=headers,json=payload)

    page.route(gis,mock_gis)
    assert page.evaluate('innerWidth <= 540')
    open_incident_editor(page)
    page.locator('#incidentMapOpen').click()
    map_area=page.locator('#incidentMap')
    map_area.press('Enter')
    expect(page.locator('#incidentCoords')).to_have_value('')
    expect(page.locator('#mapPin')).to_be_hidden()
    expect(page.locator('#mapInspectPin')).to_be_visible()
    main=page.locator('#forestMainDetails')
    compact_admin=page.locator('#forestCompactAdmin')
    expect(compact_admin).to_be_visible()
    expect(compact_admin).to_have_text('Ukmergės RP, Pašilės girininkija')
    assert not main.evaluate('element=>element.open'), 'Administrative area must appear in the collapsed card'
    assert compact_admin.evaluate('''element => {
        const range=document.createRange(); range.selectNodeContents(element);
        return range.getClientRects().length===1 && element.scrollWidth<=element.clientWidth+1;
    }'''), 'Short RP and forestry district must fit on one phone line'

    toggle=page.locator('#mapSheetToggle')
    expect(toggle).to_contain_text('Slėpti skydelį')
    assert toggle.evaluate('element=>element.getBoundingClientRect().height>=44')
    assert page.locator('#mapSheetToggleText').evaluate('''element => {
        const rect=element.getBoundingClientRect(); return rect.width>=80 && rect.height>=12;
    }'''), 'Map panel toggle must have a readable visible label'
    toggle.click()
    expect(page.locator('#mapControlsContent')).to_be_hidden()
    expect(toggle).to_have_attribute('aria-expanded','false')
    expect(toggle).to_contain_text('Rodyti skydelį')
    toggle.click()
    expect(page.locator('#mapControlsContent')).to_be_visible()
    expect(toggle).to_have_attribute('aria-expanded','true')
    expect(compact_admin).to_have_text('Ukmergės RP, Pašilės girininkija')

    protection=page.locator('#forestProtectionDetails')
    protection_summary=protection.locator(':scope > summary')
    protection_preview=protection_summary.locator('#forestProtectionPreview')
    expect(protection_preview).to_be_visible()
    expect(protection_preview).to_contain_text('EB')
    expect(protection_preview).to_contain_text(re.compile('draustin',re.IGNORECASE))
    expect(protection_preview).to_contain_text('STVK buveinės')
    protection_summary.click()
    expect(protection_preview).to_be_hidden()
    expect(protection.locator('#forestProtectionList')).to_contain_text('Sintetinis botaninis draustinis')
    expect(protection.locator('#forestProtectionList')).to_contain_text('Vakarų taiga')
    for protected_name in ['Sintetinis savivaldybės draustinis','Sintetinis parko draustinis',
                           'Sintetinis parko rezervatas','Registruota sintetinė buveinė']:
        expect(protection.locator('#forestProtectionList')).to_contain_text(protected_name)
    registered=protection.locator('.forest-protection-line').filter(has_text='Registruota sintetinė buveinė')
    inventoried=protection.locator('.forest-protection-line').filter(has_text='Vakarų taiga')
    expect(registered.locator('strong')).to_have_text('STVK buveinė')
    expect(registered).to_contain_text('Tikslas: Išsaugoti gerą būklę')
    expect(registered).not_to_contain_text('NULL')
    expect(inventoried.locator('strong')).to_have_text('Inventorizuota EB buveinė')
    protection_summary.click()
    expect(protection_preview).to_be_visible()
    details=page.locator('#forestPermitDetails')
    summary=details.locator('summary')
    entries=details.locator('.forest-permit-entry')
    expect(details).to_be_hidden()
    page.locator('#mapPermitFilter').select_option('all')
    expect(details).to_be_visible()
    summary.click()
    expect(entries).to_have_count(2)
    summary.click()
    expect(entries.first).to_be_hidden()
    expect(details.locator('#forestPermitPreview')).to_have_text(
        'Plynasis · 1.25 ha · Išduota 2020-03-02 | Atrankinis · 0.5 ha · Išdavimo data nenurodyta')
    summary.click()
    for entry,labels,values in [
        (entries.first,['Nr.','Kirtimo rūšis','Išduotas','Galioja nuo','Galioja iki','Būsena','Dokumento tipas','Kertamas plotas'],
         ['QA-PERMIT-A','Plynasis','2020-03-02','2020-04-05','2021-04-05','Išduotas',long_type,'1.25 ha']),
        (entries.last,['Nr.','Kirtimo rūšis','Galioja nuo','Galioja iki','Būsena','Dokumento tipas','Kertamas plotas'],
         ['QA-PERMIT-B','Atrankinis','2020-06-07','2021-06-07','Užregistruotas','Pranešimas','0.5 ha']),
    ]:
        expect(entry).to_be_visible()
        expect(entry.locator('dt')).to_have_text(labels)
        expect(entry.locator('dd')).to_have_text(values)
        assert entry.locator('dl').evaluate('''dl => {
            const s=getComputedStyle(dl), dt=dl.querySelector('dt'), dd=dl.querySelector('dd');
            return parseFloat(s.fontSize)>=12 && parseFloat(s.rowGap)<=3 &&
                Math.abs(dt.getBoundingClientRect().top-dd.getBoundingClientRect().top)<1 &&
                [...dl.children].every(cell=>cell.scrollWidth<=cell.clientWidth+1) &&
                dl.scrollWidth<=dl.clientWidth+1;
        }'''), 'Phone permit facts must fit in compact, readable rows without clipping'
    main.locator(':scope > summary').click()
    expect(page.locator('#forestInfoState')).to_be_visible()
    expect(page.locator('#forestInfoState')).to_have_text('Privatus')
    region=main.locator('#forestInfoRegion')
    district=main.locator('#forestInfoDistrict')
    expect(region).to_be_visible()
    expect(region).to_have_text('Ukmergės RP')
    expect(district).to_be_visible()
    expect(district).to_have_text('Pašilės girininkija')
    assert main.locator('#forestAdminLine').evaluate('''element => {
        const region=element.querySelector('#forestInfoRegion').getBoundingClientRect();
        const district=element.querySelector('#forestInfoDistrict').getBoundingClientRect();
        return Math.abs(region.top-district.top)<2 &&
            district.right<=element.getBoundingClientRect().right+1 &&
            element.scrollWidth<=element.clientWidth+1;
    }'''), 'Expanded RP and forestry district must share one unclipped phone line'
    assert main.evaluate('''element => {
        const age=element.querySelector('#forestInfoAge').getBoundingClientRect();
        const parcel=element.querySelector('#forestInfoParcel').getBoundingClientRect();
        const admin=element.querySelector('#forestAdminLine').getBoundingClientRect();
        const rowGap=parcel.top-age.bottom, adminGap=admin.top-parcel.bottom;
        return rowGap>=0 && adminGap>=0 && adminGap<=4 && Math.abs(adminGap-rowGap)<=2;
    }'''), 'Parcel and administration must keep the same compact row spacing'
    contacts=page.locator('#forestRegionContacts')
    contact_list=contacts.locator('#forestRegionContactList')
    expect(contacts).to_be_visible()
    expect(contact_list).to_contain_text('Pad. vad.')
    expect(contact_list).to_contain_text('Virginijus Šalčiūnas')
    expect(contact_list.locator('a[href="tel:+37068681083"]')).to_be_visible()
    assert contact_list.locator('.forest-region-contact').evaluate('''element => {
        const name=element.querySelector('.forest-contact-name').getBoundingClientRect();
        const phone=element.querySelector('a').getBoundingClientRect();
        const row=element.getBoundingClientRect();
        return Math.abs(name.top+name.height/2-phone.top-phone.height/2)<2 &&
            name.left>=row.left-1 && phone.right<=row.right+1 &&
            element.scrollWidth<=element.clientWidth+1;
    }'''), 'Regional head and phone must fit together on one unclipped phone line'
    sources=page.locator('#forestInfoDetails')
    expect(sources).to_have_count(1)
    expect(page.locator('.map-source')).to_have_count(0)
    expect(page.locator('#mapOverlayCredit')).to_have_count(1)
    expect(sources.locator('#mapOverlayCredit')).to_have_count(1)
    assert not sources.evaluate('element=>element.open'), 'Source details must stay discreet until opened'
    assert sources.evaluate('''element => {
        const card=element.closest('#forestInfoCard');
        return card && !document.querySelector('#incidentMap').contains(element) &&
            element.getBoundingClientRect().top>=card.querySelector('.forest-coords').getBoundingClientRect().bottom-1;
    }'''), 'The single source disclosure must sit below the information cards, outside the map image'
    sources.locator(':scope > summary').click()
    expect(sources).to_contain_text('VMT administracinių teritorijų ribos')
    expect(sources).to_contain_text('STVK registruotų buveinių')
    source=sources.locator('a[href="https://vmu.lt/kontaktai/"]')
    expect(source).to_be_visible()
    expect(source).to_have_attribute('rel',re.compile(r'\bnoopener\b'))
    expect(source).to_have_attribute('rel',re.compile(r'\bnoreferrer\b'))
    sources.locator(':scope > summary').click()

    # Inspect a different point through the map's documented keyboard controls.
    # An empty boundary response must clear the old leader and phone, while
    # leaving the incident's unsent draft point unchanged.
    previous_info=page.locator('#forestInfoCoords').inner_text()
    draft_point=page.locator('#incidentCoords').input_value()
    habitats.clear()
    rows.clear()
    for dataset in (admin_layers,protected_layers,wfs_layers):
        for path in dataset:
            dataset[path]=[]
    page.locator('#mapInspect').click()
    map_area.press('ArrowRight')
    map_area.press('Enter')
    expect(page.locator('#forestInfoCoords')).not_to_have_text(previous_info)
    expect(page.locator('#incidentCoords')).to_have_value(draft_point)
    expect(region).to_contain_text(re.compile('nenustatyta',re.IGNORECASE))
    expect(district).to_contain_text(re.compile('nenustatyta',re.IGNORECASE))
    expect(compact_admin).not_to_contain_text('Ukmergės')
    expect(compact_admin).not_to_contain_text('Pašilės')
    expect(contacts).to_be_hidden()
    expect(contact_list).to_be_empty()
    expect(page.locator('#forestInfoCard a[href="tel:+37068681083"]')).to_have_count(0)
    expect(protection).to_be_hidden()
    expect(details).to_be_hidden()
    expect(page.locator('#forestHabitatSourceStatus')).to_have_text('Šiame taške registruotų buveinių nerasta.')
    page.unroute(gis,mock_gis)
    print('PASS phone compact VMU/contact lines, full forestry name, even row spacing, single source disclosure, protection summary, labeled panel toggle and stale contact clearing',flush=True)


def test_map_workspace(page,device):
    import re
    gis=re.compile(r'^https://(?:tile\.openstreetmap\.org|www\.geoportal\.lt|services6\.arcgis\.com|osp-sdg\.stat\.gov\.lt|services\.stvk\.lt)/')
    def mock_gis(route):
        headers={'access-control-allow-origin':'*'}
        if '/export?' in route.request.url or 'tile.openstreetmap.org/' in route.request.url:
            route.fulfill(headers=headers,content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>')
        else:
            route.fulfill(headers=headers,json={'fields':[],'features':[],'type':'FeatureCollection'})
    page.route(gis,mock_gis)
    open_incident_editor(page)
    if page.locator('#incidentMapPanel').is_visible():
        page.locator('#mapDone').click()
    draft_description='Nesiųstas įvykio juodraštis '+device
    page.locator('#incidentDescription').fill(draft_description)
    if not page.locator('#incidentPointsDetails').evaluate('element=>element.open'):
        page.locator('#incidentPointsDetails > summary').click()
    manual=page.locator('#incidentPointsDetails .manual-coordinates')
    if not manual.evaluate('element=>element.open'):
        manual.locator(':scope > summary').click()
    page.locator('#incidentCoords').fill('55.123456, 24.654321')
    page.locator('#incidentCoords').press('Tab')
    original_point=page.locator('#incidentCoords').input_value()

    # A previous incident may use orthophoto. Closing it clears image readiness;
    # the independent map must still accept its very first information click.
    page.locator('#incidentMapOpen').click()
    if page.locator('#mapBasemap').get_attribute('aria-pressed')!='true':
        page.locator('#mapBasemap').click()
    page.locator('#mapOrthoPeriod').select_option('2021-2023')
    page.locator('#mapDone').click()

    page.locator('[data-nav=map]').click()
    expect(page.locator('#mapWorkspaceHost #incidentMapPanel')).to_be_visible()
    expect(page.locator('#incidentMapPanel')).to_have_count(1)
    expect(page.locator('#mapInspect')).to_have_attribute('aria-pressed','true')
    expect(page.locator('#mapBasemap')).to_have_attribute('aria-pressed','false')
    expect(page.locator('#mapOrthoPeriod')).to_have_value('recent')
    expect(page.locator('#incidentCoords')).to_have_value('')
    map_area=page.locator('#incidentMap')
    map_area.press('Enter')
    expect(page.locator('#mapInspectPin')).to_be_visible()
    expect(page.locator('#mapPin')).to_be_hidden()
    page.locator('#mapPointMode').click()
    map_area.press('Enter')
    map_area.press('ArrowRight')
    map_area.press('Enter')
    expect(page.locator('#incidentPointList .point-row')).to_have_count(2)
    assert not page.locator('#incidentPointsDetails').evaluate('element=>element.open')
    assert page.locator('#mapPointsHost').evaluate('element=>Boolean(document.querySelector("#forestInfoInside").compareDocumentPosition(element)&Node.DOCUMENT_POSITION_FOLLOWING)')
    selected_points=page.locator('#incidentPointList .point-row > span').all_text_contents()
    # Actual standalone Map tab: a good first fix must not end the walking watch.
    from map_walk import exercise_live_marker
    exercise_live_marker(page,selected_points)
    page.locator('#mapFullscreen').click()
    expect(page.locator('#incidentMapPanel')).to_have_class('map-fullscreen')
    assert not page.locator('#incidentPointsDetails').evaluate('element=>element.open'), 'Fullscreen must not expand the coordinate list'
    page.locator('#mapDone').click()
    expect(page.locator('#incidentMapPanel')).not_to_have_class('map-fullscreen')
    expect(page.locator('#mapTaskPanel')).to_be_visible()
    form=page.locator('#mapTaskForm')
    expect(form).to_be_visible()
    expect(page.locator('#mapTaskTitle')).to_have_value('Apžiūrėti mišką')
    title='Žemėlapio apžiūra '+device
    page.locator('#mapTaskTitle').fill(title)
    page.locator('#mapTaskDetails').fill('Patikrinti pasirinktus du sintetinius miško taškus.')
    page.locator('#mapTaskDestination').select_option('pool')

    # Map planning must not overwrite an existing incident form and must survive
    # an ordinary workspace refresh before the user submits it.
    open_incident_editor(page)
    assert page.evaluate('window.__walk.stops.length===2')
    expect(page.locator('#incidentCoords')).to_have_value(original_point)
    expect(page.locator('#incidentDescription')).to_have_value(draft_description)
    expect(page.locator('#incidentForm #incidentMapPanel')).to_have_count(1)
    expect(page.locator('#mapBasemap')).to_have_attribute('aria-pressed','true')
    expect(page.locator('#mapOrthoPeriod')).to_have_value('2021-2023')
    page.locator('[data-nav=map]').click()
    expect(page.locator('#incidentPointList .point-row > span')).to_have_text(selected_points)
    if not form.is_visible():
        page.locator('#mapDone').click()
    expect(page.locator('#mapTaskTitle')).to_have_value(title)
    page.evaluate('''() => {
        window.__giMapRefreshCard=document.querySelector('#taskList article.task');
        document.querySelector('#refresh').click();
    }''')
    page.wait_for_function("() => window.__giMapRefreshCard !== document.querySelector('#taskList article.task')",timeout=20000)
    expect(page.locator('#mapWorkspaceHost #incidentMapPanel')).to_be_visible()
    expect(page.locator('#incidentPointList .point-row > span')).to_have_text(selected_points)
    expect(page.locator('#mapTaskTitle')).to_have_value(title)

    calls=[]
    def track_request(request):
        if '/rpc/gi_create_map_task' in request.url:
            calls.append(request)
    page.on('request',track_request)
    with page.expect_response(re.compile(r'/rpc/gi_create_map_task$')) as response:
        page.locator('#mapTaskSubmit').evaluate('(button)=>{button.click();button.click();}')
    assert response.value.ok, response.value.text()
    page.remove_listener('request',track_request)
    assert len(calls)==1, 'A double click must create just one map task request'
    expect(page.locator('#mapTaskResult')).to_contain_text('Apžiūros užduotis sukurta.')
    expect(page.locator('#mapSection')).to_be_visible()
    expect(page.locator('#mapWorkspaceHost #incidentMapPanel')).to_be_visible()
    expect(page.locator('#incidentPointList .point-row')).to_have_count(0)
    expect(page.locator('#mapTaskTitle')).to_have_value('Apžiūrėti mišką')
    # Follow the success link, then the task's related incident, where saved
    # coordinates live. The viewer must give the shared map panel back on close.
    result_link=page.locator('#mapTaskResult').get_by_role('link',name='Atverti užduotį',exact=True)
    expect(result_link).to_have_count(1)
    result_link.click()
    thread=page.locator('#threadDialog')
    expect(thread.locator('#threadTitle')).to_have_text(title)
    thread.get_by_role('link',name='Susietas įvykis ↗',exact=True).click()
    expect(thread.locator('#threadName')).to_have_text('Atvejo kortelė')
    expect(thread.locator('#threadTitle')).to_have_text('Kita')
    expect(thread.locator('.task-description')).to_contain_text(title)
    thread.get_by_role('button',name='Atverti žemėlapį').click()
    expect(page.locator('#savedMapDialog')).to_be_visible()
    expect(page.locator('#savedMapPoint option')).to_have_count(2)
    expect(page.locator('#savedMapPoint option')).to_have_text(selected_points)
    expect(page.locator('#incidentMapPanel')).to_have_count(1)
    page.locator('#savedMapClose').click()
    expect(page.locator('#savedMapDialog')).to_be_hidden()
    thread.get_by_role('button',name='Uždaryti',exact=True).click()
    expect(thread).to_be_hidden()
    expect(page.locator('#mapWorkspaceHost #incidentMapPanel')).to_be_visible()
    expect(page.locator('#incidentPointList .point-row')).to_have_count(0)
    open_incident_editor(page)
    expect(page.locator('#incidentCoords')).to_have_value(original_point)
    expect(page.locator('#incidentDescription')).to_have_value(draft_description)
    # End with the unsent form blank, through the actual existing clear action.
    reset=page.locator('#incidentClear')
    if not reset.is_visible():
        page.locator('#incidentForm .incident-advanced > summary').click()
    reset.click()
    expect(page.locator('#incidentCoords')).to_have_value('')
    expect(page.locator('#incidentDescription')).to_have_value('')
    expect(page.locator('#incidentMapPanel')).to_be_hidden()
    page.unroute(gis,mock_gis)
    print('PASS standalone map '+device+' information, independent draft, refresh, real task, persisted points and incident restoration',flush=True)


def test_forms(page):
    import base64
    import io
    import zipfile
    from xml.etree import ElementTree
    expect(page.locator('#documentsNav')).to_be_visible()
    page.get_by_text('Atsarginis rankinis užduočių importas',exact=True).click()
    page.locator('#batchJson').fill('Palyginti išvykos schemas – sutikrinti žemėlapį')
    page.locator('#batchPreview').click()
    expect(page.locator('#batchReview')).to_contain_text('Palyginti išvykos schemas')
    expect(page.locator('#batchImport')).to_be_enabled()
    for attempt in range(2):
        if attempt:
            page.locator('#batchJson').fill('Palyginti išvykos schemas – sutikrinti žemėlapį')
            page.locator('#batchPreview').click()
        page.locator('#batchImport').click()
        expect(page.locator('#notice')).to_contain_text('Užduotys jau yra fonde.')
        expect(page.locator('#taskList h3').filter(has_text='Palyginti išvykos schemas')).to_have_count(1)
    open_incident_editor(page)
    page.locator('#incidentDescription').fill('Naršyklės demonstracinė patikra')
    # Simulated public test point, improving GPS accuracy, then explicit selection.
    page.evaluate("""() => {
      Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
        watchPosition: success=>{success({coords:{latitude:54.1,longitude:25.1,accuracy:57}});
          setTimeout(()=>success({coords:{latitude:54.123456,longitude:25.123456,accuracy:7}}),50);return 1;},
        clearWatch: ()=>{}
      }})
    }""")
    page.locator('#incidentGps').click()
    expect(page.locator('#incidentGpsStatus')).to_contain_text('±7 m')
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    expect(page.locator('#incidentUseGps')).to_have_count(0)
    page.route('https://tile.openstreetmap.org/**',lambda route:route.fulfill(status=200,content_type='image/png',
        body=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=')))
    page.locator('#incidentMapOpen').click()
    expect(page.locator('#incidentMap')).to_be_visible()
    expect(page.locator('#incidentMapOpen')).to_be_hidden()
    expect(page.locator('#mapGpsDot')).to_be_visible()
    expect(page.locator('#mapGpsCircle')).to_be_visible()
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    expect(page.locator('#mapPin')).to_be_visible()
    page.locator('#incidentMap').scroll_into_view_if_needed()
    bounds=page.locator('#incidentMap').bounding_box()
    x=bounds['x']+bounds['width']/2; y=bounds['y']+bounds['height']/2
    page.mouse.move(x,y); page.mouse.down(); page.mouse.move(x+40,y+25,steps=5)
    offset=page.locator('#mapScene').evaluate("""e=>{
      const m=new DOMMatrixReadOnly(getComputedStyle(e).transform);
      return [m.m41,m.m42];
    }""")
    assert abs(offset[0]-40)<2 and abs(offset[1]-25)<2, f'Map must move during drag: {offset}'
    page.mouse.up()
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    page.locator('#incidentMap').click(position={'x':50,'y':50})
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    expect(page.locator('#mapInspectPin')).to_be_visible()
    manual=page.locator('#incidentCoords').input_value()
    page.locator('#mapMyLocation').click()
    expect(page.locator('#incidentCoords')).to_have_value(manual)
    page.locator('#incidentGps').click()
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    expect(page.locator('#mapZoomIn')).to_have_count(0)
    expect(page.locator('#mapCenter')).to_have_count(0)
    expect(page.locator('#mapAddGps')).to_be_hidden()
    expect(page.locator('#mapSheetToggle')).to_be_visible()
    page.locator('#mapSheetToggle').click()
    expect(page.locator('#mapControlsContent')).to_be_hidden()
    page.locator('#mapSheetToggle').click()
    expect(page.locator('#mapControlsContent')).to_be_visible()
    expect(page.locator('#mapPermitFilter option')).to_have_count(3)
    expect(page.locator('#mapPermitFilter')).to_have_value('active')
    # Search is navigation/inspection, not an accidental incident edit.
    page.locator('#mapSearchToggle').click()
    page.locator('#mapSearchInput').fill('(54.6872, 25.2797)')
    page.locator('#mapSearchGo').click()
    expect(page.locator('#mapSearchPanel')).to_be_hidden()
    expect(page.locator('#mapInspectPin')).to_be_visible()
    expect(page.locator('#forestInfoCoords')).to_have_text('54.687200, 25.279700')
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    # Simulate the official public search response using a known WGS84 reference matching actual public response.
    page.route('https://www.geoportal.lt/mapproxy/elasticsearch_service?**',lambda route:route.fulfill(headers={'access-control-allow-origin':'*'},json={'hits':{'hits':[{'_source':{'name':'Vilnius','municipality':'Vilniaus m. sav.','subtype':'miestas','LOCATIONX':'25.2797','LOCATIONY':'54.6872'}}]}}))
    page.locator('#mapSearchToggle').click()
    page.locator('#mapSearchInput').fill('Vilnius')
    page.locator('#mapSearchGo').click()
    page.locator('#mapSearchResults button').filter(has_text='Vilnius').click()
    expect(page.locator('#forestInfoCoords')).to_have_text('54.687200, 25.279700')
    expect(page.locator('#incidentCoords')).to_have_value('54.123456, 25.123456')
    page.unroute('https://www.geoportal.lt/mapproxy/elasticsearch_service?**')
    page.locator('#mapInspect').click()
    page.locator('#mapMyLocation').click()
    expect(page.locator('#mapInspect')).to_have_attribute('aria-pressed','true')
    page.locator('#mapFullscreen').click()
    expect(page.locator('#incidentMapPanel')).to_have_class('map-fullscreen')
    page.locator('#mapFullscreen').click()
    expect(page.locator('#incidentMapPanel')).not_to_have_class('map-fullscreen')
    page.locator('#mapFullscreen').click()
    page.locator('#mapPointMode').click()
    expect(page.locator('#mapAddGps')).to_be_visible()
    page.locator('#incidentMap').click(position={'x':65,'y':65})
    expect(page.locator('#incidentPointCount')).to_contain_text('2 iš 20')
    expect(page.locator('#mapExtraPins span')).to_have_count(1)
    # Pinch must zoom without adding points (synthetic pointer events).
    page.locator('#incidentMap').evaluate("""m=>{
      m.setPointerCapture=()=>{};
      const r=m.getBoundingClientRect();
      const e=(type,id,x,y)=>m.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',clientX:r.left+x,clientY:r.top+y,button:0,bubbles:true}));
      e('pointerdown',101,70,100);e('pointerdown',102,130,100);
      e('pointermove',101,40,100);e('pointermove',102,160,100);
      e('pointerup',101,40,100);e('pointerup',102,160,100);
    }""")
    expect(page.locator('#incidentPointCount')).to_contain_text('2 iš 20')
    page.locator('#mapDone').click()
    expect(page.locator('#incidentMap')).to_be_hidden()
    expect(page.locator('#incidentMapOpen')).to_be_visible()
    expect(page.locator('#incidentPointsSummary')).to_have_text('(2)')
    if not page.locator('#incidentPointsDetails').evaluate('element=>element.open'):
        page.locator('#incidentPointsDetails > summary').click()
    expect(page.locator('#incidentPointList .point-row')).to_have_count(2)
    remove=page.locator('#incidentPointList .point-remove').first
    expect(remove).to_be_visible()
    assert remove.bounding_box()['width']<=45
    page.locator('#incidentPointsDetails > summary').click()
    expect(page.locator('body')).not_to_have_class('map-lock')
    page.unroute('https://tile.openstreetmap.org/**')
    page.locator('#incidentPhotos').set_input_files({'name':'test.png','mimeType':'image/png',
        'buffer':base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=')})
    send=page.get_by_role('button',name='Pateikti pranešimą')
    assert send.evaluate("(b)=>{b.click();return b.disabled && b.getAttribute('aria-busy')==='true' && b.textContent==='Pateikiama…'}")
    incident=page.locator('#incidentsList details[data-incident-id]').filter(has_text='Naršyklės demonstracinė patikra')
    expect(incident.locator('summary').first).to_be_visible()
    expect(incident.get_by_role('button',name='Nuotraukos')).to_be_hidden()
    incident.locator('summary').first.click()
    expect(incident.get_by_role('button',name='Nuotraukos')).to_be_visible()
    expect(incident).to_contain_text('Pateikta')
    expect(incident).to_contain_text('54.123456')
    expect(incident).to_contain_text('25.123456')
    expect(incident).to_contain_text('2 taškai')
    # Reuse the actual GIS panel from the saved incident. Inspection, switching
    # points and closing must not edit the registration form or saved markers.
    before=page.locator('#incidentCoords').input_value()
    page.route('https://tile.openstreetmap.org/**',lambda route:route.abort())
    incident.get_by_role('button',name='Atverti žemėlapį').click()
    expect(page.locator('#savedMapDialog')).to_be_visible()
    expect(page.locator('#savedMapPoint option')).to_have_count(2)
    expect(page.locator('#mapExtraPins span')).to_have_count(1)
    expect(page.locator('#mapPointMode')).to_be_hidden()
    page.locator('#savedMapPoint').select_option('1')
    page.locator('#incidentMap').click(position={'x':50,'y':50})
    expect(page.locator('#savedMapPoint option')).to_have_count(2)
    expect(page.locator('#incidentCoords')).to_have_value(before)
    page.locator('#mapLayersToggle').click()
    expect(page.locator('#mapLayerMenu')).to_be_visible()
    page.locator('#savedMapClose').click()
    expect(page.locator('#savedMapDialog')).to_be_hidden()
    expect(page.locator('#savedMapPoint option')).to_have_count(0)
    expect(page.locator('#incidentCoords')).to_have_value(before)
    expect(page.locator('#incidentForm #incidentMapPanel')).to_have_count(1)
    page.unroute('https://tile.openstreetmap.org/**')
    incident.get_by_role('button',name='Nuotraukos').click()
    expect(incident.locator('img')).to_have_count(1)
    incident.get_by_role('button',name='Pradėti atvejo patikrą').click()
    # The refreshed form can appear before the preceding mutation releases its lock.
    # Wait for the actual server-confirmed completion, not just DOM replacement.
    expect(page.locator('#actionToast')).to_contain_text('Atvejo patikra pradėta.')
    # One form creates an unassigned proposal or directly assigns it to a volunteer.
    expect(incident.locator('form[data-delegate-incident]')).to_have_count(1)
    expect(incident.locator('form[data-case-task]')).to_have_count(0)
    incident.get_by_text('Priskirti susietą užduotį',exact=True).click()
    form=incident.locator('form[data-delegate-incident]')
    expect(form.locator('select[name=person]')).to_be_visible()
    form.locator('[name=details]').fill('Peržiūrėti demonstracinį atvejį')
    # Explicitly refresh while the nested case form is open. It must remain open
    # and preserve the typed draft even if the incident list is replaced.
    page.evaluate("""() => {
        window.__giOldCaseForm=document.querySelector('form[data-delegate-incident]');
        document.querySelector('#refresh').click();
    }""")
    page.wait_for_function("() => window.__giOldCaseForm !== document.querySelector('form[data-delegate-incident]')",timeout=20000)
    expect(form.locator('[name=details]')).to_have_value('Peržiūrėti demonstracinį atvejį')
    expect(form.locator('[name=details]')).to_be_visible()
    form.get_by_role('button',name='Sukurti užduotį').click()
    expect(page.locator('#actionToast')).to_contain_text('pasiūlymas sukurtas')
    incident.get_by_role('link',name='Atverti kortelę ir istoriją').click()
    thread=page.locator('#threadDialog')
    expect(thread).to_contain_text('Pradėta atvejo patikra')
    expect(thread).to_contain_text('Patikrinti įvykį')
    linked_task=thread.locator('a[data-thread=task]').filter(has_text='Patikrinti įvykį').first.get_attribute('data-key')
    thread.locator('.thread-related summary').click()
    thread.locator('.thread-related a[data-thread=task]').first.click()
    expect(thread.locator('#threadTitle')).to_have_text('Patikrinti įvykį')
    expect(thread.locator('[data-thread-back]')).to_be_visible()
    thread.locator('[data-thread-back]').click()
    expect(thread.locator('.thread-related summary')).to_be_visible()
    # Blank extra instructions inherit the existing incident description.
    thread.get_by_text('Priskirti susietą užduotį',exact=True).click()
    newtask=thread.locator('[data-new-task]')
    expect(newtask.locator('[name=details]')).to_have_value('')
    assert not newtask.locator('[name=details]').evaluate("(e)=>e.required")
    newtask.get_by_role('button',name='Sukurti užduotį').click()
    expect(thread.locator('#threadStatus')).to_contain_text('Susieta užduotis sukurta')
    expect(thread.locator('.thread-related a[data-thread=task]')).to_have_count(2)
    thread.locator('[data-do=help]').click()
    expect(thread).to_contain_text('Prisijungė padėti')
    thread.locator('[name=body]').fill('Savanoris papildė patikros istoriją.')
    thread.get_by_role('button',name='Paskelbti papildymą').click()
    expect(thread.locator('.thread-history')).to_contain_text('Savanoris papildė patikros istoriją.')
    thread.get_by_text('Pridėti koordinates',exact=True).click()
    thread.locator('input[name=lat]').fill('54.125')
    thread.locator('input[name=lon]').fill('25.125')
    thread.get_by_role('button',name='Paskelbti papildymą').click()
    expect(thread.locator('.thread-history')).to_contain_text('Pridėjo koordinates')
    thread.get_by_text('Savanorių pridėtos koordinatės',exact=True).click()
    expect(thread.get_by_text('54.125000, 25.125000',exact=False).first).to_be_visible()
    page.route('https://tile.openstreetmap.org/**',lambda route:route.abort())
    thread.get_by_role('button',name='Atverti žemėlapį').click()
    expect(page.locator('#savedMapDialog')).to_be_visible()
    expect(page.locator('#savedMapPoint option')).to_have_count(3)
    expect(page.locator('#savedMapPoint option').last).to_contain_text('54.125000, 25.125000')
    page.locator('#savedMapClose').click()
    expect(thread).to_be_visible()
    page.unroute('https://tile.openstreetmap.org/**')
    # Simulate another tab publishing while this tab contains an unsent draft.
    draft=thread.locator('textarea[name=body]')
    draft.fill('Nepaskelbtas tekstas lieka.')
    other=page.context.new_page()
    try:
        other.goto(page.url)
        other_thread=other.locator('#threadDialog')
        expect(other_thread.locator('textarea[name=body]')).to_be_visible()
        other_thread.locator('textarea[name=body]').fill('Papildymas iš kito lango.')
        other_thread.get_by_role('button',name='Paskelbti papildymą').click()
        expect(other_thread.locator('.thread-history')).to_contain_text('Papildymas iš kito lango.')
    finally:
        other.close()
    page.bring_to_front()
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(thread.locator('#threadStatus')).to_contain_text('Yra naujų papildymų',timeout=40000)
    expect(draft).to_have_value('Nepaskelbtas tekstas lieka.')
    # Keep the draft until the viewer is open so polling cannot apply the new
    # note before the map is on screen. Then trigger the refresh explicitly.
    page.route('https://tile.openstreetmap.org/**',lambda route:route.abort())
    thread.get_by_role('button',name='Atverti žemėlapį').click()
    expect(page.locator('#savedMapPoint option')).to_have_count(3)
    page.locator('#savedMapPoint').select_option('2')
    draft.evaluate("""e => {
        e.value='';
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(thread.locator('.thread-history')).to_contain_text('Papildymas iš kito lango.',timeout=40000)
    expect(page.locator('#savedMapDialog')).to_be_visible()
    expect(page.locator('#savedMapPoint option')).to_have_count(3)
    expect(page.locator('#savedMapPoint option').last).to_contain_text('54.125000, 25.125000')
    expect(page.locator('#savedMapPoint')).to_have_value('2')
    page.locator('#savedMapClose').click()
    expect(page.locator('#savedMapDialog')).to_be_hidden()
    expect(thread).to_be_visible()
    page.unroute('https://tile.openstreetmap.org/**')
    page.reload()
    expect(thread.locator('.thread-history')).to_contain_text('Savanoris papildė patikros istoriją.')
    # Force a workspace refresh with the modal open; wait for the underlying
    # thread to finish rerendering before checking that the viewer survived.
    page.route('https://tile.openstreetmap.org/**',lambda route:route.abort())
    map_button=thread.get_by_role('button',name='Atverti žemėlapį')
    map_button.click()
    expect(page.locator('#savedMapPoint option')).to_have_count(3)
    page.locator('#savedMapPoint').select_option('2')
    page.evaluate("""() => {
        window.__giOldThreadMapButton=document.querySelector('#threadContent [data-do=map]');
        document.querySelector('#refresh').click();
    }""")
    page.wait_for_function("""() => {
        const button=document.querySelector('#threadContent [data-do=map]');
        return button && button !== window.__giOldThreadMapButton;
    }""",timeout=20000)
    expect(page.locator('#savedMapDialog')).to_be_visible()
    expect(page.locator('#savedMapPoint option')).to_have_count(3)
    expect(page.locator('#savedMapPoint option').last).to_contain_text('54.125000, 25.125000')
    expect(page.locator('#savedMapPoint')).to_have_value('2')
    page.locator('#savedMapClose').click()
    expect(page.locator('#savedMapDialog')).to_be_hidden()
    expect(thread).to_be_visible()
    page.unroute('https://tile.openstreetmap.org/**')
    # The identity provider returns to the allowlisted path without query parameters.
    page.evaluate("""() => sessionStorage.setItem('gi-thread-login-return',JSON.stringify({
        kind:'incident',id:new URL(location.href).searchParams.get('incident'),expires:Date.now()+60000}))""")
    page.goto(page.url.split('?')[0])
    expect(thread.locator('.thread-history')).to_contain_text('Savanoris papildė patikros istoriją.')
    assert '?incident=' in page.url
    thread.get_by_role('button',name='Uždaryti').click()
    page.locator('#documentsNav').click()
    page.locator('#documentsSection summary').filter(has_text='Sukurti juodraštį').click()
    form=page.locator('#documentCreate')
    form.locator('[name=title]').fill('Naršyklės pažyma')
    form.locator('[name=task]').select_option(value=linked_task)
    form.locator('button[type=submit]').click()
    doc=page.locator('#documentList article').filter(has_text='Naršyklės pažyma')
    expect(doc).to_contain_text('Juodraštis')
    doc.locator('[data-body]').fill('Patikros rezultatas <patikrinta> & aprašymas.')
    doc.get_by_role('button',name='Išsaugoti',exact=True).click()
    expect(doc).to_contain_text('2 versija')
    with page.expect_download() as download:
        doc.get_by_role('button',name='Atsisiųsti DOCX').click()
    path=download.value.path()
    with zipfile.ZipFile(path) as file:
        document=ElementTree.fromstring(file.read('word/document.xml'))
        assert 'Patikros rezultatas <patikrinta> & aprašymas.' in ''.join(document.itertext())
    page.evaluate('window.print=()=>{}')
    doc.get_by_role('button',name='Spausdinti / PDF').click()
    page.emulate_media(media='print')
    expect(page.locator('#printDocument')).to_be_visible()
    expect(page.locator('#printDocument')).to_contain_text('Patikros rezultatas')
    import subprocess
    pdf=page.pdf()
    assert pdf.startswith(b'%PDF-')
    text=subprocess.check_output(['pdftotext','-','-'],input=pdf).decode()
    assert 'Naršyklės pažyma' in text and 'Patikros rezultatas' in text
    page.emulate_media(media='screen')
    doc.get_by_role('button',name='Pateikti peržiūrai').click()
    expect(doc).to_contain_text('Peržiūrima')
    print('PASS browser incident, private photo, case task, document review submission, DOCX and print PDF',flush=True)

    # Exercise point clearing separately so the saved-map fixture above stays intact.
    import re
    from urllib.parse import parse_qs, urlsplit
    gis=re.compile(r'^https://(?:tile\.openstreetmap\.org|www\.geoportal\.lt|services6\.arcgis\.com|osp-sdg\.stat\.gov\.lt|services\.stvk\.lt)/')
    def mock_gis(route):
        headers={'access-control-allow-origin':'*'}
        url=urlsplit(route.request.url)
        if url.path.endswith('/export') or url.netloc=='tile.openstreetmap.org':
            # Geoportal's successful export matches requested intrinsic dimensions.
            # A fixed 256x256 fixture is correctly rejected for larger frames.
            if '/NZT/ORT10LT_2012_2013/' in url.path:
                return route.fulfill(status=500,headers=headers)
            size=parse_qs(url.query).get('size',['256,256'])[0]
            width,height=map(int,size.split(','))
            route.fulfill(headers=headers,content_type='image/svg+xml',
                body=f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}"/>')
        else:
            route.fulfill(headers=headers,json={'fields':[],'features':[],'type':'FeatureCollection'})
    page.route(gis,mock_gis)
    open_incident_editor(page)
    page.evaluate("""() => Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
      watchPosition: callback=>{window.__giClearFix=callback;return 73;},
      clearWatch: id=>{window.__giClearedWatch=id;}
    }})""")
    page.locator('#incidentMapOpen').click()
    map_area=page.locator('#incidentMap')
    map_area.press('Enter')
    expect(page.locator('#incidentCoords')).to_have_value('')
    expect(page.locator('#mapInspectPin')).to_be_visible()
    page.locator('#mapPointMode').click()
    map_area.press('Enter')
    page.locator('#mapAddGps').click()
    page.evaluate('window.__giClearFix({coords:{latitude:54.1,longitude:25.1,accuracy:40}})')
    expect(page.locator('#mapExtraPins span')).to_have_count(1)
    expect(page.locator('#mapGpsDot')).to_be_visible()
    page.locator('#mapFullscreen').click()
    expect(page.locator('#incidentMapPanel')).to_have_class('map-fullscreen')
    expect(page.locator('#incidentMapPanel #incidentPointsDetails')).to_be_visible()
    assert not page.locator('#incidentPointsDetails').evaluate('element=>element.open'), 'Coordinates must stay collapsed until requested'
    assert page.locator('#mapPointsHost').evaluate('element=>Boolean(document.querySelector("#forestInfoInside").compareDocumentPosition(element)&Node.DOCUMENT_POSITION_FOLLOWING)'), 'Coordinates must follow the forest information'
    map_area.press('ArrowLeft')
    map_area.press('Enter')
    expect(page.locator('#incidentPointList .point-row')).to_have_count(3)
    page.locator('#incidentPointsDetails > summary').click()
    page.locator('#incidentPointList .point-remove').first.click()
    expect(page.locator('#incidentPointList .point-row')).to_have_count(2)
    expect(page.locator('#incidentPointList .point-remove').first).to_have_attribute('aria-label','Pašalinti tašką 1')
    expect(page.locator('#incidentMapPanel')).to_have_class('map-fullscreen')
    map_area.press('ArrowRight')
    map_area.press('=')
    page.locator('#layer-old120').check()
    page.locator('#mapBasemap').click()
    page.locator('#mapOrthoPeriod').select_option('2021-2023')
    ortho=page.locator('#mapTiles img[src*="2021_2023"]')
    expect(ortho).to_be_visible()
    frame='img=>[img.src,img.style.cssText]'
    before=ortho.evaluate(frame)
    if not page.locator('#incidentPointsDetails').evaluate('e=>e.open'):
        page.locator('#incidentPointsDetails > summary').click()
    page.locator('#incidentLocationClear').click()
    assert page.evaluate('window.__giClearedWatch')==73
    page.evaluate('window.__giClearFix({coords:{latitude:54.2,longitude:25.2,accuracy:5}})')
    expect(page.locator('#incidentCoords')).to_have_value('')
    expect(page.locator('#incidentPointList .point-row, #mapExtraPins span')).to_have_count(0)
    for marker in ('#mapPin','#mapGpsDot','#mapGpsCircle'):
        expect(page.locator(marker)).to_be_hidden()
    expect(map_area).to_be_visible()
    expect(page.locator('#incidentMapPanel')).to_have_class('map-fullscreen')
    expect(page.locator('#layer-old120')).to_be_checked()
    expect(page.locator('#mapBasemap')).to_have_attribute('aria-pressed','true')
    expect(page.locator('#mapOrthoPeriod')).to_have_value('2021-2023')
    assert ortho.evaluate(frame)==before, 'Clearing points must preserve the rendered viewport'
    # Discard the old image so stale pixels cannot mask a reset of center or zoom.
    basemap=page.locator('#mapBasemap')
    basemap.click()
    expect(basemap).to_have_attribute('aria-pressed','false')
    expect(ortho).to_have_count(0)
    basemap.click()
    expect(ortho).to_be_visible()
    assert ortho.evaluate(frame)==before, 'A fresh render after clearing must use the same center and zoom'
    expect(page.locator('#mapExtraPins span')).to_have_count(0)
    for marker in ('#mapPin','#mapGpsDot','#mapGpsCircle'):
        expect(page.locator(marker)).to_be_hidden()
    # Full draft reset belongs to the form behind the fullscreen map. Leave
    # fullscreen through its real control before interacting with that form.
    page.locator('#mapFullscreen').click()
    expect(page.locator('#incidentMapPanel')).not_to_have_class('map-fullscreen')
    expect(map_area).to_be_visible()
    reset=page.locator('#incidentClear')
    if not reset.is_visible():
        page.locator('#incidentForm .incident-advanced > summary').click()
    reset.click()
    expect(map_area).to_be_hidden()
    expect(page.locator('#mapBasemap')).to_have_attribute('aria-pressed','false')
    expect(page.locator('#layer-old120')).not_to_be_checked()
    page.locator('#incidentMapOpen').click()
    expect(map_area).to_be_visible()
    street=page.locator('#mapTiles img[src*="tile.openstreetmap.org/"]').first
    expect(street).to_have_attribute('src',re.compile(r'^https://tile\.openstreetmap\.org/8/'))
    expect(page.locator('#mapOrthoPeriod')).to_have_value('recent')
    page.locator('#mapInspect').click()
    map_area.press('Enter')
    expect(page.locator('#forestInfoCoords')).to_have_text('55.200000, 24.000000')
    expect(page.locator('#incidentCoords')).to_have_value('')
    basemap.click()
    expect(page.locator('#mapTiles img[src*="nzt_ort10lt_recent_public"]')).to_be_visible()
    page.locator('#mapOrthoPeriod').select_option('2012-2013')
    expect(page.locator('#mapTiles img[src*="nzt_ort10lt_2012_2013"]')).to_be_visible()
    expect(page.locator('#mapBasemapStatus')).to_contain_text('2012-2013')
    expect(page.locator('#mapTiles img[src*="recent_public"]')).to_have_count(0)
    page.locator('#mapDone').click()
    page.unroute(gis,mock_gis)
    print('PASS incident point clearing preserves redrawn viewport; full reset restores map defaults',flush=True)

def test_time_report(page):
    page.locator('[data-nav=time]').click()
    review=page.locator('#staffTimePanel')
    expect(review).to_be_visible()
    assert review.evaluate('element=>element.open'), 'Coordinator review opens by default'
    assert review.evaluate('element=>element.parentElement.firstElementChild===element'), 'Pending time review comes first'
    page.get_by_text('Patvirtintų valandų ataskaita',exact=True).click()
    page.locator('#timeReportFrom').fill('2020-01-01')
    for scope, project in [('general',''),('project','ALF TEST')]:
        page.locator('#timeReportScope').select_option(scope)
        if project:
            page.locator('#timeReportProject').fill(project)
        # Capture the actual failure rather than a bare download timeout.
        requests=[]
        page.on('response',lambda response: requests.append((response.status,response.url.split('?')[0])) if '/gi_work_logs?' in response.url else None)
        try:
            with page.expect_download(timeout=15000) as download:
                page.locator('#timeReportDownload').click()
        except Exception as exc:
            raise AssertionError('CSV '+scope+' toast='+page.locator('#actionToast').inner_text()+
                ' form='+str(page.locator('#timeReportForm').evaluate("f=>({valid:f.checkValidity(),from:f.querySelector('#timeReportFrom').value,to:f.querySelector('#timeReportTo').value,max:f.querySelector('#timeReportTo').max,invalid:[...f.querySelectorAll(':invalid')].map(e=>e.id)})"))+
                ' responses='+str(requests)) from exc
        with open(download.value.path(),encoding='utf-8-sig',newline='') as f:
            rows=list(csv.DictReader(f,delimiter=';'))
        assert rows and all(row['Būsena']=='Patvirtinta' for row in rows)
        if project:
            # Cancellation and archive must NOT remove approved project time
            # from reporting. The lifecycle fixture adds its own 90 minutes.
            assert len(rows)==2, rows
            assert all(row['Projektas']=='ALF TEST / V2.1' and row['Minutės']=='90' for row in rows), rows
            assert {row['Veikla'] for row in rows}=={'Demonstracinis papildomas darbas','QA lifecycle'}, rows
            assert len({row['Įrašo ID'] for row in rows})==2, rows
            assert sum(int(row['Minutės']) for row in rows)==180, rows
        else:
            assert all(row['Projektas']=='Bendra savanorystė' for row in rows)
    page.locator('[data-nav=tasks]').click()
    print('PASS browser approved-time CSV scope, approved-only project minutes and download',flush=True)


def exercise_access_ui(chief_email,password,member_id,member_email):
    """Two independent browser sessions against the isolated suspension prototype."""
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(App,directory=os.getcwd()))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_port}/pilot/'
    sdk=Path(os.environ['GI_TEST_SDK']).read_text()
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch()
            admin_ctx=browser.new_context(service_workers='block',locale='lt-LT')
            member_ctx=browser.new_context(**p.devices['Pixel 7'],service_workers='block',locale='lt-LT')
            for ctx in (admin_ctx,member_ctx):
                ctx.route('https://cdn.jsdelivr.net/**',lambda route:route.fulfill(content_type='text/javascript',body=sdk))
            admin=admin_ctx.new_page()
            member=member_ctx.new_page()
            def login(page,email):
                page.goto(base)
                page.locator('#email').fill(email)
                page.locator('#password').fill(password)
                page.locator('#authSubmit').click()
                expect(page.locator('#workspace')).to_be_visible(timeout=20000)
            login(admin,chief_email)
            login(member,member_email)
            admin.locator('[data-nav=team]').click()
            button=admin.locator('[data-account-access="'+member_id+'"]')
            expect(button).to_have_text('Sustabdyti prieigą')
            expect(member.locator('[data-account-access]')).to_have_count(0)
            button.click()
            admin.locator('#decisionInput').fill('x')
            admin.locator('#decisionSubmit').click()
            expect(admin.locator('#actionToast')).to_contain_text('3–500')
            expect(button).to_have_text('Sustabdyti prieigą')
            button.click()
            admin.locator('#decisionInput').fill('Sintetinė naršyklės prieigos patikra')
            admin.locator('#decisionSubmit').click()
            expect(admin.locator('#actionToast')).to_have_text('Prieiga sustabdyta.',timeout=20000)
            expect(button).to_have_text('Atkurti prieigą')
            expect(admin.locator('#newTaskAssignee option[value="'+member_id+'"]')).to_have_count(0)
            expect(admin.locator('#incidentAssignee option[value="'+member_id+'"]')).to_have_count(0)
            # Historical owner filters must retain the blocked member.
            expect(admin.locator('#taskOwnerFilter option[value="'+member_id+'"]')).to_have_count(1)
            member.locator('#refresh').click()
            expect(member.locator('#workspace')).to_be_hidden(timeout=20000)
            expect(member.locator('#notice')).to_contain_text('GI prieiga sustabdyta')
            button.click()
            admin.locator('#decisionInput').fill('Sintetinis prieigos atkūrimas')
            admin.locator('#decisionSubmit').click()
            expect(admin.locator('#actionToast')).to_contain_text('Prieiga atkurta.',timeout=20000)
            expect(button).to_have_text('Sustabdyti prieigą')
            expect(admin.locator('#newTaskAssignee option[value="'+member_id+'"]')).to_have_count(1)
            expect(admin.locator('#incidentAssignee option[value="'+member_id+'"]')).to_have_count(1)
            login(member,member_email)
            print('PASS browser account access controls, validation, blocked member and fresh sign-in after restoration',flush=True)
            browser.close()
    finally:
        server.shutdown()

