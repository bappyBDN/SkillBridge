"""AI interview: device/voice proctoring, honesty score, full video recording,
automatic deletion, and what the admin releases to the company."""
import io
import json
import time

from test_ai_interview import _answer_all, _mark_all, _proctor_event, _proctor_ready
from test_ent_helpers import client, headers, main, user

import ai_interview
import interview_integrity as integrity

WEBM_HEAD = b"\x1aE\xdf\xa3" + b"head" * 50
WEBM_BODY = b"cluster" * 60


def _chunk(candidate, invite_id, seq, data, segment=0, mime="video/webm", offset_ms=None):
    return client.post(
        f"/api/interviews/{invite_id}/recording/chunks", headers=headers(candidate),
        data={"segment": str(segment), "seq": str(seq),
              "offset_ms": str(offset_ms if offset_ms is not None else (seq + 1) * 10000)},
        files={"chunk": (f"part-{seq}.webm", io.BytesIO(data), mime)})


def _recorded_and_submitted(monkeypatch):
    owner, candidate, invite_id, question, aid = _proctor_ready(monkeypatch)
    assert _chunk(candidate, invite_id, 0, WEBM_HEAD).json()["stored"] is True
    assert _chunk(candidate, invite_id, 1, WEBM_BODY).json()["stored"] is True
    # A retried piece is stored once.
    assert _chunk(candidate, invite_id, 1, WEBM_BODY).json()["stored"] is False
    phone = _proctor_event(candidate, invite_id, "phone_detected", 2500, label="cell phone", score=0.8)
    assert phone.status_code == 200 and phone.json()["severity"] == "high", phone.text
    _answer_all(candidate, invite_id, question)
    return owner, candidate, invite_id, aid, phone.json()["event_id"]


def _approve(admin, invite_id, **sharing):
    return client.post(f"/api/admin/interviews/{invite_id}/decision", headers=headers(admin),
                       json={"decision": "approve", "accept_ai_drafts": True, **sharing})


# --------------------------------------------------------------------------- detection rules

def test_device_and_voice_rules_ignore_short_signals():
    assert integrity.evaluate_event("phone_detected", 1999) is None
    assert integrity.evaluate_event("phone_detected", 2000)["severity"] == "high"
    assert integrity.evaluate_event("voice_not_answering", 2999) is None
    assert integrity.evaluate_event("voice_not_answering", 3000)["severity"] == "low"
    assert integrity.evaluate_event("multiple_displays", 0)["severity"] == "medium"
    assert integrity.evaluate_event("microphone_lost", 0)["severity"] == "medium"
    kept = integrity.evaluate_event("phone_detected", 2500, {"label": "cell phone", "score": 0.81, "x": 1})
    assert kept["detail"] == {"label": "cell phone", "score": 0.81}


def test_honesty_score_matches_the_initial_exam_formula():
    assert integrity.honesty([])["auto_score"] == 100
    events = [{"type": "tab_hidden", "severity": "low"}, {"type": "camera_lost", "severity": "medium"}]
    assert integrity.honesty(events)["auto_score"] == 70          # 3 points
    dismissed = [{**event, "review_status": "dismissed"} for event in events]
    assert integrity.honesty(dismissed)["auto_score"] == 100
    confirmed = [{"type": "phone_detected", "severity": "high", "review_status": "confirmed"}]
    result = integrity.honesty(confirmed)
    assert result["auto_score"] == 40 and result["label"] == "Needs review"


# --------------------------------------------------------------------------- recording

def test_recording_is_stored_in_order_and_only_for_the_candidate(monkeypatch):
    _owner, candidate, invite_id, _question, _aid = _proctor_ready(monkeypatch)
    assert _chunk(candidate, invite_id, 0, WEBM_HEAD).status_code == 200
    assert _chunk(candidate, invite_id, 1, b"x", mime="image/png").status_code == 415
    assert _chunk(candidate, invite_id, 1, b"").status_code == 422
    assert _chunk(user(), invite_id, 1, WEBM_BODY).status_code == 404
    session = main.one("SELECT recording_bytes FROM ai_interview_sessions WHERE invite_id=?", (invite_id,))
    assert session["recording_bytes"] == len(WEBM_HEAD)


