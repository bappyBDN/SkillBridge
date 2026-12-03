"""WS1 regression tests: MFA/email-verification retirement, security fixes
(SEC-02/04/05/10/11/12/14/15/17/19/20/21), browser contract BRW-02, credential
trust label UI-01 and the non-functional fixes (NFR-01/07/08/09/12/14/16/17/19/23)."""
import asyncio
import inspect
import json
import logging
import sqlite3
import threading
import time
import uuid

import pytest
from fastapi import HTTPException

from test_ent_helpers import application, client, company, headers, job, main, user

import engine as E

PASSWORD = "Str0ng-Passw0rd-2026"


def register(role="candidate", consent=True):
    email = "ws1-" + uuid.uuid4().hex[:12] + "@example.com"
    response = client.post("/api/auth/register", json={
        "email": email, "name": "Ws One", "password": PASSWORD, "role": role})
    assert response.status_code == 200, response.text
    uid = main.one("SELECT id FROM users WHERE email=?", (email,))["id"]
    auth = {"Authorization": "Bearer " + response.json()["token"]}
    if consent and role == "candidate":
        assert client.post("/api/consent", json={"lang": "en"}, headers=auth).status_code == 200
    return email, uid, auth


def make_admin(uid):
    main.run("UPDATE user_roles SET role='admin' WHERE user_id=?", (uid,))
    main.run("INSERT INTO admin_staff_roles(user_id,admin_role,updated_by,updated_at) VALUES (?,?,?,?) "
             "ON CONFLICT(user_id) DO UPDATE SET admin_role=excluded.admin_role", (uid, "super_admin", uid, 0))


def walk_keys(value):
    if isinstance(value, dict):
        for key, inner in value.items():
            yield key, inner
            yield from walk_keys(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from walk_keys(inner)


# ------------------------------------------------------------------ A. MFA + email verification retired
def test_mfa_routes_are_clean_404s_and_status_reports_unavailable():
    _email, _uid, auth = register()
    for path in ("enroll", "activate", "verify", "disable"):
        response = client.post("/api/auth/mfa/" + path, json={}, headers=auth)
        assert response.status_code == 404
        assert response.json()["detail"] == "Two-step verification is not available"
    status = client.get("/api/auth/mfa/status", headers=auth).json()
    assert {k: status[k] for k in ("available", "enabled", "required")} == {
        "available": False, "enabled": False, "required": False}


@pytest.mark.parametrize("role", ["admin", "company_owner"])
def test_privileged_roles_get_a_token_directly_at_login(monkeypatch, role):
    email, uid, _auth = register("company")
    # Production behaviour for the sign-in itself (no debug conveniences).
    monkeypatch.setattr(main, "IS_PRODUCTION", True)
    main.run("UPDATE user_roles SET role=? WHERE user_id=?", ("admin" if role == "admin" else "company", uid))
    if role == "admin":
        make_admin(uid)
    else:
        main.run("INSERT INTO companies(id,owner_user_id,name,website,verified,created) VALUES (?,?,?,?,?,?)",
                 ("co-" + uuid.uuid4().hex[:8], uid, "Owner Co", "", 1, time.time()))
    # Even stale MFA columns from before the retirement never trigger a challenge.
    main.run("UPDATE users SET mfa_enabled=1, mfa_secret='JBSWY3DPEHPK3PXP' WHERE id=?", (uid,))
    login = client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert login.status_code == 200, login.text
    body = login.json()
    assert body["token"] and body["email_verified"] is True and "mfa_required" not in body
    auth = {"Authorization": "Bearer " + body["token"]}
    privileged = "/api/admin/privacy" if role == "admin" else "/api/company/jobs"
    assert client.get(privileged, headers=auth).status_code == 200
    main.run("DELETE FROM auth_throttle")


def test_email_verification_is_permanently_off():
    email, uid, auth = register()
    assert main.one("SELECT email_verified FROM users WHERE id=?", (uid,))["email_verified"]
    assert main._email_verification_required() is False
    main.run("UPDATE users SET email_verified=NULL WHERE id=?", (uid,))
    assert main.require_verified_email(dict(main.one("SELECT * FROM users WHERE id=?", (uid,)))) is None
    assert client.post("/api/auth/resend-verification", headers=auth).json()["verified"] is True
    assert client.post("/api/auth/verify-email", json={"token": "x" * 20}).json() == {"ok": True, "verified": True}
    assert main.one("SELECT COUNT(*) AS n FROM email_verifications WHERE user_id=?", (uid,))["n"] == 0
    login = client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).json()
    assert login["email_verified"] is True


