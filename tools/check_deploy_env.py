#!/usr/bin/env python3
"""Fail-closed production env checklist (docs/DEPLOY-RUNBOOK-AR.md §1).

Reads the process environment only — never prints secret values,
only names and verdicts. Exit 1 on any error.

  APP_ENV=production SITE_URL=https://www.example.com ... \
      python3 tools/check_deploy_env.py
  python3 tools/check_deploy_env.py --list   # names only, no verdict
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
import site_config as cfg  # noqa: E402

# (name, required_in_production, note) — mirrors the runbook table.
CHECKS = [
    ("APP_ENV", True, "must be exactly 'production' for a real launch"),
    ("SITE_URL", True, "single domain plug-in (FRONTEND_URL legacy alias)"),
    ("MONGO_URL", True, "database connection"),
    ("DB_NAME", True, "explicit database name (scripts refuse to guess)"),
    ("JWT_SECRET", True, ">=32 chars, not a known default"),
    ("ADMIN_EMAIL", True, "canonical admin"),
    ("ADMIN_PASSWORD", True, "real value, not a known default"),
    ("REDIS_URL", True, "readiness is 503 without it in production"),
    ("MFA_ENCRYPTION_KEY", False, "strongly recommended; else derived from JWT with a log warning"),
    ("CRON_SECRET", True, "header-only cron auth"),
    ("CORS_ORIGINS", False, "defaults derive from SITE_URL; if set must include it, never '*' with credentials"),
    ("BACKEND_PUBLIC_URL", False, "only when the API origin really differs from SITE_URL"),
    ("BACKGROUND_WORKER_MODE", False, "'leader' on exactly one instance, 'off' elsewhere"),
]
KNOWN_DEFAULTS = {"secret", "changeme", "change-me", "password",
                  "admin", "admin123", "dev-secret", "test"}


def check(env):
    errors, warnings = [], []
    app_env = str(env.get("APP_ENV") or "").strip().lower()
    # Fail-closed, mirroring the backend: anything not explicitly
    # dev/test/local is treated as production.
    production = app_env not in ("dev", "development", "test", "local")
    if app_env != "production":
        warnings.append(
            f"APP_ENV={app_env or '(unset)'} — set APP_ENV=production "
            "explicitly for a real launch"
            + ("" if production else " (non-production checks)"))
    errors += cfg.env_errors(env, production=production)
    for name, required, _note in CHECKS:
        if name in ("APP_ENV", "SITE_URL"):
            continue
        val = str(env.get(name) or "").strip()
        if production and required and not val:
            errors.append(f"{name} is not set (required in production)")
        elif production and not required and not val:
            warnings.append(f"{name} not set (optional — see runbook)")
    jwt = str(env.get("JWT_SECRET") or "")
    if jwt and (len(jwt) < 32 or jwt.lower() in KNOWN_DEFAULTS):
        errors.append("JWT_SECRET is too short or a known default")
    admin_pw = str(env.get("ADMIN_PASSWORD") or "")
    if admin_pw and admin_pw.lower() in KNOWN_DEFAULTS:
        errors.append("ADMIN_PASSWORD is a known default")
    cors = str(env.get("CORS_ORIGINS") or "").strip()
    if production and cors == "*":
        errors.append("CORS_ORIGINS='*' with credentialed CORS is forbidden")
    mode = str(env.get("BACKGROUND_WORKER_MODE") or "").strip()
    if mode and mode not in ("leader", "off", "auto"):
        errors.append(f"BACKGROUND_WORKER_MODE={mode!r} not in leader/off/auto")
    return errors, warnings


def main(argv):
    if "--list" in argv:
        for name, required, note in CHECKS:
            print(f"{name}\t{'required' if required else 'optional'}\t{note}")
        return 0
    errors, warnings = check(dict(os.environ))
    for w in warnings:
        print(f"WARN  {w}")
    for e in errors:
        print(f"ERROR {e}")
    if errors:
        print(f"deploy env: {len(errors)} error(s) — DO NOT DEPLOY")
        return 1
    print("deploy env: OK (no secret values were printed)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
