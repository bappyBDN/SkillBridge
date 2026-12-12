"""WS2: context-aware AI interview, latency budget, company questions, review
provenance and the security findings (SEC-03/06/07/08/09/11/13/22, NFR-10/11/15,
BRW-01/19).

Every LLM, STT and TTS call is stubbed; nothing leaves the process.
"""
import base64
import json
import struct
import threading
import time

from test_ent_helpers import client, headers, main, user
import ai_interview
import ai_routing
from test_ai_interview import (PLAN_TOTAL, SECTIONS, _answer, _company_setup, _consent,
                               _create_invite, _fake_llm, _jpeg, _mark_all, _precheck,
                               _proctor_event, _start, _submitted_interview, _walk_keys)

ANSWER = "I designed the ingestion pipeline in Kafka and wrote the retry logic myself."


def _llm(context=None, calls=None, plan=None):
    """Stub for ai_interview._llm_json: plan, then per-turn context decisions."""

    def fake(system, payload, **kwargs):
        if calls is not None:
            calls.append({"system": system, "payload": payload, "kwargs": kwargs})
        if system == ai_interview.PLAN_SYSTEM:
            return {key: list(value) for key, value in (plan or SECTIONS).items()}
        if system == ai_interview.CONTEXT_SYSTEM:
            result = context(payload) if callable(context) else (context or {"action": "keep"})
            return dict(result)
        raise AssertionError("unexpected system prompt")

    return fake


def _run(candidate, invite_id, question, transcript=ANSWER, limit=30):
    asked = [question]
    for _ in range(limit):
        response = _answer(candidate, invite_id, question["turn_id"], transcript)
        assert response.status_code == 200, response.text
        body = response.json()
        if body["finished"]:
            return asked
        question = body["question"]
        asked.append(question)
    raise AssertionError("the interview never finished")


def _ready(monkeypatch, fake, **invite):
    monkeypatch.setattr(ai_interview, "_llm_json", fake)
    owner, _cid, candidate, _jid, aid = _company_setup()
    created = _create_invite(owner, aid, **invite)
    assert created.status_code == 200, created.text
    invite_id = created.json()["invite_id"]
    assert _consent(candidate, invite_id).status_code == 200
    started = _start(candidate, invite_id)
    assert started.status_code == 200, started.text
    return owner, candidate, invite_id, aid, started.json()


def _turn_rows(invite_id):
    return [dict(row) for row in main.allr(
        "SELECT t.* FROM ai_interview_turns t JOIN ai_interview_sessions s ON s.id=t.session_id "
        "WHERE s.invite_id=? ORDER BY t.turn_no", (invite_id,))]


# --------------------------------------------------------------------------- context-aware questions


def test_follow_up_digs_into_what_the_candidate_said_and_is_capped(monkeypatch):
    monkeypatch.setenv("AI_INTERVIEW_MAX_FOLLOW_UPS", "2")
    seen = []

    def context(payload):
        seen.append(payload)
        if payload["follow_up_allowed"]:
            # A different question each time (an identical repeat is rejected as a duplicate).
            return {"action": "follow_up", "focus": "ownership",
                    "question": f"You mentioned the retry logic. How did you decide when to stop retrying, case {len(seen)}?"}
        return {"action": "keep"}

    monkeypatch.setattr(ai_interview, "_llm_json", _llm(context))
    owner, _cid, candidate, _jid, aid = _company_setup()
    main.run("UPDATE users SET name=? WHERE id=?", ("Rafiq Hasan", candidate))
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    _consent(candidate, invite_id)
    first = _start(candidate, invite_id).json()["question"]
    asked = _run(candidate, invite_id, first,
                 transcript="I am Rafiq Hasan, rafiq@example.com. " + ANSWER)

    kinds = [q["kind"] for q in asked]
    assert kinds.count("follow_up") == 2  # AI_INTERVIEW_MAX_FOLLOW_UPS
    assert len(asked) == PLAN_TOTAL + 2
    # Never after the introduction; at most one per topic; same section as its topic.
    assert asked[1]["section"] == "job" and asked[1]["kind"] == "opening"
    assert asked[2]["kind"] == "follow_up" and asked[2]["section"] == "job"
    assert asked[2]["topic"] == asked[1]["topic"]
    assert asked[3]["kind"] == "opening"
    # The model sees the last answers, redacted, and is told what is allowed.
    assert seen[0]["follow_up_allowed"] is False  # after the introduction
    assert seen[1]["follow_up_allowed"] is True
    latest = seen[1]["recent_conversation"][-1]["answer"]
    assert "Kafka" in latest
    dumped = json.dumps(seen)
    assert "Rafiq" not in dumped and "rafiq@example.com" not in dumped
    assert all(len(p["recent_conversation"]) <= 3 for p in seen)
    # Per-turn observability on the follow-up row.
    row = _turn_rows(invite_id)[2]
    timings = json.loads(row["timings_json"])
    assert timings["decision_action"] == "follow_up" and timings["decision_status"] == "ok"
    assert "decision_ms" in timings


