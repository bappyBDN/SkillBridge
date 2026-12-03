# Local development

## Supported toolchain

- **Python 3.12** (pinned in `.python-version`; CI, the Docker images and
  `actions/setup-python` all read it). Python 3.13 also installs (spaCy 3.8.18
  ships cp313 wheels) but is not tested in CI. Python 3.14 is not supported yet:
  several pinned dependencies (spaCy on Linux, PyMuPDF, psycopg binary) do not
  publish 3.14 wheels for every platform. With pyenv/uv the pin is picked up
  automatically; otherwise create the venv explicitly, e.g.
  `py -3.12 -m venv .venv` (Windows) or `python3.12 -m venv .venv`.
- Node 20 for the frontend.
- No spaCy model download is needed: GraphRAG uses the `blank:en` tokenizer.

## ENV must be set explicitly for local development

`.env.example` defaults to `ENV=production` so a deployment built from it fails
closed (strong `SECRET_KEY` required, no reset/verification tokens in API
responses, no demo seeding, no retake exemptions). On your own machine, opt out
explicitly in your private `.env`:

```dotenv
ENV=development
SEED_DEMO=true          # optional: demo accounts in SQLite mode
```

Never set `ENV=development` on a public host.

## Run with your real data (Neon PostgreSQL, as configured in `.env`)

> Caution: this connects to whatever `DATABASE_URL` the repository `.env`
> holds. If that is the production database, every action you take locally
> changes live data. Prefer the SQLite mode below or a Neon branch for
> development.

```bash
cd backend
python run_local.py
```

`run_local.py` loads the repository `.env` (`DATABASE_URL`, `SECRET_KEY`, ...)
before importing the app, which is what makes your existing users, question
bank, attempts and passports visible. Then start the UI:

```bash
cd frontend
npm run dev      # http://localhost:5173
```

## Run with a throwaway local SQLite database

```bash
cd backend
python run_local.py --sqlite      # backend/data/skillbridge.db
```

Demo accounts (only in SQLite mode): `demo@skillbridge.test`,
`recruiter@skillbridge.test`, `admin@skillbridge.test` with the password set by
`SEED_DEMO_PASSWORD`.

> Note: `uvicorn --env-file` does not reliably pass variables to the reloader
> worker on Windows, so use `run_local.py` instead. Without it uvicorn falls back
> to SQLite and your PostgreSQL data appears to be missing.

## Quality gates (same as CI)

By default tests use throwaway SQLite. Unset `DATABASE_URL` in your shell
before running them (never point the suite at a real database: it writes test
users and questions).

```bash
# Backend: full suite + coverage gate (pip install pytest pytest-cov first)
cd backend && python -m pytest -q tests --cov=. --cov-fail-under=78
```

CI also runs the suite against PostgreSQL 16 (`backend-postgres` job). To do the
same locally with a disposable container:

```bash
docker run -d --rm --name sb-test-pg -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=sbtest \
  -p 127.0.0.1:55433:5432 postgres:16.11-alpine
cd backend && DATABASE_URL=postgresql://postgres:pw@127.0.0.1:55433/sbtest \
  python -m pytest -q tests
docker stop sb-test-pg
```

Two tests are known to fail on PostgreSQL today and are deselected in CI (see
`PG_KNOWN_FAILURES` in `.github/workflows/ci.yml`).

```bash
# Frontend
cd frontend
npm ci
npm run lint
npm test                      # node unit tests
npm run build
npx playwright install chromium firefox webkit
npx playwright test           # starts its own Vite server; API is mocked
PW_PORT=5180 npx playwright test   # if port 5174 is taken
```

## Docker

```bash
docker compose up --build                              # Neon via DATABASE_URL in .env
docker compose --profile localdb up --build            # local Postgres container
docker compose -f docker-compose.sqlite.yml up --build # SQLite + local files
```

The compose files pass `ENV=${ENV:-production}` to the backend, so the stack
runs in production mode unless your `.env` says `ENV=development` (production
mode also needs a real `SECRET_KEY` of 32+ characters).
`docker-compose.gcp.yml` always forces `ENV=production`.

The UI is on http://localhost:8080 (nginx proxies `/api`). Both services have
healthchecks; `docker compose ps` shows `healthy` once `/api/health` answers.
Operations, headers/CSP and backups: `docs/OPERATIONS.md`.