# ------------------------------------------------------------------ SEC-02 answer keys never reach candidates
def _finished_attempt(uid):
    aid = uuid.uuid4().hex
    questions = [
        {"id": aid + "-mcq", "assessment_section": "fundamental", "assessment_topic": "DSA",
         "assessment_topic_key": "dsa", "question_type": "MCQ", "options": ["Stack", "Queue"],
         "question_text": "Which data structure is LIFO?", "correct_answer": "Stack",
         "explanation": "EXPLANATION-MARKER", "marks": 1},
        {"id": aid + "-sql", "assessment_section": "fundamental", "assessment_topic": "SQL",
         "assessment_topic_key": "sql", "question_type": "SQL",
         "question_text": "Count the rows.", "reference_answer": "SELECT 424242 AS refmarker",
         "explanation": "EXPLANATION-MARKER", "marks": 1},
        {"id": aid + "-explain", "assessment_section": "cv", "assessment_topic": "Python",
         "assessment_topic_key": "python", "question_type": "Explanation",
         "question_text": "Explain validation.", "correct_answer": "DESCRIPTIVE-KEY-MARKER",
         "reference_answer": "DESCRIPTIVE-KEY-MARKER", "grading_rubric": "RUBRIC-MARKER", "marks": 2},
    ]
    state = {"graphrag": True, "blueprint_id": aid, "selected_questions": questions, "question_index": 0,
             "answers": {aid + "-mcq": "Queue", aid + "-sql": "SELECT 1", aid + "-explain": "My own words"},
             "duration_seconds": 600, "seed": 1, "current": None}
    main.run("INSERT INTO attempts(id,user_id,kind,seed,status,state,started) VALUES (?,?,?,?,?,?,?)",
             (aid, uid, "pre", 1, "active", json.dumps(state), time.time() - 60))
    assert main.finalize(dict(main.one("SELECT * FROM attempts WHERE id=?", (aid,))), state)
    return aid


def test_candidate_result_and_state_never_contain_answer_keys():
    _email, uid, auth = register()
    aid = _finished_attempt(uid)
    forbidden = {"correct_answer", "reference_answer", "ref", "explanation", "grading_rubric",
                 "answer_key", "ai_marks", "ai_confidence", "evaluation"}
    for path in (f"/api/attempts/{aid}/result", "/api/state"):
        response = client.get(path, headers=auth)
        assert response.status_code == 200, response.text
        body = response.json()
        keys = {key for key, _value in walk_keys(body)}
        assert not (keys & forbidden), (path, keys & forbidden)
        text = response.text
        for marker in ("EXPLANATION-MARKER", "refmarker", "DESCRIPTIVE-KEY-MARKER", "RUBRIC-MARKER"):
            assert marker not in text, (path, marker)
        # "answer" only ever appears as the candidate's own response.
        for key, value in walk_keys(body):
            if key == "answer":
                assert value in ("Queue", "SELECT 1", "My own words"), value
    result = client.get(f"/api/attempts/{aid}/result", headers=auth).json()
    mcq = next(q for q in result["question_results"] if q["question_id"].endswith("-mcq"))
    assert mcq["answer"] == "Queue" and mcq["review_status"] == "incorrect"
    assert "Stack" not in json.dumps(result["question_results"])


