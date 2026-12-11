"""
Lightweight Elasticsearch-like search for listings, on top of MongoDB.

Why not real Elasticsearch?
- Requires a separate cluster (RAM + cost) and sync pipeline.
- For < ~500K active listings the approach below feels identical to ES users:
  fast prefix/keyword matching + Arabic normalization + typo tolerance via RapidFuzz.

Public API:
- normalize_arabic(text) -> str
- build_search_blob(listing_doc) -> str   (call on insert/update; stored as `search_blob`)
- search_listings(db, q, base_filter, sort, limit, skip) -> (items, total, fuzzy_used)
- suggest(db, q, country_code, limit) -> List[str]
"""
from __future__ import annotations
import re
from typing import Optional, List, Tuple
from rapidfuzz import process as _rf_process, fuzz as _rf_fuzz
from datetime import datetime, timezone

from bson import Regex

from country_policy import country_code_or_default


# Public listing visibility policy. Legacy records may not have a moderation
# field, so missing/None is treated as approved; explicit pending/rejected
# records remain hidden. Demo/test records are never part of public discovery.
_PUBLIC_TEST_TITLE_RE = r"^(?:TEST(?:[_\s-]|$)|TEST_SEARCH(?:[_\s-]|$)|TEST_INDEX(?:[_\s-]|$))"


def public_listing_filter(extra: Optional[dict] = None) -> dict:
    """Return a Mongo filter for listings eligible for public discovery.

    This is deliberately shared by feeds, text search, autocomplete, and
    related listings so one endpoint cannot re-expose records hidden by another.
    """
    clauses = [
        {"status": "active"},
        # Phase 5 (5B) strict expiry: past-expires_at listings leave
        # discovery immediately, even before the worker flips status.
        # Legacy rows without expires_at stay until backfilled.
        {"$or": [
            {"expires_at": {"$exists": False}},
            {"expires_at": None},
            {"expires_at": {"$gt": datetime.now(timezone.utc).isoformat()}},
        ]},
        # Ended auctions (canonical auction_end_at backfilled from
        # legacy fields) leave discovery at close, like expiry: a
        # landing capsule/sitemap must never count a closed auction
        # as live inventory.
        {"$or": [
            {"auction_end_at": {"$exists": False}},
            {"auction_end_at": None},
            {"auction_end_at": {"$gt": datetime.now(timezone.utc).isoformat()}},
        ]},
        {"$or": [
            {"moderation": "approved"},
            {"moderation": {"$exists": False}},
            {"moderation": None},
        ]},
        {"is_demo": {"$ne": True}},
        # Banned sellers leave public discovery/SEO entirely. The flag
        # is denormalized onto listings at ban/unban time (and backfilled
        # at startup for pre-existing bans); legacy rows without it are
        # not banned, so missing/None passes like moderation above.
        {"seller_banned": {"$ne": True}},
        # bson Regex form: {"$not": {"$regex": ..., "$options": ...}} is
        # rejected by mongomock and is the less canonical spelling.
        {"title": {"$not": Regex(_PUBLIC_TEST_TITLE_RE, "i")}},
    ]
    if extra:
        clauses.append(extra)
    return {"$and": clauses}


def public_listing_filter_for_country(country_code: Optional[str] = None, extra: Optional[dict] = None) -> dict:
    """Return the public policy plus an exact country boundary.

    Public discovery is never global: missing/invalid client selection falls
    back to Saudi Arabia, matching the product default. A caller may still
    explicitly request another ISO-2 country, in which case Mongo returns only
    records whose stored country_code is exactly that value.
    """
    cc = country_code_or_default(country_code)
    merged = dict(extra or {})
    merged["country_code"] = cc
    return public_listing_filter(merged)


# ---------- Arabic normalization ----------

_TASHKEEL_RE = re.compile(r"[\u064B-\u0652\u0670\u0640]")  # diacritics + tatweel
_NON_WORD_RE = re.compile(r"[^\w\u0600-\u06FF]+", re.UNICODE)
# Arabic-Indic & Persian digits → ASCII
_DIGIT_MAP = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
# Letter normalization
_LETTER_MAP = str.maketrans({
    "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا",
    "ى": "ي", "ئ": "ي",
    "ؤ": "و",
    "ة": "ه",
    "ﻻ": "لا", "ﻷ": "لا", "ﻹ": "لا", "ﻵ": "لا",
})


