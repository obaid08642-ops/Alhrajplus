"""
Lightweight Elasticsearch-like search for listings, on top of MongoDB.

Why not real Elasticsearch?
- Requires a separate cluster (RAM + cost) and sync pipeline.
- For < ~500K active listings the approach below feels identical to ES users:
  fast prefix/keyword matching + Arabic normalization + typo tolerance via RapidFuzz.

Public API:
- normalize_arabic(text) -> str
- build_search_blob(listing_doc) -> str   (call on insert/update; stored as `search_blob`)
- build_search_index(listing_doc) -> {search_blob, search_tokens, search_prefixes}
  Normalized token + prefix arrays stored ON the listing (multikey-indexed
  with country_code), so hot-path search/autocomplete are indexed equality
  lookups, not unanchored regex scans over search_blob. The blob is kept
  for the documented legacy fallback (rows not yet backfilled) and fuzzy.
- search_listings(db, q, base_filter, sort, limit, skip) -> (items, total, fuzzy_used)
  (offset compat; total is capped-approximate above APPROX_COUNT_CAP)
- search_listings_page(db, q, base_filter, sort, limit, cursor) -> dict
  keyset/cursor paging for newest/oldest sorts + approximate total
- suggest(db, q, country_code, limit) -> List[str]
- rank_similar(base, candidates, limit) / fetch_similar(db, base, ...)
"""
from __future__ import annotations
import base64
import json
import math
import re
from typing import Optional, List, Tuple
from rapidfuzz import process as _rf_process, fuzz as _rf_fuzz
from datetime import datetime, timezone

from bson import Regex

from country_policy import country_code_or_default, supported_country_codes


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
        barter = listing.get("barter")
        barter = barter if isinstance(barter, dict) else {}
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



# ---------- Token / prefix index fields ----------

MAX_SEARCH_TOKENS = 160
MAX_SEARCH_PREFIXES = 900
_MAX_PREFIX_LEN = 16


def build_search_index(listing: dict, blob: Optional[str] = None) -> dict:
    """Index fields for one listing: normalized tokens + their prefixes.

    Tokens come from the search blob, so dialect synonyms injected by
    build_search_blob are indexed too (دباب finds موتوسيكل listings).
    Prefixes (length >= 1; autocomplete itself requires 2 typed chars,
    so a 1-char last token only narrows a longer query) power
    autocomplete-as-you-type and partial
    token search ("مرس" -> مرسيدس) as indexed equality on
    (country_code, search_prefixes). Caps bound document size; title
    tokens come first in the blob, so truncation drops description tail.
    """
    if blob is None:
        blob = build_search_blob(listing)
    tokens: List[str] = []
    seen = set()
    for tok in tokenize(blob):
        if tok not in seen:
            seen.add(tok)
            tokens.append(tok)
            if len(tokens) >= MAX_SEARCH_TOKENS:
                break
    prefixes: List[str] = []
    pseen = set()
    # Raw taxonomy keys stay exact-searchable tokens but get no
    # prefixes: otherwise typing "مرسيدس C" matches every car via the
    # "cars" category key instead of narrowing to the C200.
    no_prefix = {normalize_arabic(str(listing.get(k) or ""))
                 for k in ("category", "subcategory")}
    for tok in tokens:
        if tok in no_prefix:
            continue
        for end in range(1, min(len(tok), _MAX_PREFIX_LEN) + 1):
            pref = tok[:end]
            if pref not in pseen:
                pseen.add(pref)
                prefixes.append(pref)
                if len(prefixes) >= MAX_SEARCH_PREFIXES:
                    break
        if len(prefixes) >= MAX_SEARCH_PREFIXES:
            break
    return {"search_blob": blob, "search_tokens": tokens,
            "search_prefixes": prefixes}


def apply_search_index(doc: dict) -> dict:
    """Stamp blob+tokens+prefixes onto a listing doc being written."""
    doc.update(build_search_index(doc))
    return doc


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

