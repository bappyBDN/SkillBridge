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
        assert joined["event"] == "room:joined"
        assert joined["data"]["role"] == "INTERVIEWER" and joined["data"]["peer_present"] is False
        assert joined["data"]["started_at"] is None
        assert abs(joined["data"]["server_time"] - time.time()) < 5
        with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(candidate, iid)}") as cand:
            cand_joined = cand.receive_json()["data"]
            assert cand_joined["role"] == "CANDIDATE" and cand_joined["peer_present"] is True
            started_at = cand_joined["started_at"]
            assert started_at and abs(started_at - time.time()) < 5
            # The first participant learns the shared start time too (call clock + offsets).
            assert rec.receive_json() == {"event": "peer:joined",
                                          "data": {"role": "CANDIDATE", "started_at": started_at}}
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
            assert alert["data"]["message"] == "Candidate left the interview tab (switched tabs or minimised the browser)"
            # Camera cooldown: a repeat inside the window is dropped; below-threshold faces too.
            cand.send_json({"event": "proctor:alert", "data": {"type": "face_absent", "duration_ms": 500}})
            cand.send_json({"event": "proctor:alert", "data": {"type": "multiple_faces", "duration_ms": 3000}})
            assert rec.receive_json()["data"]["type"] == "multiple_faces"
            cand.send_json({"event": "proctor:alert", "data": {"type": "multiple_faces", "duration_ms": 3000}})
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
    alert, _new = live_interview._save_alert(iid, "multiple_faces", 5000, {})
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
    live_interview._save_alert(iid, "tab_hidden", 0, {})[0]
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


def test_events_are_dated_when_they_happened_not_when_they_arrived():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    _consent(candidate, iid)
    with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(owner, iid)}") as rec:
        rec.receive_json()
        with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(candidate, iid)}") as cand:
            cand.receive_json()
            rec.receive_json()
            # A line queued for 20 s during a reconnect keeps the time it was spoken.
            before = time.time()
            cand.send_json({"event": "transcript:new_entry",
                            "data": {"text": "I built it in React.", "ago_ms": 20000}})
            entry = rec.receive_json()["data"]
            cand.receive_json()
            assert before - 21 < entry["created_at"] < before - 19
            # A face_absent that fired after 6 s is dated at the start of the 6 s.
            before = time.time()
            cand.send_json({"event": "proctor:alert",
                            "data": {"type": "face_absent", "duration_ms": 6000, "ago_ms": 1000}})
            alert = rec.receive_json()["data"]
            assert before - 7.5 < alert["created_at"] < before - 6.5
            # Absurd delays are clamped to 30 minutes, negative ones to zero.
            cand.send_json({"event": "transcript:new_entry", "data": {"text": "x", "ago_ms": -5000}})
            assert rec.receive_json()["data"]["created_at"] <= time.time()
            cand.receive_json()


def test_resent_lines_and_alerts_are_stored_once():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    _consent(candidate, iid)
    line_id, alert_id = "a" * 32, "b" * 32
    with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(owner, iid)}") as rec:
        rec.receive_json()
        with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(candidate, iid)}") as cand:
            cand.receive_json()
            rec.receive_json()
            for _ in range(2):
                cand.send_json({"event": "transcript:new_entry", "data": {"id": line_id, "text": "Hello"}})
                assert cand.receive_json()["data"]["id"] == line_id  # echo = acknowledgement
                assert rec.receive_json()["data"]["id"] == line_id
            cand.send_json({"event": "proctor:alert", "data": {"id": alert_id, "type": "tab_hidden"}})
            assert cand.receive_json() == {"event": "proctor:ack", "data": {"id": alert_id}}
            assert rec.receive_json()["data"]["id"] == alert_id
            cand.send_json({"event": "proctor:alert", "data": {"id": alert_id, "type": "tab_hidden"}})
            assert cand.receive_json() == {"event": "proctor:ack", "data": {"id": alert_id}}
            # The interviewer is not notified twice.
            cand.send_json({"event": "ping", "data": {}})
            assert cand.receive_json()["event"] == "pong"
    assert main.one("SELECT COUNT(*) AS n FROM live_interview_transcripts WHERE interview_id=?", (iid,))["n"] == 1
    assert main.one("SELECT COUNT(*) AS n FROM live_interview_proctor_events WHERE interview_id=?", (iid,))["n"] == 1


