"""Built-in live interview room: scheduling, access, consent, signaling, transcript, alerts.

Runs on the shared throwaway SQLite database of the test_ent_* modules. The
WebSocket flow is exercised with two real sockets through the TestClient.
"""
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from test_ent_helpers import application, client, company, headers, job, main, user
import live_interview


def _setup():
    owner = user("company")
    cid = company(owner)
    candidate = user()
    jid = job(cid)
    aid = application(jid, candidate)
    assert client.post(f"/api/company/applications/{aid}/shortlist", headers=headers(owner), json={}).status_code == 200
    return owner, cid, candidate, jid, aid


def _schedule(owner, aid, **extra):
    body = {"method": "live", "scheduled_at": "2026-12-10T10:00:00+06:00", "note": "Bring your portfolio",
            "language": "bn-BD", **extra}
    return client.post(f"/api/company/applications/{aid}/interview", headers=headers(owner), json=body)


def _room(owner, aid):
    response = _schedule(owner, aid)
    assert response.status_code == 200, response.text
    return response.json()["interview_id"]


def _ticket(uid, iid):
    response = client.post(f"/api/live-interviews/{iid}/ticket", headers=headers(uid))
    assert response.status_code == 200, response.text
    return response.json()["ticket"]


def _consent(candidate, iid):
    assert client.post(f"/api/live-interviews/{iid}/consent", headers=headers(candidate),
                       json={"accept": True}).status_code == 200


def test_schedule_creates_room_and_notifies_candidate():
    owner, _cid, candidate, _jid, aid = _setup()
    response = _schedule(owner, aid)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["interview_method"] == "live"
    assert body["status"] == "scheduled"
    assert body["room_path"] == "#/interview/room/" + body["interview_id"]
    assert len(body["interview_id"]) == 32
    app_row = main.one("SELECT interview_method FROM applications WHERE id=?", (aid,))
    assert app_row["interview_method"] == "live"
    mine = client.get("/api/applications/mine", headers=headers(candidate)).json()["items"]
    item = next(i for i in mine if i["application_id"] == aid)
    assert item["live"]["id"] == body["interview_id"]
    assert item["live"]["scheduled_at"] == "2026-12-10T10:00:00+06:00"
    assert main.one("SELECT 1 AS n FROM notifications WHERE user_id=? AND kind='interview_scheduled'", (candidate,))
    detail = client.get(f"/api/company/applications/{aid}", headers=headers(owner)).json()
    assert detail["interview"]["live"]["id"] == body["interview_id"]
    assert detail["interview"]["live"]["is_interviewer"] is True


def test_schedule_requires_time_and_shortlist():
    owner, cid, candidate, jid, aid = _setup()
    assert _schedule(owner, aid, scheduled_at="").status_code == 422
    other = application(job(cid), user())
    assert _schedule(owner, other).status_code == 409  # not shortlisted


def test_reschedule_keeps_the_same_room():
    owner, _cid, _candidate, _jid, aid = _setup()
    first = _room(owner, aid)
    again = _schedule(owner, aid, scheduled_at="2026-12-11T09:00:00+06:00")
    assert again.json()["interview_id"] == first
    assert again.json()["scheduled_at"] == "2026-12-11T09:00:00+06:00"


def test_only_the_two_participants_can_open_the_room():
    owner, cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    as_candidate = client.get(f"/api/live-interviews/{iid}", headers=headers(candidate)).json()
    assert as_candidate["role"] == "CANDIDATE"
    assert as_candidate["consent_required"] is True
    assert "alerts" not in as_candidate and "integrity" not in as_candidate
    assert as_candidate["ice_servers"][0]["urls"]
    as_interviewer = client.get(f"/api/live-interviews/{iid}", headers=headers(owner)).json()
    assert as_interviewer["role"] == "INTERVIEWER"
    assert as_interviewer["alerts"] == []
    for stranger in (user(), user("company")):
        assert client.get(f"/api/live-interviews/{iid}", headers=headers(stranger)).status_code == 404
    other_owner = user("company")
    company(other_owner)
    assert client.get(f"/api/live-interviews/{iid}", headers=headers(other_owner)).status_code == 404
    assert client.get("/api/live-interviews/nope", headers=headers(owner)).status_code == 404


