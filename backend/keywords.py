"""SEO S2 slice B: keyword registry (keyword -> exactly one target page).

The registry is the contract that stops keyword cannibalization and
evidence-free publishing:

* Every row maps one keyword (per country + intent) to ONE target page.
* Seed rows are generated from the taxonomy (20 mains / 205 subs x 7
  countries, country-scoped subs only where visible) plus the dialect
  layer (per-country Arabic label overrides + search synonyms for
  main/sub nodes). They are ``status=candidate`` with
  ``evidence_class=generated-pending``: generated, NOT publishable.
  Field/option/catalog dialect terms are deliberately excluded: they
  are filter facets with no single owning page, so seeding them as
  keywords would manufacture cannibalization against the category hub.
* Evidence-backed rows live in ``backend/data/keywords_evidence.json``
  (``{"rows": [...]}``) and are appended by :func:`load_registry`.
  A row may only become ``approved``/``published`` with a real
  evidence class (not ``generated-pending``) plus ``evidence_source``
  and an ISO ``evidence_date`` — enforced by :func:`validate_registry`
  and ``tools/check_keyword_map.py``.
* Cannibalization (same normalized keyword + country + intent mapping
  to more than one target page) is a hard failure among
  approved/published rows. Candidate collisions are reported as
  warnings — they are the resolution queue for the evidence phase
  (the taxonomy itself contains some, e.g. two "kids furniture"
  subs) — and ``strict_candidates=True`` promotes them to failures.

Ownership resolutions (2026-12-10, slice B): where taxonomy semantics
alone name one owner, the non-owner seed row is suppressed via
:data:`SEED_NON_OWNER_SUPPRESSIONS` (26 of the 34 candidate warnings:
استراحة->resthouse / شاليه->chalet, each the singular of its own sub
label; جوالات/موبايلات->smartphones, the exact sub, not the
broader phones+tablets hub; and أثاث أطفال x7 -> furniture/
children_furniture, head noun + competitor breadcrumb pattern).
This is keyword ownership only: the
taxonomy search synonyms are untouched, so internal search still
cross-matches. The remaining 8 warnings are a genuine human queue
(سيكل x7 + سياكل KW: motorcycle-vs-bicycle dialect ambiguity —
dialect sources document BOTH senses in Gulf countries, needing
local-human evidence) — see docs/KEYWORD-APPROVAL-PACK-AR.md. No row was
approved/published by resolving ownership; every surviving row stays
candidate/generated-pending until evidence + human approval.

Internal search demand (``search_terms`` collection, maintained by
``POST /api/search/log``) is one evidence source; see
:func:`internal_search_evidence_rows` and the admin report endpoint
``GET /api/admin/reports/keyword-evidence``. Those rows are unmapped
(``target_page=None``) until a human assigns category/target and moves
them into the evidence file — they are never auto-published.
"""
from __future__ import annotations

import json
import os
import re
from datetime import date
from urllib.parse import parse_qs, urlsplit

import seo_surfaces as _seo
import taxonomy as tx

COUNTRIES = tuple(tx.ALL_COUNTRIES)  # SA AE KW QA BH OM EG
INTENTS = ("transactional", "informational", "navigational", "local",
           "exact-spec")
# excluded = do-not-target (competitor-brand / third-party navigational
# demand kept only as demand-shape evidence; never approved/published,
# target_page must be None).
STATUSES = ("candidate", "approved", "published", "excluded")
# Plan S2 evidence taxonomy (observed/autocomplete/related/tool-estimate/
# GSC/competitor/local-human/generated-pending) plus the platform's own
# internal-search and the named-tool/manual classes from slice B.
EVIDENCE_CLASSES = (
    "generated-pending",   # taxonomy-generated seed; never publishable
    "autocomplete",        # search-engine autocomplete suggestion
    "observed",            # observed in search results / SERP
    "related",             # related-queries (e.g. Trends) evidence
    "competitor",          # competitor landing/title pattern observed
    "local-human",         # validated by a local human reviewer
    "internal-search",     # search_terms demand on this platform
    "search-console",      # Google Search Console query data
    "bing-webmaster",      # Bing Webmaster query data
    "keyword-tool",        # external keyword tool export (named in source)
    "manual-research",     # documented human research (named in source)
)
# Intended page type for the keyword. S3 landed verified routes for
# city-category, make-model, city-make-model, jobs-segment and
# jobs-city (sector x city), so those types may be approved/published
# when the target is the real landing route (validator enforces the
# page_type <-> route-pattern mapping, catalog make/model slugs, job
# sector keys and verified location node_id slugs — never invented
# ones). price-band/district-category/guide/facet/listing-template
# have no route yet: candidate rows only, target = owning hub.
PAGE_TYPES = (
    "country-category", "city-category", "make-model",
    "city-make-model", "price-band", "district-category", "jobs-city",
    "jobs-segment", "guide", "facet", "listing-template",
    "none-do-not-target",
)
PLANNED_PAGE_TYPES = ("price-band", "district-category", "guide",
                      "facet", "listing-template")
