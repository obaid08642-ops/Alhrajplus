#!/usr/bin/env python3
"""SEO guard: crawl/index contracts that must not silently regress (SEO S1).

Static checks over the repo tree, in the style of tools/check_wiring.py.
Each check is named; any failure exits nonzero and names the broken
contract. The guard encodes the *agreed* SEO policy, not whatever the
tree happens to contain today — a failure after a slice lands means
that slice (or an earlier one) broke the contract, not that the check
should be weakened.

Contracts enforced:

* robots.txt builder: retrieval/search bots allowed, training bots
  disallowed (consistent with ``Content-Signal: ai-train=no``),
  private paths disallowed, ``Sitemap:`` line present.
* ``/llms.txt`` + ``/llms-full.txt`` routes exist; llms mentions all
  7 supported countries (code or name, or iterates the country
  registry) and the sitemap.
* ``BOT_UAS`` covers the required crawler tokens (bot HTML is only
  served to UAs this regex recognises).
* Sitemap builders: image namespace + image entries, hreflang
  alternates incl. ``x-default``, hub pages gated by the index
  threshold constant, no priority above 1.0, capsule facts
  projected by the aggregations (sitemap gate == page capsule
  gate), and a nested listings index beyond the direct-child cap
  (inventory past the cap stays discoverable).
* Structured-data builders exist for Product / JobPosting / Vehicle /
  RealEstateListing / BreadcrumbList / ItemList / Organization /
  WebSite (backend or frontend index). SearchAction is deliberately
  absent: Google retired the sitelinks search box (Nov 2024) and
  /search is robots-disallowed query space.
* Listing / category / city bot-HTML builders emit a canonical link
  and an ``hreflang="x-default"`` alternate.
* Lifecycle honesty: expired and sold listings get ``noindex`` or
  ``410`` handling in the listing SEO path, and the IndexNow refresh
  (``_refresh_listing_discovery``) is called from the expiry sweep,
  from publish (create listing) and from mark-sold.
* Frontend: ``index.html`` has canonical + indexable robots meta;
  every ``sameAs`` entry is verified (allowlisted with a reason in
  tools/seo_guard_allowlist.json; placeholder domains never pass);
  every ``<img>`` in frontend/src carries ``alt=`` (exact-count
  allowlist per file, stale entries fail).
* S3 landings: model/sector routes, per-type gate thresholds above
  the old >=3, distinct sellers, fact-capsule honesty (salary-only
  jobs, price_mode/auction exclusion), gated landing sitemap with
  reciprocal alternates, orphan-prevention child links, and the
  keyword registry's verified S3 route patterns.
* S5-B: association files env-only (404 until configured, placeholders
  rejected), /compare bot+human parity from one payload with dated
  sources and no meta keywords, ASO doc free of competitor names,
  deal-post generator admin-only/manual (no auto-posting).
* S5-A: market reports gated on exact priced counts + distinct
  sellers (page == link == sitemap gate), Dataset/Article schema
  with dated methodology, human pages consume the report/guide
  endpoints, guides are dated original content with truthful
  FAQ/HowTo schema and no invented author person.
* Vercel rewrites: every bot/agent landing prefix (model/jobs/
  answer/market/guides/compare, llms-full.txt, agent/home.md) is
  rewritten to the backend BEFORE the SPA fallback, so crawlers get
  the SEO document instead of the React shell.
* Honesty: no escrow / payment-holding claims on SEO surfaces (the
  platform never holds buyer money), and no ``aggregateRating`` /
  ``ratingValue`` in schema builders (no invented ratings).

Usage:
    python3 tools/check_seo_guard.py            # check (CI/local)
    python3 tools/check_seo_guard.py --list     # census + results, no fail
    python3 -m unittest tools.test_check_seo_guard

Static analysis only: function segments are sliced by top-level
``def`` boundaries and scanned with regexes. Dynamically assembled
strings (robots lines built by loops over bot tuples, dict mappings,
helper calls) are understood; fully dynamic construction is not —
keep the SEO surfaces literal enough for this guard to see them.
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# --- Contract constants (the policy, not a snapshot of the tree) -----------

# Retrieval / search / answer-engine bots: allowed to crawl public pages.
RETRIEVAL_BOTS = ("OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot",
                  "PerplexityBot")
# Model-training bots: disallowed, matching Content-Signal ai-train=no.
TRAINING_BOTS = ("GPTBot", "ClaudeBot", "Google-Extended", "anthropic-ai",
                 "Applebot-Extended")
PRIVATE_PATHS = ("/admin", "/api/", "/chat", "/profile", "/settings",
                 "/wallet", "/notifications", "/auth/")
# BOT_UAS tokens (lowercase substrings of the compiled pattern).
REQUIRED_UA_TOKENS = ("googlebot", "bingbot", "duckduckbot",
                      "facebookexternalhit", "twitterbot", "whatsapp",
                      "telegrambot", "oai-searchbot", "chatgpt", "claude",
                      "perplexity", "applebot")
COUNTRIES = {  # code -> acceptable mentions (code itself always counts)
    "SA": ("السعودية", "Saudi"),
    "AE": ("الإمارات", "Emirates", "UAE"),
    "KW": ("الكويت", "Kuwait"),
    "QA": ("قطر", "Qatar"),
    "BH": ("البحرين", "Bahrain"),
    "OM": ("عُمان", "عمان", "Oman"),
    "EG": ("مصر", "Egypt"),
}
# No SearchAction: Google retired the sitelinks search box (Nov 2024)
# and /search is robots-disallowed query space.
SCHEMA_TYPES = ("Product", "JobPosting", "Vehicle", "RealEstateListing",
                "BreadcrumbList", "ItemList", "Organization", "WebSite")
PLACEHOLDER_SAMEAS = re.compile(
    r"example\.(com|org|net)|placeholder|your[-_]|username|"
    r"lorem|changeme|todo", re.I)
ESCROW_CLAIMS = (
    re.compile(r"escrow", re.I),
    re.compile(r"payment\s+protection|buyer\s+protection", re.I),
    re.compile(r"hold(s|ing)?\s+(your\s+)?(money|payment|funds)", re.I),
    re.compile(r"ضمان\s+الدفع|حماية\s+الدفع|حجز\s+(المبلغ|مبلغ)|"
               r"الاحتفاظ\s+(بالمبلغ|بأموال|بالأموال)|نحتفظ\s+بالمبلغ"),
)
NEGATION = re.compile(r"\b(no|not|never|without)\b|لا\s|لن\s|بدون|غير\s|"
                      r"لا\s+يوجد|ليس", re.I)


@dataclass
class Result:
    name: str
    ok: bool
    detail: str = ""


@dataclass
class Tree:
    root: Path
    _cache: dict = field(default_factory=dict)

    def read(self, rel: str) -> str:
        if rel not in self._cache:
            path = self.root / rel
            self._cache[rel] = (path.read_text(encoding="utf-8",
                                               errors="ignore")
                                if path.is_file() else "")
        return self._cache[rel]

    def exists(self, rel: str) -> bool:
        return (self.root / rel).is_file()


# --- Source slicing helpers -------------------------------------------------

_TOPLEVEL = re.compile(r"^(?:async\s+def|def|class|@)\b")


def function_segments(source: str) -> dict[str, str]:
    """Top-level function name -> source segment (decorators excluded,
    nested functions included). Regex slicing keeps the guard fast and
    tolerant of a tree that is mid-edit."""
    lines = source.splitlines(keepends=True)
    segments: dict[str, str] = {}
    name, start = None, 0
    for i, line in enumerate(lines):
        match = re.match(r"^(?:async\s+def|def)\s+(\w+)\s*\(", line)
        if match:
            if name is not None:
                segments[name] = "".join(lines[start:i])
            name, start = match.group(1), i
        elif name is not None and _TOPLEVEL.match(line):
            segments[name] = "".join(lines[start:i])
            name = None
    if name is not None:
        segments[name] = "".join(lines[start:])
    return segments


def find_function(tree: Tree, files: tuple[str, ...], preferred: tuple[str, ...],
                  name_pattern: str = "") -> tuple[str, str]:
    """(name, segment) for the first preferred function found, else the
    first function whose name matches name_pattern, else ("", "")."""
    fallback = ("", "")
    for rel in files:
        segments = function_segments(tree.read(rel))
        for wanted in preferred:
            if wanted in segments:
                return wanted, segments[wanted]
        if name_pattern and not fallback[0]:
            for fname, segment in segments.items():
                if re.search(name_pattern, fname):
                    fallback = (fname, segment)
                    break
    return fallback


def module_constants(source: str) -> dict[str, list[str]]:
    """NAME = ("a", "b", ...) / [ ... ] string collections at top level."""
    constants: dict[str, list[str]] = {}
    pattern = re.compile(
        r"^([A-Z_][A-Z0-9_]*)\s*(?::[^=\n]+)?=\s*[\(\[]([^\]\)]*)[\)\]]",
        re.M | re.S)
    for name, body in pattern.findall(source):
        values = re.findall(r"""["']([^"']+)["']""", body)
        if values:
            constants[name] = values
    return constants


def _collections_in(segment: str, constants: dict[str, list[str]]
                    ) -> dict[str, list[str]]:
    """String collections visible to a segment: module constants it
    references plus collections assigned inside the segment itself."""
    visible = {name: values for name, values in constants.items()
               if re.search(rf"\b{re.escape(name)}\b", segment)}
    local = re.compile(
        r"^\s*(\w+)\s*(?::[^=\n]+)?=\s*[\(\[]([^\]\)]*)[\)\]]", re.M | re.S)
    for name, body in local.findall(segment):
        values = re.findall(r"""["']([^"']+)["']""", body)
        if values:
            visible[name] = values
    return visible


def _loop_blocks(text: str, collections: dict[str, list[str]]
                 ) -> list[tuple[str, list[str], str]]:
    """(loop var, collection values, block text) for each
    ``for var in COLLECTION`` / ``for var in ("a", "b")`` loop or
    comprehension. Block = the for-line plus following lines indented
    deeper than it (comprehensions live on the for-line itself)."""
    lines = text.splitlines()
    blocks = []
    pattern = re.compile(
        r"for\s+(\w+)\s+in\s+(?:(\w+)\b|[\(\[]([^\]\)]*)[\)\]])")
    for i, line in enumerate(lines):
        match = pattern.search(line)
        if not match:
            continue
        var, coll_name, inline = match.groups()
        if coll_name:
            values = collections.get(coll_name)
            if not values:
                continue
        else:
            values = re.findall(r"""["']([^"']+)["']""", inline or "")
            if not values:
                continue
        indent = len(line) - len(line.lstrip())
        block = [line]
        # Comprehension template may sit on lines before the for:
        # "".join(f"User-agent: {bot}\nDisallow: /\n" for bot in BOTS)
        # (the \n unescape splits it further). Walk back to the line
        # naming the loop variable; those lines are indented less
        # than the for-line, unlike a previous loop's body (indented
        # deeper), so attribution cannot bleed across loops.
        for j in range(i - 1, max(-1, i - 6), -1):
            prev = lines[j]
            if not prev.strip() or \
                    len(prev) - len(prev.lstrip()) >= indent:
                break
            block.insert(0, prev)
            if "{" + var + "}" in prev or "{ " + var in prev:
                break
        for following in lines[i + 1:]:
            if following.strip() and \
                    len(following) - len(following.lstrip()) <= indent:
                break
            block.append(following)
        blocks.append((var, values, "\n".join(block)))
    return blocks


def robots_directives(segment: str,
                      constants: dict[str, list[str]]) -> dict[str, set[str]]:
    """Bot name (lowercase) -> {"Allow", "Disallow"} for Allow:/Disallow: /
    root rules, across the construction styles used in this codebase:
    literal blocks, loops/comprehensions over bot tuples, helper calls
    taking (bots, "Disallow"), and {"Bot": "Disallow"} mappings."""
    text = segment.replace("\\n", "\n")
    directives: dict[str, set[str]] = {}

    def add(bot: str, directive: str) -> None:
        directives.setdefault(bot.strip().lower(), set()).add(
            directive.capitalize())

    for bot, directive in re.findall(
            r"User-agent:\s*([A-Za-z0-9_.*-]+)\s*\n\s*(Allow|Disallow):\s*/",
            text):
        add(bot, directive)
    for bot, directive in re.findall(
            r"""["']([A-Za-z][A-Za-z0-9_.-]*)["']\s*:\s*["'](Allow|Disallow)["']""",
            text):
        add(bot, directive)
    for bot, directive in re.findall(
            r"""\(\s*["']([A-Za-z][A-Za-z0-9_.-]*)["']\s*,\s*["'](Allow|Disallow)["']\s*\)""",
            text):
        add(bot, directive)

    collections = _collections_in(segment, constants)
    # Loops / comprehensions, block-scoped: the same loop variable is
    # routinely reused for retrieval then training bots, so a directive
    # template only counts for the collection of the loop whose block
    # contains it. Styles: f"User-agent: {bot}\nDisallow: /" and
    # _robots_group(bot, ["Disallow: /"]).
    for var, values, block in _loop_blocks(text, collections):
        for directive in re.findall(
                r"User-agent:\s*\{\s*" + re.escape(var) +
                r"[^}]*\}\s*\n\s*(Allow|Disallow):\s*/", block):
            for bot in values:
                add(bot, directive)
        for directive in re.findall(
                r"""\(\s*""" + re.escape(var) +
                r"""\s*,\s*\[\s*["'](Allow|Disallow):\s*/""", block):
            for bot in values:
                add(bot, directive)
    # Helper calls: _block(COLLECTION, "Disallow") in either arg order.
    for coll, directive in re.findall(
            r"""\(\s*(?:\w+\s*=\s*)?(\w+)\s*,\s*["'](Allow|Disallow)["']""",
            text):
        for bot in collections.get(coll, []):
            add(bot, directive)
    for directive, coll in re.findall(
            r"""\(\s*["'](Allow|Disallow)["']\s*,\s*(?:\w+\s*=\s*)?(\w+)\s*[,\)]""",
            text):
        for bot in collections.get(coll, []):
            add(bot, directive)
    return directives


