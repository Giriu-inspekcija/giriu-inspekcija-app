"""Run against a disposable loopback Supabase stack, with a real mail sink and PostgREST."""
import json
import os
import re
import secrets
import subprocess
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from html import unescape
from urllib.parse import parse_qs, urlparse
import requests

def local_url(name, fallback=''):
    value = os.environ.get(name, fallback).rstrip('/')
    if urlparse(value).hostname not in ('127.0.0.1', 'localhost'):
        raise ValueError(f'{name} must point to disposable local infrastructure')
    return value

BASE = local_url('API_URL')
AUTH = local_url('QA_AUTH', BASE+'/auth/v1')
REST = local_url('QA_REST', BASE+'/rest/v1')
MAIL = local_url('QA_MAIL', 'http://127.0.0.1:54324')
DB = local_url('DB_URL')
KEY = os.environ['ANON_KEY']
ADMIN = os.environ['SERVICE_ROLE_KEY']
RUN = uuid.uuid4().hex[:12]
PASSWORD = secrets.token_urlsafe(22)
http = requests.Session()
http.trust_env = False

def request(method,url,token=None,body=None,expected=None):
    headers={'apikey':KEY}
    if token: headers['Authorization']='Bearer '+token
    response=http.request(method,url,headers=headers,json=body,timeout=15)
    if expected is not None:
        assert response.status_code in expected,(urlparse(url).path,response.status_code)
    elif not response.ok:
        raise AssertionError((urlparse(url).path,response.status_code,response.text[:350]))
    return response.json() if response.content and response.headers.get('Content-Type','').startswith('application/json') else None

def rpc(name,params,token,expected=None):
    return request('POST',REST+'/rpc/'+name,token,params,expected)

def rows(table,token,query):
    return request('GET',REST+'/'+table+'?'+query,token)

def sql(query):
    return subprocess.check_output(['psql',DB,'-XAtq','-v','ON_ERROR_STOP=1','-c',query],text=True).strip()

def login(email):
    return request('POST',AUTH+'/token?grant_type=password',None,{'email':email,'password':PASSWORD})['access_token']

def fixture(label):
    email=f'gi-{label}-{RUN}@example.test'
    user=request('POST',AUTH+'/admin/users',ADMIN,{'email':email,'password':PASSWORD,'email_confirm':True,
        'user_metadata':{'full_name':'QA '+label}})
    return str(uuid.UUID(user['id'])),email,login(email)

def confirm_local_email(email,kind):
    for attempt in range(40):
        mailbox=http.get(MAIL+'/api/v1/messages',timeout=4).json()['messages']
        for message in mailbox:
            if not any(p['Address']==email for p in message['To']):
                continue
            body=http.get(MAIL+'/api/v1/message/'+message['ID'],timeout=5).json()['HTML']
            for raw in re.findall(r'href="([^"]+)"',body):
                link=urlparse(unescape(raw))
                if 'verify' in link.path and parse_qs(link.query).get('type')==[kind]:
                    return http.get(AUTH+'/verify?'+link.query,allow_redirects=False,timeout=8)
        time.sleep(.25)
    raise AssertionError('Local '+kind+' email missing')

def register(chief):
    email=f'gi-volunteer-{RUN}@example.test'
    user=request('POST',AUTH+'/signup',None,{'email':email,'password':PASSWORD,
        'data':{'full_name':'QA savanoris','membership_intent':'existing_volunteer'}})
    uid=str(uuid.UUID(user['id']))
    rpc('gi_approve_volunteer',{'p_user':uid},chief,{400,403})
    confirmed=confirm_local_email(email,'signup')
    assert confirmed.status_code in (302,303) and 'error=' not in confirmed.headers['Location']
    token=login(email)
    assert rows('gi_profiles',token,'select=role')==[{'role':'pending'}]
    assert rows('gi_tasks',token,'select=id')==[]
    assert rows('gi_profiles',chief,'select=role&id=eq.'+uid)==[{'role':'pending'}]
    rpc('gi_approve_volunteer',{'p_user':uid},chief)
    token=login(email)
    assert rows('gi_profiles',token,'select=role')==[{'role':'volunteer'}]
    return uid,email,token

