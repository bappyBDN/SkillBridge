# Operations runbook

How SkillBridge / TalentForge is deployed, configured, monitored, backed up and
scaled. Rules in `AGENTS.md` still apply (every exam is proctored; no automatic
fail from integrity flags; scores only from `backend/engine.py`).

## 1. Deployment topology

**Live production (talent-forge-v1):** one Cloud Run service built from the root
`Dockerfile` (React build + FastAPI in one image, `serve.py` adds the security
headers) and Neon PostgreSQL. Setup and pool settings: `docs/GCP_DEPLOYMENT.md`.
The other rows are supported alternatives.

| Piece | Hosted on | Config | Notes |
|---|---|---|---|
| SPA + API (live) | Google Cloud Run (single container) | root `Dockerfile`, `backend/serve.py`, Cloud Run env / Secret Manager | `serve.py` serves the built SPA and `/api` on `$PORT` and adds the CSP/HSTS/Permissions-Policy headers itself (NFR-19). |
| React SPA (alternative) | Vercel (root directory `frontend`) | `frontend/vercel.json`, env `VITE_API_BASE_URL` | Static build. Security headers, SPA rewrite and asset caching come from `vercel.json`. |
| FastAPI API (alternative) | Render web service (Docker) | `render.yaml`, `backend/Dockerfile`, `backend/start.sh` | `uvicorn serve:app`. Free plan: one instance, sleeps when idle. |
| Database | Neon PostgreSQL | `DATABASE_URL` (Render dashboard, `sync: false`) | Source of truth for users, attempts, question bank, CVs/photos (`STORAGE_BACKEND=database`). |
| Self-host option | Any Docker host | `docker-compose.yml` (Neon or `--profile localdb` Postgres), `docker-compose.sqlite.yml` | nginx (`frontend/nginx.conf`) serves the SPA and proxies `/api` and `/mcp` to the backend on one origin. |
| Single-container on other hosts | Any Docker host | root `Dockerfile` | The same image as Cloud Run; `serve.py` serves both on `$PORT` (default 8000) with the security headers. |

Request path in production: browser -> Cloud Run -> uvicorn (`serve:app`, same origin for SPA and API) -> Neon.
On the Vercel + Render alternative: browser -> Vercel (SPA) and browser -> Render
router -> uvicorn (API, cross-origin, allowed by `CORS_ORIGINS`).

## 2. Environment variables

`.env.example` is the reference for every variable. The operationally important ones:

| Variable | Default | Purpose |
|---|---|---|
| `ENV` | `production` (`.env.example`, compose) | Fails closed (SEC-05): strict `SECRET_KEY` checks, no reset/verification tokens in responses, no demo seeding, no retake exemptions. Set `development` explicitly only on a local machine. |
| `SECRET_KEY` | none | Signs sessions and Skill Passports. At least 32 random characters. The app refuses the placeholder in production. Render generates it (`generateValue: true`). |
| `DATABASE_URL` | empty (SQLite) | Neon connection string with `sslmode=require`. Never commit. |
| `STORAGE_BACKEND` | `database` | `database` (bytes in Postgres), `local` (volume only), `s3` (S3-compatible bucket). Never `local` on Render: the disk is wiped each deploy. |
| `PG_POOL_MAX` | `10` | psycopg pool max size per worker. |
| `WEB_CONCURRENCY` | `1` | uvicorn worker processes (`start.sh`). |
| `TRUSTED_PROXY_HOPS` | `0` in code; `1` in render.yaml, compose and `.env.example` | How many proxies' `X-Forwarded-For` entries to trust when deriving the client IP (rate limits, audit). The code default `0` ignores the header (SEC-16), so every proxied deployment must set it: `1` for Render, the compose nginx, and Caddy in `docker-compose.gcp.yml` (Caddy proxies `/api` straight to uvicorn). Add one per extra proxy that appends to the header (e.g. Cloudflare in front). |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Passed to `uvicorn --forwarded-allow-ips`. `render.yaml` and compose set `*` because the container is only reachable through the proxy. With `*` uvicorn believes the left-most forwarded address, so the app's own IP logic must use `TRUSTED_PROXY_HOPS`, not `request.client`. |
| `SEED_QUESTION_BANK_ON_BOOT` | `true` | `true`: run the idempotent GraphRAG seed every start. `false` (Render): seed only when the active bank is empty. |
| `SEED_QUESTION_BANK_BLOCKING` | `false` | `false`: the seed runs in the background once the API answers `/api/health`, so the port opens immediately (Cloud Run/Render startup probes). `true`: seed before uvicorn starts (old order). |
| `UNLIMITED_EXAM_EMAILS` | empty | Local QA retake exemption. Ignored when `ENV=production`. |
| `AI_MONTHLY_BUDGET_USD` / `AI_BUDGET_WINDOW_DAYS` | `2` / unset | AI spend guard. Unset window = current calendar month; a number = rolling N days. |
| `EVIDENCE_RETENTION_DAYS` | `30` | Exam alert snapshot expiry, clamped to 1-90. |
| `CORS_ORIGINS` | localhost | Exact frontend origins, comma-separated. Add custom Vercel domains here. |
| `SPACY_MODEL` | `blank:en` | No trained model is installed in any image; GraphRAG only uses token text, so `blank:en` (the code default) is enough. |
| `GRAPHRAG_DB_GRAPH` | `true` | Database knowledge graph for GraphRAG retrieval (see below). `false` = deterministic relational order only. |
| `MEILISEARCH_URL` / `NEO4J_URI` | empty | Optional extra GraphRAG rankings. Need `backend/requirements-graph.txt` (Docker build arg `INSTALL_GRAPH_EXTRAS=true`). |