def test_every_tab_switch_and_return_is_recorded_with_its_duration():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    _consent(candidate, iid)
    with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(owner, iid)}") as rec:
        rec.receive_json()
        with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(candidate, iid)}") as cand:
            cand.receive_json()
            rec.receive_json()
            for n in range(2):  # two quick switches: neither is lost to a cooldown
                leave_id, back_id = f"{n}" * 32, f"{n + 5}" * 32
                cand.send_json({"event": "proctor:alert",
                                "data": {"id": leave_id, "type": "tab_hidden", "ago_ms": 8000}})
                cand.receive_json()
                left = rec.receive_json()["data"]
                assert left["type"] == "tab_hidden" and left["severity"] == "low"
                cand.send_json({"event": "proctor:alert",
                                "data": {"id": back_id, "type": "tab_visible", "start_id": leave_id,
                                         "duration_ms": 8000}})
                cand.receive_json()
                back = rec.receive_json()
                assert back["event"] == "proctor:alert"
                assert back["data"]["type"] == "tab_visible" and back["data"]["severity"] == "info"
                assert back["data"]["message"] == "Candidate returned to the interview tab after 8 s away"
                update = rec.receive_json()
                assert update["event"] == "proctor:update" and update["data"]["id"] == leave_id
                assert 7000 < update["data"]["duration_ms"] < 9500
                assert update["data"]["detail"]["returned_at"] == back["data"]["created_at"]
            # A return cannot close an event of another kind or another room.
            cand.send_json({"event": "proctor:alert",
                            "data": {"type": "window_blur_end", "start_id": "0" * 32, "duration_ms": 1000}})
            assert rec.receive_json()["data"]["type"] == "window_blur_end"
            cand.send_json({"event": "ping", "data": {}})
            cand.receive_json()
    report = client.get(f"/api/company/applications/{aid}/live-interview", headers=headers(owner)).json()
    types = [a["type"] for a in report["alerts"]]
    assert types.count("tab_hidden") == 2 and types.count("tab_visible") == 2
    # Returns are context, not observations: they do not add to the count or the label.
    assert report["integrity"]["event_count"] == 2
    assert report["integrity"]["counts"] == {"tab_hidden": 2}


WEBM = b"\x1aE\xdf\xa3" + b"\x00" * 64


def _speech(uid, iid, clip_id, **form):
    data = {"id": clip_id, "language": "en-US", "ago_ms": "0", "duration_ms": "2000", **form}
    files = {"audio": ("clip.webm", WEBM, "audio/webm")} if form.pop("_audio", True) else None
    return client.post(f"/api/live-interviews/{iid}/speech", headers=headers(uid), data=data, files=files)


def test_speech_clips_are_transcribed_by_whisper_on_the_server(monkeypatch):
    import ai_interview
    calls = []

    def fake_transcribe(audio, filename, content_type, language, audio_ms=0, purpose=""):
        calls.append((len(audio), content_type, language, purpose))
        return "I led the payments migration."

    monkeypatch.setattr(ai_interview, "_transcribe", fake_transcribe)
    monkeypatch.setattr(live_interview, "server_transcription", lambda: True)
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    info = client.get(f"/api/live-interviews/{iid}", headers=headers(owner)).json()
    assert info["transcription"] == "server"
    # The candidate must consent first.
    assert _speech(candidate, iid, "c" * 32).status_code == 409
    _consent(candidate, iid)
    with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(owner, iid)}") as rec:
        rec.receive_json()
        before = time.time()
        response = _speech(candidate, iid, "c" * 32, ago_ms="5000", browser_text="i let the payment migration")
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["source"] == "whisper"
        entry = body["entry"]
        assert entry["text"] == "I led the payments migration."
        assert entry["role"] == "CANDIDATE" and entry["kind"] == "ANSWER" and entry["source"] == "whisper"
        assert before - 6 < entry["created_at"] < before - 4  # dated when spoken
        # Broadcast live to the interviewer.
        assert rec.receive_json() == {"event": "transcript:new_entry", "data": entry}
    assert calls == [(len(WEBM), "audio/webm", "en-US", "live_interview_stt")]
    # A retry of the same clip is not transcribed (or billed) twice.
    again = _speech(candidate, iid, "c" * 32)
    assert again.json()["entry"]["id"] == "c" * 32 and len(calls) == 1
    report = client.get(f"/api/company/applications/{aid}/live-interview", headers=headers(owner)).json()
    assert [t["source"] for t in report["transcript"]] == ["whisper"]


def test_speech_falls_back_to_browser_text_and_drops_whisper_phantoms(monkeypatch):
    import ai_interview
    replies = iter(["", "Thank you.", "Thank you."])
    monkeypatch.setattr(ai_interview, "_transcribe", lambda *a, **k: next(replies))
    monkeypatch.setattr(live_interview, "server_transcription", lambda: True)
    owner, _cid, _candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    # Whisper failed: the browser caption is stored instead.
    first = _speech(owner, iid, "1" * 32, browser_text="Tell me about yourself").json()
    assert first["source"] == "browser" and first["entry"]["text"] == "Tell me about yourself"
    assert first["entry"]["kind"] == "QUESTION"
    # "Thank you." on a silent clip is a Whisper phantom: nothing is stored.
    assert _speech(owner, iid, "2" * 32).json() == {"entry": None, "source": ""}
    # ...unless the browser heard it too.
    assert _speech(owner, iid, "3" * 32, browser_text="thank you").json()["entry"]["text"] == "Thank you."