def submit(token,ref,deadline=None):
    return rpc('gi_submit_task',{'p_source_ref':RUN+'-'+ref,'p_title':'QA '+ref,
        'p_details':'Sintetinis patikros darbas','p_priority':'high','p_due':deadline},token)

def step(task,action,token,note=None):
    return rpc('gi_task_action',{'p_id':task,'p_action':action,'p_note':note},token)

def record(token,task=None,project=None,request_id=None):
    return rpc('gi_record_dated_time',{'p_date':(date.today()-timedelta(days=1)).isoformat(),
        'p_request':request_id,'p_general':project is None,'p_project':project,'p_minutes':90,'p_task_id':task,
        'p_activity_title':None if task else 'Demonstracinis papildomas darbas','p_note':'Patikrintas testo įrašas'},token)

def review(token,log,expected=None):
    return rpc('gi_review_work_log',{'p_id':log,'p_action':'approve','p_note':None},token,expected)

def main():
    chief_id,chief_email,chief=fixture('chief')
    coord_id,coord_email,coord=fixture('coordinator')
    other_id,_,other=fixture('other-staff')
    sql(f"UPDATE public.gi_profiles SET role='admin' WHERE id='{chief_id}';"
        f"UPDATE public.gi_profiles SET role='coordinator' WHERE id IN ('{coord_id}','{other_id}');"
        f"INSERT INTO private.gi_time_reviewers VALUES ('chief','{chief_id}');"
        f"INSERT INTO private.gi_reviewer_nomination(appointment,email) VALUES ('coordinator','{coord_email}')")
    assert rpc('gi_video_can_edit',{},chief) is True
    assert rpc('gi_video_can_edit',{},coord) is True
    rpc('gi_video_can_edit',{},None,{401,403})
    print('PASS video access: staff only, anonymous denied',flush=True)
    assert rpc('gi_reviewer_candidate',{},chief)==coord_id
    rpc('gi_appoint_reviewer',{'p_user':coord_id},other,{400,403})
    rpc('gi_appoint_reviewer',{'p_user':other_id},chief,{400,403})
    rpc('gi_appoint_reviewer',{'p_user':coord_id},chief)
    assert rpc('gi_reviewer_candidate',{},chief) is None
    uid,email,vol=register(chief)
    print('PASS A registration, local email, confirmation, approval, login and RLS',flush=True)
    due=(datetime.now(timezone.utc)+timedelta(days=7)).replace(second=0,microsecond=0).isoformat()
    task=submit(chief,'deleguota',due)
    assert str(uuid.UUID(task))==submit(chief,'deleguota',due)
    assert rows('gi_tasks',chief,'select=status&id=eq.'+task)==[{'status':'proposed'}]
    assert len(rows('gi_task_events',chief,'select=id&action=eq.propose&task_id=eq.'+task))==1
    print('PASS I authenticated REST submission, stable ID and one draft',flush=True)
    step(task,'publish',chief)
    rpc('gi_assign_task',{'p_id':task,'p_volunteer':uid},chief)
    saved=rows('gi_tasks',login(email),'select=due_at,status&id=eq.'+task)[0]
    assert datetime.fromisoformat(saved['due_at'])==datetime.fromisoformat(due) and saved['status']=='assigned'
    step(task,'accept',vol);step(task,'start',vol)
    criteria={'p_before_created_at':None,'p_before_id':None,'p_limit':15,'p_filter':'assigned',
        'p_search':'deleguota','p_owner':uid,'p_due_filter':'week'}
    assert [t['id'] for t in rpc('gi_search_tasks_page',criteria,vol)]==[task]
    print('PASS B assign, new password session reread, accept, start and server filters',flush=True)
    log=record(vol,task)
    step(task,'submit',vol,'Pateiktas bandomasis rezultatas.')
    assert rpc('gi_approve_result_with_time',{'p_task_id':task},chief)==1
    assert rows('gi_tasks',chief,'select=status&id=eq.'+task)==[{'status':'approved'}]
    assert rows('gi_work_logs',vol,'select=minutes,review_status&id=eq.'+log)==[{'minutes':90,'review_status':'approved'}]
    print('PASS C atomic result and 90-minute approval',flush=True)
    own=submit(chief,'savo');step(own,'publish',chief);step(own,'claim',chief);step(own,'accept',chief);step(own,'start',chief)
    ownlog=record(chief,own);review(chief,ownlog)
    assert sql(f"SELECT self_review FROM private.gi_time_review_events WHERE log_id='{ownlog}'")=='t'
    funded=record(chief,own,'Bandomasis projektas');review(chief,funded,{400,403})
    print('PASS D chief self-review, audit and funded self-review restriction',flush=True)
    independent=record(vol)
    review(other,independent,{400,403});review(coord,independent)
    coordinator_hours=record(coord);review(coord,coordinator_hours,{400,403});review(chief,coordinator_hours)
    print('PASS E appointed coordinator reviews volunteer only; chief reviews coordinator',flush=True)
    assert rows('gi_work_logs',vol,'select=task_id,minutes,review_status&id=eq.'+independent)==[
        {'task_id':None,'minutes':90,'review_status':'approved'}]
    print('PASS F standalone activity and review',flush=True)
    key=str(uuid.uuid4())
    first=record(vol,request_id=key)
    assert record(vol,request_id=key)==first
    assert rows('gi_work_logs',vol,'select=id&request_id=eq.'+key)==[{'id':first}]
    updated={'p_id':own,'p_expected':None,'p_due':due}
    rpc('gi_change_task_due',updated,chief);rpc('gi_change_task_due',updated,chief)
    rpc('gi_change_task_due',dict(updated,p_due=None),chief,{400})
    rpc('gi_change_task_due',dict(updated,p_due=None,p_expected=due),chief)
    assert rows('gi_tasks',chief,'select=due_at&id=eq.'+own)==[{'due_at':None}]
    assert rpc('gi_my_time_totals',{},vol)[0]['approved']==180
    day=(date.today()-timedelta(days=1)).isoformat()
    rpc('gi_set_time_project_default',{'p_user':uid,'p_project':'ALF TEST / V2.1','p_start':day,'p_end':None},chief)
    project_log=record(vol)
    assert rows('gi_work_logs',vol,'select=project_label,general_activity&id=eq.'+project_log)==[{'project_label':'ALF TEST / V2.1','general_activity':False}]
    review(chief,project_log)
    record(vol) # intentionally unapproved
    rpc('gi_set_time_project_default',{'p_user':uid,'p_project':None,'p_start':None,'p_end':None},chief)
    print('PASS retries, concurrent deadline edit rejection, clearing and full time totals',flush=True)
    from workflows import case_and_document
    case_and_document(chief,coord,vol,other,uid)
    from lifecycle import exercise as exercise_lifecycle
    exercise_lifecycle(chief,coord,vol,uid)
    # The recovery link comes from the local mail sink, independent of the signup link.
    request('POST',AUTH+'/recover',None,{'email':email})
    recovery=confirm_local_email(email,'recovery')
    assert recovery.status_code in (302,303)
    token=parse_qs(urlparse(recovery.headers['Location']).fragment)['access_token'][0]
    password=secrets.token_urlsafe(24)
    request('PUT',AUTH+'/user',token,{'password':password})
    request('POST',AUTH+'/token?grant_type=password',None,{'email':email,'password':PASSWORD},{400,401})
    signed=request('POST',AUTH+'/token?grant_type=password',None,{'email':email,'password':password})
    assert signed['user']['id']==uid
    print('PASS isolated password recovery email, password change and fresh login',flush=True)
    if os.environ.get('QA_VOLUME'):
        from volume import measure
        measure(chief)
    return chief_email

