# Optional feedback image — isolated preparation

Baseline: `fa4e403961fdd3e7717f74358f4837b4dd240178`. This package has not been applied to a database or deployed. It does not change the separate STVK work.

## Prepared behavior

One optional JPG, PNG or WebP image up to 5 MiB accompanies a feedback report. The original filename is not stored. The private object path is `reporter UUID/feedback UUID/image`, and the report stores that path in nullable `attachment_path`. The report's existing owner/staff visibility remains authoritative. Images are never posted to GitHub or automatically sent to an AI service.

`pilot/feedback-attachments.js` provides:

- `prepare(fileInput.files?.[0])`: validates size, declared MIME and file signature, then computes SHA-256. No selected file returns `null`. A selected empty or invalid file is rejected.
- `checkAvailability(client,{isCurrent})`: probes the optional column without retrieving any reports. Returns `{available,reason}`. A missing migration or unavailable backend must leave text-only feedback usable.
- `upload(client,{owner,id,prepared,isCurrent})`: uses `upsert:false`. On a duplicate or ambiguous response, performs one authenticated read and compares content SHA-256. It never replaces an object or loops uploads.
- `signedUrl(client,path,{isCurrent})`: requests a private signed read lasting 120 seconds. It rejects a changed session before and after the request.

All helpers use the browser's authenticated Supabase client. `isCurrent` must compare the captured owner to the current signed-in user and ensure the UI still belongs to that session.

## Root integration

### Asset and form wiring

Load the script before `app.js`; include it in the Pages asset allowlist and service worker assets. The release executor also needs it in the public deployment verification list. Defer the common cache/version bump until the STVK result has been reconciled.

Add the same optional control to the full and quick feedback forms, with separate element IDs:

```html
<label class="field" data-feedback-image-field hidden>
  Paveikslėlis <span class="small">(nebūtina)</span>
  <input name="screenshot" type="file" accept="image/jpeg,image/png,image/webp">
  <span class="small">JPG, PNG arba WebP, iki 5 MB.</span>
</label>
```

After authenticated workspace loading, call `checkAvailability` once per session. Reveal the optional input only when available. If an already selected image cannot be accepted, retain the input and message and show an explicit error. Never quietly discard the image or tell the user that image delivery succeeded. A “Pašalinti paveikslėlį” control can clear this input if the user chooses to send text alone.

### Submission integration

Keep the existing single `feedbackSending` guard, disabled controls and bounded feedback INSERT retry. Acquire that guard **before** the new asynchronous image preparation to prevent double submits. Preserve the current message validation.

Within the guarded submission:

```js
const owner=currentUser.id;
const isCurrent=()=>currentUser?.id===owner;
const file=form.querySelector('[name="screenshot"]')?.files?.[0];
if(file&&!feedbackImagesAvailable)throw Error('Paveikslėlio pridėjimas šiuo metu nepasiekiamas. Pabandykite dar kartą arba pašalinkite pasirinktą paveikslėlį.');
const prepared=await window.giFeedbackAttachments.prepare(file);
if(!isCurrent())return;
const signature=JSON.stringify([owner,category,message,prepared?.signature||null]);
if(feedbackRetry?.signature!==signature)feedbackRetry={signature,id:crypto.randomUUID()};
const id=feedbackRetry.id;
const attachmentPath=await window.giFeedbackAttachments.upload(client,{owner,id,prepared,isCurrent});
const payload={id,reporter_id:owner,category,message};
if(attachmentPath)payload.attachment_path=attachmentPath;
const send=()=>client.from('gi_feedback').insert(payload);
```

For text-only submissions, do not send `attachment_path:null` unless the capability is present; omitting the new property preserves compatibility with the earlier schema. On INSERT conflict/network ambiguity, select `attachment_path` only when available and require `(prior.data.attachment_path||null)===(attachmentPath||null)` in addition to the existing owner, ID, category and message checks. Keep the same retry ID and file input on any failure. Reset the retry, form and optional preview only after both object and feedback record have been confirmed.