Two-step login and sign-up email verification are permanently disabled; there
are no `MFA_ENABLED` / `REQUIRE_EMAIL_VERIFICATION` settings any more.

**GraphRAG retrieval.** Assessment questions always come from the approved
`question_bank`; retrieval only orders questions inside the fixed topic/skill
quotas. The default retriever is a knowledge graph stored in the application
database (`backend/graphrag.py`), created lazily and rebuilt automatically when
the active bank changes (fingerprint in `kg_meta`) or on
`POST /api/admin/assessment/graphrag/reindex`:

| Table | Content |
|---|---|
| `kg_skill_nodes` | Canonical taxonomy skills + one node per fundamental topic (name, aliases, category). |
| `kg_skill_edges` | Weighted directed edges: `related`, `same_family`, `prerequisite`/`unlocks`, `assessed_in`/`covers`. |
| `kg_question_skill` | Question -> skill/topic edges (subcategory or topic 1.0, explicit mention 0.6). |
| `kg_question_docs` | Searchable question text (never answer keys); `search_tsv` GIN-indexed tsvector on PostgreSQL. |

Per assessment section the candidate's confirmed skills seed a weighted
recursive-CTE walk (depth <= 2) and a keyword query (PostgreSQL
`websearch_to_tsquery` + `ts_rank_cd`; SQLite token match). Both rankings, plus
Meilisearch/Neo4j when configured, are fused with Reciprocal Rank Fusion (k=60).
The blueprint reports `retrieval_providers` (`postgres-graph` / `postgres-fts`,
`sqlite-graph` / `sqlite-keyword`, or `relational-fallback`). The tables are
derived data: dropping them is safe, they are rebuilt on the next blueprint.

Provider keys (`GROQ_API_KEYS`, `GEMINI_API_KEYS`, `DEEPSEEK_*`, ...) live only on
the backend. Nothing secret goes into `VITE_*` variables: they are compiled into
the public bundle.

## 3. Health vs readiness

- `GET /api/health` - liveness. Cheap, no database round trip. Used by Render's
  `healthCheckPath`, the Docker `HEALTHCHECK`s and compose healthchecks. A failing
  liveness check restarts the container, so it must not depend on Neon (a Neon
  cold start would otherwise cause restart loops).
- `GET /api/ready` - readiness. Returns `503` when the database is unreachable.
  Point external uptime monitoring and alerting at it (e.g. a 1-minute check
  that pages after 3 consecutive failures). On Render's free plan expect the
  first request after idle to be slow (instance spin-up plus Neon compute
  resume).

## 4. Quality gates (CI)

`.github/workflows/ci.yml` runs on every push and pull request (older runs on
the same ref are cancelled):

1. `backend-tests`: installs `backend/requirements.txt` + `requirements-cloud.txt`
   on the Python in `.python-version` (3.12), compiles, runs `pytest` on SQLite
   with a coverage gate (`--cov-fail-under=78`; measured total is about 83%. Raise
   it as coverage grows, never above the measured value).
2. `backend-postgres`: the same suite against a `postgres:16` service
   (`DATABASE_URL` set), so the `?`->`%s` translation layer, PostgreSQL types and
   the `postgres-graph` GraphRAG path are tested before deploy. Tests that are
   known to fail only on PostgreSQL are listed in `PG_KNOWN_FAILURES` with the
   reason; remove each entry when its fix lands.
