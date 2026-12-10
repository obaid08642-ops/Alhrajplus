#!/usr/bin/env python3
"""Web bundle-size report (Phase 7 slice 7B).

Usage: python3 tools/bundle_report.py [--json]

If ``frontend/build`` exists (CRA production build), reports every JS/CSS
chunk raw + gzip size, the entry chunk, and totals — the numbers that
decide first paint on slow networks. Without a build it falls back to
source-level signals (largest source files, lazy-route count, image
lazy-loading coverage) so the report is still useful in a fresh clone.
Exit code is always 0: this is a report, not a gate. A budget gate can
be layered on the --json output once the owner picks a budget.
"""
from __future__ import annotations

import gzip
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "frontend" / "build"
SRC = ROOT / "frontend" / "src"


def _kb(n: int) -> float:
    return round(n / 1024, 1)


def build_report() -> dict | None:
    static = BUILD / "static"
    if not static.is_dir():
        return None
    chunks = []
    for path in sorted(static.rglob("*")):
        if path.suffix not in (".js", ".css", ".json") or not path.is_file():
            continue
        raw = path.read_bytes()
        chunks.append({
            "file": str(path.relative_to(BUILD)),
            "bytes": len(raw),
            "gzip_bytes": len(gzip.compress(raw, compresslevel=9)),
        })
    chunks.sort(key=lambda c: -c["gzip_bytes"])
    entry = next((c for c in chunks
                  if re.search(r"static/js/main\.[^/]+\.js$", c["file"])), None)
    return {
        "chunks": chunks,
        "total_js_gzip_kb": _kb(sum(c["gzip_bytes"] for c in chunks
                                    if c["file"].endswith(".js"))),
        "total_css_gzip_kb": _kb(sum(c["gzip_bytes"] for c in chunks
                                     if c["file"].endswith(".css"))),
        "total_json_gzip_kb": _kb(sum(c["gzip_bytes"] for c in chunks
                                      if c["file"].endswith(".json"))),
        "entry_js_gzip_kb": _kb(entry["gzip_bytes"]) if entry else None,
        "chunk_count": len(chunks),
    }


def source_report() -> dict:
    # .json inputs count: auto_translations.json is bundled into the
    # JS and is one of the largest single inputs — excluding it hid
    # the real first-paint cost.
    files = [p for p in SRC.rglob("*")
             if p.suffix in (".js", ".jsx", ".css", ".json") and p.is_file()]
    largest = sorted(files, key=lambda p: -p.stat().st_size)[:15]
    app_js = (SRC / "App.js").read_text(errors="ignore") if (SRC / "App.js").exists() else ""
    img_total = img_lazy = 0
    for path in files:
        text = path.read_text(errors="ignore")
        for tag in re.findall(r"<img\b[^>]*>", text):
            img_total += 1
            if 'loading="lazy"' in tag or "loading={'lazy'}" in tag:
                img_lazy += 1
    return {
        "source_files": len(files),
        "largest_source_files": [
            {"file": str(p.relative_to(ROOT)), "kb": _kb(p.stat().st_size)}
            for p in largest],
        "lazy_routes": len(re.findall(r"\blazy\(\s*\(\)\s*=>", app_js)),
        "img_tags": img_total,
        "img_lazy": img_lazy,
    }


def main() -> int:
    report = {"build": build_report(), "source": source_report()}
    if "--json" in sys.argv:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0
    build = report["build"]
    if build:
        print(f"entry JS gzip: {build['entry_js_gzip_kb']} KB | "
              f"total JS gzip: {build['total_js_gzip_kb']} KB | "
              f"total CSS gzip: {build['total_css_gzip_kb']} KB | "
              f"total JSON gzip: {build['total_json_gzip_kb']} KB | "
              f"chunks: {build['chunk_count']}")
        for chunk in build["chunks"][:15]:
            print(f"  {_kb(chunk['gzip_bytes']):>8} KB gzip  {chunk['file']}")
    else:
        print("no frontend/build — run the CRA production build first "
              "for chunk sizes; source signals only:")
    src = report["source"]
    print(f"source files: {src['source_files']} | lazy routes: "
          f"{src['lazy_routes']} | img lazy: {src['img_lazy']}/{src['img_tags']}")
    for entry in src["largest_source_files"][:10]:
        print(f"  {entry['kb']:>8} KB  {entry['file']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
