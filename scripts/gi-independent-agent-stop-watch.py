"""Independent, default-branch-only terminal agent alert. Never execute agent code."""
import base64, json, os, re, sys, urllib.parse, urllib.request, urllib.error
REPO='Giriu-inspekcija/giriu-inspekcija-app'
BRANCH='feat/stage2c-case-management-20261129'
WORKFLOW='GI bounded API development session'
PATH='.github/workflows/gi-bounded-api-worker.yml'
FAILURES={'failure','cancelled','timed_out','startup_failure','stale'}
def eligible(run):
    return (run.get('name')==WORKFLOW and run.get('path','').split('@')[0]==PATH
            and run.get('head_branch')==BRANCH and run.get('head_repository',{}).get('full_name')==REPO
            and run.get('event')=='pull_request' and run.get('status')=='completed'
            and run.get('conclusion') in FAILURES and type(run.get('id')) is int
            and type(run.get('run_attempt')) is int)
def actual_failure(jobs):
    return any(j.get('name')=='develop' and j.get('conclusion') in FAILURES
               and j.get('started_at') for j in jobs)
def intentional_pause(state):
    return bool(state.get('checkpoint',{}).get('agent_paused')
                or (state.get('status')=='held' and state.get('mode')=='manual'))
def build_message(run,recipient,test=False):
    if not re.fullmatch(r'[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+',recipient):raise ValueError('invalid configured recipient')
    rid=str(run['id']); attempt=str(run['run_attempt'])
    if not rid.isdigit() or not attempt.isdigit():raise ValueError('invalid run identity')
    subject=('GI-AGENT-TEST-' if test else 'GI-AGENT-STOP-')+rid
    body=('Bandomasis sutrikimo signalas. Agentas nepaleistas.' if test else
          'GI vystymo agentas sustojo nebaiges vykdymo. Busena: '+run['conclusion']+
          '. Vykdymas: https://github.com/'+REPO+'/actions/runs/'+rid)
    return {'from':'Giriu inspekcija <agentas@notify.giriuinspekcija.lt>','to':[recipient],
            'subject':subject,'text':body}, ('gi-agent-test-' if test else 'gi-agent-stop-')+rid+'-'+attempt
def api(path):
    req=urllib.request.Request('https://api.github.com/repos/'+REPO+path,headers={
        'Authorization':'Bearer '+os.environ['GH_TOKEN'],'Accept':'application/vnd.github+json',
        'X-GitHub-Api-Version':'2022-11-28','User-Agent':'GI-independent-agent-watch'})
    with urllib.request.urlopen(req,timeout=25) as r:return json.load(r)
def send(run,test=False):
    msg,key=build_message(run,os.environ.get('GI_AGENT_ALERT_TO',''),test)
    secret=os.environ.get('GI_AGENT_ALERT_RESEND_KEY')
    if not secret:raise SystemExit('Missing dedicated email sender key')
    req=urllib.request.Request('https://api.resend.com/emails',data=json.dumps(msg).encode(),
        headers={'Authorization':'Bearer '+secret,'Content-Type':'application/json','Idempotency-Key':key},method='POST')
    try:
        with urllib.request.urlopen(req,timeout=25) as r:result=json.load(r)
    except urllib.error.HTTPError as e:raise SystemExit('Resend HTTP '+str(e.code))
    if not result.get('id'):raise SystemExit('Email acceptance not confirmed')
    print('Email accepted by Resend. Actual delivery requires provider verification.')
def self_test():
    r={'name':WORKFLOW,'path':PATH,'head_branch':BRANCH,'head_repository':{'full_name':REPO},
       'event':'pull_request','status':'completed','conclusion':'failure','id':123,'run_attempt':1}
    assert eligible(r)
    for result in ('success','skipped','action_required','neutral'):
        assert not eligible(dict(r,conclusion=result))
    assert not eligible(dict(r,head_repository={'full_name':'another/repo'}))
    assert not eligible(dict(r,head_branch='main'))
    assert not actual_failure([{'name':'develop','conclusion':'skipped','started_at':None}])
    assert actual_failure([{'name':'develop','conclusion':'failure','started_at':'now'}])
    assert intentional_pause({'checkpoint':{'agent_paused':True}})
    assert not intentional_pause({'status':'free','checkpoint':{'agent_paused':False}})
    m,k=build_message(r,'owner@example.org')
    assert m['to']==['owner@example.org'] and k=='gi-agent-stop-123-1'
    assert build_message(r,'owner@example.org',True)[0]['subject'].startswith('GI-AGENT-TEST-')
    print('PASS terminal-only filter, exact source, real develop job, pause suppression, duplicate key and test distinction')
def main():
    if sys.argv[1:]==['--self-test']:self_test();return
    if os.environ.get('GITHUB_REPOSITORY')!=REPO or os.environ.get('GITHUB_REF')!='refs/heads/main':
        raise SystemExit('Trusted default branch required')
    event=json.load(open(os.environ['GITHUB_EVENT_PATH'],encoding='utf-8'))
    if os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch':
        if str(event.get('inputs',{}).get('send_test')).lower()!='true':return
        send({'id':int(os.environ['GITHUB_RUN_ID']),'run_attempt':int(os.environ['GITHUB_RUN_ATTEMPT']),'conclusion':'failure'},True);return
    if os.environ.get('GITHUB_EVENT_NAME')!='workflow_run':return
    run=event.get('workflow_run',{})
    if not eligible(run):print('Not a terminal target agent failure');return
    # Re-read trusted metadata, do not trust event alone.
    live=api('/actions/runs/'+str(run['id']))
    if not eligible(live) or live['run_attempt']!=run['run_attempt']:return
    jobs=api('/actions/runs/'+str(run['id'])+'/attempts/'+str(run['run_attempt'])+'/jobs?per_page=100')['jobs']
    if not actual_failure(jobs):print('No actual failed develop job');return
    state=json.loads(base64.b64decode(api('/contents/.gi-control/state.json?ref=control/gi-development')['content']))
    if intentional_pause(state):print('Intentional pause; no alert');return
    # A completed older session is not an interruption if a real successor is already active.
    active=api('/actions/workflows/gi-bounded-api-worker.yml/runs?branch='+urllib.parse.quote(BRANCH,safe='')+'&status=in_progress&per_page=30')['workflow_runs']
    for other in active:
        if other['id']>run['id'] and other.get('head_repository',{}).get('full_name')==REPO:
            jj=api('/actions/runs/'+str(other['id'])+'/jobs?per_page=100')['jobs']
            if any(j['name']=='develop' and j['status']=='in_progress' for j in jj):
                print('Active successor; no interruption email');return
    # Persist a marker via workflow artifact after provider acceptance; no raw logs or secrets.
    marker='gi-agent-alert-sent-'+str(run['id'])+'-'+str(run['run_attempt'])
    existing=api('/actions/artifacts?name='+urllib.parse.quote(marker,safe='')+'&per_page=10')['artifacts']
    if any(not x['expired'] for x in existing):print('Alert already accepted');return
    send(run)
    from pathlib import Path
    p=Path(os.environ['RUNNER_TEMP'])/'gi-alert-marker.txt'
    p.write_text(marker+'\n',encoding='utf-8')
    with open(os.environ['GITHUB_OUTPUT'],'a',encoding='utf-8') as f:f.write('marker='+marker+'\n')
if __name__=='__main__':main()