An upload may succeed before the subsequent report INSERT fails. That object remains private and immutable under the same retry ID. Retrying the unchanged form reconciles it rather than creating another object. If a user abandons or changes the pending submission after uploading, an unlinked private object can remain. This preparation deliberately includes no automatic object deletion. A future cleanup must independently establish that an object is unlinked and old enough, and coordinate against in-flight submissions; no such cleanup is authorized or claimed here.

### Viewing attachments

After the capability probe succeeds, extend the feedback read fields with `attachment_path` and the review example relation with `attachment_path`. Render a compact `Paveikslėlis` button inside each expanded report. For review groups, the example report's image belongs to that example; individual images remain available in report history. Do not imply that one example image represents every report in a duplicate group.

Use the authenticated helper on an explicit button click. A useful UI is a local `<img>` inside the report's expanded area, with `alt="Prie pastabos pridėtas paveikslėlis"`, `referrerpolicy="no-referrer"` and width constrained to its card. Set `img.src` as a DOM property rather than interpolating a URL into HTML. Show an error if signing or loading fails. Recreate an expired link on a later explicit request; do not persist signed URLs in database records, browser storage or logs. Clear attachment previews when the account signs out/changes and when their DOM is replaced.

## Database release prerequisites

`docs/drafts/feedback-attachments.sql` is a proposal, not an installed migration. It adds a nullable column, a private size/MIME-restricted bucket, three narrowly scoped private helpers and bucket-specific permissive/restrictive RLS policies. There is no global Storage permission change and no feedback UPDATE grant. Text-only inserts retain the existing approved-role rule. The existing account session gate remains effective.

Before a release, a trusted executor must compare the proposal with the then-current schema, create the next migration via the project's CLI convention, and run it once on an isolated database. Required authenticated tests are:

1. Approved candidate/volunteer/staff can submit text feedback without an attachment and upload one valid image under their own canonical path.
2. Own correctly linked image succeeds; a nonexistent object, another reporter's path, wrong feedback ID, invalid size or MIME cannot be attached.
3. Reporter and the same staff who can read the report can sign/read its image. A different volunteer, anonymous caller, suspended account or stale session cannot.
4. An unlinked draft object can be read by its own eligible uploader for reconciliation; staff cannot list/sign it merely by knowing the path.
5. Authenticated overwrite, rename, delete, cross-user upload and public fetch are rejected, including when unrelated permissive Storage policies exist.
6. Lost upload/INSERT responses followed by retry create one report and one object, preserve the originally selected bytes and never silently lose the attachment.
7. Browser checks cover both feedback forms, cancellation, invalid-file errors, mobile overflow, report/queue viewing and account change during upload.

No `psql` executable or isolated PostgreSQL server was available in this preparation environment. These RLS and real Storage tests have **not** been run. The JavaScript helper tests are not evidence of database authorization correctness.

`docs/drafts/feedback-attachments-rls.sql` prepares a transaction-and-rollback fixture for owner, another volunteer, staff, pending, suspended, stale-session and anonymous access. It tests a valid upload/link, text-only compatibility, cross-owner upload, missing object, mismatched report ID, overwrite/delete denial and bounded read/signing predicates, including an unrelated permissive Storage policy. The runner must explicitly set `gi.fixture_local_only='feedback-image-acceptance'` on a disposable local instance. This fixture has not been executed. It does not replace real authenticated HTTP upload, MIME/size enforcement, `createSignedUrl`, object GET or public-bucket denial tests.

The existing backup script discovers all Storage buckets, so it has no new bucket allowlist entry to update. The release executor still needs to confirm the new bucket appears in subsequent backup metadata. A frontend rollback can leave the additive column/bucket intact and retain all submitted images. Do not drop the bucket as a UI rollback.

## Local verification performed

`node --test tests/feedback-attachments.test.mjs`: 11 passing behavior tests covering byte identity, invalid/oversized files, absent schema fallback, canonical paths, immutable upload, lost-response reconciliation, conflicts, permission errors, session changes and short-lived private reads. No production writes or browser sessions were used.

`node --test tests/feedback-attachment-submit.test.mjs tests/feedback-attachments.test.mjs`: 21 passing tests after root integration. Ten submit-flow tests execute the actual `submitFeedback` function extracted from `pilot/app.js` with service/form fakes: text-only legacy compatibility, upload-before-INSERT ordering, same-ID retry after an unresolved server response, no silent text-only submission on image failure, absent schema handling, invalid image rejection, concurrent submit suppression and same-account sign-out/sign-in while preparing, uploading or waiting for INSERT. These are local integration tests, not browser, RLS or HTTP service verification.