3. `web`: `npm ci`, `npm run lint`, `npm test` (node unit tests), `npm run build`.
4. `e2e`: Playwright (Chromium, Firefox and WebKit are installed for the
   projects in `playwright.config.js`). The config starts its
   own Vite server on `PW_PORT`; the specs mock the API. Traces/screenshots are
   uploaded on failure.
5. `dependency-audit` (blocking for HIGH/CRITICAL): `pip-audit` over every
   backend requirements file; each advisory's GHSA severity is looked up on OSV
   and HIGH, CRITICAL or unknown severity fails the job (lower ones are printed).
   `npm audit --omit=dev --audit-level=high` blocks on the shipped frontend
   dependencies; the full `npm audit` (dev tooling included) is reported only.
   A HIGH advisory that cannot be fixed yet goes into `PIP_AUDIT_ACCEPTED` in
   `ci.yml` **and** the table below, with owner and review date.

| Accepted advisory | Package | Why not fixed yet | Owner / review by |
|---|---|---|---|
| GHSA-7f5h-v6xp-fcq8, GHSA-82w8-qh3p-5jfq, GHSA-wqp7-x3pw-xc5r | starlette 0.41.3 (via FastAPI 0.115.6) | Fixes are in Starlette 0.49.1 / 1.1 / 1.3.1, which need a FastAPI upgrade and a review of `main.py` lifecycle hooks (`@app.on_event`). | API owner, 2027-01-31 |
| GHSA-9h52-p55h-vw2f, GHSA-j975-95f5-7wqh, GHSA-jpw9-pfvf-9f58, GHSA-qx49-fqc8-xw99, GHSA-vj7q-gjh5-988w | mcp 1.9.4 | Fixed MCP SDK releases require sse-starlette/Starlette 1.x (same framework upgrade). The MCP endpoint is read-only. | MCP owner, 2027-01-31 |

Pillow (13.0.0), pypdf (6.21.4), python-multipart (0.0.34) and requests
(2.34.2) were bumped to clear their HIGH/CRITICAL advisories.

Base images are pinned to patch releases (`python:3.12.14-slim-trixie`,
`node:20.19.5-alpine3.22`, `nginx:1.27.5-alpine`, `postgres:16.11-alpine`,
`caddy:2.10.2-alpine`). Bump them deliberately, rebuild, and run the suite.

Local equivalents are in `docs/LOCAL_DEVELOPMENT.md`.

## 5. Backups and restore

**Neon point-in-time restore (primary).** Neon keeps WAL history for the
project's history-retention window (plan dependent; check *Project settings ->
Storage*). Set it to at least 7 days for production. To recover from a bad
deploy or accidental delete, create a branch from a timestamp before the
incident, verify it, then either point `DATABASE_URL` at the branch or restore
the parent branch from it.

**Periodic logical dump (secondary, off-Neon).** PITR does not protect against
losing the Neon project or account. Take a nightly `pg_dump` to storage you
control:

```bash
# Run from a trusted machine or a scheduled job; DATABASE_URL from a secret store.
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges \
  --file "skillbridge-$(date -u +%Y%m%dT%H%MZ).dump"
# Encrypt before upload (the dump contains PII, CV bytes and exam evidence).
gpg --symmetric --cipher-algo AES256 skillbridge-*.dump
```

**Automated:** `.github/workflows/backup.yml` runs that dump nightly (02:17 UTC)
and on demand (*Actions -> backup -> Run workflow*). It uses `pg_dump` 17 (works
for Neon 16/17), checks the dump with `pg_restore --list`, encrypts it with
`gpg --symmetric` (AES256) and uploads it to S3/R2 when the `BACKUP_S3_*`
secrets are set, otherwise keeps it as a 14-day workflow artifact. It skips
cleanly when `BACKUP_DATABASE_URL`/`DATABASE_URL` or
`BACKUP_ENCRYPTION_PASSPHRASE` is missing; it never stores an unencrypted dump.
Use a read-only database role for `BACKUP_DATABASE_URL`.

Keep 14 daily + 8 weekly copies, encrypted, with access limited to operators
(an S3 lifecycle rule does this for the bucket). Expired dumps must be deleted
so retention promises (section 6) still hold. Store the passphrase in a
password manager separate from GitHub: without it the dumps are useless.

**Restore checklist (drill quarterly, and after schema changes).**