# ------------------------------------------------------------------ SEC-05 fail closed
def test_tokens_are_echoed_only_in_explicit_development(monkeypatch):
    monkeypatch.delenv("DEBUG_TOKENS", raising=False)
    monkeypatch.setattr(main, "EXPLICIT_DEVELOPMENT", False)
    email = "ws1-closed-" + uuid.uuid4().hex[:8] + "@example.com"
    reg = client.post("/api/auth/register", json={"email": email, "name": "Closed", "password": PASSWORD})
    assert reg.status_code == 200 and "token" not in reg.json()
    forgot = client.post("/api/auth/forgot-password", json={"email": email})
    assert forgot.status_code == 200 and "reset_token" not in forgot.json()
    monkeypatch.setattr(main, "UNLIMITED_EXAM_EMAILS", {email})
    assert main._unlimited_exam_emails() == set()

    monkeypatch.setenv("DEBUG_TOKENS", "true")
    assert main.debug_tokens_enabled() is True
    monkeypatch.setattr(main, "IS_PRODUCTION", True)
    assert main.debug_tokens_enabled() is False
    monkeypatch.setattr(main, "IS_PRODUCTION", False)
    monkeypatch.delenv("DEBUG_TOKENS")
    monkeypatch.setattr(main, "EXPLICIT_DEVELOPMENT", True)
    assert main.debug_tokens_enabled() is True
    assert main._unlimited_exam_emails() == {email}
    main.run("DELETE FROM auth_throttle")


# ------------------------------------------------------------------ SEC-10 CV throttle, SEC-12 generic errors
def test_cv_extraction_is_throttled_per_user(monkeypatch):
    monkeypatch.setattr(main, "CV_EXTRACT_LIMIT", 2)
    _email, _uid, auth = register()
    cv = "Python developer with SQL, pandas and dashboards experience. " * 3
    for _ in range(2):
        assert client.post("/api/cv", data={"text": cv}, headers=auth).status_code == 200
    blocked = client.post("/api/cv", data={"text": cv}, headers=auth)
    assert blocked.status_code == 429
    assert "try again" in blocked.json()["detail"].lower() and blocked.headers.get("retry-after")
    _other_email, _other, other_auth = register()
    assert client.post("/api/cv", data={"text": cv}, headers=other_auth).status_code == 200


def test_cv_ai_failure_detail_is_never_returned(monkeypatch):
    import ai_providers
    _email, _uid, auth = register()

    def fail_extract(*args, **kwargs):
        raise ai_providers.AIExtractionError("groq returned HTTP 401; set GROQ_API_KEY")

    monkeypatch.setattr(ai_providers, "extract_cv_profile", fail_extract)
    response = client.post("/api/cv/profile-extract", headers=auth, files={
        "file": ("cv.txt", b"Rafi Ahmed\nSkills\nPython, SQL, React\nBuilt dashboards.", "text/plain")})
    assert response.status_code == 200, response.text
    assert response.json()["extraction"]["ai_error"] == main.CV_AI_UNAVAILABLE
    for leak in ("401", "GROQ_API_KEY", "groq"):
        assert leak not in response.text


# ------------------------------------------------------------------ SEC-11 withdrawn applications
def test_withdrawn_application_hides_candidate_data_from_the_company():
    import cv_store
    owner = user("company")
    cid = company(owner)
    candidate = user()
    cv_store.save_document(candidate, "cv.txt", b"Candidate CV with Python and SQL experience " * 3,
                           text="Candidate CV with Python and SQL experience")
    aid = application(job(cid), candidate, status="in_review", shared=True)
    assert client.get(f"/api/company/applications/{aid}/cv", headers=headers(owner)).status_code == 200
    main.run("UPDATE applications SET status='withdrawn' WHERE id=?", (aid,))
    assert client.get(f"/api/company/applications/{aid}/cv", headers=headers(owner)).status_code == 403
    detail = client.get(f"/api/company/applications/{aid}", headers=headers(owner)).json()
    assert detail["candidate_data_available"] is False and detail["candidate_cv"]["available"] is False
    assert detail["passport"] is None and detail["assessment_history"] == [] and detail["status"] == "withdrawn"
    items = client.get("/api/company/applications", headers=headers(owner)).json()["items"]
    item = next(i for i in items if i["application_id"] == aid)
    assert item["latest_assessment"] is None and item["candidate_data_available"] is False


