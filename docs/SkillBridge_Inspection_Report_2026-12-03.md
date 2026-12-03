# SkillBridge / TalentForge — Full System Inspection Report

**Date:** 3 December 2026
**Code inspected:** `main` at `b12e763` (after `git pull`)
**Scope:** backend (FastAPI, ~23.7k lines of Python), frontend (React 18 + Vite, ~33.9k lines), deployment configuration, automated tests, and cross-browser acceptance.
**Method:** I ran every automated suite, ran the end-to-end (e2e) suite in a five-profile browser matrix, and did four parallel code reviews (security and correctness, non-functional and operations, UI/UX and accessibility, browser compatibility). Findings marked **✔ re-verified** were confirmed a second time by reading the code directly. All other findings were checked against the code by the reviewer who found them, with a file and line cited.

> This report lists security findings (for example the MFA weakness SEC-01). The Critical and High items were fixed in `4835bde` before this copy was added to the repository.

> **Status (updated after remediation):** this is the inspection snapshot taken at `b12e763`.
> Most findings were fixed in commit `4835bde` ("Context-aware AI interview, Postgres GraphRAG,
> security and browser fixes"). Two-step login and email verification were then permanently
> disabled by product decision, so SEC-01 no longer applies. Still open by design: NFR-03
> (migrations tool), NFR-05 (object storage), NFR-20 / UI-11 (splitting large files), UI-10
> (design-system consolidation); partly open: UI-05 (some admin/agent text English-only),
> A11Y-07 (search combobox), and the Starlette/MCP advisories pending a FastAPI upgrade.

---

## 1. Executive summary

The platform has a strong foundation:
- Parameterized SQL throughout.
- Revocable HMAC sessions and PBKDF2 at 600k iterations.
- Tenant-scoped queries.
- A server-owned exam timer and idempotent grading.
- Advisory-only integrity labels.
- Careful media cleanup.
- 394 backend tests and 68 frontend unit tests, all passing.
- Backend code coverage of 83%.

Before the platform can be called "industry grade", these issues need to be fixed:

| # | Theme | Why it matters |
|---|---|---|
| 1 | **MFA can be reset with only a password** (SEC-01) | Defeats two-factor authentication on admin and company-owner accounts. |
| 2 | **Answer keys go back to candidates** in their result (SEC-02) | Breaks the AGENTS.md rule and leaks the shared question bank. |
| 3 | **AI marks silently become the "human" interview score** (SEC-03) | Breaks "AI assists, humans decide". Companies are told the marks are human-only. |
| 4 | **Exams work fully only on desktop Chrome/Edge** (BRW-01…06) | Safari before 18.4 cannot record interview answers. Firefox is likely blocked by the entire-screen check, yet the UI tells users to use Firefox. iPhone users see a disabled Start button with no reason given. |
| 5 | **Production runs untested Postgres code paths and has no migration system** (NFR-02, NFR-03) | Schema changes and Postgres-only bugs reach production without being caught. |
| 6 | **Insecure defaults when `ENV` is not "production"** (SEC-05) | A deployment built from `.env.example` returns password-reset tokens in the API response. |
| 7 | **Accessibility gaps** (A11Y-01…08) | Modals without focus management, form borders at 1.59:1 contrast. This blocks WCAG 2.2 AA sign-off. |

### Findings by severity

| Area | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| Security and backend correctness (SEC) | 1 | 4 | 7 | 10 | 22 |
| Non-functional and operations (NFR) | 0 | 4 | 16 | 6 | 26 |
| Frontend functional (FUNC) | 0 | 2 | 7 | 4 | 13 |
| UI/UX, accessibility and i18n (UI, A11Y) | 0 | 4 | 10 | 6 | 20 |
| Browser compatibility (BRW) | 2 | 4 | 9 | 6 | 21 |
| Testing and QA process (TEST) | 0 | 2 | 4 | 1 | 7 |
| **Total** | **3** | **20** | **53** | **33** | **109** |

---

## 2. Test execution results

| Suite | Command | Result |
|---|---|---|
| Backend unit and API | `pytest -q tests --cov` (Python 3.12) | **394 passed, 1 skipped, 0 failed**, in 132 s |
| Backend coverage | `--cov=.` | **83% overall.** Gaps: `import_question_bank.py` 0%, `mcp_server.py` 28%, `seed_graphrag_questions.py` 27%, `agent_tools.py` 54%, `storage.py` 63%, `agent_specialists.py` 68%. |
| Frontend unit | `npm test` (node:test) | **68 / 68 passed** |
| Frontend lint | `npx eslint src` | **0 problems** |
| Frontend build | `vite build` | **Succeeded.** It warns about chunks over 500 kB (see NFR-24). |
| Frontend dependency audit | `npm audit --omit=dev` | **0 vulnerabilities** |
| Backend install on Python 3.14 | `pip install -r requirements.txt` | **Failed.** `spacy==3.8.5` has no 3.14 wheel and that version is yanked (TEST-05). |

### 2.1 Browser matrix (Playwright e2e, 67 tests per profile, API mocked)

| Profile | Passed | Failed | Notes |
|---|---|---|---|
| Chromium desktop (1440×1000) | **67** | 0 | |
| Chromium mobile (390×844, touch) | **67** | 0 | |
| WebKit desktop (Safari engine) | 53 | **14** | Every exam-setup test fails, see below. |
| WebKit iPhone (390×844, touch) | 53 | **14** | Same 14 tests. |
| Firefox desktop | not run | — | Firefox would not start on this Windows machine (`spawn UNKNOWN`, probably blocked by OS application control). This is an environment problem, not an app failure. Run it on Linux CI. |

**Why the 14 WebKit tests fail:** headless WebKit has no `navigator.mediaDevices`. The test mocks assign `navigator.mediaDevices.getUserMedia = …`, which throws. In the page, the exam setup then shows the raw JavaScript error *"undefined is not an object (evaluating 'navigator.mediaDevices.getUserMedia')"* in an alert. That exposes two separate problems:
- a test-harness gap: the mocks assume Chromium (TEST-02);
- a real app defect: `useExamDevices.js:26,63` and `useCameraStream.js:24` don't check that `mediaDevices` exists before using it (BRW-07). Any browser or webview without `mediaDevices`, or a page served over plain HTTP from a LAN address, shows candidates the raw engine error.

Everything outside the exam setup (accounts, notifications, workspaces, profile uploads, admin screens, credentials, mobile navigation) **passed on WebKit desktop and the iPhone viewport.**

---

## 3. Prioritized remediation roadmap

**Sprint 0 (do immediately, before any further production use)**
1. SEC-01: require an authenticated session plus the current TOTP to re-enrol MFA.
2. SEC-02: run `strip_key_material` inside `candidate_result`.
3. SEC-03 / UI-03: stop auto-filling AI marks on approve, and label where each mark came from.
4. SEC-05: make the default fail closed (`ENV=production` unless development is set explicitly).
5. SEC-04: clear the password and revoke sessions when a Google sign-in links to an account whose email was never proven.
6. FUNC-01: reset the recorder's last-answer blob between answers, so audio from a previous question is never uploaded again.

**Sprint 1 (browser acceptance and reliability)**
- BRW-01 (MediaRecorder format), BRW-02 (Firefox `displaySurface`), BRW-03 and BRW-07 (feature guards and reasons when Start is disabled), BRW-05 (self-host the vision models), BRW-06 (speech-recognition restart loop).
- FUNC-02 (proctor listener leak).
- NFR-01 (blocking routes and liveness), NFR-02 (Postgres in CI), NFR-12 (logging config).
- TEST-01 / TEST-02 (Firefox and WebKit in CI, browser-agnostic media mocks).

**Sprint 2 (quality and compliance)**
- Alembic migrations (NFR-03), object storage for media (NFR-05, NFR-06), retention purges (NFR-14), and narrowing the CSP and token storage (NFR-04).
- Accessibility pass (A11Y-01…08), finishing i18n (UI-05), defining the browser floor (BRW-10).

**Sprint 3+ (maintainability)**
- Split `main.py`, `enterprise.py`, `App.jsx` and `AdminConsole.jsx`.
- Consolidate the design system (UI-10).
- Observability stack, backup automation, tenant-isolation matrix.

---

## 4. Security and backend correctness (SEC)

| ID | Sev | Location | Issue | Failure scenario | Recommended fix |
|---|---|---|---|---|---|
| SEC-01 ✔ re-verified | **Critical** (High if MFA is turned off) | `backend/main.py:1190-1212` (`/api/auth/mfa/enroll`), `:1215`, `:1228` | Enrolling needs only email and password, and no session. It overwrites `mfa_secret`, sets `mfa_enabled=0` and returns a new secret plus a challenge. | An attacker who knows only an admin's password calls enroll, then logs in (MFA is now off) or completes `/mfa/verify` with the secret they were just given. The owner's authenticator is silently replaced. | Require an authenticated session. If MFA is already on, require a valid current TOTP or recovery code. Never reset `mfa_enabled` before the new secret is confirmed. Require a TOTP to disable MFA too. |
| SEC-02 ✔ re-verified | High | `main.py:4840` (`candidate_result`), `:4911`, `:5543`; displayed at `App.jsx:3414` | `candidate_result` skips objective items (`continue`), so `correct_answer` (the MCQ key or reference SQL) and `explanation` are returned to the candidate. | Candidates collect the answer keys of the shared question bank. This violates "never return `answer`/`ref`". | Apply the existing `strip_key_material`, or allowlist the fields that may be returned. Add a regression test. |
| SEC-03 ✔ re-verified | High | `backend/ai_interview.py:2839-2841` (`_fill_marks_from_ai`), `:2895`, `:1852-1855` | Approving copies the LLM draft marks into every unmarked answer. The company sees `marks_are_human_review_only: True`. | An admin clicks Approve without marking anything, and a 100% LLM-graded score is presented as human-marked. Violates "AI assists, humans decide". | Require an explicit human mark per answered turn, or an explicit "accept AI drafts" action. Store and display where each mark came from. Correct the labels. |
| SEC-04 | High | `main.py:1144-1151`, `:977-984` | Password registration marks the email verified when verification is off (the default). A later Google sign-in links to that account and keeps the password. | Account pre-hijack: the attacker registers `victim@gmail.com` first, the victim later signs in with Google and uses the account, and the attacker keeps password access. | When linking to an account whose mailbox was never proven: clear `pw_hash`, revoke sessions and reset roles, or require the password before linking. |
| SEC-05 | High (depends on config) | `main.py:43`, `:974-984`, `:1307`, `:1352`, `:4540`; `docker-compose.yml`; `.env.example:86` | Any `ENV` other than `production` returns the reset token from `forgot-password` and a login token from `register`, honours the unlimited-exam emails, and skips MFA. | A compose deployment built from `.env.example` lets anyone reset any account. | Fail closed. Return tokens only when `ENV=development` or a `DEBUG_TOKENS` flag is set explicitly. Set `ENV=production` in the compose files. |
| SEC-06 | Medium | `ai_interview.py:2042-2052`, intro text at `:573-590` | The per-answer time limit ("up to 3 minutes") is enforced only in the browser. Client timestamps are stored, and transcripts can be typed in. | A candidate keeps a question open for hours, pastes a researched answer and backdates the timestamps. | Enforce `now - asked_at <= limit + grace` on the server, store server timestamps only, and show elapsed time to reviewers. |
| SEC-07 | Medium | `ai_interview.py:753` (`_decide_follow_up`), `:573`, `:2087` (TTS) | The candidate transcript reaches the LLM without `engine.redact`. The intro sent to Gemini TTS contains the candidate's first name. | PII goes to third-party LLM and TTS providers (AGENTS.md rule). | Redact the transcript, and use a name-free intro for TTS. |
| SEC-08 | Medium | `ai_interview.py:1110-1135` vs consent text at `:1930` | Raw voice audio goes to Groq Whisper, but the consent notice names only the browser vendor. | Undisclosed data processor (GDPR / PDPA exposure). | Name the server-side speech-to-text processor in the consent text, or make it opt-in. |
| SEC-09 | Medium | `ai_interview.py:1836-1859`; `enterprise.py:1671`, `:1020` | Companies receive the interview trust label, points, confirmed flags and the honesty score, while `company_assessment_summary` says integrity data is never sent to companies. | Companies may reject candidates in practice based on proctoring flags. | Decide one policy. At minimum, remove raw points and flags from company views. |
| SEC-10 | Medium | `main.py:3671`, `:3757`, `:3810`; `ai_routing.py:121` | CV extraction has no per-user rate limit, and the global AI budget is $2/month. | One user re-uploads repeatedly and disables AI extraction for everyone. | Add a per-user throttle using the existing `_rate_limit` helper. |
| SEC-11 | Medium | `enterprise.py:1602`, `:1628`; `ai_interview.py:244` | Applicants who withdrew are still visible to companies (CV download, shortlist, interview invite). | Privacy and consent violation. | Block withdrawn or terminal applications in `_company_app` and on the CV endpoints. |
| SEC-12 | Medium | `main.py:3584-3585`, `:3627`; `enterprise.py:3634` | Provider errors such as "Set OPENAI_API_KEY…", HTTP status codes and parser exceptions are returned to users. | Leaks internal details. | Map errors to generic codes and log the details on the server. |
| SEC-13 | Low | `ai_interview.py:1958-1970` | Two concurrent `/start` calls run two LLM plan generations, and the UNIQUE constraint then causes a 500. | Wasted cost and an error page. | Claim plan creation with a conditional UPDATE inside a transaction. |
| SEC-14 | Low | `main.py:5247-5285`, `:4672` | Exam state saves are read-modify-write with no version check. | Concurrent saves can drop answers. | Add a `state_version` compare-and-swap. |
| SEC-15 | Low | `main.py:1360-1380`, `:915` | Consuming a reset token is check-then-update, and email-verification tokens are stored in plaintext. | Double use under a race; tokens exposed if the database leaks. | `UPDATE … WHERE used IS NULL` with a rowcount check, and hash the verification tokens. |
| SEC-16 | Low | `main.py:519-542` | `TRUSTED_PROXY_HOPS=1` by default trusts `X-Forwarded-For` even when uvicorn is exposed directly. | IP-based throttles can be bypassed. | Default to 0, and document setting it per deployment. |
| SEC-17 | Low | `main.py:1067` | The per-email login lockout can be triggered by anyone. | Targeted denial of service on an account. | Combine the IP and email in the key, and add a CAPTCHA after N failures. |
| SEC-18 | Low | `main.py:1311-1318` | A Google-only account can set a password with just a session. | A stolen token becomes a permanent credential. | Require Google re-authentication or an email link. |
| SEC-19 | Low | `question_scraper.py:85-125` | DNS-rebinding window in the SSRF guard, and httpx honours proxy environment variables. | Possible SSRF to internal addresses. | Connect to the IP that was validated, and set `trust_env=False`. |
| SEC-20 | Low | `main.py:890`, `:911` | Recipient email addresses are written to logs. | PII in logs. | Log `email_fingerprint()` instead. |
| SEC-21 | Low | `main.py:4630-4645`, `graphrag.question_page` | A second question serializer exists besides `engine.public_question`, and MCQ correctness is computed in `main.py`. | Drift risk against the AGENTS.md rules. | Route everything through `engine.public_question` and `engine`. |
| SEC-22 | Low | `ai_interview.py:2869` | A platform admin's rejection tells the candidate "The company decided…". | Misleading notice. | Correct the wording. |

---

## 5. Non-functional: performance, reliability, operations (NFR)

| ID | Sev | Location | Issue and impact | Recommended fix |
|---|---|---|---|---|
| NFR-01 | High | `main.py:790` (`health`), all routes are sync `def` | Every route shares AnyIO's 40-thread pool. LLM calls hold a thread for up to 70 s, Whisper 45 s and TTS 40 s. About 40 concurrent interview or CV requests block everything, including `/api/health`, and Render restarts the container mid-interview. | Make `health` `async`. Move LLM, STT and TTS to async httpx or a job queue with polling. Size the thread limiter deliberately. |
| NFR-02 | High | `.github/workflows/ci.yml` (`DATABASE_URL: ""`) | CI runs on SQLite only. Production runs on Neon Postgres through a hand-written `?`→`%s` translation layer (`main.py:130-145`). | Add a CI job with a `postgres:16` service that runs the full suite. |
| NFR-03 | High | `main.py:5816`, `:5897`; `enterprise.py:1198, 2227, 3301, 3887, 4243`; `ai_interview.py:209` | No migration system. DDL and `ALTER` statements run at import time in about 12 modules, `init_db` runs twice per process, and it runs once per worker at the same time. Risk of deadlocks, no schema version, no rollback. | Adopt Alembic or numbered SQL files, applied once by a release step under `pg_advisory_lock`. |
| NFR-04 | High | `frontend/nginx.conf`, `frontend/vercel.json` CSP; `frontend/src/api.js:4-5` | A 7-day bearer token sits in `localStorage`. The CSP allows `unsafe-eval` and the whole of `cdn.jsdelivr.net`, plus `object-src blob:`. Vercel's `connect-src *.onrender.com` would let a script send data to any Render app. | Self-host the CDN assets, drop `unsafe-eval` if possible (keep `wasm-unsafe-eval`), set `object-src 'none'`, narrow `connect-src`, and consider httpOnly cookie sessions. |
| NFR-05 | Med-High | `storage.py`; `exam_evidence.image_data`; interview flag images | CVs, photos and exam snapshots (about 7 MB per attempt) are stored as Postgres `BYTEA`. Neon storage and backups fill quickly. | Use object storage (S3/R2) in production. |
| NFR-06 | Med-High | `requirements-cloud.txt` (boto3) is not installed by any Dockerfile; `storage.py:166-170` | `STORAGE_BACKEND=s3`, which `render.yaml` advertises, crashes. Interview audio can never be stored. | Install boto3 in the images and add a test that the S3 backend boots. |
| NFR-07 | Medium | `enterprise.py:1003-1015`, `:910-920`, `:3530`, `:2081`, `:2113`, `:3199` | N+1 queries and unbounded lists (company applications, jobs, admin question bank, verification queues). | Use JOINs or `IN (…)` batching, plus `_page()` limits. |
| NFR-08 | Medium | `main.py:637-673` (`current_user`) | 3 sequential queries per authenticated request, plus periodic UPDATEs. | One JOIN query, or a short-TTL cache. |
| NFR-09 | Medium | `mcp_tools.py:82`, `mcp_server.py:17`, `ai_interview.py:2092`, `ai_providers.py:996`, `main.py:752-777` | Rate limiter, MCP sessions, TTS cache and background sweeps are all per process. They break or duplicate with more than one worker or instance. | DB-backed limits, `stateless_http=True`, a single scheduler with a leader lock. |
| NFR-10 | Medium | `ai_interview.py:2157-2168` | The TTS cache can reach about 190 MB on a 512 MB instance, has no lock (`RuntimeError` under concurrency), and swallows errors without logging. | Cap it by bytes, add a lock, and log failures. |
| NFR-11 | Medium | `ai_interview.py:1122`, `:2139` | STT and TTS skip the AI budget and usage ledger. | Route them through `ai_routing` reserve/settle. |
| NFR-12 | Medium | whole backend | No logging configuration, so `log.info` output is lost. No structured logs, request IDs, metrics, tracing or error reporting. | JSON logging, request-ID middleware, Prometheus or OpenTelemetry, Sentry. |
| NFR-13 | Medium | `main.py:890`, `:911` | PII in logs (same as SEC-20). | Use fingerprints. |
| NFR-14 | Medium | `events`, `audit`, `auth_sessions`, `auth_throttle`, `password_resets`, `notifications` tables; interview purge at `ai_interview.py:1453` | No retention purge. Interviews never reviewed keep their transcripts forever. | Add TTL purges to the hourly job and define a cutoff for stale reviews. |
| NFR-15 | Medium | `ai_interview.py:2039-2058` | Audio is stored before the conditional UPDATE. On a double submit or crash the object is orphaned and never purged. | Store after the UPDATE, or record the key and delete it on failure. |
| NFR-16 | Medium | `main.py:596-607`; `ai_interview.py:302` | Login lockout and interview rate-limit counters are read-then-write, so parallel attempts lose increments. | Atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING`. |
| NFR-17 | Medium | `main.py:496` (`audit`) | The audit write is outside the business transaction and has no IP, request ID or tamper evidence. `/api/admin/audit-logs` has no test. | Write it in the same transaction, add context, and consider hash chaining. |
| NFR-18 | Medium | `docs/OPERATIONS.md` §5; `GCP_DEPLOYMENT.md:111` | Backups are documented but not automated, there are no restore drills, and the GCP `sb_data` volume is not backed up. | Scheduled `pg_dump` to off-site storage and a quarterly restore test. |
| NFR-19 | Medium | root `Dockerfile`, `serve.py`, `deploy/Caddyfile`, `nginx.conf` | Deployment configs drift. Single-container mode serves the SPA with no CSP, HSTS or Permissions-Policy. Port comments and HSTS settings are inconsistent. | One security-headers middleware, one CSP source, remove or label the stale Dockerfile. |
| NFR-20 | Medium | `main.py` (5.9k lines, 60 routes), `enterprise.py` (4.6k lines, 111 routes) | God files and circular imports (`enterprise` ↔ `main`). | Extract `db.py`, `auth.py`, `cv_parse.py` and `exams.py`, with an `APIRouter` per domain. |
| NFR-21 | Low-Med | supply chain | Python transitive dependencies are not locked or hashed, base images use floating tags, the dependency-audit CI job is `continue-on-error`, and heavy optional dependencies (spaCy, neo4j, meilisearch, PyMuPDF) are always installed on a 512 MB instance. | Use pip-tools or uv lock files, pin image digests, make the audit job blocking, and use optional extras. |
| NFR-22 | Low | `main.py:2045`; `/api/health` | Dead legacy Anthropic `llm_extract`. `llm_configured` looks at the wrong key and reveals configuration. | Remove both, or fix them. |
| NFR-23 | Low | schema | No foreign keys. SQLite runs without WAL or `busy_timeout`. | Add foreign keys gradually, and set the pragmas. |
| NFR-24 | Low | frontend build | The bundle is large: face-api **1.33 MB** (340 kB gzip), CodeWorkspace **567 kB**, main index **527 kB**, CSS **337 kB**. Three Google Font families block rendering. | Lazy-load face-api and CodeMirror only on exam routes, split vendor chunks, and self-host subsetted fonts. |
| NFR-25 | Low | `main.py:1839`, `:5510` | `/api/state` loads the full attempt JSON and finalizes expired attempts on read; evidence upload runs a global DELETE; admin search uses a leading-wildcard `LIKE`. | Move the work into background jobs, add indexes, use full-text search. |
| NFR-26 | Low | repository | About 55 MB of committed binaries (WASM and models in `public/`, demo PNGs, PDF/DOCX). No secrets were found. | Git LFS, or fetch models at build time. |

---

## 6. Frontend functional defects (FUNC)

| ID | Sev | Location | Issue | User impact | Fix |
|---|---|---|---|---|---|
| FUNC-01 ✔ re-verified | High | `useRecorder.js:38`, `:74-79`, `:121-125`; `VoiceInterview.jsx:370-379` | `blobRef` is never reset in `start()`. If the next recording fails to start, `stop()` resolves with the **previous answer's audio**, which is uploaded. | A reviewer hears the wrong answer to a question, which corrupts the evidence. | Reset `blobRef` in `start()` and after `stop()`, and tag each blob with its turn ID. |
| FUNC-02 ✔ re-verified | High | `useProctor.js:163-166` vs `:174-177` | `log("copy")` creates a new function each time, so `removeEventListener` never removes the copy, cut, paste and contextmenu listeners. They pile up and keep posting proctor events after the interview has ended. | False integrity events against the candidate; memory leak. | Create each handler once and remove that same reference. |
| FUNC-03 | Medium | `App.jsx:3271-3280` | One failed 15-second result poll sets `err` for good, replacing the result page. Later successful polls never clear it. | A network blip permanently hides the result. | Clear `err` on success, and show a retry banner instead of replacing the page. |
| FUNC-04 | Medium | `App.jsx:5310`, `:5364` | Revoking a passport has no confirmation, no try/catch and no busy state. | Accidental revocation, unhandled promise rejection, double clicks. | Use `ConfirmDialog`, a busy state and error handling. |
| FUNC-05 | Medium | `HiringWorkspace.jsx:267-315` (button around line 1167), `:218`, `:231`, `:363` | `submitJob` never sets `busy`. The Save company, Submit verification and Add note buttons are never disabled. No check that salary min ≤ max. | Duplicate job drafts and duplicate submissions. | Add busy states and validation. |
| FUNC-06 | Medium | about 45 places in company, admin and interview code | The raw `e.message` is shown, bypassing `errors.js describeError`. Snake_case codes reach users, e.g. `jpeg_snapshot_required`. | Confusing errors. | Route all errors through `describeError`. |
| FUNC-07 | Medium | `VoiceInterview.jsx:66`; `useProctor.js:168` | `currentTurn: 0` is hard-coded, so every proctor event has `turn_no` 0. The `beforeunload` prompt is active during precheck and after the interview is done. | Reviewers can't match events to questions, and users get needless leave prompts. | Pass the real turn, and limit the prompt to the live interview. |
| FUNC-08 | Medium | `useRecorder.js:~152` | `setLevel` runs on every animation frame, so the 1,046-line `VoiceInterview` re-renders about 60 times a second. | High CPU and jank on low-end laptops during the interview. | Move the level meter into a child component that uses a ref or canvas. |
| FUNC-09 | Medium | `InterviewPrecheck.jsx:84-87` | The calibration countdown is set to 5 and never decremented. | It shows a static "Calibrating… 5s". | Decrement it, or remove the number. |
| FUNC-10 | Low | `AdminProctorPanel.jsx:163`, `:256` | Presigned image URLs expire after 600 s and there is no `onError` retry. | Broken evidence images in long review sessions. | Re-fetch on error, as `AdminEvidence` already does. |
| FUNC-11 | Low | `useCameraAnalysis.js:384-408` | The calibration interval and timeout are not cleared on unmount. | State updates after unmount. | Clean them up in the effect. |
| FUNC-12 | Low | `CandidateProfileWorkspace.jsx` | No unsaved-changes guard. | Edits are lost on navigation. | Add a dirty-state prompt. |
| FUNC-13 | Low | `CompanyInterviewModal.jsx:182-188` | The Zoom `datetime-local` value is stored with no time zone. | Wrong meeting times across time zones. | Store it as UTC with an offset. |

---

## 7. UI/UX, accessibility and i18n (UI, A11Y)

### 7.1 UI / UX

| ID | Sev | Location | Issue | Fix |
|---|---|---|---|---|
| UI-01 ✔ re-verified | High | `SkillCredential.jsx:15-18` | The public credential shows a check mark next to "SIGNATURE NOT VERIFIED" and a numeric "HONESTY REVIEW xx/100" (AGENTS.md says the trust label is High / Medium / Needs review). All of its text is hard-coded English. | Use a warning state when the signature is invalid, show the trust label instead of a number, and translate the text. |
| UI-02 | High | `AdminInterviews.jsx:503-506`; `CompanyInterviewResult.jsx:224-226` | The UI side of SEC-03: AI-filled marks are shown as human-only. | Show where each mark came from (Human / AI draft accepted). |
| UI-03 | Medium | `App.jsx:5036-5043`, `~5090`; `backend/content.py:1-2, 112` | Curated prototype learning content is badged "✓ Verified catalogue" when it should be labelled MOCK/CURATED (AGENTS.md rule). | Relabel it as MOCK / Curated. |
| UI-04 | Medium | `index.html:6`, `AgentConsole.jsx:338`, `McpConsole.jsx:111`, `public/agent-console.html`; logo marks "S", "SB" and "TF" in `App.jsx:921, 978, 6152, 6376, 6424, 6926`, `HiringWorkspace.jsx:122` | Brand inconsistency: the product is called TalentForge in some places and SkillBridge in others, with three different logo marks. | Choose one name, one logo component and one source for the name. |
| UI-05 | Medium | `VoiceInterview.jsx`, `InterviewPrecheck.jsx`, `AIInterviewCards.jsx`, `CandidateInterviewFlags.jsx`, `CandidateProfileWorkspace.jsx` (no `t()` calls at all); `App.jsx:3829-3850` (`ALERT_MAP`), `:2998-3002`; `AdminConsole` (about 131 hard-coded strings) | Candidate interview screens are English-only even when the interview language is Bangla. Company and admin screens are still mostly English (open item SB-001). | Extend `i18n.js` / `consoleI18n.js`. (English/Bangla key parity is currently complete, 575/575 and 248/248.) |
| UI-06 | Medium | `InterviewPrecheck.jsx:52-64` | Start is disabled with no reason shown: when full screen is unsupported (iPhone) at light/off levels, or when consent isn't ticked. | List the blocking reasons next to the button. |
| UI-07 | Medium | `CompanyInterviewModal.jsx:207-213`; `InterviewPrecheck.jsx:180-191` | The "off" and "light (no camera)" proctoring levels conflict with "every exam is proctored". | Needs a product ruling. Update AGENTS.md and `PROCTORED_EXAM.md` to match. |
| UI-08 | Low-Med | ~20 `toLocaleString()` calls (`AiUsagePanel`, `AdminConsole`, `SecurityPanel`, `CompanyInterviewResult`, `AdminProctorPanel`) | Dates and numbers ignore the app language; only `NotificationCenter` uses bn-BD. | Use a shared `format.js` that passes the app locale. |
| UI-09 | Low-Med | `styles.css:2056`, `:219`; `workspace.css:265`; `index.html:11` | The landing, onboarding and command-bar font stacks have no Bengali font. Hind Siliguri is loaded but barely used. Latin letter-spacing is applied to Bangla text. | Add Noto Sans Bengali to the stacks, `:lang(bn)` adjustments, and drop the unused font family. |
| UI-10 | Medium | 13 stylesheets; `styles.css` (2,467 lines, 1,573 hex colours); `design-system.css` uses `!important` | Design-system sprawl: `.btn` is defined in 5 files, there are 29 breakpoints, 45 border-radius values, z-index values of 9999 that bypass the tokens, 146 font sizes under 12.6 px, and the cascade depends on load order. | Migrate to the `tokens.css` / `design-system.css` tokens, delete legacy rules, and lint for hard-coded colours. |
| UI-11 | Medium | `App.jsx` (7,086 lines, 151 `useState`), `AdminConsole` (~4,860-line component), `HiringWorkspace` (~2,400 lines), `VoiceInterview` (10 `exhaustive-deps` suppressions) | Giant components, prop drilling, four different modal implementations. | Split by route and feature, add a shared `Modal`, and use context or a store for exam state. |
| UI-12 | Low | `useCameraAnalysis.js:25` | `outputFaceBlendshapes: true` computes all 52 blendshapes (smile, brow) even though only the 8 `eyeLook*` values are read. Compliant today, but fragile against the no-emotion rule. | Add a guard or comment, or a test that only the gaze keys are read. |

### 7.2 Accessibility (WCAG 2.2 AA)

| ID | Sev | Location | Issue | Fix |
|---|---|---|---|---|
| A11Y-01 | High | `AdminConsole.jsx:4235`, `:4505`, `:4820`, `:5222` | Four modals are plain `div`s: no `role="dialog"`, no Escape, no focus move, trap or return. Clicking the backdrop discards a half-written question. | Use native `<dialog>` as `ConfirmDialog` does. |
| A11Y-02 | High | `CompanyInterviewModal.jsx:96` | Has `aria-modal`, but no initial focus, trap, Escape or focus return, and the background is not inert. It is all hard-coded English. | Same as A11Y-01. |
| A11Y-03 | Med-High | `App.jsx:2995` | The exam-lock `alertdialog` doesn't move focus and the background is not inert, so keyboard users can Tab to answer fields behind the "You left full-screen" overlay. | Make the background `inert` and move focus to the overlay. |
| A11Y-04 | Medium | `design-system.css:326` (`--ds-border-strong #c5cfcd`, **1.59:1**); hover `--ds-n-400` (2.88:1); `styles.css:179` (`#e1e9e7`, 1.23:1) | Form field borders fail the 3:1 non-text contrast requirement (WCAG 1.4.11). Text tokens pass. | Darken the border tokens to at least 3:1. |
| A11Y-05 | Medium | `VoiceInterview.jsx:1038`, `:692`, `:697`; `App.jsx:2627` | The face-status live region updates about 2.5 times a second, so screen readers keep announcing it. The exam timer has no low-time announcement and shows low time by colour only. | Announce changes only; add a one-time "5 minutes left" announcement and a non-colour cue. |
| A11Y-06 | Low-Med | `App.jsx:971-976`, `:1117` | Landing auth dialog: `role` is on the inner card and the close button sits outside it; focus is not trapped; the password-mismatch error is not linked (`aria-describedby` / `aria-invalid`). | Fix the dialog structure and link the errors. |
| A11Y-07 | Low | `HiringWorkspace.jsx:710`, `AdminConsole.jsx:1523`; `AgentConsole.jsx:378`; `WorkspaceUI.jsx:96-112`; `VoiceInterview.jsx:879` | Toasts mount already filled with text, so they may not be announced; the copilot thread lacks `role="log"`; command search has no `listbox` / `aria-activedescendant`; the leave-confirm dialog gets no focus. | Pre-mount the live regions and add the ARIA patterns. |
| A11Y-08 | Low | `InterviewPrecheck.jsx:~291`; `HiringWorkspace` note field; `CandidateProfileWorkspace.jsx:117`, `:401` | Fields labelled only by placeholder; repeated "Remove" buttons with no context; field errors not linked. | Add `<label>`, `aria-label` with context, and `aria-describedby`. |

---

## 8. Browser compatibility and acceptance (BRW)

| ID | Sev | Location | Browsers affected | Issue | Fix |
|---|---|---|---|---|---|
| BRW-01 | **Critical** | `useRecorder.js:356-363`; `VoiceInterview.jsx:381`; `ai_interview.py:2783`, `:2970` | Safari macOS and iOS before 18.4 | If `audio/webm;codecs=opus` isn't supported, the code still passes `audio/webm`, so `MediaRecorder` throws. The candidate sees "microphone could not start" and no answer audio is captured. Uploads are always named `.webm`, and the backend always serves `audio/webm`. | Fall back to `audio/mp4` and then `ogg`, or leave `mimeType` out. Store the real `recorder.mimeType`. |
| BRW-02 | **Critical/High** | `App.jsx:4310`, `:4350`; `backend/main.py:5008-5009`; `InterviewPrecheck.jsx:157` | Firefox desktop (confirm on a current release) | The client and server both require `displaySurface === "monitor"`. Firefox doesn't reliably report it, so it becomes "unknown" and the exam can't start, even though the UI recommends Firefox. | Use `getSupportedConstraints()`. If it's missing, accept the share as "surface unverified" and send it to human review, or state clearly that Firefox is unsupported. |
| BRW-03 | High | `InterviewPrecheck.jsx:52-56`, `:60`, `:154` | Every iPhone browser (all are WebKit) | Full screen is required at every proctoring level, so Start is disabled even for light/off interviews, with no reason shown. | Require full screen only when the level needs it, and show the reason (see UI-06). |
| BRW-04 | High | `useProctor.js:24`, `:77`, `:102`; `App.jsx:1655`, `1838`, `1932`, `2206`, `2468`, `4202`, `4210`, `4330` | Safari before 16.4, older iPadOS | No `webkitRequestFullscreen` / `webkitfullscreenchange` fallback. | Add a small fullscreen shim. |
| BRW-05 | High | `App.jsx:4379`; `proctorModels.js:9-10`, `:31-36`; `useCameraAnalysis.js:4-6` | Networks that block `storage.googleapis.com`; devices where WebGL/WASM setup fails | The exam won't start without the cloud-hosted MediaPipe models, and there is no fallback. | Self-host the `.task` / `.tflite` models, and add a fallback to manual review. |
| BRW-06 | High | `useBrowserRecognition.js:76-89` | Brave, Samsung Internet, Android Chrome; Safari/Edge for Bangla | Every recognition error except `not-allowed` restarts recognition every 250 ms, forever. On Android this beeps and competes with the recorder for the microphone. | Treat `network`, `language-not-supported` and `audio-capture` as fatal; add backoff; turn browser recognition off on mobile. |
| BRW-07 ✔ seen in WebKit test run | Medium | `useExamDevices.js:26`, `:63`; `useCameraStream.js:24` | Any browser or webview without `navigator.mediaDevices` (insecure HTTP origin, in-app browsers, headless WebKit) | No feature check, so the user sees the raw engine error "undefined is not an object (evaluating 'navigator.mediaDevices.getUserMedia')". | Check `navigator.mediaDevices?.getUserMedia` and show a translated "use a secure, supported browser" message. |
| BRW-08 | Medium | `VoiceInterview.jsx:359`, `:601-606`, `:930` | Firefox (no SpeechRecognition) | If server Whisper is down, the transcript is empty. The UI wrongly says Safari has no live captions. | Make server speech-to-text required (with retry) when the browser has no recognition, and fix the wording. |
| BRW-09 | Medium | `useSpeechSynthesis.js:5`, `:52-60`, `:87-106`, `:127-135` | Chrome desktop (about 15 s cut-off), iOS (needs a user gesture), Chrome Android (no pause) | Long questions (up to 900 characters) stop mid-way, iOS stays silent, and the overlay can't pause speech. | Split speech into sentences, prefer `localService` voices, and prime speech inside the Start click. |
| BRW-10 | Medium | `exam-room.css:162` vs `styles.css:1590-1592` | Firefox before 121 (ESR 115), Safari before 15.4 | At widths of 1024 px or less, scrolling the exam relies on `:has()`; without it questions below the fold can't be reached. | Toggle a body class from JavaScript. |
| BRW-11 | Medium | `vite.config.js`, `package.json` | All older browsers | No `build.target` or browserslist. The real floor is about Chrome 111 / Firefox 121 / Safari 16.4 (`color-mix`, unguarded `showModal` in `AdminConsole.jsx:43`, `HiringWorkspace.jsx:34`, `WorkspaceUI.jsx:72`). | Set `build.target`, add an "unsupported browser" check, and publish the support policy. |
| BRW-12 | Medium | `App.jsx:4209`; `InterviewPrecheck.jsx:6-9` | iPadOS (reports a Mac user agent), Android "desktop site" mode | Mobile detection by user agent misses these. The desktop requirement first appears after consent. | Use `maxTouchPoints` and feature detection, and show the requirement on the dashboard and in invite emails. |
| BRW-13 | Medium | `App.jsx:3937`; `useProctor.js:80`, `:106` | Firefox, Safari | Keyboard Lock exists only in Chromium, so these browsers produce more full-screen-exit and blur flags; macOS full-screen Spaces fire visibility events. | Record the browser family and Keyboard Lock availability in event metadata so reviewers can calibrate. |
| BRW-14 | Medium | `useRecorder.js:387-396`; `useExamMonitoring.js:410-413` | Some WebKit versions (needs testing) | `AnalyserNode` is never connected to the destination and may read silence. The AudioContext is created after an `await`, so it can stay suspended on iOS. | Connect source → analyser → GainNode(0) → destination, and create or resume the context inside the click. |
| BRW-15 | Medium | `index.html:9-11` | Slow or filtering networks | Three Google Font families block rendering. | Self-host subsetted woff2 files with preload. |
| BRW-16 | Low | `useCameraAnalysis.js:350-355` | Safari GPU quirks | A runtime error permanently disables face analysis; the CPU fallback is tried only at start-up. The interview loads a second copy of `FaceLandmarker`. | Re-create the model with the CPU delegate on error, and share one model instance. |
| BRW-17 | Low | `useProctor.js:153-158` | iOS, Android | The `beforeunload` report uses a plain `fetch`, which is usually cancelled. | Use `pagehide` with `keepalive` or `sendBeacon`. |
| BRW-18 | Low | `tokens.css:86`, `:148-149`; `styles.css:56-58` | iOS Safari, all touch devices | 14 px inputs make iOS zoom in on focus; controls are 32–38 px tall, under the 44/48 px touch guidelines. | Use 16 px inputs and 44 px controls under `@media (pointer:coarse)`. |
| BRW-19 | Low | `ai_interview.py:2111` | All browsers (needs checking) | If Gemini TTS returns raw PCM (`audio/L16`), no browser can play it and every user silently gets the built-in voice. | Confirm the format, and wrap PCM in a WAV header if needed. |
| BRW-20 | Low | `useProctor.js:228-241` | All | Screen share in strict interviews doesn't enforce "entire screen", unlike the exam. | Use the same check as the exam. |
| BRW-21 | Low | `playwright.config.js` | — | Only Chromium projects are configured. | See TEST-01. |

### 8.1 Browser support matrix (from code review plus the e2e run)

| Feature | Chrome/Edge desktop | Chrome Android | Firefox desktop | Firefox Android | Safari macOS | iOS/iPadOS | Samsung Internet |
|---|---|---|---|---|---|---|---|
| Proctored exam end-to-end | ✅ OK | ⛔ Blocked (by design) | ❌ Broken* (`displaySurface`) | ⛔ Blocked | ⚠ Partial (16.4+) | ⛔ Blocked | ⛔ Blocked |
| `getDisplayMedia` | ✅ | ❌ | ⚠ no surface hint | ❌ | ✅ | ❌ | ❌ |
| Element fullscreen | ✅ | ✅ | ✅ | ✅ | ✅ 16.4+ (no prefix fallback) | ❌ iPhone / ⚠ iPad 16.4+ | ✅ |
| Browser SpeechRecognition | ✅ | ⚠ beeps, mic conflict | ❌ | ❌ | ⚠ needs Siri | ⚠ | ⚠ restart loop |
| `speechSynthesis` fallback | ⚠ 15 s cut-off | ⚠ no pause | ✅ | ✅ | ✅ | ⚠ needs gesture | ⚠ |
| MediaRecorder answer audio | ✅ | ✅ | ✅ | ✅ | ❌ ≤18.3 / ✅ 18.4+ | ❌ ≤18.3 | ✅ |
| MediaPipe / face-api | ✅ | ⚠ memory | ✅ | ⚠ | ⚠ GPU quirks | ⚠ | ⚠ |
| AI interview (light level) | ✅ | ⚠ | ⚠ no captions | ⚠ | ⚠ recorder | ❌ iPhone precheck | ⚠ |
| Non-exam app (accounts, workspaces, notifications) | ✅ e2e 67/67 | ✅ e2e 67/67 | not run (env) | — | ✅ e2e 53/53 non-exam | ✅ e2e 53/53 non-exam | — |

\* Confirm Firefox's `displaySurface` behaviour on a current release before changing code.

---

## 9. Testing and QA process (TEST)

| ID | Sev | Issue | Fix |
|---|---|---|---|
| TEST-01 | High | The e2e suite runs on Chromium only, in config and in CI. Firefox and WebKit are never tested, and every exam flow fails on WebKit in this run. | Add `firefox` and `webkit` projects to `playwright.config.js` and CI (Linux runners launch Firefox without trouble). |
| TEST-02 | High | The exam-setup e2e mocks assume `navigator.mediaDevices` exists (`tests/e2e/exam-setup.spec.js:55-61`). | Define `navigator.mediaDevices` in the init script when it's missing, then cover BRW-07 with a test. |
| TEST-03 | Medium | CI never tests against Postgres (NFR-02). | Add a Postgres service job. |
| TEST-04 | Medium | Untested routes: `/api/admin/privacy`, `/api/admin/quality`, `/api/admin/audit-logs`, `/api/admin/learning`, `/api/company/jobs`. Low-coverage modules: `import_question_bank` 0%, `mcp_server` 28%, `agent_tools` 54%, `storage` 63%. The coverage gate is only 72%. | Add tests and raise the gate to 80%. |
| TEST-05 | Medium | `spacy==3.8.5` is a yanked release with no Python 3.13+ wheels, so the backend doesn't install on the default Python 3.14 found on this machine. | Move to a supported spaCy release, or pin Python 3.12 in `.python-version` and the docs. |
| TEST-06 | Medium | No regression tests for the critical paths found here: candidate result has no answer keys (SEC-02), MFA re-enrolment needs a session (SEC-01), approve needs human marks (SEC-03). | Add these as security regression tests. |
| TEST-07 | Low | No real-device acceptance run. Media is mocked everywhere. The manual browser matrix from `docs/SQA_REMEDIATION.md` has still not been run. | Run a checklist on BrowserStack or real devices before release: Chrome, Edge, Firefox, Safari 17/18.4, iPad, Android Chrome, Samsung Internet. |

---

## 10. Strengths (verified, keep these)

- **Security basics:** parameterized SQL everywhere; HMAC-signed, server-side, revocable sessions; PBKDF2 at 600k iterations with rehash on login; no account enumeration; reset tokens hashed and single-use; Google token checked for audience, issuer and `email_verified`; path-traversal-safe storage; a SELECT-only sandbox for SQL questions.
- **Tenant isolation:** company queries always join on `company_id`; candidate resources are scoped by `user_id`; scoped admin roles, with a guard so the last super-admin can't be removed.
- **Exam integrity:** a server-owned timer; `finalize` grades once under a row lock; integrity labels are advisory only, with no auto-fail anywhere; appeals exist; LLM grading of descriptive answers is hard-disabled.
- **Privacy:** CV text is redacted before it reaches an LLM; prompts treat it as data; registry-driven GDPR export and deletion; evidence images re-encoded without EXIF, size-capped and expired after 30 days.
- **Operations:** non-root containers; production refuses a weak `SECRET_KEY`; separate liveness and readiness endpoints; a fail-fast DB pool; LLM provider failover with deadlines; a CI pipeline with lint, unit, e2e, coverage and audits; all 95 environment variables documented.
- **Frontend:** good tokens in `tokens.css` and reduced-motion handling; native `<dialog>` in `ConfirmDialog`; skip links; careful media-track cleanup; an `ErrorBoundary`; honest copy about advisory flags and human review; `muted` / `playsInline` set on every video; `webkitAudioContext` fallback; Bangla font fallback and `lang` attribute.
- **Rule compliance:** no emotion, age or gender models are loaded (face-api uses only the tiny detector, landmarks and recognition models); job and credential mock content is labelled MOCK.

---

## 11. Appendix: how this was produced

- `git pull origin main` brought the code from `622caac` to `b12e763`.
- Backend: a Python 3.12 virtual environment (in a temporary folder, not in the repo), `pip install -r requirements.txt pytest pytest-cov httpx`, then `pytest -q tests --cov=.`.
- Frontend: `npm install`, `npm test`, `npx eslint src`, `npx vite build`, `npm audit --omit=dev`.
- Browser matrix: a temporary Playwright config (kept in the git-ignored `frontend/test-results/` folder) running `tests/e2e` on chromium-desktop, chromium-mobile, firefox-desktop, webkit-desktop and webkit-iphone. Raw JSON results were kept locally in `data/e2e-browser-matrix-results.json` (not committed).
- Code review: four independent read-only reviews. The highest-impact findings (SEC-01, SEC-02, SEC-03, FUNC-01, FUNC-02, UI-01, BRW-07) were confirmed again by reading the code directly.
- No source files were changed and nothing was committed.
