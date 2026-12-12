"""Regression tests for the TalentForge SQA defect log of 12 December 2026 (IS-01..IS-13)."""
import time
from datetime import date, timedelta

from test_ent_helpers import application, attempt, client, company, headers, job, main, user

import ai_interview
import enterprise
import live_interview
from test_ai_interview import (_answer, _company_setup, _consent, _create_invite, _fake_llm,
                               _submitted_interview)


def _day(offset):
    return (date.today() + timedelta(days=offset)).isoformat()


# --------------------------------------------------------------------------- IS-02 Bangla transcript

BN = "আমি একটি ড্যাশবোর্ড তৈরি করেছি"


def test_bangla_keeps_the_caption_the_speaker_saw():
    # Whisper's Bangla can be valid Unicode yet malformed: the caption stays.
    assert live_interview._speech_text("আমি ভালো আছি", BN, "bn-BD") == (BN, "browser")
    # Without a caption, clean Whisper text is still used.
    assert live_interview._speech_text(BN, "", "bn-BD") == (BN, "whisper")
    # English keeps preferring Whisper.
    assert live_interview._speech_text("I built it", "i build it", "en-US") == ("I built it", "whisper")


def test_misplaced_bangla_signs_count_as_broken_and_are_repaired():
    for broken in ("কাি", "ক্া", "আা", "aি", "কিো"):
        assert not live_interview._text_is_clean(broken, "bn-BD"), broken
        assert live_interview._orphan_marks(live_interview._repair_text(broken)) == 0
    for good in (BN, "চাঁদ", "বাংলা", "দুঃখ", "র‍্যাব", "ড়ি", "কো", "ক্ষমা", "উৎসব", "স্ট্রিং"):
        assert live_interview._text_is_clean(good, "bn-BD"), good


# --------------------------------------------------------------------------- IS-04 honesty note optional

def test_honesty_decision_without_a_note_is_accepted_and_recorded():
    admin = user("admin", staff_role="trust_safety_reviewer")
    aid = attempt(user())
    response = client.post(f"/api/admin/integrity/attempts/{aid}/honesty", headers=headers(admin),
                           json={"decision": "rejected", "reason": ""})
    assert response.status_code == 200, response.text
    honesty = response.json()["honesty"]
    assert honesty["status"] == "rejected" and honesty["reviewed_at"] and honesty["reviewer_id"] == admin


# --------------------------------------------------------------------------- IS-05 edit a published job

def _job_body(**extra):
    return {"title": "QA Engineer", "description": "Test web applications and report defects clearly.",
            "required_skills": ["Testing"], "deadline": _day(10), **extra}


def test_published_job_can_be_edited_and_each_edit_is_a_revision():
    owner = user("company")
    cid = company(owner)
    jid = client.post("/api/company/jobs", headers=headers(owner), json=_job_body()).json()["id"]
    main.run("UPDATE jobs SET status='published' WHERE id=? AND company_id=?", (jid, cid))
    edited = client.patch(f"/api/company/jobs/{jid}", headers=headers(owner),
                          json=_job_body(title="Senior QA Engineer", location="Dhaka"))
    assert edited.status_code == 200, edited.text
    assert edited.json() == {"id": jid, "revision": 2, "status": "published"}
    assert main.one("SELECT status,title FROM jobs WHERE id=?", (jid,))["title"] == "Senior QA Engineer"
    history = client.get(f"/api/company/jobs/{jid}/revisions", headers=headers(owner)).json()
    latest = history["items"][0]
    assert latest["revision"] == 2
    assert {change["field"] for change in latest["changes"]} >= {"title", "location"}


def test_closed_job_cannot_be_edited():
    owner = user("company")
    cid = company(owner)
    jid = client.post("/api/company/jobs", headers=headers(owner), json=_job_body()).json()["id"]
    main.run("UPDATE jobs SET status='closed' WHERE id=? AND company_id=?", (jid, cid))
    assert client.patch(f"/api/company/jobs/{jid}", headers=headers(owner), json=_job_body()).status_code == 409


# --------------------------------------------------------------------------- IS-07 one attempt

def _started(monkeypatch, visit="visit-aaaa-1111"):
    monkeypatch.setattr(ai_interview, "_llm_json", _fake_llm())
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    _consent(candidate, invite_id)
    started = client.post(f"/api/interviews/{invite_id}/start", headers=headers(candidate),
                          json={"visit_id": visit})
    assert started.status_code == 200, started.text
    return candidate, invite_id, aid, started.json()["question"]


