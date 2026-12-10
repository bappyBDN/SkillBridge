"""Hiring pipeline, phase-two invitations, recruiter score privacy and notifications."""
import json
import time
import uuid

from test_ent_helpers import (application, attempt, client, company, headers, job, kinds, main,
                              member, notifications, user)

PHASE_TWO = {
    "title": "Take-home SQL exercise", "requirements": "Solve three SQL problems in an hour.",
    "syllabus": ["joins", "aggregation"], "deadline": "2026-12-31",
}


def _setup(status="submitted", shared=True):
    owner = user("company")
    cid = company(owner)
    recruiter = member(cid, "recruiter")
    viewer = member(cid, "viewer")
    candidate = user()
    jid = job(cid)
    aid = application(jid, candidate, status=status, shared=shared)
    return owner, cid, recruiter, viewer, candidate, jid, aid


def test_company_applications_hide_unpublished_scores_and_never_send_trust():
    owner, *_rest, candidate, _jid, aid = _setup()
    attempt(candidate)  # completed but never human-reviewed / published
    items = client.get("/api/company/applications", headers=headers(owner)).json()["items"]
    item = next(i for i in items if i["application_id"] == aid)
    summary = item["latest_assessment"]
    assert summary["overall"] is None and summary["level"] is None
    assert summary["result_status"] == "awaiting_reviews"
    assert "trust" not in summary and summary["topics"] == {}


def test_company_applications_include_verified_and_profile_skill_matches(monkeypatch):
    import enterprise

    owner, _cid, _recruiter, _viewer, candidate, jid, aid = _setup()
    required_skills = ["SQL", "React"]
    main.run(
        "INSERT INTO job_details(job_id,details_json,revision,updated) VALUES (?,?,?,?)",
        (jid, json.dumps({"required_skills": required_skills}), 1, time.time()),
    )
    main.run(
        "INSERT INTO candidate_profiles(user_id,summary,skills,updated) VALUES (?,?,?,?)",
        (candidate, "Experienced in React applications", '[{"name":"SQL"}]', time.time()),
    )
    main.run(
        "INSERT INTO profiles(user_id,redacted) VALUES (?,?)",
        (candidate, "Resume experience includes React development."),
    )
    monkeypatch.setattr(
        enterprise,
        "company_assessment_summary",
        lambda candidate_id, attempt=None: {
            "overall": 72,
            "topics": {"sql": {"score": 84}},
            "result_status": "published",
        },
    )

    response = client.get("/api/company/applications", headers=headers(owner))
    assert response.status_code == 200, response.text
    item = next(row for row in response.json()["items"] if row["application_id"] == aid)
    assert item["required_skills"] == required_skills
    assert item["verified_skill_scores"] == {"SQL": 84.0, "React": None}
    assert item["profile_skill_matches"] == required_skills
    assert "Resume experience" not in str(item["profile_skill_matches"])


