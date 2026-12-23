"""Seller demand signal from zero-result searches (pure logic).

Gap this closes: POST /search/empty records only {term, country_code}
for dialect review, and GET /waitlist/demand answers only when a seller
asks. Repeated unmet demand in a category/city therefore never reaches
the sellers who could supply it. This module turns recorded zero-result
events into privacy-safe, digest-ready signals for category followers
(db.category_follows) via the existing periodic digest lane.

Privacy contract (same bar as novel3.demand_band):
- A signal is emitted only with >= MIN_DISTINCT distinct searchers.
  Below that, nothing is emitted at all -- not even a band -- so a
  seller can never infer that one specific person searched.
- Searchers are counted by opaque hash only (hash_searcher); raw user
  ids / contact data never enter or leave this module.
- Country is part of every grouping key: total country isolation.
- Direct classifieds only: a signal is information + a link to the
  normal publish flow. No payment, escrow, shipping or guarantee.

Pure functions, no I/O. Wiring (server.py, after re-syncing main):
extend EmptySearchIn with optional category/city, store events in a
TTL collection, run aggregate_signals + seller_digest from the digest
sweep, honour cooldown state per (seller, signal_key).
"""
from __future__ import annotations

import hashlib
import math
import re
import unicodedata
from urllib.parse import quote

MIN_DISTINCT = 5
WINDOW_DAYS = 7
COOLDOWN_DAYS = 3
MAX_SIGNALS = 50
MAX_DIGEST_ITEMS = 3
_FUTURE_SKEW_S = 300
_DIACRITICS = re.compile(r"[ً-ٰٟـ]")
_NON_WORD = re.compile(r"[^\w\s؀-ۿ]", re.UNICODE)
_WS = re.compile(r"\s+")


def normalize_term(term) -> str:
    """Light Arabic-aware normalisation for grouping only (the raw
    term is never shown to sellers; the normalised form is)."""
    t = unicodedata.normalize("NFKC", str(term or ""))
    t = _DIACRITICS.sub("", t)
    t = t.replace("إ", "ا").replace("أ", "ا").replace("آ", "ا")
    t = t.replace("ى", "ي")
    t = _NON_WORD.sub(" ", t.lower())
    return _WS.sub(" ", t).strip()[:60]


def hash_searcher(user_id, salt: str) -> str:
    """Opaque, stable-per-salt searcher key. Empty id -> '' (event is
    then dropped by aggregate_signals: anonymous demand cannot be
    deduplicated, so it must not inflate distinct counts)."""
    uid = str(user_id or "").strip()
    if not uid or not str(salt or ""):
        return ""
    return hashlib.sha256(f"{salt}:{uid}".encode()).hexdigest()[:32]


def _clean_event(ev, now: float, window_s: float):
    if not isinstance(ev, dict):
        return None
    country = str(ev.get("country_code") or "").strip().upper()
    category = str(ev.get("category") or "").strip().lower()[:80]
    city = str(ev.get("city") or "").strip()[:80] or None
    term = normalize_term(ev.get("term"))
    searcher = str(ev.get("searcher_hash") or "").strip()
    try:
        ts = float(ev.get("ts"))
    except (TypeError, ValueError):
        return None
    if (len(country) != 2 or not country.isalpha() or not category
            or len(term) < 2 or not searcher
            or not math.isfinite(ts)
            or ts > now + _FUTURE_SKEW_S or ts < now - window_s):
        return None
    return {"country_code": country, "category": category,
            "city": city, "term": term, "searcher": searcher,
            "ts": ts}


def _strength(distinct: int) -> str:
    if distinct >= 25:
        return "hot"
    if distinct >= 10:
        return "strong"
    return "emerging"