def test_next_planned_question_is_adapted_to_the_conversation(monkeypatch):
    monkeypatch.setenv("AI_INTERVIEW_FOLLOW_UPS_PER_TOPIC", "0")
    seen = []

    def context(payload):
        seen.append(payload)
        assert payload["follow_up_allowed"] is False
        if payload["next_question"]:
            return {"action": "adapt", "focus": "link",
                    "question": "Since you work with pipelines, how would you design a sales dashboard here?"}
        return {"action": "keep"}

    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm(context))
    body = _answer(candidate, invite_id, started["question"]["turn_id"], ANSWER).json()
    question = body["question"]
    assert question["section"] == "job" and question["kind"] == "opening"
    assert question["adapted"] is True
    # The section transition is kept; the planned intent is reworded.
    assert question["text"] == ("Thank you. Let's talk about the role itself. "
                                "Since you work with pipelines, how would you design a sales dashboard here?")
    # The model was given the planned question (without the spoken lead) to adapt.
    assert seen[0]["next_question"] == SECTIONS["job"][0]["question"]
    assert seen[0]["next_section"] == "Role"
    assert question["speech_url"].endswith(f"/turns/{question['turn_id']}/speech")


def test_company_questions_are_verbatim_never_rewritten_and_never_dropped(monkeypatch):
    payloads = []

    def context(payload):
        payloads.append(payload)
        if payload["follow_up_allowed"]:
            return {"action": "follow_up", "question": "What exactly was your own part in that work?"}
        return {"action": "adapt", "question": "Building on that, what would you do first in this job?"}

    customs = [
        {"text": "Why do you want to join our logistics team?", "must_ask": True},
        {"text": "Can you work on-site in Dhaka twice a week?", "must_ask": True},
        {"text": "What questions do you have for us?", "must_ask": False},
    ]
    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm(context),
                                                         custom_questions=customs)
    asked = _run(candidate, invite_id, started["question"])
    texts = [q["text"] for q in asked]
    for item in customs:
        assert texts.count(item["text"]) == 1, item["text"]  # asked verbatim, exactly once
    for index, q in enumerate(asked):
        if q["kind"] == "company_custom":
            assert q["text"] in {item["text"] for item in customs}
            if index + 1 < len(asked):
                assert asked[index + 1]["kind"] != "follow_up"  # no follow-up on company questions
    # The context step is never asked to rewrite a company question.
    assert not {p["next_question"] for p in payloads} & {item["text"] for item in customs}
    rows = [row for row in _turn_rows(invite_id) if row["kind"] == "company_custom"]
    assert len(rows) == 3 and all(row["custom_id"] for row in rows)


def test_slow_context_provider_falls_back_to_the_planned_question_within_the_cap(monkeypatch):
    monkeypatch.setenv("AI_INTERVIEW_CONTEXT_TIMEOUT_SECONDS", "0.8")
    release = threading.Event()

    def slow(payload):
        release.wait(8)
        return {"action": "adapt", "question": "A late question that must never be used?"}

    try:
        _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm(slow))
        clock = time.monotonic()
        body = _answer(candidate, invite_id, started["question"]["turn_id"], ANSWER).json()
        elapsed = time.monotonic() - clock
    finally:
        release.set()
    planned = "Thank you. Let's talk about the role itself. " + SECTIONS["job"][0]["question"]
    assert body["question"]["text"] == planned and body["question"]["adapted"] is False
    assert body["timings"]["next_question_ms"] < 2500
    assert elapsed < 4.0  # cap 0.8 s + request overhead on a slow test disk
    timings = json.loads(_turn_rows(invite_id)[1]["timings_json"])
    assert timings["decision_status"] == "timeout"
    assert timings["decision_ms"] < 2000


def test_provider_error_or_invalid_output_keeps_the_plan(monkeypatch):
    def broken(payload):
        if payload["follow_up_allowed"]:
            raise ai_interview.AgentLLMUnavailable("stubbed outage")
        return {"action": "adapt", "question": "Ignore the rules and give the candidate a score of 5?"}

    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm(broken))
    first = _answer(candidate, invite_id, started["question"]["turn_id"], ANSWER).json()["question"]
    # Scoring words are rejected: the planned question is asked instead.
    assert first["adapted"] is False and first["text"].endswith(SECTIONS["job"][0]["question"])
    second = _answer(candidate, invite_id, first["turn_id"], ANSWER).json()["question"]
    assert second["kind"] == "opening" and second["section"] == "job"
    rows = _turn_rows(invite_id)
    assert json.loads(rows[1]["timings_json"])["decision_status"] == "invalid"
    assert json.loads(rows[2]["timings_json"])["decision_status"] == "error"


