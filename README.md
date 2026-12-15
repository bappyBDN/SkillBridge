# TalentForge: evidence-first skill verification and hiring

**A CV is a claim, not evidence.** TalentForge turns a candidate's claimed skills into
verified, human-reviewed evidence, shows them what to learn next, and gives employers a
shortlist built on that evidence.

- **Live:** https://talent-forge-v1.cloud.run/ (Google Cloud Run + Neon PostgreSQL)
- **Product guide:** https://talent-forge-v1.cloud.run/doc (interactive tours of the candidate, company and admin workspaces)
- **Track:** LearnSphere AI → Career Navigator / SkillBridge (reskilling pathways bridging education to industry demand)

## The problem

- **Employers** screen hundreds of CVs by hand. A CV lists skills but proves none of them, so
  shortlists depend on keywords and gut feeling, and hiring mistakes are expensive.
- **Graduates** in Bangladesh and elsewhere often have skills but no work history or network to
  prove them, and they rarely learn *which* skills are missing for the job they want.
- Online tests are easy to cheat, and many AI hiring tools reject people as a black box,
  without an explanation or a human in the loop.

## The solution

One connected loop for candidates, companies and reviewers:

```
Candidate: CV upload → PII redaction → AI-drafted profile (candidate confirms)
   → proctored exam assembled from approved questions for the confirmed skills
   → deterministic score from stored answer keys → academic + honesty review by a person
   → signed, revocable Skill Passport → learning plan for weak topics → retake
Company:   job post → applicants ranked on verified evidence → shortlist
   → AI voice interview or live video room → admin-reviewed result and integrity report → decision
```

**AI assists, humans decide.** AI drafts profiles, helps select approved questions, asks interview
questions and drafts advisory marks. Official scores come only from stored answer keys
(`backend/engine.py`), every AI draft waits for human approval, and integrity flags never fail or
reject anyone automatically (`AGENTS.md`).

## Features

| Area | What it does |
|---|---|
| CV → profile | PDF/DOCX/TXT/MD parsing, OCR for scanned PDFs (English + Bangla), PII redaction, schema-validated LLM extraction with an offline parser fallback, an editable draft the candidate confirms |
| Exams | **Initial exam** (40 approved questions: fundamentals, CV skills, project/scenario probes) and **Profile retakes** (25 fundamentals + 5 per confirmed skill), assembled with GraphRAG-assisted selection; server-owned timers; SELECT-only SQL sandbox |
| Grading | Deterministic scoring from stored answer keys; descriptive answers get an advisory draft (keyword coverage + token cosine/sequence similarity + optional LLM opinion) that an admin must approve |
| Proctoring | Camera, microphone, entire-screen sharing and full-screen required; on-device face check, face and phone detection; alert snapshots; advisory honesty score and trust label (High / Medium / Needs review) reviewed by a person |
| Results | Published only after academic **and** honesty approval; appeals; signed, revocable Skill Passport with a public verification page |
| Learning | Reviewed resources for each weak topic, an optional AI explanation that may only cite retrieved sources, course progress tracking |
| Hiring | Organisation verification, review-gated job publishing with deadlines, applicant pipeline and ranking on verified evidence, team roles, CV access only for applicants, candidate-controlled result sharing |
| AI interviews | Voice interview planned from the redacted CV and job (Bangla/English), Groq Whisper transcription, Gemini TTS voice, device/voice/face proctoring, a low-resolution recording deleted after 3 days; the admin decides what the company sees. **The AI never scores** |
| Live interviews | Built-in WebRTC video room with WebSocket signalling, optional transcript and advisory integrity events |
| Agents and MCP | Role-scoped copilots (candidate coach, hiring copilot, admin governance) with draft-only output and an approval queue; read-only MCP server (5 tools, 2 resources) over stdio and Streamable HTTP |
| Admin | Accounts, companies and jobs moderation, question governance, assessment/integrity/interview review, AI usage and budget, append-only audit log |
| Privacy | Consent screens, PII redaction before every LLM call, tenant-scoped data, export and account deletion, hourly retention purges |

