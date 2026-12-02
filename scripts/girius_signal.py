"""Send wake-ups from trusted GitHub metadata without executing worker code."""

import argparse
import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

REPO = 'Giriu-inspekcija/giriu-inspekcija-app'
CONTROL = 'control/gi-development'
STATE_PATH = '.gi-control/state.json'
CARRIER = 'chore/girius-v2-sandbox'
CARRIER_TITLE = 'Girius v2 – signalų kanalas'
WORKER_PATH = '.github/workflows/gi-bounded-api-worker.yml'
VERIFY_PATH = '.github/workflows/verify-public-deployment.yml'
SMOKE_PATH = '.github/workflows/girius-signal-smoke.yml'
PREFIX = 'GIRIUS_SIGNAL_V2 '
BOT_ID = 41898282  # GitHub Actions App's bot account
FAILURES = {'failure', 'cancelled', 'timed_out', 'startup_failure', 'stale', 'action_required'}


def api(path, body=None):
    url = f'https://api.github.com/repos/{REPO}{path}'
    request = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers={
        'Authorization': 'Bearer ' + os.environ['GH_TOKEN'],
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
    })
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            if response.status == 204:
                return None
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(f'GitHub API HTTP {error.code} for {path.split("?")[0]}') from None


def ref(branch):
    return api('/git/ref/heads/' + branch)['object']['sha']


def snapshot():
    pinned = ref(CONTROL)
    if not valid_sha(pinned):
        raise ValueError('invalid control ref')
    document = api(f'/contents/{STATE_PATH}?ref={pinned}')
    state = json.loads(base64.b64decode(document['content']))
    if state.get('schema') != 2 or not isinstance(state.get('checkpoint'), dict):
        raise ValueError('unsupported control state')
    return pinned, state['checkpoint']


def positive(value):
    return type(value) is int and value > 0


def valid_sha(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{40}', value) is not None


def valid_session(value):
    return isinstance(value, str) and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}', value) is not None


def run_identity(run):
    return (
        run.get('id'), run.get('run_attempt'), run.get('head_sha'), run.get('head_branch'),
        run.get('path', '').split('@', 1)[0], run.get('event'),
        (run.get('head_repository') or {}).get('full_name'), run.get('status'), run.get('conclusion'),
    )


def budget_exhausted(ledger):
    counters = [('used_calls', 'limit_calls'), ('reserved_cents', 'limit_cents')]
    return ledger.get('reason') == 'cumulative API cap reached' or any(
        type(ledger.get(used)) is int and type(ledger.get(limit)) is int and ledger[used] >= ledger[limit]
        for used, limit in counters
    )


def worker_result(run, route, ledger, jobs):
    if not route or not ledger or route.get('session') != ledger.get('session'):
        return None
    if not valid_session(ledger.get('session')) or not positive(route.get('pr')):
        return None
    if not valid_sha(route.get('launch')) or route.get('launch') != run['head_sha']:
        return None
    if ledger.get('run_id') not in (None, run['id']):
        return None
    if route.get('branch') != run['head_branch'] or run['event'] not in ('pull_request', 'workflow_dispatch'):
        return None
    # A same-path workflow also runs on subsequent staging pushes with its job skipped.
    if not any(j.get('name') == 'develop' and j.get('conclusion') in FAILURES | {'success'}
               and j.get('started_at') for j in jobs):
        # A workflow that fails before its job starts still needs diagnosis if its launch is exact.
        if run['conclusion'] not in {'startup_failure', 'timed_out', 'cancelled', 'failure', 'action_required'}:
            return None
        if jobs and all(j.get('conclusion') in {'skipped', 'neutral'} for j in jobs):
            return None
    if run['conclusion'] == 'success' and ledger.get('complete') is True and ledger.get('phase') == 'review-required':
        return 'release_candidate'
    if budget_exhausted(ledger):
        return 'budget_exhausted'
    if any(row.get('reason') == 'bounded iteration limit' for row in ledger.get('blocks', [])):
        return 'iteration_limit'
    if run['conclusion'] in FAILURES:
        return 'worker_' + run['conclusion']
    return 'worker_succeeded' if run['conclusion'] == 'success' else None


def signal(run, control_sha, result, session=None, pull_request=None):
    return {
        'session': session,
        'run_id': run['id'],
        'attempt': run['run_attempt'],
        'pr': pull_request,
        'commit': run['head_sha'],
        'result': result,
        'state': f'https://github.com/{REPO}/blob/{control_sha}/{STATE_PATH}',
    }


CI_PATHS = {'.github/workflows/ci.yml': 'Synthetic pilot static contract checks',
            '.github/workflows/pilot-acceptance.yml': 'Pilot user journeys'}