def robots_private_disallows(segment: str,
                             constants: dict[str, list[str]]) -> set[str]:
    text = segment.replace("\\n", "\n")
    paths = set(re.findall(r"Disallow:\s*(/[^\s\"']*)", text))
    collections = _collections_in(segment, constants)
    for var, values, block in _loop_blocks(text, collections):
        if re.search(r"Disallow:\s*\{\s*" + re.escape(var) + r"[^}]*\}",
                     block):
            paths.update(p for p in values if p.startswith("/"))
    return paths


# --- Individual checks -------------------------------------------------------
# Each returns Result(s); run_checks aggregates. Census numbers ride along
# in the detail strings so --list doubles as the measurement.

BACKEND_SEO_FILES = ("backend/server.py", "backend/seo_surfaces.py")


_ROBOTS_BUILDER = re.compile(
    r"^(?:_build_robots_txt|default_robots_txt|build_robots_txt|"
    r"robots_txt|_robots_txt)$")


def _robots_segment(tree: Tree) -> tuple[str, dict[str, list[str]]]:
    """Union of robots *builder* segments across backend files.

    The builder may live in server.py or seo_surfaces.py (or delegate
    from one to the other); validators/parsers (validate_custom_robots)
    are excluded so they cannot mask a builder that stopped emitting
    the policy. If an old builder literal survives next to a new one,
    the union still fails — reachable or not, it is policy drift."""
    parts = []
    for rel in BACKEND_SEO_FILES:
        for fname, segment in function_segments(tree.read(rel)).items():
            if _ROBOTS_BUILDER.match(fname):
                parts.append(segment)
    if not parts:  # renamed builder: any robots-named function
        for rel in BACKEND_SEO_FILES:
            for fname, segment in function_segments(tree.read(rel)).items():
                if "robots" in fname:
                    parts.append(segment)
    constants: dict[str, list[str]] = {}
    for rel in BACKEND_SEO_FILES:
        constants.update(module_constants(tree.read(rel)))
    return "\n".join(parts), constants