Implementation references: [Supabase private buckets](https://supabase.com/docs/guides/storage/buckets/fundamentals) and [Storage RLS](https://supabase.com/docs/guides/storage/security/access-control), read during preparation.

## Prepared real HTTP acceptance

`tests/acceptance/feedback_images.py` is an executable acceptance helper for the **existing disposable local Supabase fixture**. It has been syntax-compiled only; it has not made HTTP or database requests. It starts no services and applies no migration.

After promoting and applying the draft migration to the existing isolated stack, use the same environment variables and Python dependencies as `tests/acceptance/pilot.py` and run:

```sh
python tests/acceptance/feedback_images.py
```

Its entry point reuses `pilot.fixture`, the existing HTTP session and SQL helper to create three synthetic approved actors. Before doing so it rejects non-loopback API, REST and DB endpoints and requires the new column to exist. It requires `http.trust_env=False`, disallows redirects and rejects a signed URL pointing outside the supplied loopback Storage origin. It logs neither credentials nor signed URLs.

For integration into the existing pilot runner **after migration application and fixture approval**, the exact call is:

```python
from feedback_images import exercise_feedback_images
exercise_feedback_images(
    rest_base=REST, storage_base=BASE + '/storage/v1', db_url=DB, anon_key=KEY,
    owner_id=feedback_owner_id, owner_token=feedback_owner_token,
    other_id=feedback_other_id, other_token=feedback_other_token,
    staff_id=feedback_staff_id, staff_token=feedback_staff_token,
    http=http, sql=sql,
)
```

Pass distinct synthetic active candidate/volunteer accounts for owner/other and a coordinator/admin for staff. The helper confirms each token can read its own expected profile. It then tests valid owner upload, feedback link, exact authenticated bytes, staff access only after linking, other-volunteer/anonymous/public denial, successful owner/staff signed URLs and rejected outsider signing, invalid links, wrong MIME, oversized image, cross-owner upload, duplicate/upsert/PUT denial and ineffective owner/staff deletion. Final SQL reads verify the valid report and original object still exist once, and failed uploads created no objects. A valid signed URL intentionally permits an unauthenticated bearer read during its lifetime; ordinary anonymous/public access remains denied. The disposable fixture teardown owns cleanup.

This covers real Storage HTTP behavior **when run**. It does not replace the prepared SQL role/session matrix or browser checks. No runner or CI workflow was modified to invoke it prematurely.

## Release acceptance wiring

The authorized release now connects `exercise_feedback_image_acceptance` from `tests/acceptance/feedback_images.py` into the existing `tests/acceptance/pilot.py` runner. The package executes the guarded SQL fixture once, verifies its test users and broad test policy were rolled back, then executes the real authenticated Storage HTTP checks with fresh synthetic fixture accounts. It fails clearly if the attachment migration was not applied; it does not skip the new functionality silently.

The existing **Pilot user journeys** and **GI isolated encrypted backup and restore acceptance** jobs both invoke this runner after starting disposable Supabase. Their `supabase start` excludes Studio, telemetry, imgproxy, Realtime and Edge Runtime, but retains Auth, PostgREST, PostgreSQL and Storage. Existing pinned `requests==2.32.5` and `psql` infrastructure cover this helper. No extra service, workflow, browser installation or duplicate test step is needed. The encrypted restore job retains the synthetic feedback image and its link for its existing full SQL/Storage archive; the existing restored-object loop checks every archived object's actual bytes and SHA-256.

The additive SQL must be promoted into `supabase/migrations` before this wired runner is published, so CLI startup applies it alongside the existing chain. The SQL role fixture remains in `docs/drafts/feedback-attachments-rls.sql` as test input, not a production migration. A standalone `python tests/acceptance/feedback_images.py` run is now only an optional targeted diagnostic on an already running isolated stack, not an additional CI requirement.

Local verification of this wiring is Python syntax compilation only. Passing live RLS, HTTP and restore evidence must come from the required CI jobs for the final candidate SHA.