# ------------------------------------------------------------------ SEC-14 lost-update protection
def test_exam_state_compare_and_swap_keeps_both_answers():
    _email, uid, _auth = register()
    aid = uuid.uuid4().hex[:12]
    state = {"graphrag": True, "answers": {}, "current": "q1", "selected_questions": []}
    main.run("INSERT INTO attempts(id,user_id,kind,seed,status,state,started) VALUES (?,?,?,?,?,?,?)",
             (aid, uid, "pre", 1, "active", json.dumps(state), time.time()))
    stale = main.get_att(aid, uid)
    # A concurrent request saves another answer first.
    other = json.loads(stale["state"]); other["answers"]["q0"] = "first"
    main.save(aid, other, expected_state=stale["state"])
    with pytest.raises(main.AttemptStateConflict):
        mine = json.loads(stale["state"]); mine["answers"]["q1"] = "second"
        main.save(aid, mine, expected_state=stale["state"])
    saved, _ = main.update_attempt_state(stale, uid, lambda st: st["answers"].__setitem__("q1", "second"))
    final = json.loads(main.one("SELECT state FROM attempts WHERE id=?", (aid,))["state"])
    assert final["answers"] == {"q0": "first", "q1": "second"} and final["state_version"] == 2
    main.run("UPDATE attempts SET status='done' WHERE id=?", (aid,))
    with pytest.raises(HTTPException) as exc:
        main.save(aid, final, expected_state=json.dumps(final))
    assert exc.value.detail == "attempt_not_active"


# ------------------------------------------------------------------ SEC-15 single-use reset tokens
def test_reset_token_is_consumed_once():
    email, _uid, _auth = register()
    token = client.post("/api/auth/forgot-password", json={"email": email}).json()["reset_token"]
    first = client.post("/api/auth/reset-password", json={"token": token, "password": "N3w-Passw0rd-2026"})
    assert first.status_code == 200, first.text
    second = client.post("/api/auth/reset-password", json={"token": token, "password": "Other-Passw0rd-2026"})
    assert second.status_code == 400
    assert client.post("/api/auth/login", json={"email": email, "password": "N3w-Passw0rd-2026"}).status_code == 200
    main.run("DELETE FROM auth_throttle")


# ------------------------------------------------------------------ SEC-17 targeted lockout
def test_lockout_from_another_ip_does_not_lock_the_owner_out():
    email, _uid, _auth = register()
    for _ in range(8):  # an attacker's failures from a different network
        main.throttle_fail(f"login:email-ip:{main.email_fingerprint(email)}:203.0.113.66")
        main.throttle_fail("login:ip:203.0.113.66")
    assert client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).status_code == 200
    main.run("DELETE FROM auth_throttle")


# ------------------------------------------------------------------ SEC-19 pinned outbound connections
def test_scraper_connects_only_to_the_validated_address(monkeypatch):
    import question_scraper as QS
    answers = {"host": "93.184.216.34"}
    monkeypatch.setattr(QS.socket, "getaddrinfo",
                        lambda host, *a, **k: [(None, None, None, None, (answers["host"], 0))])
    backend = QS._PinnedNetworkBackend()
    calls = []
    monkeypatch.setattr(backend._inner, "connect_tcp", lambda host, port, **kw: calls.append((host, port)) or "stream")
    assert backend.connect_tcp("public.example", 443) == "stream"
    assert calls == [("93.184.216.34", 443)]
    answers["host"] = "10.0.0.5"  # DNS rebinding after the first check
    with pytest.raises(ValueError, match="private or reserved"):
        backend.connect_tcp("public.example", 443)
    assert len(calls) == 1
    captured = {}
    real = QS.httpx.Client

    def factory(*args, **kwargs):
        captured.update(kwargs)
        raise RuntimeError("stop")
    monkeypatch.setattr(QS.httpx, "Client", factory)
    with pytest.raises(RuntimeError):
        QS._fetch("http://public.example/")
    assert captured["trust_env"] is False and captured["transport"]._pool._network_backend.__class__ is QS._PinnedNetworkBackend
    monkeypatch.setattr(QS.httpx, "Client", real)


# ------------------------------------------------------------------ SEC-20 no raw emails in logs
def test_mail_logs_use_fingerprints(monkeypatch, caplog):
    monkeypatch.delenv("SMTP_HOST", raising=False)
    caplog.set_level(logging.WARNING)
    assert main._send_email("person.private@example.com", "Hi", "Body") is False
    assert "person.private@example.com" not in caplog.text
    assert main.email_fingerprint("person.private@example.com") in caplog.text