### AI stack

- **LLMs:** hosted APIs, chosen by configuration with automatic failover: Groq `openai/gpt-oss-120b`,
  DeepSeek `deepseek-chat`, Gemini `gemini-2.5-flash`; OpenAI `gpt-4o-mini` and xAI `grok-3-mini` are supported.
  Temperature 0, JSON output validated against a schema, input/output token caps, a spend ledger
  ($2 / 60 days for agents) and deterministic fallbacks when every provider fails ([`docs/AI_PROVIDERS.md`](docs/AI_PROVIDERS.md)).
- **Speech:** Groq `whisper-large-v3-turbo` (speech-to-text) and Gemini TTS (interview voice), with browser fallbacks.
- **On-device models:** MediaPipe Face Landmarker and EfficientDet-Lite0 object detector, and `@vladmandic/face-api`
  for the identity check. They run in the candidate's browser; no exam video leaves the device.
- **Retrieval:** a skill → topic → question knowledge graph (Neo4j, optional) and keyword search (Meilisearch or
  PostgreSQL full text), fused with reciprocal-rank fusion and a deterministic quota selector.
- **Not used:** dense embeddings, a vector database, fine-tuning and locally hosted LLMs.

## Production status

| | |
|---|---|
| Hosting | Google Cloud Run (single container: React build + FastAPI, security headers from `serve.py`) and Neon PostgreSQL; `/api/health` liveness and `/api/ready` readiness |
| Database | psycopg 3 pool with connection checks, recycling, a 10 s wait for Neon wake-up and `503 database_busy` + `Retry-After` under overload |
| CI on every push | Backend tests on SQLite **and** PostgreSQL 16 with a 78% coverage floor; frontend lint, unit tests and build; Playwright on Chromium, Firefox and WebKit; blocking `pip-audit` for high/critical advisories |
| Latest local run (15 Dec 2026) | Backend **574 passed, 1 skipped**; frontend unit **130 passed**; CI also runs 94 Playwright end-to-end tests |
| QA | SQA rounds SB-001..SB-011, IS-01..IS-17 and IS-01..IS-13 fixed with regression tests ([`docs/SQA_REMEDIATION.md`](docs/SQA_REMEDIATION.md)); system inspection report ([`docs/SkillBridge_Inspection_Report_2026-12-03.md`](docs/SkillBridge_Inspection_Report_2026-12-03.md)) |
| Security | PBKDF2 passwords, hashed sessions with revocation, Google sign-in with server-side token verification, parameterised SQL, tenant scoping, rate limits, SSRF-hardened scraper, answer keys never serialised (`engine.public_question`) |

**Known limitations:**
- **Validation:** no real-employer pilot, fairness/adverse-impact study or score-validity study yet.
- **Synthetic content:** the seed question bank and demo employers are synthetic and labelled MOCK.
- **Not built yet:** Alembic migrations, dense-embedding retrieval, an executable code sandbox, enterprise SSO, upload virus scanning and live payments.
- **Two-step verification:** turned off by product decision.

Full list and next steps: [`docs/PRD_IMPLEMENTATION_STATUS.md`](docs/PRD_IMPLEMENTATION_STATUS.md).

## Tech stack and layout

- **Frontend:** React 18 + Vite, Bangla/English UI, `node:test` unit tests, Playwright end-to-end tests
- **Backend:** FastAPI + Pydantic v2, PostgreSQL via psycopg 3 (SQLite for tests and light local runs when `DATABASE_URL` is unset)