# Page types with a verified S3 landing route and the route pattern(s)
# a row of that type must target.
PAGE_TYPE_PATTERNS = {
    "country-category": ("/category/{category_key}",),
    "city-category": ("/city/{city_id}/{category_key}",),
    "make-model": ("/model/{category_key}/{make_slug}/{model_slug}",),
    "city-make-model": (
        "/city/{city_id}/model/{category_key}/{make_slug}/{model_slug}",),
    "jobs-segment": ("/jobs/{sector_key}",),
    "jobs-city": ("/city/{city_id}/jobs/{sector_key}",),
}
# Competitor / third-party brand terms (normalized forms). An
# approved/published keyword containing one is navigational demand
# for someone else: hard failure. Such rows belong in status=excluded.
# حراج is included per the S2 evidence research (suggestions with it
# are Haraj-navigational in SA); a generic-auction exception would
# need a documented human decision, not a silent registry row.
COMPETITOR_BRAND_TERMS = (
    "حراج", "السوق المفتوح", "olx", "دوبيزل", "هتلاقي", "جرير",
    "عبداللطيف جميل", "4sale", "مرجان", "بيت كوم", "وظائف كوم",
    "وظائف العرب", "عقارماب", "يلا موتور", "مستعمل كوم",
)
PUBLISHABLE_EVIDENCE = tuple(c for c in EVIDENCE_CLASSES
                             if c != "generated-pending")

# Public, indexable frontend route patterns a keyword may target
# (verified against frontend/src/App.js + seo_surfaces hubs). Private /
# noindex routes (/search, /admin, account surfaces) are absent on
# purpose: a keyword targeting them can never rank.
ROUTE_PATTERNS = (
    "/",
    "/category/{category_key}",
    "/city/{city_id}",
    "/city/{city_id}/{category_key}",
    "/model/{category_key}/{make_slug}/{model_slug}",
    "/city/{city_id}/model/{category_key}/{make_slug}/{model_slug}",
    "/jobs/{sector_key}",
    "/city/{city_id}/jobs/{sector_key}",
    "/auctions",
    "/deals",
    "/flights",
    "/reels",
)

ROW_FIELDS = (
    "keyword_ar", "keyword_en", "country", "category_key",
    "subcategory_key", "city", "intent", "evidence_class",
    "evidence_source", "evidence_date", "target_page", "status",
    "dialect_of", "page_type", "dialect",
)

EVIDENCE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                             "data", "keywords_evidence.json")

# --- Arabic normalization (mirrors search_engine.normalize_arabic;
# --- duplicated to avoid importing rapidfuzz for a pure data module)
_TASHKEEL_RE = re.compile(r"[\u064B-\u065F\u0670\u0640\u200B-\u200F\uFEFF]")
_PUNCT_RE = re.compile(r"[\W_]+", re.UNICODE)
_DIGIT_MAP = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹",
                           "01234567890123456789")
_LETTER_MAP = str.maketrans({
    "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا",
    "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه",
    "ﻻ": "لا", "ﻷ": "لا", "ﻹ": "لا", "ﻵ": "لا",
})


def normalize_keyword(text) -> str:
    """Canonical form for cannibalization comparison.

    Non-string stored values (dict/list/huge int from a corrupt
    evidence row) normalize to "" instead of minting a fake keyword
    via str() or crashing on the int->str digit limit.
    """
    if not isinstance(text, str) or not text:
        return ""
    s = _TASHKEEL_RE.sub("", text[:500])
    s = s.translate(_DIGIT_MAP).translate(_LETTER_MAP)
    s = _PUNCT_RE.sub(" ", s)
    return re.sub(r"\s+", " ", s.lower().strip())


def _target(category_key, country, subcategory_key=None):
    page = f"/category/{category_key}?country_code={country}"
    if subcategory_key:
        page += f"&sub={subcategory_key}"
    return page


def _row(keyword_ar, keyword_en, country, category_key, subcategory_key,
         target_page, evidence_source, dialect_of=None):
    return {
        "keyword_ar": keyword_ar,
        "keyword_en": keyword_en,
        "country": country,
        "category_key": category_key,
        "subcategory_key": subcategory_key,
        "city": None,
        "intent": "transactional",
        "evidence_class": "generated-pending",
        "evidence_source": evidence_source,
        "evidence_date": None,
        "target_page": target_page,
        "status": "candidate",
        "dialect_of": dialect_of,
        "page_type": "country-category",
        "dialect": None,
    }