# ------------------------------------------------------------------ SEC-21 engine owns serializer + MCQ check
def test_engine_bank_serializer_and_mcq_check():
    item = {"id": "q", "question_type": "MCQ", "question_text": "Pick", "options": ["a", "b"],
            "correct_answer": "a", "reference_answer": "x", "explanation": "e", "answer": "a", "ref": "r"}
    public = E.public_bank_question(item, 0, 1)
    assert public["prompt"] == "Pick" and public["options"] == ["a", "b"] and public["total"] == 1
    assert not {"correct_answer", "reference_answer", "explanation", "answer", "ref"} & set(public)
    assert E.mcq_is_correct(" A ", "a") and not E.mcq_is_correct("", "") and not E.mcq_is_correct("b", "a")


# ------------------------------------------------------------------ BRW-02 unverified screen surface
def _proctored_attempt(uid, surface):
    aid = uuid.uuid4().hex[:12]
    sid = "s" * 32
    state = {"graphrag": True, "answers": {}, "current": None, "selected_questions": [],
             "proctoring": {"mode": "proctored", "session_started_at": 0}}
    main.run("INSERT INTO attempts(id,user_id,kind,seed,status,state,started,session_id) VALUES (?,?,?,?,?,?,?,?)",
             (aid, uid, "pre", 1, "active", json.dumps(state), time.time(), sid))
    now = time.time()
    for offset, kind, meta in ((0, "fullscreen_enter", {}), (1, "camera_started", {}),
                               (2, "microphone_started", {}), (3, "screen_share_started", {"surface": surface})):
        main.run("INSERT INTO events(attempt_id,type,ts,metadata) VALUES (?,?,?,?)",
                 (aid, kind, now + offset, json.dumps(meta)))
    return aid, sid


@pytest.mark.parametrize("surface,allowed", [("monitor", True), ("unverified", True), ("unknown", True),
                                             ("window", False), ("browser", False)])
def test_entire_screen_check_accepts_unverified_surfaces(surface, allowed):
    _email, uid, _auth = register()
    aid, sid = _proctored_attempt(uid, surface)
    if allowed:
        main.require_screen_share(aid, sid)
    else:
        with pytest.raises(HTTPException) as exc:
            main.require_screen_share(aid, sid)
        assert exc.value.detail == "entire_screen_required"


def test_unverified_surface_records_an_advisory_event_only():
    _email, uid, auth = register()
    aid, sid = _proctored_attempt(uid, "unverified")
    response = client.post(f"/api/attempts/{aid}/event", headers=auth, json={
        "type": "screen_share_started", "session_id": sid, "seq": 1, "metadata": {"surface": "unverified"}})
    assert response.status_code == 200, response.text
    row = main.one("SELECT metadata FROM events WHERE attempt_id=? AND type='screen_surface_unverified'", (aid,))
    assert row and json.loads(row["metadata"])["advisory"] is True
    # Advisory: no trust points, so it can never lower the label by itself.
    events = [{"type": "screen_surface_unverified", "server_ts": 1}]
    assert E.trust_label(events, [], exam_seconds=1800)["points"] == 0


# ------------------------------------------------------------------ UI-01 credential trust label
def test_honesty_trust_label_reuses_trust_thresholds():
    assert E.honesty_trust_label(100) == "High"
    assert E.honesty_trust_label(E.honesty_score(2.9)) == "High"
    assert E.honesty_trust_label(E.honesty_score(3)) == "Medium"
    assert E.honesty_trust_label(E.honesty_score(7)) == "Needs review"
    assert E.honesty_trust_label(95, ["identity"]) == "Needs review"
    legacy = {"honesty": {"score": 50, "status": "approved"}}
    assert main.with_honesty_trust_label(legacy)["honesty"]["trust_label"] == "Medium"
    assert "trust_label" not in legacy["honesty"]  # the stored payload is untouched


def test_review_state_honesty_carries_trust_label():
    _email, uid, _auth = register()
    aid = _finished_attempt(uid)
    import assessment_workflow as workflow
    honesty = workflow.review_state(aid)["honesty"]
    assert honesty["trust_label"] in ("High", "Medium", "Needs review") and "score" in honesty


# ------------------------------------------------------------------ NFR-01 / NFR-22 / NFR-12
def test_health_is_async_cheap_and_reveals_no_configuration():
    assert inspect.iscoroutinefunction(main.health) and inspect.iscoroutinefunction(main.ready)
    body = client.get("/api/health").json()
    assert body == {"ok": True, "version": "r0"}


