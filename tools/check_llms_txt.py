#!/usr/bin/env python3
"""SEO S4-B: audit /llms.txt + /llms-full.txt against the real route table.

llms.txt (llmstxt.org) is a *markdown* file: an H1, a blockquote summary,
then H2 sections whose entries are markdown links ``[title](url): notes``.
Plain-text URLs and ``{CC}`` placeholders are not followable by an agent, so
this checker renders both builders from ``backend/seo_surfaces.py`` with the
real taxonomy categories and verifies:

* H1 first, blockquote summary, H2 sections (real markdown, not HTML shell);
* every category / country / language is present, sitemap + Content-Signal
  + no-escrow policy stated;
* concrete URLs are markdown links whose path matches a real route
  (backend decorators in server.py or frontend routes in App.js);
* no link target contains a ``{placeholder}``; placeholder *patterns* may be
  documented, but a category entry that only offers ``?country_code={CC}``
  is flagged — an agent cannot follow it.

Usage: python3 tools/check_llms_txt.py [--warn-only]
Exit 1 on any problem (unless --warn-only, for reporting during migration).
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from urllib.parse import urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))

import seo_surfaces as seo  # noqa: E402
import taxonomy as tx  # noqa: E402

SITE = "https://example.invalid"


def _categories():
    return [{"key": m["key"], "name_ar": m["labels"]["ar"],
             "name_en": m["labels"]["en"]}
            for m in tx.TAXONOMY if m["key"] != "all"]


def route_patterns():
    patterns = set()
    server = open(os.path.join(ROOT, "backend", "server.py"),
                  encoding="utf-8").read()
    # @api routes live under the APIRouter prefix "/api" (server.py:
    # api = APIRouter(prefix="/api")); @app routes are at the root.
    # Missing the prefix made the real /api/agent/search look like a
    # dead link (S4 closure defect).
    for router, route in re.findall(
            r'@(app|api)\.(?:api_route|get|post|put|patch|delete)'
            r'\(\s*"([^"]+)"', server):
        patterns.add(("/api" + route) if router == "api" else route)
    app_js = open(os.path.join(ROOT, "frontend", "src", "App.js"),
                  encoding="utf-8").read()
    for route in re.findall(r'path="([^"]+)"', app_js):
        patterns.add(re.sub(r":\w+", "{param}", route))
    patterns.add("/")
    return patterns


def _matches(path, patterns):
    for pattern in patterns:
        regex = "^" + "/".join(
            re.sub(r"\{[^}]+\}", "[^/]+", re.escape(seg)
                   .replace(r"\{", "{").replace(r"\}", "}"))
            for seg in pattern.split("/")) + "$"
        if re.match(regex, path):
            return True
    return False


def audit(name, text, categories, patterns):
    problems, notes = [], []
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if not lines or not lines[0].startswith("# "):
        problems.append(f"{name}: first line is not an H1")
    if not any(ln.startswith("> ") for ln in lines[:6]):
        problems.append(f"{name}: no blockquote summary after H1")
    if sum(ln.startswith("## ") for ln in lines) < 3:
        problems.append(f"{name}: fewer than 3 H2 sections")
    if "<html" in text.lower() or "<!doctype" in text.lower():
        problems.append(f"{name}: HTML shell, not markdown")
    for cc in seo.SUPPORTED_COUNTRIES:
        if f"({cc}" not in text and f"{cc}:" not in text:
            problems.append(f"{name}: country {cc} missing")
    for code, _label in seo.SUPPORTED_LANGUAGES:
        if f"({code})" not in text:
            problems.append(f"{name}: language {code} missing")
    for cat in categories:
        if f"/category/{cat['key']}" not in text:
            problems.append(f"{name}: category {cat['key']} hub missing")
    for needle in ("/sitemap.xml", "ai-train=no", "no escrow"):
        if needle not in text:
            problems.append(f"{name}: {needle!r} missing")

    md_links = re.findall(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", text)
    bare_urls = re.findall(r"(?<!\]\()https?://[^\s)]+", text)
    concrete_bare = [u for u in bare_urls if "{" not in u]
    placeholder_bare = [u for u in bare_urls if "{" in u]
    notes.append(f"{name}: {len(md_links)} markdown links, "
                 f"{len(concrete_bare)} bare concrete URLs, "
                 f"{len(placeholder_bare)} placeholder patterns")
    if len(md_links) < len(categories):
        problems.append(
            f"{name}: only {len(md_links)} markdown links for "
            f"{len(categories)} categories — llms.txt entries must be "
            "[title](url) links an agent can follow, not bare URLs")
    for _title, url in md_links:
        if "{" in url:
            problems.append(f"{name}: link target has placeholder: {url}")
        elif not _matches(urlsplit(url).path, patterns):
            problems.append(f"{name}: link path matches no real route: {url}")
    for url in concrete_bare:
        path = urlsplit(url.rstrip(".,·;`")).path
        if path and not _matches(path, patterns):
            problems.append(f"{name}: bare URL matches no real route: {url}")
    # A category offered only as ?country_code={CC} is not followable.
    for cat in categories:
        concrete = re.search(
            rf"/category/{re.escape(cat['key'])}"
            rf"(?:\?country_code=(?:{'|'.join(seo.SUPPORTED_COUNTRIES)}))?"
            rf"(?=[\s)\]·.,]|$)", text)
        if not concrete:
            problems.append(
                f"{name}: category {cat['key']} has no concrete hub URL "
                "(only a {CC} placeholder)")
    return problems, notes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--warn-only", action="store_true")
    args = parser.parse_args()
    categories = _categories()
    patterns = route_patterns()
    problems, notes = [], []
    for name, text in (("llms.txt", seo.llms_txt(SITE, categories)),
                       ("llms-full.txt",
                        seo.llms_full_txt(SITE, categories))):
        p, n = audit(name, text, categories, patterns)
        problems += p
        notes += n
    for note in notes:
        print(f"NOTE {note}")
    for problem in problems:
        print(f"{'WARN' if args.warn_only else 'FAIL'} {problem}")
    if problems and not args.warn_only:
        print(f"llms audit FAILED: {len(problems)} problem(s)")
        return 1
    print("llms audit passed" if not problems else
          f"llms audit: {len(problems)} problem(s) (warn-only)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
