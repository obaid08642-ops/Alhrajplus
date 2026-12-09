#!/usr/bin/env python3
"""Generate the mobile i18n table from the canonical web source.

The web table (frontend/src/auto_translations.json, guarded by
tools/i18n_source.py) is the single source of truth. The mobile app
(mobile/src/I18nContext.js) historically kept a hand-copied subset that
drifted: of the keys both tables share, dozens of values no longer
match the canonical text.

Modes:
  check  Report drift only (exit 1 when shared keys differ).
  sync   Rewrite the mobile language blocks in place: shared keys take
         the canonical value, mobile-only keys are preserved verbatim,
         canonical-only keys are reported but NOT added (the app bundle
         should not carry strings no screen uses; add a key to mobile
         by using it, then re-run sync).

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
MOBILE = ROOT / "mobile" / "src" / "I18nContext.js"
LANGS = ["en", "ur", "hi", "bn", "fr"]


def extract_block(src: str, lang: str) -> tuple[dict, tuple[int, int]]:
    m = re.search(rf"\n    {lang}: \{{(.*?)\n    \}}", src, re.DOTALL)
    if not m:
        raise SystemExit(f"language block not found: {lang}")
    entries: dict[str, str] = {}
    for line in m.group(1).splitlines():
        line = line.strip().rstrip(",")
        if not line.startswith('"'):
            continue
        try:
            entries.update(json.loads("{" + line + "}"))
        except Exception:
            print(f"  warning: unparsable line in {lang} block: {line[:60]}...")
    return entries, (m.start(1), m.end(1))


def placeholders(s: str | None) -> set:
    return set(re.findall(r"\{(\w+)\}", s or ""))


def main() -> int:
    mode = sys.argv[1] if len(sys.argv) > 1 else "check"
    if mode not in ("check", "sync"):
        print(__doc__)
        return 2
    canonical = json.loads(CANONICAL.read_text(encoding="utf-8"))
    src = MOBILE.read_text(encoding="utf-8")

    total_drift = 0
    total_conflicts = 0
    new_src = src
    # Replace blocks from the end of the file backwards so offsets stay valid.
    blocks = []
    for lang in LANGS:
        entries, span = extract_block(src, lang)
        blocks.append((lang, entries, span))
    for lang, entries, (start, end) in sorted(blocks, key=lambda b: -b[2][0]):
        drift = 0
        conflicts = []
        merged = dict(entries)
        for key, value in entries.items():
            canon_entry = canonical.get(key)
            if not canon_entry:
                continue
            canon_value = canon_entry.get(lang)
            if canon_value is None or canon_value == value:
                continue
            if placeholders(canon_value) != placeholders(value):
                conflicts.append(key)
                continue
            drift += 1
            merged[key] = canon_value
        shared = sum(1 for k in entries if k in canonical)
        canonical_only = sum(1 for k in canonical if k not in entries)
        broken = sum(1 for k in entries if "�" in k)
        print(f"{lang}: {len(entries)} keys, {shared} shared, {drift} drifted, "
              f"{len(conflicts)} placeholder conflicts, {canonical_only} canonical-only (not added)"
              + (f", {broken} keys contain U+FFFD" if broken else ""))
        total_drift += drift
        total_conflicts += len(conflicts)
        if mode == "sync" and drift:
            body = "".join(
                f"\n        {json.dumps(k, ensure_ascii=False)}: {json.dumps(v, ensure_ascii=False)},"
                for k, v in merged.items()
            ) + "\n    "
            new_src = new_src[:start] + body + new_src[end:]
    if mode == "sync":
        if new_src != src:
            MOBILE.write_text(new_src, encoding="utf-8")
            print(f"synced: rewrote mobile blocks ({total_drift} values updated)")
        else:
            print("synced: already up to date")
        return 0
    print(f"check: {total_drift} drifted values, {total_conflicts} conflicts")
    return 1 if total_drift else 0


if __name__ == "__main__":
    raise SystemExit(main())