def normalize_arabic(text: Optional[str]) -> str:
    """Lowercase + strip tashkeel + unify alef/ya/ta-marboutah variants + Arabic→ASCII digits."""
    if not text:
        return ""
    s = str(text)
    s = _TASHKEEL_RE.sub("", s)
    s = s.translate(_DIGIT_MAP)
    s = s.translate(_LETTER_MAP)
    s = s.lower().strip()
    # collapse whitespace
    s = re.sub(r"\s+", " ", s)
    return s


def tokenize(text: str) -> List[str]:
    if not text:
        return []
    return [t for t in _NON_WORD_RE.split(normalize_arabic(text)) if len(t) >= 2]


# ---------- Listing → searchable blob ----------

def build_search_blob(listing: dict) -> str:
    """Concatenate searchable fields after normalization. Store on the listing as `search_blob`.

    Dialect synonyms (spec §3.3): all Arabic label variants + synonyms of
    the listing's category/subcategory/chosen options are injected, so
    دباب finds an Egyptian موتوسيكل listing and vice versa. This never
    widens the country scope — base filters still pin country_code.
    """
    fields = [
        listing.get("title", ""),
        listing.get("description", ""),
        listing.get("category", ""),
        listing.get("subcategory", ""),
        listing.get("city", ""),
        listing.get("district", ""),
        listing.get("region", ""),
    ]
    # Canonical location path names (region/city/district, ar+en) so a
    # listing is findable by any level name regardless of snapshot form.
    for node in listing.get("location_path") or []:
        if isinstance(node, dict):
            fields.extend([node.get("name_ar", ""), node.get("name_en", "")])
    # Final sweep A mode terms (dialect-neutral + common synonyms):
    # barter want/have text is public listing content; rental and
    # short-video are findable by their plain names in both
    # dialect families. Reservation/vacation internals never index.
    mode = str(listing.get("listing_mode") or "standard").lower()
    if mode == "barter":
        barter = listing.get("barter") or {}
        fields.extend(["مقايضة", "بدل", "تبادل", "barter", "swap",
                       barter.get("want_text", ""),
                       barter.get("have_text", ""),
                       barter.get("want_category", "")])
    elif mode == "rental":
        fields.extend(["إيجار", "ايجار", "تأجير", "بال اليوم",
                       "rental", "rent per day"])
    if isinstance(listing.get("short_video"), dict) and \
            listing["short_video"].get("enabled"):
        fields.extend(["فيديو قصير", "short video", "ريلز"])
    cf = listing.get("custom_fields") or {}
    if isinstance(cf, dict):
        # reserve_price is secret and vin/imei are masked identifiers:
        # indexing any of them made the value both
        # searchable (q=<reserve> oracle) and visible wherever the
        # stored blob rides along in a public payload (detail/active
        # auctions) — caught by tools/smoke_local.py 2026-12-11.
        fields.extend(str(v) for k, v in cf.items()
                      if v is not None and k not in (
                          "reserve_price", "vin", "imei"))
    try:
        import taxonomy as _tx
        fields.extend(_tx.search_synonym_terms(
            listing.get("category"), listing.get("subcategory"), cf))
    except Exception:
        pass  # synonyms are an enhancement; never break listing writes
    return normalize_arabic(" ".join(str(f) for f in fields if f))


_SYNONYM_GROUPS = None


def expand_query_token(token: str) -> List[str]:
    """Dialect equivalents of one normalized query token (incl. itself).

    Covers listings indexed before synonym injection: a دباب query also
    matches blobs containing موتوسيكل/سيكل/دراجة نارية.
    """
    global _SYNONYM_GROUPS
    if _SYNONYM_GROUPS is None:
        try:
            import taxonomy as _tx
            _SYNONYM_GROUPS = _tx.synonym_groups()
        except Exception:
            _SYNONYM_GROUPS = {}
    # Full equivalent phrases (regex-matched against the blob); splitting
    # them would leak generic modifiers (صغير) into every expansion.
    terms = {token} | set(_SYNONYM_GROUPS.get(token, ()))
    return sorted(t for t in terms if len(t) >= 2)


# ---------- Mongo-side fast search ----------

def _regex_for_token(tok: str) -> dict:
    # Word-boundary-ish: match anywhere but escape regex chars
    return {"search_blob": {"$regex": re.escape(tok), "$options": "i"}}