def test_interview_guide_uses_shared_published_skill_scores_and_grounded_rationale(monkeypatch):
    import enterprise

    owner, cid, _recruiter, _viewer, candidate, jid, aid = _setup(shared=True)
    main.run(
        "INSERT INTO job_details(job_id,details_json,revision,updated) VALUES (?,?,?,?)",
        (jid, json.dumps({"required_skills": ["SQL"], "experience_level": "Junior"}), 1, time.time()),
    )
    monkeypatch.setattr(
        enterprise,
        "company_assessment_summary",
        lambda candidate_id: {
            "overall": 60,
            "topics": {"sql": {"score": 42}},
            "result_status": "published",
        },
    )
    captured = {}

    def generate(system, payload, **kwargs):
        captured.update(payload)
        return {
            "data": {
                "questions": [
                    {
                        "question": "How would you validate a report query with unexpected totals?",
                        "targetSkill": "SQL",
                        "category": "Evidence Gap",
                        "rationale": "untrusted model rationale",
                        "whatToLookFor": ["Checks joins and filters", "Uses a reproducible query"],
                    },
                    {
                        "question": "How would you resolve conflicting dashboard figures?",
                        "targetSkill": "SQL",
                        "category": "Situational",
                        "rationale": "untrusted model rationale",
                        "whatToLookFor": ["Verifies source data", "Explains findings clearly"],
                    },
                    {
                        "question": "How would you prioritize a request for a time-sensitive data report?",
                        "targetSkill": "SQL",
                        "category": "Situational",
                        "rationale": "untrusted model rationale",
                        "whatToLookFor": ["Clarifies decision needs", "Communicates trade-offs"],
                    },
                ]
            }
        }

    monkeypatch.setattr("agent_llm.complete_json", generate)
    response = client.post(
        "/api/company/interview-guide",
        headers=headers(owner),
        json={"job_id": jid, "application_id": aid},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["assessment_status"] == "shared"
    assert result["questions"][0]["rationale"] == (
        "The shared assessment recorded 42% for SQL; use this prompt to validate that evidence."
    )
    assert "candidateSkillScores" in captured["candidateEvidence"]
    assert captured["candidateEvidence"]["candidateSkillScores"] == {"SQL": 42.0}
    assert str(candidate) not in json.dumps(captured)
    assert "untrusted model rationale" not in json.dumps(result)


def test_interview_guide_unshared_candidate_gets_foundational_context_only(monkeypatch):
    import enterprise

    owner, _cid, _recruiter, _viewer, candidate, jid, aid = _setup(shared=False)
    captured = {}

    def generate(_system, payload, **_kwargs):
        captured.update(payload)
        return {
            "data": {
                "questions": [
                    {
                        "question": "Talk through how you would check a query result for accuracy.",
                        "targetSkill": "SQL",
                        "category": "Evidence Gap",
                        "rationale": "model rationale",
                        "whatToLookFor": ["Tests a small example", "Checks assumptions"],
                    },
                    {
                        "question": "How would you respond if a dashboard's SQL totals changed unexpectedly?",
                        "targetSkill": "SQL",
                        "category": "Situational",
                        "rationale": "model rationale",
                        "whatToLookFor": ["Checks source data", "Explains the impact"],
                    },
                    {
                        "question": "How would you handle an urgent SQL report request with unclear requirements?",
                        "targetSkill": "SQL",
                        "category": "Situational",
                        "rationale": "model rationale",
                        "whatToLookFor": ["Clarifies the request", "Communicates limitations"],
                    }
                ]
            }
        }

    summary_calls = []
    def summary_forbidden(*_args, **_kwargs):
        summary_calls.append(True)
        return None

    monkeypatch.setattr("agent_llm.complete_json", generate)
    monkeypatch.setattr(
        enterprise,
        "company_assessment_summary",
        summary_forbidden,
    )
    response = client.post(
        "/api/company/interview-guide",
        headers=headers(owner),
        json={"job_id": jid, "application_id": aid},
    )
    assert response.status_code == 200, response.text
    assert response.json()["assessment_status"] == "not_shared"
    assert response.json()["questions"][0]["rationale"].startswith("Assessment results have not been shared")
    assert captured["candidateEvidence"] == {
        "assessmentStatus": "not_shared",
        "candidateSkillScores": {},
    }
    assert str(candidate) not in json.dumps(captured)
    assert not summary_calls


def test_interview_guide_drops_unrequired_model_skill_and_fills_standard_questions(monkeypatch):
    owner, _cid, _recruiter, _viewer, _candidate, jid, _aid = _setup()
    calls = []

    def generate(*_args, **_kwargs):
        calls.append(True)
        return {
            "data": {
                "questions": [
                    {
                        "question": "How do you build interfaces with React components?",
                        "targetSkill": "React",
                        "category": "Skill Verification",
                        "rationale": "model rationale",
                        "whatToLookFor": ["Uses reusable components", "Explains state choices"],
                    }
                ]
            }
        }

    monkeypatch.setattr("agent_llm.complete_json", generate)
    response = client.post(
        "/api/company/interview-guide",
        headers=headers(owner),
        json={"job_id": jid},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert len(calls) == 2  # one focused retry for the missing questions
    assert all(q["targetSkill"] == "SQL" for q in result["questions"])
    assert [q["category"] for q in result["questions"]].count("Situational") == 2
    assert len(result["questions"]) == 3
    assert result["standard_questions_used"] is True
    assert all(q["source"] == "standard" for q in result["questions"])
    assert "AI provider" not in response.text


def test_interview_guide_repairs_loosely_formatted_model_output(monkeypatch):
    owner, _cid, _recruiter, _viewer, _candidate, jid, _aid = _setup()
    calls = []

    def generate(*_args, **_kwargs):
        calls.append(True)
        return {"data": {"questions": [
            # Wrong casing, snake_case keys, four signals and an unknown key.
            {"question": "Walk me through validating a slow report query.", "target_skill": "sql",
             "category": "skill verification", "what_to_look_for": ["Reads the plan", "Checks indexes",
                                                                       "Measures", "Explains"],
             "difficulty": "medium"},
            {"question": "A dashboard total changed overnight. What do you do first?", "targetSkill": "SQL",
             "category": "SITUATIONAL", "whatToLookFor": "Checks source data; Communicates impact"},
            {"question": "How would you handle an urgent, unclear SQL report request?", "targetSkill": "SQL",
             "category": "Scenario", "whatToLookFor": ["Clarifies the ask", "Flags limitations"]},
        ]}}

    monkeypatch.setattr("agent_llm.complete_json", generate)
    response = client.post("/api/company/interview-guide", headers=headers(owner), json={"job_id": jid})
    assert response.status_code == 200, response.text
    result = response.json()
    assert len(calls) == 1
    assert result["standard_questions_used"] is False
    first = result["questions"][0]
    assert first["targetSkill"] == "SQL" and first["category"] == "Skill Verification"
    assert len(first["whatToLookFor"]) == 3 and "difficulty" not in first
    assert [q["category"] for q in result["questions"]] == ["Skill Verification", "Situational", "Situational"]


def test_interview_guide_uses_standard_questions_when_ai_is_unavailable(monkeypatch):
    import agent_llm

    owner, _cid, _recruiter, _viewer, _candidate, jid, _aid = _setup()

    def unavailable(*_args, **_kwargs):
        raise agent_llm.AgentLLMUnavailable("No AI provider is configured.")

    monkeypatch.setattr("agent_llm.complete_json", unavailable)
    response = client.post("/api/company/interview-guide", headers=headers(owner), json={"job_id": jid})
    assert response.status_code == 200, response.text
    result = response.json()
    assert len(result["questions"]) == 3 and result["standard_questions_used"] is True
    assert result["notice"].startswith("AI suggestions were unavailable")

    regenerated = client.post("/api/company/interview-guide", headers=headers(owner), json={
        "job_id": jid, "regenerate_question": {
            k: result["questions"][0][k] for k in ("question", "targetSkill", "category", "rationale", "whatToLookFor")}})
    assert regenerated.status_code == 200, regenerated.text
    replacement = regenerated.json()["questions"][0]
    assert replacement["question"] != result["questions"][0]["question"]
    assert replacement["targetSkill"] == "SQL" and replacement["category"] == result["questions"][0]["category"]


def test_interview_guide_requires_company_verification_for_applicant_context():
    owner = user("company")
    cid = company(owner, verified=False)
    jid = job(cid)
    candidate = user()
    aid = application(jid, candidate, shared=True)
    response = client.post(
        "/api/company/interview-guide",
        headers=headers(owner),
        json={"job_id": jid, "application_id": aid},
    )
    assert response.status_code == 403


def test_new_application_notifies_company_pipeline_roles_only():
    owner = user("company")
    cid = company(owner)
    recruiter = member(cid, "recruiter")
    viewer = member(cid, "viewer")
    jid = job(cid)
    candidate = user()
    response = client.post(f"/api/jobs/{jid}/apply", headers=headers(candidate))
    assert response.status_code == 200, response.text
    assert "application_received" in kinds(owner)
    assert "application_received" in kinds(recruiter)
    assert "application_received" not in kinds(viewer)


def test_stage_changes_notify_candidate_and_early_rejection_needs_reason():
    owner, _cid, _r, _v, candidate, _jid, aid = _setup()
    h = headers(owner)
    no_reason = client.patch(f"/api/company/applications/{aid}/stage", headers=h, json={"stage": "rejected"})
    assert no_reason.status_code == 422
    rejected = client.patch(f"/api/company/applications/{aid}/stage", headers=h,
                            json={"stage": "rejected", "reason": "Role requires 3 years of SQL"})
    assert rejected.status_code == 200, rejected.text
    items = [n for n in notifications(candidate) if n["kind"] == "application_stage"]
    assert items and items[0]["link"] == "applications"
    assert "3 years" not in items[0]["body"]  # recruiter reason stays internal
    history = main.allr("SELECT to_stage FROM application_history WHERE application_id=?", (aid,))
    assert [h["to_stage"] for h in history] == ["rejected"]


def test_offer_declined_can_be_closed():
    owner, *_rest, aid = _setup(status="offer_declined")
    closed = client.patch(f"/api/company/applications/{aid}/stage", headers=headers(owner),
                          json={"stage": "closed", "reason": "Candidate declined the offer"})
    assert closed.status_code == 200, closed.text


def test_candidate_can_withdraw_own_application_once():
    owner, _cid, recruiter, _v, candidate, _jid, aid = _setup(status="in_review")
    other = user()
    assert client.post(f"/api/applications/{aid}/withdraw", headers=headers(other)).status_code == 404
    response = client.post(f"/api/applications/{aid}/withdraw", headers=headers(candidate),
                           json={"reason": "Accepted another role"})
    assert response.status_code == 200, response.text
    assert response.json() == {"application_id": aid, "from": "in_review", "status": "withdrawn"}
    assert main.one("SELECT status FROM applications WHERE id=?", (aid,))["status"] == "withdrawn"
    assert "application_withdrawn" in kinds(owner) and "application_withdrawn" in kinds(recruiter)
    assert client.post(f"/api/applications/{aid}/withdraw", headers=headers(candidate)).status_code == 409


def test_legacy_publish_goes_to_review(monkeypatch):
    owner = user("company")
    company(owner)
    body = {"title": "Analyst", "description": "Analyse dashboards and data for the team.", "publish": True}
    monkeypatch.delenv("ALLOW_DIRECT_JOB_PUBLISH", raising=False)
    response = client.post("/api/jobs", headers=headers(owner), json=body)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "pending_review"
    monkeypatch.setenv("ALLOW_DIRECT_JOB_PUBLISH", "true")
    assert client.post("/api/jobs", headers=headers(owner), json=body).json()["status"] == "published"


def test_company_phase_two_endpoints_are_disabled_by_default(monkeypatch):
    monkeypatch.delenv("COMPANY_PHASE_TWO_ASSESSMENTS", raising=False)
    owner, _cid, recruiter, _v, _candidate, _jid, aid = _setup(status="in_review")
    assert client.get("/api/company/phase-two", headers=headers(owner)).status_code == 404
    assert client.post(f"/api/company/applications/{aid}/phase-two-invitations",
                       headers=headers(recruiter), json=PHASE_TWO).status_code == 404
    assert client.put("/api/company/phase-two/anything", headers=headers(recruiter),
                      json=PHASE_TWO).status_code == 404


def test_phase_two_full_loop_with_needs_changes_and_candidate_response(monkeypatch):
    monkeypatch.setenv("COMPANY_PHASE_TWO_ASSESSMENTS", "true")
    owner, cid, recruiter, _v, candidate, _jid, aid = _setup(status="in_review")
    admin = headers(user("admin", "super_admin"))
    created = client.post(f"/api/company/applications/{aid}/phase-two-invitations",
                          headers=headers(recruiter), json=PHASE_TWO)
    assert created.status_code == 200, created.text
    invite_id = created.json()["id"]
    assert "notification integration" not in created.json()["message"]
    # nothing visible to the candidate before platform approval
    assert client.get("/api/candidate/phase-two-invites", headers=headers(candidate)).json()["items"] == []

    sent_back = client.post(f"/api/admin/phase-two-requests/{invite_id}/decision", headers=admin,
                            json={"decision": "needs_changes", "reason": "Add a rubric for each problem"})
    assert sent_back.status_code == 200, sent_back.text
    assert "phase_two_needs_changes" in kinds(owner)
    edited = client.put(f"/api/company/phase-two/{invite_id}", headers=headers(recruiter),
                        json={**PHASE_TWO, "rubric": [{"criterion": "correctness", "weight": 100}]})
    assert edited.status_code == 200, edited.text
    assert edited.json()["version"] == 2 and edited.json()["status"] == "pending_platform_review"

    approved = client.post(f"/api/admin/phase-two-requests/{invite_id}/decision", headers=admin,
                           json={"decision": "approved", "reason": "Looks fair"})
    assert approved.status_code == 200, approved.text
    again = client.post(f"/api/admin/phase-two-requests/{invite_id}/decision", headers=admin,
                        json={"decision": "rejected", "reason": "Too late"})
    assert again.status_code == 409
    assert "phase_two_invite" in kinds(candidate)
    assert "phase_two_approved" in kinds(recruiter)

    listed = client.get("/api/candidate/phase-two-invites", headers=headers(candidate)).json()["items"]
    assert len(listed) == 1
    item = listed[0]
    assert set(item) == {"id", "application_id", "job_title", "company_name", "title", "requirements",
                         "deadline", "status"}
    assert item["status"] == "approved"
    other = user()
    assert client.post(f"/api/candidate/phase-two-invites/{invite_id}/respond", headers=headers(other),
                       json={"decision": "accept"}).status_code == 404
    assert client.post(f"/api/candidate/phase-two-invites/{invite_id}/respond", headers=headers(candidate),
                       json={"decision": "maybe"}).status_code == 422
    accepted = client.post(f"/api/candidate/phase-two-invites/{invite_id}/respond", headers=headers(candidate),
                           json={"decision": "accept"})
    assert accepted.json() == {"ok": True, "status": "accepted"}
    assert "phase_two_response" in kinds(owner)
    assert client.post(f"/api/candidate/phase-two-invites/{invite_id}/respond", headers=headers(candidate),
                       json={"decision": "decline"}).status_code == 409
    # approved setups can no longer be edited
    assert client.put(f"/api/company/phase-two/{invite_id}", headers=headers(recruiter),
                      json=PHASE_TWO).status_code == 409


def test_company_verification_job_moderation_refund_and_team_notifications():
    admin_id = user("admin", "super_admin")
    admin = headers(admin_id)
    owner = user("company")
    cid = company(owner, verified=False)
    main.run("INSERT INTO company_verification(company_id,legal_name,country,business_id,evidence_note,status,"
             "decision_reason,submitted_at) VALUES (?,?,?,?,?,?,?,?)",
             (cid, "Ent Co Ltd", "BD", "", "Registered business evidence", "pending_review", "", time.time()))
    decided = client.post(f"/api/admin/companies/{cid}/verification-decision", headers=admin,
                          json={"decision": "verified", "reason": "Documents checked"})
    assert decided.status_code == 200, decided.text
    assert "company_verification" in kinds(owner)

    jid = job(cid, status="pending_review")
    moderated = client.post(f"/api/admin/jobs/{jid}/moderation-decision", headers=admin,
                            json={"decision": "needs_changes", "reason": "Add a salary range"})
    assert moderated.status_code == 200, moderated.text
    assert "job_moderation" in kinds(owner)

    payer = user()
    invoice = uuid.uuid4().hex
    main.run("INSERT INTO billing_invoices(id,user_id,plan_id,amount_minor,currency,status,issued_at) VALUES (?,?,?,?,?,?,?)",
             (invoice, payer, "plan", 1000, "BDT", "paid", time.time()))
    refund = client.post("/api/billing/refunds", headers=headers(payer),
                         json={"invoice_id": invoice, "reason": "Charged twice"}).json()
    assert client.post(f"/api/admin/billing/refunds/{refund['id']}/decision", headers=admin,
                       json={"decision": "reject", "reason": "Single charge only"}).status_code == 200
    assert "refund_decision" in kinds(payer)

    joiner = user("company")
    email = main.one("SELECT email FROM users WHERE id=?", (joiner,))["email"]
    invite = client.post("/api/company/team/invitations", headers=headers(owner),
                         json={"email": email, "role": "recruiter"})
    assert invite.status_code == 200, invite.text
    accepted = client.post(f"/api/company/team/accept/{invite.json()['invite_token']}", headers=headers(joiner))
    assert accepted.status_code == 200, accepted.text
    assert "team_invite_accepted" in kinds(owner)
