"""Fastest-responder ordering for listing browse/search.

Gap this closes: browse sorts were newest/oldest/price/popular/
nearest only, although seller first-reply medians already exist
(GET /sellers/{id}/response-time, decision_numbers). A buyer who
wants a seller who actually answers had no way to order by it.

Honesty rules (same bar as the response-time endpoint):
- A seller ranks only with >= MIN_SAMPLES real first-reply
  samples; below that the median is unknown, never invented.
- Unknown sellers sort AFTER every measured seller (absence of
  evidence is not speed), tie-broken by newest listing.
- Boosted listings keep the existing first position every other
  sort gives them; speed orders within each boost tier.
Pure functions; server.py supplies medians computed from chat
history in the listing's own country only.
"""
from __future__ import annotations

import math

MIN_SAMPLES = 3
SORT_KEY = "fastest_response"


def clean_median(value, samples):
    """Median minutes or None when unmeasured/unusable."""
    if isinstance(samples, bool) or not isinstance(samples, int):
        return None
    if samples < MIN_SAMPLES:
        return None
    if isinstance(value, bool):
        return None
    try:
        median = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(median) or median < 0 or median > 90 * 24 * 60:
        return None
    return median


def rank_listings(items, medians):
    """Order listing dicts fastest-responder first.

    medians: {seller_id: (median_minutes, samples)} or
    {seller_id: median_minutes} (samples assumed already gated).
    Returns a new list; inputs are not mutated.
    """
    medians = medians if isinstance(medians, dict) else {}

    def key(item):
        if not isinstance(item, dict):
            return (1, 1, float("inf"), "")
        seller = str(item.get("user_id") or "")
        raw = medians.get(seller)
        if isinstance(raw, (tuple, list)) and len(raw) == 2:
            median = clean_median(raw[0], raw[1])
        elif raw is None:
            median = None
        else:
            median = clean_median(raw, MIN_SAMPLES)
        boosted = 0 if item.get("is_boosted") is True else 1
        # Newest first inside equal speed: invert ISO text order by
        # sorting on the negated timestamp string via tuple trick --
        # created_at ISO strings compare chronologically, so use a
        # descending wrapper through sorted(reverse) on a pre-sort.
        return (boosted, 0 if median is not None else 1,
                median if median is not None else float("inf"))

    rows = [i for i in (items or []) if isinstance(i, dict)]
    # Stable pre-sort newest-first, then stable rank sort keeps it
    # as the tie-break inside equal (boost, known, median).
    rows.sort(key=lambda i: str(i.get("created_at") or ""),
              reverse=True)
    rows.sort(key=key)
    return rows
