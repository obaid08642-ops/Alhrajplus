"""Aggregated price-drop alerts (one summary instead of a burst).

Gap this closes: every price drop on a watched/favourited listing
and every fired target-price alert sends its own immediate push
(server.py price-drop fan-out, _check_price_alerts, scheduled
drops). A user watching many listings in a repricing wave gets a
burst of near-identical pushes and no single place that says
"7 of your watched listings dropped today, biggest -30%".

This module aggregates the price_drop / price_alert notification
rows already persisted in the last 24h per (user, country) and,
when at least MIN_DROPS distinct listings dropped, sends ONE
summary notification through the existing send lane
(template price_drop_digest, pref_key price_alerts, dedupe per
user/country/day). Immediate per-drop pushes are unchanged --
aggregation is the summary layer, never a replacement that could
delay a target-price alert the user explicitly asked for.

Country isolation: rows group by their stamped country_code;
rows without a valid country stamp are ignored, never guessed
into a market. Direct classifieds only: information + link to
the notifications page; no payment/escrow/shipping/guarantee.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

MIN_DROPS = 3
WINDOW_HOURS = 24
MAX_ROWS = 20000
MAX_USERS_PER_SWEEP = 200
DROP_TYPES = ("price_drop", "price_alert")


def _pct(row):
    data = row.get("data") if isinstance(row, dict) else None
    if not isinstance(data, dict):
        return None
    try:
        old = float(data.get("old_price"))
        new = float(data.get("new_price"))
    except (TypeError, ValueError):
        return None
    if (isinstance(data.get("old_price"), bool)
            or isinstance(data.get("new_price"), bool)
            or not math.isfinite(old) or not math.isfinite(new)
            or old <= 0 or new <= 0 or new >= old):
        return None
    return round((1 - new / old) * 100)


def aggregate_drops(rows, *, min_drops=MIN_DROPS):
    """Notification rows -> per-(user, country) summaries.

    Pure. Distinct listings only (the same listing dropping twice
    counts once, keeping its biggest drop); malformed rows and
    rows without a country stamp are dropped.
    """
    groups = {}
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        if row.get("type") not in DROP_TYPES:
            continue
        uid = str(row.get("user_id") or "").strip()
        cc = str(row.get("country_code") or "").strip().upper()
        data = row.get("data") if isinstance(row.get("data"), dict) else {}
        listing = str(data.get("listing_id") or row.get("entity_id")
                      or "").strip()
        if not uid or len(cc) != 2 or not cc.isalpha() or not listing:
            continue
        bucket = groups.setdefault((uid, cc), {})
        pct = _pct(row)
        prev = bucket.get(listing)
        if prev is None or (pct or 0) > (prev or 0):
            bucket[listing] = pct
    out = []
    for (uid, cc), listings in groups.items():
        if len(listings) < max(1, int(min_drops or MIN_DROPS)):
            continue
        pcts = [p for p in listings.values() if p is not None]
        out.append({
            "user_id": uid, "country_code": cc,
            "count": len(listings),
            "top_pct": max(pcts) if pcts else 0,
            "listing_ids": sorted(listings),
        })
    out.sort(key=lambda s: (-s["count"], -s["top_pct"], s["user_id"]))
    return out


async def process_price_drop_digest(db, send, now=None,
                                    limit=MAX_USERS_PER_SWEEP) -> int:
    """Hourly sweep: one aggregated summary per user/country/day."""
    now = now or datetime.now(timezone.utc)
    since = (now - timedelta(hours=WINDOW_HOURS)).isoformat()
    day = now.date().isoformat()
    rows = await db.notifications.find(
        {"type": {"$in": list(DROP_TYPES)},
         "created_at": {"$gte": since}},
        {"_id": 0, "user_id": 1, "country_code": 1, "type": 1,
         "entity_id": 1, "data": 1},
    ).limit(MAX_ROWS).to_list(length=MAX_ROWS)
    sent = 0
    for summary in aggregate_drops(rows):
        if sent >= limit:
            break
        uid, cc = summary["user_id"], summary["country_code"]
        dedupe = f"price_drop_digest:{uid}:{cc}:{day}"
        if await db.notifications.find_one(
                {"user_id": uid, "dedupe_key": dedupe},
                {"_id": 0, "id": 1}):
            continue
        result = await send(
            uid, ntype="price_drop_digest", url="/notifications",
            template="price_drop_digest",
            params={"count": summary["count"],
                    "top_pct": summary["top_pct"]},
            extra_data={"deep_link": "notifications",
                        "country_code": cc,
                        "dedupe_key": dedupe,
                        "listing_ids": summary["listing_ids"][:20]},
            pref_key="price_alerts")
        if result not in (False, "muted", "vacation_paused",
                          "opted_out", "daily_cap", "weekly_cap",
                          "no_user"):
            sent += 1
    return sent