def test_candidate_needs_consent_before_a_ticket():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    response = client.post(f"/api/live-interviews/{iid}/ticket", headers=headers(candidate))
    assert response.status_code == 409 and response.json()["detail"] == "consent_required"
    assert client.post(f"/api/live-interviews/{iid}/consent", headers=headers(owner),
                       json={"accept": True}).status_code == 403
    _consent(candidate, iid)
    assert _ticket(candidate, iid)


def test_ticket_is_bound_to_room_and_expires():
    owner, _cid, _candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    ticket = _ticket(owner, iid)
    assert live_interview.read_ticket(ticket, iid)["role"] == "INTERVIEWER"
    assert live_interview.read_ticket(ticket, "another-room") is None
    assert live_interview.read_ticket(ticket[:-2] + "00", iid) is None
    old = live_interview.make_ticket(iid, owner, "INTERVIEWER", now=time.time() - 3600)
    assert live_interview.read_ticket(old, iid) is None


def test_socket_rejects_a_bad_ticket():
    owner, _cid, _candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket=forged.sig") as ws:
            ws.receive_json()


def test_live_session_relays_signals_transcript_and_alerts():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    _consent(candidate, iid)
    with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(owner, iid)}") as rec:
        joined = rec.receive_json()
        assert joined == {"event": "room:joined", "data": {"role": "INTERVIEWER", "peer_present": False}}
        with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(candidate, iid)}") as cand:
            assert cand.receive_json()["data"] == {"role": "CANDIDATE", "peer_present": True}
            assert rec.receive_json() == {"event": "peer:joined", "data": {"role": "CANDIDATE"}}
            assert main.one("SELECT status FROM live_interviews WHERE id=?", (iid,))["status"] == "live"

            # WebRTC signaling is relayed to the other peer untouched.
            rec.send_json({"event": "signal", "data": {"description": {"type": "offer", "sdp": "v=0"}}})
            assert cand.receive_json() == {"event": "signal",
                                           "data": {"description": {"type": "offer", "sdp": "v=0"}}}

            # Speaker role comes from the ticket, never from the client payload.
            rec.send_json({"event": "transcript:new_entry",
                           "data": {"text": "Tell me about your last project.", "role": "CANDIDATE"}})
            for ws in (rec, cand):
                entry = ws.receive_json()
                assert entry["event"] == "transcript:new_entry"
                assert entry["data"]["role"] == "INTERVIEWER" and entry["data"]["kind"] == "QUESTION"
            cand.send_json({"event": "transcript:new_entry",
                            "data": {"text": "আমি একটি ড্যাশবোর্ড তৈরি করেছি", "language": "bn-BD"}})
            for ws in (rec, cand):
                entry = ws.receive_json()["data"]
                assert entry["role"] == "CANDIDATE" and entry["kind"] == "ANSWER"
                assert entry["language"] == "bn-BD"

            # Proctor alerts reach the interviewer only; the candidate gets nothing.
            cand.send_json({"event": "proctor:alert", "data": {"type": "tab_hidden"}})
            alert = rec.receive_json()
            assert alert["event"] == "proctor:alert"
            assert alert["data"]["type"] == "tab_hidden"
            assert alert["data"]["message"] == "Candidate switched tabs or minimised the window"
            # Cooldown: a repeat inside the window is dropped; below-threshold faces too.
            cand.send_json({"event": "proctor:alert", "data": {"type": "tab_hidden"}})
            cand.send_json({"event": "proctor:alert", "data": {"type": "face_absent", "duration_ms": 500}})
            cand.send_json({"event": "proctor:alert", "data": {"type": "multiple_faces", "duration_ms": 3000}})
            assert rec.receive_json()["data"]["type"] == "multiple_faces"
            # An interviewer cannot inject alerts, unknown types are ignored.
            rec.send_json({"event": "proctor:alert", "data": {"type": "tab_hidden"}})
            cand.send_json({"event": "proctor:alert", "data": {"type": "emotion_sad"}})
            cand.send_json({"event": "ping", "data": {}})
            assert cand.receive_json()["event"] == "pong"

            rec.send_json({"event": "room:end", "data": {}})
            assert rec.receive_json()["event"] == "room:ended"
            assert cand.receive_json()["event"] == "room:ended"

    stored = main.one("SELECT status,integrity_json FROM live_interviews WHERE id=?", (iid,))
    assert stored["status"] == "completed"
    events = main.allr("SELECT type FROM live_interview_proctor_events WHERE interview_id=?", (iid,))
    assert sorted(e["type"] for e in events) == ["multiple_faces", "tab_hidden"]

    report = client.get(f"/api/company/applications/{aid}/live-interview", headers=headers(owner))
    assert report.status_code == 200, report.text
    data = report.json()
    assert [t["kind"] for t in data["transcript"]] == ["QUESTION", "ANSWER"]
    assert data["integrity"]["label"] in ("High trust", "Medium", "Needs review")
    assert data["integrity"]["advisory"] is True
    assert data["integrity"]["counts"] == {"multiple_faces": 1, "tab_hidden": 1}
    # Closed rooms issue no new tickets.
    assert client.post(f"/api/live-interviews/{iid}/ticket", headers=headers(owner)).status_code == 409


