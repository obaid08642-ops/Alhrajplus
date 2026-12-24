"""Seller-demand signal dispatch (wiring for demand_signal.py, #499).

#499 shipped the pure logic only: zero-result events were never
stored with category/city, aggregate_signals/seller_digest had no
caller, and no seller ever received a signal. This module is the
sweep half of the wiring (server.py stores events in
db.demand_events and calls process_demand_signals hourly):

- reads the last WINDOW_DAYS of demand_events (capped),
- aggregate_signals enforces the >=5 distinct-searcher privacy
  threshold and total country isolation,
- category followers (db.category_follows) in the signal's own
  country receive at most MAX_DIGEST_ITEMS signals per sweep,
  honouring the per-(seller, signal_key) cooldown persisted in
  db.demand_signal_sent,
- delivery rides the existing notification lane
  (template seller_demand, pref_key category_alerts) and ends at
  the normal publish flow. Direct classifieds only: information
  + publish link, no payment/escrow/shipping/guarantee.
"""
from __future__ import annotations

from datetime import datetime, timezone

import demand_signal as _signal

MAX_EVENTS = 20000
MAX_FOLLOW_ROWS = 5000
MAX_SELLERS_PER_SWEEP = 200


async def process_demand_signals(db, send, now=None,
                                 limit=MAX_SELLERS_PER_SWEEP) -> int:
    now_dt = now or datetime.now(timezone.utc)
    now_ts = now_dt.timestamp()
    since = now_ts - _signal.WINDOW_DAYS * 86400
    events = await db.demand_events.find(
        {"ts": {"$gte": since}},
        {"_id": 0, "country_code": 1, "category": 1, "city": 1,
         "term": 1, "searcher_hash": 1, "ts": 1},
    ).limit(MAX_EVENTS).to_list(length=MAX_EVENTS)
    signals = _signal.aggregate_signals(events, now_ts)
    if not signals:
        return 0
    wanted = {(s["country_code"], s["category"]) for s in signals}
    follows = await db.category_follows.find(
        {"category": {"$in": sorted({c for _, c in wanted})}},
        {"_id": 0, "user_id": 1, "category": 1, "country_code": 1},
    ).limit(MAX_FOLLOW_ROWS).to_list(length=MAX_FOLLOW_ROWS)
    by_seller = {}
    for row in follows or []:
        if not isinstance(row, dict):
            continue
        uid = str(row.get("user_id") or "").strip()
        cc = str(row.get("country_code") or "").strip().upper()
        cat = str(row.get("category") or "").strip().lower()
        if not uid or (cc, cat) not in wanted:
            continue
        entry = by_seller.setdefault(uid, {"country_code": cc,
                                           "categories": set()})
        if entry["country_code"] == cc:
            entry["categories"].add(cat)
    sent = 0
    for uid in sorted(by_seller):
        if sent >= limit:
            break
        info = by_seller[uid]
        cooldown_rows = await db.demand_signal_sent.find(
            {"user_id": uid},
            {"_id": 0, "signal_key": 1, "ts": 1},
        ).limit(200).to_list(length=200)
        last_sent = {}
        for row in cooldown_rows or []:
            if isinstance(row, dict) and row.get("signal_key"):
                try:
                    last_sent[row["signal_key"]] = float(row.get("ts"))
                except (TypeError, ValueError):
                    continue
        items = _signal.seller_digest(
            signals, country_code=info["country_code"],
            followed_categories=info["categories"],
            last_sent=last_sent, now=now_ts)
        for item in items:
            result = await send(
                uid, ntype="seller_demand", url=item["cta_path"],
                template="seller_demand",
                params={"term": item["term"],
                        "count": item["distinct_searchers"],
                        "category": item["category"]},
                extra_data={
                    "deep_link": "post",
                    "country_code": info["country_code"],
                    "dedupe_key":
                        f"seller_demand:{uid}:{item['key']}:"
                        f"{int(now_ts // (_signal.COOLDOWN_DAYS * 86400))}",
                    "signal_key": item["key"],
                    "strength": item["strength"]},
                pref_key="category_alerts")
            if result in (False, "muted", "vacation_paused",
                          "opted_out", "daily_cap", "weekly_cap",
                          "no_user"):
                continue
            await db.demand_signal_sent.update_one(
                {"user_id": uid, "signal_key": item["key"]},
                {"$set": {"user_id": uid, "signal_key": item["key"],
                          "country_code": info["country_code"],
                          "ts": now_ts}},
                upsert=True)
            sent += 1
    return sent
