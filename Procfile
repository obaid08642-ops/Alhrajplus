# RETIRED (S24/U-064): legacy Python processes, do not deploy.
web: cd backend && uvicorn server:app --host 0.0.0.0 --port ${PORT:-8080} --workers ${WEB_CONCURRENCY:-1} --backlog ${UVICORN_BACKLOG:-4096} --timeout-keep-alive ${UVICORN_KEEPALIVE_S:-30} --proxy-headers --forwarded-allow-ips='*'
worker: cd backend && SERVICE_ROLE=worker JOB_QUEUE_MODE=redis python scale_worker.py
ws: cd backend && SERVICE_ROLE=ws uvicorn server:app --host 0.0.0.0 --port ${PORT:-8080} --workers ${WEB_CONCURRENCY:-2} --backlog ${UVICORN_BACKLOG:-4096} --timeout-keep-alive ${UVICORN_KEEPALIVE_S:-30} --proxy-headers --forwarded-allow-ips='*'
migrate: cd backend && MIGRATION_MODE=job python scale_migrate.py