def test_the_same_visit_can_reload_the_question(monkeypatch):
    candidate, invite_id, _aid, question = _started(monkeypatch)
    again = client.post(f"/api/interviews/{invite_id}/start", headers=headers(candidate),
                        json={"visit_id": "visit-aaaa-1111"})
    assert again.status_code == 200 and not again.json()["finished"]
    assert again.json()["question"]["turn_id"] == question["turn_id"]


def test_opening_a_started_interview_again_ends_it(monkeypatch):
    candidate, invite_id, aid, question = _started(monkeypatch)
    assert _answer(candidate, invite_id, question["turn_id"]).status_code == 200
    reopened = client.post(f"/api/interviews/{invite_id}/start", headers=headers(candidate),
                           json={"visit_id": "visit-bbbb-2222"})
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["finished"] is True and reopened.json()["ended_reason"] == "left"
    invite = main.one("SELECT status FROM ai_interview_invites WHERE id=?", (invite_id,))
    assert invite["status"] == "submitted"
    session = main.one("SELECT id FROM ai_interview_sessions WHERE invite_id=?", (invite_id,))
    # Only answered questions remain for the reviewer.
    assert main.one("SELECT COUNT(*) AS n FROM ai_interview_turns WHERE session_id=? AND answered_at IS NULL",
                    (session["id"],))["n"] == 0
    # Submitted work is evidence to review (IS-13).
    assert main.one("SELECT status FROM applications WHERE id=?", (aid,))["status"] == "in_review"
    listed = client.get("/api/interviews", headers=headers(candidate)).json()["items"]
    card = next(item for item in listed if item["invite_id"] == invite_id)
    assert card["can_start"] is False and card["ended_reason"] == "left"


def test_leave_ends_the_interview_and_there_is_no_resume(monkeypatch):
    candidate, invite_id, _aid, _question = _started(monkeypatch)
    left = client.post(f"/api/interviews/{invite_id}/leave", headers=headers(candidate),
                       json={"visit_id": "visit-aaaa-1111"})
    assert left.status_code == 200 and left.json()["ended"] is True
    again = client.post(f"/api/interviews/{invite_id}/start", headers=headers(candidate),
                        json={"visit_id": "visit-aaaa-1111"})
    assert again.json()["finished"] is True


def test_leave_beacon_carries_the_token_in_the_body(monkeypatch):
    candidate, invite_id, _aid, _question = _started(monkeypatch)
    import main as core
    left = client.post(f"/api/interviews/{invite_id}/leave",
                       json={"visit_id": "visit-aaaa-1111", "authorization": core.make_token(candidate)})
    assert left.status_code == 200 and left.json()["status"] == "submitted"
    stranger = user()
    assert client.post(f"/api/interviews/{invite_id}/leave", headers=headers(stranger), json={}).status_code == 404


def test_leaving_before_the_first_question_keeps_the_invitation(monkeypatch):
    monkeypatch.setattr(ai_interview, "_llm_json", _fake_llm())
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    _consent(candidate, invite_id)
    left = client.post(f"/api/interviews/{invite_id}/leave", headers=headers(candidate), json={})
    assert left.status_code == 200 and left.json()["ended"] is False
    card = next(item for item in client.get("/api/interviews", headers=headers(candidate)).json()["items"]
                if item["invite_id"] == invite_id)
    assert card["status"] == "invited" and card["can_start"] is True


def test_a_silent_started_interview_is_ended_but_a_heartbeat_keeps_it(monkeypatch):
    candidate, invite_id, _aid, _question = _started(monkeypatch)
    beat = client.post(f"/api/interviews/{invite_id}/heartbeat", headers=headers(candidate),
                       json={"visit_id": "visit-aaaa-1111"})
    assert beat.json()["active"] is True
    ai_interview.sweep_abandoned()
    assert main.one("SELECT status FROM ai_interview_invites WHERE id=?", (invite_id,))["status"] == "in_progress"
    old = time.time() - 3600
    main.run("UPDATE ai_interview_sessions SET started_at=?,updated_at=? WHERE invite_id=?", (old, old, invite_id))
    main.run("UPDATE ai_interview_turns SET asked_at=? WHERE session_id=(SELECT id FROM ai_interview_sessions "
             "WHERE invite_id=?)", (old, invite_id))
    assert ai_interview.sweep_abandoned() >= 1
    assert main.one("SELECT status FROM ai_interview_invites WHERE id=?", (invite_id,))["status"] == "submitted"


# --------------------------------------------------------------------------- IS-09 save profile

