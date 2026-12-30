# RETIRED (S24/U-064): legacy Python/Mongo image, not a production
# deploy path. Workers/D1 only; see docs/backend-truth/SOURCE-OF-TRUTH.md.
# Dockerfile for Shaary FastAPI backend on Google Cloud Run
#
# Why WORKDIR=/app/backend (not /app)?
#   server.py uses bare imports like `from seed_data import ...` and
#   `from search_engine import ...`. Python finds these only when
#   /app/backend is in sys.path — which happens when WORKDIR is set to
#   /app/backend and the entry command is `uvicorn server:app`.
#   This matches the local supervisor setup exactly, so behaviour
#   on Cloud Run mirrors local dev.

FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    VIRTUAL_ENV=/opt/venv \
    PATH="/opt/venv/bin:$PATH"

# System deps required by some Python packages (bcrypt, pillow, etc.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    && rm -rf /var/lib/apt/lists/*

# 1. Install dependencies (cached layer) in an isolated virtual environment.
#    The final service process does not need root privileges.
WORKDIR /app
RUN python -m venv "$VIRTUAL_ENV"
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

# 2. Install emergentintegrations from Emergent's public CloudFront index.
#    Audit P1: the previous `|| true` let images build "successfully" with no
#    working AI integration, discovered only when a user hit an AI endpoint.
#    The build now fails loudly if the library cannot be installed.
RUN pip install --no-cache-dir emergentintegrations \
    --extra-index-url https://d33sy5i8bnduwe.cloudfront.net/simple/

# 3. Copy application code and drop privileges for the runtime process.
COPY backend/ /app/backend/
RUN groupadd --system appuser \
    && useradd --system --gid appuser --home-dir /nonexistent --shell /usr/sbin/nologin appuser \
    && chown -R appuser:appuser /app
USER appuser

# 4. Switch to the backend directory so Python imports resolve
#    exactly like in local dev (sys.path includes /app/backend).
WORKDIR /app/backend

# Cloud Run injects PORT=8080. EXPOSE is purely informational.
EXPOSE 8080

# Use shell form via `sh -c` to expand ${PORT}. `exec` makes uvicorn
# PID 1 inside the shell, so it receives SIGTERM cleanly on revision
# replacement (Cloud Run sends SIGTERM with a 10s grace period).
# Load-4000: workers/backlog/keep-alive are env-tunable per tier.
# WEB_CONCURRENCY should match instance vCPU (asyncio workers are
# single-threaded; 1 worker on a 2-vCPU instance wastes a core).
# Backlog 4096 absorbs same-second connection bursts at the socket
# instead of refusing them; keep-alive 30s (uvicorn default 5s cut
# queued requests with RemoteProtocolError under load).
CMD ["sh", "-c", "exec uvicorn server:app --host 0.0.0.0 --port ${PORT:-8080} --workers ${WEB_CONCURRENCY:-1} --backlog ${UVICORN_BACKLOG:-4096} --timeout-keep-alive ${UVICORN_KEEPALIVE_S:-30} --proxy-headers --forwarded-allow-ips='*'"]