# Non-owner seed rows suppressed by an ownership resolution. Each
# entry: (normalized keyword, category_key, subcategory_key) of the
# suppressed row, the owning node, and why taxonomy semantics alone
# settle it (no volume claim, no approval implied). Search synonyms
# in taxonomy.py are NOT changed: internal search keeps cross-
# matching; only the keyword->page map gets one owner.
SEED_NON_OWNER_SUPPRESSIONS = (
    {"keyword": "شاليه", "category_key": "realestate",
     "subcategory_key": "resthouse",
     "owner": "realestate/chalet",
     "reason": "singular of the chalet sub label شاليهات; resthouse "
               "(استراحات) keeps it only as a search synonym"},
    {"keyword": "استراحه", "category_key": "realestate",
     "subcategory_key": "chalet",
     "owner": "realestate/resthouse",
     "reason": "singular of the resthouse sub label استراحات; chalet "
               "(شاليهات) keeps it only as a search synonym. EG has "
               "no resthouse node, so the term is unseeded there "
               "rather than mis-targeted at chalet"},
    {"keyword": "جوالات", "category_key": "phones",
     "subcategory_key": None,
     "owner": "phones/smartphones",
     "reason": "exact phones intent = smartphones sub (its SA label "
               "and Gulf synonym); the phones hub is broader "
               "(جوالات وتابلت: tablets/accessories/numbers)"},
    {"keyword": "موبايلات", "category_key": "phones",
     "subcategory_key": None,
     "owner": "phones/smartphones",
     "reason": "exact phones intent = smartphones sub (its EG "
               "label); the phones hub is broader (جوالات وتابلت)"},
    {"keyword": "اثاث اطفال", "category_key": "kids",
     "subcategory_key": "kids_furniture",
     "owner": "furniture/children_furniture",
     "reason": "head noun is furniture (أثاث); competitor breadcrumb "
               "pattern places kids-room furniture under furniture "
               "(OpenSooq SA: منزل وحديقة > الأثاث > أثاث غرف اطفال, "
               "observed 2026-12-10). kids/kids_furniture keeps the "
               "label for browsing/search; keyword ownership only"},
)
_SUPPRESSED_SEED_KEYS = {
    (entry["keyword"], entry["category_key"], entry["subcategory_key"])
    for entry in SEED_NON_OWNER_SUPPRESSIONS
}


def seed_rows():
    """Candidate rows generated from taxonomy x countries x dialect.

    Base row per main/sub per country using that country's dialect
    label (``dialect_of`` = generic label when an override applies),
    plus one row per main/sub search synonym per country where the
    node is visible. Exact duplicates (synonym == base label for the
    same target) are merged, keeping the base row.
    """
    rows = []
    seen = set()  # (normalized, country, intent, target_page)

    def add(row):
        if (normalize_keyword(row["keyword_ar"]), row["category_key"],
                row["subcategory_key"]) in _SUPPRESSED_SEED_KEYS:
            return  # ownership resolution: non-owner seed row
        key = (normalize_keyword(row["keyword_ar"]), row["country"],
               row["intent"], row["target_page"])
        if key in seen or not key[0]:
            return
        seen.add(key)
        rows.append(row)

    mains = [c for c in tx.TAXONOMY if c["key"] != "all"]
    for cat in mains:
        generic = (cat.get("labels") or {}).get("ar", "")
        for country in COUNTRIES:
            label = tx.ar_label(cat, country)
            add(_row(label, (cat.get("labels") or {}).get("en"), country,
                     cat["key"], None, _target(cat["key"], country),
                     f"taxonomy:main:{cat['key']}",
                     dialect_of=generic if label != generic else None))
            for sub in cat["subcategories"]:
                if not tx.node_visible_in_country(sub, country):
                    continue
                sub_generic = (sub.get("labels") or {}).get("ar", "")
                sub_label = tx.ar_label(sub, country)
                add(_row(sub_label, (sub.get("labels") or {}).get("en"),
                         country, cat["key"], sub["key"],
                         _target(cat["key"], country, sub["key"]),
                         f"taxonomy:sub:{sub['key']}",
                         dialect_of=(sub_generic
                                     if sub_label != sub_generic else None)))

    # Dialect synonyms (main/sub addresses only; see module docstring).
    # Research-backed canonical dialect forms are country-scoped so an
    # Egyptian canonical (عربيات/موبايلات) is not seeded as a Saudi
    # candidate title and vice versa (جوالات is Gulf). Other synonyms
    # stay all-country search variants: a synonym is not a title, and
    # taxonomy carries no per-term country metadata for the rest.
    synonym_countries = {
        "عربيات": ("EG",), "موبايلات": ("EG",),
        "جوالات": ("SA", "AE", "KW", "QA", "BH", "OM"),
    }
    for address, synonyms in tx.SEARCH_SYNONYMS_AR.items():
        kind, _, key = address.partition(":")
        if kind == "main":
            cat = tx.get_category(key)
            if not cat or key == "all":
                continue
            generic = (cat.get("labels") or {}).get("ar", "")
            for country in COUNTRIES:
                for term in synonyms:
                    if country not in synonym_countries.get(term, COUNTRIES):
                        continue
                    add(_row(term, None, country, key, None,
                             _target(key, country),
                             f"taxonomy:synonym:{address}",
                             dialect_of=generic if term != generic else None))
        elif kind == "sub":
            owner = tx.subcategory_owner(key)
            cat = tx.get_category(owner) if owner else None
            sub = next((s for s in (cat or {}).get("subcategories", [])
                        if s["key"] == key), None)
            if not sub:
                continue
            generic = (sub.get("labels") or {}).get("ar", "")
            for country in COUNTRIES:
                if not tx.node_visible_in_country(sub, country):
                    continue
                for term in synonyms:
                    if country not in synonym_countries.get(term, COUNTRIES):
                        continue
                    add(_row(term, None, country, owner, key,
                             _target(owner, country, key),
                             f"taxonomy:synonym:{address}",
                             dialect_of=generic if term != generic else None))
    return rows