def pending_ci(checkpoint):
    progress = checkpoint.get('girius_v2') or {}
    wait = (progress.get('business') or {}).get('awaiting_ci') or {}
    route = checkpoint.get('v4_ocr_agent') or {}
    paths = wait.get('paths')
    if (wait.get('status') != 'waiting' or not valid_session(wait.get('stage'))
            or not valid_sha(wait.get('head')) or not positive(wait.get('pr'))
            or not isinstance(paths, list) or not paths or any(p not in CI_PATHS for p in paths)
            or len(paths) != len(set(paths)) or wait['pr'] != route.get('pr')
            or not valid_session(route.get('session')) or not route.get('branch')):
        return None
    return wait, route


def ci_candidate(run, pinned, checkpoint):
    pending = pending_ci(checkpoint)
    if not pending:
        return None
    wait, route = pending
    sha, branch = wait['head'], route['branch']
    if (run['head_sha'] != sha or run['head_branch'] != branch or run['path'] not in wait['paths']
            or run['event'] != 'pull_request'):
        return None
    pr = api('/pulls/' + str(wait['pr']))
    if (pr['state'] != 'open' or not pr['draft'] or pr['head']['sha'] != sha or pr['head']['ref'] != branch
            or pr['head']['repo']['full_name'] != REPO):
        return None
    runs = []
    for path in sorted(wait['paths']):
        current = latest_run(sha, path, branch)
        if (not current or current['event'] != 'pull_request' or current['name'] != CI_PATHS[path]
                or current['status'] != 'completed' or current['conclusion'] not in FAILURES | {'success'}):
            return None
        runs.append(current)
    # Only the last completion can publish. The watchdog retries that same source.
    last = max(runs, key=lambda row: (row['updated_at'], row['id'], row['run_attempt']))
    if (last['id'], last['run_attempt']) != (run['id'], run['run_attempt']):
        return None
    progress = checkpoint['girius_v2']
    if f"{run['id']}:{run['run_attempt']}" in progress.get('handled', {}):
        return None
    key_parts = [wait['stage'], sha] + sorted(wait['paths'])
    stage_key = '|'.join(key_parts)
    if stage_key in progress.get('completed_ci_stages', {}):
        return None
    result = 'stage_ci_success' if all(row['conclusion'] == 'success' for row in runs) else 'stage_ci_failure'
    return {**signal(run, pinned, result, route['session'], wait['pr']), 'stage_key': stage_key,
            'checks': [[row['id'], row['run_attempt'], row['conclusion']] for row in runs]}


def candidate(run):
    run_id, attempt, sha, branch, path, event, repository, status, conclusion = run_identity(run)
    if not positive(run_id) or not positive(attempt) or not valid_sha(sha):
        return None
    if repository != REPO or status != 'completed' or conclusion not in FAILURES | {'success'}:
        return None
    if path == VERIFY_PATH and branch == 'main' and event in ('push', 'workflow_dispatch'):
        if sha != ref('main'):
            return None
        pinned, _ = snapshot()
        return signal(run, pinned, 'production_verified' if conclusion == 'success' else 'production_failed')
    if path in CI_PATHS:
        return ci_candidate(run, *snapshot())
    if path != WORKER_PATH:
        return None
    pinned, checkpoint = snapshot()
    ledger = checkpoint.get('agent_v2') or {}
    route = checkpoint.get('versme') or checkpoint.get('v4_ocr_agent')
    if not route or route.get('launch') != sha or route.get('branch') != branch:
        return None
    if not positive(route.get('pr')) or route.get('session') != ledger.get('session'):
        return None
    pr = api('/pulls/' + str(route['pr']))
    if pr['head']['ref'] != branch or (pr['head'].get('repo') or {}).get('full_name') != REPO:
        return None
    jobs = api(f'/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100')['jobs']
    result = worker_result(run, route, ledger, jobs)
    if result == 'release_candidate' and (pr.get('state') != 'open' or not pr.get('draft')
                                           or pr['head'].get('sha') != ledger.get('head')):
        return None
    return signal(run, pinned, result, ledger['session'], route['pr']) if result else None


def carrier_number():
    query = urllib.parse.urlencode({'state': 'open', 'head': REPO.split('/')[0] + ':' + CARRIER, 'base': 'main'})
    matches = [pr for pr in api('/pulls?' + query) if pr.get('draft') and pr['title'] == CARRIER_TITLE
               and pr['head']['ref'] == CARRIER and (pr['head'].get('repo') or {}).get('full_name') == REPO]
    if len(matches) != 1 or not positive(matches[0].get('number')):
        raise SystemExit('Expected exactly one open draft signal PR')
    return matches[0]['number']


def key(payload):
    return payload['run_id'], payload['attempt']


def existing_comment(pr, payload):
    for page in range(1, 21):
        comments = api(f'/issues/{pr}/comments?per_page=100&page={page}')
        for comment in comments:
            user = comment.get('user') or {}
            body = comment.get('body') or ''
            if user.get('id') != BOT_ID or user.get('type') != 'Bot' or not body.startswith(PREFIX):
                continue
            try:
                previous = json.loads(body.removeprefix(PREFIX))
                if key(previous) == key(payload) or (payload.get('stage_key') and
                                                     previous.get('stage_key') == payload['stage_key']):
                    return comment
            except (TypeError, ValueError, KeyError):
                continue
        if len(comments) < 100:
            return None
    raise SystemExit('Comment lookup reached its limit; reconcile before sending again')


