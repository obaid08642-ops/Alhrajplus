#!/usr/bin/env python3
"""Split the canonical web translation table into per-language chunks.

Phase 9 slice B: `frontend/src/auto_translations.json` (2135 keys x 5
languages, ~216 KB gzip) used to ship inside the entry chunk for every
visitor, including Arabic-default ones who need none of it. The canonical
table stays the single source of truth (i18n guard/coverage/mobile sync all
read it); this tool derives `frontend/src/i18n/auto_<lang>.json`
({arabic_source: translation}) which I18nContext lazy-loads per active
language via dynamic import, so webpack emits one chunk per language and
only the active one is fetched.

Usage:
  python3 tools/split_translations.py           # regenerate chunks
  python3 tools/split_translations.py --check   # fail if chunks drift
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TABLE = ROOT / "frontend" / "src" / "auto_translations.json"
OUT_DIR = ROOT / "frontend" / "src" / "i18n"
LANGS = ["en", "ur", "hi", "bn", "fr"]


def expected(table: dict | None = None) -> dict[str, dict[str, str]]:
    if table is None:
        table = json.loads(TABLE.read_text(encoding="utf-8"))
    # Fail loudly instead of silently dropping data the chunks cannot
    # carry: a new language added to the canonical table but not to LANGS
    # (and I18nContext's loaders) would otherwise pass --check while its
    # translations never ship; a non-string value would ship as-is and
    # break tr()'s string contract.
    problems = []
    for key, entry in table.items():
        if not isinstance(entry, dict):
            problems.append(f"entry is not a language map: {key!r}")
            continue
        for lang, value in entry.items():
            if lang not in LANGS:
                problems.append(f"unknown language {lang!r} (add to LANGS + I18nContext loaders): {key!r}")
            elif not isinstance(value, str):
                problems.append(f"non-string {lang} translation: {key!r}")
    if problems:
        raise ValueError("canonical table cannot be split:\n  " + "\n  ".join(problems[:20]))
    return {
        lang: {key: entry[lang] for key, entry in table.items() if entry.get(lang)}
        for lang in LANGS
    }


def render(chunk: dict[str, str]) -> str:
    return json.dumps(chunk, ensure_ascii=False, separators=(",", ":")) + "\n"


def main() -> int:
    check = "--check" in sys.argv[1:]
    try:
        chunks = expected()
    except ValueError as exc:
        print(exc)
        return 1
    drift = []
    if check and OUT_DIR.exists():
        # A stale chunk for a removed/renamed language is drift too.
        want_files = {f"auto_{lang}.json" for lang in LANGS}
        drift += [
            str(p.relative_to(ROOT))
            for p in sorted(OUT_DIR.glob("auto_*.json"))
            if p.name not in want_files
        ]
    for lang, chunk in chunks.items():
        path = OUT_DIR / f"auto_{lang}.json"
        want = render(chunk)
        if check:
            have = path.read_text(encoding="utf-8") if path.exists() else None
            if have != want:
                drift.append(str(path.relative_to(ROOT)))
        else:
            OUT_DIR.mkdir(parents=True, exist_ok=True)
            path.write_text(want, encoding="utf-8")
    if check and drift:
        print("translation chunks drifted from canonical table:", ", ".join(drift))
        print("run: python3 tools/split_translations.py")
        return 1
    total = sum(len(c) for c in chunks.values())
    print(f"{'check ok' if check else 'wrote'}: {len(chunks)} language chunks, "
          f"{total} entries from {TABLE.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