def check_robots(tree: Tree) -> list[Result]:
    segment, constants = _robots_segment(tree)
    if not segment:
        return [Result("robots.builder", False,
                       "no robots builder function found in backend")]
    directives = robots_directives(segment, constants)
    results = []
    missing = [b for b in RETRIEVAL_BOTS
               if "Allow" not in directives.get(b.lower(), set())]
    results.append(Result(
        "robots.retrieval_allows", not missing,
        f"{len(RETRIEVAL_BOTS) - len(missing)}/{len(RETRIEVAL_BOTS)} "
        f"retrieval bots allowed"
        + (f"; missing Allow: / for {', '.join(missing)}" if missing else "")))
    bad = [b for b in TRAINING_BOTS
           if directives.get(b.lower(), set()) != {"Disallow"}]
    results.append(Result(
        "robots.training_disallows", not bad,
        f"{len(TRAINING_BOTS) - len(bad)}/{len(TRAINING_BOTS)} "
        f"training bots disallowed"
        + (f"; not Disallow-only: {', '.join(bad)} "
           f"(found { {b: sorted(directives.get(b.lower(), [])) for b in bad} })"
           if bad else "")))
    disallowed = robots_private_disallows(segment, constants)
    missing_paths = [p for p in PRIVATE_PATHS if p not in disallowed]
    results.append(Result(
        "robots.private_disallows", not missing_paths,
        f"{len(PRIVATE_PATHS) - len(missing_paths)}/{len(PRIVATE_PATHS)} "
        f"private paths disallowed"
        + (f"; missing {', '.join(missing_paths)}" if missing_paths else "")))
    has_sitemap = bool(re.search(r"Sitemap:\s*\S*sitemap\.xml", segment)
                       or ("Sitemap:" in segment
                           and "sitemap.xml" in segment))
    results.append(Result("robots.sitemap_line", has_sitemap,
                          "Sitemap: .../sitemap.xml line present"
                          if has_sitemap else "no Sitemap: line in builder"))
    signal = "ai-train=no" in segment
    results.append(Result(
        "robots.content_signal", signal,
        "Content-Signal ai-train=no present" if signal
        else "Content-Signal ai-train=no missing (training policy unstated)"))
    return results


def check_llms(tree: Tree) -> list[Result]:
    server = tree.read("backend/server.py")
    results = []
    for route in ("/llms.txt", "/llms-full.txt"):
        has_route = bool(re.search(
            rf"""@(?:app|api)\.(?:api_route|get)\(\s*["']{re.escape(route)}["']""",
            server)) or tree.exists(f"frontend/public{route}")
        results.append(Result(
            f"llms.route{route}", has_route,
            f"{route} route/static file present" if has_route
            else f"no route or static file for {route}"))
    # llms text builders: every function with llms in its name, plus the
    # country registry they may iterate.
    segments = []
    for rel in BACKEND_SEO_FILES:
        for fname, segment in function_segments(tree.read(rel)).items():
            if "llms" in fname:
                segments.append(segment)
    text = "\n".join(segments)
    registry = module_constants(tree.read("backend/seo_surfaces.py"))
    supported = set(registry.get("SUPPORTED_COUNTRIES", []))
    iterates = bool(re.search(r"SUPPORTED_COUNTRIES|COUNTRY_NAMES", text))
    if iterates and supported == set(COUNTRIES):
        countries_ok, detail = True, "iterates 7-country registry"
    else:
        missing = [code for code, names in COUNTRIES.items()
                   if not re.search(rf"\b{code}\b", text)
                   and not any(name in text for name in names)]
        countries_ok = not missing
        detail = (f"{7 - len(missing)}/7 countries mentioned"
                  + (f"; missing {', '.join(missing)}" if missing else ""))
        if iterates and supported != set(COUNTRIES):
            detail += f"; registry SUPPORTED_COUNTRIES={sorted(supported)}"
    results.append(Result("llms.countries", countries_ok, detail))
    has_sitemap = "sitemap.xml" in text
    results.append(Result("llms.sitemap", has_sitemap,
                          "llms mentions sitemap.xml" if has_sitemap
                          else "llms builder never mentions sitemap.xml"))
    # S4 closure: llms entries must be followable markdown links with
    # concrete category hubs — bare URLs and ?country_code={CC}
    # placeholder category entries are not followable by an agent.
    # The full rendered audit is tools/check_llms_txt.py; this static
    # check keeps the builder shape from silently regressing.
    md_ok = ("]({site}/category/" in text
             and "]({site}/sitemap.xml)" in text
             and "category/{quote(key" in text)
    results.append(Result(
        "llms.markdown_links", md_ok,
        "llms builders emit markdown category/sitemap links "
        "(tools/check_llms_txt.py audits the rendered files)"
        if md_ok else
        "llms builders lost markdown-link category entries "
        "(bare/placeholder URLs are not followable)"))
    return results