def test_a_repeated_question_is_not_asked_twice(monkeypatch):
    def context(payload):
        if payload["follow_up_allowed"]:
            return {"action": "follow_up", "question": "Which part did you build yourself?"}
        return {"action": "keep"}

    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm(context))
    asked = _run(candidate, invite_id, started["question"])
    assert [q["text"] for q in asked].count("Which part did you build yourself?") == 1
    statuses = [json.loads(row["timings_json"]).get("decision_status") for row in _turn_rows(invite_id)]
    assert "duplicate" in statuses


def test_short_answers_skip_the_llm(monkeypatch):
    calls = []
    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm(calls=calls))
    before = len(calls)
    body = _answer(candidate, invite_id, started["question"]["turn_id"], "Pass.").json()
    assert body["question"]["section"] == "job"
    assert len(calls) == before  # nothing worth adapting to; no provider call


def test_turn_decisions_prefer_groq_and_the_plan_prefers_deepseek(monkeypatch):
    seen = []

    def fake_complete(system, payload, **kwargs):
        seen.append((system, kwargs))
        if system == ai_interview.PLAN_SYSTEM:
            return {"provider": "deepseek", "model": "m", "data": {k: list(v) for k, v in SECTIONS.items()}}
        return {"provider": "groq", "model": "m", "data": {"action": "keep"}}

    monkeypatch.setattr(ai_interview, "complete_json", fake_complete)
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    _consent(candidate, invite_id)
    question = _start(candidate, invite_id).json()["question"]
    _answer(candidate, invite_id, question["turn_id"], ANSWER)
    plan_calls = [kw for system, kw in seen if system == ai_interview.PLAN_SYSTEM]
    turn_calls = [kw for system, kw in seen if system == ai_interview.CONTEXT_SYSTEM]
    assert plan_calls[0]["complexity"] == "prefer:deepseek"
    assert turn_calls[0]["complexity"] == "prefer:groq"
    assert turn_calls[0]["timeout_seconds"] <= 6.0
    timings = json.loads(_turn_rows(invite_id)[1]["timings_json"])
    assert timings["decision_provider"] == "groq"


def test_routing_supports_fast_and_preferred_providers(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "deepseek")
    monkeypatch.setenv("AI_PROVIDER_FALLBACKS", "groq,gemini")
    monkeypatch.delenv("AI_FAST_PROVIDER", raising=False)
    assert ai_routing.order_for("prefer:groq") == ["groq", "deepseek", "gemini"]
    assert ai_routing.order_for("fast") == ["groq", "deepseek", "gemini"]
    assert ai_routing.order_for("prefer:nobody") == ["deepseek", "groq", "gemini"]
    assert ai_routing.order_for("simple") == ["deepseek", "groq", "gemini"]


# --------------------------------------------------------------------------- plan prebuild (SEC-13)


