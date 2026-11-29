"""Isolated lifecycle regression: no production records, no physical deletion."""
import uuid
from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from pilot import BASE, KEY, REST, http, rpc, rows, request, submit, step, record, review

def exercise(chief, coord, vol, uid):
    due=(datetime.now(timezone.utc)+timedelta(days=2)).replace(microsecond=0).isoformat()
    task=submit(chief,'lifecycle',due)
    step(task,'publish',chief)
    rpc('gi_assign_task',{'p_id':task,'p_volunteer':uid},chief)
    step(task,'accept',vol)
    step(task,'start',vol)
    log=record(vol,task)
    before=rows('gi_tasks',chief,'select=id,source_ref,status,assigned_to,due_at,title,details&id=eq.'+task)[0]
    def payload(ids,action='archive',key=None):
        return {'p_ids':ids,'p_action':action,'p_reason':'Sintetinė archyvo patikra','p_request':key or str(uuid.uuid4())}
    def lifecycle(ids,action='archive',token=chief,key=None,expected=None):
        return rpc('gi_task_lifecycle',payload(ids,action,key),token,expected)
    def listed(view,token=chief):
        return [x['id'] for x in rpc('gi_search_tasks_page',{'p_before_created_at':None,'p_before_id':None,'p_limit':100,'p_filter':view,'p_search':'QA lifecycle','p_owner':None,'p_due_filter':'all'},token)]
    for token in (vol,None):
        lifecycle([task],token=token,expected={400,401,403,404})
    assert task in listed('active',vol)
    original_counts=rpc('gi_deadline_counts',{},vol)[0]
    key=str(uuid.uuid4())
    # Same request ID, including an actual competing retry, commits just once.
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(lambda _:lifecycle([task],token=coord,key=key),range(2)))
    assert results==[1,1],results
    assert task not in listed('active') and task not in listed('all',vol)
    assert task in listed('archived',vol)
    assert len(rows('gi_task_events',chief,'select=id&action=eq.archive&task_id=eq.'+task))==1
    assert rpc('gi_deadline_counts',{},vol)[0]['upcoming']==original_counts['upcoming']-1
    rpc('gi_task_action',{'p_id':task,'p_action':'submit','p_note':'Neturi būti išsaugota'},vol,{400,403})
    rpc('gi_change_task_due',{'p_id':task,'p_expected':due,'p_due':None},chief,{400,403})
    rpc('gi_record_dated_time',{'p_task_id':task,'p_minutes':15,'p_activity_title':None,'p_note':'Užrakintas darbas','p_date':datetime.now(timezone.utc).date().isoformat(),'p_project':None,'p_general':True,'p_request':str(uuid.uuid4())},vol,{400,403})
    request('POST',REST+'/gi_thread_entries',vol,{'task_id':task,'kind':'note','body':'Neturi būti įrašyta'},expected={400,401,403})
    assert not http.post(BASE+'/storage/v1/object/gi-thread-files/'+uid+'/task/'+task+'/'+str(uuid.uuid4())+'.png',headers={'apikey':KEY,'Authorization':'Bearer '+vol,'Content-Type':'image/png'},data=b'not-a-real-image',timeout=10).ok
    # Existing time can still be reviewed and remains in accounting.
    review(chief,log)
    assert rows('gi_work_logs',vol,'select=minutes,review_status&id=eq.'+log)==[{'minutes':90,'review_status':'approved'}]
    assert lifecycle([task],'restore')==1
    assert rows('gi_tasks',chief,'select=id,source_ref,status,assigned_to,due_at,title,details&id=eq.'+task)[0]==before
    # A delayed retry cannot rearchive after restore.
    assert lifecycle([task],token=coord,key=key)==1
    assert task in listed('active')
    assert lifecycle([task],'cancel')==1
    assert task in listed('cancelled') and task not in listed('active')
    assert rows('gi_work_logs',vol,'select=minutes,review_status&id=eq.'+log)==[{'minutes':90,'review_status':'approved'}]
    assert lifecycle([task])==1
    assert lifecycle([task],'restore')==1
    assert task in listed('cancelled')
    a,b=submit(chief,'lifecycle-batch-a'),submit(chief,'lifecycle-batch-b')
    lifecycle([a,str(uuid.uuid4())],expected={400,403})
    assert rows('gi_tasks',chief,'select=archived_at&id=eq.'+a)==[{'archived_at':None}]
    assert lifecycle([a,b])==2
    assert lifecycle([a,b],'restore')==2
    print('PASS lifecycle role denial, atomic batch, retry, restore, cancellation, time/ALF preservation and stale-client guards',flush=True)
