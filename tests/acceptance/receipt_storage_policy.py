"""Targeted SQL policy checks inside the existing disposable receipt fixture."""
import base64
import json
import uuid
from pilot import sql


def exercise_receipt_storage_info_paths(*, project, receipt_id, object_name, other_object,
                                       owner_id, reviewer_id, owner_token, reviewer_token,
                                       outsider_token, recovery_token, lease):
    # These are request-context/RLS predicate checks, not HTTP authentication proof.
    # The caller retains its actual Storage HTTP download/revocation checks.
    def literal(value):
        return "'" + str(value).replace("'", "''") + "'"

    def claims(token):
        payload = token.split('.')[1]
        decoded = json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
        return json.dumps({key: decoded[key] for key in ('sub', 'role', 'session_id', 'exp')
                           if key in decoded})

    actors = {name: claims(token) for name, token in (
        ('owner', owner_token), ('reviewer', reviewer_token),
        ('outsider', outsider_token), ('recovery', recovery_token))}
    ordinary = 'gi_real_receipt_download_allowed'
    recovery = 'gi_real_receipt_recovery_read_allowed'
    info = ('/object/info/authenticated/gi-real-receipts/',
            '/storage/v1/object/info/authenticated/gi-real-receipts/')
    legacy_info = ('/object/info/gi-real-receipts/',
                   '/storage/v1/object/info/gi-real-receipts/')
    commands = ['BEGIN;']

    def check(helper, actor, path, allowed, label, *, method='GET',
              request_lease=None, target=object_name):
        headers = {} if request_lease is None else {'x-gi-receipt-lease': request_lease}
        # SET LOCAL ROLE ensures the helper is invoked with actual authenticated
        # privileges, while each request's claims/path/headers are isolated here.
        commands.append(f"""
SET LOCAL ROLE authenticated;
DO $policy_assert$
BEGIN
  PERFORM set_config('request.jwt.claim', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', {literal(actors[actor])}, true);
  PERFORM set_config('request.method', {literal(method)}, true);
  PERFORM set_config('request.path', {literal(path)}, true);
  PERFORM set_config('request.headers', {literal(json.dumps(headers))}, true);
  IF private.{helper}({literal(target)}) IS DISTINCT FROM {'true' if allowed else 'false'} THEN
    RAISE EXCEPTION {literal('Receipt Storage policy: ' + label)};
  END IF;
END $policy_assert$;
RESET ROLE;
""")

    for prefix in info:
        path = prefix + object_name
        check(ordinary, 'owner', path, True, 'owner authenticated info GET denied')
        check(ordinary, 'reviewer', path, True, 'reviewer authenticated info GET denied')
        check(ordinary, 'outsider', path, False, 'outsider info GET allowed')
        check(ordinary, 'recovery', path, False, 'recovery identity inherited ordinary access')
        check(recovery, 'recovery', path, True, 'leased info GET denied', request_lease=lease)
        check(recovery, 'owner', path, False, 'owner inherited recovery reader scope', request_lease=lease)
        check(recovery, 'outsider', path, False, 'wrong recovery identity allowed', request_lease=lease)
        check(recovery, 'recovery', path, False, 'missing recovery lease allowed')
        check(recovery, 'recovery', path, False, 'wrong recovery lease allowed',
              request_lease=str(uuid.uuid4()))
        check(recovery, 'recovery', prefix + other_object, False, 'other original allowed',
              request_lease=lease, target=other_object)
        check(recovery, 'recovery', path, False, 'request/object mismatch allowed',
              request_lease=lease, target=other_object)
        for method in ('POST', 'HEAD'):
            check(ordinary, 'owner', path, False, 'ordinary non-GET info allowed', method=method)
            check(recovery, 'recovery', path, False, 'recovery non-GET info allowed',
                  method=method, request_lease=lease)

    # Storage uses this authenticated legacy info path for supabase-js download().
    # It remains unavailable to the recovery reader, whose explicit route differs.
    for prefix in legacy_info:
        path = prefix + object_name
        check(ordinary, 'owner', path, True, 'owner legacy info GET denied')
        check(ordinary, 'reviewer', path, True, 'reviewer legacy info GET denied')
        check(ordinary, 'outsider', path, False, 'outsider legacy info GET allowed')
        check(ordinary, 'recovery', path, False, 'recovery identity inherited ordinary legacy access',
              request_lease=lease)
        check(ordinary, 'owner', path, False, 'legacy request/object mismatch allowed',
              target=other_object)
        check(recovery, 'recovery', path, False, 'recovery legacy info GET allowed',
              request_lease=lease)
        for method in ('POST', 'HEAD'):
            check(ordinary, 'owner', path, False, 'ordinary non-GET legacy info allowed', method=method)
            check(recovery, 'recovery', path, False, 'recovery non-GET legacy info allowed',
                  method=method, request_lease=lease)

    for prefix in ('/object/authenticated/gi-real-receipts/',
                   '/storage/v1/object/authenticated/gi-real-receipts/'):
        check(ordinary, 'owner', prefix + object_name, True, 'existing owner GET denied')
        check(recovery, 'recovery', prefix + object_name, True, 'existing recovery GET denied',
              request_lease=lease)

    for prefix in ('/object/', '/storage/v1/object/'):
        for suffix in ('list/gi-real-receipts', 'sign/gi-real-receipts/' + object_name,
                       'info/public/gi-real-receipts/' + object_name):
            for method in ('GET', 'POST'):
                check(ordinary, 'owner', prefix + suffix, False,
                      'ordinary listing/signing/public-info allowed', method=method)
                check(recovery, 'recovery', prefix + suffix, False,
                      'recovery listing/signing/public-info allowed',
                      method=method, request_lease=lease)

    delivery = f"project_id={literal(project)} AND receipt_id={literal(receipt_id)}"
    mutations = (
        ('unpinned target',
         f"UPDATE private.gi_real_receipt_delivery SET workspace_drive_target=NULL WHERE {delivery}",
         ((recovery, 'recovery'),)),
        ('expired lease',
         f"UPDATE private.gi_real_receipt_delivery SET lease_until=clock_timestamp()-interval '1 second' WHERE {delivery}",
         ((recovery, 'recovery'),)),
        ('suspended owner',
         f"INSERT INTO private.gi_access_controls(user_id,suspended,changed_by) "
         f"VALUES ({literal(owner_id)},true,{literal(owner_id)}) "
         "ON CONFLICT(user_id) DO UPDATE SET suspended=true",
         ((ordinary, 'owner'), (recovery, 'recovery'))),
        ('revoked submit membership',
         f"DELETE FROM private.gi_real_expense_members WHERE project_id={literal(project)} "
         f"AND user_id={literal(owner_id)} AND permission='submit'",
         ((ordinary, 'owner'), (recovery, 'recovery'))),
        ('revoked review membership',
         f"DELETE FROM private.gi_real_expense_members WHERE project_id={literal(project)} "
         f"AND user_id={literal(reviewer_id)} AND permission='review'",
         ((ordinary, 'reviewer'),)),
    )
    for label, mutation, denied in mutations:
        commands.extend(['SAVEPOINT policy_state;', mutation + ';'])
        for prefix in info + legacy_info:
            for helper, actor in denied:
                if prefix in legacy_info and helper == recovery:
                    continue  # Recovery legacy info is always denied, including the baseline.
                check(helper, actor, prefix + object_name, False, label + ' allowed info GET',
                      request_lease=lease if helper == recovery else None)
        commands.extend(['ROLLBACK TO SAVEPOINT policy_state;', 'RELEASE SAVEPOINT policy_state;'])

    # Prove each negative state's rollback restores the original scoped permission.
    for prefix in info:
        check(ordinary, 'owner', prefix + object_name, True, 'owner fixture not restored')
        check(ordinary, 'reviewer', prefix + object_name, True, 'reviewer fixture not restored')
        check(recovery, 'recovery', prefix + object_name, True, 'recovery fixture not restored',
              request_lease=lease)
    for prefix in legacy_info:
        check(ordinary, 'owner', prefix + object_name, True, 'legacy owner fixture not restored')
        check(ordinary, 'reviewer', prefix + object_name, True, 'legacy reviewer fixture not restored')
    commands.append('ROLLBACK;')
    sql('\n'.join(commands))
    print('PASS receipt Storage policy: authenticated-info GET, legacy owner/reviewer info GET, '
          'exact live lease and target, denied methods/paths, revoked grants and suspended owner',
          flush=True)
