"""Seller demand signal: privacy threshold, isolation, anti-spam."""
import demand_signal as ds

NOW = 1_800_000_000.0
DAY = 86400


def ev(i, *, country="SA", cat="cars", city="Riyadh", term="كامري 2020",
       ts=NOW - 3600):
    return {"country_code": country, "category": cat, "city": city,
            "term": term, "searcher_hash": f"h{i}", "ts": ts}


def test_below_threshold_emits_nothing():
    assert ds.aggregate_signals([ev(i) for i in range(4)], NOW) == []


def test_threshold_emits_exact_distinct():
    out = ds.aggregate_signals([ev(i) for i in range(5)], NOW)
    assert len(out) == 1
    assert out[0]["distinct_searchers"] == 5
    assert out[0]["strength"] == "emerging"
    assert out[0]["city"] == "Riyadh"


def test_min_distinct_cannot_be_lowered_below_privacy_floor():
    assert ds.aggregate_signals(
        [ev(i) for i in range(3)], NOW, min_distinct=1) == []


def test_one_searcher_spam_cannot_manufacture_signal():
    assert ds.aggregate_signals([ev(1, ts=NOW - i * 60)
                                 for i in range(50)], NOW) == []


def test_searches_deduped_per_searcher_per_day():
    events = [ev(i) for i in range(5)] + [ev(0), ev(0, ts=NOW - DAY)]
    out = ds.aggregate_signals(events, NOW)
    assert out[0]["searches"] == 6  # 5 today (dup collapsed) + 1 yesterday


def test_country_isolation_never_merges():
    events = [ev(i, country="SA") for i in range(3)] + \
             [ev(i, country="EG", city="Cairo") for i in range(3)]
    assert ds.aggregate_signals(events, NOW) == []


def test_rollup_surfaces_sparse_cities_without_double_notify():
    events = [ev(i, city="Riyadh") for i in range(3)] + \
             [ev(10 + i, city="Jeddah") for i in range(3)]
    out = ds.aggregate_signals(events, NOW)
    assert len(out) == 1 and out[0]["city"] is None
    assert out[0]["distinct_searchers"] == 6
    # When a city passes alone, no rollup twin is emitted.
    out = ds.aggregate_signals([ev(i) for i in range(6)], NOW)
    assert len(out) == 1 and out[0]["city"] == "Riyadh"


def test_window_and_future_events_dropped():
    old = [ev(i, ts=NOW - 8 * DAY) for i in range(5)]
    future = [ev(i, ts=NOW + 3600) for i in range(5)]
    assert ds.aggregate_signals(old, NOW) == []
    assert ds.aggregate_signals(future, NOW) == []


def test_malformed_events_skipped_not_fatal():
    junk = [None, 42, {}, {"country_code": "SAU"}, ev(1, term="x"),
            {**ev(2), "searcher_hash": ""}, {**ev(3), "ts": "soon"}]
    assert ds.aggregate_signals(junk, NOW) == []
    assert ds.aggregate_signals(None, NOW) == []
    assert ds.aggregate_signals([ev(i) for i in range(5)], "now") == []


def test_arabic_variants_group_together():
    events = [ev(i, term=t) for i, t in enumerate(
        ["كامري", "كَامري", "كامري!", " كامري ", "كامريـ"])]
    out = ds.aggregate_signals(events, NOW)
    assert len(out) == 1 and out[0]["distinct_searchers"] == 5


def test_strength_bands_and_sorting():
    events = [ev(i, term="a b") for i in range(26)] + \
             [ev(100 + i, term="c d") for i in range(10)] + \
             [ev(200 + i, term="e f") for i in range(5)]
    out = ds.aggregate_signals(events, NOW)
    assert [s["strength"] for s in out] == ["hot", "strong", "emerging"]


def test_hash_searcher_opaque_and_salted():
    a = ds.hash_searcher("user1", "salt-a")
    assert a and a != ds.hash_searcher("user1", "salt-b")
    assert "user1" not in a
    assert ds.hash_searcher("", "s") == ""
    assert ds.hash_searcher("user1", "") == ""


def _signals():
    return ds.aggregate_signals(
        [ev(i) for i in range(6)]
        + [ev(50 + i, cat="phones", term="ايفون") for i in range(6)]
        + [ev(90 + i, country="EG", city="Cairo") for i in range(6)],
        NOW)


def test_digest_filters_country_and_followed():
    items = ds.seller_digest(_signals(), country_code="SA",
                             followed_categories=["cars"], now=NOW)
    assert len(items) == 1 and items[0]["category"] == "cars"
    assert items[0]["cta_path"].startswith("/sell?category=cars")
    assert ds.seller_digest(_signals(), country_code="SA",
                            followed_categories=[], now=NOW) == []


def test_digest_cooldown_suppresses_resend():
    sig = _signals()
    key = [s for s in sig if s["category"] == "cars"
           and s["country_code"] == "SA"][0]["key"]
    recent = {key: NOW - DAY}
    assert ds.seller_digest(sig, country_code="SA",
                            followed_categories=["cars"],
                            last_sent=recent, now=NOW) == []
    stale = {key: NOW - 4 * DAY}
    assert len(ds.seller_digest(sig, country_code="SA",
                                followed_categories=["cars"],
                                last_sent=stale, now=NOW)) == 1


def test_digest_caps_items_and_never_leaks_searchers():
    items = ds.seller_digest(_signals(), country_code="SA",
                             followed_categories=["cars", "phones"],
                             now=NOW, max_items=1)
    assert len(items) == 1
    assert not any(k in ("searcher", "searcher_hash", "user_id")
                   for k in items[0])