0. Pick the dump: S3 `skillbridge/daily/` or the workflow artifact. Verify it:
   `sha256sum -c skillbridge-<ts>.dump.gpg.sha256`, then decrypt:
   `gpg --decrypt --output skillbridge-<ts>.dump skillbridge-<ts>.dump.gpg`.
1. Create an empty Neon branch or a local `postgres:16` container
   (`docker compose --profile localdb up db`). Never restore over production
   directly; restore to a new branch and switch `DATABASE_URL` after checks.
2. `pg_restore --no-owner --no-privileges --dbname "$RESTORE_URL" skillbridge-<ts>.dump`
3. Start the backend against it with `ENV=development`, `SEED_DEMO=false`,
   `SEED_QUESTION_BANK_ON_BOOT=false` and a throwaway `SECRET_KEY`
   (passport signatures will not verify with a different key; that is expected).
4. Check `GET /api/ready` is 200, row counts of `users`, `attempts`,
   `question_bank`, `cv_files` match the source, and an admin can open a
   candidate record and a CV.
5. The GraphRAG `kg_*` tables are derived; if they are missing or stale they
   are rebuilt on the next blueprint (or run the admin reindex).
6. Record the time taken (RTO) and the dump age (RPO) in the ops log; delete the
   decrypted dump and the restore copy.

## 6. Data retention

| Data | Current behaviour | Gap / action |
|---|---|---|
| Exam evidence snapshots (`exam_evidence`) | Expire after `EVIDENCE_RETENTION_DAYS` (1-90, default 30); an hourly background loop deletes expired rows. | Runs inside the API process; on the free plan it only runs while the instance is awake. Expired rows are deleted on the next wake. |
| CV documents | Per-user pruning keeps the newest `KEEP_CV_DOCUMENTS_PER_USER` (default 3); account deletion removes `cv_files`, extractions and stored files. | No time-based expiry for inactive accounts. Define a policy (e.g. delete CVs N months after last login) before production. |
| Stored files (originals, profile photos) | Kept until replaced/pruned or account deletion. | Same gap as CVs; with `s3`, also add a bucket lifecycle rule for orphaned objects. |
| Audit log (`audit`, admin audit logs) | Kept indefinitely. | Decide a retention period (commonly 1-2 years) and add a purge job; audit rows must not be editable by app users. |
| Backups | Section 5. | Dumps keep deleted data until they age out; document this in the privacy notice. |

## 7. Content-Security-Policy maintenance

The same policy is served by `frontend/vercel.json` (hosted) and
`frontend/nginx.conf` (self-hosted). Current hosted policy:

```
default-src 'self';
script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' https://cdn.jsdelivr.net/pyodide/ https://accounts.google.com/gsi/client;
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style;
font-src 'self' data: https://fonts.gstatic.com;
img-src 'self' data: blob:;
media-src 'self' blob: mediastream:;
connect-src 'self' <API_ORIGIN> https://storage.googleapis.com/mediapipe-models/ https://cdn.jsdelivr.net/pyodide/ https://accounts.google.com/gsi/;
worker-src 'self' blob:;
frame-src 'self' blob: https://accounts.google.com/gsi/;
object-src blob:;
frame-ancestors 'none'; base-uri 'self'; form-action 'self'
```

`<API_ORIGIN>` is a placeholder for the one backend origin the SPA calls. In
`vercel.json` it is `https://skillbridge.onrender.com` (the Render service in
`render.yaml`); there is deliberately no `https://*.onrender.com` wildcard, which
would let injected script send data to any Render app. nginx serves the API
same-origin, so `'self'` covers it there.

Why each non-`'self'` source exists:

- `https://cdn.jsdelivr.net/pyodide/` (script + connect, path-restricted): the
  code workspace loads Pyodide `v0.26.4/full/` (`CodeWorkspace.jsx`,
  `PYODIDE_URL`) with `importScripts` inside a blob Web Worker and then fetches
  its wasm/stdlib from the same folder; workers created from `blob:` inherit the
  page's CSP. Nothing else on jsDelivr is allowed.
- `'unsafe-eval'`: the JavaScript runner in the code workspace executes candidate
  code with `new Function` inside a blob worker, which inherits this policy.
  Remove it once that runner moves to a same-origin worker file (or sandboxed
  iframe) served with its own policy. `'wasm-unsafe-eval'` covers MediaPipe,
  tfjs/face-api and Pyodide WebAssembly.
- `https://storage.googleapis.com/mediapipe-models/` (connect, path-restricted):
  MediaPipe face/object models (`proctorModels.js`, `useCameraAnalysis.js`).
  Self-hosting the models under `public/` would let you drop it.
