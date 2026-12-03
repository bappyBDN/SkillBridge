# Backend API image. Used by render.yaml (dockerfilePath ./backend/Dockerfile) and
# by every docker-compose file. Base images are pinned to a patch release; bump
# them deliberately (see docs/OPERATIONS.md, "Quality gates").
FROM python:3.12.14-slim-trixie

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-eng \
    tesseract-ocr-ben \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# requirements-cloud.txt (boto3) is always installed so STORAGE_BACKEND=s3 works.
# requirements-graph.txt (Meilisearch/Neo4j clients) is optional: the default
# GraphRAG retrieval is the database knowledge graph and needs neither.
# No spaCy model is downloaded: SPACY_MODEL defaults to blank:en (tokenizer only).
ARG INSTALL_GRAPH_EXTRAS=false
COPY requirements.txt requirements-cloud.txt requirements-graph.txt ./
RUN pip install --no-cache-dir -r requirements.txt -r requirements-cloud.txt \
    && if [ "$INSTALL_GRAPH_EXTRAS" = "true" ]; then pip install --no-cache-dir -r requirements-graph.txt; fi
# backend/.dockerignore keeps data/, .env, *.db and .secret out of the image.
# No secrets are baked in: SECRET_KEY, DATABASE_URL and provider keys come from
# the runtime environment.
COPY . .
RUN useradd -m app && mkdir -p /data && chown app /data
USER app
# start.sh listens on $PORT (default 8000). Render injects PORT itself.
EXPOSE 8000
# Liveness only (cheap, no DB round trip). Readiness is GET /api/ready.
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s CMD python -c "import os,urllib.request;urllib.request.urlopen('http://localhost:%s/api/health' % os.getenv('PORT','8000'), timeout=2)"
# start.sh optionally seeds the GraphRAG question bank (idempotent), then launches uvicorn.
CMD ["sh", "start.sh"]
