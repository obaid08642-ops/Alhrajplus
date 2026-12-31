"""Aggregated price-drop digest, fastest-responder ordering and
seller-demand dispatch wiring (watch-2012-features-next)."""
import asyncio
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import demand_dispatch
import demand_signal
import notification_i18n as notif_i18n
import price_drop_digest as pdd
import responder_rank as rr


def run(coro):
    return asyncio.get_event_loop_policy().new_event_loop(
    ).run_until_complete(coro)


# ------------------------------------------------ price-drop digest
def _drop(uid="u1", cc="SA", listing="l1", old=100, new=70,
          ntype="price_drop"):
    return {"user_id": uid, "country_code": cc, "type": ntype,
            "entity_id": listing,
            "data": {"listing_id": listing, "old_price": old,
                     "new_price": new}}


def test_aggregate_needs_three_distinct_listings():
    rows = [_drop(listing="l1"), _drop(listing="l2"),
            _drop(listing="l1", new=50)]
    assert pdd.aggregate_drops(rows) == []
    rows.append(_drop(listing="l3", old=200, new=180))
    out = pdd.aggregate_drops(rows)
    assert len(out) == 1
    assert out[0]["count"] == 3 and out[0]["top_pct"] == 50


def test_aggregate_country_isolation_and_malformed():
    rows = ([_drop(cc="SA", listing=f"s{i}") for i in range(3)]
            + [_drop(cc="EG", listing=f"e{i}") for i in range(2)]
            + [_drop(cc="", listing="x"), {"junk": 1}, None,
               _drop(listing="bad", old="x", new=1),
               _drop(listing="bad2", old=100, new=100)])
    out = pdd.aggregate_drops(rows)
    # SA reaches 3 (+2 malformed-price SA rows still count as
    # listings, pct unknown); EG stays below the threshold.
    assert [o["country_code"] for o in out] == ["SA"]
    assert out[0]["count"] == 5 and out[0]["top_pct"] == 30


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def limit(self, n):
        return self

    def sort(self, *a):
        return self

    async def to_list(self, length=None):
        return self.rows[:length]


class _Coll:
    def __init__(self, rows=None):
        self.rows = rows or []
        self.upserts = []

    def find(self, query=None, proj=None):
        return _Cursor(list(self.rows))

    async def find_one(self, query, proj=None):
        for r in self.rows:
            if all(r.get(k) == v for k, v in query.items()):
                return r
        return None

    async def update_one(self, query, update, upsert=False):
        self.upserts.append((query, update))


class _DB:
    pass


def test_price_digest_sweep_sends_once_per_day():
    db = _DB()
    db.notifications = _Coll(
        [_drop(listing=f"l{i}") for i in range(4)])
    sent = []

    async def send(uid, **kw):
        sent.append((uid, kw))
        db.notifications.rows.append(
            {"user_id": uid, "dedupe_key": kw["extra_data"]["dedupe_key"]})
        return True

    now = datetime(2026, 12, 24, 12, tzinfo=timezone.utc)
    assert run(pdd.process_price_drop_digest(db, send, now=now)) == 1
    assert sent[0][1]["template"] == "price_drop_digest"
    assert sent[0][1]["params"] == {"count": 4, "top_pct": 30}
    assert sent[0][1]["pref_key"] == "price_alerts"
    # Same day again: dedupe suppresses.
    assert run(pdd.process_price_drop_digest(db, send, now=now)) == 0


# ------------------------------------------------ responder rank
def test_rank_fastest_measured_first_unknown_last():
    items = [
        {"id": "a", "user_id": "slow", "created_at": "2026-12-24T10:00"},
        {"id": "b", "user_id": "fast", "created_at": "2026-12-24T09:00"},
        {"id": "c", "user_id": "new", "created_at": "2026-12-24T11:00"},
        {"id": "d", "user_id": "thin", "created_at": "2026-12-24T12:00"},
    ]
    medians = {"slow": (600, 5), "fast": (30, 4), "thin": (5, 2)}
    out = rr.rank_listings(items, medians)
    # thin (<3 samples) is unmeasured despite the tiny median;
    # unknowns tie-break newest first.
    assert [i["id"] for i in out] == ["b", "a", "d", "c"]


# S06: legacy is_boosted markers never rank in this retired
# module; earned-boost tiering lives in Workers responder-rank.
def test_rank_boosted_first_and_bad_medians():
    items = [
        {"id": "a", "user_id": "fast", "created_at": "2026-12-24T09:00"},
        {"id": "b", "user_id": "slow", "is_boosted": True,
         "created_at": "2026-12-24T08:00"},
    ]
    out = rr.rank_listings(items, {"fast": (10, 9), "slow": (900, 9)})
    assert [i["id"] for i in out] == ["a", "b"]
    assert rr.clean_median(float("nan"), 9) is None
    assert rr.clean_median(10, 2) is None
    assert rr.clean_median(True, 9) is None
    assert rr.rank_listings(None, None) == []


# ------------------------------------------------ demand dispatch
def _events(n=6, cc="SA", cat="cars"):
    now = datetime(2026, 12, 24, 12, tzinfo=timezone.utc).timestamp()
    return [{"country_code": cc, "category": cat, "city": "Riyadh",
             "term": "land cruiser",
             "searcher_hash": demand_signal.hash_searcher(
                 f"buyer{i}", "salt"),
             "ts": now - 3600} for i in range(n)]


def test_demand_dispatch_end_to_end_and_cooldown():
    db = _DB()
    db.demand_events = _Coll(_events())
    db.category_follows = _Coll([
        {"user_id": "seller1", "category": "cars",
         "country_code": "SA"},
        {"user_id": "seller-eg", "category": "cars",
         "country_code": "EG"},
        {"user_id": "seller-other", "category": "phones",
         "country_code": "SA"},
    ])
    db.demand_signal_sent = _Coll([])
    sent = []

    async def send(uid, **kw):
        sent.append((uid, kw))
        return True

    now = datetime(2026, 12, 24, 12, tzinfo=timezone.utc)
    assert run(demand_dispatch.process_demand_signals(
        db, send, now=now)) == 1
    uid, kw = sent[0]
    assert uid == "seller1"  # country + category isolation
    assert kw["template"] == "seller_demand"
    assert kw["params"]["count"] == 6
    assert kw["url"].startswith("/sell?")
    assert db.demand_signal_sent.upserts  # cooldown persisted


def test_demand_dispatch_below_privacy_threshold_silent():
    db = _DB()
    db.demand_events = _Coll(_events(n=4))  # < 5 distinct searchers
    db.category_follows = _Coll([
        {"user_id": "seller1", "category": "cars",
         "country_code": "SA"}])
    db.demand_signal_sent = _Coll([])

    async def send(uid, **kw):  # pragma: no cover
        raise AssertionError("must not send below threshold")

    now = datetime(2026, 12, 24, 12, tzinfo=timezone.utc)
    assert run(demand_dispatch.process_demand_signals(
        db, send, now=now)) == 0


def test_templates_render_all_languages():
    for lang in ("ar", "en", "ur", "hi", "bn", "fr"):
        title, body = notif_i18n.render(
            "price_drop_digest", lang, count=3, top_pct=20)
        assert "3" in title and "20" in body
        title, body = notif_i18n.render(
            "seller_demand", lang, term="x", count=5, category="cars")
        assert "5" in body
