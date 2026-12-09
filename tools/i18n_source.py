#!/usr/bin/env python3
"""Single-source guard + normalizer for the web translation table.

Audit P0/P1 context: UI translations live in three hand-maintained copies
(web `frontend/src/auto_translations.json`, an inline table in the mobile
app, and `backend/i18n_data.py` for category/option labels), all keyed by
the Arabic sentence itself. Until the stable-key migration lands, the web
table is the canonical source for sentence-keyed UI strings, and this tool
keeps it clean:

  check     — fail (exit 1) on any of:
              * a key that differs from its trimmed form (the runtime looks
                keys up trimmed, so such entries can never be hit),
              * literal backslash escapes (``\\n``) baked into keys or values
                by a past export bug — they render as visible "\\n" text,
              * a missing or empty translation in any supported language.
  normalize — rewrite the table with keys/values cleaned (literal escapes
              become real newlines, keys trimmed), merging entries that
              collide after cleaning instead of dropping translations.

Usage:
    python3 tools/i18n_source.py check
    python3 tools/i18n_source.py normalize
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TABLE = ROOT / "frontend" / "src" / "auto_translations.json"
LANGS = ["en", "ur", "hi", "bn", "fr"]


def _unescape(text: str) -> str:
    # The export bug double-escaped newlines: values contain the two
    # characters backslash+n (sometimes doubled). Restore real newlines.
    out = text.replace("\\\\n", "\n").replace("\\n", "\n")
    return out


def clean_key(key: str) -> str:
    return _unescape(key).strip()


def problems(table: dict) -> list[str]:
    issues: list[str] = []
    for key, entry in table.items():
        if key != key.strip():
            issues.append(f"key has leading/trailing whitespace: {key!r}")
        if "\\n" in key or "\\\\n" in key:
            issues.append(f"key contains a literal newline escape: {key!r}")
        if not isinstance(entry, dict):
            issues.append(f"entry is not a language map: {key!r}")
            continue
        for lang in LANGS:
            value = entry.get(lang)
            if value is None or not str(value).strip():
                issues.append(f"missing/empty '{lang}' translation: {key!r}")
            elif "\\n" in str(value) or "\\\\n" in str(value):
                issues.append(f"'{lang}' value contains a literal newline escape: {key!r}")
    return issues


def normalize(table: dict) -> dict:
    cleaned: dict[str, dict] = {}
    for key, entry in table.items():
        new_key = clean_key(key)
        new_entry = {
            lang: _unescape(str(value)) for lang, value in (entry or {}).items()
        }
        if new_key in cleaned:
            # Merge: never lose a translation the existing entry lacks.
            for lang, value in new_entry.items():
                if not cleaned[new_key].get(lang):
                    cleaned[new_key][lang] = value
        else:
            cleaned[new_key] = new_entry
    return cleaned


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[1] not in ("check", "normalize"):
        print(__doc__)
        return 2
    table = json.loads(TABLE.read_text(encoding="utf-8"))
    if argv[1] == "check":
        issues = problems(table)
        for issue in issues:
            print(f"i18n: {issue}")
        print(f"i18n: {len(table)} keys, {len(issues)} problem(s)")
        return 1 if issues else 0
    cleaned = normalize(table)
    TABLE.write_text(
        json.dumps(cleaned, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    remaining = problems(cleaned)
    print(
        f"i18n: normalized {len(table)} -> {len(cleaned)} keys; "
        f"{len(remaining)} problem(s) remain"
    )
    for issue in remaining:
        print(f"i18n: {issue}")
    return 1 if remaining else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
