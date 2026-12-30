#!/usr/bin/env python3
"""Speed-budget ratchet guard (SEO S1 slice D — loading speed).

Usage:
    python3 tools/check_speed_budget.py [--json] [--require-build]
                                        [--root PATH]

Budgets are a ratchet, not an aspiration: each ceiling/floor is the
value measured on 2026-12-10 (see docs/SEO-S1-SPEED-AR.md for the
measured numbers and methods) plus a small stated headroom, so the
guard fails when speed regresses but does not demand improvements
that belong to other slices.  Tighten a budget in the same PR that
improves the measured value; never raise one to fit a regression
without recording why in the doc.

Checks (every failure is named):
  entry_js_gzip_over_budget     entry (main.*.js) gzip size ceiling
  entry_css_gzip_over_budget    entry (main.*.css) gzip size ceiling
  total_js_gzip_over_budget     only when a ceiling is set (currently
                                report-only lazy total, reaudit defect 3)
  img_lazy_below_floor          share of <img> with loading="lazy"
  img_dimensions_below_floor    share of <img> with width+height
  font_families_over_budget     Google-Fonts families in index.html
  font_weights_over_budget      total requested font weights
  render_blocking_over_budget   head stylesheets + sync external scripts
  preconnect_missing            required <link rel="preconnect"> origins
  cache_header_missing          required Cache-Control rules in code
  build_stale                   frontend/build older than frontend
                                sources (reaudit 2026-12-12 defect 2:
                                the guard measured a pre-HEAD build)

Bundle checks need a CRA production build (frontend/build).  Without
one they are reported as "skipped" (source-only checks still run);
pass --require-build in CI after the build step to make a missing
build a failure (build_missing) instead of a silent skip.

Exit code 0 = within budget, 1 = at least one named failure.
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]

# --- Budgets: measured 2026-12-10 + headroom (see SEO-S1-SPEED-AR.md) ---
BUDGETS = {
    # Filled from the measured build; headroom stated per line.
    "entry_js_gzip_kb_max": 205.0,   # measured 184.8 + 10% = 203.3, rounded up
    "entry_css_gzip_kb_max": 20.0,    # measured 16.6 + 15% = 19.1, rounded up
    # Reaudit 2026-12-12 defect 3: the total ceiling kept being
    # re-baselined (1185 -> 1362) because lazy feature chunks grow
    # with the product; a moving ceiling is not a ratchet. Entry
    # JS/CSS stay strict ceilings; lazy total is REPORTED separately
    # (lazy_js_gzip_kb) with no ceiling. Measured 2026-12-12 fresh
    # build: entry 191.7, total 1367.3, lazy ~1175.6.
    "total_js_gzip_kb_max": None,
    "img_lazy_pct_min": 70.0,        # measured 75.0% - 5pp
    "img_dimensions_pct_min": 78.0,  # measured 83.3% - ~5pp
    "font_families_max": 2,          # S28: self-hosted Readex Pro + IBM Plex Sans Arabic (frontend/public/fonts/fonts.css)
    "font_weights_max": 3,           # S28 measured: Readex 700 + Plex 400/700 = 3 family-weights
    "render_blocking_max": 1,        # 1 font stylesheet; Emergent sync script removed batch4 slice B (measured 1)
    # S28: fonts are self-hosted; preconnect the origins first paint
    # actually calls (API, R2 media, legacy Cloudinary media).
    "required_preconnects": [
        "https://api.shaary.net",
        "https://media.shaary.net",
        "https://res.cloudinary.com",
    ],
    # (relative file, regex that must match, human label)
    # S28: Workers/Pages is the truth (S24 retired Python); rules point
    # at the files that actually serve, never backend/server.py.
    "required_cache_rules": [
        ("frontend/public/_headers", r"/static/\*[\s\S]{0,120}max-age=31536000, immutable",
         "Pages /static immutable 1y"),
        ("frontend/public/_headers", r"/sw\.js[\s\S]{0,80}no-cache",
         "Pages sw.js no-cache"),
        ("workers/src/public-cache.mjs", r"listings: 'public, max-age=60, s-maxage=60, stale-while-revalidate=300",
         "Workers listings tier s-maxage/SWR"),
        ("workers/src/public-cache.mjs", r"taxonomy: 'public, max-age=300, s-maxage=3600",
         "Workers taxonomy tier s-maxage=3600"),
        ("workers/src/public-cache.mjs", r"PRIVATE_PATH_PREFIXES",
         "Workers private paths never shared-cached"),
    ],
}


def _kb(n: int) -> float:
    return round(n / 1024, 1)


def measure_bundle(root: Path) -> dict | None:
    static = root / "frontend" / "build" / "static"
    if not static.is_dir():
        return None
    chunks = []
    for path in sorted(static.rglob("*")):
        if path.suffix not in (".js", ".css") or not path.is_file():
            continue
        raw = path.read_bytes()
        chunks.append({
            "file": str(path.relative_to(root / "frontend" / "build")),
            "bytes": len(raw),
            "gzip_kb": _kb(len(gzip.compress(raw, compresslevel=9))),
        })
    chunks.sort(key=lambda c: -c["gzip_kb"])
    entry_js = next((c for c in chunks
                     if re.search(r"static/js/main\.[^/]+\.js$", c["file"])), None)
    entry_css = next((c for c in chunks
                      if re.search(r"static/css/main\.[^/]+\.css$", c["file"])), None)
    return {
        "chunk_count": len(chunks),
        "js_chunk_count": sum(1 for c in chunks if c["file"].endswith(".js")),
        "css_chunk_count": sum(1 for c in chunks if c["file"].endswith(".css")),
        "entry_js_gzip_kb": entry_js["gzip_kb"] if entry_js else None,
        "entry_css_gzip_kb": entry_css["gzip_kb"] if entry_css else None,
        "total_js_gzip_kb": round(sum(c["gzip_kb"] for c in chunks
                                      if c["file"].endswith(".js")), 1),
        "total_css_gzip_kb": round(sum(c["gzip_kb"] for c in chunks
                                       if c["file"].endswith(".css")), 1),
        "largest_chunks": chunks[:10],
    }


IMG_TAG = re.compile(r"<img\b[^>]*?/?>", re.S)
LAZY = re.compile(r"""loading\s*=\s*(?:\{\s*["'`]lazy["'`]\s*\}|["']lazy["'])""")
EAGER = re.compile(r"""loading\s*=\s*(?:\{\s*["'`]eager["'`]\s*\}|["']eager["'])""")


def measure_images(root: Path) -> dict:
    src = root / "frontend" / "src"
    total = lazy = eager = fetch_priority = srcset = dimensions = decoding = 0
    files = [p for p in src.rglob("*")
             if p.suffix in (".js", ".jsx", ".ts", ".tsx") and p.is_file()
             and ".test." not in p.name] \
        if src.is_dir() else []
    for path in files:
        text = path.read_text(errors="ignore")
        for tag in IMG_TAG.findall(text):
            total += 1
            lazy += bool(LAZY.search(tag))
            eager += bool(EAGER.search(tag))
            fetch_priority += ("fetchPriority" in tag or "fetchpriority" in tag)
            srcset += ("srcSet" in tag or "srcset" in tag)
            dimensions += bool(re.search(r"\bwidth\s*=", tag)
                               and re.search(r"\bheight\s*=", tag))
            decoding += ("decoding" in tag)
    pct = (lambda n: round(100.0 * n / total, 1) if total else 0.0)
    return {
        "img_total": total, "img_lazy": lazy, "img_lazy_pct": pct(lazy),
        "img_eager": eager, "img_fetch_priority": fetch_priority,
        "img_srcset": srcset, "img_dimensions": dimensions,
        "img_dimensions_pct": pct(dimensions), "img_decoding": decoding,
    }


def measure_head(root: Path) -> dict:
    index = root / "frontend" / "public" / "index.html"
    html = index.read_text(errors="ignore") if index.exists() else ""
    head = html.split("</head>")[0] if "</head>" in html else html
    # Google Fonts families/weights from the css2 URL.
    families: dict[str, list[str]] = {}
    for href in re.findall(r'href="([^"]*fonts\.googleapis\.com/css2[^"]*)"', head):
        for fam in parse_qs(urlparse(href.replace("&amp;", "&")).query).get("family", []):
            name, _, spec = fam.partition(":")
            weights = re.findall(r"\d{3}", spec)
            families[name.replace("+", " ")] = weights or ["400"]
    # Self-hosted @font-face (S28): families/weights from fonts.css;
    # unicode-range subsets of one family-weight count once.
    fonts_css = root / "frontend" / "public" / "fonts" / "fonts.css"
    if fonts_css.exists():
        for block in re.findall(r"@font-face\s*\{([^}]*)\}",
                                fonts_css.read_text(errors="ignore")):
            fam = re.search(r'font-family:\s*"?([^";]+)"?\s*;', block)
            weight = re.search(r"font-weight:\s*(\d{3})", block)
            if fam:
                weights = families.setdefault(fam.group(1).strip(), [])
                w = weight.group(1) if weight else "400"
                if w not in weights:
                    weights.append(w)
    stylesheets = re.findall(r'<link\b[^>]*rel="stylesheet"[^>]*>', head)
    sync_scripts = [tag for tag in re.findall(r"<script\b[^>]*>", head)
                    if "src=" in tag and "async" not in tag and "defer" not in tag]
    preconnects = re.findall(r'<link\b[^>]*rel="preconnect"[^>]*href="([^"]+)"', head)
    preconnects += re.findall(r'<link\b[^>]*href="([^"]+)"[^>]*rel="preconnect"', head)
    return {
        "font_families": families,
        "font_family_count": len(families),
        "font_weight_count": sum(len(w) for w in families.values()),
        "head_stylesheets": len(stylesheets),
        "head_sync_external_scripts": len(sync_scripts),
        "render_blocking": len(stylesheets) + len(sync_scripts),
        "preconnects": sorted(set(preconnects)),
    }


def measure_cache_rules(root: Path, budgets: dict) -> list[dict]:
    results = []
    for rel, pattern, label in budgets["required_cache_rules"]:
        path = root / rel
        text = path.read_text(errors="ignore") if path.exists() else ""
        results.append({"file": rel, "label": label,
                        "present": bool(re.search(pattern, text))})
    return results


def build_freshness(root: Path) -> dict | None:
    """None when no build; else whether build/index.html is at least
    as new as every frontend source that feeds it. A stale build makes
    every bundle number a measurement of old code, so the guard must
    say so instead of reporting green on history."""
    build_index = root / "frontend" / "build" / "index.html"
    if not build_index.is_file():
        return None
    built_at = build_index.stat().st_mtime
    newest, newest_file = 0.0, ""
    for base in (root / "frontend" / "src", root / "frontend" / "public"):
        if not base.is_dir():
            continue
        for path in base.rglob("*"):
            if path.is_file() and path.stat().st_mtime > newest:
                newest, newest_file = path.stat().st_mtime, str(
                    path.relative_to(root))
    for extra in ("frontend/package.json", "frontend/agent-markdown-proxy.ts"):
        path = root / extra
        if path.is_file() and path.stat().st_mtime > newest:
            newest, newest_file = path.stat().st_mtime, extra
    return {"fresh": built_at >= newest, "built_at": built_at,
            "newest_source": newest_file, "newest_source_at": newest}


def evaluate(root: Path, budgets: dict | None = None,
             require_build: bool = False) -> dict:
    budgets = budgets or BUDGETS
    bundle = measure_bundle(root)
    freshness = build_freshness(root)
    images = measure_images(root)
    head = measure_head(root)
    cache = measure_cache_rules(root, budgets)
    failures: list[dict] = []
    skipped: list[str] = []

    def fail(name: str, detail: str) -> None:
        failures.append({"check": name, "detail": detail})

    if bundle is None:
        if require_build:
            fail("build_missing",
                 "frontend/build not found but --require-build was passed")
        else:
            skipped.append("bundle (no frontend/build; run CRA build, "
                           "or pass --require-build in CI)")
    else:
        if freshness and not freshness["fresh"]:
            fail("build_stale",
                 f"frontend/build predates {freshness['newest_source']} "
                 "— bundle numbers measure old code; rebuild first")
        for key, measured, name in (
            ("entry_js_gzip_kb_max", bundle["entry_js_gzip_kb"],
             "entry_js_gzip_over_budget"),
            ("entry_css_gzip_kb_max", bundle["entry_css_gzip_kb"],
             "entry_css_gzip_over_budget"),
            ("total_js_gzip_kb_max", bundle["total_js_gzip_kb"],
             "total_js_gzip_over_budget"),
        ):
            ceiling = budgets.get(key)
            if ceiling is None:
                skipped.append(f"{name} (no ceiling set)")
            elif measured is None:
                fail(name, "entry chunk not found in build output")
            elif measured > ceiling:
                fail(name, f"measured {measured} KB gzip > ceiling {ceiling} KB")

    if images["img_total"] and images["img_lazy_pct"] < budgets["img_lazy_pct_min"]:
        fail("img_lazy_below_floor",
             f"lazy {images['img_lazy']}/{images['img_total']} "
             f"= {images['img_lazy_pct']}% < floor {budgets['img_lazy_pct_min']}%")
    if images["img_total"] and \
            images["img_dimensions_pct"] < budgets["img_dimensions_pct_min"]:
        fail("img_dimensions_below_floor",
             f"width+height {images['img_dimensions']}/{images['img_total']} "
             f"= {images['img_dimensions_pct']}% "
             f"< floor {budgets['img_dimensions_pct_min']}%")
    if head["font_family_count"] > budgets["font_families_max"]:
        fail("font_families_over_budget",
             f"{head['font_family_count']} families "
             f"{sorted(head['font_families'])} > max {budgets['font_families_max']}")
    if head["font_weight_count"] > budgets["font_weights_max"]:
        fail("font_weights_over_budget",
             f"{head['font_weight_count']} weights > max {budgets['font_weights_max']}")
    if head["render_blocking"] > budgets["render_blocking_max"]:
        fail("render_blocking_over_budget",
             f"{head['render_blocking']} render-blocking head resources "
             f"({head['head_stylesheets']} stylesheet(s) + "
             f"{head['head_sync_external_scripts']} sync script(s)) "
             f"> max {budgets['render_blocking_max']}")
    for origin in budgets["required_preconnects"]:
        if origin not in head["preconnects"]:
            fail("preconnect_missing", f"no preconnect for {origin}")
    for rule in cache:
        if not rule["present"]:
            fail("cache_header_missing",
                 f"{rule['label']} not found in {rule['file']}")

    return {
        "ok": not failures,
        "failures": failures,
        "skipped": skipped,
        "measured": {"bundle": bundle, "images": images,
                     "head": head, "cache_rules": cache,
                     "build_freshness": freshness,
                     # Reaudit defect 3: entry stays the strict ratchet;
                     # lazy total is reported separately so its growth
                     # is visible without moving the entry ceiling.
                     "lazy_js_gzip_kb": (
                         round(bundle["total_js_gzip_kb"]
                               - (bundle["entry_js_gzip_kb"] or 0), 1)
                         if bundle else None)},
        "budgets": {k: v for k, v in budgets.items()
                    if k != "required_cache_rules"},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--require-build", action="store_true")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args(argv)
    report = evaluate(args.root, require_build=args.require_build)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        m = report["measured"]
        if m["bundle"]:
            b = m["bundle"]
            print(f"entry JS gzip {b['entry_js_gzip_kb']} KB | "
                  f"entry CSS gzip {b['entry_css_gzip_kb']} KB | "
                  f"total JS gzip {b['total_js_gzip_kb']} KB | "
                  f"chunks {b['chunk_count']}")
        print(f"img lazy {m['images']['img_lazy']}/{m['images']['img_total']} "
              f"({m['images']['img_lazy_pct']}%) | "
              f"fonts {m['head']['font_family_count']} families/"
              f"{m['head']['font_weight_count']} weights | "
              f"render-blocking {m['head']['render_blocking']}")
        for note in report["skipped"]:
            print(f"SKIPPED: {note}")
        for failure in report["failures"]:
            print(f"FAIL {failure['check']}: {failure['detail']}")
        print("speed budget: OK" if report["ok"] else "speed budget: FAILED")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