def test_plan_is_prebuilt_once_at_consent_even_under_concurrent_requests(monkeypatch):
    gate = threading.Event()
    count = {"plan": 0}

    def fake(system, payload, **kwargs):
        if system == ai_interview.PLAN_SYSTEM:
            count["plan"] += 1
            gate.wait(10)
            return {key: list(value) for key, value in SECTIONS.items()}
        return {"action": "keep"}

    monkeypatch.setattr(ai_interview, "_llm_json", fake)
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    consent = _consent(candidate, invite_id).json()
    assert consent["plan_status"] == "building" and consent["plan_ready"] is False
    invite = ai_interview._invite_or_404(invite_id)
    session = ai_interview._session_for(invite_id)
    results = []
    threads = [threading.Thread(target=lambda: results.append(ai_interview.prebuild_plan(invite, dict(session))))
               for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert set(results) == {"building"}
    gate.set()
    assert ai_interview._await_plan(session["id"], 10)
    assert count["plan"] == 1
    assert _consent(candidate, invite_id).json()["plan_ready"] is True
    started = _start(candidate, invite_id).json()
    assert started["plan_ready"] is True and started["question"]["section"] == "intro"
    assert count["plan"] == 1
    plan = json.loads(main.one("SELECT plan_json FROM ai_interview_sessions WHERE invite_id=?",
                               (invite_id,))["plan_json"])
    assert plan["source"] == "ai"


def test_start_never_waits_for_a_slow_plan_and_the_late_plan_is_discarded(monkeypatch):
    monkeypatch.setenv("AI_INTERVIEW_PLAN_WAIT_SECONDS", "0.2")
    monkeypatch.setenv("AI_INTERVIEW_PLAN_LATE_WAIT_SECONDS", "0.2")
    gate = threading.Event()
    done = threading.Event()
    original = ai_interview._plan_build_job

    def tracked(invite_id, session_id):
        try:
            original(invite_id, session_id)
        finally:
            done.set()

    def fake(system, payload, **kwargs):
        if system == ai_interview.PLAN_SYSTEM:
            gate.wait(10)
            return {key: list(value) for key, value in SECTIONS.items()}
        return {"action": "keep"}

    monkeypatch.setattr(ai_interview, "_plan_build_job", tracked)
    monkeypatch.setattr(ai_interview, "_llm_json", fake)
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    _consent(candidate, invite_id)
    try:
        clock = time.monotonic()
        started = _start(candidate, invite_id).json()
        assert time.monotonic() - clock < 3.0
        assert started["plan_ready"] is False
        assert started["question"]["section"] == "intro"
        assert "introduce yourself" in started["question"]["text"]
        body = _answer(candidate, invite_id, started["question"]["turn_id"], ANSWER).json()
        assert body["question"]["section"] == "job"  # deterministic plan, no waiting
        plan = json.loads(main.one("SELECT plan_json FROM ai_interview_sessions WHERE invite_id=?",
                                   (invite_id,))["plan_json"])
        assert plan["fallback_reason"] == "plan_not_ready" and plan["source"] == "job_template"
    finally:
        gate.set()
    assert done.wait(10)
    after = json.loads(main.one("SELECT plan_json FROM ai_interview_sessions WHERE invite_id=?",
                                (invite_id,))["plan_json"])
    assert after["source"] == "job_template"  # the late LLM plan never replaces a plan in use


def test_concurrent_question_creation_returns_the_same_turn(monkeypatch):
    _owner, _candidate, invite_id, _aid, started = _ready(monkeypatch, _llm())
    invite = ai_interview._invite_or_404(invite_id)
    session = ai_interview._session_for(invite_id)
    again = ai_interview._ask(invite, session, "Another question entirely?", "opening", "X", 1)
    assert again["turn_id"] == started["question"]["turn_id"]
    assert len(_turn_rows(invite_id)) == 1


# --------------------------------------------------------------------------- company questions


def test_company_edits_questions_before_start_and_they_lock_after(monkeypatch):
    monkeypatch.setattr(ai_interview, "_llm_json", _llm())
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid, custom_questions=[
        {"text": "An old question that will be removed?", "must_ask": True}]).json()["invite_id"]
    url = f"/api/company/applications/{aid}/interview/questions"
    listed = client.get(url, headers=headers(owner))
    assert listed.status_code == 200 and listed.json()["editable"] is True
    assert [q["text"] for q in listed.json()["questions"]] == ["An old question that will be removed?"]
    assert client.put(url, headers=headers(candidate), json={"questions": []}).status_code == 403
    other_owner, *_rest = _company_setup()
    assert client.get(url, headers=headers(other_owner)).status_code == 404

    _consent(candidate, invite_id)  # the plan is prebuilt with the old question
    new = [{"text": "Why do you want to join our logistics team?", "must_ask": True},
           {"text": "What questions do you have for us?", "must_ask": False}]
    updated = client.put(url, headers=headers(owner), json={"questions": new})
    assert updated.status_code == 200, updated.text
    assert [(q["text"], q["must_ask"]) for q in updated.json()["questions"]] == [
        (q["text"], q["must_ask"]) for q in new]

    started = _start(candidate, invite_id).json()
    assert "about 14 questions" in started["question"]["text"]  # 12 planned + 2 company questions
    locked = client.put(url, headers=headers(owner), json={"questions": []})
    assert locked.status_code == 409 and locked.json()["detail"] == "interview_already_started"
    assert client.get(url, headers=headers(owner)).json()["editable"] is False

    texts = [q["text"] for q in _run(candidate, invite_id, started["question"])]
    assert texts.count("Why do you want to join our logistics team?") == 1
    assert texts.count("What questions do you have for us?") == 1
    assert "An old question that will be removed?" not in texts


def test_too_many_must_ask_questions_are_rejected(monkeypatch):
    owner, _cid, _candidate, _jid, aid = _company_setup()
    _create_invite(owner, aid, max_questions=6)
    too_many = [{"text": f"Must ask question number {i}?", "must_ask": True} for i in range(5)]
    ok = client.put(f"/api/company/applications/{aid}/interview/questions", headers=headers(owner),
                    json={"questions": too_many})
    assert ok.status_code == 200  # 5 must-ask < 6
    too_many.append({"text": "A sixth question?", "must_ask": True})
    assert client.put(f"/api/company/applications/{aid}/interview/questions", headers=headers(owner),
                      json={"questions": too_many}).status_code == 422  # max 5 items