def signal_key(country, category, city, term) -> str:
    raw = f"{country}|{category}|{city or ''}|{term}"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _summarise(groups, min_distinct):
    out = []
    for (country, category, city, term), rows in groups.items():
        distinct = len({r["searcher"] for r in rows})
        if distinct < min_distinct:
            continue
        # One counted search per searcher per UTC day: refresh-spam
        # by a single buyer cannot manufacture a signal.
        counted = {(r["searcher"], int(r["ts"] // 86400)) for r in rows}
        out.append({
            "key": signal_key(country, category, city, term),
            "country_code": country, "category": category,
            "city": city, "term": term,
            "distinct_searchers": distinct,
            "searches": len(counted),
            "strength": _strength(distinct),
            "first_seen": min(r["ts"] for r in rows),
            "last_seen": max(r["ts"] for r in rows),
        })
    return out


def aggregate_signals(events, now, *, window_days=WINDOW_DAYS,
                      min_distinct=MIN_DISTINCT, limit=MAX_SIGNALS):
    """Zero-result events -> seller signals, strongest first.

    City-level signals win; a country/category/term rollup is emitted
    only when no city group for that term passed the threshold, so
    sparse cities still surface demand without double-notifying.
    """
    try:
        now = float(now)
    except (TypeError, ValueError):
        return []
    if not math.isfinite(now):
        return []
    min_distinct = max(MIN_DISTINCT, int(min_distinct or MIN_DISTINCT))
    window_s = max(1, int(window_days or WINDOW_DAYS)) * 86400
    clean = [c for c in (_clean_event(e, now, window_s)
                         for e in (events or [])) if c]
    city_groups, rollup_groups = {}, {}
    for c in clean:
        city_groups.setdefault(
            (c["country_code"], c["category"], c["city"], c["term"]),
            []).append(c)
        rollup_groups.setdefault(
            (c["country_code"], c["category"], None, c["term"]),
            []).append(c)
    signals = _summarise(city_groups, min_distinct)
    covered = {(s["country_code"], s["category"], s["term"])
               for s in signals if s["city"]}
    for s in _summarise(rollup_groups, min_distinct):
        if (s["country_code"], s["category"], s["term"]) not in covered:
            signals.append(s)
    rank = {"hot": 0, "strong": 1, "emerging": 2}
    signals.sort(key=lambda s: (rank[s["strength"]],
                                -s["distinct_searchers"],
                                -s["last_seen"], s["key"]))
    return signals[:max(0, int(limit or 0))]


def seller_digest(signals, *, country_code, followed_categories,
                  last_sent=None, now, cooldown_days=COOLDOWN_DAYS,
                  max_items=MAX_DIGEST_ITEMS):
    """Pick at most max_items signals for one seller's digest.

    Country isolation is enforced here as well as in grouping, only
    followed categories qualify, and a signal re-sent inside the
    cooldown window is suppressed (last_sent: {signal_key: epoch}).
    """
    country = str(country_code or "").strip().upper()
    followed = {str(c or "").strip().lower()
                for c in (followed_categories or []) if str(c or "").strip()}
    try:
        now = float(now)
    except (TypeError, ValueError):
        return []
    if len(country) != 2 or not followed or not math.isfinite(now):
        return []
    cooldown_s = max(0, int(cooldown_days or 0)) * 86400
    sent = last_sent if isinstance(last_sent, dict) else {}
    items = []
    for s in signals or []:
        if not isinstance(s, dict):
            continue
        if s.get("country_code") != country:
            continue
        if s.get("category") not in followed:
            continue
        try:
            if now - float(sent.get(s.get("key"), 0)) < cooldown_s:
                continue
        except (TypeError, ValueError):
            pass  # unreadable cooldown state must not mute forever
        q = quote(str(s.get("term") or ""), safe="")
        cat = quote(str(s.get("category") or ""), safe="")
        city = quote(str(s.get("city") or ""), safe="")
        items.append({
            "key": s.get("key"), "category": s.get("category"),
            "city": s.get("city"), "term": s.get("term"),
            "distinct_searchers": s.get("distinct_searchers"),
            "searches": s.get("searches"),
            "strength": s.get("strength"),
            "cta_path": f"/sell?category={cat}&city={city}&q={q}",
        })
        if len(items) >= max(0, int(max_items or 0)):
            break
    return items