def test_profile_save_accepts_the_profile_as_loaded():
    candidate = user()
    profile = client.get("/api/candidate/profile", headers=headers(candidate)).json()["profile"]
    assert "updated" in profile
    saved = client.put("/api/candidate/profile", headers=headers(candidate),
                       json={**profile, "headline": "QA engineer"})
    assert saved.status_code == 200, saved.text
    reloaded = client.get("/api/candidate/profile", headers=headers(candidate)).json()["profile"]
    assert reloaded["headline"] == "QA engineer"
    # Other unknown fields are still refused.
    assert client.put("/api/candidate/profile", headers=headers(candidate),
                      json={**reloaded, "is_admin": True}).status_code == 422


# --------------------------------------------------------------------------- IS-11 no skills

def test_exam_without_skills_says_why():
    candidate = user()
    main.run("INSERT INTO profiles(user_id,redacted,confirmed) VALUES (?,?,?)",
             (candidate, "Profile text", "[]"))
    assert client.post("/api/consent", headers=headers(candidate), json={"lang": "en"}).status_code == 200
    response = client.post("/api/assessment/blueprint", headers=headers(candidate))
    assert response.status_code == 409
    assert response.json()["detail"] == ("You cannot attend the exam because your profile does not have any skills. "
                                         "Please add skills to your profile first.")


# --------------------------------------------------------------------------- IS-12 shortlisting

def test_company_shortlists_the_reviewed_list_for_one_job():
    owner = user("company")
    cid = company(owner)
    jid = job(cid)
    first, second, closed = (application(jid, user()) for _ in range(3))
    main.run("UPDATE applications SET status='rejected' WHERE id=?", (closed,))
    other_job_app = application(job(cid, title="Other"), user())
    url = f"/api/company/jobs/{jid}/shortlist"
    body = {"application_ids": [first, second], "criteria": "overall", "requested_count": 2}
    response = client.post(url, headers=headers(owner), json=body)
    assert response.status_code == 200, response.text
    assert sorted(response.json()["shortlisted"]) == sorted([first, second])
    assert all(main.one("SELECT shortlisted FROM applications WHERE id=?", (aid,))["shortlisted"]
               for aid in (first, second))
    # Repeating it changes nothing; each decision was recorded once.
    again = client.post(url, headers=headers(owner), json=body).json()
    assert again["shortlisted"] == [] and sorted(again["already_shortlisted"]) == sorted([first, second])
    audits = main.allr("SELECT target FROM audit WHERE action='application_shortlisted'")
    assert sum(1 for row in audits if row["target"].startswith((first, second))) == 2
    assert client.post(url, headers=headers(owner), json={"application_ids": [closed]}).status_code == 409
    assert client.post(url, headers=headers(owner), json={"application_ids": [other_job_app]}).status_code == 404
    assert client.post(url, headers=headers(owner), json={"application_ids": []}).status_code == 422
    stranger = user("company")
    company(stranger)
    assert client.post(url, headers=headers(stranger), json=body).status_code == 404


# --------------------------------------------------------------------------- IS-13 review workflow

def test_in_review_needs_a_shared_or_submitted_assessment():
    owner = user("company")
    cid = company(owner)
    jid = job(cid)
    no_evidence = application(jid, user(), shared=False)
    response = client.patch(f"/api/company/applications/{no_evidence}/stage", headers=headers(owner),
                            json={"stage": "in_review"})
    assert response.status_code == 409 and "cannot move to In review" in response.json()["detail"]
    candidate = user()
    attempt(candidate)
    shared = application(jid, candidate, shared=True)
    moved = client.patch(f"/api/company/applications/{shared}/stage", headers=headers(owner),
                         json={"stage": "in_review"})
    assert moved.status_code == 200, moved.text


def test_inviting_to_an_ai_interview_is_not_review(monkeypatch):
    owner, _cid, _candidate, _jid, aid = _company_setup()
    _create_invite(owner, aid)
    assert main.one("SELECT status FROM applications WHERE id=?", (aid,))["status"] == "submitted"
    _owner, _cand, _invite_id, submitted_aid = _submitted_interview(monkeypatch)
    assert main.one("SELECT status FROM applications WHERE id=?", (submitted_aid,))["status"] == "in_review"


def test_a_rejected_review_is_not_shown_as_awaiting_review():
    admin = user("admin", staff_role="trust_safety_reviewer")
    candidate = user()
    aid = attempt(candidate)
    assert enterprise.company_assessment_summary(candidate)["result_status"] == "awaiting_reviews"
    assert client.post(f"/api/admin/integrity/attempts/{aid}/honesty", headers=headers(admin),
                       json={"decision": "rejected", "reason": "Reviewed"}).status_code == 200
    summary = enterprise.company_assessment_summary(candidate)
    assert summary["result_status"] == "not_verified" and summary["overall"] is None
