import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import girius_checkpoint as checkpoint
import girius_signal as relay

SHA = 'a' * 40
CONTROL = 'b' * 40
BRANCH = 'feat/isolated-test'
RUN = {'id': 42, 'run_attempt': 1, 'head_sha': SHA, 'head_branch': BRANCH,
       'path': relay.WORKER_PATH, 'event': 'pull_request', 'head_repository': {'full_name': relay.REPO},
       'status': 'completed', 'conclusion': 'success'}
ROUTE = {'session': 'synthetic01', 'pr': 11, 'launch': SHA, 'branch': BRANCH}
LEDGER = {'session': 'synthetic01', 'run_id': 42, 'head': SHA, 'phase': 'review-required', 'complete': True}
JOB = [{'name': 'develop', 'started_at': 'now', 'conclusion': 'success'}]


class RelayTest(unittest.TestCase):
    def test_registered_ci_requires_complete_current_stage(self):
        paths = list(relay.CI_PATHS)
        wait = dict(pr=11, status='waiting', stage='ocr-review', head=SHA, paths=paths)
        progress = {'business': {'awaiting_ci': wait}}
        state = {'v4_ocr_agent': ROUTE, 'girius_v2': progress}
        rows = {path: dict(RUN, id=100+i, path=path, name=relay.CI_PATHS[path], updated_at='now')
                for i, path in enumerate(paths)}
        last = rows[paths[-1]]
        pr = dict(state='open', draft=True, head=dict(ref=BRANCH, sha=SHA, repo=dict(full_name=relay.REPO)))
        with patch.object(relay, 'snapshot', return_value=(CONTROL, state)), patch.object(relay, 'api', return_value=pr), \
             patch.object(relay, 'latest_run', side_effect=lambda sha,path,branch: rows[path]):
            payload = relay.candidate(last)
            self.assertEqual(payload['result'], 'stage_ci_success')
            self.assertIsNone(relay.candidate(dict(last, head_sha=CONTROL)))
            self.assertIsNone(relay.candidate(rows[paths[0]]))
            rows[paths[0]]['conclusion'] = 'skipped'
            self.assertIsNone(relay.candidate(last))
            rows[paths[0]]['conclusion'] = 'failure'
            self.assertEqual(relay.candidate(last)['result'], 'stage_ci_failure')
            progress['handled'] = {'101:1': 'observed'}
            self.assertIsNone(relay.candidate(last))
            progress['handled'] = {}
            progress['completed_ci_stages'] = {payload['stage_key']: True}
            self.assertIsNone(relay.candidate(last))
            wait['status'] = 'closed'
            self.assertIsNone(relay.candidate(last))

    def test_worker_outcomes(self):
        success = dict(LEDGER, complete=False, phase='done')
        failure = dict(RUN, conclusion='failure')
        self.assertEqual(relay.worker_result(RUN, ROUTE, success, JOB), 'worker_succeeded')
        self.assertEqual(relay.worker_result(RUN, ROUTE, LEDGER, JOB), 'release_candidate')
        self.assertEqual(relay.worker_result(failure, ROUTE, success, []), 'worker_failure')
        self.assertEqual(relay.worker_result(failure, ROUTE, dict(success, reason='cumulative API cap reached'), JOB),
                         'budget_exhausted')
        self.assertEqual(relay.worker_result(failure, ROUTE, dict(success, blocks=[{'reason': 'bounded iteration limit'}]), JOB),
                         'iteration_limit')

    def test_worker_ignores_stale_or_skipped_launch(self):
        self.assertIsNone(relay.worker_result(RUN, dict(ROUTE, launch=CONTROL), LEDGER, JOB))
        self.assertIsNone(relay.worker_result(RUN, ROUTE, dict(LEDGER, run_id=43), JOB))
        self.assertIsNone(relay.worker_result(dict(RUN, conclusion='skipped'), ROUTE, LEDGER, []))
        self.assertIsNone(relay.worker_result(RUN, ROUTE, LEDGER, [{'conclusion': 'skipped'}]))

    def test_pack_public_metadata_and_ignore_unrelated_repo(self):
        pr = {'state': 'open', 'draft': True, 'head': {'ref': BRANCH, 'sha': SHA, 'repo': {'full_name': relay.REPO}}}
        with patch.object(relay, 'snapshot', return_value=(CONTROL, {'agent_v2': LEDGER, 'v4_ocr_agent': ROUTE})), \
             patch.object(relay, 'api', side_effect=[pr, {'jobs': JOB}]):
            value = relay.candidate(RUN)
        self.assertEqual(value, {'session': 'synthetic01', 'run_id': 42, 'attempt': 1, 'pr': 11, 'commit': SHA,
                                 'result': 'release_candidate',
                                 'state': f'https://github.com/{relay.REPO}/blob/{CONTROL}/.gi-control/state.json'})
        self.assertIsNone(relay.candidate(dict(RUN, head_repository={'full_name': 'another/repo'})))

    def test_production_failure_requires_current_main_and_trusted_workflow(self):
        run = dict(RUN, head_branch='main', path=relay.VERIFY_PATH, event='push', conclusion='failure')
        with patch.object(relay, 'ref', return_value=SHA), patch.object(relay, 'snapshot', return_value=(CONTROL, {})):
            self.assertEqual(relay.candidate(run)['result'], 'production_failed')
            self.assertEqual(relay.candidate(dict(run, conclusion='success'))['result'], 'production_verified')
            self.assertIsNone(relay.candidate(dict(run, event='pull_request')))
            self.assertIsNone(relay.candidate(dict(run, head_sha=CONTROL)))

    def test_comment_deduplication_uses_bot_run_and_attempt(self):
        payload = {'run_id': 42, 'attempt': 1}
        spoofed = {'user': {'id': 1, 'type': 'User'}, 'body': relay.PREFIX + json.dumps(payload)}
        bot = {'user': {'id': relay.BOT_ID, 'type': 'Bot'}, 'body': relay.PREFIX + json.dumps(payload)}
        with patch.object(relay, 'api', return_value=[spoofed, bot]):
            self.assertEqual(relay.existing_comment(15, payload), bot)
            self.assertIsNone(relay.existing_comment(15, dict(payload, attempt=2)))
        with patch.object(relay, 'api', return_value=[spoofed]):
            self.assertIsNone(relay.existing_comment(15, payload))

    def test_watchdog_dispatches_only_missing_comment_for_verified_terminal_run(self):
        production_run = dict(RUN, id=43, head_branch='main', path=relay.VERIFY_PATH, event='push')
        with patch.object(relay, 'snapshot', return_value=(CONTROL, {'versme': ROUTE})), \
             patch.object(relay, 'ref', return_value=SHA), \
             patch.object(relay, 'latest_run', side_effect=[production_run, RUN]), \
             patch.object(relay, 'candidate', side_effect=[{'run_id': 43, 'attempt': 1}, {'run_id': 42, 'attempt': 1}]), \
             patch.object(relay, 'carrier_number', return_value=15), \
             patch.object(relay, 'existing_comment', side_effect=[None, {'id': 100}]), \
             patch.object(relay, 'api') as request:
            relay.watchdog()
        request.assert_called_once_with('/actions/workflows/girius-signal.yml/dispatches',
                                        {'ref': 'main', 'inputs': {'run_id': '43'}})

    def test_watchdog_uses_newer_active_run_over_old_terminal_attempt(self):
        newer = dict(RUN, id=43, status='in_progress', conclusion=None)
        with patch.object(relay, 'api', return_value={'workflow_runs': [RUN, newer]}):
            self.assertEqual(relay.latest_run(SHA, relay.WORKER_PATH, BRANCH), newer)
        self.assertIsNone(relay.candidate(newer))