def check_bot_uas(tree: Tree) -> list[Result]:
    server = tree.read("backend/server.py")
    match = re.search(r"^BOT_UAS\s*=.*?(?=^\S|\Z)", server, re.M | re.S)
    segment = match.group(0).lower() if match else ""
    missing = [t for t in REQUIRED_UA_TOKENS if t not in segment]
    return [Result("bot_uas.coverage", bool(segment) and not missing,
                   f"{len(REQUIRED_UA_TOKENS) - len(missing)}/"
                   f"{len(REQUIRED_UA_TOKENS)} required UA tokens"
                   + (f"; missing {', '.join(missing)}" if missing else "")
                   + ("" if segment else "; BOT_UAS not found"))]


def _sitemap_segments(tree: Tree) -> str:
    parts = []
    for rel in BACKEND_SEO_FILES:
        for fname, segment in function_segments(tree.read(rel)).items():
            if "sitemap" in fname:
                parts.append(segment)
    return "\n".join(parts)


def check_sitemap(tree: Tree) -> list[Result]:
    text = _sitemap_segments(tree)
    results = []
    image_ok = "xmlns:image" in text and "<image:image>" in text \
        and "<image:loc>" in text
    results.append(Result(
        "sitemap.image_namespace", image_ok,
        "image namespace + image entries present" if image_ok
        else "missing xmlns:image / <image:image> / <image:loc>"))
    hreflang_ok = bool(re.search(r"""hreflang=\\?["']x-default""", text)) \
        and "xhtml:link" in text
    results.append(Result(
        "sitemap.hreflang_alternates", hreflang_ok,
        "xhtml:link alternates incl. x-default present" if hreflang_ok
        else "missing xhtml:link hreflang alternates or x-default"))
    # Hub rows may be built in server.py or delegated to seo_surfaces
    # (hub_sitemap_rows); union both so delegation is not a false fail.
    hub_parts = []
    for rel in BACKEND_SEO_FILES:
        for fname, segment in function_segments(tree.read(rel)).items():
            if re.search(r"sitemap.*hub|hub.*sitemap", fname):
                hub_parts.append(segment)
    hub = "\n".join(hub_parts)
    threshold_ok = bool(
        re.search(r"CITY_INDEX_MIN_LISTINGS|INDEX_MIN|HUB.*THRESHOLD|"
                  r"THRESHOLD|LANDING_MIN_LISTINGS|landing_gate|"
                  r"_entry_gate", hub)
        and (">=" in hub or "landing_gate" in hub
             or "_entry_gate" in hub))
    results.append(Result(
        "sitemap.hub_threshold", threshold_ok,
        "hub rows gated by index-threshold constant (>=)" if threshold_ok
        else "hub builder does not gate on the index-threshold constant"))
    priorities = [float(p) for p in
                  re.findall(r"<priority>\s*([0-9]*\.?[0-9]+)\s*</priority>",
                             text)]
    # Static/hub tuple priorities: ("/path", 0.9, ...) and (path, 0.8).
    # Tuple-position decimals in sitemap/hub builders are priorities
    # ("/path", 0.9, ...) / (path, 0.8, lastmod); no other float
    # literal belongs in these builders.
    priorities += [float(p) for p in re.findall(
        r"[(,]\s*([0-9]+\.[0-9]+)\s*[,)]", text)]
    over = [p for p in priorities if p > 1.0]
    results.append(Result(
        "sitemap.priority_range", not over,
        f"{len(priorities)} priority literals, max "
        f"{max(priorities) if priorities else 0}"
        + (f"; above 1.0: {over}" if over else "")))
    server = tree.read("backend/server.py")
    surfaces = tree.read("backend/seo_surfaces.py")
    capsule_ok = ("capsule_facts" in server
                  and "capsule_salary_n" in server
                  and "def _row_capsule" in surfaces
                  and "capsule_facts" in surfaces)
    results.append(Result(
        "sitemap.capsule_projection", capsule_ok,
        "aggregations project capsule_facts; sitemap gate mirrors "
        "the page fact capsule" if capsule_ok
        else "capsule_facts projection missing from sitemap "
             "aggregations or gate"))
    nested_ok = ("/sitemaps/listings-index/{shard}.xml" in server
                 and "_build_listing_index_shard_xml" in server
                 and "_SITEMAP_NESTED_INDEX_SIZE" in server)
    results.append(Result(
        "sitemap.nested_index", nested_ok,
        "nested listings index beyond the direct-child cap"
        if nested_ok
        else "nested sitemap index route/builder missing"))
    return results


def check_schema_types(tree: Tree) -> list[Result]:
    corpus = "\n".join(tree.read(rel) for rel in
                       BACKEND_SEO_FILES + ("frontend/public/index.html",))
    missing = []
    for schema_type in SCHEMA_TYPES:
        pattern = (rf"""["']@type["']\s*:\s*["']{schema_type}["']"""
                   rf"""|=\s*["']{schema_type}["']"""
                   rf"""|["']@type["']\s*:\s*\[?[^\]]*["']{schema_type}["']""")
        if not re.search(pattern, corpus):
            missing.append(schema_type)
    return [Result("schema.types", not missing,
                   f"{len(SCHEMA_TYPES) - len(missing)}/{len(SCHEMA_TYPES)} "
                   f"schema types built"
                   + (f"; missing {', '.join(missing)}" if missing else ""))]


def check_bot_html(tree: Tree) -> list[Result]:
    builders = (
        ("listing", ("_listing_seo_html",), r"listing.*(?:seo|bot).*html"),
        ("category", ("_category_seo_html",), r"category.*(?:seo|bot).*html"),
        ("city", ("city_seo_html", "_city_seo_html"),
         r"city.*(?:seo|bot).*html"),
        ("landing", ("landing_seo_html",), r"landing.*(?:seo|bot).*html"),
    )
    results = []
    # Category/city builders delegate to the shared landing builder;
    # its canonical/x-default emission counts for them.
    landing_segment = function_segments(
        tree.read("backend/seo_surfaces.py")).get("landing_seo_html", "")
    for label, preferred, pattern in builders:
        name, segment = find_function(tree, BACKEND_SEO_FILES, preferred,
                                      pattern)
        if "landing_seo_html(" in segment:
            segment = segment + landing_segment
        canonical = bool(re.search(r"""rel=\\?["']canonical\\?["']""",
                                   segment))
        results.append(Result(
            f"bot_html.canonical_{label}", bool(segment) and canonical,
            f"{name or 'builder not found'} emits rel=canonical"
            if canonical else
            f"{name or label + ' builder'} has no rel=canonical"))
        x_default = bool(re.search(r"""hreflang=\\?["']x-default\\?["']""",
                                   segment))
        results.append(Result(
            f"bot_html.hreflang_x_default_{label}",
            bool(segment) and x_default,
            f"{name or 'builder not found'} emits hreflang x-default"
            if x_default else
            f"{name or label + ' builder'} has no hreflang x-default"))
    return results