def test_request_id_header_and_audit_context():
    response = client.get("/api/health")
    assert len(response.headers["x-request-id"]) >= 8
    incoming = "req-" + uuid.uuid4().hex
    assert client.get("/api/health", headers={"X-Request-ID": incoming}).headers["x-request-id"] == incoming
    assert client.get("/api/health", headers={"X-Request-ID": "bad id\n"}).headers["x-request-id"] != "bad id\n"
    email, uid, _auth = register()
    client.post("/api/auth/login", json={"email": email, "password": PASSWORD}, headers={"X-Request-ID": incoming})
    row = main.one("SELECT ip,request_id FROM audit WHERE actor=? AND action='login' ORDER BY id DESC LIMIT 1", (uid,))
    assert row["request_id"] == incoming and row["ip"]


def test_json_log_formatter_is_single_line():
    record = logging.LogRecord("skillbridge.x", logging.INFO, __file__, 1, "hello\nworld", None, None)
    line = main._JsonLineFormatter().format(record)
    assert "\n" not in line and json.loads(line)["message"] == "hello\nworld"


# ------------------------------------------------------------------ NFR-08 current_user
def test_current_user_single_query_still_enforces_revocation_and_suspension():
    _email, uid, auth = register()
    assert client.get("/api/auth/sessions", headers=auth).status_code == 200
    main.run("INSERT INTO admin_user_status(user_id,status,reason,changed_by,changed_at) VALUES (?,?,?,?,?) "
             "ON CONFLICT(user_id) DO UPDATE SET status=excluded.status", (uid, "suspended", "test", uid, time.time()))
    assert client.get("/api/auth/sessions", headers=auth).status_code == 403
    main.run("DELETE FROM admin_user_status WHERE user_id=?", (uid,))
    payload = main.current_user(auth["Authorization"])
    assert payload["id"] == uid and not any(k.startswith("sbsess_") for k in payload)
    main.revoke_all_sessions(uid)
    assert client.get("/api/auth/sessions", headers=auth).status_code == 401


# ------------------------------------------------------------------ NFR-14 retention purge
def test_retention_purge_respects_ttls_and_keeps_recent_audit(monkeypatch):
    monkeypatch.setenv("AUDIT_RETENTION_DAYS", "1")  # clamped to one year
    now = time.time()
    old, recent = now - 400 * 86400, now - 200 * 86400
    marker = "ws1-" + uuid.uuid4().hex[:8]
    main.run("INSERT INTO audit(ts,actor,action,target) VALUES (?,?,?,?)", (old, None, marker + "-old", ""))
    main.run("INSERT INTO audit(ts,actor,action,target) VALUES (?,?,?,?)", (recent, None, marker + "-recent", ""))
    main.run("INSERT INTO events(attempt_id,type,ts) VALUES (?,?,?)", (marker, "blur", now - 181 * 86400))
    main.run("INSERT INTO events(attempt_id,type,ts) VALUES (?,?,?)", (marker, "focus", now - 10 * 86400))
    main.run("INSERT INTO auth_sessions(id,user_id,created,last_seen,expires,revoked) VALUES (?,?,?,?,?,0)",
             (marker, 0, old, old, now - 2 * 86400))
    main.run("INSERT INTO notifications(id,user_id,kind,title,created) VALUES (?,?,?,?,?)",
             (marker, 0, "k", "t", old))
    purged = main.purge_retention_once(now)
    assert all(n is not None for n in purged.values()), purged
    actions = {r["action"] for r in main.allr("SELECT action FROM audit WHERE action LIKE ?", (marker + "%",))}
    assert actions == {marker + "-recent"}
    assert [r["type"] for r in main.allr("SELECT type FROM events WHERE attempt_id=?", (marker,))] == ["focus"]
    assert main.one("SELECT 1 AS x FROM auth_sessions WHERE id=?", (marker,)) is None
    assert main.one("SELECT 1 AS x FROM notifications WHERE id=?", (marker,)) is None


