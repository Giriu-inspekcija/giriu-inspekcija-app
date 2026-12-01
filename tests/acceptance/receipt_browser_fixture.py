"""Real receipt browser acceptance, isolated local stack only; no external credentials."""
from uuid import uuid4
from pilot import BASE, KEY, fixture, sql, rpc
from real_case_ui import run_real_receipt_storage
from playwright.sync_api import sync_playwright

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
    finally:
        sql("UPDATE private.gi_real_case_gate SET expenses_enabled=false WHERE singleton")
    assert rpc('gi_real_workspace_enabled',{},submit_token) is False
    assert rpc('gi_real_expense_workspace_enabled',{},submit_token) is False
    assert sql("SELECT count(*) FROM private.gi_real_case_gate WHERE singleton AND NOT enabled AND NOT expenses_enabled") == '1'

if __name__ == '__main__':
    main()