def evidence_rows(path=EVIDENCE_PATH):
    """Evidence-backed rows from the JSON data file (may be empty)."""
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    rows = data.get("rows", []) if isinstance(data, dict) else data
    if not isinstance(rows, list):
        raise ValueError(f"{path}: expected a list of keyword rows")
    return rows


def load_registry(path=EVIDENCE_PATH):
    """Seed candidates merged with evidence-backed rows.

    An evidence row supersedes seed rows for the same
    (normalized keyword, country, intent) when it maps to the same
    target (exact merge: the evidence row carries the mapping plus
    its evidence) or when it is approved/published (an evidenced
    human decision claims the keyword; the generated seed must not
    keep a rival mapping alive). A candidate evidence row pointing
    elsewhere keeps both rows: that is a visible resolution-queue
    warning, not a silent override. Excluded rows never supersede.
    """
    evidence = evidence_rows(path)
    seeds = seed_rows()
    if not evidence:
        return seeds
    claims = {}
    for row in evidence:
        if not isinstance(row, dict) or row.get("status") == "excluded":
            continue
        key = (normalize_keyword(row.get("keyword_ar")),
               row.get("country") if isinstance(row.get("country"), str) else None,
               row.get("intent") if isinstance(row.get("intent"), str) else None)
        claims.setdefault(key, []).append(row)
    kept = []
    for seed in seeds:
        key = (normalize_keyword(seed["keyword_ar"]), seed["country"],
               seed["intent"])
        rivals = claims.get(key, [])
        superseded = any(
            r.get("target_page") == seed["target_page"]
            or r.get("status") in ("approved", "published")
            for r in rivals)
        if not superseded:
            kept.append(seed)
    return kept + evidence


_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_URL_RE = re.compile(r"(https?://|www\.)", re.IGNORECASE)
_DIGITS_RE = re.compile(r"\d")


def looks_like_pii(text) -> bool:
    """True for query text that must never enter aggregate demand data.

    Users paste phone numbers, emails and URLs into search boxes.
    search_terms feeds a public trending surface and the admin
    keyword-evidence report, so PII-shaped queries are excluded from
    both (the user's own private search history is unaffected).
    Phone/id-shaped means: one digit group of >=7 (Arabic-Indic
    digits counted), or a grouped number (<=4 groups of <=4 digits,
    >=10 digits total) starting with +, 0, or a market country code.
    Price/spec numbers stay: كامري 2020 ب5000 (groups 4+4, 8 digits)
    and 20000 إلى 30000 (groups of 5) are demand, not PII.
    """
    if not isinstance(text, str):
        return True  # fail closed: unshaped query never enters demand
    s = text[:2000]
    if _EMAIL_RE.search(s) or _URL_RE.search(s):
        return True
    s = s.translate(_DIGIT_MAP)
    for seq in re.findall(r"\+?\d[\d\s\-]*\d|\d+", s):
        groups = re.findall(r"\d+", seq)
        total = sum(len(g) for g in groups)
        if any(len(g) >= 7 for g in groups):
            return True
        if total >= 10 and len(groups) <= 4 \
                and all(len(g) <= 4 for g in groups) and (
                    seq.startswith("+") or groups[0].startswith("0")
                    or groups[0] in ("966", "20", "971", "965", "974",
                                     "973", "968")):
            return True
    return False


def _safe_count(value):
    """Stored search-term counter as a bounded non-negative int.

    Legacy/imported search_terms docs can carry non-finite or
    non-numeric counters; int(inf) raises OverflowError and
    int(nan)/int("abc") ValueError, which would 500 the admin
    keyword-evidence report instead of treating the counter as 0.
    Huge ints are capped so one corrupt doc cannot dominate demand.
    """
    if isinstance(value, bool):
        return 0  # stored True must not mint a count of 1
    try:
        return max(0, min(int(value or 0), 1_000_000_000))
    except (TypeError, ValueError, OverflowError):
        return 0