# ------------------------------------------------------------------ NFR-16 atomic throttle counter
def test_throttle_counter_is_atomic_under_concurrency():
    key = "ws1-race-" + uuid.uuid4().hex
    errors = []

    def hit():
        try:
            for _ in range(5):
                main.throttle_fail(key)
        except Exception as exc:  # pragma: no cover - surfaced below
            errors.append(exc)
    threads = [threading.Thread(target=hit) for _ in range(4)]
    for t in threads: t.start()
    for t in threads: t.join()
    assert not errors
    row = main.one("SELECT failures,locked_until FROM auth_throttle WHERE key=?", (key,))
    assert row["failures"] == 20 and row["locked_until"] > time.time()
    main.throttle_reset(key)


# ------------------------------------------------------------------ NFR-17 audit inside the transaction
def test_audit_with_conn_rolls_back_with_the_business_change():
    marker = "ws1-tx-" + uuid.uuid4().hex[:8]
    with pytest.raises(RuntimeError):
        with main.transaction() as conn:
            main.audit(None, marker, "x", conn=conn)
            raise RuntimeError("business failure")
    assert main.one("SELECT 1 AS x FROM audit WHERE action=?", (marker,)) is None
    with main.transaction() as conn:
        main.audit(None, marker, "x", conn=conn)
    assert main.one("SELECT 1 AS x FROM audit WHERE action=?", (marker,)) is not None


# ------------------------------------------------------------------ NFR-23 SQLite pragmas
def test_sqlite_runs_in_wal_mode_with_busy_timeout():
    if main.DATABASE_URL:
        pytest.skip("SQLite only")
    conn = main.db()
    try:
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert conn.execute("PRAGMA busy_timeout").fetchone()[0] == main.SQLITE_BUSY_TIMEOUT_MS
    finally:
        conn.close()


# ------------------------------------------------------------------ NFR-09 MCP
def test_mcp_is_stateless_and_rate_limit_is_shared(monkeypatch):
    mcp_server = pytest.importorskip("mcp_server")
    import mcp_tools
    assert mcp_server.mcp.settings.stateless_http is True
    monkeypatch.setenv("MCP_RATE_LIMIT_PER_MINUTE", "2")
    key = "ws1-" + uuid.uuid4().hex
    mcp_tools._check_rate(key)
    mcp_tools._check_rate(key)
    with pytest.raises(ValueError, match="rate_limited"):
        mcp_tools._check_rate(key)
    assert main.one("SELECT count FROM rate_limits WHERE key=?", ("mcp:" + key,))["count"] == 3


# ------------------------------------------------------------------ NFR-19 single-container headers
def test_single_container_security_headers():
    from starlette.applications import Starlette
    from starlette.responses import PlainTextResponse
    from starlette.routing import Route
    from starlette.testclient import TestClient as StarletteClient
    import serve

    inner = Starlette(routes=[Route("/", lambda request: PlainTextResponse("ok")),
                              Route("/agent-console.html", lambda request: PlainTextResponse("ok"))])
    tiny = StarletteClient(serve.SecurityHeadersMiddleware(inner))
    response = tiny.get("/")
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert response.headers["strict-transport-security"].startswith("max-age=")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    policy = response.headers["permissions-policy"]
    for feature in ("camera=(self)", "microphone=(self)", "display-capture=(self)", "fullscreen=(self)"):
        assert feature in policy
    assert "'unsafe-inline'" in tiny.get("/agent-console.html").headers["content-security-policy"]


# ------------------------------------------------------------------ NFR-07 pagination
def test_company_jobs_are_paginated_with_details_joined():
    owner = user("company")
    cid = company(owner)
    ids = [job(cid, title=f"Job {i}") for i in range(3)]
    main.run("INSERT INTO job_details(job_id,details_json,revision,updated) VALUES (?,?,?,?)",
             (ids[0], json.dumps({"team": "Data"}), 3, time.time()))
    page = client.get("/api/company/jobs?limit=2", headers=headers(owner)).json()
    assert len(page["items"]) == 2 and page["total"] == 3 and page["limit"] == 2
    everything = client.get("/api/company/jobs", headers=headers(owner)).json()["items"]
    first = next(item for item in everything if item["id"] == ids[0])
    assert first["details"] == {"team": "Data"} and first["revision"] == 3
    assert next(item for item in everything if item["id"] == ids[1])["revision"] == 1