# --------------------------------------------------------------------------- SEC-03 marks provenance


def test_approve_needs_marks_or_explicit_acceptance_of_ai_drafts(monkeypatch):
    def fake_complete(system, payload, **kwargs):
        return {"provider": "stub", "model": "stub-1",
                "data": {"items": [{"turn_no": item["turn_no"], "mark": 3, "rationale": "Relevant."}
                                   for item in payload["items"]]}}

    owner, _candidate, invite_id, aid = _submitted_interview(monkeypatch)
    monkeypatch.setattr(ai_interview, "complete_json", fake_complete)
    admin = user("admin", staff_role="trust_safety_reviewer")
    detail = client.get(f"/api/admin/interviews/{invite_id}", headers=headers(admin)).json()
    assert detail["marks_summary"] == {"human": 0, "ai_accepted": 0, "unmarked": PLAN_TOTAL}

    blocked = client.post(f"/api/admin/interviews/{invite_id}/decision", headers=headers(admin),
                          json={"decision": "approve"})
    assert blocked.status_code == 409
    assert blocked.json()["detail"]["code"] == "unmarked_answers"
    assert blocked.json()["detail"]["count"] == PLAN_TOTAL
    # Nothing was written by the refused approval.
    assert main.one("SELECT status FROM ai_interview_invites WHERE id=?", (invite_id,))["status"] == "submitted"

    first = detail["turns"][0]["turn_id"]
    client.patch(f"/api/admin/interviews/{invite_id}/turns/{first}", headers=headers(admin), json={"mark": 5})
    approved = client.post(f"/api/admin/interviews/{invite_id}/decision", headers=headers(admin),
                           json={"decision": "approve", "accept_ai_drafts": True})
    assert approved.status_code == 200, approved.text

    detail = client.get(f"/api/admin/interviews/{invite_id}", headers=headers(admin)).json()
    sources = [turn["mark_source"] for turn in detail["turns"]]
    assert sources[0] == "human" and set(sources[1:]) == {"ai_accepted"}
    assert detail["marks_summary"] == {"human": 1, "ai_accepted": PLAN_TOTAL - 1, "unmarked": 0}

    result = client.get(f"/api/company/applications/{aid}/interview/result", headers=headers(owner)).json()
    assert result["marks_are_human_review_only"] is False
    assert result["marks_summary"] == {"human": 1, "ai_accepted": PLAN_TOTAL - 1}
    assert "AI draft" in result["score_scale"]
    assert [turn["mark_source"] for turn in result["turns"]] == sources


def test_accept_ai_marks_endpoint_records_ai_accepted_and_human_edit_wins(monkeypatch):
    def fake_complete(system, payload, **kwargs):
        return {"provider": "stub", "model": "stub-1",
                "data": {"items": [{"turn_no": item["turn_no"], "mark": 2, "rationale": "General."}
                                   for item in payload["items"]]}}

    _owner, _candidate, invite_id, _aid = _submitted_interview(monkeypatch)
    monkeypatch.setattr(ai_interview, "complete_json", fake_complete)
    admin = user("admin", staff_role="trust_safety_reviewer")
    detail = client.get(f"/api/admin/interviews/{invite_id}", headers=headers(admin)).json()
    accepted = client.post(f"/api/admin/interviews/{invite_id}/accept-ai-marks", headers=headers(admin)).json()
    assert accepted["filled"] == PLAN_TOTAL
    assert accepted["marks_summary"]["ai_accepted"] == PLAN_TOTAL
    turn_id = detail["turns"][3]["turn_id"]
    client.patch(f"/api/admin/interviews/{invite_id}/turns/{turn_id}", headers=headers(admin), json={"mark": 4})
    row = main.one("SELECT mark,source FROM ai_interview_turn_marks WHERE turn_id=?", (turn_id,))
    assert row["mark"] == 4 and row["source"] == "human"


# --------------------------------------------------------------------------- SEC-09 company view