def internal_search_evidence_rows(search_term_docs, min_count=1):
    """Shape search_terms docs as unmapped candidate evidence rows.

    PII-shaped queries (phone/email/URL, see looks_like_pii) are
    dropped: aggregate demand data must not carry them, including
    legacy rows recorded before the recording-side filter existed.
    Arabic spelling variants of one query (ة/ه, ى/ي, hamza forms)
    are aggregated per country so demand is not split across rows;
    the highest-count surface form is kept as keyword_ar.
    ``target_page``/``category_key`` stay None until a human maps the
    term; such rows must not be copied into the evidence file as-is.
    """
    if isinstance(min_count, bool) or not isinstance(
            min_count, (int, float)):
        min_count = 1
    elif min_count != min_count or min_count == float("inf"):
        min_count = 1  # nan/inf must not keep-all / drop-all silently
    groups = {}
    if not isinstance(search_term_docs, (list, tuple)):
        return []
    for doc in search_term_docs:
        if not isinstance(doc, dict):
            continue  # one corrupt doc must not 500 the whole report
        raw_q = doc.get("q")
        if not isinstance(raw_q, str):
            continue  # dict/list q must not mint a fake keyword
        query = raw_q.strip()
        if not query or len(query) > 200 or looks_like_pii(query):
            continue
        raw_country = doc.get("country_code")
        country = (raw_country.strip().upper()
                   if isinstance(raw_country, str) else None)
        if country not in COUNTRIES:
            country = None  # never invent a market from stored junk
        key = (normalize_keyword(query), country)
        group = groups.get(key)
        if group is None:
            group = groups[key] = {
                "keyword_ar": query, "keyword_en": None,
                "country": country, "category_key": None,
                "subcategory_key": None, "city": None,
                "intent": "transactional",
                "evidence_class": "internal-search",
                "evidence_source": "", "evidence_date": None,
                "target_page": None, "status": "candidate",
                "dialect_of": None, "page_type": None, "dialect": None,
                "count": 0, "zero_count": 0, "hit_count": 0,
                "last_seen": None, "needs_mapping": True,
                "_best": -1,
            }
        count = _safe_count(doc.get("count"))
        group["count"] += count
        group["zero_count"] += _safe_count(doc.get("zero_count"))
        group["hit_count"] += _safe_count(doc.get("hit_count"))
        if count > group["_best"]:
            group["_best"] = count
            group["keyword_ar"] = query
        raw_seen = doc.get("last_seen")
        last_seen = raw_seen[:32] if isinstance(raw_seen, str) else ""
        if last_seen and (not group["last_seen"]
                          or last_seen > group["last_seen"]):
            group["last_seen"] = last_seen
    out = []
    for group in groups.values():
        if group["count"] < min_count:
            continue
        group.pop("_best")
        group["evidence_source"] = f"search_terms:count={group['count']}"
        group["evidence_date"] = (group["last_seen"] or "")[:10] or None
        out.append(group)
    out.sort(key=lambda r: -r["count"])
    return out


# ---------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------

def _match_route_pattern(path):
    """(pattern, params) for a concrete path, or (None, {})."""
    segments = [s for s in path.split("/") if s]
    for pattern in ROUTE_PATTERNS:
        pat_segments = [s for s in pattern.split("/") if s]
        if len(pat_segments) != len(segments):
            continue
        params = {}
        for pat, seg in zip(pat_segments, segments):
            if pat.startswith("{") and pat.endswith("}"):
                params[pat[1:-1]] = seg
            elif pat != seg:
                break
        else:
            return pattern, params
    return None, {}


_CITY_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_CITY_IDS_CACHE = {}


def verified_city_ids(country):
    """Active adm2 location node ids for a country (seed + overlay).

    City slugs in keyword targets must be verified node ids, never
    invented. Prefix is not proof of country: 76 EG adm2 ids carry a
    governorate prefix instead of 'eg-' (suz-sue, shr-10r), so the
    registry checks membership in the country's own node set.
    """
    country = str(country or "").upper()
    if country not in _CITY_IDS_CACHE:
        ids = set()
        try:
            # Seed/overlay may be split into parts; merge via the loader.
            from locations_core import load_overlay, load_seed_file_nodes
            nodes = load_seed_file_nodes(country)
            overlay = load_overlay(country) or {}
            nodes = nodes + list(overlay.get("add") or [])
            deactivated = set(overlay.get("deactivate") or [])
            updates = overlay.get("update") or {}
            for node in nodes:
                node_id = node.get("id") or node.get("_id")
                if not node_id or node.get("level") != "adm2":
                    continue
                if node.get("active") is False or node_id in deactivated:
                    continue
                if (updates.get(node_id) or {}).get("active") is False:
                    continue
                ids.add(str(node_id))
        except (OSError, ValueError):
            return set()  # never cache a load failure as "no cities"
        _CITY_IDS_CACHE[country] = ids
    return _CITY_IDS_CACHE[country]


