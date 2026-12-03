# SkillBridge Global R0 - OPTIONAL single-container image (frontend + API in one process).
#
# NOT used by the supported deployments:
#   - render.yaml builds backend/Dockerfile (API only); the SPA is hosted on Vercel.
#   - docker-compose*.yml build backend/Dockerfile + frontend/Dockerfile (nginx).
# Use this image only for a local smoke test or behind a proxy that adds the
# security headers (CSP, HSTS, Permissions-Policy), e.g. deploy/Caddyfile:
# serve.py mounts the built SPA without the nginx/Vercel header set.
#
#   docker build -t skillbridge .
#   docker run -e ENV=development -e SECRET_KEY="$(openssl rand -hex 32)" -p 8000:8000 skillbridge
#
# The app listens on $PORT (default 8000, matching EXPOSE). To use another port,
# set it on both sides: docker run -e PORT=8080 -p 8080:8080 ...

# ---- 1. Build the frontend -------------------------------------------------
FROM node:20.19.5-alpine3.22 AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ .
RUN npm run build

# ---- 2. Runtime ------------------------------------------------------------
FROM python:3.12.14-slim-trixie
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    WEB_DIR=/app/web \
    DB_PATH=/data/skillbridge.db \
    PORT=8000

# Match the backend image: scanned English/Bangla CVs need Tesseract.
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-ben \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# Same dependency set as backend/Dockerfile: boto3 always (STORAGE_BACKEND=s3),
# Meilisearch/Neo4j clients only with --build-arg INSTALL_GRAPH_EXTRAS=true.
ARG INSTALL_GRAPH_EXTRAS=false
COPY backend/requirements.txt backend/requirements-cloud.txt backend/requirements-graph.txt ./
RUN pip install --no-cache-dir -r requirements.txt -r requirements-cloud.txt \
    && if [ "$INSTALL_GRAPH_EXTRAS" = "true" ]; then pip install --no-cache-dir -r requirements-graph.txt; fi
COPY backend/ .

# Built frontend becomes the static site served by FastAPI.
COPY --from=web /web/dist /app/web

# Run as an unprivileged user (same approach as backend/Dockerfile). /data holds
# the SQLite fallback and local file storage when those are used.
RUN useradd -m app && mkdir -p /data && chown app /data
USER app
EXPOSE 8000
# Liveness only (cheap, no DB round trip). Readiness is GET /api/ready.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import os,urllib.request;urllib.request.urlopen('http://localhost:%s/api/health' % os.getenv('PORT','8000'), timeout=4)"

# No secrets are baked into the image: SECRET_KEY, DATABASE_URL and provider keys
# are supplied at runtime (docker run -e ... or platform environment variables).
CMD ["sh", "/app/start.sh"]