def exercise_access_baseline(chief_email):
    """Existing role revocation contract, isolated after all browser/ALF fixtures.

    Full account suspension, session invalidation, owner history and signed
    Storage URL checks are separate II.B.1 requirements; role changes alone
    must not be represented as complete account revocation.
    """
    chief=login(chief_email)
    uid,email,old_token=fixture('access-baseline')
    assert rows('gi_profiles',old_token,'select=role&id=eq.'+uid)==[{'role':'pending'}]
    rpc('gi_approve_volunteer',{'p_user':uid},chief)
    assert rpc('gi_video_can_edit',{},old_token) is False
    print('PASS video access: volunteer denied',flush=True)
    task=submit(chief,'access-baseline')
    step(task,'publish',chief)
    rpc('gi_assign_task',{'p_id':task,'p_volunteer':uid},chief)
    assert rows('gi_tasks',old_token,'select=id&id=eq.'+task)==[{'id':task}]
    rpc('gi_set_user_role',{'p_user':uid,'p_role':'admin'},old_token,{400,401,403})
    request('PATCH',REST+'/gi_profiles?id=eq.'+uid,old_token,{'role':'admin'},expected={400,401,403,404})
    assert rows('gi_profiles',chief,'select=role&id=eq.'+uid)==[{'role':'volunteer'}]
    rpc('gi_set_user_role',{'p_user':uid,'p_role':'pending'},chief)
    # Existing JWT may still be valid cryptographically; authority is server-side.
    assert rows('gi_tasks',old_token,'select=id&id=eq.'+task)==[]
    fresh_token=login(email)
    assert rows('gi_tasks',fresh_token,'select=id&id=eq.'+task)==[]
    for token in (old_token,fresh_token):
        rpc('gi_task_action',{'p_id':task,'p_action':'accept','p_note':None},token,{400,401,403})
        rpc('gi_set_user_role',{'p_user':uid,'p_role':'admin'},token,{400,401,403})
    rpc('gi_list_tasks_page',{'p_limit':10},None,{401,403,404})
    assert rows('gi_tasks',chief,'select=status,assigned_to&id=eq.'+task)==[{'status':'assigned','assigned_to':uid}]
    rpc('gi_set_user_role',{'p_user':uid,'p_role':'volunteer'},chief)
    assert rows('gi_tasks',login(email),'select=id&id=eq.'+task)==[{'id':task}]
    print('PASS access baseline: role escalation denied, old/fresh token loses task access after demotion, history preserved, role restored',flush=True)

