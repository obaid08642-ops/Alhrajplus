#!/usr/bin/env python3
"""Fail-closed production env checklist for the Workers backend.

Production truth is Cloudflare Workers + D1 (backend/RETIRED.md,
docs/backend-truth/SOURCE-OF-TRUTH.md). The previous version of this
guard checked the retired Python/Mongo env (MONGO_URL, REDIS_URL,
JWT_SECRET, ...), so a green run proved nothing about the Worker and
a red run sent the owner planting names nothing reads.

Reads the process environment only — never prints secret values,
only names and verdicts. Exit 1 on any error. Run it in the shell/CI
context that holds the same names planted via `wrangler secret put`
plus the plain vars from workers/wrangler.toml [vars]:

  ENVIRONMENT=production SESSION_SIGNING_KEY=... PUBLIC_SITE_URL=... \
      python3 tools/check_deploy_env.py
  python3 tools/check_deploy_env.py --list   # names only, no verdict

Every name checked here must be declared in workers/src/env.ts; the
guard verifies that wiring itself, plus the wrangler bindings the
code expects (DB, CACHE, JOBS, MEDIA, CHAT_DO, AUCTION_DO).
"""
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent

# (name, required_in_production, note)
CHECKS = [
    ("ENVIRONMENT", True, "must be exactly 'production' for a real launch"),
    ("SESSION_SIGNING_KEY", True, ">=32 chars, not a known default; signs every session"),
    ("PUBLIC_SITE_URL", True, "https origin; canonical/sitemap/OG/app-links derive from it"),
    ("CORS_ORIGINS", True, "real frontend origins only, never '*' with credentials"),
    ("DEFAULT_COUNTRY", True, "ISO alpha-2 guest-browse fallback (SA/AE/KW/QA/BH/OM/EG)"),
    ("CRON_SECRET", True, "header-only auth for /api/cron/* hooks"),
    ("MFA_ENCRYPTION_KEY", False, "user TOTP enrollment stays off without it"),
    ("FRAUD_LINKAGE_HASH_KEY", False, "absent = ephemeral per-isolate HMAC key"),
    ("DEMAND_SIGNAL_SALT", False, "falls back to SESSION_SIGNING_KEY"),
    ("INDEXNOW_KEY", False, "IndexNow submission stays unconfigured without it"),
    ("VAPID_PUBLIC_KEY", False, "web push off unless the VAPID pair is planted"),
    ("VAPID_PRIVATE_KEY", False, "web push off unless the VAPID pair is planted"),
    ("EXPO_ACCESS_TOKEN", False, "mobile push off without it"),
]

# Names from the retired Python/Mongo backend. Planting them does
# nothing; seeing them means someone followed a stale runbook.
LEGACY_NAMES = (
    "APP_ENV", "SITE_URL", "MONGO_URL", "DB_NAME", "JWT_SECRET",
    "REDIS_URL", "BACKEND_PUBLIC_URL", "BACKGROUND_WORKER_MODE",
    "SENDER_EMAIL", "FRONTEND_URL", "SEO_FRONTEND_SHELL_URL",
)

KNOWN_DEFAULTS = {"secret", "changeme", "change-me", "password",
                  "admin", "admin123", "dev-secret", "test"}
COUNTRIES = {"SA", "AE", "KW", "QA", "BH", "OM", "EG"}
BINDINGS = ("DB", "CACHE", "JOBS", "MEDIA", "CHAT_DO", "AUCTION_DO")


def declared_env_names():
    text = (ROOT / "workers" / "src" / "env.ts").read_text(encoding="utf-8")
    return set(re.findall(r"(?m)^\s{2}([A-Z][A-Z0-9_]*)\??:", text))


def wrangler_bindings():
    text = (ROOT / "workers" / "wrangler.toml").read_text(encoding="utf-8")
    # Binding names only (binding = "X" / name = "X_DO"); ids and
    # values are never read or printed.
    names = set(re.findall(r'(?m)^binding\s*=\s*"(\w+)"', text))
    names |= set(re.findall(r'(?m)^name\s*=\s*"(\w+_DO)"', text))
    return names


def wiring_errors():
    """The guard itself must stay wired to Workers truth."""
    errors = []
    declared = declared_env_names()
    for name, _required, _note in CHECKS:
        if name not in declared:
            errors.append(
                f"{name} is checked here but not declared in "
                "workers/src/env.ts (guard drift)")
    missing = [b for b in BINDINGS if b not in wrangler_bindings()]
    if missing:
        errors.append(
            "workers/wrangler.toml is missing bindings the code "
            f"expects: {', '.join(missing)}")
    return errors


def check(env):
    errors, warnings = [], []
    environment = str(env.get("ENVIRONMENT") or "").strip().lower()
    # Fail-closed: anything not explicitly dev/test/local is production.
    production = environment not in ("dev", "development", "test", "local")
    if environment != "production":
        warnings.append(
            f"ENVIRONMENT={environment or '(unset)'} — set "
            "ENVIRONMENT=production explicitly for a real launch"
            + ("" if production else " (non-production checks)"))
    for name, required, _note in CHECKS:
        if name == "ENVIRONMENT":
            continue
        val = str(env.get(name) or "").strip()
        if production and required and not val:
            errors.append(f"{name} is not set (required in production)")
        elif production and not required and not val:
            warnings.append(f"{name} not set (optional — feature stays off)")
    key = str(env.get("SESSION_SIGNING_KEY") or "")
    if key and (len(key) < 32 or key.lower() in KNOWN_DEFAULTS):
        errors.append("SESSION_SIGNING_KEY is too short or a known default")
    site = str(env.get("PUBLIC_SITE_URL") or "").strip()
    if site:
        parsed = urlparse(site)
        if parsed.scheme != "https" or not parsed.netloc:
            errors.append("PUBLIC_SITE_URL must be an https origin")
    cors = str(env.get("CORS_ORIGINS") or "").strip()
    if production and cors == "*":
        errors.append("CORS_ORIGINS='*' with credentialed CORS is forbidden")
    country = str(env.get("DEFAULT_COUNTRY") or "").strip().upper()
    if country and country not in COUNTRIES:
        errors.append(
            f"DEFAULT_COUNTRY={country!r} is not a supported country")
    vapid = [bool(str(env.get(n) or "").strip())
             for n in ("VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY")]
    if production and any(vapid) and not all(vapid):
        errors.append(
            "VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY must be planted as a pair")
    legacy = [n for n in LEGACY_NAMES if str(env.get(n) or "").strip()]
    if legacy:
        warnings.append(
            "retired-backend names are set and ignored by the Worker: "
            + ", ".join(legacy)
            + " (see backend/RETIRED.md; plant the Workers names)")
    errors += wiring_errors()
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
