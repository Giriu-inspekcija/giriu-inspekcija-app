"""Real receipt browser acceptance, isolated local stack only; no external credentials."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from uuid import uuid4
from pilot import BASE, KEY, fixture, sql, rpc
from real_case_ui import run_real_receipt_storage
from playwright.sync_api import sync_playwright

def verify_scan_reservations(project, submit_id, submit_token, review_token):
    # This fixture runs only on the disposable loopback stack. No OCR provider.
    sql(f"INSERT INTO private.gi_real_project_registry VALUES ('synthetic-scan-{project}','{project}','active');"
        f"INSERT INTO private.gi_real_receipt_routes VALUES ('{project}','{submit_id}','synthetic_scan');")
    files = [sha256(data).hexdigest() for data in (b"test original A", b"test original B")]

    def reserve(digest, attempt, token=submit_token):
        return rpc('receipt_scan_reserve', {'p_project': project, 'p_hash': digest, 'p_attempt': attempt}, token)

    assert reserve(files[0], 0, review_token) == 'forbidden'
    assert reserve(files[0], 1) == 'invalid_attempt'
    with ThreadPoolExecutor(max_workers=4) as pool:
        for attempt in (0, 1):
            for digest in files:
                results = list(pool.map(lambda _: reserve(digest, attempt), range(4)))
                assert results.count('reserved') == 1 and results.count('duplicate') == 3, results
    # Moving the disposable ledger to yesterday simulates a new daily window.
    sql(f"UPDATE receipt_scan_private.reservations SET utc_day=current_date-1 WHERE owner_id='{submit_id}'")
    assert all(reserve(digest, attempt) == 'duplicate' for digest in files for attempt in (0, 1))
    assert sql(f"SELECT count(*) FROM receipt_scan_private.reservations WHERE owner_id='{submit_id}'") == '4'
    print('PASS receipt scan: four lifetime slots, concurrent replay denied, UTC rollover preserves duplicates')

def main():
    # pilot.py checks ALL endpoints are loopback before importing these helpers.
    assert sql("SELECT count(*) FROM private.gi_real_case_gate WHERE singleton AND NOT enabled AND NOT expenses_enabled") == '1'
    submit_id, _, submit_token = fixture('receipt-browser-submit')
    review_id, _, review_token = fixture('receipt-browser-review')
    sql(f"UPDATE public.gi_profiles SET role='volunteer' WHERE id='{submit_id}';"
        f"UPDATE public.gi_profiles SET role='coordinator' WHERE id='{review_id}';")
    project = str(uuid4())
    sql(f"INSERT INTO private.gi_real_expense_projects(id,label) VALUES ('{project}','Synthetic Receipt Browser');"
        f"INSERT INTO private.gi_real_expense_members(project_id,user_id,permission) VALUES "
        f"('{project}','{submit_id}','submit'),('{project}','{review_id}','review');")
    assert rpc('gi_real_workspace_enabled',{},submit_token) is False
    assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is False
    sql("UPDATE private.gi_real_case_gate SET expenses_enabled=true WHERE singleton AND NOT enabled")
    try:
        # Exercise the actual receipt-only release configuration, not case access.
        assert rpc('gi_real_workspace_enabled',{},submit_token) is False
        assert rpc('gi_real_workspace_enabled',{},review_token) is False
        assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is True
        assert rpc('gi_real_expense_workspace_enabled',{},review_token) is True
        def revoke_review():
            assert sql(f"DELETE FROM private.gi_real_expense_members WHERE project_id='{project}' "
                       f"AND user_id='{review_id}' AND permission='review' RETURNING 1") == '1'
        with sync_playwright() as playwright:
            browser=playwright.chromium.launch()
            try:
                run_real_receipt_storage(browser.new_page(accept_downloads=True),BASE,KEY,submit_token,review_token,project,revoke_review)
            finally:
                browser.close()
        verify_scan_reservations(project, submit_id, submit_token, review_token)
    finally:
        sql("UPDATE private.gi_real_case_gate SET expenses_enabled=false WHERE singleton")
    assert rpc('gi_real_workspace_enabled',{},submit_token) is False
    assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is False
    assert sql("SELECT count(*) FROM private.gi_real_case_gate WHERE singleton AND NOT enabled AND NOT expenses_enabled") == '1'

if __name__ == '__main__':
    main()