def deliver(payload):
    pr = carrier_number()
    previous = existing_comment(pr, payload)
    if previous:
        print('Already signalled:', previous['html_url'])
        return
    body = PREFIX + json.dumps(payload, sort_keys=True, separators=(',', ':'))
    result = api(f'/issues/{pr}/comments', {'body': body})
    if result.get('user', {}).get('id') != BOT_ID or result.get('body') != body:
        raise SystemExit('GitHub did not confirm the expected bot comment')
    print('Bot comment posted:', result['html_url'])


def latest_run(commit, path, branch):
    query = urllib.parse.urlencode({'head_sha': commit, 'branch': branch, 'per_page': 100})
    runs = api('/actions/runs?' + query)['workflow_runs']
    matches = [run for run in runs if run_identity(run)[2:5] == (commit, branch, path)
               and run_identity(run)[6] == REPO]
    return max(matches, key=lambda run: (run['id'], run['run_attempt']), default=None)


def watchdog():
    _, checkpoint = snapshot()
    route = checkpoint.get('versme') or checkpoint.get('v4_ocr_agent') or {}
    targets = [(ref('main'), VERIFY_PATH, 'main')]
    if valid_sha(route.get('launch')) and isinstance(route.get('branch'), str):
        targets.append((route['launch'], WORKER_PATH, route['branch']))
    pending = pending_ci(checkpoint)
    if pending:
        wait, route = pending
        targets.extend((wait['head'], path, route['branch']) for path in wait['paths'])
    mailbox = None
    for commit, path, branch in targets:
        run = latest_run(commit, path, branch)
        payload = candidate(run) if run is not None else None
        if payload is None:
            continue
        if mailbox is None:
            mailbox = carrier_number()
        if existing_comment(mailbox, payload):
            continue
        # A dispatch shares the source run's concurrency group with normal relay delivery.
        api('/actions/workflows/girius-signal.yml/dispatches', {
            'ref': 'main', 'inputs': {'run_id': str(payload['run_id'])},
        })
        print('Reconciled unpublished source run:', payload['run_id'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--run-id', type=int, help='Reconcile one already-completed run from main')
    mode.add_argument('--smoke', choices=('success', 'failure'), help='Emit an isolated synthetic signal')
    mode.add_argument('--watchdog', action='store_true', help='Reconcile unpublished terminal signals')
    args = parser.parse_args()
    if os.environ.get('GITHUB_REPOSITORY') != REPO:
        raise SystemExit('Unexpected repository')
    current_ref = os.environ.get('GITHUB_REF')
    if args.smoke:
        if current_ref != 'refs/heads/' + CARRIER or os.environ.get('GITHUB_WORKFLOW_REF', '').split('@')[0] != f'{REPO}/{SMOKE_PATH}':
            raise SystemExit('Synthetic smoke is isolated to the carrier branch')
        run = api('/actions/runs/' + str(int(os.environ['GITHUB_RUN_ID'])))
        _, attempt, sha, branch, path, event, repository, _, _ = run_identity(run)
        if (branch, path, event, repository) != (CARRIER, SMOKE_PATH, 'push', REPO) or not valid_sha(sha) or not positive(attempt):
            raise SystemExit('Synthetic run identity mismatch')
        pinned, _ = snapshot()
        deliver(signal(run, pinned, 'synthetic_' + args.smoke, 'synthetic-girius-v2', carrier_number()))
        return
    if current_ref != 'refs/heads/main':
        raise SystemExit('Trusted default branch required')
    if args.watchdog:
        if os.environ.get('GITHUB_EVENT_NAME') != 'schedule':
            raise SystemExit('Watchdog requires the scheduled event')
        watchdog()
        return
    if args.run_id is not None:
        if not positive(args.run_id) or os.environ.get('GITHUB_EVENT_NAME') != 'workflow_dispatch':
            raise SystemExit('Invalid reconciliation request')
        run = api(f'/actions/runs/{args.run_id}')
    else:
        if os.environ.get('GITHUB_EVENT_NAME') != 'workflow_run':
            raise SystemExit('Expected workflow completion event')
        with open(os.environ['GITHUB_EVENT_PATH'], encoding='utf-8') as event_file:
            referenced = json.load(event_file)['workflow_run']
        if not positive(referenced.get('id')):
            raise SystemExit('Invalid workflow event identity')
        run = api(f'/actions/runs/{referenced["id"]}')
        expected = run_identity(referenced)
        actual = run_identity(run)
        # Some GitHub webhook payloads omit the head repository. The API must identify it.
        if actual[:6] != expected[:6] or (expected[6] is not None and actual[6] != expected[6]) or actual[7:] != expected[7:]:
            print('Source run changed; inspect latest attempt')
            return
    payload = candidate(run)
    if payload is None:
        print('No matching terminal signal')
        return
    deliver(payload)


if __name__ == '__main__':
    main()