async def _cursor_to_list(cursor, length: int) -> list:
    """Motor cursors have to_list; lightweight fakes may only be
    async-iterable (existing unit-test probes). Support both."""
    to_list = getattr(cursor, "to_list", None)
    if to_list is not None:
        return await to_list(length=length)
    out = []
    async for doc in cursor:
        out.append(doc)
        if len(out) >= length:
            break
    return out



def _regex_for_token(tok: str) -> dict:
    # Legacy fallback only (rows written before the token index / not yet
    # backfilled by reindex_search_blob.py --apply). Unanchored regex
    # cannot use an index; it must never be the hot path.
    return {"search_blob": {"$regex": re.escape(tok), "$options": "i"}}


def token_clause(tok: str) -> dict:
    """Indexed clause for one query token, dialect-expanded.

    A token matches when it equals an indexed token or is a prefix of
    one; a multi-word synonym equivalent matches when all its words are
    indexed tokens. All are multikey equality lookups.
    """
    options = []
    for eq in expand_query_token(tok):
        parts = [p for p in eq.split() if len(p) >= 2]
        if len(parts) == 1:
            options.append({"search_tokens": parts[0]})
            options.append({"search_prefixes": parts[0]})
        elif parts:
            options.append({"search_tokens": {"$all": parts}})
    if not options:
        return {"search_tokens": tok}
    return options[0] if len(options) == 1 else {"$or": options}


# ---------- Cursor (keyset) pagination + approximate count ----------
# POST90 audit 2أ-7: hot search paths used .skip() (O(skip) scan) and an
# exact count_documents on every request. Cursor mode is keyset paging
# on the same composite the non-q feed uses (is_boosted, created_at,
# id) — stable under inserts, O(log n) at any depth. Only sorts over
# those fields support a cursor; price/views sorts keep offset paging
# (their values can be missing/null, where BSON type ordering would
# silently skip rows) and simply never emit next_cursor.
# Totals are approximate above APPROX_COUNT_CAP: the count query itself
# is capped (limit=cap+1), so a 500k-match query costs like a 1k one.
# Below the cap the total is exact; callers surface total_approx.
APPROX_COUNT_CAP = 1000
_CURSOR_SORT_FIELDS = ("is_boosted", "created_at", "id")


def _sort_pairs(sort) -> list:
    if isinstance(sort, str):
        return [(sort, 1)]
    pairs = []
    for entry in sort or []:
        if isinstance(entry, (list, tuple)) and len(entry) == 2:
            direction = entry[1]
            pairs.append((str(entry[0]), -1 if isinstance(direction, (int, float)) and not isinstance(direction, bool) and direction < 0 else 1))
    return pairs or [("created_at", -1), ("id", -1)]


def cursor_sort_supported(sort) -> bool:
    return all(field in _CURSOR_SORT_FIELDS
               for field, _ in _sort_pairs(sort))


def encode_search_cursor(item: dict, source: str = "indexed") -> str:
    """Opaque cursor: [is_boosted, created_at, id, source]. The first
    three match the feed cursor in server.py; source pins the page
    chain to the indexed or legacy-regex path so an exhausted indexed
    chain never leaks unindexed rows on a later page."""
    item = item if isinstance(item, dict) else {}
    # Earned-coins featuring ranks first (owner 2026-12-30); the
    # cursor carries the featured flag so keyset paging is exact.
    raw = json.dumps([bool(item.get("is_boosted")),
                      str(item.get("created_at") or ""),
                      str(item.get("id") or ""),
                      source if source == "legacy" else "indexed"]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_search_cursor(cursor) -> Optional[tuple]:
    """(boosted, created_at, id, source) or None for garbage cursors.
    A 3-element feed cursor decodes with source="indexed"."""
    if not cursor or not isinstance(cursor, str) or len(cursor) > 512:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}T[0-9:.+\-Z]+", cursor):
        # Legacy plain-ISO feed cursor: created_at-only keyset.
        return False, cursor, "", "legacy_iso"
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        val = json.loads(raw)
        if isinstance(val, list) and len(val) in (3, 4):
            source = val[3] if len(val) == 4 else "indexed"
            return (bool(val[0]), str(val[1]), str(val[2]),
                    "legacy" if source == "legacy" else "indexed")
    except Exception:
        pass
    return None


