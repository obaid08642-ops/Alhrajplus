"""One-shot migration job: indexes + backfills, run once per deploy.

    cd backend && MIGRATION_MODE=job python scale_migrate.py

Exit codes: 0 = clean, 1 = index/backfill failures (deploy should
stop and a human should read the log), 2 = Mongo unreachable.
Services at growth/large tiers run MIGRATION_MODE=job and skip
this work at boot, so a 200-500 instance fleet never thunders
Mongo with identical index builds on scale-out. Idempotent: safe
to re-run; every step is create-if-missing / fill-if-missing.
"""
import asyncio
import json
import logging
import os
import sys

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("haraj_plus.scale_migrate")


async def main() -> int:
    os.environ.setdefault("MIGRATION_MODE", "job")
    import server  # heavy import: DB handles + migration functions

    try:
        await asyncio.wait_for(
            server.client.admin.command("ping"), timeout=10.0)
    except Exception as exc:
        logger.error("[migrate] Mongo unreachable: %s",
                     type(exc).__name__)
        return 2
    result = await server.run_migrations()
    print(json.dumps(result, ensure_ascii=False, default=str))
    if not result["ok"]:
        logger.error("[migrate] failures present -- see result above")
        return 1
    logger.info("[migrate] clean")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