```
backend/   main.py (API, auth, CV, attempts) · engine.py (scoring, redaction, SQL sandbox, trust label)
           enterprise.py (company/admin workspaces) · graphrag.py (question selection) · assessment_workflow.py (review states)
           ai_providers.py + ai_routing.py (LLM providers, failover, budget) · ai_interview.py + interview_integrity.py (voice AI interview)
           live_interview.py (WebRTC room) · agent_*.py (copilots) · mcp_server.py + mcp_tools.py (MCP) · cv_store.py · storage.py · prompts/ · tests/
frontend/  src/App.jsx · candidate, company and admin workspaces · VoiceInterview.jsx + interviewMachine.js · LiveInterviewRoom.jsx
           DocumentationPage.jsx (/doc) · i18n.js (EN/BN) · tests/ · tests/e2e/
Dockerfile (Cloud Run) · docker-compose*.yml · render.yaml · .env.example · .github/workflows/ci.yml · docs/
```

## Run locally

```bash
cp .env.example .env          # SECRET_KEY must be >= 32 random characters outside local runs; change POSTGRES_PASSWORD
docker compose up --build     # PostgreSQL + API + nginx
# open http://localhost:8080   (health check: http://localhost:8080/api/health)
```

Without Docker:

```bash
cd backend && pip install -r requirements.txt && DB_PATH=./dev.db uvicorn main:app --reload      # :8000
cd frontend && npm install && npm run dev                                                         # :5173 (proxies /api)
```

For scanned PDF CVs outside Docker, install Tesseract OCR and the language packs in `TESSERACT_LANG`
(default `eng+ben`); the Docker images include them. More: [`docs/LOCAL_DEVELOPMENT.md`](docs/LOCAL_DEVELOPMENT.md).

## Deploy

### Google Cloud Run (production)

Build the root `Dockerfile` (SPA + API in one image), deploy it to Cloud Run, keep configuration in Cloud Run
environment variables / Secret Manager and point `DATABASE_URL` at Neon's **pooled** connection string.
Step-by-step instructions and the recommended concurrency, instance and pool settings are in
[`docs/GCP_DEPLOYMENT.md`](docs/GCP_DEPLOYMENT.md). Compute Engine VMs can use `docker-compose.gcp.yml` (Caddy HTTPS) instead.

### Alternatives

- **Vercel + Render:** Render builds `backend/Dockerfile` from `render.yaml` (API only; set `DATABASE_URL` to Neon);
  Vercel hosts `frontend` with `VITE_API_BASE_URL` pointing at the API, and the API's `CORS_ORIGINS` must list the Vercel origin.
- **Any Docker host:** `docker compose up -d --build` behind HTTPS (Caddy, Traefik or Cloudflare) on port 8080.

