# Expense feedback preparation

Prepared locally against public main `fa4e403961fdd3e7717f74358f4837b4dd240178`. This work is not deployed and does not change production records, private originals, Drive/Sheets permissions, OCR quota, or the STVK branch.

## Prepared behavior

- Submitted expenses use collapsed native disclosures. The summary contains purpose, amount, Lithuania submission date, review state, and actual delivery state. Original downloads, review notes, IDs, and review controls are inside the disclosure.
- The list has submission-period filters: all time, this Monday-based week, this month, previous month, and inclusive custom dates. The UI explicitly says **Pateikimo laikotarpis** because the current list RPC returns submission timestamps, not the receipt date.
- Existing UUID pagination is preserved. Initial load requests 25 rows. A period search requests at most five additional pages per action. Empty matches in a partial page do not imply an empty period. The UI states when coverage is incomplete and offers continuation. Loaded rows are sorted by submission date; filtering preserves the existing row nodes, disclosure state, and review draft text.
- The fuel form separates **Maršrutas** from **Išlaidų paskirtis**. Detailed origin/destination and optional distance remain supported. Supplying those fields disables the alternative short-route field so it cannot silently conflict. Selecting a confirmed journey restores its exact immutable route/purpose; editing or changing project invalidates confirmation.
- Optional OCR controls appear before amount entry. Consent, the explicit scan button, editable suggestions, manual fallback, and the one-retry/pilot quota behavior are retained. The form does not automatically spend OCR credit.
- The compensation checkbox stays explicit and unchecked by default. A short helper explains not to request compensation for organization-funded expenses. The implementation does not invent a payment method, card number, or user-to-card assignment.

## Release dependency

The separate route/purpose client change must ship with the prepared database function change and receipt-workspace worker change. The existing production route-note function requires `route == purpose`; releasing this client alone would reject independent values.

Release order: validate and apply the reviewed route-purpose SQL migration; deploy the compatible receipt-workspace worker; then release the reconciled client. Legacy combined route-note snapshots must remain accepted. The worker must append a distinct purpose to Sheets but avoid duplicating purpose in legacy combined route notes. Root owns these paired backend changes and the release process.

This client still needs confirmed date, vehicle, positive fuel litres, and confirmed journey data for a fuel accounting submission. Fully unattended “upload + route + purpose” is not claimed complete: OCR can fail or omit required facts, and the existing pilot deliberately requires confirmation. No values are inferred solely to bypass those requirements.

## Files and verification

- `pilot/scoped-cases.js`: implementation.
- `tests/expense-overview.test.mjs`: eight executable Node behavior tests using a small DOM double. Covers disclosure state/drafts, Lithuania date boundaries, Monday weeks, bounded pagination beyond empty pages, cursor loops, stale project/user responses, independent route submission, identical ambiguous retry, and project isolation.
- `tests/acceptance/real_case_ui.py`: native disclosure interactions and separate route-purpose contract adapted.
- `tests/acceptance/travel_intake.py`: route confirmation/reset and detailed-route interaction adapted.

Passed locally:

```text
node --check pilot/scoped-cases.js
node --test tests/expense-overview.test.mjs tests/receipt-scan.test.mjs tests/evidence-signature.test.mjs
python -m py_compile tests/acceptance/real_case_ui.py tests/acceptance/travel_intake.py
git diff --check -- pilot/scoped-cases.js tests/acceptance/real_case_ui.py tests/acceptance/travel_intake.py
```

The combined Node run passed 22 tests. Python compilation checks syntax only. No browser, local server, production request, database migration, or provider call was run for this preparation. Final mobile browser and database acceptance must run against the reconciled release candidate after the separate Work changes are incorporated.

Root supplies responsive CSS for `.expense-filters`, `.expense-date-range`, `.expense-item`, `.expense-item-heading`, `.expense-item-purpose`, `.expense-item-amount`, `.expense-item-meta`, `.expense-item-state`, `.expense-item-body`, and `.receipt-scan-controls`.

## Release validation review

The prepared private SQL function was compared against `20261202124500_gi_fuel_route_note.sql`. Its body changes only the equality restriction between the short route and purpose. Signature, access checks, active vehicle/route/registry checks, original intake, exact replay, and existing-journey matching remain intact. `CREATE OR REPLACE` preserves the existing function identity and execution grants; no historical snapshot is rewritten.

The current `receipt-workspace` runtime differentiates three forms: detailed origin/destination, legacy short text containing the purpose, and separate short route/purpose. The existing provider fixture already exercises all three through Drive and Sheets, including ambiguous delivery retries. Its 17 tests were rerun successfully; no redundant provider scenario was added.

One bounded SQL compatibility scenario was added as `check_route_purpose_contract` in `tests/acceptance/travel_intake.py`, invoked by the existing isolated `real_case_core.py` fuel acceptance flow. It requires a loopback PostgreSQL URL and the existing synthetic authenticated fixture, runs entirely within a transaction ending in `ROLLBACK`, and verifies:

- new separate short route/purpose and legacy combined text both submit and replay identically;
- original receipt bytes and the confirmed travel snapshot are preserved;
- a distinct original can link to the same scoped journey;
- changing the linked route or purpose is rejected atomically without leaving a partial receipt;
- the test receipts do not remain after rollback.

Existing core acceptance already covers detailed journeys, so that scenario is not duplicated. The added helper has passed Python compilation, generated-script checks, and its non-loopback guard check. **Its SQL has not been executed locally**; the integrated isolated acceptance job must execute it after the draft replacement becomes an applied versioned migration.

For rollback, an earlier client can continue using the new compatible SQL and worker. Retain the new worker after any independent route/purpose records have been accepted: reverting only the worker to its old short-route rendering could omit the distinct purpose from a pending Sheets delivery. Preserve the accounting snapshots and complete pending delivery with the compatible worker.