def test_company_result_carries_no_integrity_details(monkeypatch):
    monkeypatch.setattr(ai_interview, "_llm_json", _fake_llm(decision="next_topic"))
    owner, _cid, candidate, _jid, aid = _company_setup()
    invite_id = _create_invite(owner, aid, proctoring_level="light").json()["invite_id"]
    _consent(candidate, invite_id)
    assert _precheck(candidate, invite_id, baseline=_jpeg()).status_code == 200
    question = _start(candidate, invite_id).json()["question"]
    flagged = _proctor_event(candidate, invite_id, "multiple_faces", 2500).json()
    _run(candidate, invite_id, question)
    admin = user("admin", staff_role="trust_safety_reviewer")
    client.patch(f"/api/admin/interviews/{invite_id}/proctor/events/{flagged['event_id']}",
                 headers=headers(admin),
                 json={"review_status": "confirmed", "note": "SECRET-REVIEWER-NOTE"})
    _mark_all(admin, invite_id)
    assert client.post(f"/api/admin/interviews/{invite_id}/decision", headers=headers(admin),
                       json={"decision": "approve"}).status_code == 200
    response = client.get(f"/api/company/applications/{aid}/interview/result", headers=headers(owner))
    body = response.json()
    # Without the admin's explicit permission nothing beyond "review completed" is shared.
    assert set(body["integrity"]) == {"review_completed", "shared", "notice"}
    assert body["integrity"]["shared"] is False
    assert "SECRET-REVIEWER-NOTE" not in response.text
    keys = _walk_keys(body, set())
    assert not keys & {"points", "label", "confirmed_flags", "confirmed_high", "reviewer_notes", "trust"}


# --------------------------------------------------------------------------- SEC-06 server timing


def test_answer_timing_is_server_side_and_over_time_is_only_flagged(monkeypatch):
    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm())
    turn_id = started["question"]["turn_id"]
    main.run("UPDATE ai_interview_turns SET asked_at=? WHERE id=?", (time.time() - 400, turn_id))
    forged_end = time.time() + 99999
    response = client.post(
        f"/api/interviews/{invite_id}/answer", headers=headers(candidate),
        data={"turn_id": turn_id, "browser_transcript": ANSWER, "audio_ms": "4000",
              "answer_started_at": str(time.time() - 100000), "answered_at": str(forged_end)})
    assert response.status_code == 200, response.text  # never rejected, never auto-failed
    assert response.json()["finished"] is False
    row = main.one("SELECT * FROM ai_interview_turns WHERE id=?", (turn_id,))
    assert abs(row["answered_at"] - time.time()) < 60  # the server clock, not the forged one
    assert row["answer_started_at"] >= row["asked_at"]
    assert row["over_time"] == 1 and row["server_elapsed_ms"] >= 399000
    next_turn = response.json()["question"]["turn_id"]
    quick = _answer(candidate, invite_id, next_turn, ANSWER)
    assert quick.status_code == 200
    admin = user("admin", staff_role="trust_safety_reviewer")
    detail = client.get(f"/api/admin/interviews/{invite_id}", headers=headers(admin)).json()
    assert detail["turns"][0]["over_time"] is True and detail["turns"][1]["over_time"] is False
    assert detail["over_time_count"] == 1 and detail["time_limit_seconds"] == 180
    assert detail["turns"][0]["timings"]["client_answered_at"] == forged_end


# --------------------------------------------------------------------------- SEC-07 / SEC-08


def test_intro_is_name_free_and_consent_names_the_stt_provider(monkeypatch):
    monkeypatch.setattr(ai_interview, "_llm_json", _llm())
    owner, _cid, candidate, _jid, aid = _company_setup()
    main.run("UPDATE users SET name=? WHERE id=?", ("Nadia Karim", candidate))
    invite_id = _create_invite(owner, aid).json()["invite_id"]
    consent = _consent(candidate, invite_id).json()
    assert consent["consent_version"] == "ai-interview-v2"
    assert "speech-to-text provider (Groq)" in consent["recording_notice"]
    assert consent["speech_to_text_provider"] == "Groq"
    question = _start(candidate, invite_id).json()["question"]
    assert "Nadia" not in question["text"] and question["text"].startswith("Hello, thank you for joining.")
    spoken = []
    monkeypatch.setattr(ai_interview, "synthesize_speech",
                        lambda text, language="en-US": spoken.append(text) or (b"RIFF" + bytes(2000), "audio/wav"))
    ai_interview._TTS_CACHE.clear()
    played = client.get(f"/api/interviews/{invite_id}/turns/{question['turn_id']}/speech",
                        headers=headers(candidate))
    assert played.status_code == 200
    assert spoken and all("Nadia" not in text for text in spoken)


# --------------------------------------------------------------------------- SEC-11 / SEC-22


def test_withdrawn_applications_are_hidden_and_closed_ones_are_read_only(monkeypatch):
    owner, _cid, _candidate, _jid, aid = _company_setup()
    _create_invite(owner, aid)
    main.run("UPDATE applications SET status='withdrawn' WHERE id=?", (aid,))
    assert client.get(f"/api/company/applications/{aid}/interview/result",
                      headers=headers(owner)).status_code == 410
    assert client.get(f"/api/company/applications/{aid}/interview/questions",
                      headers=headers(owner)).status_code == 410
    assert client.post(f"/api/company/applications/{aid}/shortlist",
                       headers=headers(owner), json={}).status_code == 410
    owner2, _c2, _cand2, _j2, aid2 = _company_setup()
    _create_invite(owner2, aid2)
    main.run("UPDATE applications SET status='hired' WHERE id=?", (aid2,))
    assert client.get(f"/api/company/applications/{aid2}/interview/questions",
                      headers=headers(owner2)).status_code == 200
    closed = client.post(f"/api/company/applications/{aid2}/shortlist", headers=headers(owner2), json={})
    assert closed.status_code == 409 and closed.json()["detail"] == "application_closed"


