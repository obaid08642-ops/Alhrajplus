#!/usr/bin/env python3
"""Fail when the pre-rename brand returns to runtime surfaces.

Scope: web/mobile/workers/backend runtime code, store metadata, SEO
data, DB seed files and current ops tooling. DB-stored reference
text itself is cleaned by migration 0081 (2027-01-01: production
categories still said the old name in six Gulf countries while
this guard was green — code-only scanning missed stored data). Documented exceptions only (see
docs/OLD-BRAND-REMOVAL-AR.md): the real competitor named Haraj in
comparison/keyword-guard data, the owner-decision bundle id and Expo
owner, the internal identifier-hash namespace, load-test denylist,
and tests asserting the old scheme/logo stay retired.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PATTERN = re.compile(r"حراج|haraj|alhraj", re.IGNORECASE)
PATHS = [
    "frontend/src", "frontend/public", "mobile/src", "mobile/App.js",
    "mobile/app.json", "mobile/app.config.deeplinks.js",
    "mobile/store-metadata.json", "workers/src", "workers/loadtest",
    "workers/seeds",
    "backend", "data/seo", "tools", "scripts",
]
SKIP_PARTS = ("/tests/", "/data/", "locations_data", "__pycache__")
# (path suffix, allowed substring) — every entry is documented in
# docs/OLD-BRAND-REMOVAL-AR.md; adding one needs the same treatment.
ALLOW = [
    ("backend/keywords.py", ""),               # competitor brand guard
    ("backend/market_gap.py", "Haraj"),       # competitor follow-up
    ("backend/seo_s5.py", "haraj"),           # competitor comparison
    ("backend/trust_core.py", "alhrajplus-"),  # hash namespace
    ("workers/src/phase7-seo.ts", "haraj"),   # competitor comparison
    ("workers/src/listings-routes.ts", "alhrajplus-"),  # hash namespace
    ("workers/src/auto-approve.mjs", "Haraj"),  # competitor comment
    ("backend/server.py", "Haraj/OLX"),       # competitor scale comment
    ("tools/check_seo_guard.py", "haraj.com"),  # competitor denylist
    ("tools/gen_citation_questions.py", "Haraj"),  # brand probe guard
    ("tools/check_old_brand.py", ""),         # this guard itself
    ("scripts/mongo_backup.sh", "alhraj-"),   # old backup discovery
    ("workers/loadtest/lib/guard.js", "alhraj"),  # load denylist
    ("mobile/src/screens/ChatScreen.js", "alhrajplus-call-ringtone"),  # binary rename pending owner channel
]


def allowed(path: str, line: str) -> bool:
    if "com.harajplus.app" in line or "com.harajplus.web" in line:
        return True  # bundle / Services ID: owner decision
    if path.endswith("mobile/app.json") and '"owner": "harajplus"' in line:
        return True  # Expo owner: owner decision
    if "logo-haraj" in line and "__tests__" in path:
        return True  # guard test asserting absence
    if "__tests__" in path and ("not.toMatch" in line
            or "no haraj" in line.lower()):
        return True  # guard test asserting the old brand stays retired
    return any(path.endswith(suffix) and needle in line
               for suffix, needle in ALLOW)


def main() -> int:
    out = subprocess.run(
        ["git", "grep", "-I", "-i", "-n", "-E", r"حراج|haraj|alhraj",
         "--", *PATHS],
        cwd=ROOT, capture_output=True)
    offenders = []
    for raw in out.stdout.decode("utf-8", "replace").splitlines():
        path = raw.split(":", 1)[0]
        if any(part in path for part in SKIP_PARTS):
            continue
        if path.endswith((".md", ".txt", ".csv")) and "data/seo" not in path:
            continue
        if not allowed(path, raw):
            offenders.append(raw[:240])
    if offenders:
        print("old-brand traces on runtime surfaces:")
        print("\n".join(offenders))
        return 1
    print("old-brand guard ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
