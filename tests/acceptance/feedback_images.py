"""Prepared, UNRUN private feedback image HTTP acceptance on the existing local stack.

No server startup, migration application, external credentials or production URLs.
The caller supplies the same session, endpoints, tokens and SQL helper as pilot.py.
"""
import base64
import json
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from uuid import UUID, uuid4

BUCKET = 'gi-feedback-images'
MAX_BYTES = 5 * 1024 * 1024
PNG = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII=')


def _local_base(value, *, database=False):
    parsed = urlsplit(value)
    schemes = ('postgres', 'postgresql') if database else ('http', 'https')
    if parsed.scheme not in schemes or parsed.hostname not in ('127.0.0.1', 'localhost', '::1'):
        raise ValueError('Feedback image acceptance requires disposable loopback endpoints')
    if not database and (parsed.username or parsed.password or parsed.query or parsed.fragment):
        raise ValueError('HTTP base must not contain credentials, query or fragment')
    return value.rstrip('/')


def exercise_feedback_images(*, rest_base, storage_base, db_url, anon_key,
                             owner_id, owner_token, other_id, other_token,
                             staff_id, staff_token, http, sql):
    """Run only after the additive feedback-image migration on a disposable stack.

    The three IDs/tokens must belong to distinct synthetic active fixture accounts:
    owner and other are volunteers/candidates; staff is coordinator/admin.
    Fixtures intentionally remain for the disposable stack teardown.
    """
    rest_base = _local_base(rest_base)
    storage_base = _local_base(storage_base)
    _local_base(db_url, database=True)
    owner_id, other_id, staff_id = (str(UUID(value)) for value in (owner_id, other_id, staff_id))
    assert len({owner_id, other_id, staff_id}) == 3, 'Distinct fixture actors are required'
    # Do not let a process proxy or implicit redirect send fixture tokens elsewhere.
    assert http.trust_env is False, 'Reuse the pilot HTTP session with trust_env=False'

    def request(method, url, *, token=None, mime=None, data=None, body=None, upsert=False):
        _local_base(url.split('?', 1)[0])
        headers = {'apikey': anon_key}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        if mime:
            headers['Content-Type'] = mime
        if upsert:
            headers['x-upsert'] = 'true'
        return http.request(method, url, headers=headers, data=data, json=body,
                            timeout=20, allow_redirects=False)

    def ok(response, label):
        assert 200 <= response.status_code < 300, (label, response.status_code)
        return response

    def denied(response, label, statuses=(400, 401, 403, 404)):
        assert response.status_code in statuses, (label, response.status_code)

    config = json.loads(sql("SELECT json_build_object('public',public,'limit',file_size_limit,"
                            "'types',allowed_mime_types)::text FROM storage.buckets "
                            "WHERE id='gi-feedback-images'"))
    assert config['public'] is False and config['limit'] == MAX_BYTES
    assert set(config['types']) == {'image/jpeg', 'image/png', 'image/webp'}
    assert sql("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' "
               "AND table_name='gi_feedback' AND column_name='attachment_path'") == '1'
    for actor, token, roles in ((owner_id, owner_token, {'candidate', 'volunteer'}),
                                (other_id, other_token, {'candidate', 'volunteer'}),
                                (staff_id, staff_token, {'coordinator', 'admin'})):
        profile = ok(request('GET', rest_base + '/gi_profiles?select=id,role&id=eq.' + actor,
                             token=token), 'fixture authentication').json()
        assert len(profile) == 1 and profile[0]['id'] == actor and profile[0]['role'] in roles

    report_id = str(uuid4())
    path = owner_id + '/' + report_id + '/image'
    upload_url = storage_base + '/object/' + BUCKET + '/' + path
    read_url = storage_base + '/object/authenticated/' + BUCKET + '/' + path
    sign_url = storage_base + '/object/sign/' + BUCKET + '/' + path

    def read_exact(token):
        response = ok(request('GET', read_url, token=token), 'authenticated image read')
        assert response.content == PNG, 'Original image bytes changed'

    def signed_read(token):
        signed = ok(request('POST', sign_url, token=token, body={'expiresIn': 120}),
                    'authorized signed URL').json()
        value = signed.get('signedURL') or signed.get('signedUrl')
        assert isinstance(value, str) and value, 'Signing did not return a URL'
        if urlsplit(value).scheme:
            target = value
        elif value.startswith('/storage/v1/'):
            base = urlsplit(storage_base)
            target = base.scheme + '://' + base.netloc + value
        else:
            target = urljoin(storage_base + '/', value.lstrip('/'))
        _local_base(target.split('?', 1)[0])
        assert urlsplit(target).netloc == urlsplit(storage_base).netloc, 'Unexpected signing origin'
        # An authorized short-lived signed URL is itself a bearer capability;
        # this intentional read must work without the user's Authorization header.
        response = http.get(target, timeout=20, allow_redirects=False)
        assert response.status_code == 200 and response.content == PNG, 'Signed image read failed'

    ok(request('POST', upload_url, token=owner_token, mime='image/png', data=PNG), 'owner upload')
    read_exact(owner_token)
    denied(request('GET', read_url, token=other_token), 'other volunteer draft read')
    denied(request('GET', read_url, token=staff_token), 'staff unlinked draft read')
    denied(request('POST', sign_url, token=staff_token, body={'expiresIn': 120}), 'staff draft signing')

    payload = {'id': report_id, 'reporter_id': owner_id, 'category': 'klaida',
               'message': 'Synthetic feedback image ' + report_id, 'attachment_path': path}
    ok(request('POST', rest_base + '/gi_feedback', token=owner_token, body=payload), 'feedback link')
    linked = ok(request('GET', rest_base + '/gi_feedback?select=id,attachment_path&id=eq.' + report_id,
                        token=owner_token), 'linked report read').json()
    assert linked == [{'id': report_id, 'attachment_path': path}]
    read_exact(owner_token)
    read_exact(staff_token)
    signed_read(owner_token)
    signed_read(staff_token)
    denied(request('GET', read_url, token=other_token), 'other volunteer linked read')
    denied(request('POST', sign_url, token=other_token, body={'expiresIn': 120}), 'other volunteer signing')
    denied(request('GET', read_url), 'anonymous authenticated-route read')
    denied(request('POST', sign_url, body={'expiresIn': 120}), 'anonymous signing')
    denied(request('GET', storage_base + '/object/public/' + BUCKET + '/' + path), 'public image read')

    for actor, token, image_path in (
            (other_id, other_token, path),
            (owner_id, owner_token, path),
            (owner_id, owner_token, owner_id + '/' + str(uuid4()) + '/image')):
        invalid_id = str(uuid4()) if image_path == path else image_path.split('/')[1]
        invalid = {'id': invalid_id, 'reporter_id': actor, 'category': 'klaida',
                   'message': 'Synthetic invalid image link', 'attachment_path': image_path}
        denied(request('POST', rest_base + '/gi_feedback', token=token, body=invalid),
               'cross-owner, mismatched-ID or missing image link', (400, 401, 403, 409))

    foreign_path = owner_id + '/' + str(uuid4()) + '/image'
    denied(request('POST', storage_base + '/object/' + BUCKET + '/' + foreign_path,
                   token=other_token, mime='image/png', data=PNG), 'cross-owner upload')
    mime_path = owner_id + '/' + str(uuid4()) + '/image'
    denied(request('POST', storage_base + '/object/' + BUCKET + '/' + mime_path,
                   token=owner_token, mime='image/svg+xml', data=b'<svg xmlns="http://www.w3.org/2000/svg"/>'),
           'disallowed MIME', (400, 413, 415))
    size_path = owner_id + '/' + str(uuid4()) + '/image'
    oversized = PNG + b'\0' * (MAX_BYTES + 1 - len(PNG))
    denied(request('POST', storage_base + '/object/' + BUCKET + '/' + size_path,
                   token=owner_token, mime='image/png', data=oversized), 'size limit', (400, 413))
    assert sql("SELECT count(*) FROM storage.objects WHERE bucket_id='gi-feedback-images' "
               "AND name IN ('" + mime_path + "','" + size_path + "','" + foreign_path + "')") == '0'

    # Duplicate uploads and both replacement methods must not modify the bytes.
    denied(request('POST', upload_url, token=owner_token, mime='image/png', data=PNG),
           'duplicate immutable upload', (400, 403, 409))
    replacement = PNG + b'changed'
    denied(request('POST', upload_url, token=owner_token, mime='image/png', data=replacement, upsert=True),
           'upsert replacement', (400, 401, 403, 409))
    denied(request('PUT', upload_url, token=owner_token, mime='image/png', data=replacement),
           'direct replacement', (400, 401, 403, 404))
    read_exact(owner_token)
    for token in (owner_token, staff_token):
        response = request('DELETE', storage_base + '/object/' + BUCKET,
                           token=token, body={'prefixes': [path]})
        if response.status_code == 200:
            assert response.json() == [], 'Storage reported deleting a protected object'
        else:
            denied(response, 'protected image deletion')
        read_exact(owner_token)
    assert sql("SELECT count(*) FROM storage.objects WHERE bucket_id='gi-feedback-images' AND name='" + path + "'") == '1'
    assert sql("SELECT count(*) FROM public.gi_feedback WHERE id='" + report_id + "' AND attachment_path='" + path + "'") == '1'
    print('PASS feedback images: private authenticated upload/link/read/sign, role isolation, MIME/size and immutable bytes', flush=True)


