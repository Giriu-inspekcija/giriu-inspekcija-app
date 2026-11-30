"""Trusted failure-only email sender. No OpenAI calls, no logs or user content."""
import json, os, re, sys, urllib.request, urllib.error
def payload(run, attempt, result):
    if not re.fullmatch(r'[0-9]+',run) or not re.fullmatch(r'[0-9]+',attempt):raise ValueError('invalid run identity')
    if result not in ('failure','cancelled'):return None
    return {'from':'Giriu inspekcija <agentas@notify.giriuinspekcija.lt>','to':['zelaurynas@gmail.com'],'subject':'GI-AGENT-STOP-'+run+' | Vystymo agentas sustojo','text':'Automatinis GI vystymo agentas sustojo nebaiges vykdymo. Busena: '+result+'. Patikrinkite darbo eiga ir klaidos priezasti: https://github.com/Giriu-inspekcija/giriu-inspekcija-app/actions/runs/'+run}
def self_test():
    assert payload('123','1','success') is None
    assert payload('123','1','skipped') is None
    assert payload('123','1','failure')['to']==['zelaurynas@gmail.com']
    assert payload('123','1','cancelled')['subject'].startswith('GI-AGENT-STOP-123')
    print('PASS alert only on failure/cancellation, fixed recipient, no network')
def main():
    if sys.argv[1:]==['--self-test']:self_test();return
    run=os.environ['GITHUB_RUN_ID'];attempt=os.environ['GITHUB_RUN_ATTEMPT']
    data=payload(run,attempt,os.environ['GI_DEVELOP_RESULT'])
    if data is None:return
    key=os.environ.get('GI_AGENT_ALERT_RESEND_KEY')
    if not key:raise SystemExit('Missing dedicated GI_AGENT_ALERT_RESEND_KEY; no email delivered')
    req=urllib.request.Request('https://api.resend.com/emails',data=json.dumps(data).encode(),headers={'Authorization':'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':'gi-agent-stop-'+run+'-'+attempt},method='POST')
    try:
        with urllib.request.urlopen(req,timeout=25) as resp:
            if not 200<=resp.status<300:raise RuntimeError('email not accepted')
            result=json.load(resp)
        if not result.get('id'):raise RuntimeError('email acceptance not confirmed')
        print('Resend accepted failure alert; delivery must be verified separately')
    except urllib.error.HTTPError as e:raise SystemExit('Resend HTTP '+str(e.code))
if __name__=='__main__':main()