def _validate_target(row, where, problems):
    target = row.get("target_page")
    if row.get("status") == "excluded":
        if target:
            problems.append(
                f"{where}: excluded (do-not-target) row must have "
                "target_page=None")
        return
    if not target or not isinstance(target, str):
        problems.append(f"{where}: target_page is required")
        return
    parts = urlsplit(target)
    if parts.fragment:
        problems.append(f"{where}: target_page {target!r} has a fragment")
    if parts.scheme or parts.netloc:
        problems.append(
            f"{where}: target_page {target!r} must be a site-relative path")
    if parts.path != "/" and parts.path.endswith("/"):
        problems.append(
            f"{where}: target_page {target!r} is not canonical "
            "(trailing slash)")
    pattern, params = _match_route_pattern(parts.path)
    if pattern is None:
        problems.append(
            f"{where}: target_page {target!r} matches no route pattern "
            f"{ROUTE_PATTERNS}")
        return
    raw_query = parse_qs(parts.query)
    dupes = sorted(k for k, v in raw_query.items() if len(v) > 1)
    if dupes:
        problems.append(
            f"{where}: target_page {target!r} repeats query keys {dupes}")
    query = {k: v[0] for k, v in raw_query.items()}
    unknown_params = sorted(set(query) - {"country_code", "sub"})
    if unknown_params:
        problems.append(
            f"{where}: target_page {target!r} has unknown query "
            f"params {unknown_params}")
    # Country isolation on every target: category/model/jobs routes
    # pin country_code; city routes pin it via a verified adm2 node
    # id belonging to the row's country (prefix alone is not proof).
    if "city_id" in params:
        if "country_code" in query:
            # Canonical city URLs carry no query: the node pins the
            # country. A ?country_code= twin is a duplicate target.
            problems.append(
                f"{where}: city target must not carry country_code "
                f"(canonical city URL has no query)")
        if not _CITY_SLUG_RE.match(params["city_id"]):
            problems.append(
                f"{where}: city slug {params['city_id']!r} is not a "
                "location node_id")
        elif params["city_id"] not in verified_city_ids(row.get("country")):
            problems.append(
                f"{where}: city {params['city_id']!r} is not a verified "
                f"adm2 node in {row.get('country')} (country isolation)")
    elif query.get("country_code") != row.get("country"):
        problems.append(
            f"{where}: target_page must carry "
            f"country_code={row.get('country')} (country isolation)")
    category_key = row.get("category_key")
    if "category_key" in params:
        if params["category_key"] not in tx.CATEGORY_KEYS \
                or params["category_key"] == "all":
            problems.append(
                f"{where}: target category {params['category_key']!r} "
                "is not a taxonomy main")
        elif category_key and params["category_key"] != category_key:
            problems.append(
                f"{where}: target category {params['category_key']!r} "
                f"!= category_key {category_key!r}")
    if pattern == "/category/{category_key}":
        sub_param = query.get("sub")
        if row.get("subcategory_key") and sub_param != row["subcategory_key"]:
            problems.append(
                f"{where}: target_page sub={sub_param!r} != "
                f"subcategory_key {row['subcategory_key']!r}")
        if sub_param and not row.get("subcategory_key"):
            problems.append(
                f"{where}: target_page sub={sub_param!r} but "
                "subcategory_key is not declared")
        if sub_param and tx.subcategory_owner(sub_param) != category_key:
            problems.append(
                f"{where}: target sub {sub_param!r} does not belong to "
                f"category {category_key!r}")
    elif "sub" in query:
        problems.append(
            f"{where}: sub param only allowed on category targets")
    page_type = row.get("page_type")
    allowed_patterns = PAGE_TYPE_PATTERNS.get(page_type)
    if allowed_patterns and pattern not in allowed_patterns:
        problems.append(
            f"{where}: page_type {page_type!r} must target "
            f"{allowed_patterns}, not {pattern!r}")
    if "make_slug" in params:
        model_category = params.get("category_key")
        if model_category not in _seo.MODEL_CATEGORIES:
            model_category = None
        if model_category != category_key:
            problems.append(
                f"{where}: model landing category {model_category!r} "
                f"!= category_key {category_key!r}")
        else:
            resolved = _seo.resolve_model(
                model_category, params["make_slug"], params["model_slug"])
            if not resolved:
                problems.append(
                    f"{where}: make/model "
                    f"{params['make_slug']}/{params['model_slug']} is not "
                    f"in the {model_category} catalog")
            elif (params["make_slug"] != _seo.catalog_slug(resolved[0])
                    or params["model_slug"]
                    != _seo.catalog_slug(resolved[1])):
                # Case variants 301 to the canonical slug; a keyword
                # target must name the canonical URL itself.
                problems.append(
                    f"{where}: make/model slugs "
                    f"{params['make_slug']}/{params['model_slug']} are "
                    f"not canonical (expected "
                    f"{_seo.catalog_slug(resolved[0])}/"
                    f"{_seo.catalog_slug(resolved[1])})")
    if "sector_key" in params:
        if category_key != "jobs":
            problems.append(
                f"{where}: jobs sector target but category_key "
                f"{category_key!r} != 'jobs'")
        if params["sector_key"] not in dict(_seo.job_sectors()):
            problems.append(
                f"{where}: sector {params['sector_key']!r} is not a "
                "jobs subcategory (sector)")
        elif row.get("subcategory_key") \
                and params["sector_key"] != row["subcategory_key"]:
            problems.append(
                f"{where}: target sector {params['sector_key']!r} != "
                f"subcategory_key {row['subcategory_key']!r}")
    if "city_id" in params:
        if not row.get("city"):
            problems.append(f"{where}: city target requires city field")
        elif params["city_id"] != row["city"]:
            problems.append(
                f"{where}: target city {params['city_id']!r} != "
                f"city {row['city']!r}")
    elif row.get("city") and row.get("page_type") not in PLANNED_PAGE_TYPES:
        # A planned page records its city (Arabic name) while
        # target_page is still the owning country hub; a row whose
        # page type already exists naming a city must target that
        # city's route.
        problems.append(
            f"{where}: city={row['city']!r} but target {target!r} "
            "is not a city route")


