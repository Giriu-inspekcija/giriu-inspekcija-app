"""II.C.1: synthetic-only real-case access matrix on disposable Supabase."""
import subprocess
import base64
import uuid
from pathlib import Path
from pilot import DB, REST, BASE, KEY, http, fixture, login, request, rows, rpc, sql

def exercise_real_case_core(chief):
    source=Path(__file__).with_name('real_case_prototype.sql')
    migration=source.resolve().parents[2]/'supabase'/'migrations'/'20261201123612_gi_scoped_workspace.sql'
    if migration.exists():
        # The release migration has already been installed by local Supabase.
        # Test that exact migration, not a second CREATE TABLE transaction.
        assert migration.read_bytes()==source.read_bytes()
        assert sql("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='20261201123612'")=='1'
        assert sql("SELECT count(*) FROM private.gi_real_case_gate WHERE singleton AND NOT enabled AND NOT expenses_enabled")=='1'
        assert sql("SELECT count(*) FROM storage.buckets WHERE id IN ('gi-real-receipts','gi-real-evidence') AND NOT public")=='2'
    else:
        subprocess.run(['psql',DB,'-Xq','-v','ON_ERROR_STOP=1','-f',str(source)],check=True)
    sql("NOTIFY pgrst, 'reload schema'")
    coord_id,coord_email,coord=fixture('case-coordinator')
    other_id,_,other=fixture('case-other-coordinator')
    vol_id,vol_email,vol=fixture('case-volunteer')
    _,_,outsider=fixture('case-outsider')
    candidate_id,_,candidate=fixture('case-candidate')
    _,_,pending=fixture('case-pending')
    for uid in (coord_id,other_id):
        rpc('gi_set_user_role',{'p_user':uid,'p_role':'coordinator'},chief)
    rpc('gi_approve_volunteer',{'p_user':vol_id},chief)
    # Give the second volunteer the same role but no case work.
    outsider_id=rows('gi_profiles',outsider,'select=id')[0]['id']
    rpc('gi_approve_volunteer',{'p_user':outsider_id},chief)
    rpc('gi_approve_candidate',{'p_user':candidate_id},chief)
    params={'p_ref':'QA-'+str(uuid.uuid4()),'p_title':'Synthetic case A',
            'p_summary':'Private synthetic summary marker','p_sensitivity':'restricted'}
    deny={400,401,403}
    for t in (chief,coord,other):
        rpc('gi_real_create_case',params,t,deny)
        assert rows('gi_real_cases',t,'select=id')==[]
    # The production default is closed. Only local SQL opens this fixture.
    sql("UPDATE private.gi_real_case_gate SET enabled=true,expenses_enabled=true WHERE singleton")
    case=rpc('gi_real_create_case',params,coord)
    assert rpc('gi_real_create_case',params,chief)==case
    rpc('gi_real_create_case',dict(params,p_title='Conflicting title'),other,deny)
    second=rpc('gi_real_create_case',dict(params,p_ref='QA-'+str(uuid.uuid4()),p_title='Synthetic case B'),chief)
    assert case!=second
    for t in (chief,coord,other):
        assert {v['id'] for v in rows('gi_real_cases',t,'select=id')}=={case,second}
    assert rpc('gi_real_set_status',{'p_case':case,'p_revision':1,'p_status':'active'},other)==2
    rpc('gi_real_set_status',{'p_case':case,'p_revision':1,'p_status':'closed'},chief,deny)
    incidents=[]
    for n in range(2):
        incident=str(uuid.uuid4())
        incidents.append(incident)
        p={'p_id':incident,'p_case':case,'p_description':'Synthetic event '+str(n),'p_observed':None}
        assert rpc('gi_real_add_incident',p,coord)==incident
        assert rpc('gi_real_add_incident',p,other)==incident
    contact=str(uuid.uuid4())
    assert rpc('gi_real_add_contact',{'p_id':contact,'p_case':case,'p_details':'SYNTHETIC PRIVATE CONTACT'},chief)==contact
    work=str(uuid.uuid4())
    assignment={'p_id':work,'p_case':case,'p_assignee':vol_id,'p_title':'Check fictional map',
                'p_instructions':'Only synthetic safe task instructions','p_due':None}
    assert rpc('gi_real_grant_work',assignment,coord)==work
    assert rpc('gi_real_grant_work',assignment,other)==work
    expected=[{'id':work,'title':assignment['p_title'],'instructions':assignment['p_instructions'],'due_at':None}]
    assert rpc('gi_real_my_work',{},vol)==expected
    for t in (chief,coord,other):
        assert len(rows('gi_real_incidents',t,'select=id&case_id=eq.'+case))==2
        assert rows('gi_real_case_contacts',t,'select=contact_details&case_id=eq.'+case)==[{'contact_details':'SYNTHETIC PRIVATE CONTACT'}]
        assert rpc('gi_real_staff_work',{'p_case':case},t)[0]['id']==work
        assert len(rows('gi_real_case_events',t,'select=id&case_id=eq.'+case))==6
        request('PATCH',REST+'/gi_real_cases?id=eq.'+case,t,{'status':'closed'},deny)
    for t in (vol,outsider,candidate,pending):
        for table in ('gi_real_cases','gi_real_incidents','gi_real_case_contacts','gi_real_case_events'):
            assert rows(table,t,'select=*')==[]
        assert rpc('gi_real_staff_work',{'p_case':case},t)==[]
        rpc('gi_real_create_case',params,t,deny)
        rpc('gi_real_grant_work',assignment,t,deny)
        rpc('gi_real_revoke_work',{'p_id':work},t,deny)
    for t in (outsider,candidate,pending):
        assert rpc('gi_real_my_work',{},t)==[]
    request('GET',REST+'/gi_real_cases?select=*',None,expected={401,403,404})
    rpc('gi_real_my_work',{},None,{401,403,404})
    # Explicit one-click full READ grant is separate from assigned work.
    target=incidents[0]
    grant={'p_scope':'incident','p_target':target,'p_user':vol_id}
    case_grant=dict(grant,p_scope='case',p_target=case)
    def change(params,enable,token=chief,expected=None):
        return rpc('gi_real_set_full_access',dict(params,p_grant=enable),token,expected)
    def state(params,token=chief):
        return rpc('gi_real_full_access_state',params,token)
    for t in (vol,outsider,candidate,pending):
        change(grant,True,t,deny)
        rpc('gi_real_full_access_state',grant,t,deny)
    change(dict(grant,p_user=candidate_id),True,chief,deny)
    change(dict(grant,p_target=str(uuid.uuid4())),True,chief,deny)
    change(dict(grant,p_scope='global'),True,chief,deny)
    assert change(grant,True,coord) is True
    assert change(grant,True,other) is True
    assert state(grant)==[{'direct_access':True,'inherited_access':False}]
    assert rows('gi_real_cases',vol,'select=*')==[]
    assert rows('gi_real_incidents',vol,'select=id')==[{'id':target}]
    assert rows('gi_real_case_contacts',vol,'select=*')==[]
    assert rpc('gi_real_staff_work',{'p_case':case},vol)==[]
    assert {x['event_type'] for x in rows('gi_real_case_events',vol,'select=event_type')}=={'incident_added','full_access_granted'}
    assert rows('gi_real_incidents',outsider,'select=id')==[]
    assert change(case_grant,True,other) is True
    assert state(grant)==[{'direct_access':True,'inherited_access':True}]
    assert rows('gi_real_cases',vol,'select=id')==[{'id':case}]
    assert {x['id'] for x in rows('gi_real_incidents',vol,'select=id')}==set(incidents)
    assert rows('gi_real_case_contacts',vol,'select=contact_details')==[{'contact_details':'SYNTHETIC PRIVATE CONTACT'}]
    assert rpc('gi_real_staff_work',{'p_case':case},vol)[0]['id']==work
    assert rpc('gi_real_staff_work',{'p_case':second},vol)==[]
    rpc('gi_real_set_status',{'p_case':case,'p_revision':2,'p_status':'closed'},vol,deny)
    request('PATCH',REST+'/gi_real_cases?id=eq.'+case,vol,{'status':'closed'},deny)
    future_incident=str(uuid.uuid4())
    rpc('gi_real_add_incident',{'p_id':future_incident,'p_case':case,'p_description':'Later synthetic incident','p_observed':None},coord)
    assert {x['id'] for x in rows('gi_real_incidents',vol,'select=id')}==set(incidents+[future_incident])
    assert change(grant,False,coord) is False
    assert state(grant)==[{'direct_access':False,'inherited_access':True}]
    assert len(rows('gi_real_incidents',vol,'select=id'))==3
    assert change(grant,True,coord) is True
    assert change(case_grant,False,coord) is False
    assert state(grant)==[{'direct_access':True,'inherited_access':False}]
    assert rows('gi_real_cases',vol,'select=id')==[]
    assert rows('gi_real_incidents',vol,'select=id')==[{'id':target}]
    assert change(grant,False,other) is False
    assert change(grant,False,other) is False
    assert rows('gi_real_incidents',vol,'select=id')==[]
    assert rpc('gi_real_my_work',{},vol)==expected
    assert change(case_grant,True,coord) is True
    assert len(rows('gi_real_cases',vol,'select=id'))==1
    audit=rows('gi_real_case_events',chief,'select=event_type,target_user&event_type=in.(full_access_granted,full_access_revoked)')
    assert len(audit)==7 and all(e['target_user']==vol_id for e in audit),audit
    print('PASS full grant scopes, inherited future incidents, independent revocation, audit and no write escalation',flush=True)
    # Separate scopes for original links and private evidence, including
    # resources added after a grant. No copying Gmail/Drive content.
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=')
    link_ids={}
    file_ids={}
    paths={}
    for scope,obj,label in [('case',case,'case'),('incident',target,'event'),('incident',incidents[1],'sibling'),('case',second,'other')]:
        lid=str(uuid.uuid4())
        fid=str(uuid.uuid4())
        link={'p_id':lid,'p_scope':scope,'p_target':obj,'p_kind':'drive_file',
              'p_external':'Synthetic_'+label+'_12345','p_title':'Synthetic '+label}
        evidence={'p_id':fid,'p_scope':scope,'p_target':obj,'p_filename':label+'.png','p_mime':'image/png'}
        assert rpc('gi_real_add_link',link,other)==lid
        assert rpc('gi_real_add_link',link,chief)==lid
        path=rpc('gi_real_reserve_evidence',evidence,other)
        assert rpc('gi_real_reserve_evidence',evidence,chief)==path
        assert path==f'{scope}/{obj}/{fid}.png'
        rpc('gi_real_finalize_evidence',{'p_id':fid},other,deny)
        rpc('gi_real_finalize_evidence',{'p_id':fid},chief,deny)
        assert rows('gi_real_evidence',vol,'select=id&id=eq.'+fid)==[]
        url=BASE+'/storage/v1/object/gi-real-evidence/'+path
        def headers(token):
            return {'apikey':KEY,'Authorization':'Bearer '+token,'Content-Type':'image/png'}
        assert not http.post(url,headers=headers(chief),data=png,timeout=10).ok
        uploaded=http.post(url,headers=headers(other),data=png,timeout=10)
        assert uploaded.ok,(uploaded.status_code,uploaded.text[:240])
        # The object now exists, so a missing upload cannot explain this denial.
        rpc('gi_real_finalize_evidence',{'p_id':fid},chief,deny)
        assert rows('gi_real_evidence',vol,'select=id&id=eq.'+fid)==[]
        assert not http.get(url,headers=headers(vol),timeout=10).ok
        assert rpc('gi_real_finalize_evidence',{'p_id':fid},other) is True
        assert rpc('gi_real_finalize_evidence',{'p_id':fid},other) is True
        assert not http.post(url,headers={**headers(other),'x-upsert':'true'},data=png,timeout=10).ok
        link_ids[label]=lid
        file_ids[label]=fid
        paths[label]=url
    def visible(token,labels):
        links=rows('gi_real_links',token,'select=id,source_kind,external_id&removed_at=is.null')
        assert {x['id']:(x['source_kind'],x['external_id']) for x in links}=={
            link_ids[label]:('drive_file','Synthetic_'+label+'_12345') for label in labels}
        assert {x['id'] for x in rows('gi_real_evidence',token,'select=id')}=={file_ids[k] for k in labels}
        for label,url in paths.items():
            response=http.get(url,headers=headers(token),timeout=10)
            if label in labels: assert response.ok and response.content==png,(label,response.status_code)
            else: assert not response.ok,(label,response.status_code)
    for t in (chief,coord,other):
        visible(t,{'case','event','sibling','other'})
    visible(vol,{'case','event','sibling'})
    for t in (outsider,candidate,pending):
        visible(t,set())
        rpc('gi_real_add_link',link,t,deny)
        rpc('gi_real_reserve_evidence',evidence,t,deny)
    rpc('gi_real_add_link',dict(link,p_id=str(uuid.uuid4()),p_external='https://example.test/not-an-id'),chief,deny)
    rpc('gi_real_add_link',dict(link,p_id=str(uuid.uuid4()),p_kind='arbitrary'),chief,deny)
    rpc('gi_real_reserve_evidence',dict(evidence,p_id=str(uuid.uuid4()),p_mime='text/html'),chief,deny)
    rpc('gi_real_reserve_evidence',dict(evidence,p_id=str(uuid.uuid4()),p_filename='../unsafe.png'),chief,deny)
    assert not http.post(BASE+'/storage/v1/object/gi-real-evidence/case/'+case+'/'+str(uuid.uuid4())+'.png',
                         headers=headers(other),data=png,timeout=10).ok
    assert change(grant,True,other) is True
    assert change(case_grant,False,other) is False
    visible(vol,{'event'})
    assert change(grant,False,other) is False
    visible(vol,set())
    assert change(case_grant,True,other) is True
    visible(vol,{'case','event','sibling'})
    def incident_audit_ids(incident):
        return {e['id'] for e in rows('gi_real_case_events',chief,'select=id&incident_id=eq.'+incident)}
    audit_before=incident_audit_ids(target)
    sibling_audit_before=incident_audit_ids(incidents[1])
    rpc('gi_real_remove_link',{'p_id':link_ids['event']},vol,deny)
    assert incident_audit_ids(target)==audit_before
    assert rpc('gi_real_remove_link',{'p_id':link_ids['event']},other) is True
    audit_after=incident_audit_ids(target)
    assert audit_before < audit_after and len(audit_after-audit_before)==1
    assert rpc('gi_real_remove_link',{'p_id':link_ids['event']},chief) is False
    assert incident_audit_ids(target)==audit_after
    assert incident_audit_ids(incidents[1])==sibling_audit_before
    assert rows('gi_real_links',vol,'select=id&id=eq.'+link_ids['event'])==[]
    removed=rows('gi_real_links',chief,'select=id,source_kind,external_id,removed_at&id=eq.'+link_ids['event'])
    assert len(removed)==1 and removed[0]['removed_at']
    assert (removed[0]['source_kind'],removed[0]['external_id'])==('drive_file','Synthetic_event_12345')
    # Direct bytes (not signed URLs) are tested. Existing signed URLs may
    # remain usable until expiry; the UI must not generate long-lived links.
    complete=rows('gi_real_evidence',chief,'select=id,uploaded_at,uploaded_bytes')
    assert len(complete)==4 and all(e['uploaded_at'] and e['uploaded_bytes']==len(png) for e in complete)
    assert len(rows('gi_real_case_events',chief,'select=id&event_type=eq.evidence_uploaded'))==4
    print('PASS scoped original references, private evidence bytes, upload ownership, finalization, revocation and removed-link history',flush=True)
    # Blocking a staff account removes all case access including old sessions.
    rpc('gi_set_account_access',{'p_user':coord_id,'p_suspend':True,'p_reason':'Synthetic suspension'},chief)
    assert rows('gi_real_cases',coord,'select=id')==[]
    assert rpc('gi_real_staff_work',{'p_case':case},coord)==[]
    rpc('gi_real_create_case',params,coord,deny)
    assert rows('gi_real_cases',login(coord_email),'select=id')==[]
    rpc('gi_set_account_access',{'p_user':coord_id,'p_suspend':False,'p_reason':'Synthetic restore'},chief)
    assert rows('gi_real_cases',coord,'select=id')==[]
    assert len(rows('gi_real_cases',login(coord_email),'select=id'))==2
    rpc('gi_set_account_access',{'p_user':vol_id,'p_suspend':True,'p_reason':'Synthetic suspension'},chief)
    assert rpc('gi_real_my_work',{},vol)==[]
    assert rows('gi_real_cases',vol,'select=id')==[]
    assert rows('gi_real_incidents',login(vol_email),'select=id')==[]
    assert rows('gi_real_evidence',vol,'select=id')==[]
    assert not http.get(paths['event'],headers=headers(vol),timeout=10).ok
    change(case_grant,True,chief,deny)
    rpc('gi_set_account_access',{'p_user':vol_id,'p_suspend':False,'p_reason':'Synthetic restore'},chief)
    assert rpc('gi_real_my_work',{},vol)==[]
    fresh=login(vol_email)
    assert rows('gi_real_cases',vol,'select=id')==[]
    assert rows('gi_real_cases',fresh,'select=id')==[{'id':case}]
    assert http.get(paths['event'],headers=headers(fresh),timeout=10).content==png
    assert change(case_grant,False,other) is False
    assert rows('gi_real_cases',fresh,'select=id')==[]
    assert not http.get(paths['event'],headers=headers(fresh),timeout=10).ok
    assert rpc('gi_real_my_work',{},fresh)==expected
    assert rpc('gi_real_revoke_work',{'p_id':work},other) is True
    assert rpc('gi_real_revoke_work',{'p_id':work},chief) is False
    assert rpc('gi_real_my_work',{},fresh)==[]
    assert rpc('gi_real_staff_work',{'p_case':case},chief)[0]['revoked_at'] is not None
    # Selective settings never convert into full access, and an explicit full
    # grant may be removed without discarding the separately saved selections.
    email_id=str(uuid.uuid4())
    doc_id=str(uuid.uuid4())
    response_link={'p_id':email_id,'p_scope':'incident','p_target':target,'p_kind':'gmail_thread',
                   'p_external':'Synthetic_gmail_thread_12345','p_title':'Synthetic reply','p_purpose':'response'}
    for purpose in ('unknown',None):
        rpc('gi_real_add_link',dict(response_link,p_purpose=purpose),other,deny)
    rpc('gi_real_add_link',dict(response_link,p_external='https://mail.google.com/mail/u/0/#all/Synthetic_gmail_thread_12345'),other,deny)
    rpc('gi_real_add_link',response_link,fresh,deny)
    assert rpc('gi_real_add_link',response_link,other)==email_id
    assert rpc('gi_real_add_link',response_link,other)==email_id
    rpc('gi_real_add_link',dict(response_link,p_purpose='reference'),other,deny)
    doc_link={'p_id':doc_id,'p_scope':'incident','p_target':target,'p_kind':'google_doc',
              'p_external':'Synthetic_google_doc_12345','p_title':'Synthetic google_doc'}
    assert rpc('gi_real_add_link',doc_link,other)==doc_id

    def link_metadata(token,lid):
        return rows('gi_real_links',token,'select=purpose,title,external_id&id=eq.'+lid)

    response_metadata=[{'purpose':'response','title':'Synthetic reply','external_id':'Synthetic_gmail_thread_12345'}]
    assert link_metadata(other,email_id)==response_metadata
    assert link_metadata(other,doc_id)==[{'purpose':'reference','title':'Synthetic google_doc',
                                        'external_id':'Synthetic_google_doc_12345'}]
    assert link_metadata(fresh,email_id)==[]
    # Exercise the response metadata with an email-only grant, then restore the fixture.
    email_grant=dict(grant,p_categories=['emails'])
    assert rpc('gi_real_set_partial_access',email_grant,other)==['emails']
    assert link_metadata(fresh,email_id)==response_metadata
    assert link_metadata(fresh,doc_id)==[]
    assert rpc('gi_real_set_partial_access',dict(email_grant,p_categories=[]),other)==[]
    assert link_metadata(fresh,email_id)==[]
    pdf_id=str(uuid.uuid4())
    pdf_path=rpc('gi_real_reserve_evidence',{'p_id':pdf_id,'p_scope':'incident','p_target':target,
        'p_filename':'test.pdf','p_mime':'application/pdf'},other)
    pdf_url=BASE+'/storage/v1/object/gi-real-evidence/'+pdf_path
    pdf_bytes=b'%PDF-1.4\n% Synthetic MIME fixture, not a validated PDF document\n%%EOF\n'
    uploaded=http.post(pdf_url,headers={**headers(other),'Content-Type':'application/pdf'},data=pdf_bytes,timeout=10)
    assert uploaded.ok,(uploaded.status_code,uploaded.text[:200])
    assert rpc('gi_real_finalize_evidence',{'p_id':pdf_id},other) is True
    def partial(scope,cats,token=chief,expected=None):
        return rpc('gi_real_set_partial_access',dict(scope,p_categories=cats),token,expected)
    def partial_state(scope):
        return rpc('gi_real_partial_access_state',scope,chief)
    def ids(table,token=fresh,query='select=id'):
        return {x['id'] for x in rows(table,token,query)}
    for t in (fresh,outsider,candidate,pending):
        partial(grant,['photos'],t,deny)
        rpc('gi_real_partial_access_state',grant,t,deny)
    partial(grant,['unknown'],chief,deny)
    partial(grant,[None],chief,deny)
    partial(dict(grant,p_user=candidate_id),['photos'],chief,deny)
    assert partial(grant,['photos','photos'],other)==['photos']
    assert partial(grant,['photos'],chief)==['photos']
    assert ids('gi_real_cases')==set() and ids('gi_real_incidents')==set()
    assert ids('gi_real_evidence')=={file_ids['event']}
    assert ids('gi_real_links')==set()
    assert http.get(paths['event'],headers=headers(fresh),timeout=10).content==png
    assert not http.get(pdf_url,headers=headers(fresh),timeout=10).ok
    assert not http.get(paths['sibling'],headers=headers(fresh),timeout=10).ok
    assert partial(grant,['description','documents','photos'],other)==['description','documents','photos']
    assert ids('gi_real_incidents')=={target}
    assert ids('gi_real_cases')==set()
    assert ids('gi_real_links')=={doc_id}
    assert ids('gi_real_evidence')=={file_ids['event'],pdf_id}
    assert http.get(pdf_url,headers=headers(fresh),timeout=10).content==pdf_bytes
    assert ids('gi_real_case_contacts')==set()
    assert partial(case_grant,['emails'],other)==['emails']
    assert partial_state(grant)==[{'direct_categories':['description','documents','photos'],'inherited_categories':['emails']}]
    assert ids('gi_real_links')=={doc_id,email_id}
    assert ids('gi_real_incidents')=={target}
    assert change(case_grant,True,other) is True
    assert ids('gi_real_cases')=={case}
    assert ids('gi_real_case_contacts')=={contact}
    assert change(case_grant,False,other) is False
    assert ids('gi_real_cases')==set() and ids('gi_real_case_contacts')==set()
    assert ids('gi_real_links')=={doc_id,email_id}
    assert partial(grant,[],other)==[]
    assert ids('gi_real_incidents')==set() and ids('gi_real_evidence')==set()
    assert ids('gi_real_links')=={email_id}
    assert not http.get(paths['event'],headers=headers(fresh),timeout=10).ok
    assert partial(case_grant,['contacts','history','tasks'],other)==['contacts','history','tasks']
    assert ids('gi_real_cases')==set() and ids('gi_real_case_contacts')=={contact}
    assert ids('gi_real_links')==set()
    assert rpc('gi_real_staff_work',{'p_case':case},fresh)[0]['id']==work
    assert rows('gi_real_case_events',fresh,'select=id')
    assert partial(case_grant,[],chief)==[]
    assert ids('gi_real_case_contacts')==set()
    assert ids('gi_real_case_events')==set()
    assert rpc('gi_real_staff_work',{'p_case':case},fresh)==[]
    audit=rows('gi_real_case_events',chief,'select=incident_id,previous_categories,access_categories&event_type=eq.partial_access_changed&order=id.asc')
    assert [(e['incident_id'],e['previous_categories'],e['access_categories']) for e in audit]==[
        (target,[],['emails']),
        (target,['emails'],[]),
        (target,[],['photos']),
        (target,['photos'],['description','documents','photos']),
        (None,[],['emails']),
        (target,['description','documents','photos'],[]),
        (None,['emails'],['contacts','history','tasks']),
        (None,['contacts','history','tasks'],[]),
    ],audit
    print('PASS selective categories, inherited choices, full grant independence, scoped file bytes and audit',flush=True)
    # Incident-scoped contacts and work must never expose a sibling or the
    # parent-only data. Grant revocation preserves own assigned work.
    event_contact=str(uuid.uuid4())
    sibling_contact=str(uuid.uuid4())
    event_work=str(uuid.uuid4())
    sibling_work=str(uuid.uuid4())
    for iid,cid,wid in [(target,event_contact,event_work),(incidents[1],sibling_contact,sibling_work)]:
        cp={'p_id':cid,'p_incident':iid,'p_details':'Synthetic incident contact'}
        wp={'p_id':wid,'p_incident':iid,'p_assignee':outsider_id,'p_title':'Synthetic incident work',
            'p_instructions':'Synthetic work instructions','p_due':None}
        assert rpc('gi_real_add_incident_contact',cp,other)==cid
        assert rpc('gi_real_add_incident_contact',cp,chief)==cid
        assert rpc('gi_real_grant_incident_work',wp,other)==wid
        assert rpc('gi_real_grant_incident_work',wp,chief)==wid
        rpc('gi_real_add_incident_contact',cp,fresh,deny)
        rpc('gi_real_grant_incident_work',wp,fresh,deny)
    rpc('gi_real_add_contact',{'p_id':event_contact,'p_case':case,'p_details':'Synthetic incident contact'},chief,deny)
    def scoped_work(scope,target,token=fresh,after=None,limit=50):
        return rpc('gi_real_scope_work',{'p_scope':scope,'p_target':target,'p_after':after,'p_limit':limit},token)
    assert scoped_work('incident',target)==[]
    assert ids('gi_real_case_contacts')==set()
    assert partial(grant,['contacts','tasks'],other)==['contacts','tasks']
    # An entitled reader still cannot change grants, even for their own scope.
    change(grant,True,fresh,deny)
    partial(grant,[],fresh,deny)
    assert state(grant)==[{'direct_access':False,'inherited_access':False}]
    assert partial_state(grant)==[{'direct_categories':['contacts','tasks'],'inherited_categories':[]}]
    assert ids('gi_real_case_contacts')=={event_contact}
    assert {x['id'] for x in scoped_work('incident',target)}=={event_work}
    assert scoped_work('incident',incidents[1])==[] and scoped_work('case',case)==[]
    assert change(grant,True,other) is True
    assert ids('gi_real_cases')==set() and ids('gi_real_case_contacts')=={event_contact}
    assert change(grant,False,other) is False
    assert ids('gi_real_case_contacts')=={event_contact}
    assert partial(grant,[],other)==[]
    assert scoped_work('incident',target)==[] and ids('gi_real_case_contacts')==set()
    assert change(case_grant,True,other) is True
    assert ids('gi_real_case_contacts')=={contact,event_contact,sibling_contact}
    all_work=scoped_work('case',case)
    assert {x['id'] for x in all_work}=={work,event_work,sibling_work}
    first=scoped_work('case',case,limit=1)
    assert len(first)==1
    remaining=scoped_work('case',case,after=first[0]['id'])
    assert len(remaining)==2
    assert {x['id'] for x in remaining}=={work,event_work,sibling_work}-{first[0]['id']}
    assert change(case_grant,False,other) is False
    assert {x['id'] for x in rpc('gi_real_my_work',{},outsider)}=={event_work,sibling_work}
    assert rpc('gi_real_revoke_work',{'p_id':event_work},chief) is True
    assert {x['id'] for x in rpc('gi_real_my_work',{},outsider)}=={sibling_work}
    assert scoped_work('incident',target,chief)[0]['revoked_at'] is not None
    print('PASS incident contacts/work scope, independent assignment, pagination and revocation',flush=True)
    # Discover only entitled scopes; partial-only access does not disclose descriptions.
    def discover(token,after=None,search=None,limit=50):
        return rpc('gi_real_scope_list',{'p_after':after,'p_search':search,'p_limit':limit},token)
    assert rpc('gi_real_workspace_enabled',{},chief) is True
    assert rpc('gi_real_workspace_enabled',{},candidate) is False
    assert discover(fresh)==[]
    assert discover(candidate)==[]
    assert partial(grant,['photos'],chief)==['photos']
    seen=discover(fresh)
    assert len(seen)==1 and seen[0]['id']==target and not seen[0]['description_visible']
    assert seen[0]['label']=='Įvykis · ribota prieiga'
    assert discover(fresh,search='Synthetic event')==[]
    assert partial(grant,[],chief)==[]
    assert discover(fresh)==[]
    assert len(discover(chief,limit=1))==1
    first=discover(chief,limit=1)[0]
    assert len(discover(chief,after=first['cursor_key']))==4
    print('PASS scoped discovery, no description leakage, pagination and role gate',flush=True)
    # Location permissions follow description, never photo-only grants.
    point_id=str(uuid.uuid4())
    point_args={'p_id':point_id,'p_case':case,'p_description':'Synthetic location event','p_observed':None,'p_points':[[55.1,24.2],[55.2,24.3]]}
    for bad in (None,[[91,24]],[[55,181]],[[55,"24"]],[[55,24]]*21):
        rpc('gi_real_add_incident_with_points',dict(point_args,p_points=bad),chief,deny)
    rpc('gi_real_add_incident_with_points',point_args,fresh,deny)
    assert rpc('gi_real_add_incident_with_points',point_args,chief)==point_id
    assert rpc('gi_real_add_incident_with_points',point_args,other)==point_id
    rpc('gi_real_add_incident_with_points',dict(point_args,p_points=[[55.3,24.4]]),chief,deny)
    sibling_id=str(uuid.uuid4())
    rpc('gi_real_add_incident_with_points',dict(point_args,p_id=sibling_id,p_points=[[55.4,24.5]]),other)
    point_scope=dict(grant,p_target=point_id)
    def locations(token):
        return rows('gi_real_incident_locations',token,'select=incident_id,points&case_id=eq.'+case)
    assert len(locations(chief))==2 and len(locations(other))==2
    assert locations(fresh)==[] and locations(candidate)==[] and locations(outsider)==[]
    partial(point_scope,['photos'],chief)
    assert locations(fresh)==[]
    partial(point_scope,['description'],chief)
    assert locations(fresh)==[{'incident_id':point_id,'points':point_args['p_points']}]
    assert change(case_grant,True,other) is True
    assert len(locations(fresh))==2
    assert change(case_grant,False,other) is False
    assert len(locations(fresh))==1
    partial(point_scope,[],chief)
    assert locations(fresh)==[]
    print('PASS saved coordinates, validation, idempotency, scope isolation and case aggregation',flush=True)
    # Close the gate while a full grant and an independent assignment are live.
    assert change(case_grant,True,other) is True
    assert ids('gi_real_cases')=={case}
    assert file_ids['event'] in ids('gi_real_evidence')
    response=http.get(paths['event'],headers=headers(fresh),timeout=10)
    assert response.ok and response.content==png,response.status_code
    assert {x['id'] for x in rpc('gi_real_my_work',{},outsider)}=={sibling_work}
    # Expense permissions are independent of the live full case grant and staff role alone.
    project, unrelated, expense = (str(uuid.uuid4()) for _ in range(3))
    author, reviewer, nonmember = (str(uuid.UUID(x)) for x in (vol_id, other_id, outsider_id))
    candidate_member=str(uuid.UUID(candidate_id))
    sql(f"INSERT INTO private.gi_real_expense_projects(id,label) VALUES "
        f"('{project}','Synthetic Project A'),('{unrelated}','Synthetic Project B'); "
        "INSERT INTO private.gi_real_expense_members(project_id,user_id,permission) VALUES "
        f"('{project}','{author}','submit'),('{project}','{reviewer}','review'),"
        f"('{project}','{reviewer}','submit'),('{unrelated}','{nonmember}','submit'),"
        f"('{unrelated}','{author}','review'),('{project}','{candidate_member}','submit')")
    # Registry fixtures are separate from schema installation and contain no provider IDs.
    key_a, key_b = 'synthetic-registry-a', 'synthetic-registry-b'
    sql(f"INSERT INTO private.gi_real_project_registry(external_id,project_id,state) VALUES "
        f"('{key_a}','{project}','active'),('{key_b}','{unrelated}','active')")
    for duplicate in (
        f"('{key_a}',NULL,'ambiguous')",
        f"('synthetic-registry-alias','{project}','active')",
    ):
        sql(f"DO $$ BEGIN INSERT INTO private.gi_real_project_registry VALUES {duplicate}; "
            "RAISE EXCEPTION 'Expected duplicate registry binding to fail'; "
            "EXCEPTION WHEN unique_violation THEN NULL; END $$;")

    def resolve(key, permission, token, expected=None):
        return rpc('gi_real_resolve_expense_project',
                   {'p_external_id':key,'p_permission':permission},token,expected)

    assert resolve(key_a,'submit',fresh)==project
    assert resolve(key_a,'review',other)==project
    assert resolve(key_b,'submit',outsider)==unrelated
    assert resolve(key_a,'submit',outsider) is None and resolve(key_b,'submit',fresh) is None
    for token in (fresh,chief,candidate,pending,vol):
        assert resolve(key_a,'review',token) is None
    assert resolve(key_a,'submit',vol) is None  # Pre-suspension session, same member.
    for key in (None,'synthetic-registry-missing',key_a.upper(),'Synthetic Project A'):
        assert resolve(key,'submit',fresh) is None
    assert resolve(key_a,'admin',other) is None
    resolve(key_a,'submit',None,{401,403,404})

    sql(f"UPDATE private.gi_real_project_registry SET state='inactive' WHERE external_id='{key_b}'")
    assert resolve(key_b,'submit',outsider) is None
    sql(f"UPDATE private.gi_real_project_registry SET state='ambiguous',project_id=NULL WHERE external_id='{key_b}'")
    assert resolve(key_b,'submit',outsider) is None
    assert resolve(key_a,'submit',fresh)==project
    sql("UPDATE private.gi_real_case_gate SET expenses_enabled=false WHERE singleton")
    assert resolve(key_a,'submit',fresh) is None and resolve(key_a,'review',other) is None
    assert rpc('gi_real_workspace_enabled',{},chief) is True
    assert rpc('gi_real_expense_workspace_enabled',{},fresh) is False
    sql("UPDATE private.gi_real_case_gate SET expenses_enabled=true,enabled=false WHERE singleton")
    try:
        assert resolve(key_a,'submit',fresh)==project and resolve(key_a,'review',other)==project
        assert rpc('gi_real_expense_workspace_enabled',{},fresh) is True
        assert rpc('gi_real_expense_workspace_enabled',{},chief) is False
        assert rpc('gi_real_workspace_enabled',{},chief) is False
        assert rows('gi_real_cases',chief,'select=id')==[]
        assert rpc('gi_real_my_work',{},outsider)==[]
        rpc('gi_real_create_case',params,chief,deny)
        assert not http.get(paths['event'],headers=headers(fresh),timeout=10).ok
    finally:
        sql("UPDATE private.gi_real_case_gate SET enabled=true WHERE singleton")
    assert resolve(key_a,'submit',fresh)==project
    print('PASS independent expense gate: receipt members remain scoped and sensitive case access remains closed',flush=True)
    # Use an invented opaque ID at the upper bound; keep the restore fixtures unchanged.
    mixed_key='QA_Registry:Fixture.v1'.ljust(180,'x')
    sql(f"UPDATE private.gi_real_project_registry SET external_id='{mixed_key}' WHERE external_id='{key_a}'")
    try:
        assert resolve(mixed_key,'submit',fresh)==project
        assert resolve(mixed_key.lower(),'submit',fresh) is None
        assert resolve(' '+mixed_key,'submit',fresh) is None
        assert resolve(key_a,'submit',fresh) is None
    finally:
        sql(f"UPDATE private.gi_real_project_registry SET external_id='{key_a}' WHERE external_id='{mixed_key}'")
    for invalid in ("''", "repeat('x',181)", "'QA Registry'", "'https://example.test/fixture'"):
        sql(f"DO $$ BEGIN INSERT INTO private.gi_real_project_registry VALUES ({invalid},NULL,'ambiguous'); "
            "RAISE EXCEPTION 'Expected invalid registry identifier to fail'; "
            "EXCEPTION WHEN check_violation THEN NULL; END $$;")
    print('PASS synthetic registry exact lookup, unique bindings, membership isolation and fail-closed states',flush=True)

    def expense_projects(token):
        return rpc('gi_real_my_expense_projects',{},token)
    project_a={'project_id':project,'label':'Synthetic Project A','can_submit':True,'can_review':False,
               'is_default':False,'auto_approve_own':False}
    assert expense_projects(fresh)==[project_a]
    assert expense_projects(other)==[dict(project_a,can_review=True)]
    assert expense_projects(outsider)==[{'project_id':unrelated,'label':'Synthetic Project B',
                                        'can_submit':True,'can_review':False,'is_default':False,'auto_approve_own':False}]
    for t in (chief,candidate,pending):
        assert expense_projects(t)==[]
    rpc('gi_real_my_expense_projects',{},None,{401,403,404})
    submit_expense='gi_real_submit_expense'
    review_expense='gi_real_review_expense'
    list_expenses='gi_real_project_expenses'
    submission={'p_project':project,'p_id':expense,'p_amount_eur_cents':1250,
                'p_description':'Synthetic travel cost','p_png_base64':base64.b64encode(png).decode('ascii')}
    decision={'p_project':project,'p_id':expense,'p_decision':'accepted','p_note':'Synthetic receipt checked'}
    def expenses(token, project_id=project, expense_id=None):
        return rpc(list_expenses,{'p_project':project_id,'p_id':expense_id,'p_after':None},token)
    rpc(submit_expense,submission,outsider,deny)
    rpc(submit_expense,dict(submission,p_project=unrelated),fresh,deny)
    rpc(submit_expense,dict(submission,p_amount_eur_cents=0),fresh,deny)
    rpc(submit_expense,dict(submission,p_png_base64='YWJj'),fresh,deny)
    assert rpc(submit_expense,submission,fresh)==expense
    assert rpc(submit_expense,submission,fresh)==expense
    rpc(submit_expense,dict(submission,p_amount_eur_cents=1251),fresh,deny)
    rpc(submit_expense,submission,other,deny)  # Another author cannot claim the same request ID.
    listing=expenses(other)
    assert len(listing)==1 and listing[0]['id']==expense and listing[0]['state']=='submitted'
    assert 'png_base64' not in listing[0] and listing[0]['amount_eur_cents']==1250
    for t in (fresh,other):
        assert base64.b64decode(expenses(t,expense_id=expense)[0]['png_base64'])==png
    for t in (outsider,candidate,chief):
        assert expenses(t)==[] and expenses(t,expense_id=expense)==[]
    assert expenses(outsider,unrelated,expense)==[] and expenses(other,unrelated,expense)==[]
    rpc(list_expenses,{'p_project':project,'p_id':expense,'p_after':None},None,{401,403,404})
    rpc(review_expense,decision,fresh,deny)
    rpc(review_expense,decision,chief,deny)
    rpc(review_expense,dict(decision,p_project=unrelated),other,deny)
    own_expense=str(uuid.uuid4())
    assert rpc(submit_expense,dict(submission,p_id=own_expense),other)==own_expense
    assert expenses(fresh,expense_id=own_expense)==[]
    rpc(review_expense,dict(decision,p_id=own_expense),other,deny)
    assert expenses(other,expense_id=own_expense)[0]['state']=='submitted'
    assert rpc(review_expense,decision,other) is True
    assert rpc(review_expense,decision,other) is True
    rpc(review_expense,dict(decision,p_decision='declined'),other,deny)
    reviewed,=expenses(fresh,expense_id=expense)
    assert reviewed['state']=='accepted' and reviewed['reviewed_at']
    assert reviewed['review_note']==decision['p_note'] and 'reviewer_id' not in reviewed
    assert expenses(other,expense_id=expense)[0]['reviewer_id']==other_id
    # Same bytes under another author, and retries of the same ID, do not make a match.
    assert reviewed['duplicate_original'] is False
    assert expenses(other,expense_id=expense)[0]['duplicate_original'] is False
    assert expenses(other,expense_id=own_expense)[0]['duplicate_original'] is False
    submit_receipt='gi_real_submit_expense_receipt'
    repeat_id=str(uuid.uuid4())
    encoded=submission['p_png_base64']
    repeat={'p_project':project,'p_id':repeat_id,'p_amount_eur_cents':825,
            'p_purpose':'Different purpose, same original','p_receipt_base64':encoded[:16]+'\n'+encoded[16:],
            'p_mime':'image/png','p_filename':'Renamed.png','p_request_compensation':False}
    assert rpc(submit_receipt,repeat,fresh)==repeat_id
    for token in (fresh,other):
        listing={row['id']:row for row in expenses(token)}
        assert listing[expense]['duplicate_original'] is True
        assert listing[repeat_id]['duplicate_original'] is True
        assert all('receipt_sha256' not in row and 'receipt_base64' not in row for row in listing.values())
        detail,=expenses(token,expense_id=repeat_id)
        assert detail['duplicate_original'] is True and 'receipt_sha256' not in detail
        assert base64.b64decode(detail['receipt_base64'],validate=True)==png
    assert expenses(other,expense_id=own_expense)[0]['duplicate_original'] is False
    assert expenses(outsider,expense_id=repeat_id)==[]
    sql(f"INSERT INTO private.gi_real_expense_members(project_id,user_id,permission) VALUES ('{unrelated}','{author}','submit')")
    assert rpc(submit_receipt,dict(repeat,p_project=unrelated),fresh)==repeat_id
    assert expenses(fresh,unrelated,repeat_id)[0]['duplicate_original'] is False
    sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{unrelated}' AND user_id='{author}' AND permission='submit'")
    def receipt_base64(data):
        return base64.b64encode(data).decode('ascii')
    # Marker fixtures exercise acceptance and exact bytes, not rendering or scanning.
    jpeg=b'\xff\xd8\xff\xe0Synthetic JPEG fixture\x00\xff\xd9'
    receipts={}
    for mime,filename,data,wants_compensation in (
        ('image/jpeg','Original travel.jpg',jpeg,False),
        ('image/png','Original parking.png',png,True),
        ('application/pdf','Original fare.pdf',pdf_bytes,True),
    ):
        rid=str(uuid.uuid4())
        payload={'p_project':project,'p_id':rid,'p_amount_eur_cents':2475,
                 'p_purpose':'Synthetic receipt purpose','p_receipt_base64':receipt_base64(data),
                 'p_mime':mime,'p_filename':filename,'p_request_compensation':wants_compensation}
        receipts[mime]=payload
        assert rpc(submit_receipt,payload,fresh)==rid
        assert rpc(submit_receipt,payload,fresh)==rid
        rpc(submit_receipt,payload,other,deny)
        for t in (fresh,other):
            detail,=expenses(t,expense_id=rid)
            assert (detail['receipt_mime'],detail['receipt_filename'],detail['request_compensation'],
                    detail['amount_eur_cents'],detail['purpose'])==(mime,filename,wants_compensation,2475,payload['p_purpose'])
            assert base64.b64decode(detail['receipt_base64'],validate=True)==data
            assert ('png_base64' in detail)==(mime=='image/png')
        assert expenses(outsider,expense_id=rid)==[] and expenses(chief,expense_id=rid)==[]
    for t in (fresh,other):
        listing=expenses(t)
        assert {p['p_id'] for p in receipts.values()} <= {row['id'] for row in listing}
        assert all('receipt_base64' not in row and 'png_base64' not in row for row in listing)
    pdf_receipt=receipts['application/pdf']
    for changes in ({'p_filename':'Renamed.pdf'}, {'p_request_compensation':False},
                    {'p_amount_eur_cents':2476}, {'p_purpose':'Different purpose'},
                    {'p_receipt_base64':receipt_base64(pdf_bytes+b'\n')},
                    {'p_mime':'image/jpeg','p_receipt_base64':receipt_base64(jpeg)}):
        rpc(submit_receipt,dict(pdf_receipt,**changes),fresh,deny)
    bad_id=str(uuid.uuid4())
    bad=dict(pdf_receipt,p_id=bad_id)
    rpc(submit_receipt,bad,outsider,deny)
    rpc(submit_receipt,bad,None,{401,403,404})
    for changes in ({'p_mime':'image/webp'}, {'p_mime':'image/png'}, {'p_filename':'../fare.pdf'},
                    {'p_receipt_base64':'!!!!'}, {'p_receipt_base64':''},
                    {'p_receipt_base64':receipt_base64(pdf_bytes.ljust(65537,b' '))},
                    {'p_amount_eur_cents':0}, {'p_purpose':' '}, {'p_request_compensation':None}):
        rpc(submit_receipt,dict(bad,**changes),fresh,deny)
    assert expenses(other,expense_id=bad_id)==[]
    max_bytes=pdf_bytes.ljust(65536,b' ')
    assert rpc(submit_receipt,dict(bad,p_receipt_base64=receipt_base64(max_bytes)),fresh)==bad_id
    assert base64.b64decode(expenses(other,expense_id=bad_id)[0]['receipt_base64'],validate=True)==max_bytes
    # Valid RGB PNG with deterministic, poorly compressible synthetic pixels.
    import hashlib
    import random
    import struct
    import zlib

    def chunk(kind,data):
        return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data))

    rng=random.Random(2718)
    pixels=b''.join(b'\0'+rng.randbytes(192*3) for _ in range(160))
    original=(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',192,160,8,2,0,0,0))
              +chunk(b'IDAT',zlib.compress(pixels))+chunk(b'IEND',b''))
    assert 65536<len(original)<10485760
    reserve='gi_real_reserve_receipt'
    finalize='gi_real_finalize_receipt'
    storage_base=BASE+'/storage/v1/object/'
    bucket='gi-real-receipts/'
    reservation=dict(p_project=project,p_id=str(uuid.uuid4()),p_filename='Synthetic receipt.png',
                     p_mime='image/png',p_size=len(original),p_sha256=hashlib.sha256(original).hexdigest())
    rpc(reserve,reservation,outsider,deny)
    for changes in ({'p_size':10485761},{'p_mime':'image/webp'},{'p_sha256':'invalid'}):
        rpc(reserve,dict(reservation,**changes),fresh,deny)
    for n in range(3):
        draft_receipt=dict(reservation,p_id=str(uuid.uuid4()),p_size=len(original)+(n==2))
        rid=draft_receipt['p_id']
        payload=dict(p_project=project,p_id=rid,p_amount_eur_cents=2475,
                     p_purpose='Synthetic Storage receipt',p_request_compensation=False)
        path=rpc(reserve,draft_receipt,fresh)
        assert rpc(reserve,draft_receipt,fresh)==path
        rpc(reserve,dict(draft_receipt,p_filename='Renamed.png'),fresh,deny)
        rpc(reserve,draft_receipt,other,deny)
        rpc(finalize,payload,fresh,deny)
        assert expenses(other,expense_id=rid)==[]
        url=storage_base+bucket+path
        assert not http.post(url,headers=headers(other),data=original,timeout=10).ok
        assert not http.post(storage_base+'upload/sign/'+bucket+path,
                             headers=headers(fresh),json={},timeout=10).ok
        uploaded=http.post(url,headers=headers(fresh),data=original,timeout=10)
        assert uploaded.ok,(uploaded.status_code,uploaded.text[:200])
        # Model a lost upload response: retry the same POST without overwriting,
        # then finish the original reservation through finalize below.
        assert not http.post(url,headers=headers(fresh),data=original,timeout=10).ok
        assert not http.post(url,headers={**headers(fresh),'x-upsert':'true'},data=png,timeout=10).ok
        assert not http.get(url,headers=headers(outsider),timeout=10).ok
        rpc(finalize,payload,other,deny)
        if n==2:
            rpc(finalize,payload,fresh,deny)
            assert expenses(other,expense_id=rid)==[]
            continue
        assert rpc(finalize,payload,fresh)==rid
        assert rpc(finalize,payload,fresh)==rid
        rpc(finalize,dict(payload,p_amount_eur_cents=2476),fresh,deny)
        detail,=expenses(other,expense_id=rid)
        assert detail['receipt_storage'] is True and detail['receipt_size']==len(original)
        assert detail['duplicate_claimed_sha256'] is bool(n) and detail['duplicate_original'] is False
        assert 'receipt_base64' not in detail and 'receipt_claimed_sha256' not in detail
        assert expenses(outsider,expense_id=rid)==[]
    # Keep the PNG valid at each byte boundary using a private ancillary chunk.
    limit=10*1024*1024
    def sized_png(size):
        return original[:-12]+chunk(b'raNd',bytes(size-len(original)-12))+original[-12:]

    for size in (limit-1,limit):
        data=sized_png(size)
        assert len(data)==size
        rid=str(uuid.uuid4())
        path=rpc(reserve,dict(reservation,p_id=rid,p_size=size,
                              p_sha256=hashlib.sha256(data).hexdigest()),fresh)
        url=storage_base+bucket+path
        if size==limit:
            over=http.post(url,headers=headers(fresh),data=sized_png(limit+1),timeout=30)
            assert not over.ok,over.status_code
        uploaded=http.post(url,headers=headers(fresh),data=data,timeout=30)
        assert uploaded.ok,(size,uploaded.status_code,uploaded.text[:200])
        assert rpc(finalize,dict(payload,p_id=rid),fresh)==rid
        assert expenses(other,expense_id=rid)[0]['receipt_size']==size
    boundary_url=url
    def check_original(object_url,token,data):
        response=http.get(object_url,headers=headers(token),timeout=30)
        assert response.status_code==200 and response.content==data,response.status_code

    def deny_original(object_url,token):
        response=http.get(object_url,headers=headers(token) if token else {'apikey':KEY},timeout=10)
        assert 400<=response.status_code<500,response.status_code

    listing=expenses(other)
    assert all('receipt_storage_path' not in row for row in listing)
    stored=[row for row in listing if row.get('receipt_storage')]
    assert sorted(row['receipt_size'] for row in stored)==[len(original),len(original),limit-1,limit]
    for row in stored:
        size=row['receipt_size']
        data=original if size==len(original) else sized_png(size)
        for t in (fresh,other):
            detail,=expenses(t,expense_id=row['id'])
            check_original(storage_base+bucket+detail['receipt_storage_path'],t,data)
    for t in (outsider,chief,None):
        deny_original(boundary_url,t)
    for t in (fresh,other,outsider):
        replaced=http.put(boundary_url,headers=headers(t),data=png,timeout=10)
        deleted=http.delete(boundary_url,headers=headers(t),timeout=10)
        assert 400<=replaced.status_code<500 and 400<=deleted.status_code<500
    signed=http.post(storage_base+'sign/'+bucket+path,headers=headers(other),json={'expiresIn':60},timeout=10)
    assert 400<=signed.status_code<500,signed.status_code
    check_original(boundary_url,other,sized_png(limit))

    # Reuse the known matching claim while changing only one scope dimension at a time.
    sql(f"INSERT INTO private.gi_real_expense_members(project_id,user_id,permission) VALUES ('{unrelated}','{author}','submit')")
    for scoped_project, token, expected_author in ((project, other, reviewer), (unrelated, fresh, author)):
        scoped_id=str(uuid.uuid4())
        scoped_path=rpc(reserve,dict(reservation,p_project=scoped_project,p_id=scoped_id),token)
        uploaded=http.post(storage_base+bucket+scoped_path,headers=headers(token),data=original,timeout=10)
        assert uploaded.ok,uploaded.status_code
        assert rpc(finalize,dict(payload,p_project=scoped_project,p_id=scoped_id),token)==scoped_id
        scoped_detail,=expenses(token,scoped_project,scoped_id)
        assert scoped_detail['author_id']==expected_author and scoped_detail['project_id']==scoped_project
        assert scoped_detail['duplicate_claimed_sha256'] is False,(scoped_project,expected_author)
    sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{unrelated}' AND user_id='{author}' AND permission='submit'")

    # Each object exists before finalize. A different allowed MIME isolates the metadata check.
    for mime,filename,data,recorded_mime in (
        ('image/jpeg','Synthetic.jpg',jpeg,'image/jpeg'),
        ('application/pdf','Synthetic.pdf',pdf_bytes,'application/pdf'),
        ('application/pdf','Mismatch.pdf',original,'image/png'),
    ):
        file_id=str(uuid.uuid4())
        file_path=rpc(reserve,dict(reservation,p_id=file_id,p_filename=filename,p_mime=mime,
                                  p_size=len(data),p_sha256=hashlib.sha256(data).hexdigest()),fresh)
        file_url=storage_base+bucket+file_path
        uploaded=http.post(file_url,headers={**headers(fresh),'Content-Type':recorded_mime},data=data,timeout=10)
        assert uploaded.ok,uploaded.status_code
        for t in (fresh,other):
            deny_original(file_url,t)
        args=dict(payload,p_id=file_id)
        if mime!=recorded_mime:
            rpc(finalize,args,fresh,deny)
            assert expenses(other,expense_id=file_id)==[]
        else:
            assert rpc(finalize,args,fresh)==file_id
            check_original(file_url,other,data)

    # Leave the route, membership, and gate unchanged while revoking the mapping.
    workspace_submit='gi_real_submit_workspace_receipt'
    workspace_projects='gi_real_workspace_receipt_projects'
    sql(f"INSERT INTO private.gi_real_receipt_routes(project_id,user_id,route_key) VALUES "
        f"('{project}','{author}','synthetic-registry-route')")
    author_vehicle,reviewer_vehicle,inactive_vehicle,other_vehicle=(str(uuid.uuid4()) for _ in range(4))
    sql(f"INSERT INTO private.gi_real_receipt_vehicles(project_id,vehicle_id,owner_id,label,active) VALUES "
        f"('{project}','{author_vehicle}','{author}','Synthetic author vehicle',true),"
        f"('{project}','{reviewer_vehicle}','{reviewer}','Synthetic reviewer vehicle',true),"
        f"('{unrelated}','{other_vehicle}','{author}','Synthetic other project vehicle',true); "
        f"INSERT INTO private.gi_real_receipt_vehicles(project_id,vehicle_id,owner_id,label) VALUES "
        f"('{project}','{inactive_vehicle}','{author}','Synthetic inactive vehicle');")
    def vehicles(token, project_id=project, expected=None):
        return rpc('gi_real_workspace_receipt_vehicles',{'p_project':project_id},token,expected)
    author_choices=[{'vehicle_id':author_vehicle,'label':'Synthetic author vehicle'}]
    assert vehicles(fresh)==author_choices and vehicles(fresh,unrelated)==[]
    assert vehicles(other)==[]  # Has submit membership and a vehicle, but no route.
    assert vehicles(outsider)==[] and vehicles(vol)==[]
    vehicles(None,expected={401,403,404})
    reviewer_route=f"project_id='{project}' AND user_id='{reviewer}'"
    sql(f"INSERT INTO private.gi_real_receipt_routes VALUES ('{project}','{reviewer}','synthetic-reviewer-route')")
    try:
        assert vehicles(other)==[{'vehicle_id':reviewer_vehicle,'label':'Synthetic reviewer vehicle'}]
        assert vehicles(fresh)==author_choices
        sql("UPDATE private.gi_real_case_gate SET enabled=false,expenses_enabled=false WHERE singleton")
        assert vehicles(fresh)==[] and vehicles(other)==[]
    finally:
        sql(f"UPDATE private.gi_real_case_gate SET enabled=true,expenses_enabled=true WHERE singleton; "
            f"DELETE FROM private.gi_real_receipt_routes WHERE {reviewer_route}")
    assert vehicles(fresh)==author_choices
    print('PASS Workspace vehicle choices isolate owners and require active vehicles, routes and an open gate',flush=True)
    receipt_date={'receipt_confirmed':True,'receipt_on':'2026-01-03'}
    routed=dict(pdf_receipt,p_id=str(uuid.uuid4()),p_expected_user=author,p_kind='non_fuel',p_travel=receipt_date)
    fuel_id,alternate_vehicle=(str(uuid.uuid4()) for _ in range(2))
    sql(f"INSERT INTO private.gi_real_receipt_vehicles VALUES "
        f"('{project}','{alternate_vehicle}','{author}','Synthetic second author vehicle',true)")
    fuel_fields=dict(receipt_date,confirmed=True,travel_on='2026-01-02',origin='Synthetic A',
                     destination='Synthetic B',distance_m=12000,fuel_litres=12.345,vehicle_id=author_vehicle)
    fuel=dict(routed,p_id=fuel_id,p_kind='fuel',p_travel=fuel_fields)
    for changed in ({'receipt_confirmed':False},{'receipt_on':'2026-02-30'}, {'receipt_on':None},
                    {'fuel_litres':None},{'fuel_litres':0},{'fuel_litres':'12.345'},{'fuel_litres':1.0001},
                    {'vehicle_id':None},{'vehicle_id':reviewer_vehicle},
                    {'vehicle_id':inactive_vehicle},{'vehicle_id':other_vehicle}):
        rpc(workspace_submit,dict(fuel,p_travel=dict(fuel_fields,**changed)),fresh,{400})
        assert expenses(other,expense_id=fuel_id)==[]
    for invalid in (None,{},dict(receipt_date,fuel_litres=1)):
        rpc(workspace_submit,dict(routed,p_travel=invalid),fresh,{400})
        assert expenses(other,expense_id=routed['p_id'])==[]
    assert rpc(workspace_submit,fuel,fresh)==fuel_id
    saved_fuel=expenses(other,expense_id=fuel_id)
    for changed in ({'receipt_on':'2026-01-04'},{'fuel_litres':12.346},{'vehicle_id':alternate_vehicle}):
        rpc(workspace_submit,dict(fuel,p_travel=dict(fuel_fields,**changed)),fresh,{400})
        assert expenses(other,expense_id=fuel_id)==saved_fuel
    assert rpc(workspace_submit,fuel,fresh)==fuel_id and expenses(other,expense_id=fuel_id)==saved_fuel
    assert sql(f"SELECT private.gi_real_claim_receipt_delivery('{project}','{fuel_id}') IS NULL")=='t'
    assert rpc(review_expense,dict(decision,p_id=fuel_id),other) is True
    sql(f"DO $$ DECLARE job jsonb:=private.gi_real_claim_receipt_delivery('{project}','{fuel_id}'); BEGIN "
        f"IF job->>'owner_id' IS DISTINCT FROM '{author}' OR job->>'vehicle_id' IS DISTINCT FROM '{author_vehicle}' "
        "OR job->>'receipt_on' IS DISTINCT FROM '2026-01-03' OR job->'travel'->>'travel_on' IS DISTINCT FROM '2026-01-02' "
        "OR job->'fuel_litres' IS DISTINCT FROM '12.345'::jsonb "
        f"OR job->>'journey_id' IS DISTINCT FROM '{saved_fuel[0]['delivery']['journey_id']}' "
        "THEN RAISE EXCEPTION 'Claim must retain the verified fuel intake snapshot'; END IF; END $$;")
    print('PASS routed receipt date confirmation, verified fuel vehicle, litres and immutable replay snapshot',flush=True)
    from travel_intake import check_route_purpose_contract
    check_route_purpose_contract(sql, fresh, fuel, DB)
    # Exercise recovery through its private entry point, not the lower-level claim helper.
    scope=f"'{project}','{author}','synthetic-registry-route','{key_a}'"
    due=f'private.gi_real_claim_due_original({scope})'
    run_original=f"private.gi_real_run_original('{project}','{fuel_id}','{author}'"
    sql(f"""DO $$
    DECLARE old_lease uuid; l uuid; j jsonb; marker jsonb; binding text:=repeat('a',64);
      sheet jsonb:=jsonb_build_object('spreadsheetId','SyntheticRecoveryBook');
      receipt_key text:='["receipt-workspace:v1","expense","{project}_{fuel_id}"]';
      drive_id text:='Recovery_'||gen_random_uuid()::text;
    BEGIN
      IF EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS roles(role_name)
        WHERE has_function_privilege(role_name::name,'private.gi_real_claim_due_original(uuid,uuid,text,text)','EXECUTE')) THEN
        RAISE EXCEPTION 'Recovery claim exposed to an API role';
      END IF;
      INSERT INTO private.gi_real_receipt_fuel_sheets VALUES
        ('{project}','{author}','synthetic-registry-route',true,sheet);
      SELECT lease_id INTO STRICT old_lease FROM private.gi_real_receipt_delivery
        WHERE (project_id,receipt_id)=('{project}'::uuid,'{fuel_id}'::uuid);
      IF old_lease IS NULL OR {due} IS NOT NULL THEN RAISE EXCEPTION 'Live lease recovered early'; END IF;
      UPDATE private.gi_real_receipt_delivery SET lease_until=clock_timestamp()-interval '1 second'
        WHERE (project_id,receipt_id)=('{project}'::uuid,'{fuel_id}'::uuid);
      IF private.gi_real_claim_due_original('{project}','{author}','synthetic-registry-route','wrong-registry') IS NOT NULL
         OR private.gi_real_claim_due_original('{project}','{reviewer}','synthetic-registry-route','{key_a}') IS NOT NULL THEN
        RAISE EXCEPTION 'Recovery accepted a foreign scope';
      END IF;
      UPDATE private.gi_real_receipt_vehicles SET active=false WHERE project_id='{project}' AND vehicle_id='{author_vehicle}';
      IF {due} IS NOT NULL THEN RAISE EXCEPTION 'Recovery accepted revoked vehicle'; END IF;
      UPDATE private.gi_real_receipt_vehicles SET active=true WHERE project_id='{project}' AND vehicle_id='{author_vehicle}';
      j:={due}; l:=(j->>'lease_id')::uuid;
      IF j->>'receipt_id' IS DISTINCT FROM '{fuel_id}' OR l IS NULL OR l=old_lease
         OR {run_original},old_lease,'pin','["SyntheticDrive","SyntheticRoot"]') IS NOT NULL
         OR {run_original},l,'pin','["SyntheticDrive","SyntheticRoot"]') IS DISTINCT FROM 'true'::jsonb
         OR {run_original},l,'fuel_target',NULL) IS DISTINCT FROM sheet THEN
        RAISE EXCEPTION 'Expired lease was not safely replaced and pinned';
      END IF;
      IF {run_original},l,'retry',NULL) IS DISTINCT FROM 'true'::jsonb OR {due} IS NOT NULL THEN
        RAISE EXCEPTION 'Recovery ignored retry backoff';
      END IF;
      UPDATE private.gi_real_receipt_delivery SET retry_after=clock_timestamp()-interval '1 second'
        WHERE (project_id,receipt_id)=('{project}'::uuid,'{fuel_id}'::uuid);
      UPDATE private.gi_real_receipt_fuel_sheets SET active=false WHERE project_id='{project}' AND owner_id='{author}';
      IF {due} IS NOT NULL THEN RAISE EXCEPTION 'Recovery accepted revoked sheet'; END IF;
      UPDATE private.gi_real_receipt_fuel_sheets SET active=true WHERE project_id='{project}' AND owner_id='{author}';
      j:={due}; old_lease:=l; l:=(j->>'lease_id')::uuid;
      IF l IS NULL OR l=old_lease THEN RAISE EXCEPTION 'Due retry was not reclaimed'; END IF;
      marker:={run_original},l,'reserve_sheet',jsonb_build_object('book','SyntheticRecoveryBook','binding',binding));
      IF marker->>'id' IS NULL OR {run_original},l,'reserve',jsonb_build_object('key',receipt_key,'id',drive_id,
          'binding',jsonb_build_array('SyntheticDrive','SyntheticRoot','SyntheticMonth',j->>'receipt_on',
                                      j->>'mime',j->'size',j->>'sha256')::text))->>'id' IS DISTINCT FROM drive_id
         OR {run_original},l,'checkpoint_drive',jsonb_build_object('id',drive_id)) IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Recovered fuel job failed to reserve and checkpoint';
      END IF;
      IF {run_original},l,'finish_sheets',jsonb_build_object('id',0,'binding',binding)) IS NOT NULL THEN
        RAISE EXCEPTION 'Recovered fuel job accepted wrong marker';
      END IF;
      -- Keep the existing terminal success check; roll back only the exhaustion scenario.
      DECLARE
        prior_lease uuid:=l;
        next_job jsonb;
      BEGIN
        FOR attempt IN 4..5 LOOP
          UPDATE private.gi_real_receipt_delivery SET lease_until=clock_timestamp()-interval '1 second'
            WHERE project_id='{project}' AND receipt_id='{fuel_id}';
          next_job:=CASE WHEN attempt=4 THEN {run_original},NULL,'claim',NULL) ELSE {due} END;
          IF next_job->>'receipt_id' IS DISTINCT FROM '{fuel_id}' OR next_job->>'lease_id' IS NULL
             OR next_job->>'lease_id'=prior_lease::text OR next_job->>'drive_ref' IS DISTINCT FROM drive_id
             OR NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery
               WHERE project_id='{project}' AND receipt_id='{fuel_id}' AND attempt_count=attempt) THEN
            RAISE EXCEPTION 'Direct and scheduled leases must share the counter and preserve the Drive checkpoint';
          END IF;
          prior_lease:=(next_job->>'lease_id')::uuid;
        END LOOP;
        UPDATE private.gi_real_receipt_delivery SET lease_until=clock_timestamp()-interval '1 second'
          WHERE project_id='{project}' AND receipt_id='{fuel_id}';
        IF {run_original},NULL,'claim',NULL) IS NOT NULL OR {due} IS NOT NULL
           OR NOT EXISTS(SELECT 1 FROM private.gi_real_receipt_delivery
             WHERE project_id='{project}' AND receipt_id='{fuel_id}' AND attempt_count=5
               AND drive_ref=drive_id AND drive_stored_at IS NOT NULL AND lease_id=prior_lease) THEN
          RAISE EXCEPTION 'An expired fifth lease must not be reclaimed or lose its Drive checkpoint';
        END IF;
        RAISE SQLSTATE 'GX001' USING MESSAGE='Rollback synthetic attempt exhaustion scenario';
      EXCEPTION WHEN SQLSTATE 'GX001' THEN NULL;
      END;
      IF {run_original},l,'finish_sheets',marker) IS DISTINCT FROM 'true'::jsonb OR {due} IS NOT NULL THEN
        RAISE EXCEPTION 'Verified fuel completion was not terminal';
      END IF;
    END $$;""")
    assert expenses(other,expense_id=fuel_id)[0]['delivery']['state']=='sheets_recorded'
    print('PASS private receipt recovery: exact scope, due retry, expired lease, mapping revocation and terminal marker',flush=True)

    journey=saved_fuel[0]['delivery']['journey_id']
    linked_id=str(uuid.uuid4())
    linked=dict(fuel,p_id=linked_id,p_receipt_base64=receipt_base64(pdf_bytes+b'\n'),
                p_travel=dict(fuel_fields,journey_id=journey,receipt_on='2026-02-01',fuel_litres=8.25))
    assert rpc(workspace_submit,linked,fresh)==linked_id
    assert rpc(workspace_submit,linked,fresh)==linked_id
    linked_row,=expenses(fresh,expense_id=linked_id)
    assert linked_row['delivery']['journey_id']==journey
    assert base64.b64decode(linked_row['receipt_base64'])==pdf_bytes+b'\n'
    rpc(workspace_submit,dict(linked,p_travel=fuel_fields | {'receipt_on':'2026-02-01','fuel_litres':8.25}),fresh,{400})
    rejected_id=str(uuid.uuid4())
    for changes in ({'distance_m':13000},{'vehicle_id':alternate_vehicle},{'journey_id':str(uuid.uuid4())}):
        rpc(workspace_submit,dict(linked,p_id=rejected_id,p_travel=dict(linked['p_travel'],**changes)),fresh,{400})
        assert expenses(fresh,expense_id=rejected_id)==[]
    sql(f"INSERT INTO private.gi_real_receipt_routes VALUES ('{project}','{reviewer}','synthetic-registry-route')")
    try:
        foreign=dict(linked,p_id=rejected_id,p_expected_user=reviewer,
                     p_travel=dict(linked['p_travel'],vehicle_id=reviewer_vehicle))
        rpc(workspace_submit,foreign,other,{400})
        assert expenses(other,expense_id=rejected_id)==[]
    finally:
        sql(f"DELETE FROM private.gi_real_receipt_routes WHERE {reviewer_route}")
    standalone=dict(fuel,p_id=str(uuid.uuid4()))
    assert rpc(workspace_submit,standalone,fresh)==standalone['p_id']
    standalone_journey=expenses(fresh,expense_id=standalone['p_id'])[0]['delivery']['journey_id']
    assert standalone_journey and standalone_journey!=journey
    rpc(workspace_submit,dict(linked,p_travel=dict(linked['p_travel'],journey_id=standalone_journey)),fresh,{400})
    assert expenses(fresh,expense_id=linked_id)==[linked_row]

    assert rpc(review_expense,dict(decision,p_id=linked_id),other) is True
    linked_worker=f"private.gi_real_run_original('{project}','{linked_id}','{author}'"
    sql(f"""BEGIN;
    DO $$
    DECLARE j jsonb:={linked_worker},NULL,'claim',NULL); l uuid:=(j->>'lease_id')::uuid;
      existing jsonb;
    BEGIN
      IF l IS NULL OR j->>'journey_id' IS DISTINCT FROM '{journey}'
         OR j->>'receipt_on' IS DISTINCT FROM '2026-02-01'
         OR j->'fuel_litres' IS DISTINCT FROM '8.25'::jsonb
         OR {linked_worker},l,'pin','["SyntheticDrive","SyntheticRoot"]') IS DISTINCT FROM 'true'::jsonb
         OR {linked_worker},l,'fuel_target',NULL) IS NULL THEN
        RAISE EXCEPTION 'Linked claim lost its distinct receipt snapshot or shared journey';
      END IF;
      SELECT jsonb_build_object('id',marker_id,'binding',binding) INTO STRICT existing
        FROM private.gi_real_receipt_sheet_markers
        WHERE (project_id,owner_id,journey_id)=('{project}'::uuid,'{author}'::uuid,'{journey}'::uuid);
      IF {linked_worker},l,'reserve_sheet',jsonb_build_object('book','SyntheticRecoveryBook',
           'binding',existing->>'binding')) IS DISTINCT FROM existing THEN
        RAISE EXCEPTION 'Linked receipt did not reuse the existing journey marker';
      END IF;
    END $$;
    ROLLBACK;""")
    print('PASS Workspace intake: distinct originals share only an explicitly selected scoped journey and its durable marker',flush=True)
    blocked=dict(routed,p_id=str(uuid.uuid4()))
    assert rpc(workspace_projects,{},fresh)==[project]
    assert rpc(workspace_submit,routed,fresh)==routed['p_id']
    assert rpc(workspace_submit,routed,fresh)==routed['p_id']
    assert rpc(review_expense,dict(decision,p_id=routed['p_id']),other) is True
    queued,=expenses(other,expense_id=routed['p_id'])
    assert queued['delivery']['state']=='submitted'
    trigger={'p_project':project,'p_receipt':routed['p_id']}
    assert rpc('gi_real_can_trigger_receipt',trigger,fresh) is True
    for token in (other,outsider,vol):
        assert rpc('gi_real_can_trigger_receipt',trigger,token) is False
    assert rpc('gi_real_can_trigger_receipt',dict(trigger,p_project=unrelated),fresh) is False
    terminal_id=str(uuid.uuid4())
    assert rpc(workspace_submit,dict(routed,p_id=terminal_id),fresh)==terminal_id
    assert rpc(review_expense,dict(decision,p_id=terminal_id),other) is True
    sql(f"""DO $$
    DECLARE j jsonb; l uuid; reserved jsonb; folder jsonb; b text;
      allocation text:='["receipt-workspace:v1","expense","{project}_{terminal_id}"]';
      foreign_allocation text:='["receipt-workspace:v1","expense","{project}_{routed['p_id']}"]';
    BEGIN
      IF has_function_privilege('authenticated','private.gi_real_run_original(uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE')
         OR has_function_privilege('service_role','private.gi_real_run_original(uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') THEN
        RAISE EXCEPTION 'Worker function exposed';
      END IF;
      j:=private.gi_real_run_original('{project}','{terminal_id}','{author}',NULL,'claim',NULL);
      l:=(j->>'lease_id')::uuid;
      IF l IS NULL OR private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'pin',
          '["SyntheticDrive","SyntheticRoot"]') IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Expected a pinned live claim';
      END IF;
      b:=jsonb_build_array('SyntheticDrive','SyntheticRoot','SyntheticMonth',j->>'receipt_on',
        j->>'mime',j->'size',j->>'sha256')::text;
      IF private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'reserve',
          jsonb_build_object('key',foreign_allocation,'binding',b,'id','Foreign_'||l::text)) IS NOT NULL
         OR private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'reserve',
          jsonb_build_object('key',allocation,'binding',replace(b,j->>'sha256',repeat('0',64)),
            'id','BadHash_'||l::text)) IS NOT NULL THEN
        RAISE EXCEPTION 'Worker accepted a foreign key or a changed source binding';
      END IF;
      folder:=private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'reserve',
        jsonb_build_object('key','["receipt-workspace:v1","folder","SyntheticDrive","SyntheticRoot","2026 m."]',
          'binding','["application/vnd.google-apps.folder"]','id','Folder_'||l::text));
      IF folder->>'id' IS NULL THEN RAISE EXCEPTION 'Expected a scoped folder reservation'; END IF;
      reserved:=private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'reserve',
        jsonb_build_object('key',allocation,'binding',b,'id','Terminal_'||l::text));
      IF reserved->>'id' IS DISTINCT FROM 'Terminal_'||l::text OR reserved->>'binding' IS DISTINCT FROM b THEN
        RAISE EXCEPTION 'Allocation not recorded';
      END IF;
      IF private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'reserve',
          jsonb_build_object('key',allocation,'binding',b,'id','Unused_'||l::text)) IS DISTINCT FROM reserved
         OR private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'reserve',
          jsonb_build_object('key',allocation,'binding',replace(b,'SyntheticMonth','OtherMonth'))) IS NOT NULL THEN
        RAISE EXCEPTION 'Allocation was overwritten or returned for a changed binding';
      END IF;
      IF private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'finish',
          jsonb_build_object('id',folder->>'id')) IS NOT NULL
         OR private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'finish',
          jsonb_build_object('id','Unreserved_'||l::text)) IS NOT NULL THEN
        RAISE EXCEPTION 'Worker finished with an ID not reserved for this receipt';
      END IF;
      IF private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'finish',
          jsonb_build_object('id',reserved->>'id')) IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Verified original did not become terminal';
      END IF;
      IF private.gi_real_run_original('{project}','{terminal_id}','{author}',NULL,'claim',NULL) IS NOT NULL
         OR private.gi_real_run_original('{project}','{terminal_id}','{author}',l,'retry',NULL) IS NOT NULL THEN
        RAISE EXCEPTION 'Terminal original was reopened';
      END IF;
    END $$;""")
    terminal=expenses(fresh,expense_id=terminal_id)[0]['delivery']
    assert terminal['state']=='drive_stored' and terminal['drive_stored_at'] and not terminal['sheets_recorded_at']
    # Exercise the recovery identity through actual disposable Storage HTTP, not just SQL.
    recovery_uid,_,recovery_token=fixture('case-recovery-storage')
    recovery_id=str(uuid.uuid4())
    recovery_path=rpc(reserve,dict(reservation,p_id=recovery_id),fresh)
    assert http.post(storage_base+bucket+recovery_path,headers=headers(fresh),data=original,timeout=10).ok
    stored_job=dict(routed,p_id=recovery_id,p_receipt_base64=None,p_mime=None,p_filename=None)
    assert rpc(workspace_submit,stored_job,fresh)==recovery_id
    assert rpc(review_expense,dict(decision,p_id=recovery_id),other) is True
    scope_row=f"'{recovery_uid}','{project}','{author}','synthetic-registry-route'"
    sql(f"INSERT INTO private.gi_real_receipt_recovery_readers VALUES ({scope_row})")
    run_recovery=f"private.gi_real_run_original('{project}','{recovery_id}','{author}'"
    recovery_lease=str(uuid.UUID(sql(f"SELECT {run_recovery},NULL,'claim',NULL)->>'lease_id';").strip()))
    assert sql(f"SELECT {run_recovery},'{recovery_lease}','pin','[\"SyntheticDrive\",\"SyntheticRoot\"]');").strip()=='true'
    from receipt_storage_policy import exercise_receipt_storage_info_paths
    exercise_receipt_storage_info_paths(
        project=project,receipt_id=recovery_id,object_name=recovery_path,
        other_object=boundary_url.split('/gi-real-receipts/',1)[1],
        owner_id=author,reviewer_id=reviewer,owner_token=fresh,reviewer_token=other,
        outsider_token=outsider,recovery_token=recovery_token,lease=recovery_lease)
    recovery_url=storage_base+'authenticated/'+bucket+recovery_path
    def recovery_headers(lease):
        return {**headers(recovery_token),'x-gi-receipt-lease':lease}
    def recovery_denied(url,request_headers):
        assert http.get(url,headers=request_headers,timeout=10).status_code in deny | {404}
    recovery_denied(recovery_url,headers(recovery_token))
    recovery_denied(recovery_url,recovery_headers(str(uuid.uuid4())))
    recovery_denied(recovery_url,{**headers(outsider),'x-gi-receipt-lease':recovery_lease})
    lease_headers=recovery_headers(recovery_lease)
    got=http.get(recovery_url,headers=lease_headers,timeout=10)
    assert got.status_code==200 and got.content==original
    recovery_denied(storage_base+'authenticated/'+bucket+boundary_url.rsplit('/',1)[-1],lease_headers)
    listed=http.post(storage_base+'list/'+bucket.rstrip('/'),headers={**lease_headers,'Content-Type':'application/json'},
                     json={'prefix':'','limit':10,'offset':0},timeout=10)
    assert listed.status_code in deny | {404} or (listed.ok and listed.json()==[])
    signed=http.post(storage_base+'sign/'+bucket+recovery_path,headers={**lease_headers,'Content-Type':'application/json'},
                     json={'expiresIn':60},timeout=10)
    assert signed.status_code in deny | {404}
    sql(f"UPDATE private.gi_real_project_registry SET state='inactive' WHERE external_id='{key_a}'")
    try:
        recovery_denied(recovery_url,lease_headers)
    finally:
        sql(f"UPDATE private.gi_real_project_registry SET state='active' WHERE external_id='{key_a}'")
    assert http.get(recovery_url,headers=lease_headers,timeout=10).content==original
    sql(f"UPDATE private.gi_real_receipt_delivery SET lease_until=clock_timestamp()-interval '1 second' "
        f"WHERE project_id='{project}' AND receipt_id='{recovery_id}'")
    recovery_denied(recovery_url,lease_headers)
    check_original(recovery_url,fresh,original)
    print('PASS recovery Storage: exact leased bytes, wrong identity/object/lease, revocation, expiry, list and sign isolation',flush=True)
    leased_id=str(uuid.uuid4())
    assert rpc(workspace_submit,dict(routed,p_id=leased_id),fresh)==leased_id
    assert rpc(review_expense,dict(decision,p_id=leased_id),other) is True
    claim='private.gi_real_claim_receipt_delivery'
    advance='private.gi_real_advance_receipt_delivery'
    expected_bytes=pdf_receipt['p_receipt_base64']
    sql(f"DO $$ DECLARE job jsonb:={claim}('{project}','{leased_id}'); BEGIN "
        f"IF job->>'state' IS DISTINCT FROM 'processing' OR job->>'owner_id' IS DISTINCT FROM '{author}' "
        f"OR job->>'registry_external_id' IS DISTINCT FROM '{key_a}' "
        "OR job->'storage_bucket' IS DISTINCT FROM 'null'::jsonb "
        "OR job->'storage_object' IS DISTINCT FROM 'null'::jsonb "
        f"OR decode(job->>'original_base64','base64') IS DISTINCT FROM decode('{expected_bytes}','base64') "
        "THEN RAISE EXCEPTION 'Active claim must preserve owner, registry and exact original'; END IF; END $$;")
    leased,=expenses(other,expense_id=leased_id)
    assert leased['delivery']['state']=='processing'
    advance_call=(f"{advance}('{project}','{leased_id}',(SELECT lease_id "
                  f"FROM private.gi_real_receipt_delivery WHERE project_id='{project}' AND receipt_id='{leased_id}' "
                  "AND lease_until>clock_timestamp()),'drive_stored','synthetic_registry_file')")
    for changes in ("state='inactive'", "state='ambiguous',project_id=NULL"):
        sql(f"UPDATE private.gi_real_project_registry SET {changes} WHERE external_id='{key_a}'")
        assert rpc(workspace_projects,{},fresh)==[]
        rpc(workspace_submit,routed,fresh,{403})
        rpc(workspace_submit,blocked,fresh,{403})
        sql(f"DO $$ BEGIN IF {claim}('{project}','{routed['p_id']}') IS NOT NULL "
            "THEN RAISE EXCEPTION 'Revoked registry binding allowed claim'; END IF; "
            f"IF {advance_call} IS DISTINCT FROM false "
            "THEN RAISE EXCEPTION 'Revoked registry binding allowed advance'; END IF; END $$;")
        assert expenses(other,expense_id=blocked['p_id'])==[]
        assert expenses(other,expense_id=routed['p_id'])==[queued]
        assert expenses(other,expense_id=leased_id)==[leased]
    sql(f"UPDATE private.gi_real_project_registry SET state='active',project_id='{project}' "
        f"WHERE external_id='{key_a}'")
    sql(f"DO $$ BEGIN IF {advance_call} IS DISTINCT FROM true "
        "THEN RAISE EXCEPTION 'Reactivated registry binding must allow the live lease'; END IF; END $$;")
    assert expenses(other,expense_id=leased_id)[0]['delivery']['state']=='drive_stored'
    print('PASS Workspace registry blocks worker claim and leased advance for inactive and ambiguous bindings',flush=True)
    assert rpc(workspace_projects,{},fresh)==[project]
    assert rpc(workspace_submit,routed,fresh)==routed['p_id']
    assert expenses(other,expense_id=routed['p_id'])==[queued]
    print('PASS Workspace registry gates discovery, new intake and replay without changing queued receipts',flush=True)

    # Replace only the external ID; a valid route is not enough to replay an older receipt.
    replacement_key='synthetic-registry-replacement'
    sql(f"UPDATE private.gi_real_project_registry SET external_id='{replacement_key}' WHERE external_id='{key_a}'")
    try:
        assert resolve(key_a,'submit',fresh) is None
        assert resolve(replacement_key,'submit',fresh)==project
        # The existing drive_stored lease is still eligible to record Sheets.
        queued_filter=f"project_id='{project}' AND receipt_id='{routed['p_id']}'"
        leased_filter=f"project_id='{project}' AND receipt_id='{leased_id}'"
        delivery='private.gi_real_receipt_delivery'
        sql(f"DO $$ DECLARE q jsonb; l jsonb; live_lease uuid; BEGIN "
            f"SELECT to_jsonb(d) INTO STRICT q FROM {delivery} d WHERE {queued_filter} AND state='submitted'; "
            f"SELECT to_jsonb(d),lease_id INTO STRICT l,live_lease FROM {delivery} d "
            f"WHERE {leased_filter} AND state='drive_stored' AND lease_until>clock_timestamp(); "
            "IF live_lease IS NULL THEN RAISE EXCEPTION 'Expected a live delivery lease'; END IF; "
            f"IF {claim}('{project}','{routed['p_id']}') IS NOT NULL THEN "
            "RAISE EXCEPTION 'Replacement registry key allowed an earlier claim'; END IF; "
            f"IF {advance}('{project}','{leased_id}',live_lease,'sheets_recorded') IS DISTINCT FROM false THEN "
            "RAISE EXCEPTION 'Replacement registry key allowed an earlier lease to advance'; END IF; "
            f"IF (SELECT to_jsonb(d) FROM {delivery} d WHERE {queued_filter}) IS DISTINCT FROM q "
            f"OR (SELECT to_jsonb(d) FROM {delivery} d WHERE {leased_filter}) IS DISTINCT FROM l THEN "
            "RAISE EXCEPTION 'Denied worker operations changed a delivery'; END IF; END $$;")
        print('PASS replacement registry key blocks queued claim and live leased advance without mutation',flush=True)
        assert rpc(workspace_projects,{},fresh)==[project]
        rpc(workspace_submit,routed,fresh,{400})
        assert expenses(other,expense_id=routed['p_id'])==[queued]
        assert rpc(workspace_submit,blocked,fresh)==blocked['p_id']
        assert rpc(workspace_submit,blocked,fresh)==blocked['p_id']
    finally:
        sql(f"UPDATE private.gi_real_project_registry SET external_id='{key_a}' WHERE external_id='{replacement_key}'")
    assert rpc(workspace_submit,routed,fresh)==routed['p_id']
    rpc(workspace_submit,blocked,fresh,{400})
    print('PASS Workspace replay requires the exact registry ID pinned at intake',flush=True)

    # Project B has a genuine submitter and route, independent of project A.
    sql(f"INSERT INTO private.gi_real_receipt_routes VALUES ('{unrelated}','{nonmember}','synthetic-registry-route-b')")
    second_route=dict(routed,p_project=unrelated,p_id=str(uuid.uuid4()),p_expected_user=nonmember)
    assert rpc(workspace_projects,{},outsider)==[]
    rpc(workspace_submit,second_route,outsider,{403})  # Existing key is ambiguous.
    sql(f"DELETE FROM private.gi_real_project_registry WHERE external_id='{key_b}'")
    try:
        assert rpc(workspace_projects,{},outsider)==[]
        rpc(workspace_submit,second_route,outsider,{403})  # No binding at all.
        assert expenses(outsider,unrelated,second_route['p_id'])==[]
        sql(f"INSERT INTO private.gi_real_project_registry VALUES ('{key_b}','{unrelated}','active')")
        assert rpc(workspace_projects,{},outsider)==[unrelated]
        assert resolve(key_b,'submit',outsider)==unrelated
        # Leave the active binding and route in place; remove only submit membership.
        sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{unrelated}' "
            f"AND user_id='{nonmember}' AND permission='submit'")
        try:
            assert resolve(key_b,'submit',outsider) is None
            assert rpc(workspace_projects,{},outsider)==[]
            rpc(workspace_submit,second_route,outsider,{403})
        finally:
            sql(f"INSERT INTO private.gi_real_expense_members VALUES ('{unrelated}','{nonmember}','submit')")
        # Membership is restored, so an unintended expense would now be visible.
        assert expenses(outsider,unrelated,second_route['p_id'])==[]
        # Leave the binding and membership in place; remove only the route.
        sql(f"DELETE FROM private.gi_real_receipt_routes WHERE project_id='{unrelated}' AND user_id='{nonmember}'")
        try:
            assert resolve(key_b,'submit',outsider)==unrelated
            assert rpc(workspace_projects,{},outsider)==[]
            rpc(workspace_submit,second_route,outsider,{403})
            assert expenses(outsider,unrelated,second_route['p_id'])==[]
        finally:
            sql(f"INSERT INTO private.gi_real_receipt_routes VALUES ('{unrelated}','{nonmember}','synthetic-registry-route-b')")
        assert rpc(workspace_projects,{},outsider)==[unrelated]
        sql("UPDATE private.gi_real_case_gate SET enabled=false,expenses_enabled=false WHERE singleton")
        try:
            assert resolve(key_b,'submit',outsider) is None
            assert rpc(workspace_projects,{},outsider)==[]
            rpc(workspace_submit,second_route,outsider,{403})
        finally:
            sql("UPDATE private.gi_real_case_gate SET enabled=true,expenses_enabled=true WHERE singleton")
        # Read after reopening: the closed gate would hide an unintended expense.
        assert expenses(outsider,unrelated,second_route['p_id'])==[]
        assert rpc(workspace_projects,{},outsider)==[unrelated]
        assert rpc(workspace_submit,second_route,outsider)==second_route['p_id']
        print('PASS closed gate denies eligible Workspace resolution, discovery and intake without persisting an expense',flush=True)
        assert expenses(outsider,unrelated,second_route['p_id'])[0]['delivery']['state']=='submitted'
        for token in (fresh,other):
            assert expenses(token,unrelated,second_route['p_id'])==[]
    except Exception:
        sql(f"INSERT INTO private.gi_real_project_registry VALUES ('{key_b}',NULL,'ambiguous') "
            "ON CONFLICT (external_id) DO UPDATE SET project_id=NULL,state='ambiguous'")
        raise
    print('PASS Workspace requires independent submit membership and route for an active registry binding',flush=True)
    # Keep the proven active project B binding and route for the closed-gate restore probe.
    print('PASS second Workspace project requires its own active registry binding and isolates receipt reads',flush=True)

    # An unused reservation must not retain upload rights after its submit grant is revoked.
    unused_path=rpc(reserve,dict(reservation,p_id=str(uuid.uuid4())),fresh)
    sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{project}' AND user_id='{author}'")
    revoked_upload=http.post(storage_base+bucket+unused_path,headers=headers(fresh),data=original,timeout=10)
    assert 400<=revoked_upload.status_code<500,revoked_upload.status_code
    deny_original(boundary_url,fresh)
    rpc(finalize,dict(payload,p_id=rid),fresh,deny)
    check_original(boundary_url,other,sized_png(limit))
    sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{project}' AND user_id='{reviewer}' AND permission='review'")
    deny_original(boundary_url,other)  # The reviewer still has submit access, but is not the author.
    sql(f"INSERT INTO private.gi_real_expense_members(project_id,user_id,permission) VALUES ('{project}','{reviewer}','review')")
    print('PASS private receipt reservation, raw Storage upload, metadata finalization and scoped duplicate claims',flush=True)
    print('PASS finalized receipt byte equality, immutable originals, pending read denial and download revocation',flush=True)
    assert expense_projects(fresh)==[]
    assert expenses(fresh)==[] and expenses(fresh,expense_id=expense)==[]
    assert expenses(fresh,expense_id=pdf_receipt['p_id'])==[]
    rpc(submit_receipt,pdf_receipt,fresh,deny)
    rpc(submit_expense,submission,fresh,deny)
    print('PASS project expense submission, private receipt bytes, separate staff review and grant revocation',flush=True)
    # Test letters with a live full volunteer grant, not just an unentitled reader.
    letter=str(uuid.uuid4())
    def letter_action(action,revision,**fields):
        return dict({'p_scope':'incident','p_target':target,'p_letter':letter,
                     'p_request':str(uuid.uuid4()),'p_revision':revision,'p_action':action,
                     'p_recipient':None,'p_subject':None,'p_body':None,'p_note':None},**fields)
    def letter_change(payload,token,expected_status=None):
        return rpc('gi_real_letter_change',payload,token,expected_status)
    def letters(token,scope='incident',obj=target):
        return rpc('gi_real_scope_letters',{'p_scope':scope,'p_target':obj,'p_after':None},token)
    history_query='select=*&letter_id=eq.'+letter+'&order=revision.asc'
    draft=letter_action('save',0,p_recipient='Fictional municipality',p_subject='Synthetic official letter',
                        p_body='Initial synthetic letter text')
    letter_change(draft,fresh,deny)
    assert letter_change(draft,other)==1
    assert letter_change(draft,other)==1
    letter_change(dict(draft,p_body='Different retry text'),other,deny)
    letter_change(letter_action('submit',1),chief,deny)
    letter_change(letter_action('approve',1),chief,deny)
    letter_change(dict(draft,p_letter=str(uuid.uuid4()),p_scope='case'),other,deny)
    letter_change(dict(letter_action('submit',1),p_target=incidents[1]),other,deny)
    assert letter_change(letter_action('submit',1),other)==2
    letter_change(letter_action('approve',2),other,deny)
    letter_change(letter_action('approve',2),fresh,deny)
    letter_change(letter_action('return',2),chief,deny)
    letter_change(letter_action('approve',2,p_body='Unauthorized replacement'),chief,deny)
    assert letter_change(letter_action('return',2,p_note='Clarify the fictional timeline'),chief)==3
    assert letters(other)[0]['note']=='Clarify the fictional timeline'
    letter_change(letter_action('submit',3),other,deny)
    edit=dict(draft,p_request=str(uuid.uuid4()),p_revision=3,p_body='Revised synthetic letter text')
    letter_change(edit,chief,deny)
    assert letter_change(edit,other)==4
    case_letter=dict(draft,p_scope='case',p_target=case,p_letter=str(uuid.uuid4()),p_request=str(uuid.uuid4()))
    assert letter_change(case_letter,chief)==1
    assert letter_change(letter_action('submit',4),other)==5
    letter_change(letter_action('approve',2),chief,deny)
    assert letters(chief)[0]['action']=='submit'
    approval=letter_action('approve',5)
    assert letter_change(approval,chief)==6
    assert letter_change(approval,chief)==6
    letter_change(dict(edit,p_request=str(uuid.uuid4()),p_revision=6),other,deny)
    request('PATCH',REST+'/gi_real_letter_versions?letter_id=eq.'+letter,chief,{'body':'Direct rewrite'},deny)
    history=rows('gi_real_letter_versions',chief,history_query)
    assert [v['revision'] for v in history]==list(range(1,7))
    assert [v['action'] for v in history]==['save','submit','return','save','submit','approve']
    assert [v['body'] for v in history]==[draft['p_body']]*3+[edit['p_body']]*3
    assert {v['author_id'] for v in history}=={other_id}
    assert history[2]['actor_id']==history[-1]['actor_id']!=other_id
    assert letters(chief)==[history[-1]]
    assert [v['letter_id'] for v in letters(chief,'case',case)]==[case_letter['p_letter']]
    assert letters(chief,'incident',incidents[1])==[] and letters(chief,'case',second)==[]
    assert letters(fresh)==[] and rows('gi_real_letter_versions',fresh,history_query)==[]

    def enable_letters(scope,enabled,token=chief,expected=None):
        return rpc('gi_real_set_letter_enabled',dict(scope,p_enabled=enabled),token,expected)

    volunteer_letter=str(uuid.uuid4())
    volunteer_draft=dict(draft,p_letter=volunteer_letter,p_request=str(uuid.uuid4()))
    volunteer_history='select=*&letter_id=eq.'+volunteer_letter+'&order=revision.asc'
    volunteer_submit=letter_action('submit',1,p_letter=volunteer_letter)
    volunteer_approve=letter_action('approve',2,p_letter=volunteer_letter)
    enable_letters(grant,True,fresh,deny)
    assert change(case_grant,False,other) is False
    assert enable_letters(grant,True) is True
    letter_change(volunteer_draft,fresh,deny)  # Explicit enablement alone is insufficient.
    assert partial(grant,['documents'],other)==['documents']
    # Even an enabled sibling cannot use the target incident's document grant.
    assert enable_letters(dict(grant,p_target=incidents[1]),True) is True
    for scope,obj in (('incident',incidents[1]),('case',case),('case',second)):
        letter_change(dict(volunteer_draft,p_scope=scope,p_target=obj,p_letter=str(uuid.uuid4())),fresh,deny)
        assert letters(fresh,scope,obj)==[]
    assert letter_change(volunteer_draft,fresh)==1
    assert rows('gi_real_letter_versions',fresh,history_query)==[]  # No staff draft/history access.
    assert rows('gi_real_letter_versions',outsider,volunteer_history)==[]
    rpc('gi_real_letter_change',letter_action('submit',1,p_letter=volunteer_letter,p_target=incidents[1]),fresh,deny)
    assert letter_change(volunteer_submit,fresh)==2
    letter_change(volunteer_approve,fresh,deny)
    letter_change(letter_action('return',2,p_letter=volunteer_letter,p_note='Synthetic review note'),fresh,deny)
    assert [v['action'] for v in rows('gi_real_letter_versions',chief,volunteer_history)]==['save','submit']
    assert letter_change(volunteer_approve,other)==3
    assert [v['letter_id'] for v in letters(fresh)]==[volunteer_letter]

    def volunteer_letter_revoked():
        assert letters(fresh)==[] and rows('gi_real_letter_versions',fresh,volunteer_history)==[]
        letter_change(volunteer_submit,fresh,deny)  # Do not accept an old successful request.
        letter_change(dict(volunteer_draft,p_letter=str(uuid.uuid4())),fresh,deny)

    assert partial(grant,[],other)==[]
    volunteer_letter_revoked()
    assert partial(grant,['documents'],other)==['documents']
    assert enable_letters(grant,False) is False
    volunteer_letter_revoked()
    assert enable_letters(grant,True) is True
    assert letter_change(volunteer_submit,fresh)==2
    assert change(case_grant,True,other) is True  # Keep the full grant live for the gate checks.

    # A live exact-scope assignment also qualifies, without document sharing.
    assigned_scope=dict(grant,p_user=outsider_id,p_target=incidents[1])
    assert enable_letters(assigned_scope,True) is True
    assert enable_letters(dict(assigned_scope,p_target=target),True) is True
    assigned_draft=dict(draft,p_target=incidents[1],p_letter=str(uuid.uuid4()),p_request=str(uuid.uuid4()))
    assert letter_change(assigned_draft,outsider)==1
    assert [v['letter_id'] for v in letters(outsider,'incident',incidents[1])]==[assigned_draft['p_letter']]
    letter_change(dict(assigned_draft,p_target=target,p_letter=str(uuid.uuid4())),outsider,deny)
    assert letters(outsider)==[]  # The revoked target assignment does not qualify.

    # The pre-suspension token cannot use a grant that works for the fresh session.
    access_rpc='gi_real_letter_access_state'
    own_scope={'p_scope':'incident','p_target':target}
    assert rpc(access_rpc,own_scope,fresh) is True
    assert rpc(access_rpc,own_scope,vol) is False
    assert discover(vol,search=target)==[]
    assert letters(vol)==[] and rows('gi_real_letter_versions',vol,volunteer_history)==[]
    letter_change(volunteer_submit,vol,deny)
    letter_change(dict(volunteer_draft,p_letter=str(uuid.uuid4())),vol,deny)
    assert letters(fresh)[0]['action']=='approve'

    # Assignment-only discovery has a redacted label and never includes the parent.
    assert [(v['scope_kind'],v['id'],v['label'],v['description_visible']) for v in discover(outsider)]==[
        ('incident',incidents[1],'Įvykis · ribota prieiga',False)]
    assert rows('gi_real_incidents',outsider,'select=id')==[]
    # Use a separate assignment so the response's restore fixture stays active.
    work_id=str(uuid.uuid4())
    work_scope={'p_scope':'case','p_target':second}
    staff_scope=dict(work_scope,p_user=outsider_id)
    work_draft=dict(assigned_draft,**work_scope,p_letter=str(uuid.uuid4()),p_request=str(uuid.uuid4()))
    work_history='select=*&letter_id=eq.'+work_draft['p_letter']
    assert rpc(access_rpc,staff_scope,other) is False
    rpc(access_rpc,staff_scope,outsider,{403})
    assert rpc('gi_real_grant_work',dict(assignment,p_id=work_id,p_case=second,p_assignee=outsider_id),other)==work_id
    assert discover(outsider,search=second)==[]
    assert enable_letters(staff_scope,True,other) is True
    assert rpc(access_rpc,staff_scope,other) is True and rpc(access_rpc,work_scope,outsider) is True
    discovered,=discover(outsider,search=second)
    assert (discovered['id'],discovered['label'],discovered['description_visible'])==(second,'Atvejis · ribota prieiga',False)
    assert rows('gi_real_cases',outsider,'select=id')==[]
    assert letter_change(work_draft,outsider)==1 and letter_change(work_draft,outsider)==1
    saved_work_letter,=rows('gi_real_letter_versions',outsider,work_history)
    assert letters(outsider,'case',second)==[saved_work_letter]
    assert rpc('gi_real_revoke_work',{'p_id':work_id},other) is True
    assert rpc(access_rpc,staff_scope,other) is True and rpc(access_rpc,work_scope,outsider) is False
    assert discover(outsider,search=second)==[] and letters(outsider,'case',second)==[]
    assert rows('gi_real_letter_versions',outsider,work_history)==[]
    letter_change(work_draft,outsider,deny)
    letter_change(dict(work_draft,p_letter=str(uuid.uuid4())),outsider,deny)
    assert rows('gi_real_letter_versions',other,work_history)==[saved_work_letter]
    print('PASS scoped letter discovery, stale session and revoked assignment deny reads, writes and replay',flush=True)

    # Keep a typed response and its exact-scope work association for isolated restore.
    response_id=str(uuid.uuid4())
    typed_response={'p_id':response_id,'p_scope':'incident','p_target':incidents[1],
                    'p_kind':'gmail_thread','p_external':'Synthetic_typed_response_12345',
                    'p_title':'Synthetic acknowledgement','p_type':'acknowledgement',
                    'p_sender':'Fictional municipality','p_received':'2025-01-15','p_work':sibling_work}
    assert rpc('gi_real_add_response',typed_response,other)==response_id
    assert rpc('gi_real_response_details',{'p_ids':[response_id]},chief)==[
        {'link_id':response_id,'response_type':'acknowledgement','sender':'Fictional municipality',
         'received_on':'2025-01-15','work_title':'Synthetic incident work'}]

    # Close without deleting or revoking case data, then record two independent reviews.
    review_rpc='gi_real_record_retention_review'
    review_table='gi_real_retention_reviews'
    case_filter='case_id=eq.'+case
    review_url=REST+'/'+review_table+'?'+case_filter
    def reviews(token):
        return rows(review_table,token,'select=*&'+case_filter+'&order=request_id.asc')
    case_query='select=status,revision&id=eq.'+case
    event_query='select=*&'+case_filter+'&order=id.asc'
    evidence_query='select=*&order=id.asc'
    assert partial(dict(case_grant,p_user=outsider_id),['history'],other)==['history']
    past_events=rows('gi_real_case_events',chief,event_query)
    past_evidence=rows('gi_real_evidence',chief,evidence_query)
    assert rpc('gi_real_set_status',{'p_case':case,'p_revision':2,'p_status':'closed'},other)==3
    closed_events=rows('gi_real_case_events',chief,event_query)
    assert closed_events[:-1]==past_events and closed_events[-1]['event_type']=='status_changed'
    review={'p_case':case,'p_request':str(uuid.uuid4()),'p_note':'Synthetic evidence reviewed',
            'p_next_review_on':None}
    assert reviews(chief)==[]
    rpc(review_rpc,dict(review,p_note='  '),other,deny)
    # PostgREST maps the case foreign-key violation to HTTP 409.
    rpc(review_rpc,dict(review,p_case=str(uuid.uuid4())),other,{409})
    assert rpc(review_rpc,review,other)==review['p_request']
    first_review,=reviews(chief)
    assert first_review['reviewer_id']==other_id and first_review['reviewed_at']
    assert first_review['note']==review['p_note'] and first_review['next_review_on'] is None
    assert rpc(review_rpc,review,other)==review['p_request']
    rpc(review_rpc,dict(review,p_note='Different retry note'),other,deny)
    rpc(review_rpc,review,chief,deny)  # Another staff member cannot claim this request.
    followup=dict(review,p_request=str(uuid.uuid4()),p_note='Synthetic follow-up recorded',
                  p_next_review_on='2000-01-01')  # Even an overdue advisory date cannot dispose of evidence.
    assert rpc(review_rpc,followup,chief)==followup['p_request']
    saved=reviews(chief)
    by_request={r['request_id']:r for r in saved}
    assert len(saved)==2 and by_request[review['p_request']]==first_review
    assert by_request[followup['p_request']]['next_review_on']==followup['p_next_review_on']
    assert reviews(other)==saved
    assert rows(review_table,chief,'select=*&case_id=eq.'+second)==[]
    # Neither full nor history-only readers can read or write retention reviews.
    assert rows('gi_real_case_events',fresh,event_query)==closed_events
    assert rows('gi_real_cases',outsider,case_query)==[]
    assert rows('gi_real_case_events',outsider,event_query)==closed_events
    for t in (fresh,outsider,candidate,pending,coord):
        assert reviews(t)==[]
        rpc(review_rpc,dict(review,p_request=str(uuid.uuid4())),t,{403})
        rpc(review_rpc,review,t,{403})
    request('GET',review_url,None,expected={401,403,404})
    rpc(review_rpc,review,None,{401,403,404})
    for t,actor in ((other,other_id),(fresh,vol_id)):
        request('POST',REST+'/'+review_table,t,{'case_id':case,'request_id':str(uuid.uuid4()),
                'reviewer_id':actor,'note':'Direct write'}, {403})
        request('PATCH',review_url,t,{'note':'Direct rewrite'},{403})
        request('DELETE',review_url,t,None,{403})
    assert reviews(chief)==saved
    assert rows('gi_real_cases',chief,case_query)==[{'status':'closed','revision':3}]
    assert rows('gi_real_case_events',chief,event_query)==closed_events
    assert rows('gi_real_evidence',chief,evidence_query)==past_evidence
    for url,original in ((paths['event'],png),(pdf_url,pdf_bytes)):
        download=http.get(url,headers=headers(fresh),timeout=10)
        assert download.ok and download.content==original

    sql("UPDATE private.gi_real_case_gate SET enabled=false,expenses_enabled=false WHERE singleton")
    assert reviews(chief)==[]
    rpc(review_rpc,dict(review,p_request=str(uuid.uuid4())),chief,{403})
    rpc(review_rpc,followup,chief,{403})
    print('PASS staff-only retention audit, direct write denials, preserved case history and evidence, and closed gate',flush=True)
    volunteer_letter_revoked()
    assert letters(outsider,'incident',incidents[1])==[]
    letter_change(assigned_draft,outsider,deny)
    assert expense_projects(other)==[] and expense_projects(outsider)==[]
    assert expenses(other,expense_id=pdf_receipt['p_id'])==[]
    rpc(submit_receipt,dict(pdf_receipt,p_id=str(uuid.uuid4())),other,deny)
    assert letters(chief)==[] and rows('gi_real_letter_versions',chief,history_query)==[]
    letter_change(approval,chief,deny)
    print('PASS scoped official letters, distinct reviewer, explicit approval, immutable versions and closed gate',flush=True)
    assert discover(fresh)==[]
    assert ids('gi_real_cases')==set() and ids('gi_real_evidence')==set()
    response=http.get(paths['event'],headers=headers(fresh),timeout=10)
    assert response.status_code in {400,401,403,404},response.status_code
    assert rpc('gi_real_my_work',{},outsider)==[]
    rpc('gi_real_set_status',{'p_case':case,'p_revision':3,'p_status':'active'},chief,deny)
    assert locations(chief)==[]
    assert rpc('gi_real_workspace_enabled',{},chief) is False
    assert discover(chief)==[]
    assert rows('gi_real_cases',chief,'select=id')==[]
    assert not http.get(paths['event'],headers=headers(chief),timeout=10).ok
    rpc('gi_real_create_case',params,chief,deny)
    print('PASS II.C.1 closed gate, equal staff case visibility, isolated work projection, revocation and immutable history',flush=True)