def exercise_access_prototype(chief_email):
    """Verify account access on the migrated disposable database."""
    import base64
    chief=login(chief_email)
    uid,email,token=fixture('access-suspension')
    rpc('gi_approve_volunteer',{'p_user':uid},chief)
    session=request('POST',AUTH+'/token?grant_type=password',None,{'email':email,'password':PASSWORD})
    token=session['access_token']
    task=submit(chief,'access-suspension')
    step(task,'publish',chief)
    rpc('gi_assign_task',{'p_id':task,'p_volunteer':uid},chief)
    key=str(uuid.uuid4())
    log=record(token,task,request_id=key)
    review(chief,log)
    incident=str(uuid.uuid4())
    draft={'p_id':incident,'p_description':'Sintetinis prieigos testas',
           'p_category':'tree_damage','p_event_state':'needs_check','p_lat':0,'p_lon':0,
           'p_observed':datetime.now(timezone.utc).isoformat()}
    assert rpc('gi_incident_draft',draft,token)==incident
    path='gi-pilot-incident-photos/'+incident+'/01'
    url=BASE+'/storage/v1/object/'+path
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=')
    def headers(t):
        return {'apikey':KEY,'Authorization':'Bearer '+t,'Content-Type':'image/png'}
    def download(t):
        return http.get(url,headers=headers(t),timeout=10)
    assert http.post(url,headers=headers(token),data=png,timeout=10).ok
    assert download(token).content==png
    params={'p_user':uid,'p_suspend':True,'p_reason':'Sintetinė prieigos patikra'}
    for _ in range(40):
        res=http.post(REST+'/rpc/gi_my_access_state',headers={'apikey':KEY,'Authorization':'Bearer '+token},json={},timeout=5)
        if res.ok: break
        time.sleep(.25)
    assert res.ok and res.json()=='active',(res.status_code,res.text[:160])
    chief_id=rows('gi_profiles',chief,'select=id&role=eq.admin')[0]['id']
    rpc('gi_set_account_access',dict(params,p_user=chief_id),chief,{400,403})
    rpc('gi_set_account_access',params,token,{400,403})
    rpc('gi_set_account_access',params,None,{401,403,404})
    def assert_denied(t):
        for table,key_ in [('gi_tasks',task),('gi_work_logs',log),('gi_incidents',incident)]:
            assert rows(table,t,'select=id&id=eq.'+key_)==[],table
        assert not download(t).ok
        assert not http.post(BASE+'/storage/v1/object/sign/'+path,
             headers={'apikey':KEY,'Authorization':'Bearer '+t},json={'expiresIn':60},timeout=10).ok
        assert not http.post(BASE+'/storage/v1/object/gi-pilot-incident-photos/'+incident+'/02',
             headers=headers(t),data=png,timeout=10).ok
        rpc('gi_task_action',{'p_id':task,'p_action':'accept','p_note':None},t,{400,403})
        rpc('gi_record_dated_time',{'p_date':(date.today()-timedelta(days=1)).isoformat(),
            'p_request':key,'p_general':True,'p_project':None,'p_minutes':90,'p_task_id':task,
            'p_activity_title':None,'p_note':'Patikrintas testo įrašas'},t,{400,403})
    assert rpc('gi_set_account_access',params,chief) is True
    assert rpc('gi_set_account_access',params,chief) is True
    assert rpc('gi_my_access_state',{},token)=='suspended'
    assert_denied(token)
    # A suspended member's existing assignment is retained, but new work and
    # role escalation by other staff must be rejected atomically.
    new_task=submit(chief,'suspended-member-assignment')
    step(new_task,'publish',chief)
    rpc('gi_assign_task',{'p_id':new_task,'p_volunteer':uid},chief,{400,403})
    assert rows('gi_tasks',chief,'select=status,assigned_to&id=eq.'+new_task)==[{'status':'pool','assigned_to':None}]
    proposal=submit(chief,'suspended-member-proposal')
    rpc('gi_assign_proposed_task',{'p_id':proposal,'p_volunteer':uid},chief,{400,403})
    assert rows('gi_tasks',chief,'select=status,assigned_to&id=eq.'+proposal)==[{'status':'proposed','assigned_to':None}]
    rpc('gi_set_user_role',{'p_user':uid,'p_role':'admin'},chief,{400,403})
    assert rows('gi_profiles',chief,'select=role&id=eq.'+uid)==[{'role':'volunteer'}]
    blocked_login=login(email)
    assert_denied(blocked_login)
    assert rows('gi_profiles',token,'select=id&role=eq.volunteer')==[{'id':uid}]
    assert rows('gi_work_logs',chief,'select=minutes,review_status&id=eq.'+log)==[{'minutes':90,'review_status':'approved'}]
    assert rpc('gi_set_account_access',dict(params,p_suspend=False),chief) is False
    assert rpc('gi_my_access_state',{},token)=='sign_in_required'
    assert_denied(token)
    assert_denied(blocked_login)
    refreshed=request('POST',AUTH+'/token?grant_type=refresh_token',None,{'refresh_token':session['refresh_token']})['access_token']
    assert_denied(refreshed)
    fresh=login(email)
    assert rpc('gi_my_access_state',{},fresh)=='active'
    assert rows('gi_tasks',fresh,'select=id&id=eq.'+task)==[{'id':task}]
    assert rows('gi_work_logs',fresh,'select=id&id=eq.'+log)==[{'id':log}]
    assert download(fresh).content==png
    rpc('gi_assign_task',{'p_id':new_task,'p_volunteer':uid},chief)
    assert rows('gi_tasks',fresh,'select=id&id=eq.'+new_task)==[{'id':new_task}]
    print('PASS new assignment and role change denied while suspended, proposal rollback and assignment after restoration',flush=True)
    assert rpc('gi_set_account_access',dict(params,p_suspend=False),chief) is False
    assert sql(f"SELECT count(*) FROM private.gi_access_events WHERE target_id='{uid}'")=='2'
    assert rows('gi_tasks',chief,'select=status,assigned_to&id=eq.'+task)==[{'status':'assigned','assigned_to':uid}]
    print('PASS access prototype: suspend/restore, old and refreshed sessions denied, owner RLS/Storage, audit and history preserved',flush=True)

    # Separate candidate and coordinator cases; retain the existing volunteer case.
    # The previous test changes no real accounts, and all IDs originate from fixtures.
    candidate_id,candidate_email,candidate_token=fixture('access-candidate')
    rpc('gi_approve_candidate',{'p_user':candidate_id},chief)
    candidate_log=record(candidate_token)
    assert rows('gi_work_logs',candidate_token,'select=id&id=eq.'+candidate_log)==[{'id':candidate_log}]
    candidate_params=dict(params,p_user=candidate_id)
    assert rpc('gi_set_account_access',candidate_params,chief) is True
    for t in (candidate_token,login(candidate_email)):
        assert rpc('gi_my_access_state',{},t)=='suspended'
        assert rows('gi_work_logs',t,'select=id&id=eq.'+candidate_log)==[]
        rpc('gi_record_volunteer_time',{'p_task_id':None,'p_minutes':15,
            'p_activity_title':'Sintetinis kandidato bandymas','p_note':'Užblokuota'},t,{400,403})
        request('POST',REST+'/gi_feedback',t,{'reporter_id':candidate_id,
            'category':'klaida','message':'Užblokuota prieiga neturi įrašyti pastabos'},expected={400,401,403})
    assert rpc('gi_set_account_access',dict(candidate_params,p_suspend=False),chief) is False
    assert rows('gi_work_logs',candidate_token,'select=id&id=eq.'+candidate_log)==[]
    assert rows('gi_work_logs',login(candidate_email),'select=id&id=eq.'+candidate_log)==[{'id':candidate_log}]

    coordinator_id,coordinator_email,coordinator_token=fixture('access-coordinator')
    rpc('gi_set_user_role',{'p_user':coordinator_id,'p_role':'coordinator'},chief)
    # The appointed-reviewer fixture is modified only after all earlier tests.
    sql(f"UPDATE private.gi_time_reviewers SET user_id='{coordinator_id}' WHERE appointment='coordinator'")
    assert candidate_log in rpc('gi_reviewable_logs',{'p_ids':[candidate_log]},coordinator_token)
    assert rows('gi_work_logs',coordinator_token,'select=id&id=eq.'+candidate_log)==[{'id':candidate_log}]
    assert rpc('gi_member_emails',{'p_ids':[candidate_id]},coordinator_token)[0]['user_id']==candidate_id
    coordinator_params=dict(params,p_user=coordinator_id)
    # Staff status API returns only requested members and only to an administrator.
    ids=[candidate_id,coordinator_id]
    def access_states():
        return {x['user_id']:x['suspended'] for x in rpc('gi_account_access_states',{'p_ids':ids},chief)}
    assert access_states()=={candidate_id:False,coordinator_id:False}
    def availability(t):
        return {x['user_id']:x['available'] for x in rpc('gi_assignment_availability',{'p_ids':ids},t)}
    assert availability(chief)==availability(coordinator_token)=={candidate_id:True,coordinator_id:True}
    for t in (coordinator_token,candidate_token,login(candidate_email),None):
        rpc('gi_account_access_states',{'p_ids':ids},t,{400,401,403,404})
    rpc('gi_account_access_states',{'p_ids':[candidate_id]*101},chief,{400,403})
    for t in (candidate_token,login(candidate_email),None):
        rpc('gi_assignment_availability',{'p_ids':ids},t,{400,401,403,404})
    rpc('gi_assignment_availability',{'p_ids':[candidate_id]*101},chief,{400,403})
    rpc('gi_set_account_access',dict(params,p_user=candidate_id),coordinator_token,{400,403})
    assert rpc('gi_set_account_access',coordinator_params,chief) is True
    assert access_states()=={candidate_id:False,coordinator_id:True}
    assert availability(chief)=={candidate_id:True,coordinator_id:False}
    rpc('gi_assignment_availability',{'p_ids':ids},coordinator_token,{400,403})
    for t in (coordinator_token,login(coordinator_email)):
        assert rpc('gi_my_access_state',{},t)=='suspended'
        assert rows('gi_work_logs',t,'select=id&id=eq.'+candidate_log)==[]
        assert rpc('gi_reviewable_logs',{'p_ids':[candidate_log]},t)==[]
        assert rpc('gi_review_queue',{},t)==[]
        review(t,candidate_log,{400,403})
        rpc('gi_member_emails',{'p_ids':[candidate_id]},t,{400,403})
        rpc('gi_approve_volunteer',{'p_user':candidate_id},t,{400,403})
        rpc('gi_submit_task',{'p_source_ref':RUN+'-blocked-coordinator','p_title':'QA denied',
            'p_details':'Sintetinis testas','p_priority':'high','p_due':None},t,{400,403})
    assert rows('gi_work_logs',chief,'select=review_status&id=eq.'+candidate_log)==[{'review_status':'submitted'}]
    assert rpc('gi_set_account_access',dict(coordinator_params,p_suspend=False),chief) is False
    assert access_states()=={candidate_id:False,coordinator_id:False}
    assert rpc('gi_reviewable_logs',{'p_ids':[candidate_log]},coordinator_token)==[]
    restored_coordinator=login(coordinator_email)
    assert availability(restored_coordinator)=={candidate_id:True,coordinator_id:True}
    assert candidate_log in rpc('gi_reviewable_logs',{'p_ids':[candidate_log]},restored_coordinator)
    review(restored_coordinator,candidate_log)
    assert rows('gi_work_logs',chief,'select=review_status&id=eq.'+candidate_log)==[{'review_status':'approved'}]
    print('PASS access matrix: candidate owner data and feedback denied; appointed coordinator review, member lookup and write authority revoked/restored',flush=True)

if __name__=='__main__':
    user=main()
    if os.environ.get('QA_BROWSER'):
        from screens import exercise
        exercise(user,PASSWORD)
    exercise_access_baseline(user)
    exercise_access_prototype(user)
    if os.environ.get('QA_BROWSER'):
        from screens import exercise_access_ui
        member_id,member_email,_=fixture('access-ui')
        rpc('gi_approve_volunteer',{'p_user':member_id},login(user))
        exercise_access_ui(user,PASSWORD,member_id,member_email)

    # Reuse this disposable stack once for the additive image migration's SQL
    # role matrix and real Storage HTTP contract. The retained synthetic image
    # also becomes part of the existing encrypted backup/restore fixture.
    from feedback_images import exercise_feedback_image_acceptance
    exercise_feedback_image_acceptance(rest_base=REST,storage_base=BASE+'/storage/v1',
                                      db_url=DB,anon_key=KEY,http=http,sql=sql,fixture=fixture)

    from real_case_core import exercise_real_case_core
    exercise_real_case_core(login(user))

