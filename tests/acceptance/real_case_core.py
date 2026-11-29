"""II.C.1: synthetic-only real-case access matrix on disposable Supabase."""
import subprocess
import uuid
from pathlib import Path
from pilot import DB, REST, fixture, login, request, rows, rpc, sql

def exercise_real_case_core(chief):
    subprocess.run(['psql',DB,'-Xq','-v','ON_ERROR_STOP=1','-f',
                    str(Path(__file__).with_name('real_case_prototype.sql'))],check=True)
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
    sql("UPDATE private.gi_real_case_gate SET enabled=true WHERE singleton")
    case=rpc('gi_real_create_case',params,coord)
    assert rpc('gi_real_create_case',params,chief)==case
    rpc('gi_real_create_case',dict(params,p_title='Conflicting title'),other,deny)
    second=rpc('gi_real_create_case',dict(params,p_ref='QA-'+str(uuid.uuid4()),p_title='Synthetic case B'),chief)
    assert case!=second
    for t in (chief,coord,other):
        assert {v['id'] for v in rows('gi_real_cases',t,'select=id')}=={case,second}
    assert rpc('gi_real_set_status',{'p_case':case,'p_revision':1,'p_status':'active'},other)==2
    rpc('gi_real_set_status',{'p_case':case,'p_revision':1,'p_status':'closed'},chief,deny)
    for n in range(2):
        incident=str(uuid.uuid4())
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
    rpc('gi_set_account_access',{'p_user':vol_id,'p_suspend':False,'p_reason':'Synthetic restore'},chief)
    assert rpc('gi_real_my_work',{},vol)==[]
    fresh=login(vol_email)
    assert rpc('gi_real_my_work',{},fresh)==expected
    assert rpc('gi_real_revoke_work',{'p_id':work},other) is True
    assert rpc('gi_real_revoke_work',{'p_id':work},chief) is False
    assert rpc('gi_real_my_work',{},fresh)==[]
    assert rpc('gi_real_staff_work',{'p_case':case},chief)[0]['revoked_at'] is not None
    sql("UPDATE private.gi_real_case_gate SET enabled=false WHERE singleton")
    assert rows('gi_real_cases',chief,'select=id')==[]
    rpc('gi_real_create_case',params,chief,deny)
    print('PASS II.C.1 closed gate, equal staff case visibility, isolated work projection, revocation and immutable history',flush=True)