def check_lifecycle(tree: Tree) -> list[Result]:
    results = []
    # Handling may be inline (status == "sold" -> noindex) or delegated
    # to lifecycle helpers (listing_lifecycle_state / listing_gone_html
    # / ENDED_STATUSES); either way the reference and the noindex/410
    # must co-occur in one listing-SEO-path segment.
    ended_ref = r"lifecycle_state|listing_gone|ended_gone|ENDED_STATUSES"
    for label, token in (
            ("expired", rf"expired|is_expired|منته|{ended_ref}"),
            ("sold", rf"""["']sold["']|status.*sold|sold.*status|تم البيع|{ended_ref}""")):
        segments = []
        for rel in BACKEND_SEO_FILES:
            segments += [s.split("\n", 1)[-1] for f, s in
                         function_segments(tree.read(rel)).items()
                         if re.search(r"listing.*(seo|page|html|lifecycle|"
                                      r"gone|ended)|seo.*listing", f)]
        handled = any(re.search(token, s)
                      and re.search(r"noindex|\b410\b", s) for s in segments)
        results.append(Result(
            f"lifecycle.{label}_noindex_or_410", handled,
            f"{label} listings get noindex/410 in the bot path" if handled
            else f"no noindex/410 handling for {label} listings in the "
                 f"listing SEO path"))
    return results


REFRESH_CALL = re.compile(
    r"_refresh_listing_discovery\s*\(|_seo_submit_bg\s*\(|"
    r"queue_urls\s*\(|indexnow", re.I)


def check_indexnow(tree: Tree) -> list[Result]:
    results = []
    name, refresh = find_function(tree, BACKEND_SEO_FILES,
                                 ("_refresh_listing_discovery",),
                                 r"refresh.*discovery")
    queues = bool(re.search(r"_seo_submit_bg|indexnow|queue_urls",
                            refresh, re.I))
    results.append(Result(
        "indexnow.refresh_queues", bool(refresh) and queues,
        f"{name or 'refresh fn'} queues IndexNow" if queues
        else "discovery refresh does not queue IndexNow"))
    sites = (
        ("expiry_sweep", ("_process_listing_lifecycle",),
         r"lifecycle|sweep.*expir|expir.*sweep"),
        ("publish", ("create_listing",), r"publish|create_listing"),
        ("sold", ("mark_sold",), r"mark_sold|.*sold.*"),
    )
    # One level of indirection: a site may call a discovery/indexnow
    # helper that itself calls the refresh.
    helpers = set()
    for rel in BACKEND_SEO_FILES:
        for fname, segment in function_segments(tree.read(rel)).items():
            if re.search(r"refresh|discovery|indexnow|seo_submit", fname) \
                    and REFRESH_CALL.search(segment):
                helpers.add(fname)
    for label, preferred, pattern in sites:
        fname, segment = find_function(tree, BACKEND_SEO_FILES, preferred,
                                       pattern)
        called = bool(segment) and (
            bool(REFRESH_CALL.search(segment))
            or any(re.search(rf"\b{re.escape(helper)}\s*\(", segment)
                   for helper in helpers if helper != fname))
        results.append(Result(
            f"indexnow.from_{label}", called,
            f"{fname} calls the IndexNow refresh" if called
            else f"{fname or label} never calls the IndexNow refresh"))
    return results


def load_allowlist(tree: Tree) -> dict:
    raw = tree.read("tools/seo_guard_allowlist.json")
    if not raw:
        return {"same_as": {}, "img_alt": {}}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return {"same_as": {}, "img_alt": {}, "_invalid": True}
    return {"same_as": data.get("same_as") or {},
            "img_alt": data.get("img_alt") or {}}


def same_as_entries(tree: Tree) -> list[str]:
    entries: list[str] = []
    sources = [tree.read("frontend/public/index.html")]
    src = tree.root / "frontend" / "src"
    if src.is_dir():
        for path in sorted(src.rglob("*")):
            if path.suffix in (".js", ".jsx", ".ts", ".tsx"):
                sources.append(path.read_text(encoding="utf-8",
                                              errors="ignore"))
    for text in sources:
        for body in re.findall(r"""["']?sameAs["']?\s*:\s*\[([^\]]*)\]""",
                               text):
            entries += re.findall(r"""["'](https?://[^"']+)["']""", body)
    return entries


def img_alt_violations(tree: Tree) -> tuple[int, dict[str, list[int]]]:
    """(total <img>, {relpath: [line numbers without alt=]}).

    Tag scan tracks quotes and JSX brace depth so a ``>`` inside an
    attribute expression does not end the tag early."""
    total = 0
    violations: dict[str, list[int]] = {}
    src = tree.root / "frontend" / "src"
    if not src.is_dir():
        return total, violations
    for path in sorted(src.rglob("*")):
        if path.suffix not in (".js", ".jsx", ".ts", ".tsx"):
            continue
        if ".test." in path.name:
            continue  # test fixtures (XSS payloads) are not shipped <img>
        text = path.read_text(encoding="utf-8", errors="ignore")
        for match in re.finditer(r"<img(?=[\s/>])", text):
            line_start = text.rfind("\n", 0, match.start()) + 1
            if text[line_start:match.start()].strip().startswith("//"):
                continue  # comment mentioning the tag, not an element
            total += 1
            i, depth, quote = match.start() + 4, 0, ""
            while i < len(text):
                char = text[i]
                if quote:
                    if char == quote and text[i - 1] != "\\":
                        quote = ""
                elif char in "\"'`":
                    quote = char
                elif char == "{":
                    depth += 1
                elif char == "}":
                    depth = max(0, depth - 1)
                elif char == ">" and depth == 0:
                    break
                i += 1
            tag = text[match.start():i + 1]
            if not re.search(r"(?<![\w-])alt\s*=", tag):
                rel = str(path.relative_to(tree.root))
                line = text[:match.start()].count("\n") + 1
                violations.setdefault(rel, []).append(line)
    return total, violations


