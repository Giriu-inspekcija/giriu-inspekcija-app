"""Prepare short Girius transactions in the existing development state.

The caller authenticates evidence, creates a single-parent Git commit from the
observed ref, advances without force, then verifies ref and owner before writing.
These functions do not dispatch work, contact APIs, or approve a release.
"""

from copy import deepcopy


def claim(state, owner, now, source, signal, effect, *, worker_idle):
    if worker_idle is not True or state.get('schema') != 2:
        return None
    if state.get('status') != 'free' or state.get('owner') is not None:
        return None
    if source not in ('event', 'watchdog') or effect not in ('staging', 'production'):
        raise ValueError('unknown source or effect scope')
    identity = f'{signal["run_id"]}:{signal["attempt"]}'
    checkpoint = state['checkpoint']
    handled = checkpoint.get('girius_v2', {}).get('handled', {})
    if identity in handled or checkpoint.get('agent_paused'):
        return None
    updated = deepcopy(state)
    progress = updated['checkpoint'].setdefault('girius_v2', {})
    updated.update(status='held', owner=owner, mode='auto', phase='girius-v2-claimed', started_at=now,
                   target={'pr': signal['pr'], 'commit': signal['commit']})
    progress['pending'] = {'owner': owner, 'source': source, 'key': identity, 'effect': effect,
                           'commit': signal['commit'], 'result': signal['result']}
    return updated


def finish(state, owner, outcome, evidence):
    pending = state['checkpoint'].get('girius_v2', {}).get('pending', {})
    if state.get('status') != 'held' or state.get('owner') != owner or pending.get('owner') != owner:
        raise ValueError('claim ownership differs')
    if outcome not in ('observed', 'blocked', 'verified', 'retry') or not evidence:
        raise ValueError('completion must record outcome and evidence')
    updated = deepcopy(state)
    progress = updated['checkpoint']['girius_v2']
    progress['last'] = {**progress.pop('pending'), 'outcome': outcome, 'evidence': evidence}
    if outcome != 'retry':
        progress.setdefault('handled', {})[pending['key']] = outcome
    updated.update(status='free', owner=None, mode=None, phase='girius-v2-' + outcome, started_at=None, target=None)
    return updated


def abandon_staging(state, owner, owner_terminated, effects_reconciled, evidence):
    pending = state['checkpoint'].get('girius_v2', {}).get('pending', {})
    if pending.get('effect') != 'staging' or owner_terminated is not True or effects_reconciled is not True:
        return None
    return finish(state, owner, 'retry', evidence)


def can_reserve(ledger, cents):
    if ledger.get('activation_authorized') is not True or ledger.get('complete') is True:
        return False
    reserved, limit = ledger.get('reserved_cents'), ledger.get('limit_cents')
    used, call_limit = ledger.get('used_calls'), ledger.get('limit_calls')
    if any(type(value) is not int or value < 0 for value in (cents, reserved, limit, used)) or cents == 0:
        return False
    if call_limit is not None and (type(call_limit) is not int or used >= call_limit):
        return False
    return reserved + cents <= limit