def cursor_clause(decoded: tuple, sort) -> dict:
    """Keyset $or clause: rows strictly after the cursor row in sort
    order. is_boosted equality is $ne-True for the unboosted side so
    legacy rows without the field are not dropped."""
    boosted, created_at, listing_id = decoded[:3]
    if len(decoded) > 3 and decoded[3] == "legacy_iso":
        direction = dict(_sort_pairs(sort)).get("created_at", -1)
        return {"created_at": {"$lt" if direction < 0 else "$gt":
                               created_at}}
    values = {"is_boosted": boosted, "created_at": created_at,
              "id": listing_id}
    pairs = _sort_pairs(sort)
    if "id" not in [f for f, _ in pairs]:
        pairs = pairs + [("id", pairs[-1][1])]
    branches = []
    for i, (field, direction) in enumerate(pairs):
        branch = {}
        for prev_field, _ in pairs[:i]:
            if prev_field == "is_boosted":
                branch[prev_field] = (True if values[prev_field]
                                      else {"$ne": True})
            else:
                branch[prev_field] = values[prev_field]
        op = "$lt" if direction < 0 else "$gt"
        if field == "is_boosted":
            # Boosted sorts first in both feed orders (direction -1):
            # after a boosted row come unboosted rows; after an
            # unboosted row there is no boosted tail.
            if direction < 0 and boosted:
                branch[field] = {"$ne": True}
            elif direction > 0 and not boosted:
                branch[field] = True
            else:
                continue
        else:
            branch[field] = {op: values[field]}
        branches.append(branch)
    return {"$or": branches} if branches else {}


async def _approx_count(db, query: dict, cap: int = APPROX_COUNT_CAP):
    """(total, total_approx): exact at/below cap, capped above it.
    The cap is pushed into Mongo (limit=cap+1) so the scan stops."""
    try:
        total = await db.listings.count_documents(query, limit=cap + 1)
    except TypeError:
        # Lightweight fakes without the limit kwarg.
        total = await db.listings.count_documents(query)
    if total > cap:
        return cap, True
    return int(total), False


async def _run_search(db, base_filter: dict, clauses: list, sort,
                      skip: int, fetch_limit: int,
                      count: bool = True):
    # Merge, never overwrite: base_filter["$and"] carries the country
    # boundary + public-visibility policy. Replacing it leaked listings
    # across countries in text search (caught by tools/smoke_local.py).
    query = {**base_filter,
             "$and": list(base_filter.get("$and") or []) + clauses}
    total, total_approx = (await _approx_count(db, query)
                           if count else (None, False))
    if count and not total:
        return [], 0, False
    cursor = db.listings.find(query, {"_id": 0}).sort(sort)
    if skip:
        cursor = cursor.skip(skip)
    items = await _cursor_to_list(cursor.limit(fetch_limit), fetch_limit)
    return items, total, total_approx


async def _indexed_search(db, base_filter: dict, tokens: List[str], sort,
                          skip: int, limit: int, count: bool = True):
    if not tokens:
        return [], 0, False
    return await _run_search(
        db, base_filter, [token_clause(t) for t in tokens], sort,
        skip, limit, count=count)