def check_frontend(tree: Tree) -> list[Result]:
    results = []
    index = tree.read("frontend/public/index.html")
    canonical = bool(re.search(r"""<link[^>]+rel=["']canonical["']""", index))
    robots = re.search(r"""<meta[^>]+name=["']robots["'][^>]*>""", index)
    robots_ok = bool(robots) and "noindex" not in robots.group(0) \
        and "index" in robots.group(0)
    results.append(Result(
        "frontend.index_canonical_robots", canonical and robots_ok,
        "index.html canonical + indexable robots meta present"
        if canonical and robots_ok else
        f"index.html canonical={canonical} robots_indexable={robots_ok}"))

    allowlist = load_allowlist(tree)
    if allowlist.get("_invalid"):
        results.append(Result("frontend.allowlist_valid", False,
                              "tools/seo_guard_allowlist.json is not "
                              "valid JSON"))
    entries = same_as_entries(tree)
    problems = []
    for url in entries:
        if PLACEHOLDER_SAMEAS.search(url):
            problems.append(f"placeholder sameAs {url}")
        elif not str(allowlist["same_as"].get(url, "")).strip():
            problems.append(f"unverified sameAs {url} (verify ownership "
                            f"and allowlist with a reason, or remove)")
    stale = [url for url in allowlist["same_as"] if url not in entries]
    problems += [f"stale sameAs allowlist entry {url}" for url in stale]
    results.append(Result(
        "frontend.same_as_verified", not problems,
        f"{len(entries)} sameAs entries, all verified" if not problems
        else "; ".join(problems)))

    total, violations = img_alt_violations(tree)
    problems = []
    for rel, lines in sorted(violations.items()):
        entry = allowlist["img_alt"].get(rel) or {}
        allowed = entry.get("count") if isinstance(entry, dict) else None
        reason = entry.get("reason") if isinstance(entry, dict) else ""
        if allowed != len(lines) or not str(reason or "").strip():
            problems.append(
                f"{rel}: {len(lines)} <img> without alt= "
                f"(lines {', '.join(map(str, lines[:8]))})")
    for rel, entry in sorted(allowlist["img_alt"].items()):
        actual = len(violations.get(rel, []))
        allowed = entry.get("count") if isinstance(entry, dict) else None
        if allowed != actual:
            problems.append(
                f"stale img_alt allowlist {rel}: allows {allowed}, "
                f"actual {actual}")
    results.append(Result(
        "frontend.img_alt", not problems,
        f"{total} <img> in frontend/src, all carry alt=" if not problems
        else "; ".join(problems)))
    return results


def _seo_surface_texts(tree: Tree) -> dict[str, str]:
    """Text a crawler/answer engine can quote: index.html, the SEO
    surface builders, and the server's robots/llms/bot-HTML/schema
    function segments. (Terms/legal copy is not an SEO surface.)"""
    texts = {"frontend/public/index.html":
             tree.read("frontend/public/index.html"),
             "backend/seo_surfaces.py": tree.read("backend/seo_surfaces.py"),
             "backend/seo_guides.py": tree.read("backend/seo_guides.py")}
    parts = []
    for fname, segment in function_segments(
            tree.read("backend/server.py")).items():
        if re.search(r"robots|llms|sitemap|seo|agent|schema|bot", fname):
            parts.append(segment)
    texts["backend/server.py (SEO segments)"] = "\n".join(parts)
    return texts


def check_claims(tree: Tree) -> list[Result]:
    results = []
    escrow_hits = []
    for label, text in _seo_surface_texts(tree).items():
        for line in text.splitlines():
            if any(p.search(line) for p in ESCROW_CLAIMS) \
                    and not NEGATION.search(line):
                escrow_hits.append(f"{label}: {line.strip()[:100]}")
    results.append(Result(
        "claims.no_escrow", not escrow_hits,
        "no escrow/payment-holding claims on SEO surfaces"
        if not escrow_hits else "; ".join(escrow_hits[:5])))
    corpus = "\n".join(tree.read(rel) for rel in
                       BACKEND_SEO_FILES + ("frontend/public/index.html",))
    rating = re.findall(r"aggregateRating|ratingValue", corpus)
    results.append(Result(
        "claims.no_fake_rating", not rating,
        "no aggregateRating/ratingValue in schema builders" if not rating
        else f"rating schema tokens present: {sorted(set(rating))} "
             f"(invented ratings are banned; real ratings need a "
             f"reviewed exception)"))
    return results


LANDING_ROUTES = (
    "/model/{category}/{make_slug}/{model_slug}",
    "/city/{slug}/model/{category}/{make_slug}/{model_slug}",
    "/jobs/{sector_key}",
    "/city/{slug}/jobs/{sector_key}",
    "/sitemaps/landings/{page}.xml",
    "/seo/landing",
)
LANDING_PAGE_TYPES = ("country-category", "city", "city-category",
                      "make-model", "city-make-model", "jobs-segment",
                      "jobs-city")
S3_KEYWORD_TYPES = ("city-category", "make-model", "city-make-model",
                    "jobs-segment", "jobs-city")