def test_interviewer_can_end_over_rest_and_review_alerts():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    assert client.post(f"/api/live-interviews/{iid}/end", headers=headers(candidate)).status_code == 403
    alert = live_interview._save_alert(iid, "multiple_faces", 5000, {})
    ended = client.post(f"/api/live-interviews/{iid}/end", headers=headers(owner))
    assert ended.status_code == 200 and ended.json()["status"] == "completed"
    assert client.post(f"/api/live-interviews/{iid}/end", headers=headers(owner)).json()["status"] == "completed"
    reviewed = client.patch(f"/api/company/applications/{aid}/live-interview/alerts/{alert['id']}",
                            headers=headers(owner), json={"review_status": "dismissed"})
    assert reviewed.status_code == 200
    assert reviewed.json()["integrity"]["event_count"] == 1
    assert reviewed.json()["integrity"]["points"] == 0


def test_switching_method_cancels_a_scheduled_room_but_not_a_live_one():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    zoom = client.post(f"/api/company/applications/{aid}/interview", headers=headers(owner),
                       json={"method": "zoom", "meeting_url": "https://zoom.us/j/1",
                             "scheduled_at": "2026-12-10T10:00:00+06:00"})
    assert zoom.status_code == 200, zoom.text
    assert main.one("SELECT status FROM live_interviews WHERE id=?", (iid,))["status"] == "cancelled"
    assert client.get(f"/api/company/applications/{aid}", headers=headers(owner)).json()["interview"]["live"] is None

    iid2 = _room(owner, aid)
    assert iid2 != iid
    live_interview._mark_live(iid2)
    blocked = client.post(f"/api/company/applications/{aid}/interview", headers=headers(owner),
                          json={"method": "zoom", "meeting_url": "https://zoom.us/j/1",
                                "scheduled_at": "2026-12-10T10:00:00+06:00"})
    assert blocked.status_code == 409 and blocked.json()["detail"] == "live_interview_in_progress"


def test_withdrawn_candidate_cannot_reopen_the_room():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    assert client.post(f"/api/applications/{aid}/withdraw", headers=headers(candidate), json={}).status_code == 200
    assert client.get(f"/api/live-interviews/{iid}", headers=headers(candidate)).status_code == 404
    assert client.get(f"/api/company/applications/{aid}/live-interview", headers=headers(owner)).status_code == 410


def test_export_and_account_deletion_cover_live_interviews():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    live_interview._save_transcript(iid, "CANDIDATE", "My answer", "en-US")
    live_interview._save_alert(iid, "tab_hidden", 0, {})
    export = client.get("/api/me/export", headers=headers(candidate)).json()
    room = next(r for r in export["live_interviews"] if r["id"] == iid)
    assert room["transcript"][0]["text"] == "My answer"
    assert room["proctor_events"][0]["type"] == "tab_hidden"
    assert client.delete("/api/me", headers=headers(candidate)).status_code == 200
    assert main.one("SELECT 1 AS n FROM live_interviews WHERE id=?", (iid,)) is None
    assert main.one("SELECT 1 AS n FROM live_interview_transcripts WHERE interview_id=?", (iid,)) is None
    assert main.one("SELECT 1 AS n FROM live_interview_proctor_events WHERE interview_id=?", (iid,)) is None
    assert main.registry_problems() == []


def test_retention_purges_content_of_finished_rooms():
    owner, _cid, _candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    live_interview._save_transcript(iid, "INTERVIEWER", "Question", "en-US")
    live_interview._finish(iid, owner)
    assert live_interview.purge_expired(now=time.time() + 400 * 86400) >= 1
    assert main.one("SELECT 1 AS n FROM live_interview_transcripts WHERE interview_id=?", (iid,)) is None
    row = main.one("SELECT status,content_purged_at FROM live_interviews WHERE id=?", (iid,))
    assert row["status"] == "completed" and row["content_purged_at"]