- Google Fonts (`index.html`): `fonts.googleapis.com` (style) and
  `fonts.gstatic.com` (font).
- `blob:` / `mediastream:`: camera/screen previews, avatars, CV PDF preview
  iframe, downloads. `object-src blob:` (no `'self'`, no remote origins) instead
  of `'none'`: the CV preview (`WorkspaceUI.jsx`) shows a `blob:` PDF in an
  iframe, the blob document inherits this policy, and Chromium renders PDFs
  through an embedded plugin, so `'none'` blocks the preview ("Refused to load
  plugin data from 'blob:...'"). Move the preview to pdf.js or to a same-origin
  API URL (a navigated document does not inherit the CSP) and then set
  `object-src 'none'`.
- `'unsafe-inline'` in `style-src`: React `style={...}` attributes. Scripts stay
  inline-free.
- `public/agent-console.html` (standalone fallback) has an inline script and is
  given its own policy with `script-src 'self' 'unsafe-inline'` in both files.

**Changing the API origin.** On Vercel the SPA calls the API cross-origin, so
the API origin must be in `connect-src`. If the backend moves (custom domain,
new Render service name), update `VITE_API_BASE_URL` in Vercel **and** replace
`https://skillbridge.onrender.com` in the `connect-src` of both CSP entries in
`frontend/vercel.json`, add the new frontend origin to `CORS_ORIGINS` on the
backend, then redeploy both. Symptoms of a mismatch: every API call fails with
`Refused to connect ... violates the following Content Security Policy
directive: "connect-src ..."` in the browser console. The compose/nginx setup
proxies `/api` same-origin, so `'self'` is enough there.

**Adding a new third-party resource.** Add the narrowest origin to the matching
directive in both files, load the affected screen with DevTools open, and check
for CSP violations (proctoring check, code workspace in Python and JavaScript,
CV preview, avatar upload). To trial a change without breaking users, ship it
first as `Content-Security-Policy-Report-Only` alongside the enforced header.

Other headers (identical in `vercel.json`, `nginx.conf` and `deploy/Caddyfile`):
HSTS (1 year, includeSubDomains), `X-Content-Type-Options:
nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy:
strict-origin-when-cross-origin`, and `Permissions-Policy` allowing camera,
microphone, display-capture and fullscreen for `self` only (all required by the
proctored exam). Do not remove those four permissions.

## 8. Rotating SECRET_KEY

`SECRET_KEY` signs login sessions and Skill Passport HMACs. Rotating it:

- logs every user out (sessions become invalid), and
- invalidates the signature of every previously issued Skill Passport link.

Rotate immediately if the key may have leaked. Otherwise schedule it:

1. Generate a new key: `python -c "import secrets;print(secrets.token_urlsafe(48))"`.
2. Announce a short maintenance window; tell candidates passports will need to
   be re-shared (or re-issue them from the admin console after rotation).
3. Set the new value in Render -> Environment (and in your secret store), redeploy.
4. Verify sign-in and that a newly issued passport verifies.
5. Never commit the key and never reuse the `.env.example` placeholder; the app
   refuses it in production.

## 9. Scaling notes

- **Workers.** `WEB_CONCURRENCY` uvicorn processes. Each one runs its own copy of
  the startup background loops (hourly evidence purge, notifications) and its
  own Postgres pool. The loops are idempotent, so more workers is safe but
  wasteful; keep 1 on the free plan (512 MB RAM).
- **Pool size vs threadpool.** Sync FastAPI endpoints run in AnyIO's threadpool
  (40 threads by default). Each in-flight DB request holds a pool connection, so
  with `PG_POOL_MAX` below the thread count, extra requests queue for a
  connection rather than opening new ones. Total connections =
  `WEB_CONCURRENCY x PG_POOL_MAX`; keep it below the Neon limit (use Neon's
  pooled `-pooler` host for many workers).
- **Instances.** Multiple Render instances work for the API itself, but each runs
  the background loops and the boot seed. Set `SEED_QUESTION_BANK_ON_BOOT=false`
  and keep `STORAGE_BACKEND` at `database` or `s3` (never `local`).
- **Free plan.** Sleeps when idle; background loops pause while asleep; the
  first request after idle pays the spin-up. Move to a paid instance before real
  exams so heartbeats and timers are not affected by cold starts.
- **Proxies.** If you put Cloudflare or another proxy in front of Render, raise
  `TRUSTED_PROXY_HOPS` to match the number of proxies that append to
  `X-Forwarded-For`, otherwise rate limits and audit IPs see the proxy.