def check_landings(tree: Tree) -> list[Result]:
    """S3 intent landings: routes, gate, capsule honesty, orphans."""
    server = tree.read("backend/server.py")
    surfaces = tree.read("backend/seo_surfaces.py")
    keywords = tree.read("backend/keywords.py")
    results = []
    missing_routes = [route for route in LANDING_ROUTES
                      if f'"{route}"' not in server]
    results.append(Result(
        "landings.routes", not missing_routes,
        f"{len(LANDING_ROUTES) - len(missing_routes)}/"
        f"{len(LANDING_ROUTES)} S3 landing routes present"
        + (f"; missing {missing_routes}" if missing_routes else "")))
    # Per-type thresholds: every commercial type above the old >=3.
    thresholds = {}
    match = re.search(r"LANDING_MIN_LISTINGS\s*=\s*\{(.*?)\}",
                      surfaces, re.S)
    if match:
        thresholds = {key: int(value) for key, value in re.findall(
            r'"([\w-]+)":\s*(\d+)', match.group(1))}
    bad = [t for t in LANDING_PAGE_TYPES
           if thresholds.get(t, 0) <= 3]
    results.append(Result(
        "landings.gate_thresholds", not bad,
        f"landing thresholds {thresholds}"
        + (f"; at/below old thin gate: {bad}" if bad else "")))
    gate_ok = ("def landing_gate" in surfaces
               and "LANDING_MIN_SELLERS" in surfaces
               and "distinct_local_text" in surfaces)
    results.append(Result(
        "landings.gate_sellers_capsule", gate_ok,
        "landing_gate + distinct sellers + capsule distinctness present"
        if gate_ok else "landing gate pieces missing"))
    capsule = function_segments(surfaces).get("fact_capsule", "")
    honesty = [token for token in ("salary_min", "price_mode_of",
                                   "is_auction_listing",
                                   "CAPSULE_MIN_PRICED")
               if token not in capsule]
    results.append(Result(
        "landings.capsule_honesty", bool(capsule) and not honesty,
        "capsule: salary-only jobs, price_mode + auction exclusion, "
        "minimum priced sample" if not honesty
        else f"capsule missing honesty tokens {honesty}"))
    landing_html = function_segments(surfaces).get("landing_seo_html", "")
    html_ok = all(token in landing_html for token in (
        'rel="canonical"', 'hreflang="x-default"', "noindex",
        "ItemList", "landing_gate"))
    items_html = function_segments(surfaces).get(
        "_listing_items_html", "")
    results.append(Result(
        "landings.bot_html", html_ok and "alt=" in items_html,
        "landing bot HTML: canonical/x-default/noindex/ItemList/gate "
        "+ image alt" if html_ok and "alt=" in items_html
        else "landing bot HTML contract incomplete"))
    sitemap_rows = function_segments(surfaces).get(
        "landing_sitemap_rows", "")
    sitemap_ok = ("_entry_gate" in sitemap_rows
                  and "alternates" in sitemap_rows
                  and "_landing_sitemap_rows" in server
                  and "_validate_city_sitemap_rows" in server)
    results.append(Result(
        "landings.sitemap_gated", sitemap_ok,
        "landing sitemap rows gated + reciprocal alternates + "
        "city-node validation" if sitemap_ok
        else "landing sitemap gate/alternates/validation missing"))
    orphan_ok = ("def indexable_child_links" in surfaces
                 and "_landing_child_links" in server
                 and "_landing_sitemap_rows()" in server)
    results.append(Result(
        "landings.orphan_prevention", orphan_ok,
        "parent child links derive from gate-clearing sitemap rows"
        if orphan_ok else "orphan-prevention link builder missing"))
    planned = re.search(r"PLANNED_PAGE_TYPES\s*=\s*\((.*?)\)",
                        keywords, re.S)
    planned_types = (re.findall(r'"([\w-]+)"', planned.group(1))
                     if planned else [])
    keyword_ok = (
        not [t for t in S3_KEYWORD_TYPES if t in planned_types]
        and '"/model/{category_key}/{make_slug}/{model_slug}"' in keywords
        and '"/jobs/{sector_key}"' in keywords
        and "PAGE_TYPE_PATTERNS" in keywords
        and "verified_city_ids" in keywords)
    # llms must advertise the real landing URL scheme, not a
    # plausible-looking variant that 404s for agents.
    llms_ok = ("/model/{{cars|phones}}/" in surfaces
               and "/city/{{city_id}}/model/" in surfaces
               and "{site}/{{cars|phones}}/" not in surfaces
               and "/city/{{city_id}}/{{cars|phones}}/" not in surfaces)
    results.append(Result(
        "landings.llms_patterns", llms_ok,
        "llms advertises /model/{category}/... landing patterns"
        if llms_ok else "llms landing URL patterns do not match routes"))
    # Human pages consume the landing-data endpoint for gate/capsule/
    # hreflang (bot/human parity); a regression to client-side
    # derivation reopens the cloaking gap.
    intent = tree.read("frontend/src/pages/IntentLandingPage.js")
    category_page = tree.read("frontend/src/pages/CategoryPage.js")
    answer_page = tree.read("frontend/src/pages/AnswerPage.js")
    frontend_ok = ("/seo/landing" in intent
                   and "landingFromEndpoint" in intent
                   and "/seo/landing" in category_page
                   and "/seo/answer" in answer_page)
    results.append(Result(
        "landings.frontend_endpoint", frontend_ok,
        "intent + category + answer pages consume the SEO endpoints"
        if frontend_ok
        else "human landing/answer pages do not consume the SEO endpoints"))
    results.append(Result(
        "landings.keyword_routes", keyword_ok,
        "S3 keyword page types verified (not planned) with route "
        "patterns + verified city ids" if keyword_ok
        else "keyword registry S3 route contract incomplete"))
    return results



def check_s5(tree: Tree) -> list[Result]:
    """S5 slice B contracts: deep links, comparison, ASO, deal posts."""
    server = tree.read("backend/server.py")
    s5 = tree.read("backend/seo_s5.py")
    aso = tree.read("docs/SEO-S5-ASO-AR.md")
    app_js = tree.read("frontend/src/App.js")
    mobile = tree.read("mobile/App.js")
    deep_link = tree.read("mobile/src/deepLink.js")
    results = []
    results.append(Result(
        "s5-association-env-only",
        bool(s5) and "ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS" in s5
        and "IOS_UNIVERSAL_LINK_APP_IDS" in s5
        and "_PLACEHOLDER" in s5
        and "Android App Links are not configured" in server
        and "iOS Universal Links are not configured" in server,
        "assetlinks/AASA generated from env only; 404 until configured"))
    results.append(Result(
        "s5-deep-link-map",
        all(t in s5 for t in ("/listing/:id", "/category/:categoryKey",
                              "/city/:slug/:categoryKey", "/city/:slug"))
        and '"app_screen": "CategoryListings"' in s5
        and '"app_screen": "Search"' in s5
        and '"CityCategory"' not in s5 and '"CitySearch"' not in s5
        and 'screen: "Search", params: { slug: a' in deep_link
        and 'screen: "CategoryListings", params: { slug: a, categoryKey: b'
        in deep_link
        and 'Search: "search"' in mobile
        and 'CategoryListings: "category/:categoryKey"' in mobile
        and '"/seo/deep-links"' in server,
        "web<->app route map covers listing/category/city"))
    results.append(Result(
        "s5-compare-parity",
        '"/compare"' in server and '"/seo/compare"' in server
        and "comparison_payload" in s5 and "comparison_html" in s5
        and "comparison_markdown" in s5
        and "COMPARISON_REVIEWED_AT" in s5
        and '<meta name="keywords"' not in s5
        and 'path="/compare"' in app_js,
        "dated sourced comparison, bot/human same payload, no keywords"))
    competitor_names = ("haraj.com", "opensooq", "dubizzle",
                        "السوق المفتوح", "دوبزل")
    results.append(Result(
        "s5-aso-no-competitor-metadata",
        bool(aso) and not any(
            name in aso.lower() for name in competitor_names),
        "ASO pack carries no competitor names in store metadata"))
    results.append(Result(
        "s5-deal-post-manual-admin",
        '"/admin/seo/deal-post/{listing_id}"' in server
        and '"manual_only": True' in s5 and '"auto_posting": False' in s5
        and "UTM_SOURCES" in s5,
        "deal-post generator is admin-only manual share with UTM rules"))
    return results