class CheckpointTest(unittest.TestCase):
    def setUp(self):
        self.state = {'schema': 2, 'status': 'free', 'owner': None, 'checkpoint': {'agent_v2': LEDGER}}
        self.event = relay.signal(RUN, CONTROL, 'release_candidate', 'synthetic01', 11)

    def test_watchdog_can_recover_interrupted_staging_effect(self):
        claimed = checkpoint.claim(self.state, 'event-1', 'now', 'event', self.event, 'staging', worker_idle=True)
        self.assertIsNone(checkpoint.claim(claimed, 'watchdog-1', 'later', 'watchdog', self.event, 'staging', worker_idle=True))
        self.assertIsNone(checkpoint.abandon_staging(claimed, 'event-1', False, True, 'synthetic proof'))
        self.assertIsNone(checkpoint.abandon_staging(claimed, 'event-1', True, False, 'synthetic proof'))
        restored = checkpoint.abandon_staging(claimed, 'event-1', True, True, 'worker terminal and ref reconciled')
        watchdog = checkpoint.claim(restored, 'watchdog-1', 'later', 'watchdog', self.event, 'staging', worker_idle=True)
        done = checkpoint.finish(watchdog, 'watchdog-1', 'observed', 'synthetic resumed')
        self.assertEqual(done['checkpoint']['agent_v2'], LEDGER)
        self.assertIsNone(checkpoint.claim(done, 'event-2', 'later', 'event', self.event, 'staging', worker_idle=True))

    def test_free_registry_is_insufficient_while_versme_is_running(self):
        self.assertIsNone(checkpoint.claim(self.state, 'watchdog', 'now', 'watchdog', self.event, 'staging', worker_idle=False))

    def test_production_claim_requires_reconciliation_outside_recovery(self):
        claimed = checkpoint.claim(self.state, 'event-1', 'now', 'event', self.event, 'production', worker_idle=True)
        self.assertIsNone(checkpoint.abandon_staging(claimed, 'event-1', True, True, 'synthetic proof'))
        with self.assertRaises(ValueError):
            checkpoint.finish(claimed, 'another-owner', 'verified', 'synthetic proof')

    def test_budget_fails_closed(self):
        ledger = {'activation_authorized': True, 'reserved_cents': 735, 'limit_cents': 800, 'used_calls': 3, 'limit_calls': 4}
        self.assertTrue(checkpoint.can_reserve(ledger, 65))
        self.assertFalse(checkpoint.can_reserve(ledger, 66))
        self.assertFalse(checkpoint.can_reserve(dict(ledger, used_calls=4), 65))
        self.assertFalse(checkpoint.can_reserve(dict(ledger, limit_cents=None), 65))
        self.assertFalse(checkpoint.can_reserve(dict(ledger, activation_authorized=False), 1))

    def test_competing_event_and_watchdog_claims_on_real_git_ref(self):
        with tempfile.TemporaryDirectory() as working:
            def git(*args, check=True):
                return subprocess.run(['git', '-C', working, *args], check=check, text=True, capture_output=True)

            git('init', '-q', '--initial-branch=control')
            git('config', 'user.email', 'synthetic@example.test')
            git('config', 'user.name', 'Synthetic Girius')
            statefile = Path(working) / 'state.json'
            statefile.write_text(json.dumps(self.state))
            git('add', 'state.json')
            git('commit', '-qm', 'free')
            original = git('rev-parse', 'HEAD').stdout.strip()
            siblings = []
            for source in ('event', 'watchdog'):
                claimed = checkpoint.claim(self.state, source, 'now', source, self.event, 'staging', worker_idle=True)
                statefile.write_text(json.dumps(claimed))
                git('add', 'state.json')
                tree = git('write-tree').stdout.strip()
                siblings.append(git('commit-tree', tree, '-p', original, '-m', source).stdout.strip())
            each_local_ref = ['refs/heads/sibling-event', 'refs/heads/sibling-watchdog']
            for local_ref, sibling in zip(each_local_ref, siblings):
                git('update-ref', local_ref, sibling)
            bare = str(Path(working) / 'remote.git')
            git('init', '-q', '--bare', bare)
            git('push', bare, 'control:control')
            git('push', bare, each_local_ref[0] + ':refs/heads/control')
            competing = git('push', bare, each_local_ref[1] + ':refs/heads/control', check=False)
            self.assertNotEqual(competing.returncode, 0)
            self.assertIn('non-fast-forward', competing.stderr)
            self.assertEqual(git('ls-remote', bare, 'refs/heads/control').stdout.split()[0], siblings[0])


if __name__ == '__main__':
    unittest.main()
