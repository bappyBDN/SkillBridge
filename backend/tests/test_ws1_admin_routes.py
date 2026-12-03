"""TEST-04: auth and happy-path coverage for previously untested routes:
/api/admin/privacy, /api/admin/quality, /api/admin/audit-logs,
/api/admin/learning and /api/company/jobs."""
import json
import time
import uuid

import pytest

from test_ent_helpers import client, company, headers, main, user

ADMIN_ROUTES = ("/api/admin/privacy", "/api/admin/quality", "/api/admin/audit-logs", "/api/admin/learning")


@pytest.mark.parametrize("path", ADMIN_ROUTES + ("/api/company/jobs",))
def test_routes_require_a_session(path):
    assert client.get(path).status_code == 401
    assert client.get(path, headers={"Authorization": "Bearer not-a-token"}).status_code == 401


@pytest.mark.parametrize("path", ADMIN_ROUTES)
def test_admin_routes_refuse_candidates_companies_and_unscoped_admins(path):
    for uid in (user("candidate"), user("company"), user("admin")):  # last: admin without a staff role
        assert client.get(path, headers=headers(uid)).status_code == 403, path


def test_admin_privacy_reports_retention():
    body = client.get("/api/admin/privacy", headers=headers(user("admin", "super_admin"))).json()
    assert body["retention_jobs_configured"] is True
    assert body["retention_days"]["audit"] >= 365 and body["retention_days"]["events"] >= 1
    assert isinstance(body["consented_users"], int) and body["export_capability"] is True


def test_admin_quality_is_descriptive_only():
    body = client.get("/api/admin/quality", headers=headers(user("admin", "super_admin"))).json()
    assert body["demographic_analysis"] == "not_collected"
    for key in ("completed_attempts", "appeals", "reviewed_attempts", "appeal_overturns"):
        assert isinstance(body[key], int)


def test_admin_audit_logs_filter_paginate_and_include_request_context():
    admin = user("admin", "super_admin")
    marker = "ws1_audit_" + uuid.uuid4().hex[:8]
    for i in range(3):
        main.audit(admin, marker, f"t{i}")
    page = client.get(f"/api/admin/audit-logs?action={marker}&limit=2", headers=headers(admin)).json()
    assert len(page["items"]) == 2 and page["limit"] == 2
    rest = client.get(f"/api/admin/audit-logs?action={marker}&limit=2&offset=2", headers=headers(admin)).json()
    assert len(rest["items"]) == 1
    item = page["items"][0]
    assert {"ip", "request_id", "actor_name", "action", "target"} <= set(item)
    assert client.get("/api/admin/audit-logs?limit=100000", headers=headers(admin)).json()["limit"] == 300


def test_admin_learning_workspace():
    body = client.get("/api/admin/learning", headers=headers(user("admin", "super_admin"))).json()
    assert {"summary", "resources", "progress", "ledger", "policy"} <= set(body)
    assert isinstance(body["summary"]["resources"], int)


def test_company_jobs_role_and_happy_path():
    assert client.get("/api/company/jobs", headers=headers(user("candidate"))).status_code == 403
    no_org = user("company")
    assert client.get("/api/company/jobs", headers=headers(no_org)).status_code == 409
    owner = user("company")
    company(owner)
    created = client.post("/api/jobs", headers=headers(owner), json={
        "title": "Data Analyst", "description": "Build SQL dashboards for the analytics team.",
        "skills": ["SQL", "Python", "SQL"]})
    assert created.status_code == 200, created.text
    body = client.get("/api/company/jobs", headers=headers(owner)).json()
    item = next(i for i in body["items"] if i["id"] == created.json()["id"])
    assert item["skills"] == ["SQL", "Python"] and item["status"] == "draft"
    assert item["details"] == {} and item["revision"] == 1 and body["total"] >= 1
    # Another organisation never sees it.
    other = user("company")
    company(other)
    assert all(i["id"] != item["id"] for i in client.get("/api/company/jobs", headers=headers(other)).json()["items"])


# ------------------------------------------------------------------ pagination totals for admin lists
def test_admin_audit_logs_report_total_for_filtered_and_full_lists():
    admin = user("admin", "super_admin")
    marker = "pager_audit_" + uuid.uuid4().hex[:8]
    for i in range(5):
        main.audit(admin, marker, f"t{i}")
    page = client.get(f"/api/admin/audit-logs?action={marker}&limit=2&offset=2", headers=headers(admin)).json()
    assert page["total"] == 5 and page["offset"] == 2 and len(page["items"]) == 2
    everything = client.get("/api/admin/audit-logs?limit=1", headers=headers(admin)).json()
    assert everything["total"] >= 5 and len(everything["items"]) == 1


def test_admin_moderation_queues_are_paginated_with_totals():
    admin = user("admin", "super_admin")
    owner = user("company")
    cid = company(owner)
    for i in range(3):
        main.run("INSERT INTO jobs(id,company_id,title,description,location,employment_type,status,created) "
                 "VALUES (?,?,?,?,?,?,?,?)",
                 (uuid.uuid4().hex, cid, f"Queued job {i}", "Description long enough", "Dhaka", "full_time",
                  "pending_review", time.time() + i))
    first = client.get("/api/admin/console/job-review-queue?limit=2", headers=headers(admin)).json()
    assert first["limit"] == 2 and first["offset"] == 0 and len(first["items"]) == 2
    assert first["total"] >= 3
    second = client.get("/api/admin/console/job-review-queue?limit=2&offset=2", headers=headers(admin)).json()
    assert not {j["id"] for j in first["items"]} & {j["id"] for j in second["items"]}
    companies = client.get("/api/admin/console/company-verifications?limit=1", headers=headers(admin)).json()
    assert {"items", "total", "limit", "offset"} <= set(companies) and companies["limit"] == 1
    requests = client.get("/api/admin/phase-two-requests?limit=1", headers=headers(admin)).json()
    assert isinstance(requests["total"], int) and requests["limit"] == 1