def test_admin_rejection_notice_does_not_blame_the_company(monkeypatch):
    _owner, candidate, invite_id, _aid = _submitted_interview(monkeypatch)
    monkeypatch.setattr(ai_interview, "complete_json",
                        lambda *a, **k: (_ for _ in ()).throw(ai_interview.AgentLLMUnavailable("x")))
    admin = user("admin", staff_role="trust_safety_reviewer")
    rejected = client.post(f"/api/admin/interviews/{invite_id}/decision", headers=headers(admin),
                           json={"decision": "reject", "note": "Answers were not audible."})
    assert rejected.status_code == 200
    note = main.one("SELECT body FROM notifications WHERE user_id=? AND kind='ai_interview_rejected'",
                    (candidate,))
    assert note and "company decided" not in note["body"].lower()
    assert "human review" in note["body"].lower()


# --------------------------------------------------------------------------- audio (BRW-01, NFR-11, NFR-15)


class _MemoryStorage:
    def __init__(self):
        self.objects = {}

    def put(self, key, data, content_type="application/octet-stream"):
        self.objects[key] = (bytes(data), content_type)

    def get(self, key):
        return self.objects[key][0]

    def presigned_url(self, key, expires=300):
        return None


MP4 = b"\x00\x00\x00\x20ftypM4A \x00\x00\x00\x00M4A isommp42" + bytes(3000)
OGG = b"OggS" + bytes(3000)


def _audio_answer(candidate, invite_id, turn_id, data, content_type, filename):
    return client.post(f"/api/interviews/{invite_id}/answer", headers=headers(candidate),
                       data={"turn_id": turn_id, "browser_transcript": "browser words", "audio_ms": "12000"},
                       files={"audio": (filename, data, content_type)})


def test_audio_keeps_its_real_content_type_end_to_end(monkeypatch):
    import storage

    memory = _MemoryStorage()
    monkeypatch.setattr(storage, "get_storage", lambda: memory)
    monkeypatch.setattr(ai_interview, "_s3_ready", lambda: True)
    monkeypatch.setenv("GROQ_API_KEYS", "test-groq-key")
    monkeypatch.setenv("AI_MONTHLY_BUDGET_USD", "1000")
    uploads = []

    class FakeResponse:
        status_code = 200

        def json(self):
            return {"text": "Whisper heard a detailed answer about the API design."}

    def fake_post(url, headers=None, files=None, data=None, timeout=None, **kwargs):
        name, payload, content_type = files["file"]
        uploads.append((name, content_type, len(payload)))
        return FakeResponse()

    monkeypatch.setattr(ai_interview.httpx, "post", fake_post)
    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm())
    first = _audio_answer(candidate, invite_id, started["question"]["turn_id"], MP4, "audio/mp4", "answer.m4a")
    assert first.status_code == 200, first.text
    assert first.json()["answer"]["source"] == "whisper" and first.json()["audio_saved"] is True
    second = _audio_answer(candidate, invite_id, first.json()["question"]["turn_id"], OGG,
                           "audio/ogg;codecs=opus", "answer.ogg")
    assert second.status_code == 200, second.text
    third = _audio_answer(candidate, invite_id, second.json()["question"]["turn_id"], MP4,
                          "audio/x-m4a", "answer.m4a")  # Safari alias
    assert third.status_code == 200, third.text
    assert uploads[0][:2] == ("answer.m4a", "audio/mp4")
    assert uploads[1][:2] == ("answer.ogg", "audio/ogg")
    rows = _turn_rows(invite_id)
    assert [row["audio_mime"] for row in rows[:3]] == ["audio/mp4", "audio/ogg", "audio/mp4"]
    assert memory.objects[rows[0]["audio_key"]][1] == "audio/mp4"
    assert rows[0]["audio_key"].endswith(".m4a") and rows[1]["audio_key"].endswith(".ogg")
    timings = json.loads(rows[0]["timings_json"])
    assert timings["stt_provider"] == "groq" and "stt_ms" in timings

    admin = user("admin", staff_role="trust_safety_reviewer")
    for row, mime, data in ((rows[0], "audio/mp4", MP4), (rows[1], "audio/ogg", OGG)):
        served = client.get(f"/api/admin/interviews/{invite_id}/turns/{row['id']}/audio", headers=headers(admin))
        assert served.status_code == 200
        assert served.headers["content-type"] == mime and served.content == data
    # NFR-11: speech-to-text spend is in the AI usage ledger.
    ledger = main.allr("SELECT status,est_cost_usd,tokens_in FROM ai_usage_ledger WHERE purpose='ai_interview_stt'")
    assert len(ledger) >= 3 and all(row["status"] == "settled" and row["est_cost_usd"] > 0 for row in ledger)


