"""Synthetic CI only: bounded diagnostic, never raw log or production data."""
import collections, json, os, pathlib, re, subprocess, sys, tempfile
PATTERN=re.compile(r'Traceback|File ".*(?:tests/|scripts/)|AssertionError|TimeoutError|SyntaxError|waiting for (?:locator|get_by)|locator resolved|strict mode violation|not ok |ERROR:|Error:|FAIL |Expected:|Received:',re.I)
def clean(line):
    fixture=re.search(r'^\s*Missing disposable receipt fixture setting: (GI_RECEIPT_[A-Z_]+)\s*
    if re.search(r'authorization|password|api[_ -]?key|service[_ -]?role|secret|bearer|cookie|postgres(?:ql)?://',line,re.I):return '[sensitive diagnostic omitted]'
    line=re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}','[EMAIL]',line)
    line=re.sub(r'(?:sk-|sb_secret_|eyJ)[A-Za-z0-9_.-]+|[A-Za-z0-9_+/=-]{40,}','[REDACTED]',line)
    return line.strip()[:400]
def self_test():
    assert 'TimeoutError' in clean('playwright.TimeoutError: waiting for locator("summary")')
    assert clean('ordinary output')==''
    assert clean('Missing disposable receipt fixture setting: GI_RECEIPT_SUBMIT_TOKEN')=='Missing disposable receipt fixture setting: GI_RECEIPT_SUBMIT_TOKEN'
    assert clean('Missing disposable receipt fixture setting: GI_RECEIPT_SUBMIT_TOKEN secretvalue')==''
    assert clean('ERROR: Authorization: Bearer xxx')=='[sensitive diagnostic omitted]'
    assert '[EMAIL]' in clean('AssertionError: someone@example.org')
    assert 'sk-abcdef' not in clean('Error: sk-abcdef')
    with tempfile.TemporaryDirectory() as d:
        env={**os.environ,'RUNNER_TEMP':d,'GITHUB_RUN_ID':'123','GITHUB_RUN_ATTEMPT':'1','GI_HEAD_SHA':'a'*40}
        p=subprocess.run([sys.executable,__file__,'--',sys.executable,'-c','print("TimeoutError: waiting for locator synthetic"); raise SystemExit(7)'],env=env,capture_output=True,text=True)
        assert p.returncode==7
        r=json.loads((pathlib.Path(d)/'gi-ci-diagnostic.json').read_text())
        assert r['run_id']=='123' and r['attempt']=='1' and r['head_sha']=='a'*40 and r['exit_code']==7
        assert r['lines']==['TimeoutError: waiting for locator synthetic']
    print('PASS diagnostic filter, redaction, actual failing child exit and exact run manifest')
def main():
    if sys.argv[1:]==['--self-test']:self_test();return 0
    if len(sys.argv)<3 or sys.argv[1]!='--':raise SystemExit('usage: -- command args')
    lines=collections.deque(maxlen=32)
    proc=subprocess.Popen(sys.argv[2:],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,errors='replace',bufsize=1)
    for line in proc.stdout:
        print(line,end='',flush=True)
        s=clean(line)
        if s:lines.append(s)
    rc=proc.wait()
    if rc:
        out=pathlib.Path(os.environ['RUNNER_TEMP'])/'gi-ci-diagnostic.json'
        out.write_text(json.dumps({'schema':1,'run_id':os.environ.get('GITHUB_RUN_ID'),'attempt':os.environ.get('GITHUB_RUN_ATTEMPT'),'head_sha':os.environ.get('GI_HEAD_SHA'),'exit_code':rc,'lines':list(lines)},ensure_ascii=False),encoding='utf-8')
    return rc if rc>=0 else 128-rc
if __name__=='__main__':raise SystemExit(main())
,line)
    if fixture:return 'Missing disposable receipt fixture setting: '+fixture.group(1)
    if not PATTERN.search(line):return ''
    if re.search(r'authorization|password|api[_ -]?key|service[_ -]?role|secret|bearer|cookie|postgres(?:ql)?://',line,re.I):return '[sensitive diagnostic omitted]'
    line=re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}','[EMAIL]',line)
    line=re.sub(r'(?:sk-|sb_secret_|eyJ)[A-Za-z0-9_.-]+|[A-Za-z0-9_+/=-]{40,}','[REDACTED]',line)
    return line.strip()[:400]
def self_test():
    assert 'TimeoutError' in clean('playwright.TimeoutError: waiting for locator("summary")')
    assert clean('ordinary output')==''
    assert clean('ERROR: Authorization: Bearer xxx')=='[sensitive diagnostic omitted]'
    assert '[EMAIL]' in clean('AssertionError: someone@example.org')
    assert 'sk-abcdef' not in clean('Error: sk-abcdef')
    with tempfile.TemporaryDirectory() as d:
        env={**os.environ,'RUNNER_TEMP':d,'GITHUB_RUN_ID':'123','GITHUB_RUN_ATTEMPT':'1','GI_HEAD_SHA':'a'*40}
        p=subprocess.run([sys.executable,__file__,'--',sys.executable,'-c','print("TimeoutError: waiting for locator synthetic"); raise SystemExit(7)'],env=env,capture_output=True,text=True)
        assert p.returncode==7
        r=json.loads((pathlib.Path(d)/'gi-ci-diagnostic.json').read_text())
        assert r['run_id']=='123' and r['attempt']=='1' and r['head_sha']=='a'*40 and r['exit_code']==7
        assert r['lines']==['TimeoutError: waiting for locator synthetic']
    print('PASS diagnostic filter, redaction, actual failing child exit and exact run manifest')
def main():
    if sys.argv[1:]==['--self-test']:self_test();return 0
    if len(sys.argv)<3 or sys.argv[1]!='--':raise SystemExit('usage: -- command args')
    lines=collections.deque(maxlen=32)
    proc=subprocess.Popen(sys.argv[2:],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,errors='replace',bufsize=1)
    for line in proc.stdout:
        print(line,end='',flush=True)
        s=clean(line)
        if s:lines.append(s)
    rc=proc.wait()
    if rc:
        out=pathlib.Path(os.environ['RUNNER_TEMP'])/'gi-ci-diagnostic.json'
        out.write_text(json.dumps({'schema':1,'run_id':os.environ.get('GITHUB_RUN_ID'),'attempt':os.environ.get('GITHUB_RUN_ATTEMPT'),'head_sha':os.environ.get('GI_HEAD_SHA'),'exit_code':rc,'lines':list(lines)},ensure_ascii=False),encoding='utf-8')
    return rc if rc>=0 else 128-rc
if __name__=='__main__':raise SystemExit(main())
