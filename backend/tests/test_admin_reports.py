"""Admin reports pack: search report, funnel, listing quality."""
import asyncio

import server


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction):
        return _Cursor(sorted(self.rows, key=lambda r: r.get(key) or 0, reverse=(direction == -1)))

    def limit(self, n):
        return _Cursor(self.rows[:n])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


def _match(doc, flt):
    for k, v in flt.items():
        if k == "$or":
            if not any(_match(doc, sub) for sub in v):
                return False
        elif "." in k:  # e.g. videos.0 exists check
            field, _idx = k.split(".", 1)
            val = doc.get(field)
            if isinstance(v, dict) and "$exists" in v:
                exists = isinstance(val, list) and len(val) > 0
                if exists != v["$exists"]:
                    return False
            else:
                return False
        elif isinstance(v, dict):
            val = doc.get(k)
            if "$exists" in v and (val is not None) != v["$exists"]:
                return False
            if "$size" in v and not (isinstance(val, list) and len(val) == v["$size"]):
                return False
            if "$lte" in v and not (val is not None and val <= v["$lte"]):
                return False
            if "$lt" in v and not (val is not None and str(val) < str(v["$lt"])):
                return False
            if "$gte" in v and not (val is not None and str(val) >= str(v["$gte"])):
                return False
        elif doc.get(k) != v:
            return False
    return True


class _Coll:
    def __init__(self, docs=None):
        self.docs = list(docs or [])

    def find(self, flt=None, proj=None):
        return _Cursor([d for d in self.docs if _match(d, flt or {})])

    async def count_documents(self, flt):
        return sum(1 for d in self.docs if _match(d, flt))

    def aggregate(self, pipeline):
        # $match + $group $sum support (smoke13-C search totals).
        match = {}
        group = {}
        for stage in pipeline:
            if "$match" in stage:
                match = stage["$match"]
            if "$group" in stage:
                group = stage["$group"]
        rows = [d for d in self.docs if _match(d, match)]
        out = {"_id": None}
        for key, expr in group.items():
            if key == "_id":
                continue
            field = str(expr.get("$sum", "")).lstrip("$")
            out[key] = (len(rows) if expr.get("$sum") == 1 else
                        sum(int(d.get(field) or 0) for d in rows))
        return _Cursor([out] if rows else [])


class _DB:
    def __init__(self):
        self.search_terms = _Coll([
            {"q": "آيفون", "q_lower": "آيفون", "count": 50, "zero_count": 0, "hit_count": 40, "country_code": "SA"},
            {"q": "سيارة نادرة", "q_lower": "سيارة نادرة", "count": 10, "zero_count": 9, "hit_count": 1, "country_code": "SA"},
            {"q": "شقة", "q_lower": "شقة", "count": 30, "zero_count": 1, "hit_count": 20, "country_code": "SA"},
        ])
        self.analytics_events = _Coll(
            [{"event": "search", "created_at": "2999-01-01T00:00:00+00:00"}] * 100
            + [{"event": "listing_view", "created_at": "2999-01-01T00:00:00+00:00"}] * 60
            + [{"event": "chat_started", "created_at": "2999-01-01T00:00:00+00:00"}] * 12
            + [{"event": "search", "created_at": "2000-01-01T00:00:00+00:00"}] * 5  # outside window
        )
        self.listing_offers = _Coll([{"created_at": "2999-01-01T00:00:00+00:00"}] * 4)
        self.listings = _Coll([
            {"status": "active", "moderation": "approved", "images": ["a"], "price": 10, "views": 3, "videos": ["v"], "created_at": "2999-01-01"},
            {"status": "active", "moderation": "approved", "images": [], "price": 0, "views": 0, "created_at": "2000-01-01"},
            {"status": "active", "moderation": "approved", "price": 5, "created_at": "2000-01-01"},
            {"status": "pending", "moderation": "pending", "images": [], "price": 0, "views": 0, "created_at": "2000-01-01"},
        ])


def _run(coro_fn):
    previous = server.db
    server.db = _DB()
    try:
        return asyncio.run(coro_fn())
    finally:
        server.db = previous


def test_search_report_totals_and_zero_terms():
    r = _run(lambda: server.admin_search_report())
    assert r["total_searches"] == 90
    assert r["distinct_terms"] == 3
    assert r["zero_result_searches"] == 10
    assert r["zero_share_pct"] == round(100 * 10 / 71, 1)
    assert r["zero_terms"][0]["q"] == "سيارة نادرة"
    assert r["top_terms"][0]["q"] == "آيفون"


def test_funnel_counts_and_window():
    r = _run(lambda: server.admin_funnel_report(30))
    steps = {s["key"]: s for s in r["steps"]}
    assert steps["searches"]["count"] == 100  # the 5 ancient events excluded
    assert steps["listing_views"]["count"] == 60
    assert steps["listing_views"]["pct_of_searches"] == 60.0
    assert steps["offers"]["count"] == 4


def test_listing_quality_snapshot():
    r = _run(lambda: server.admin_listing_quality_report())
    assert r["active_listings"] == 3  # pending listing excluded
    assert r["no_images"] == 2
    assert r["no_price"] == 1
    assert r["never_viewed"] == 2
    assert r["with_video"] == 1
    assert r["avg_images"] == round(1 / 3, 2)