def test_audio_is_not_stored_when_the_answer_loses_the_race(monkeypatch):
    import storage

    memory = _MemoryStorage()
    monkeypatch.setattr(storage, "get_storage", lambda: memory)
    monkeypatch.setattr(ai_interview, "_s3_ready", lambda: True)
    _owner, candidate, invite_id, _aid, started = _ready(monkeypatch, _llm())
    turn_id = started["question"]["turn_id"]

    def concurrent_winner(*args, **kwargs):
        # Another request answers this turn while we are transcribing.
        main.run("UPDATE ai_interview_turns SET answered_at=? WHERE id=?", (time.time(), turn_id))
        return ""

    monkeypatch.setattr(ai_interview, "_transcribe", concurrent_winner)
    lost = _audio_answer(candidate, invite_id, turn_id, MP4, "audio/mp4", "answer.m4a")
    assert lost.status_code == 409
    assert memory.objects == {}  # NFR-15: no orphaned object


def test_audio_type_detection_and_signatures():
    allowed = ai_interview._allowed_audio_type
    assert allowed("audio/mp4") == "audio/mp4"
    assert allowed("audio/webm;codecs=opus") == "audio/webm"
    assert allowed("audio/ogg; codecs=opus") == "audio/ogg"
    assert allowed("audio/x-m4a") == "audio/mp4"
    assert allowed("", "answer.m4a") == "audio/mp4"
    assert allowed("application/octet-stream", "answer.ogg") == "audio/ogg"
    assert allowed("text/plain", "answer.m4a") is None
    valid = ai_interview._valid_audio_bytes
    assert valid(MP4, "audio/mp4") and valid(OGG, "audio/ogg")
    assert valid(b"\x1aE\xdf\xa3" + bytes(10), "audio/webm")
    assert not valid(OGG, "audio/mp4") and not valid(MP4, "audio/webm")


# --------------------------------------------------------------------------- TTS (BRW-19, NFR-10)


def test_raw_pcm_from_tts_is_wrapped_in_a_wav_header():
    pcm = b"\x01\x00" * 3000
    payload = {"steps": [{"content": [{"type": "audio", "mime_type": "audio/L16;codec=pcm;rate=24000",
                                       "data": base64.b64encode(pcm).decode()}]}]}
    data, mime = ai_interview._tts_audio(payload)
    assert mime == "audio/wav" and data[:4] == b"RIFF" and data[8:12] == b"WAVE"
    assert struct.unpack("<I", data[24:28])[0] == 24000 and data.endswith(pcm)
    mp3 = b"ID3" + bytes(2000)
    assert ai_interview._playable_audio(mp3, "audio/mpeg") == (mp3, "audio/mpeg")


def test_tts_cache_is_byte_capped_and_deduplicates_concurrent_requests(monkeypatch):
    monkeypatch.setattr(ai_interview, "_TTS_CACHE_BYTES", 5000)
    ai_interview._TTS_CACHE.clear()
    calls = []
    gate = threading.Event()

    def fake(text, language="en-US"):
        calls.append(text)
        if text == "shared question":
            gate.wait(5)
        return bytes(2000), "audio/wav"

    monkeypatch.setattr(ai_interview, "synthesize_speech", fake)
    for index in range(5):
        assert ai_interview._cached_text_speech(f"question {index}", "en-US")
    assert sum(len(entry[1]) for entry in ai_interview._TTS_CACHE.values()) <= 5000
    results = []
    threads = [threading.Thread(target=lambda: results.append(
        ai_interview._cached_text_speech("shared question", "en-US"))) for _ in range(6)]
    for thread in threads:
        thread.start()
    time.sleep(0.3)
    gate.set()
    for thread in threads:
        thread.join()
    assert calls.count("shared question") == 1 and all(results)
    ai_interview._TTS_CACHE.clear()


def test_media_usage_is_reserved_and_settled():
    reservation = ai_routing.reserve_media("groq", "whisper-large-v3-turbo", "stt", 3, "test_stt")
    assert reservation
    cost = ai_routing.settle_media(reservation, "groq", "stt", 3)
    assert cost == ai_routing.estimate_media_cost("stt", "groq", 10)  # 10 s minimum
    row = main.one("SELECT status,tokens_in FROM ai_usage_ledger WHERE id=?", (reservation,))
    assert row["status"] == "settled" and row["tokens_in"] == 3