async def _legacy_regex_search(db, base_filter: dict, tokens: List[str],
                               sort, skip: int, limit: int,
                               count: bool = True):
    """Pre-index fallback: only when the indexed search found nothing.

    Covers listings whose search_tokens/search_prefixes were never
    written (backfill pending). Once reindex_search_blob.py --apply has
    run, this path is unreachable for real inventory; it also preserves
    mid-token substring matches the prefix index deliberately drops.
    """
    if not tokens:
        return [], 0, False
    clauses = []
    for t in tokens:
        equivalents = expand_query_token(t)
        if len(equivalents) == 1:
            clauses.append(_regex_for_token(t))
        else:
            clauses.append(
                {"$or": [_regex_for_token(e) for e in equivalents]})
    return await _run_search(db, base_filter, clauses, sort, skip,
                             limit, count=count)


async def search_listings_page(db, q: str, base_filter: dict, sort,
                               limit: int = 30, cursor: Optional[str] = None,
                               skip: int = 0) -> dict:
    """One search page: {items, total, total_approx, next_cursor, fuzzy}.

    cursor=None/"" = first page (approximate total included). A valid
    cursor pages by keyset and skips the count entirely (total=None,
    like the non-q feed). An undecodable cursor raises ValueError so
    the route can 422 instead of silently restarting at page 1.
    skip is the legacy offset path, used only without a cursor.
    """
    limit = max(1, min(int(limit or 30), 200))
    q_norm = normalize_arabic(q)
    tokens = [t for t in q_norm.split() if len(t) >= 2]
    decoded = decode_search_cursor(cursor) if cursor else None
    if cursor and decoded is None:
        raise ValueError("invalid cursor")
    use_cursor = decoded is not None and cursor_sort_supported(sort)
    if decoded is not None and not use_cursor:
        raise ValueError("cursor not supported for this sort")
    page_filter = base_filter
    if use_cursor:
        clause = cursor_clause(decoded, sort)
        page_filter = {**base_filter,
                       "$and": list(base_filter.get("$and") or [])
                       + [clause]}
    # Fetch one extra row: its existence is has_next, no count needed.
    fetch = limit + 1
    source = (decoded[3] if use_cursor and decoded[3] == "legacy"
              else "indexed")
    if source == "legacy":
        items, total, total_approx = await _legacy_regex_search(
            db, page_filter, tokens, sort, 0, fetch, count=False)
    else:
        items, total, total_approx = await _indexed_search(
            db, page_filter, tokens, sort, 0 if use_cursor else skip,
            fetch, count=not use_cursor)
        if not items and not total and (
                not use_cursor or decoded[3] == "legacy_iso"):
            # A plain-ISO legacy cursor is not a pinned chain, so it
            # may still fall through to unindexed rows.
            items, total, total_approx = await _legacy_regex_search(
                db, page_filter, tokens, sort,
                0 if use_cursor else skip, fetch,
                count=not use_cursor)
            if items:
                source = "legacy"
    if not items and not total and not use_cursor:
        fuzzy_items, fuzzy_total = await _fuzzy_fallback(
            db, base_filter, q_norm, sort, limit)
        return {"items": fuzzy_items, "total": fuzzy_total,
                "total_approx": False, "next_cursor": None,
                "fuzzy": bool(fuzzy_items)}
    has_next = len(items) > limit
    items = items[:limit]
    next_cursor = (encode_search_cursor(items[-1], source)
                   if has_next and items
                   and cursor_sort_supported(sort) else None)
    return {"items": items, "total": total,
            "total_approx": total_approx,
            "next_cursor": next_cursor, "fuzzy": False}


async def search_listings(
    db,
    q: str,
    base_filter: dict,
    sort,
    limit: int = 30,
    skip: int = 0,
) -> Tuple[list, int, bool]:
    """Offset-compat wrapper: (items, total, fuzzy_used).

    total is exact at/below APPROX_COUNT_CAP and capped above it
    (search_listings_page exposes total_approx for the honest flag).
    """
    page = await search_listings_page(db, q, base_filter, sort,
                                      limit=limit, skip=skip)
    return page["items"], int(page["total"] or 0), page["fuzzy"]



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


# ---------- Autocomplete ----------