Topology, backups, retention, CSP and secret rotation: [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

### Create the first admin

Run `python create_admin.py` in the backend container (Cloud Run job, Render shell or `docker compose exec`), enter
your own email and a unique password. No admin credential exists in the repository.

### Production settings

- `ENV=production` (the default behaviour): debug tokens and demo seeding are blocked.
- `SECRET_KEY`: at least 32 random characters and stable; it signs sessions and Skill Passports.
- `DATABASE_URL`: Neon PostgreSQL. Never SQLite on an ephemeral filesystem. Keep `STORAGE_BACKEND=database` (or `s3`).
- `PG_POOL_MAX`, `PG_POOL_TIMEOUT_SECONDS` (10), `WEB_CONCURRENCY`: keep instances × workers × pool below the database limit.
- `TRUSTED_PROXY_HOPS=1` behind one proxy, so rate limits and audit see the real client IP.
- `RETEST_COOLDOWN_HOURS=336` for the 14-day retake cooldown.
- `SMTP_HOST`, `SMTP_FROM` (+ port/user/password) for password reset and notification email.
- `GOOGLE_CLIENT_ID` for Google sign-in.
- LLM providers: `AI_PROVIDER`, `AI_PROVIDER_FALLBACKS`, `AI_COMPLEX_PROVIDER` and the matching `*_API_KEY` / `*_MODEL`.
  Keys stay on the backend, never in Vite variables. Without a provider the offline CV parser and deterministic fallbacks are used.
- `GROQ_API_KEY` (Whisper), `GEMINI_TTS_MODEL`, and S3 settings if interview audio should be kept.
- `SEED_QUESTION_BANK_ON_BOOT=false` after the first deploy.

Every variable is documented in `.env.example`.

## Candidate journey

1. Sign up (email/password or Google) and accept the consent screen.
2. Upload a CV. Review what was redacted and the AI-drafted profile, edit it, confirm skills.
3. **Skill Journey → Initial exam**: models load, then camera, microphone, entire screen, full-screen, consent and the
   face check. The 40-question exam has a 2,400-second server budget; answers stay hidden.
4. MCQ-only provisional feedback appears immediately; descriptive answers wait for review.
5. An admin approves the academic marks and the honesty review (either order). Only then is the result published,
   the learning plan refreshed and a Skill Passport issued automatically.
6. Learn from the cited resources, then take a **Profile retake** once the cooldown and review allow it.
7. Share or revoke the passport, apply to jobs, choose per application whether the employer sees results.

Details: [`docs/ASSESSMENT_REVIEW_WORKFLOW.md`](docs/ASSESSMENT_REVIEW_WORKFLOW.md).

## Assessments and GraphRAG

The relational, curator-governed `question_bank` is the source of truth. GraphRAG **selects and assembles approved
questions**; it never writes questions or answers at exam time.

```
Redacted CV
   └─ spaCy tokenization + explicit skill alias extraction
        └─ Pydantic CVSkill schema + candidate skill confirmation
             └─ Assessment planner / quota validation
                  ├─ Keyword recall: Meilisearch, or PostgreSQL full text
                  └─ Knowledge graph: Skill → RELATED_TO → Topic → HAS_QUESTION (Neo4j, optional)
                       └─ Reciprocal-rank fusion + deterministic quota selection
                            └─ Approved question-bank snapshot → Assessment attempt
```

- **Blueprints:** fundamentals across DSA, OOP, Networking, Coding, Database and Critical Thinking with a
  40/30/30 Easy/Medium/Hard split (nearest whole-question allocation), plus questions per confirmed CV skill.
  Skills resolve through one taxonomy (`content.TAXONOMY`), so "Django", "React" or "Power BI" map to the same
  canonical ids everywhere. A confirmed skill without a full approved quota is reported as `question_bank_pending`,
  never silently dropped; a missing fundamental quota fails closed.
- **Scoring:** MCQs and SQL questions with a canonical reference query are graded automatically (SQL against two
  generated datasets). Coding, scenario and descriptive answers get an advisory draft that is stored as
  `pending_approval`; an administrator must approve or edit it, and every edit is audited. GraphRAG results use a
  60% fundamentals / 40% CV-skills scorecard.
- **Auditability:** each blueprint stores question ids, CV skill evidence, covered/pending skills, the retrieval trace
  (keyword rank, graph rank, selection reason), provider status and `retrieval_ms`.
- **Question bank:** admins create or import questions with category, difficulty, type, answer key/reference, rubric
  and time allocation, then mark reviewed questions Active. Admin → Question Governance shows readiness and per-skill
  coverage and has **Rebuild search + graph index**.
- **Seed bank:** `seed_graphrag_questions.py` adds 100 synthetic questions (60 fundamentals, 40 across Python, Git,
  AI & ML and SQL) with stable ids and `ON CONFLICT DO NOTHING`. `backend/start.sh` runs it in the background after
  `/api/health` answers when `SEED_QUESTION_BANK_ON_BOOT=true`. Do not seed a live bank unless you want these questions active.
- **External services (optional):** `MEILISEARCH_URL`, `MEILISEARCH_API_KEY`, `MEILISEARCH_QUESTION_INDEX`,
  `NEO4J_URI`, `NEO4J_USERNAME`, `NEO4J_PASSWORD`, `NEO4J_DATABASE`, `SPACY_MODEL` (`blank:en` by default). Without
  them the selector uses PostgreSQL / deterministic filtering and reports the active provider.

Main endpoints:

| Endpoint | Purpose |
|---|---|
| `POST /api/assessment/initial-blueprint` | Initial exam blueprint after CV skill confirmation |
| `POST /api/assessment/blueprint`, `GET /api/assessment/blueprint/{id}` | Profile retake blueprint and its readiness |
| `GET /api/skill-journey` | Canonical skills with verified, ready, pending-review and question-bank-pending status |
| `POST /api/attempts` with `{"blueprint_id": "..."}` | Start or resume the official attempt |
| `POST /api/attempts/{id}/answer`, `/navigate`, `/submit` | Save answers (correctness hidden), move, submit |
| `POST /api/admin/attempts/{id}/evaluate` | Advisory descriptive-answer drafts (admin only) |
| `PATCH /api/admin/attempts/{id}/evaluations/{question_id}` | Edit awarded marks with a note |
| `POST /api/admin/attempts/{id}/review` | Approve, request information or invalidate |
| `GET /api/admin/assessment/graphrag/status`, `POST .../reindex` | Readiness and index maintenance |

## Exam proctoring (advisory)

Every exam is proctored ([`docs/PROCTORED_EXAM.md`](docs/PROCTORED_EXAM.md)):

- **Before start:** camera, microphone, entire-screen sharing (tab/window sharing is rejected where the browser
  reports the surface), full-screen, monitoring consent and an on-device face check against the profile photo (a
  mismatch can be continued with an acknowledgement and goes to a human reviewer). Start stays disabled until the face
  and phone models have loaded.
- **During the exam:** MediaPipe face analysis (face absent, several faces, rough head/gaze direction) and phone
  detection run in the browser. Clipboard, focus, visibility, full-screen and screen-share events are recorded;
  copy/paste is blocked outside the SQL editor. Losing screen sharing or full-screen disables answering until restored.
- **Server controls:** server-owned deadline and per-question timing; per-attempt session tokens (resuming invalidates
  older tabs); event allowlist, monotonic sequence numbers with replay/gap rejection, rate limits; 10-second heartbeat
  with gap detection; IP changes recorded as review signals.
- **Evidence:** a JPEG snapshot (≤180 KB, at most 20 per attempt) only when an alert fires, kept for
  `EVIDENCE_RETENTION_DAYS` (default 30, 1–90) and purged hourly.
- **Outcome:** an advisory 0–100 honesty score and a trust label (High / Medium / Needs review), reviewed and
  editable by an admin. They never change technical marks or fail anyone automatically; candidates can appeal.

**Limits:** a browser cannot prove there is no second device, prevent screenshots or stop a determined user from
forging client telemetry. During exams no screen or camera video is recorded and microphone audio is never stored
(only a loudness level is measured on the device). These controls are deterrents and review signals, not proof of misconduct.

## AI voice interviews

A company shortlists an applicant and chooses **Manual / Zoom** (link, time, note) or an **AI interview**. The
candidate answers by voice from the Assessments page; a platform admin reviews every interview before the company sees it.

- **The AI only asks questions.** It never scores, judges or fails anyone; admin marks (1–5) are entered by a person.
- **Questions from the real CV:** one planning call uses the job and the candidate's redacted profile and CV (names,
  emails and phone numbers are removed first), then one follow-up decision per answer. Outputs are schema-validated
  and fall back to deterministic CV- or job-based questions, so a provider outage never blocks the candidate. Company
  "must ask" questions are inserted at fixed positions the LLM cannot remove.