async def _exact_search(db, base_filter: dict, tokens: List[str], sort, skip: int, limit: int):
    if not tokens:
        return [], 0
    clauses = []
    for t in tokens:
        equivalents = expand_query_token(t)
        if len(equivalents) == 1:
            clauses.append(_regex_for_token(t))
        else:
            clauses.append({"$or": [_regex_for_token(e) for e in equivalents]})
    # Merge, never overwrite: base_filter["$and"] carries the country
    # boundary + public-visibility policy. Replacing it leaked listings
    # across countries in text search (caught by tools/smoke_local.py).
    query = {**base_filter, "$and": list(base_filter.get("$and") or []) + clauses}
    total = await db.listings.count_documents(query)
    items = await db.listings.find(query, {"_id": 0}).sort(sort).skip(skip).limit(limit).to_list(length=limit)
    return items, total


async def _fuzzy_fallback(
    db,
    base_filter: dict,
    q_norm: str,
    sort,
    limit: int,
    candidate_pool: int = 4000,
    min_score: int = 75,
):
    """RapidFuzz over recent listings — kicks in only when exact/regex search returns nothing."""
    cursor = db.listings.find(base_filter, {"_id": 0}).sort(sort).limit(candidate_pool)
    candidates = await cursor.to_list(length=candidate_pool)
    if not candidates:
        return [], 0
    # For each candidate, find the best matching word/phrase against the query.
    # Short queries (e.g., "نوفه" with one letter typo) need per-word scoring,
    # not whole-document scoring (which dilutes the score).
    q_tokens = [t for t in q_norm.split() if t]
    scored = []
    for c in candidates:
        title_n = normalize_arabic(c.get("title", ""))
        blob = c.get("search_blob") or normalize_arabic(
            f"{title_n} {c.get('category','')} {c.get('city','')}"
        )
        # Score 1: WRatio on title (rewards full-string similarity)
        s_title = _rf_fuzz.WRatio(q_norm, title_n) if title_n else 0
        # Score 2: best partial_ratio of any query token vs any blob word (rewards 1-letter typos)
        words = [w for w in blob.split() if len(w) >= 2]
        s_word = 0
        if words and q_tokens:
            for qt in q_tokens:
                best = max((_rf_fuzz.partial_ratio(qt, w) for w in words), default=0)
                if best > s_word:
                    s_word = best
        score = max(s_title, s_word)
        if score >= min_score:
            scored.append((score, c))
    scored.sort(key=lambda x: x[0], reverse=True)
    items = [c for _, c in scored[:limit]]
    return items, len(items)


async def search_listings(
    db,
    q: str,
    base_filter: dict,
    sort,
    limit: int = 30,
    skip: int = 0,
) -> Tuple[list, int, bool]:
    """
    Returns: (items, total, fuzzy_used)
    - Tries exact/normalized regex first (fast, uses index).
    - Falls back to RapidFuzz if zero results (typo tolerance).
    """
    q_norm = normalize_arabic(q)
    tokens = [t for t in q_norm.split() if len(t) >= 2]
    items, total = await _exact_search(db, base_filter, tokens, sort, skip, limit)
    if items:
        return items, total, False
    # Single-token: maybe partial prefix is enough — expand with looser regex
    if len(tokens) == 1:
        loose = {**base_filter, "search_blob": {"$regex": re.escape(tokens[0]), "$options": "i"}}
        total2 = await db.listings.count_documents(loose)
        if total2:
            items2 = await db.listings.find(loose, {"_id": 0}).sort(sort).skip(skip).limit(limit).to_list(length=limit)
            return items2, total2, False
    # Fuzzy fallback for typos
    fuzzy_items, fuzzy_total = await _fuzzy_fallback(db, base_filter, q_norm, sort, limit)
    return fuzzy_items, fuzzy_total, bool(fuzzy_items)


# ---------- Autocomplete ----------

async def suggest(db, q: str, country_code: Optional[str], limit: int = 8) -> List[str]:
    q_norm = normalize_arabic(q)
    if len(q_norm) < 1:
        return []
    extra = {"search_blob": {"$regex": re.escape(q_norm), "$options": "i"}}
    # Suggestions are a public discovery surface, never a global corpus.
    # Missing/unsupported country selection follows the marketplace SA default.
    base = public_listing_filter_for_country(country_code, extra)
    cursor = db.listings.find(base, {"_id": 0, "title": 1}).sort([("created_at", -1)]).limit(limit * 4)
    seen = set()
    out: List[str] = []
    async for doc in cursor:
        t = (doc.get("title") or "").strip()
        key = normalize_arabic(t)
        if not t or key in seen:
            continue
        seen.add(key)
        out.append(t)
        if len(out) >= limit:
            break
    return out