def test_recording_size_limit(monkeypatch):
    monkeypatch.setattr(ai_interview, "recording_max_bytes", lambda: len(WEBM_HEAD) + 10)
    _owner, candidate, invite_id, _question, _aid = _proctor_ready(monkeypatch)
    assert _chunk(candidate, invite_id, 0, WEBM_HEAD).json()["stored"] is True
    assert _chunk(candidate, invite_id, 1, WEBM_BODY).json()["capped"] is True


def test_admin_watches_the_video_with_question_markers(monkeypatch):
    _owner, _candidate, invite_id, _aid, _event = _recorded_and_submitted(monkeypatch)
    admin = user("admin", staff_role="trust_safety_reviewer")
    detail = client.get(f"/api/admin/interviews/{invite_id}", headers=headers(admin)).json()
    recording = detail["recording"]
    assert recording["available"] and recording["bytes"] == len(WEBM_HEAD) + len(WEBM_BODY)
    assert recording["segments"][0]["duration_ms"] == 20000
    assert recording["chapters"] and recording["chapters"][0]["turn_no"] == 1
    video = client.get(f"/api/admin/interviews/{invite_id}/recording/0", headers=headers(admin))
    assert video.status_code == 200 and video.content == WEBM_HEAD + WEBM_BODY
    assert video.headers["content-type"].startswith("video/webm")
    # Candidates and companies cannot use the admin route.
    assert client.get(f"/api/admin/interviews/{invite_id}/recording/0", headers=headers(user())).status_code == 403


def test_upload_after_the_interview_is_refused_past_the_grace_period(monkeypatch):
    _owner, candidate, invite_id, _aid, _event = _recorded_and_submitted(monkeypatch)
    # The last piece arrives just after the final answer.
    assert _chunk(candidate, invite_id, 2, WEBM_BODY).json()["stored"] is True
    main.run("UPDATE ai_interview_sessions SET submitted_at=? WHERE invite_id=?", (time.time() - 3600, invite_id))
    assert _chunk(candidate, invite_id, 3, WEBM_BODY).status_code == 409


def test_video_is_deleted_automatically_after_three_days(monkeypatch):
    _owner, _candidate, invite_id, _aid, _event = _recorded_and_submitted(monkeypatch)
    session = main.one("SELECT * FROM ai_interview_sessions WHERE invite_id=?", (invite_id,))
    assert abs(session["recording_delete_after"] - (session["submitted_at"] + 3 * 86400)) < 5
    assert ai_interview.purge_expired_recordings(now=session["submitted_at"] + 2 * 86400)["deleted"] == 0
    assert ai_interview.purge_expired_recordings(now=session["submitted_at"] + 3 * 86400 + 1)["deleted"] >= 1
    assert main.one("SELECT COUNT(*) AS n FROM ai_interview_recording_chunks WHERE session_id=?",
                    (session["id"],))["n"] == 0
    admin = user("admin", staff_role="trust_safety_reviewer")
    assert client.get(f"/api/admin/interviews/{invite_id}/recording/0", headers=headers(admin)).status_code == 410
    recording = client.get(f"/api/admin/interviews/{invite_id}", headers=headers(admin)).json()["recording"]
    assert recording["deleted_at"] and not recording["available"]


# --------------------------------------------------------------------------- honesty review

def test_admin_reviews_the_honesty_score(monkeypatch):
    _owner, _candidate, invite_id, _aid, _event = _recorded_and_submitted(monkeypatch)
    admin = user("admin", staff_role="trust_safety_reviewer")
    honesty = client.get(f"/api/admin/interviews/{invite_id}/proctor", headers=headers(admin)).json()["honesty"]
    assert honesty["status"] == "pending" and honesty["auto_score"] == 60   # one unreviewed high flag
    approved = client.post(f"/api/admin/interviews/{invite_id}/honesty", headers=headers(admin),
                           json={"decision": "approved", "score": 75})
    assert approved.status_code == 200, approved.text
    assert approved.json()["honesty"]["score"] == 75 and approved.json()["honesty"]["status"] == "approved"
    repeated = client.post(f"/api/admin/interviews/{invite_id}/honesty", headers=headers(admin),
                           json={"decision": "approved", "score": 75})
    assert repeated.status_code == 409


def test_honesty_waits_for_the_submitted_interview(monkeypatch):
    _owner, _candidate, invite_id, _question, _aid = _proctor_ready(monkeypatch)
    admin = user("admin", staff_role="trust_safety_reviewer")
    assert client.post(f"/api/admin/interviews/{invite_id}/honesty", headers=headers(admin),
                       json={"decision": "approved"}).status_code == 409


# --------------------------------------------------------------------------- company sharing