def _synonym_prefix_options(prefix: str) -> set:
    """Full equivalent tokens for dialect groups the typed prefix opens.

    Indexed blobs already contain injected synonyms, so the typed prefix
    usually matches directly; this covers legacy blobs (e.g. typing دبا
    still surfaces a موتوسيكل listing indexed before synonym injection).
    """
    global _SYNONYM_GROUPS
    if len(prefix) < 2:
        return {prefix}
    if _SYNONYM_GROUPS is None:
        expand_query_token(prefix)  # populates the cache
    options = {prefix}
    for term, equivalents in (_SYNONYM_GROUPS or {}).items():
        if term.startswith(prefix):
            for eq in equivalents:
                for tok in eq.split():
                    if len(tok) >= 2:
                        options.add(tok)
    return options


def _parse_ts(value) -> float:
    try:
        return datetime.fromisoformat(
            str(value).replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def _suggest_score(doc: dict, q_norm: str, last: str, now_ts: float) -> float:
    title_n = normalize_arabic(doc.get("title", ""))
    score = 0.0
    if title_n.startswith(q_norm):
        score += 100.0
    elif any(tok.startswith(last) for tok in title_n.split()):
        score += 50.0
    elif last in title_n:
        score += 20.0
    try:
        # Cap before log1p: a huge stored int (10**400) overflows the
        # float conversion, and int(inf) raises OverflowError — neither
        # may crash autocomplete ranking; degrade/cap instead.
        views = min(max(0, int(doc.get("views") or 0)), 1_000_000_000)
        score += math.log1p(views) * 5.0
    except (TypeError, ValueError, OverflowError):
        pass
    age_days = max(0.0, (now_ts - _parse_ts(doc.get("created_at"))) / 86400.0)
    score += max(0.0, 20.0 - age_days / 7.0)  # recency, decays over ~5 months
    return score


async def suggest(db, q: str, country_code: Optional[str], limit: int = 8) -> List[str]:
    """Autocomplete from 2 typed chars, narrowing as the user types.

    The last (incomplete) token matches indexed prefixes; earlier tokens
    must match whole/prefix tokens too. Country-isolated via the public
    filter. Ranked by title-prefix match, popularity (views + logged
    search-term counts) and recency. Returns suggestion strings (the
    long-standing wire contract).
    """
    q_norm = normalize_arabic(q)
    tokens = [t for t in q_norm.split() if t]
    if not tokens or len(q_norm.replace(" ", "")) < 2:
        return []
    last, prior = tokens[-1], tokens[:-1]
    clauses = [{"search_prefixes": {"$in": sorted(_synonym_prefix_options(last))}}]
    clauses.extend(token_clause(t) for t in prior if len(t) >= 2)
    base = public_listing_filter_for_country(country_code)
    base["$and"] = list(base.get("$and") or []) + clauses
    pool = max(limit * 12, 40)
    cursor = db.listings.find(
        base, {"_id": 0, "title": 1, "views": 1, "created_at": 1}
    ).sort([("views", -1), ("created_at", -1)]).limit(pool)
    docs = await _cursor_to_list(cursor, pool)
    if not docs:
        # Legacy rows without prefix fields: bounded regex fallback so
        # autocomplete never goes dark before the backfill runs.
        legacy = public_listing_filter_for_country(
            country_code,
            {"search_blob": {"$regex": re.escape(q_norm), "$options": "i"}})
        docs = await _cursor_to_list(db.listings.find(
            legacy, {"_id": 0, "title": 1, "views": 1, "created_at": 1}
        ).sort([("created_at", -1)]).limit(pool), pool)
    now_ts = datetime.now(timezone.utc).timestamp()
    ranked = sorted(
        docs, key=lambda d: _suggest_score(d, q_norm, last, now_ts),
        reverse=True)
    out: List[str] = []
    seen = set()
    for doc in ranked:
        title = (doc.get("title") or "").strip()
        key = normalize_arabic(title)
        if not title or key in seen:
            continue
        seen.add(key)
        out.append(title)
        if len(out) >= limit:
            break
    # Popular logged searches in THIS country that open with the typed
    # text join the tail (real demand beats a cold listing title).
    if len(out) < limit:
        try:
            cc = country_code_or_default(country_code)
            terms = await _cursor_to_list(db.search_terms.find(
                {"country_code": cc,
                 "q_lower": {"$gte": q_norm, "$lt": q_norm + "\ufffd"}},
                {"_id": 0, "q": 1, "count": 1},
            ).sort("count", -1).limit(limit), limit)
            for term in terms:
                text = str(term.get("q") or "").strip()
                key = normalize_arabic(text)
                if text and key not in seen:
                    seen.add(key)
                    out.append(text)
                    if len(out) >= limit:
                        break
        except Exception:
            pass  # popularity tail is an enhancement, never a failure
    return out


# ---------- Similar listings ----------

_MAKE_KEYS = ("brand", "make", "compatible_brand", "manufacturer")
_YEAR_KEYS = ("year", "model_year", "manufacture_year", "production_year")


def _custom_fields(listing: dict) -> dict:
    cf = listing.get("custom_fields")
    return cf if isinstance(cf, dict) else {}


def _field_value(listing: dict, keys) -> str:
    cf = _custom_fields(listing)
    for key in keys:
        value = cf.get(key, listing.get(key))
        if value not in (None, ""):
            return normalize_arabic(str(value))
    return ""


def _listing_year(listing: dict) -> Optional[int]:
    cf = _custom_fields(listing)
    for key in _YEAR_KEYS:
        value = cf.get(key, listing.get(key))
        try:
            year = int(str(value).strip()[:4])
        except (TypeError, ValueError):
            continue
        if 1900 <= year <= 2100:
            return year
    return None


def _geo_tier(base: dict, cand: dict) -> int:
    """0 district, 1 city, 2 region, 3 elsewhere in the same country."""
    for tier, id_key, name_key in (
            (0, "district_id", "district"),
            (1, "city_id", "city"),
            (2, "region_id", "region")):
        base_id, cand_id = base.get(id_key), cand.get(id_key)
        if base_id and cand_id:
            if str(base_id) == str(cand_id):
                return tier
            continue
        base_name = normalize_arabic(str(base.get(name_key) or ""))
        cand_name = normalize_arabic(str(cand.get(name_key) or ""))
        if base_name and base_name == cand_name:
            return tier
    return 3


def similar_match_tier(base: dict, cand: dict) -> Optional[int]:
    """Widening ladder; lower is closer. None = not similar at all.

    0 same model + same year · 1 same model, year ±1 · 2 same model,
    year ±2 · 3 same model, any/unknown year · 4 same make/brand, other
    model · 5 same subcategory · 6 same category · 7 title-token overlap
    (generic fallback for categories without make/model/year fields).
    """
    base_model = _field_value(base, ("model",))
    cand_model = _field_value(cand, ("model",))
    if base_model and cand_model and base_model == cand_model:
        base_year, cand_year = _listing_year(base), _listing_year(cand)
        if base_year and cand_year:
            diff = abs(base_year - cand_year)
            return diff if diff <= 2 else 3
        return 3
    base_make = _field_value(base, _MAKE_KEYS)
    if base_make and base_make == _field_value(cand, _MAKE_KEYS):
        return 4
    if base.get("subcategory") and \
            base.get("subcategory") == cand.get("subcategory"):
        return 5
    if base.get("category") and base.get("category") == cand.get("category"):
        return 6
    base_tokens = set(tokenize(base.get("title") or ""))
    if base_tokens & set(tokenize(cand.get("title") or "")):
        return 7
    return None


def rank_similar(base: dict, candidates: list, limit: int = 12,
                 exclude_ids=()) -> list:
    """Order candidates: match tier, then nearest area
    (district→city→region→country), then popularity/recency.

    Excludes self, excluded ids, other countries, banned sellers and
    non-active/non-approved rows even if a caller fetched loosely.
    """
    base = base if isinstance(base, dict) else {}
    if isinstance(limit, bool) or not isinstance(limit, int):
        limit = 12
    excluded = {str(x) for x in exclude_ids or ()}
    base_country = str(base.get("country_code") or "").upper()
    scored = []
    for cand in candidates or []:
        if not isinstance(cand, dict) or not cand.get("id"):
            continue
        if str(cand["id"]) == str(base.get("id")) or \
                str(cand["id"]) in excluded:
            continue
        if base_country and str(cand.get("country_code") or "").upper() \
                != base_country:
            continue
        if cand.get("seller_banned") is True or cand.get("is_demo") is True:
            continue
        if cand.get("status") not in (None, "active"):
            continue
        if cand.get("moderation") not in (None, "approved"):
            continue
        tier = similar_match_tier(base, cand)
        if tier is None:
            continue
        try:
            views = int(cand.get("views") or 0)
        except (TypeError, ValueError, OverflowError):
            # int(inf) on a legacy/imported row must not crash the rail.
            views = 0
        scored.append(((tier, _geo_tier(base, cand), -views,
                        -_parse_ts(cand.get("created_at"))), cand))
    scored.sort(key=lambda pair: pair[0])
    return [cand for _, cand in scored[:max(0, limit)]]


async def fetch_similar(db, base: dict, limit: int = 12,
                        exclude_ids=(), blocked_user_ids=()) -> list:
    """Tiered candidate fetch, widening only until the rail is full.

    Pools are country-scoped public listings fetched by indexed fields
    (custom_fields.model/brand, subcategory, category); ranking is the
    pure rank_similar ladder. Unknown-market base => no rail at all
    (total country isolation, never a mixed-country fallback).
    """
    country = str(base.get("country_code") or "").upper()
    if country not in supported_country_codes():
        return []
    excluded = [str(base.get("id"))] + [str(x) for x in exclude_ids or ()]
    extra: dict = {"id": {"$nin": excluded}}
    if blocked_user_ids:
        extra["user_id"] = {"$nin": list(blocked_user_ids)}
    projection = {"_id": 0, "search_blob": 0, "search_tokens": 0,
                  "search_prefixes": 0}
    cf = _custom_fields(base)
    pools = []
    model = cf.get("model", base.get("model"))
    if model not in (None, ""):
        pools.append({"$or": [
            {"custom_fields.model": model},
            {"search_tokens": {"$all": tokenize(str(model)) or [str(model)]}},
        ]})
    make = next((cf.get(k, base.get(k)) for k in _MAKE_KEYS
                 if cf.get(k, base.get(k)) not in (None, "")), None)
    if make is not None:
        pools.append({"$or": [
            {"custom_fields.brand": make}, {"custom_fields.make": make},
            {"custom_fields.compatible_brand": make},
        ]})
    if base.get("subcategory"):
        pools.append({"subcategory": base["subcategory"]})
    if base.get("category"):
        pools.append({"category": base["category"]})
    # Title-token pool last: generic categories still get a rail.
    title_tokens = tokenize(base.get("title") or "")[:6]
    if title_tokens:
        pools.append({"search_tokens": {"$in": title_tokens}})

    candidates: list = []
    seen_ids = set()
    for pool_filter in pools:
        query = public_listing_filter_for_country(
            country, {**extra, **pool_filter})
        rows = await _cursor_to_list(db.listings.find(
            query, projection).sort(
            [("created_at", -1)]).limit(200), 200)
        for row in rows:
            if row.get("id") not in seen_ids:
                seen_ids.add(row.get("id"))
                candidates.append(row)
        if len(rank_similar(base, candidates, limit, exclude_ids)) >= limit:
            break  # widening further cannot beat the tiers already full
    return rank_similar(base, candidates, limit, exclude_ids)