def _validate_row(row, where, problems):
    if not isinstance(row, dict):
        problems.append(f"{where}: row is not an object")
        return
    unknown = sorted(set(row) - set(ROW_FIELDS))
    if unknown:
        problems.append(f"{where}: unknown fields {unknown}")
    if not isinstance(row.get("keyword_ar"), str) \
            or not row["keyword_ar"].strip():
        problems.append(f"{where}: keyword_ar is required")
    if row.get("country") not in COUNTRIES:
        problems.append(
            f"{where}: country {row.get('country')!r} not in {COUNTRIES}")
    category_key = row.get("category_key")
    if category_key not in tx.CATEGORY_KEYS or category_key == "all":
        problems.append(
            f"{where}: category_key {category_key!r} is not a taxonomy main")
    subcategory_key = row.get("subcategory_key")
    if subcategory_key:
        if tx.subcategory_owner(subcategory_key) != category_key:
            problems.append(
                f"{where}: subcategory_key {subcategory_key!r} does not "
                f"belong to category {category_key!r}")
        elif row.get("country") in COUNTRIES:
            cat = tx.get_category(category_key)
            sub = next(s for s in cat["subcategories"]
                       if s["key"] == subcategory_key)
            if not tx.node_visible_in_country(sub, row["country"]):
                problems.append(
                    f"{where}: subcategory {subcategory_key!r} is not "
                    f"visible in {row['country']}")
    if row.get("intent") not in INTENTS:
        problems.append(f"{where}: intent {row.get('intent')!r} not in {INTENTS}")
    if row.get("status") not in STATUSES:
        problems.append(f"{where}: status {row.get('status')!r} not in {STATUSES}")
    evidence_class = row.get("evidence_class")
    if evidence_class not in EVIDENCE_CLASSES:
        problems.append(
            f"{where}: evidence_class {evidence_class!r} not in {EVIDENCE_CLASSES}")
    page_type = row.get("page_type")
    if page_type is not None and page_type not in PAGE_TYPES:
        problems.append(
            f"{where}: page_type {page_type!r} not in {PAGE_TYPES}")
    if row.get("status") == "excluded" \
            and page_type not in (None, "none-do-not-target"):
        problems.append(
            f"{where}: excluded row page_type must be "
            "none-do-not-target")
    if page_type == "none-do-not-target" \
            and row.get("status") != "excluded":
        problems.append(
            f"{where}: page_type none-do-not-target requires "
            "status=excluded")
    evidence_date = row.get("evidence_date")
    if evidence_date is not None:
        try:
            if not isinstance(evidence_date, str):
                raise ValueError
            parsed = date.fromisoformat(evidence_date)
            if evidence_date != parsed.isoformat():
                raise ValueError
            if parsed > date.today():
                problems.append(
                    f"{where}: evidence_date {evidence_date!r} is in "
                    "the future")
        except ValueError:
            problems.append(
                f"{where}: evidence_date {evidence_date!r} is not ISO YYYY-MM-DD")
    if row.get("status") in ("approved", "published"):
        # The honesty gate: no evidence, no approval/publication.
        if evidence_class not in PUBLISHABLE_EVIDENCE:
            problems.append(
                f"{where}: {row['status']} row has evidence_class "
                f"{evidence_class!r}; generated-pending is not publishable")
        if not isinstance(row.get("evidence_source"), str) \
                or not row["evidence_source"].strip():
            problems.append(
                f"{where}: {row['status']} row missing evidence_source")
        if not evidence_date:
            problems.append(
                f"{where}: {row['status']} row missing evidence_date")
        if page_type in PLANNED_PAGE_TYPES:
            problems.append(
                f"{where}: {row['status']} row has planned page_type "
                f"{page_type!r} with no verified route yet; "
                "keep candidate until the page exists")
        normalized = normalize_keyword(row.get("keyword_ar"))
        brand = [t for t in COMPETITOR_BRAND_TERMS
                 if normalize_keyword(t) in normalized]
        if brand:
            problems.append(
                f"{where}: {row['status']} keyword contains "
                f"competitor-brand term(s) {brand}; mark excluded "
                "(do-not-target) and target the de-branded phrase")
    _validate_target(row, where, problems)


