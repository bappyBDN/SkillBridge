"""Job deadlines, the public job details page and job revision history (IS-08..IS-11, IS-13)."""
import json
import time
from datetime import date, timedelta

from test_ent_helpers import application, client, company, headers, job, main, user

import enterprise


def _details(jid, **details):
    main.run("INSERT INTO job_details(job_id,details_json,revision,updated) VALUES (?,?,?,?)",
             (jid, json.dumps(details), 1, time.time()))


def _day(offset):
    return (date.today() + timedelta(days=offset)).isoformat()


def test_expired_jobs_leave_find_jobs_and_their_links_answer_gone():
    cid = company(user("company"))
    open_job, expired_job = job(cid, title="Open role"), job(cid, title="Expired role")
    _details(open_job, deadline=_day(5), salary_min=40000, salary_max=60000, salary_currency="BDT",
             work_mode="Hybrid", required_skills=["SQL"])
    _details(expired_job, deadline=_day(-2))
    listed = {item["id"]: item for item in client.get("/api/jobs").json()["items"]}
    assert open_job in listed and expired_job not in listed
    card = listed[open_job]
    # Cards carry a short summary and the key facts, not the full description.
    assert "description" not in card and card["summary"]
    assert card["deadline"] == _day(5) and card["salary_min"] == 40000 and card["work_mode"] == "Hybrid"

    detail = client.get(f"/api/jobs/{open_job}")
    assert detail.status_code == 200 and detail.json()["description"]
    gone = client.get(f"/api/jobs/{expired_job}")
    assert gone.status_code == 410 and gone.json()["detail"] == enterprise.JOB_UNAVAILABLE
    assert client.get("/api/jobs/job-does-not-exist").status_code == 404


def test_deadline_day_itself_is_still_open():
    assert not enterprise.job_is_expired({"deadline": _day(0)}, now=time.time())
    assert enterprise.job_is_expired({"deadline": _day(-1)})
    assert not enterprise.job_is_expired({"deadline": ""})
    assert not enterprise.job_is_expired({"deadline": "not a date"})


def test_closed_and_unpublished_jobs_are_not_reachable():
    cid = company(user("company"))
    assert client.get(f"/api/jobs/{job(cid, status='closed')}").status_code == 410
    assert client.get(f"/api/jobs/{job(cid, status='draft')}").status_code == 404


def test_applying_after_the_deadline_is_refused():
    cid = company(user("company"))
    jid = job(cid)
    _details(jid, deadline=_day(-1))
    response = client.post(f"/api/jobs/{jid}/apply", headers=headers(user()))
    assert response.status_code == 410


def test_job_form_rejects_a_past_or_unreadable_deadline():
    owner = user("company")
    company(owner)
    body = {"title": "QA Engineer", "description": "Test web applications and report defects clearly.",
            "required_skills": ["Testing"]}
    assert client.post("/api/company/jobs", headers=headers(owner),
                       json={**body, "deadline": _day(-1)}).status_code == 422
    assert client.post("/api/company/jobs", headers=headers(owner),
                       json={**body, "deadline": "next friday"}).status_code == 422
    assert client.post("/api/company/jobs", headers=headers(owner),
                       json={**body, "deadline": _day(10)}).status_code == 200


def test_job_history_lists_revisions_with_author_and_changes():
    owner = user("company", name="Nadia Owner")
    company(owner)
    body = {"title": "QA Engineer", "description": "Test web applications and report defects clearly.",
            "required_skills": ["Testing"], "deadline": _day(10)}
    jid = client.post("/api/company/jobs", headers=headers(owner), json=body).json()["id"]
    edited = client.patch(f"/api/company/jobs/{jid}", headers=headers(owner),
                          json={**body, "title": "Senior QA Engineer", "required_skills": ["Testing", "Selenium"]})
    assert edited.status_code == 200, edited.text
    history = client.get(f"/api/company/jobs/{jid}/revisions", headers=headers(owner))
    assert history.status_code == 200, history.text
    result = history.json()
    assert [item["revision"] for item in result["items"]] == [2, 1]
    latest = result["items"][0]
    assert latest["actor_name"] == "Nadia Owner" and latest["created"]
    changed = {change["field"]: change for change in latest["changes"]}
    assert set(changed) == {"title", "required_skills"}
    assert changed["title"]["before"] == "QA Engineer" and changed["title"]["after"] == "Senior QA Engineer"
    assert result["items"][1]["changes"] == []
    assert isinstance(result["events"], list)


def test_job_history_works_for_jobs_without_saved_revisions():
    owner = user("company")
    jid = job(company(owner))
    result = client.get(f"/api/company/jobs/{jid}/revisions", headers=headers(owner)).json()
    assert len(result["items"]) == 1 and result["items"][0]["legacy"] is True


def test_company_job_list_flags_expired_jobs():
    owner = user("company")
    jid = job(company(owner))
    _details(jid, deadline=_day(-3))
    application(jid, user())
    items = client.get("/api/company/jobs", headers=headers(owner)).json()["items"]
    assert next(item for item in items if item["id"] == jid)["expired"] is True
