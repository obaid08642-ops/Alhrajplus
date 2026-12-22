#!/usr/bin/env python3
"""Generate the mobile i18n tables from the canonical web source.

The web table (frontend/src/auto_translations.json, guarded by
tools/i18n_source.py) is the single source of truth. The mobile app
historically kept hand-copied subsets inside I18nContext.js that
drifted; the dictionaries now live one file per language
(mobile/src/i18n/<lang>.js, merged former STRINGS + SHARED_UI_STRINGS
projection) and I18nContext lazy-requires only the active language.

Modes:
  check  Report drift only (exit 1 when shared keys differ or a table
         contains duplicate keys, which JS silently resolves last-wins).
  sync   Rewrite the mobile dictionaries in place: shared keys take the
         canonical value, mobile-only keys are preserved verbatim,
         duplicate keys collapse to one entry, canonical-only keys are
         reported but NOT added (the app bundle should not carry
         strings no screen uses; add a key to mobile by using it, then
         re-run sync).

A value is never overwritten when the two sides disagree on the set of
{placeholders} it contains — those are reported as conflicts for a
human, because mobile and web interpolate differently in places.

Usage: python3 tools/i18n_mobile.py [check|sync]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CANONICAL = ROOT / "frontend" / "src" / "auto_translations.json"
MOBILE_DIR = ROOT / "mobile" / "src" / "i18n"
LANGS = ["en", "ur", "hi", "bn", "fr"]


def _parse_entries(body: str, label: str) -> tuple[dict, list[str]]:
    entries: dict = {}
    duplicates: list[str] = []
    for line in body.splitlines():
        line = line.strip().rstrip(",")
        if not line.startswith('"'):
            continue
        try:
            parsed = json.loads("{" + line + "}")
        except Exception:
            print(f"  warning: unparsable line in {label}: {line[:60]}...")
            continue
        for key in parsed:
            if key in entries:
                duplicates.append(key)
        entries.update(parsed)
    return entries, duplicates


def extract_dictionary(lang: str) -> tuple[dict, list[str]]:
    """Parse mobile/src/i18n/<lang>.js (one `"key": "value",` per line)."""
    path = MOBILE_DIR / f"{lang}.js"
    if not path.exists():
        raise SystemExit(f"mobile dictionary not found: {path}")
    body = path.read_text(encoding="utf-8")
    if "module.exports = {" not in body:
        raise SystemExit(f"dictionary table not found in {path}")
    return _parse_entries(body, f"{lang} dictionary")


def placeholders(s: str | None) -> set:
    return set(re.findall(r"\{(\w+)\}", s or ""))


def _sync_value(canonical: dict, key: str, lang: str, value: str,
                conflicts: list[str]) -> tuple[str, bool]:
    """Return (value to keep, drifted?) for one mobile value."""
    canon_entry = canonical.get(key)
    if not canon_entry:
        return value, False
    canon_value = canon_entry.get(lang)
    if canon_value is None or canon_value == value:
        return value, False
    if placeholders(canon_value) != placeholders(value):
        conflicts.append(key)
        return value, False
    return canon_value, True


def main() -> int:
    mode = sys.argv[1] if len(sys.argv) > 1 else "check"
    if mode not in ("check", "sync"):
        print(__doc__)
        return 2
    canonical = json.loads(CANONICAL.read_text(encoding="utf-8"))

    total_drift = 0
    total_conflicts = 0
    total_duplicates = 0

    for lang in LANGS:
        entries, duplicates = extract_dictionary(lang)
        drift = 0
        conflicts: list[str] = []
        merged = {}
        for key, value in entries.items():
            merged[key], drifted = _sync_value(canonical, key, lang, value, conflicts)
            drift += drifted
        shared = sum(1 for k in entries if k in canonical)
        canonical_only = sum(1 for k in canonical if k not in entries)
        broken = sum(1 for k in entries if "\ufffd" in k)
        print(f"{lang}: {len(entries)} keys, {shared} shared, {drift} drifted, "
              f"{len(conflicts)} placeholder conflicts, {canonical_only} canonical-only (not added)"
              + (f", {len(duplicates)} duplicate keys" if duplicates else "")
              + (f", {broken} keys contain U+FFFD" if broken else ""))
        total_drift += drift
        total_conflicts += len(conflicts)
        total_duplicates += len(duplicates)
        if mode == "sync" and (drift or duplicates):
            path = MOBILE_DIR / f"{lang}.js"
            header = path.read_text(encoding="utf-8").split("module.exports = {")[0]
            body = header + "module.exports = {\n" + "".join(
                f"    {json.dumps(k, ensure_ascii=False)}: {json.dumps(v, ensure_ascii=False)},\n"
                for k, v in merged.items()
            ) + "};\n"
            path.write_text(body, encoding="utf-8")
            print(f"synced: rewrote {path.relative_to(ROOT)}")

    if mode == "sync":
        if not (total_drift or total_duplicates):
            print("synced: already up to date")
        return 0
    print(f"check: {total_drift} drifted values, {total_conflicts} conflicts, "
          f"{total_duplicates} duplicate keys")
    return 1 if (total_drift or total_duplicates) else 0


if __name__ == "__main__":
    raise SystemExit(main())