def test_speech_rejects_non_audio_and_strangers(monkeypatch):
    monkeypatch.setattr(live_interview, "server_transcription", lambda: True)
    owner, _cid, _candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    stranger = user()
    assert _speech(stranger, iid, "4" * 32).status_code == 404
    bad = client.post(f"/api/live-interviews/{iid}/speech", headers=headers(owner),
                      data={"id": "5" * 32}, files={"audio": ("x.webm", b"not audio", "audio/webm")})
    assert bad.status_code == 415
    assert client.post(f"/api/live-interviews/{iid}/speech", headers=headers(owner),
                       data={"id": "nope"}).status_code == 422


def test_old_consent_must_be_given_again_for_server_transcription():
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    main.run("UPDATE live_interviews SET candidate_consent_at=?,consent_version='live-interview-v1' WHERE id=?",
             (time.time(), iid))
    assert client.get(f"/api/live-interviews/{iid}", headers=headers(candidate)).json()["consent_required"] is True
    assert client.post(f"/api/live-interviews/{iid}/ticket", headers=headers(candidate)).status_code == 409
    _consent(candidate, iid)
    assert client.get(f"/api/live-interviews/{iid}", headers=headers(candidate)).json()["consent_required"] is False


# --------------------------------------------------------------------------- IS-16: interviewer-only transcription
def test_only_the_interviewer_controls_room_transcription(monkeypatch):
    import ai_interview
    monkeypatch.setattr(ai_interview, "_transcribe", lambda *a, **k: "")
    monkeypatch.setattr(live_interview, "server_transcription", lambda: True)
    owner, _cid, candidate, _jid, aid = _setup()
    iid = _room(owner, aid)
    _consent(candidate, iid)
    assert client.get(f"/api/live-interviews/{iid}", headers=headers(candidate)).json()["transcription_enabled"] is True
    # The candidate can neither switch it off over REST...
    assert client.post(f"/api/live-interviews/{iid}/transcription", headers=headers(candidate),
                       json={"enabled": False}).status_code == 403
    with client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(owner, iid)}") as rec, \
            client.websocket_connect(f"/api/live-interviews/{iid}/ws?ticket={_ticket(candidate, iid)}") as cand:
        assert rec.receive_json()["data"]["transcription_enabled"] is True
        joined = cand.receive_json()
        assert joined["event"] == "room:joined" and joined["data"]["transcription_enabled"] is True
        rec.receive_json()  # peer:joined
        # ...nor over the socket: the message is ignored.
        cand.send_json({"event": "transcript:control", "data": {"enabled": False}})
        cand.send_json({"event": "ping", "data": {}})
        assert cand.receive_json()["event"] == "pong"
        assert live_interview._room_transcription_on(iid) is True
        # The interviewer pauses it for both participants.
        rec.send_json({"event": "transcript:control", "data": {"enabled": False}})
        assert rec.receive_json() == {"event": "transcript:control", "data": {"enabled": False}}
        assert cand.receive_json() == {"event": "transcript:control", "data": {"enabled": False}}
        # While paused nothing is stored, from the socket or from speech clips.
        cand.send_json({"event": "transcript:new_entry", "data": {"text": "hello", "id": "d" * 32}})
        assert _speech(candidate, iid, "e" * 32, browser_text="hello").json()["entry"] is None
        cand.send_json({"event": "ping", "data": {}})
        assert cand.receive_json()["event"] == "pong"
    assert client.get(f"/api/live-interviews/{iid}", headers=headers(owner)).json()["transcript"] == []
    resumed = client.post(f"/api/live-interviews/{iid}/transcription", headers=headers(owner), json={"enabled": True})
    assert resumed.status_code == 200 and resumed.json() == {"transcription_enabled": True}


# --------------------------------------------------------------------------- IS-17: Bangla transcript text
BN = "আমি একজন ডেভেলপার"  # "I am a developer"


def test_bangla_whisper_text_is_normalised_to_nfc():
    import unicodedata
    decomposed = unicodedata.normalize("NFD", "কো")  # KO: vowel sign stored as two marks
    text, source = live_interview._speech_text(decomposed, "", "bn-BD")
    assert source == "whisper" and text == "কো" and len(text) == 2


@pytest.mark.parametrize("broken", [
    "আমি ��",            # broken UTF-8 from a split token
    "োআমি",                     # vowel sign with no letter before it
    "मैं डेवलपर",  # Devanagari for a Bangla speaker
])
def test_broken_bangla_whisper_text_falls_back_to_the_browser_caption(broken):
    assert live_interview._speech_text(broken, BN, "bn-BD") == (BN, "browser")


def test_broken_bangla_without_caption_is_repaired_not_stored_broken():
    text, source = live_interview._speech_text("োআমি �", "", "bn-BD")
    assert (text, source) == ("আমি", "whisper")
    assert live_interview._speech_text("Café naı̈ve", "", "en-US")[1] == "whisper"