- **Voice:** questions are spoken with Gemini TTS (browser `speechSynthesis` as fallback; the text is always shown),
  Bangla (`bn-BD`) or English per invite. Answers are recorded (Opus WebM, ≤3 minutes, ≤5 MB) and transcribed by Groq
  Whisper, with browser speech recognition as preview and fallback. Audio is kept only in S3-compatible storage
  (`STORAGE_BACKEND=s3`); otherwise the session runs transcript-only and the UI says so.
- **State machine:** `frontend/src/interviewMachine.js` never asks while listening; listening ends on **Done** or a
  6-second silence with a cancellable countdown.

**Proctoring (levels `off`, `light`, `standard`, `strict`, rules `interview-proctor-v2` in
`backend/interview_integrity.py`):**
- **Before question 1:** device and permission checks, a calibration pose, one baseline photo, a full-screen test,
  and a strict-level screen-share test.
- **During the interview:** on-device face analysis (face absent, several faces, head turned, gaze pattern), phone
  detection, second display, sound while not answering, microphone or camera loss, second tab.
- **Severity:** always recomputed on the server.
- **Advisory honesty score:** 100 − 10 per flag point, with dismissed flags excluded and the score capped at 40
  after a confirmed high flag. The admin approves, rejects or edits it; it never changes interview marks.

