#!/usr/bin/env python3
"""Thin-landing pruning audit (SEO S6 slice B).

Static, code/registry-level audit — no DB, no live domain. It proves
the *mechanism* that stops thin accumulation, and classifies a live
inventory export when one is supplied:

1. Landing-route inventory vs quality gates: every indexable landing
   surface (hubs, city, model, sector, answer, market report, guide,
   comparison, static) is registered below with its gate, its sitemap
   home and its parent-link source. A surface with neither a sitemap
   home nor a gated parent link is an orphan-indexed page: FAIL.
2. Sitemap inclusion consistency: the sitemap builders in server.py
   must still call the gated row builders (hub/landing/report), the
   static sitemap must still carry guides + comparison, and answer
   pages must stay OUT of the sitemap (S4 decision: discovery via
   gated city-category parent links only, until live proof).
3. No thin accumulation via configuration: SEO_LANDING_MIN_* /
   SEO_REPORT_MIN_* env overrides below the published defaults FAIL
   (lowering a gate mints thin pages); raising one only warns.
4. Editorial surfaces are not exempt from thinness: guides need real
   sections/words/FAQs and a fresh editorial date; the comparison
   page date must parse and not be stale.
5. Keyword-registry orphans: an approved/published keyword whose
   target matches no registered surface FAILs; candidate rows aimed
   at planned (routeless) page types are counted as a warning queue.
6. Optional live inventory (--inventory PATH, JSON list of
   {path, page_type, count, sellers, priced?, in_sitemap,
   indexable_claimed, has_parent_link?}): classifies prune
   candidates (in sitemap / claimed indexable but below gate),
   orphan-indexed pages (gate-clearing + indexable but in no sitemap
   and no parent link), missing-from-sitemap pages, and expansion
   winners (>=3x gate count and >=2x seller floor). Prune/orphan
   inconsistencies FAIL; winners are reported for S6 expansion.

Usage:
    python3 tools/check_thin_landing.py [--json] [--list]
        [--as-of YYYY-MM-DD] [--inventory PATH] [--root PATH]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))

import seo_guides as _guides  # noqa: E402
import seo_s5 as _s5  # noqa: E402
import seo_surfaces as _seo  # noqa: E402

# Editorial freshness: a guide/comparison older than this is a refresh
# queue warning; older than FAIL_DAYS it is stale content still being
# advertised as current in the sitemap.
EDITORIAL_WARN_DAYS = 365
EDITORIAL_FAIL_DAYS = 730
GUIDE_MIN_SECTIONS = 3
GUIDE_MIN_WORDS = 250
GUIDE_MIN_FAQS = 2
# Published gate defaults (S3/S5). The audit pins these exact values:
# a default edited down (city 10->5, report 20/5->10/3) used to pass
# the old ">=5 / >=10" floors — thin accumulation by code edit with a
# green audit (closure defect). Raising a default is fine; lowering
# one needs a documented decision and an edit here in the same PR.
PUBLISHED_LANDING_MIN = {
    "country-category": 10, "city": 10, "city-category": 8,
    "make-model": 8, "city-make-model": 5, "jobs-segment": 8,
    "jobs-city": 5, "answer-cheapest": 8, "answer-best": 8}
PUBLISHED_LANDING_MIN_SELLERS = {
    "country-category": 3, "city": 3, "city-category": 3,
    "make-model": 3, "city-make-model": 2, "jobs-segment": 2,
    "jobs-city": 2, "answer-cheapest": 3, "answer-best": 3}
PUBLISHED_REPORT_MIN = (20, 5)
WINNER_COUNT_MULTIPLE = 3
WINNER_SELLER_MULTIPLE = 2

# Registered indexable landing surfaces. `gate` names the quality
# gate; `sitemap` is the child sitemap that must carry gate-clearing
# rows ("static"/"landings") or None with `sitemap_none_reason`;
# `parent_marker` is a server.py substring proving a gated parent
# link source; `server_route`/`frontend_route` prove the route pair
# exists (bot/human parity). Listings are deliberately absent: they
# are inventory, not landings, and carry their own lifecycle gate.
SURFACES = (
    {"page_type": "country-category", "pattern": "/category/{category}?country_code={CC}",
     "gate": "landing", "sitemap": "static",
     "parent_marker": "_hub_sitemap_rows_cached",
     "server_route": '@app.get("/category/{category_key}"',
     "frontend_route": 'path="/category/:categoryKey"'},
    {"page_type": "city", "pattern": "/city/{city_id}",
     "gate": "landing", "sitemap": "static",
     "parent_marker": "_city_sibling_links",
     "server_route": '@app.get("/city/{slug}"',
     "frontend_route": 'path="/city/:slug"'},
    {"page_type": "city-category", "pattern": "/city/{city_id}/{category}",
     "gate": "landing", "sitemap": "static",
     "parent_marker": "_city_category_links",
     "server_route": '@app.get("/city/{slug}/{category_key}"',
     "frontend_route": 'path="/city/:slug/:categoryKey"'},
    {"page_type": "make-model",
     "pattern": "/model/{cars|phones}/{make}/{model}?country_code={CC}",
     "gate": "landing", "sitemap": "landings",
     "parent_marker": "_landing_child_links",
     "server_route": '@app.get("/model/{category}/{make_slug}/{model_slug}"',
     "frontend_route": 'path="/model/:categoryKey/:brand/:model"'},
    {"page_type": "city-make-model",
     "pattern": "/city/{city_id}/model/{cars|phones}/{make}/{model}",
     "gate": "landing", "sitemap": "landings",
     "parent_marker": "_landing_child_links",
     "server_route": '@app.get("/city/{slug}/model/{category}/{make_slug}/{model_slug}"',
     "frontend_route": 'path="/city/:slug/model/:categoryKey/:brand/:model"'},
    {"page_type": "jobs-segment", "pattern": "/jobs/{sector}?country_code={CC}",
     "gate": "landing", "sitemap": "landings",
     "parent_marker": "_landing_child_links",
     "server_route": '@app.get("/jobs/{sector_key}"',
     "frontend_route": 'path="/jobs/:sector"'},
    {"page_type": "jobs-city", "pattern": "/city/{city_id}/jobs/{sector}",
     "gate": "landing", "sitemap": "landings",
     "parent_marker": "_landing_child_links",
     "server_route": '@app.get("/city/{slug}/jobs/{sector_key}"',
     "frontend_route": 'path="/city/:slug/jobs/:sector"'},
    {"page_type": "answer-cheapest",
     "pattern": "/answer/cheapest/{city_id}/{category}",
     "gate": "landing", "sitemap": None,
     "sitemap_none_reason": "S4: gated city-category parent links only "
                            "until live gate proof; no sitemap rows",
     "parent_marker": "_seo.answer_path(",
     "server_route": '@app.get("/answer/{kind}/{slug}/{category_key}"',
     "frontend_route": 'path="/answer/:kind/:slug/:categoryKey"'},
    {"page_type": "answer-best",
     "pattern": "/answer/best/{city_id}/{category}",
     "gate": "landing", "sitemap": None,
     "sitemap_none_reason": "S4: gated city-category parent links only "
                            "until live gate proof; no sitemap rows",
     "parent_marker": "_seo.answer_path(",
     "server_route": '@app.get("/answer/{kind}/{slug}/{category_key}"',
     "frontend_route": 'path="/answer/:kind/:slug/:categoryKey"'},
    {"page_type": "market-report-model",
     "pattern": "/market/{cars|phones}/{make}/{model}?country_code={CC}",
     "gate": "report", "sitemap": "landings",
     "parent_marker": "_report_link",
     "server_route": '@app.get("/market/{category}/{make_slug}/{model_slug}"',
     "frontend_route": 'path="/market/:categoryKey/:brand/:model"'},
    {"page_type": "market-report-city-model",
     "pattern": "/city/{city_id}/market/{cars|phones}/{make}/{model}",
     "gate": "report", "sitemap": "landings",
     "parent_marker": "_report_link",
     "server_route": '@app.get("/city/{slug}/market/{category}/{make_slug}/{model_slug}"',
     "frontend_route": 'path="/city/:slug/market/:categoryKey/:brand/:model"'},
    {"page_type": "market-report-city-category",
     "pattern": "/market/city/{city_id}/{category}",
     "gate": "report", "sitemap": "landings",
     "parent_marker": "_report_link",
     "server_route": '@app.get("/market/city/{slug}/{category_key}"',
     "frontend_route": 'path="/market/city/:slug/:categoryKey"'},
    {"page_type": "guide", "pattern": "/guides/{slug}",
     "gate": "editorial", "sitemap": "static",
     "parent_marker": "_guide_links",
     "server_route": '@app.get("/guides/{slug}"',
     "frontend_route": 'path="/guides/:slug"'},
    {"page_type": "guides-index", "pattern": "/guides",
     "gate": "editorial", "sitemap": "static",
     "parent_marker": "_guide_links",
     "server_route": '@app.get("/guides"',
     "frontend_route": 'path="/guides"'},
    {"page_type": "comparison", "pattern": "/compare",
     "gate": "editorial", "sitemap": "static",
     "parent_marker": None,
     "server_route": '@app.get("/compare"',
     "frontend_route": 'path="/compare"'},
)

# Sitemap builder markers: if a builder stops calling the gated row
# source, sitemap inclusion and the page gate can diverge silently.
SITEMAP_MARKERS = {
    "hub rows gated": "_seo.hub_sitemap_rows(",
    "landing rows gated": "_seo.landing_sitemap_rows(",
    "report rows gated": "_seo.market_report_sitemap_rows(",
    "guides in static sitemap": "_guides.guide_path(guide[\"slug\"])",
    "comparison in static sitemap": 'compare_loc = site + "/compare"',
    "city rows node-validated": "_validate_city_sitemap_rows",
}
# Answer pages must not enter any sitemap builder (S4 decision above).
SITEMAP_FORBIDDEN = ("answer_path",)


def _parse_date(value):
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def gate_thresholds(page_type, environ=None):
    """(min_count, min_sellers) for a surface page_type, or None."""
    if page_type in _seo.LANDING_MIN_LISTINGS:
        return (_seo.landing_threshold(page_type, environ),
                _seo.landing_min_sellers(page_type, environ))
    if page_type.startswith("market-report"):
        return _seo.report_thresholds(environ)
    return None


def audit_surfaces(server_text, app_text, environ=None):
    problems, warnings, rows = [], [], []
    env = os.environ if environ is None else environ
    for surface in SURFACES:
        page_type = surface["page_type"]
        thresholds = gate_thresholds(page_type, env)
        row = {**surface, "thresholds": thresholds}
        rows.append(row)
        if surface["server_route"] not in server_text:
            problems.append(
                f"{page_type}: server route missing ({surface['pattern']})")
        if surface["frontend_route"] not in app_text:
            problems.append(
                f"{page_type}: frontend route missing — bot/human "
                f"parity broken ({surface['pattern']})")
        if surface["sitemap"] is None and not surface.get("parent_marker"):
            problems.append(
                f"{page_type}: orphan indexed surface — no sitemap "
                f"home and no parent-link source")
        if surface.get("parent_marker") and \
                surface["parent_marker"] not in server_text:
            problems.append(
                f"{page_type}: parent-link source marker missing "
                f"({surface['parent_marker']}) — indexed pages would "
                f"be orphans")
        if surface["gate"] == "landing" and thresholds is None:
            problems.append(f"{page_type}: no landing gate registered")
        if surface["gate"] == "report" and thresholds is None:
            problems.append(f"{page_type}: no report gate registered")
    # Gate defaults themselves must stay meaningful (a default edited
    # down to 1-2 is the pre-S3 thin-page bug returning).
    for page_type, published in PUBLISHED_LANDING_MIN.items():
        minimum = _seo.LANDING_MIN_LISTINGS.get(page_type)
        if minimum is None or minimum < published:
            problems.append(
                f"{page_type}: default gate {minimum} below published "
                f"{published} — thin landing accumulation by default")
    for page_type, published in PUBLISHED_LANDING_MIN_SELLERS.items():
        minimum = _seo.LANDING_MIN_SELLERS.get(page_type)
        if minimum is None or minimum < published:
            problems.append(
                f"{page_type}: seller floor {minimum} below published "
                f"{published} — doorway pages by default")
    if (_seo.REPORT_MIN_PRICED, _seo.REPORT_MIN_SELLERS) < \
            PUBLISHED_REPORT_MIN or \
            _seo.REPORT_MIN_PRICED < PUBLISHED_REPORT_MIN[0] or \
            _seo.REPORT_MIN_SELLERS < PUBLISHED_REPORT_MIN[1]:
        problems.append(
            f"market-report default gate {_seo.REPORT_MIN_PRICED}/"
            f"{_seo.REPORT_MIN_SELLERS} weakened below published "
            f"{PUBLISHED_REPORT_MIN[0]}/{PUBLISHED_REPORT_MIN[1]}")
    # Env overrides: lowering below the published default fails.
    for page_type in _seo.LANDING_MIN_LISTINGS:
        for prefix, defaults, label in (
                ("SEO_LANDING_MIN", _seo.LANDING_MIN_LISTINGS, "count"),
                ("SEO_LANDING_MIN_SELLERS", _seo.LANDING_MIN_SELLERS,
                 "sellers")):
            name = f"{prefix}_{page_type.upper().replace('-', '_')}"
            if name not in env:
                continue
            try:
                raw_value = int(str(env[name]).strip())
            except (TypeError, ValueError):
                raw_value = 0
            if raw_value < 1:
                # seo_surfaces silently falls back to the default;
                # the operator must not believe a gate was retuned.
                problems.append(
                    f"{name}={env[name]!r} is not a positive integer "
                    f"— silently ignored by the gate, fix or remove it")
                continue
            effective = (_seo.landing_threshold(page_type, env)
                         if label == "count"
                         else _seo.landing_min_sellers(page_type, env))
            if effective < defaults[page_type]:
                problems.append(
                    f"{name}={env[name]} lowers {page_type} {label} "
                    f"gate {defaults[page_type]} -> {effective}: "
                    f"thin accumulation via configuration")
            elif effective > defaults[page_type]:
                warnings.append(
                    f"{name} raises {page_type} {label} gate to "
                    f"{effective} (pruning stricter than published)")
    for name, default in (("SEO_REPORT_MIN_PRICED", _seo.REPORT_MIN_PRICED),
                          ("SEO_REPORT_MIN_SELLERS", _seo.REPORT_MIN_SELLERS)):
        if name in env:
            try:
                raw_value = int(str(env[name]).strip())
            except (TypeError, ValueError):
                raw_value = 0
            if raw_value < 1:
                problems.append(
                    f"{name}={env[name]!r} is not a positive integer "
                    f"— silently ignored by the gate, fix or remove it")
                continue
            effective = _seo.report_thresholds(env)[
                0 if "PRICED" in name else 1]
            if effective < default:
                problems.append(
                    f"{name}={env[name]} lowers report gate "
                    f"{default} -> {effective}")
    return rows, problems, warnings


def audit_sitemap_consistency(server_text):
    problems, warnings = [], []
    for label, marker in SITEMAP_MARKERS.items():
        if marker not in server_text:
            problems.append(f"sitemap consistency: {label} marker "
                            f"missing ({marker})")
    # The sitemap builder region must not advertise answer pages.
    # Whole sitemap-builder block, not just the XML assemblers: an
    # answer_path in _sitemap_static_pages/_sitemap_hub_rows used to
    # sit outside the scanned region (closure defect).
    start = server_text.find("def _sitemap_site_url")
    end = server_text.find("def _sitemap_cache_invalidate")
    region = server_text[start:end] if 0 <= start < end else ""
    if not region:
        problems.append("sitemap consistency: builder region not found")
    for forbidden in SITEMAP_FORBIDDEN:
        if forbidden in region:
            problems.append(
                f"sitemap consistency: {forbidden} inside sitemap "
                f"builders — answer pages enter sitemap before live "
                f"gate proof (S4 decision)")
    # /map is a query-driven app view; advertising it is a thin
    # duplicate surface (documented in _sitemap_static_pages).
    static_start = server_text.find("def _sitemap_static_pages")
    static_region = server_text[static_start:static_start + 1200]
    if '"/map"' in static_region:
        problems.append("sitemap consistency: /map advertised in "
                        "static sitemap (thin duplicate surface)")
    return problems, warnings


def audit_editorial(as_of, guides=None, comparison_updated=None):
    problems, warnings, rows = [], [], []
    for guide in (_guides.GUIDES if guides is None else guides):
        if not isinstance(guide, dict):
            problems.append(f"guide entry not an object: {guide!r}")
            continue
        sections = [sec for sec in (guide.get("sections") or [])
                    if isinstance(sec, dict)]
        words = sum(len(str(p).split())
                    for section in sections
                    for p in section.get("paragraphs") or [])
        updated = _parse_date(guide.get("updated"))
        row = {"slug": guide.get("slug"), "updated": guide.get("updated"),
               "sections": len(sections),
               "words": words, "faqs": len(guide.get("faqs") or [])}
        rows.append(row)
        if row["sections"] < GUIDE_MIN_SECTIONS or \
                words < GUIDE_MIN_WORDS or row["faqs"] < GUIDE_MIN_FAQS:
            problems.append(
                f"guide {row['slug']}: thin editorial "
                f"({row['sections']} sections, {words} words, "
                f"{row['faqs']} FAQs)")
        if updated is None:
            problems.append(f"guide {row['slug']}: unparseable "
                            f"updated date {guide.get('updated')!r}")
        elif updated > as_of:
            # Future-dated editorial used to read as eternally fresh.
            problems.append(
                f"guide {row['slug']}: future updated date {updated} "
                f"(as of {as_of})")
        elif (as_of - updated).days > EDITORIAL_FAIL_DAYS:
            problems.append(
                f"guide {row['slug']}: editorial date "
                f"{updated} is {(as_of - updated).days}d old "
                f"(> {EDITORIAL_FAIL_DAYS}d) still in sitemap")
        elif (as_of - updated).days > EDITORIAL_WARN_DAYS:
            warnings.append(
                f"guide {row['slug']}: refresh due "
                f"({(as_of - updated).days}d since {updated})")
    updated = _parse_date(
        _s5.COMPARISON_UPDATED_AT if comparison_updated is None
        else comparison_updated)
    if updated is None:
        problems.append("comparison: unparseable updated date")
    elif updated > as_of:
        problems.append(
            f"comparison: future updated date {updated} (as of {as_of})")
    elif (as_of - updated).days > EDITORIAL_FAIL_DAYS:
        problems.append(f"comparison: stale editorial date {updated}")
    elif (as_of - updated).days > EDITORIAL_WARN_DAYS:
        warnings.append(f"comparison: refresh due "
                        f"({(as_of - updated).days}d since {updated})")
    return rows, problems, warnings


_TARGET_SURFACE_RES = (
    ("country-category", re.compile(r"^/category/[^/?]+")),
    ("city-category", re.compile(r"^/city/[^/?]+/[^/?]+$")),
    ("city", re.compile(r"^/city/[^/?]+$")),
    ("make-model", re.compile(r"^/model/[^/?]+/[^/?]+/[^/?]+")),
    ("city-make-model",
     re.compile(r"^/city/[^/?]+/model/[^/?]+/[^/?]+/[^/?]+")),
    ("jobs-segment", re.compile(r"^/jobs/[^/?]+")),
    ("jobs-city", re.compile(r"^/city/[^/?]+/jobs/[^/?]+")),
    ("market-report-city-category",
     re.compile(r"^/market/city/[^/?]+/[^/?]+$")),
    ("market-report-model",
     re.compile(r"^/market/[^/?]+/[^/?]+/[^/?]+$")),
    ("market-report-city-model",
     re.compile(r"^/city/[^/?]+/market/[^/?]+/[^/?]+/[^/?]+$")),
    ("answer-cheapest",
     re.compile(r"^/answer/cheapest/[^/?]+/[^/?]+$")),
    ("answer-best", re.compile(r"^/answer/best/[^/?]+/[^/?]+$")),
    ("guide", re.compile(r"^/guides(/[^/?]+)?$")),
    ("comparison", re.compile(r"^/compare$")),
    ("static", re.compile(r"^/(auctions|deals|flights|reels)?$")),
)


def target_surface(target_page):
    path = str(target_page or "").split("?")[0]
    # Order matters: city-make-model / jobs-city before city-category.
    for name, pattern in sorted(_TARGET_SURFACE_RES,
                                key=lambda item: -len(item[0])):
        if pattern.match(path):
            return name
    return None


def audit_keyword_targets(rows):
    """Registry orphans: publishable rows must land on a real surface."""
    problems, warnings = [], []
    planned = {}
    for row in rows or []:
        status = row.get("status")
        target = row.get("target_page")
        if status in ("approved", "published"):
            if not target or target_surface(target) is None:
                problems.append(
                    f"keyword orphan: {status} row "
                    f"{row.get('keyword_ar')!r} targets {target!r} "
                    f"which matches no landing surface")
        elif status == "candidate" and target and \
                target_surface(target) is None:
            warnings.append(
                f"keyword candidate targets unknown surface: "
                f"{row.get('keyword_ar')!r} -> {target!r}")
        page_type = row.get("page_type")
        if status == "candidate" and page_type in (
                "price-band", "district-category", "facet",
                "listing-template"):
            planned[page_type] = planned.get(page_type, 0) + 1
    if planned:
        warnings.append(
            "planned-page-type candidate queue (no route yet, held "
            f"on owning hub): {dict(sorted(planned.items()))}")
    return problems, warnings


def classify_inventory(inventory, environ=None):
    """Prune / orphan / missing / winner classification for S6.

    Each entry: {path, page_type, count, sellers, in_sitemap,
    indexable_claimed, has_parent_link?}. `count` is public listings
    (priced listings for market reports).
    """
    problems, warnings = [], []
    prune, orphans, missing, winners, thin_held = [], [], [], [], []
    surfaces = {s["page_type"]: s for s in SURFACES}
    if inventory is not None and not isinstance(inventory, list):
        return ({"entries": 0, "prune": [], "orphans": [],
                 "missing_from_sitemap": [], "thin_correctly_held": [],
                 "winners": []},
                ["inventory: not a JSON list"], [])
    seen_paths = set()
    for entry in inventory or []:
        if not isinstance(entry, dict):
            problems.append(f"inventory entry not an object: {entry!r}")
            continue
        path = entry.get("path")
        if not isinstance(path, str) or not path.strip():
            problems.append(f"inventory entry without a path: {entry!r}")
            continue
        if path in seen_paths:
            problems.append(f"inventory {path}: duplicate entry")
            continue
        seen_paths.add(path)
        page_type = entry.get("page_type")
        surface = surfaces.get(page_type)
        if surface is None:
            problems.append(f"inventory {path}: unknown page_type "
                            f"{page_type!r} — unregistered surface")
            continue
        thresholds = gate_thresholds(page_type, environ)
        count, sellers = entry.get("count"), entry.get("sellers")
        def _bad_number(value):
            return value is not None and (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or value != value or value in (float("inf"),)
                or value < 0 or int(value) != value)
        if _bad_number(count) or _bad_number(sellers):
            # Garbage counts used to crash the audit (or truncate
            # 10.9 -> 10); a malformed export must fail named.
            problems.append(
                f"inventory {path}: count/sellers must be "
                f"non-negative integers, got count={count!r} "
                f"sellers={sellers!r}")
            continue
        count = int(count or 0)
        sellers = int(sellers) if sellers is not None else None
        if thresholds is None:  # editorial/static: no inventory gate
            if entry.get("indexable_claimed") and \
                    not entry.get("in_sitemap"):
                missing.append(path)
            continue
        min_count, min_sellers = thresholds
        gate_ok = count >= min_count and sellers is not None and \
            int(sellers) >= min_sellers
        advertised = bool(entry.get("in_sitemap")) or \
            bool(entry.get("indexable_claimed"))
        if advertised and not gate_ok:
            prune.append(path)
            problems.append(
                f"prune: {path} ({page_type}) advertised/indexable "
                f"at count={count} sellers={sellers} below gate "
                f"{min_count}/{min_sellers}")
        elif not gate_ok and count > 0:
            thin_held.append(path)  # correctly noindex: no accumulation
        if gate_ok and entry.get("indexable_claimed"):
            if surface["sitemap"] and not entry.get("in_sitemap"):
                missing.append(path)
                problems.append(
                    f"orphan-indexed: {path} ({page_type}) clears "
                    f"gate and is indexable but absent from "
                    f"{surface['sitemap']} sitemap")
            if not surface["sitemap"] and \
                    entry.get("has_parent_link") is False:
                orphans.append(path)
                problems.append(
                    f"orphan-indexed: {path} ({page_type}) has no "
                    f"sitemap home and no parent link")
        # A winner must also be properly discoverable: expanding an
        # orphan is building on a page engines cannot find.
        discoverable = bool(entry.get("in_sitemap")) or (
            not surface["sitemap"]
            and entry.get("has_parent_link") is True)
        if gate_ok and discoverable and \
                count >= WINNER_COUNT_MULTIPLE * min_count and \
                sellers is not None and \
                int(sellers) >= WINNER_SELLER_MULTIPLE * min_sellers:
            winners.append({"path": path, "page_type": page_type,
                            "count": count, "sellers": int(sellers)})
    summary = {"entries": len(inventory or []), "prune": prune,
               "orphans": orphans, "missing_from_sitemap": missing,
               "thin_correctly_held": thin_held, "winners": winners}
    return summary, problems, warnings


def run_audit(root=ROOT, as_of=None, environ=None, inventory=None,
              keyword_rows=None):
    as_of = as_of or date.today()
    with open(os.path.join(root, "backend", "server.py"),
              encoding="utf-8") as fh:
        server_text = fh.read()
    with open(os.path.join(root, "frontend", "src", "App.js"),
              encoding="utf-8") as fh:
        app_text = fh.read()
    surfaces, problems, warnings = audit_surfaces(
        server_text, app_text, environ)
    p, w = audit_sitemap_consistency(server_text)
    problems += p
    warnings += w
    guides, p, w = audit_editorial(as_of)
    problems += p
    warnings += w
    if keyword_rows is None:
        import keywords as kw
        keyword_rows = kw.load_registry()
    p, w = audit_keyword_targets(keyword_rows)
    problems += p
    warnings += w
    inventory_summary = None
    if inventory is not None:
        inventory_summary, p, w = classify_inventory(inventory, environ)
        problems += p
        warnings += w
    return {"as_of": as_of.isoformat(),
            "surfaces": [{k: v for k, v in row.items()
                          if k not in ("server_route",
                                       "frontend_route",
                                       "parent_marker")}
                         for row in surfaces],
            "guides": guides,
            "inventory": inventory_summary,
            "problems": problems, "warnings": warnings}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--list", action="store_true",
                        help="print audit, never fail")
    parser.add_argument("--as-of", default=None,
                        help="YYYY-MM-DD (default today)")
    parser.add_argument("--inventory", default=None,
                        help="JSON list of live landing inventory")
    parser.add_argument("--root", default=ROOT)
    args = parser.parse_args()
    as_of = _parse_date(args.as_of) if args.as_of else date.today()
    if as_of is None:
        parser.error("--as-of must be YYYY-MM-DD")
    if as_of > date.today():
        parser.error("--as-of cannot be in the future")
    inventory = None
    if args.inventory:
        with open(args.inventory, encoding="utf-8") as fh:
            inventory = json.load(fh)
    report = run_audit(root=args.root, as_of=as_of,
                       inventory=inventory)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
    else:
        print(f"thin-landing audit as of {report['as_of']}: "
              f"{len(report['surfaces'])} surfaces")
        for row in report["surfaces"]:
            gate = row["thresholds"] or row["gate"]
            print(f"  {row['page_type']:<28} {row['pattern']:<58} "
                  f"gate={gate} sitemap={row['sitemap'] or 'none'}")
        if report["inventory"]:
            print(f"inventory: {json.dumps(report['inventory'], ensure_ascii=False)}")
        for warning in report["warnings"]:
            print(f"WARN {warning}")
        for problem in report["problems"]:
            print(f"FAIL {problem}")
    if report["problems"] and not args.list:
        if not args.json:
            print(f"thin-landing audit FAILED: "
                  f"{len(report['problems'])} problem(s), "
                  f"{len(report['warnings'])} warning(s)")
        return 1
    if not args.json:
        print(f"thin-landing audit passed: "
              f"{len(report['warnings'])} warning(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
