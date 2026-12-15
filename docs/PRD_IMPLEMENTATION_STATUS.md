# Production implementation status

Status of the TalentForge platform on `main` (December 2026). The live service runs on
Google Cloud Run with Neon PostgreSQL. Earlier branch-by-branch notes are in the git history.

## Delivered and running in production

**Platform**
- FastAPI + PostgreSQL (psycopg 3 connection pool with health checks and recycling); SQLite only for tests and local runs.
- Single-container Cloud Run image (`Dockerfile`, `serve.py`) with CSP, HSTS and Permissions-Policy headers; liveness `/api/health` and readiness `/api/ready`.
- Roles: candidate, company (Owner, Recruiter, Hiring Manager, Viewer) and permission-scoped platform admins; admin accounts are never self-assigned.
- Sign-in with email/password or Google (server-side ID-token verification); SMTP password reset; session list and revocation. Two-step verification is turned off by product decision.
- Rate limits on authentication, attempt events, AI and upload endpoints; append-only audit log; tenant-scoped company queries.

**Candidate**
- CV upload (PDF/DOCX/TXT/MD), OCR for scanned PDFs (English + Bangla), PII redaction, schema-validated AI profile draft with an offline parser fallback, candidate confirmation.
- Proctored Initial exam and Profile retakes assembled from the approved question bank (GraphRAG-assisted selection), server-owned timers, SQL sandbox.
- Results after academic **and** honesty review, learning plan from reviewed resources, signed and revocable Skill Passport, appeals.
- Job marketplace, applications with candidate-controlled result sharing, AI interviews, live interviews, notifications, data export and account deletion.

**Company**
- Organisation verification, job drafts with review-gated publishing and deadlines, applicant pipeline and stages, evidence-based ranking, notes, team access.
- Shortlist → AI voice interview (planned from the redacted CV and job; the AI never scores) or built-in live video room (WebRTC).
- Interview results, video and integrity report only when an admin allows it.

**Admin**
- Accounts, companies and jobs moderation; question governance and GraphRAG index; assessment and integrity review; interview review, honesty score and sharing; AI usage and budget; audit.

**AI and integrations**
- Hosted LLM providers with failover (Groq, DeepSeek, Gemini; OpenAI and Grok supported), JSON schema validation, token caps, a spend ledger.
- Groq Whisper speech-to-text and Gemini TTS for interviews; on-device MediaPipe/face-api vision models for proctoring.
- Role-scoped agent copilots with a draft approval queue; read-only MCP server (stdio and Streamable HTTP).

**Quality**
- CI on every push:
  - backend tests on SQLite and PostgreSQL 16, 78% coverage floor
  - frontend lint, unit tests and build
  - Playwright on Chromium, Firefox and WebKit
  - blocking `pip-audit` for high/critical advisories
- SQA rounds SB-001..SB-011, IS-01..IS-17 and IS-01..IS-13 fixed with regression tests (`SQA_REMEDIATION.md`).

## Known limitations and next work

| Area | Current state | Next step |
|---|---|---|
| Validation | No real-employer pilot, fairness/adverse-impact study or score-validity study | Controlled pilot with measured screening time and reviewer agreement |
| Content | Seed question bank and demo employers are synthetic and labelled MOCK | Curated production question bank per role |
| Schema changes | Additive, idempotent migrations at start-up; no Alembic | Alembic migrations |
| Retrieval | Knowledge graph + keyword search; no dense embeddings | Measure recall, then consider pgvector |
| Code questions | Graded from stored references with human review; no executable sandbox | Isolated code-execution sandbox |
| Payments | Invoice records only | Payment provider with idempotent webhooks |
| Enterprise | No SAML/OIDC SSO, no upload virus scanning | Add both before enterprise customers |
| Operations | Structured JSON logs and Cloud Error Reporting; backup procedure documented (`OPERATIONS.md`) | Metrics/tracing dashboards and scheduled restore drills |

## Safety and correctness decisions
- Integrity events are review signals, not proof of cheating or automatic failure.
- No inference of honesty, ability, personality or intent from facial expression, voice tone, blinking or demographic traits.
- Candidate result sharing is opt-in and revocable.
- Seeded identities, companies and jobs are synthetic and labelled as demo content; seeding refuses to run with `ENV=production` and never ships a hardcoded password.