def exercise_feedback_image_acceptance(*, rest_base, storage_base, db_url, anon_key,
                                      http, sql, fixture):
    """One bounded RLS + real HTTP package, called once by the existing pilot run."""
    _local_base(rest_base)
    _local_base(storage_base)
    _local_base(db_url, database=True)
    assert http.trust_env is False, 'Reuse the pilot HTTP session with trust_env=False'
    assert sql("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' "
               "AND table_name='gi_feedback' AND column_name='attachment_path'") == '1', 'Apply isolated image migration first'

    policy_fixture = Path(__file__).resolve().parents[2] / 'docs/drafts/feedback-attachments-rls.sql'
    sql("SET gi.fixture_local_only='feedback-image-acceptance';\n" + policy_fixture.read_text())
    assert sql("SELECT count(*) FROM auth.users WHERE id IN ("
               "'f1111111-1111-4111-8111-111111111111','f2222222-2222-4222-8222-222222222222',"
               "'f3333333-3333-4333-8333-333333333333','f4444444-4444-4444-8444-444444444444')") == '0'
    assert sql("SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' "
               "AND policyname='gi_feedback_fixture_permissive'") == '0'
    print('PASS feedback image SQL RLS: role/session matrix and restrictive guards; fixtures rolled back', flush=True)

    owner_id, _, owner_token = fixture('feedback-image-owner')
    other_id, _, other_token = fixture('feedback-image-other')
    staff_id, _, staff_token = fixture('feedback-image-staff')
    owner_id, other_id, staff_id = (str(UUID(value)) for value in (owner_id, other_id, staff_id))
    sql("UPDATE public.gi_profiles SET role='volunteer' WHERE id IN ('" + owner_id + "','" + other_id + "');"
        "UPDATE public.gi_profiles SET role='coordinator' WHERE id='" + staff_id + "';")
    exercise_feedback_images(rest_base=rest_base, storage_base=storage_base, db_url=db_url,
                             anon_key=anon_key, owner_id=owner_id, owner_token=owner_token,
                             other_id=other_id, other_token=other_token,
                             staff_id=staff_id, staff_token=staff_token, http=http, sql=sql)


def main():
    # Optional targeted invocation for an already-running disposable stack. The
    # normal CI path calls this package through pilot.py; no second CI run needed.
    from pilot import BASE, REST, DB, KEY, http, sql, fixture
    exercise_feedback_image_acceptance(rest_base=REST, storage_base=BASE + '/storage/v1',
                                      db_url=DB, anon_key=KEY, http=http, sql=sql, fixture=fixture)


if __name__ == '__main__':
    main()