**Recording and sharing:**
- **Recording:** with the camera on, the interview is recorded at 320×240, 10 fps (~90 kbit/s video + 24 kbit/s
  audio) and uploaded in 10-second pieces. The candidate is told in the consent text and sees a REC badge.
- **Deletion:** the recording is deleted `AI_INTERVIEW_VIDEO_RETENTION_DAYS` (default 3) after the interview, never
  later than `AI_INTERVIEW_VIDEO_MAX_DAYS` (7).
- **What the company sees:** only "integrity review completed", unless the admin shares the video and/or the
  integrity report (reviewed honesty score, trust label, confirmed flags with snapshots). The baseline photo,
  dismissed flags and reviewer notes are never shared.
- **Retention:** snapshots ≤150 KB, EXIF stripped, kept `AI_INTERVIEW_SHOT_RETENTION_DAYS` (30) and held during
  review or appeal. Sessions are kept `AI_INTERVIEW_RETENTION_DAYS` (90). Account deletion and `/api/me/export`
  cover interviews, flags and transcripts.

| Role | Endpoints (`backend/ai_interview.py`) |
|---|---|
| Company | `POST /api/company/applications/{id}/shortlist`, `POST .../interview`, `GET .../interview/result`, `GET .../interview/recording/{segment}` (when shared) |
| Candidate | `GET /api/interviews`, `POST /api/interviews/{id}/consent`, `/start`, `/answer`, `/recording/chunks` |
| Admin | `GET /api/admin/interviews`, `GET/PATCH .../{id}`, `POST .../{id}/decision`, `POST .../{id}/honesty`, `PATCH .../{id}/sharing`, `GET .../{id}/recording/{segment}` |

## Live video interviews

`backend/live_interview.py` and `frontend/src/LiveInterviewRoom.jsx` provide a scheduled company ↔ candidate video
room: WebRTC media, WebSocket signalling (`/api/live-interviews/{id}/ws`) with short-lived tickets, configurable ICE
servers, consent, an optional transcript and advisory integrity events summarised for the company.

## CV storage and sharing

- A **PDF version of every CV is stored in the database** (`cv_files`): PDFs byte-for-byte, DOCX/TXT/pasted CVs as
  a generated rendering. The original upload stays in the configured storage backend with per-user pruning.
- **Admins** can open a candidate's CV, profile, extracted skills, scores, passport and applications.
- **Companies** can open a CV **only when that candidate applied to one of their jobs** (other companies get `404`).
  Scores and the passport stay behind the candidate's per-application sharing switch.
- Account deletion removes CV files, extractions and stored files.

## What is real and what is demo content