def validate_registry(rows, strict_candidates=False):
    """Return (problems, warnings) for a list of registry rows.

    Problems fail the checker; warnings are candidate-level
    cannibalization awaiting evidence-phase resolution (promoted to
    problems with ``strict_candidates=True``).
    """
    problems, warnings = [], []
    if not isinstance(rows, (list, tuple)):
        return ["registry rows is not a list"], []
    rows = list(rows)

    for i, row in enumerate(rows):
        label = (row.get("keyword_ar") if isinstance(row, dict) else None)
        _validate_row(row, f"row {i} ({label!r})", problems)

    # Exact duplicates are registry corruption, whatever the status.
    seen = {}
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        key = (normalize_keyword(row.get("keyword_ar")),
               row.get("country") if isinstance(row.get("country"), str) else None,
               row.get("intent") if isinstance(row.get("intent"), str) else None,
               row.get("target_page") if isinstance(row.get("target_page"), str) else None)
        if key in seen:
            problems.append(
                f"row {i} ({row.get('keyword_ar')!r}): exact duplicate "
                f"of row {seen[key]} (same keyword/country/intent/target)")
        else:
            seen[key] = i

    # Cannibalization: one normalized keyword+country+intent, >1 target.
    by_keyword = {}
    for row in rows:
        if not isinstance(row, dict) or not row.get("target_page"):
            continue
        key = (normalize_keyword(row.get("keyword_ar")),
               row.get("country") if isinstance(row.get("country"), str) else None,
               row.get("intent") if isinstance(row.get("intent"), str) else None)
        by_keyword.setdefault(key, []).append(row)
    for (keyword, country, intent), group in sorted(by_keyword.items()):
        targets = sorted({r["target_page"] for r in group})
        if len(targets) < 2:
            continue
        enforced = [r for r in group
                    if r.get("status") in ("approved", "published")]
        message = (f"cannibalization: {keyword!r} ({country}, {intent}) "
                   f"maps to {len(targets)} target pages {targets}")
        if enforced:
            # An approved/published owner plus ANY rival mapping
            # (candidate included) is a conflict to resolve, not a
            # warning: the rival is exactly how a second page gets
            # built for the same keyword. Generated seeds claiming
            # the keyword are superseded at load time, so this does
            # not fire on seed-vs-evidence merges.
            problems.append(message + " [approved/published conflict]")
        elif strict_candidates:
            problems.append(message + " [strict candidates]")
        else:
            warnings.append(message + " [candidate resolution queue]")
    excluded_keys = {
        (normalize_keyword(r.get("keyword_ar")),
         r.get("country") if isinstance(r.get("country"), str) else None,
         r.get("intent") if isinstance(r.get("intent"), str) else None)
        for r in rows if isinstance(r, dict)
        and r.get("status") == "excluded"}
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = (normalize_keyword(row.get("keyword_ar")),
               row.get("country") if isinstance(row.get("country"), str) else None,
               row.get("intent") if isinstance(row.get("intent"), str) else None)
        if row.get("status") in ("approved", "published") \
                and key in excluded_keys:
            problems.append(
                f"contradiction: {row.get('keyword_ar')!r} "
                f"({row.get('country')}, {row.get('intent')}) is both "
                "excluded (do-not-target) and "
                f"{row['status']}")
    return problems, warnings


def registry_summary(rows):
    """Counts for reports/CLI census."""
    if not isinstance(rows, (list, tuple)):
        rows = []

    def count(field):
        out = {}
        for row in rows:
            if isinstance(row, dict):
                value = row.get(field)
                if not isinstance(value, (str, int)) \
                        or isinstance(value, bool):
                    value = None  # unhashable stored junk, not a bucket
                out[value] = out.get(value, 0) + 1
        return dict(sorted(out.items(), key=lambda kv: str(kv[0])))

    return {
        "rows": len(rows),
        "by_status": count("status"),
        "by_country": count("country"),
        "by_evidence_class": count("evidence_class"),
        "by_cluster": count("category_key"),
        "by_page_type": count("page_type"),
        "dialect_rows": sum(1 for r in rows
                            if isinstance(r, dict) and r.get("dialect_of")),
    }
