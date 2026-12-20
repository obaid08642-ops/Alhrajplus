"""Huge-int / non-finite stored prices must fail closed in SEO surfaces.

float(10**400) raises OverflowError (not ValueError), and inf passed
the old ``number > 0`` checks: bot price text crashed on int(inf) and
offer_schema emitted ``"price": Infinity`` (invalid JSON).
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import seo_surfaces as seo  # noqa: E402

HUGE = 10 ** 400
INF = float("inf")


def test_price_mode_and_text_reject_huge_and_inf():
    for bad in (HUGE, INF, -INF, float("nan")):
        assert seo.price_mode_of({"price": bad}) == "on_request"
        assert seo.price_text_ar({"price": bad}) == "السعر عند التواصل"
        assert seo.price_text({"price": bad}, "en") != ""
    # Explicit fixed mode must not resurrect a non-finite price.
    fixed_inf = {"price": INF, "custom_fields": {"price_mode": "fixed"}}
    assert seo.price_text_ar(fixed_inf) == "السعر عند التواصل"
    assert seo.price_mode_of({"price": 5000}) == "fixed"
    assert seo.price_text_ar({"price": 5000}) == "5,000 ر.س"


def test_offer_schema_never_emits_nonfinite():
    for bad in (HUGE, INF):
        assert seo.offer_schema({"price": bad}, "https://x/1") is None
        fixed = {"price": bad, "custom_fields": {"price_mode": "fixed"}}
        assert seo.offer_schema(fixed, "https://x/1") is None
    offer = seo.offer_schema({"price": 5000}, "https://x/1")
    assert offer["price"] == 5000.0 and math.isfinite(offer["price"])


def test_num_and_market_stats_skip_huge():
    assert seo._num(HUGE) is None
    assert seo._num(INF) is None
    assert seo._num(250) == 250.0
    sample = [{"price": HUGE, "country_code": "EG", "user_id": "a"},
              {"price": INF, "country_code": "EG", "user_id": "b"}]
    stats = seo.market_report_stats(sample, "EG")
    assert stats["priced_n"] == 0 and stats["median"] is None
    assert seo.priced_value_in_market({"price": HUGE}, "EG") is None


def test_breakdown_skips_huge_and_non_numeric():
    rows = [("a", [(HUGE, "s1"), ("x", "s2"), (100, "s3")], 3),
            ("b", [(200, "s1")], 1)]
    out = seo.market_report_breakdown([("g", rows)])
    assert out and out[0]["rows"][0]["n_priced"] == 1