def check_s5a(tree: Tree) -> list[Result]:
    """S5 slice A contracts: market reports + buying guides."""
    server = tree.read("backend/server.py")
    surfaces = tree.read("backend/seo_surfaces.py")
    guides = tree.read("backend/seo_guides.py")
    app_js = tree.read("frontend/src/App.js")
    report_page = tree.read("frontend/src/pages/MarketReportPage.js")
    guide_page = tree.read("frontend/src/pages/GuidePage.js")
    results = []
    results.append(Result(
        "s5a-report-routes-gate",
        all(route in server for route in (
            '"/market/city/{slug}/{category_key}"',
            '"/market/{category}/{make_slug}/{model_slug}"',
            '"/city/{slug}/market/{category}/{make_slug}/{model_slug}"',
            '"/seo/market-report"'))
        and "REPORT_MIN_PRICED = 20" in surfaces
        and "REPORT_MIN_SELLERS = 5" in surfaces
        and "REPORT_WINDOW_DAYS = 90" in surfaces
        and "def market_report_gate" in surfaces
        and "def _priced_match_clauses" in server
        and "REPORT_EXCLUDED_CATEGORIES" in surfaces,
        "report routes + exact priced/seller gate, jobs/services/"
        "auctions excluded"))
    results.append(Result(
        "s5a-report-schema-parity",
        all(token in surfaces for token in (
            '"Dataset"', '"Article"', "temporalCoverage",
            "measurementTechnique", "def market_report_html",
            "def market_report_markdown", "og:image",
            "REPORT_BREAKDOWN_MIN_SELLERS"))
        and "/seo/market-report" in report_page
        and 'path="/market/city/:slug/:categoryKey"' in app_js
        and 'path="/market/:categoryKey/:brand/:model"' in app_js
        and 'path="/city/:slug/market/:categoryKey/:brand/:model"'
        in app_js,
        "Dataset/Article report schema; human page consumes the "
        "report endpoint at the bot URLs"))
    results.append(Result(
        "s5a-report-sitemap-gated",
        "def market_report_sitemap_rows" in surfaces
        and "async def _market_report_sitemap_rows" in server
        and "_landing_and_report_sitemap_rows" in server
        and "_validate_city_sitemap_rows" in server,
        "report sitemap rows gate-clearing only, city-node validated"))
    slugs = re.findall(r'"slug": "([\w-]+)"', guides)
    results.append(Result(
        "s5a-guides-content",
        len(slugs) >= 5 and len(set(slugs)) == len(slugs)
        and "Person" not in guides
        and all(token in surfaces for token in (
            "def guide_html", '"FAQPage"', '"HowTo"',
            "def guides_index_html"))
        and '"/guides"' in server and '"/guides/{slug}"' in server
        and '"/seo/guides"' in server and '"/seo/guide"' in server
        and "/seo/guide" in guide_page
        and 'path="/guides"' in app_js
        and 'path="/guides/:slug"' in app_js,
        "dated original guides, truthful FAQ/HowTo, brand author, "
        "human parity via guide endpoints"))
    results.append(Result(
        "s5a-internal-links-llms",
        "async def _report_link" in server
        and "def _guide_links" in server
        and "/market/{{cars|phones}}/" in surfaces
        and "/guides/{{slug}}" in surfaces
        and "guide_path(guide['slug'])" in surfaces,
        "gate-checked report links + guide links from landings/hubs; "
        "llms advertises report/guide patterns and concrete guides"))
    return results


REQUIRED_VERCEL_REWRITES = (
    "/model/:path*", "/jobs/:path*", "/answer/:path*",
    "/market/:path*", "/guides", "/guides/:path*", "/compare",
    "/llms-full.txt", "/agent/home.md",
    "/listing/:path*", "/category/:path*", "/city/:path*",
    "/llms.txt", "/sitemap.xml", "/robots.txt",
    # Country-prefixed canonical forms (canon() in phase7-seo emits
    # /{cc}/guides/{slug}, /{cc}/answer/...; the Pages middleware
    # proxies them, so Vercel must too or crawlers get the SPA shell
    # for the exact URLs the sitemap/canonicals advertise).
    "/:cc(sa|ae|kw|qa|bh|om|eg)/answer/:path*",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/guides",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/guides/:path*",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/compare",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/robots.txt",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/llms.txt",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/llms-full.txt",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/feed.xml",
    "/:cc(sa|ae|kw|qa|bh|om|eg)/feed.atom",
)


def check_vercel_rewrites(tree: Tree) -> list[Result]:
    """Bot/agent landing prefixes must reach the backend, not the SPA.

    A missing rewrite silently serves the React shell (200, no SEO
    document) to crawlers for that whole URL family; a rewrite placed
    after the SPA fallback never fires. Destination must preserve the
    source path on the backend origin.
    """
    raw = tree.read("vercel.json")
    try:
        config = json.loads(raw)
        rewrites = config.get("rewrites") or []
    except (json.JSONDecodeError, AttributeError):
        return [Result("vercel.rewrites", False,
                       "vercel.json is not valid JSON with rewrites")]
    fallback = next((i for i, row in enumerate(rewrites)
                     if row.get("destination") == "/index.html"),
                    len(rewrites))
    problems = []
    for source in REQUIRED_VERCEL_REWRITES:
        rows = [(i, row) for i, row in enumerate(rewrites)
                if row.get("source") == source]
        if not rows:
            problems.append(f"missing rewrite {source}")
            continue
        index, row = rows[0]
        destination = str(row.get("destination") or "")
        if index > fallback:
            problems.append(f"rewrite {source} after SPA fallback")
        # Vercel destinations name the capture (:cc), never its
        # regex constraint, so normalize before the suffix check.
        suffix = source.replace(":cc(sa|ae|kw|qa|bh|om|eg)", ":cc")
        if not destination.startswith("https://") \
                or not destination.endswith(suffix):
            problems.append(
                f"rewrite {source} destination {destination!r} does "
                f"not preserve the path on the backend origin")
    # Cache-header parity with frontend/public/_headers (post-748):
    # a generic extension rule once pinned /sw.js, /config.js and
    # /boot.js immutable for a year on the Vercel topology, so SW
    # updates and runtime-config fixes could never propagate.
    header_rows = config.get("headers") or []
    cache_by_source = {}
    for row in header_rows:
        for header in row.get("headers") or []:
            if str(header.get("key", "")).lower() == "cache-control":
                cache_by_source[str(row.get("source") or "")] = \
                    str(header.get("value") or "")
    for source, value in cache_by_source.items():
        if "immutable" in value and not source.startswith("/static/"):
            problems.append(
                f"immutable cache on non-hashed source {source}")
    for source in ("/sw.js", "/boot.js", "/config.js",
                   "/posthog-loader.js", "/voice-call.js"):
        if cache_by_source.get(source) != "no-cache":
            problems.append(f"{source} must be no-cache on Vercel")
    return [Result(
        "vercel.rewrites", not problems,
        f"{len(REQUIRED_VERCEL_REWRITES)} bot/agent rewrites precede "
        f"the SPA fallback" if not problems else "; ".join(problems))]


CHECKS = (check_robots, check_llms, check_bot_uas, check_sitemap,
          check_schema_types, check_bot_html, check_lifecycle,
          check_indexnow, check_frontend, check_claims, check_landings,
          check_s5, check_s5a, check_vercel_rewrites)


def run_checks(root: Path) -> list[Result]:
    tree = Tree(Path(root))
    results: list[Result] = []
    for check in CHECKS:
        results.extend(check(tree))
    return results


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    root = ROOT
    if "--root" in argv:
        root = Path(argv[argv.index("--root") + 1])
    results = run_checks(root)
    failed = [r for r in results if not r.ok]
    for result in results:
        mark = "ok  " if result.ok else "FAIL"
        print(f"{mark} {result.name}: {result.detail}")
    print(f"seo guard: {len(results) - len(failed)}/{len(results)} checks "
          f"passed, {len(failed)} failed")
    if "--list" in argv:
        return 0
    if failed:
        print("seo guard FAILED: " + ", ".join(r.name for r in failed))
        return 1
    print("seo guard passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