| Area | Status |
|---|---|
| Scoring from stored answer keys, SQL sandbox (SELECT-only, authorizer, operation limit) | Real. No Python execution sandbox |
| PII redaction before AI | Real (regex + name heuristics; not perfect) |
| CV-to-profile extraction | Real: LLM with failover and schema validation; offline parser fallback |
| GraphRAG question selection | Real retrieval over the approved bank; the seed bank is **synthetic** |
| Descriptive-answer similarity | Token cosine + sequence similarity, **not** embeddings; advisory, admin approval required |
| Proctoring, honesty score, trust label | Real, on-device inference; advisory only |
| Skill Passport | Real: HMAC-signed (server secret, not public-key), revocable, public verify page |
| AI voice interviewer | Real; asks questions only, never scores |
| Live video room | Real (WebRTC) |
| Agent copilots and MCP server | Real; draft-only copilots, read-only MCP (off by default, `MCP_ENABLED`) |
| Demo employers, jobs and candidates | **MOCK**, created only by opt-in seeders that refuse `ENV=production` |
| Learning resources | Curated catalogue labelled as curated; admins review new resources |
| Bangla | Interface, explanations and AI interviews; assessment question text is English |
| Billing | Invoice records only; live checkout is disabled |
| Two-step verification | Turned off by product decision (routes kept) |
| Not built yet | Dense-embedding retrieval, enterprise SSO, virus scanning, Alembic migrations |

## Tests and quality gates

`cd backend && python -m pytest -q tests` covers redaction, the SQL sandbox (including DROP and infinite recursion),
grading on hidden datasets, retake freshness, the trust label, learning-path honesty, signing, proctoring and session
controls, tenant isolation, MCP, AI and live interviews, recordings and retention, CV upload robustness and
database-pool safety. Run it before every commit (`AGENTS.md`).

| Gate (CI, every push and pull request) | Local equivalent |
|---|---|
| Backend tests + coverage (SQLite) | `cd backend && python -m pytest -q tests --cov=. --cov-fail-under=78` |
| Backend tests on PostgreSQL 16 | `backend-postgres` job |
| Frontend lint / unit tests / build | `cd frontend && npm run lint && npm test && npm run build` |
| End-to-end (Playwright: Chromium, Firefox, WebKit; API mocked) | `cd frontend && npx playwright install && npx playwright test` |
| Dependency audit | `pip-audit` (high/critical blocking), `npm audit --audit-level=high` |

## Compliance notes

Not legal advice. Confirm privacy and employment-AI obligations with counsel for each market, and check third-party
resource terms before adding content.

## Documentation

| Document | Contents |
|---|---|
| [`docs/GCP_DEPLOYMENT.md`](docs/GCP_DEPLOYMENT.md) | Cloud Run / Compute Engine deployment and Neon pool settings |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Topology, environment, health, backups, retention, CSP, secret rotation, scaling |
| [`docs/PRD_IMPLEMENTATION_STATUS.md`](docs/PRD_IMPLEMENTATION_STATUS.md) | What is delivered, known limitations, next work |
| [`docs/ASSESSMENT_REVIEW_WORKFLOW.md`](docs/ASSESSMENT_REVIEW_WORKFLOW.md) | Exam setup, review, publication, appeals |
| [`docs/PROCTORED_EXAM.md`](docs/PROCTORED_EXAM.md) | Exam proctoring rules and flow |
| [`docs/AI_PROVIDERS.md`](docs/AI_PROVIDERS.md) | LLM providers, routing and fallbacks |
| [`docs/AGENT_PLATFORM.md`](docs/AGENT_PLATFORM.md), [`docs/AI_AGENT_FEATURES.md`](docs/AI_AGENT_FEATURES.md) | Copilots, tools and approval queue |
| [`docs/MCP_IMPLEMENTATION_REPORT.md`](docs/MCP_IMPLEMENTATION_REPORT.md) | MCP server, tools and transports |
| [`docs/SQA_REMEDIATION.md`](docs/SQA_REMEDIATION.md), [`docs/SkillBridge_Inspection_Report_2026-12-03.md`](docs/SkillBridge_Inspection_Report_2026-12-03.md) | QA findings and fixes |
| [`docs/LOCAL_DEVELOPMENT.md`](docs/LOCAL_DEVELOPMENT.md), [`docs/WORKSPACE_UI_QA.md`](docs/WORKSPACE_UI_QA.md) | Local setup and UI verification |