def test_company_sees_nothing_extra_unless_the_admin_allows_it(monkeypatch):
    monkeypatch.setattr(ai_interview, "complete_json",
                        lambda *a, **k: (_ for _ in ()).throw(ai_interview.AgentLLMUnavailable("x")))
    owner, _candidate, invite_id, aid, _event = _recorded_and_submitted(monkeypatch)
    company_video = f"/api/company/applications/{aid}/interview/recording/0"
    assert client.get(company_video, headers=headers(owner)).status_code == 403
    admin = user("admin", staff_role="trust_safety_reviewer")
    _mark_all(admin, invite_id)
    assert _approve(admin, invite_id).status_code == 200
    result = client.get(f"/api/company/applications/{aid}/interview/result", headers=headers(owner)).json()
    assert result["recording"] is None
    assert result["integrity"]["shared"] is False and "honesty_score" not in result["integrity"]
    assert client.get(company_video, headers=headers(owner)).status_code == 403


def test_company_sees_the_video_and_the_reviewed_integrity_report_when_allowed(monkeypatch):
    monkeypatch.setattr(ai_interview, "complete_json",
                        lambda *a, **k: (_ for _ in ()).throw(ai_interview.AgentLLMUnavailable("x")))
    owner, candidate, invite_id, aid, phone_event = _recorded_and_submitted(monkeypatch)
    tab = _proctor_event(candidate, invite_id, "tab_hidden", 0)
    admin = user("admin", staff_role="trust_safety_reviewer")
    _mark_all(admin, invite_id)
    # The integrity report needs a reviewed honesty score first.
    blocked = _approve(admin, invite_id, share_recording=True, share_integrity=True)
    assert blocked.status_code == 409 and blocked.json()["detail"] == "honesty_review_required"
    assert client.patch(f"/api/admin/interviews/{invite_id}/proctor/events/{phone_event}", headers=headers(admin),
                        json={"review_status": "confirmed", "note": "Phone visible on the desk"}).status_code == 200
    if tab.json().get("event_id"):
        client.patch(f"/api/admin/interviews/{invite_id}/proctor/events/{tab.json()['event_id']}",
                     headers=headers(admin), json={"review_status": "dismissed", "note": "Notification"})
    assert client.post(f"/api/admin/interviews/{invite_id}/honesty", headers=headers(admin),
                       json={"decision": "approved"}).status_code == 200
    approved = _approve(admin, invite_id, share_recording=True, share_integrity=True)
    assert approved.status_code == 200, approved.text

    result = client.get(f"/api/company/applications/{aid}/interview/result", headers=headers(owner)).json()
    integrity_report = result["integrity"]
    assert integrity_report["shared"] is True
    # A confirmed high flag caps the score at 40; once reviewed, the label follows
    # the score (as for the initial exam): 40 -> "Medium".
    assert integrity_report["honesty_score"] == 40 and integrity_report["trust_label"] == "Medium"
    # Only confirmed flags, never reviewer notes or the baseline photo.
    assert [flag["type"] for flag in integrity_report["flags"]] == ["phone_detected"]
    assert "Phone visible" not in json.dumps(result) and "baseline" not in json.dumps(integrity_report)
    assert result["recording"]["available"] is True
    video = client.get(result["recording"]["segments"][0]["url"].replace("/company", "/api/company", 1),
                       headers=headers(owner))
    assert video.status_code == 200 and video.content == WEBM_HEAD + WEBM_BODY

    # Releasing gives the company a few days, never past the 7-day limit.
    session = main.one("SELECT * FROM ai_interview_sessions WHERE invite_id=?", (invite_id,))
    assert session["recording_delete_after"] <= session["submitted_at"] + 7 * 86400 + 1
    assert session["recording_delete_after"] >= time.time() + 3 * 86400 - 60

    # The admin can withdraw sharing later.
    changed = client.patch(f"/api/admin/interviews/{invite_id}/sharing", headers=headers(admin),
                           json={"share_recording": False, "share_integrity": False})
    assert changed.status_code == 200 and changed.json()["sharing"]["share_recording"] is False
    assert client.get(f"/api/company/applications/{aid}/interview/recording/0", headers=headers(owner)).status_code == 403


def test_consent_names_the_video_and_its_retention(monkeypatch):
    text = ai_interview.recording_notice()
    assert "video recorded" in text and "deleted automatically 3 days" in text
    assert "only if the admin allows it" in text

