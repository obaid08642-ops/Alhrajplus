"""Batch 5, feature 2: price-position computation."""
from price_position import MIN_SAMPLES, compute_price_position


def test_too_few_samples_returns_none():
    assert compute_price_position(100, [90, 110], "country_category") is None
    assert compute_price_position(100, [90] * (MIN_SAMPLES - 1), "x") is None


def test_cheapest_is_deal_band():
    pos = compute_price_position(50, [100, 110, 120, 130, 140, 150, 160, 170], "city_subcategory")
    assert pos["band"] == "deal"
    assert pos["percentile"] == 0.0
    assert pos["samples"] == 8
    assert pos["scope"] == "city_subcategory"


def test_most_expensive_is_high_band():
    pos = compute_price_position(500, [100, 110, 120, 130, 140, 150, 160, 170], "country_category")
    assert pos["band"] == "high"
    assert pos["percentile"] == 100.0


def test_median_price_lands_fair_with_midrank_percentile():
    prices = [100, 200, 300, 400, 500, 600, 700, 800]
    pos = compute_price_position(400, prices, "country_subcategory")
    # 3 below + 0.5 * 1 equal = 3.5 / 8 = 43.75
    assert pos["percentile"] == 43.8 or pos["percentile"] == 43.75
    assert pos["band"] == "fair"
    assert pos["median"] == 400.0 or pos["median"] == 500.0


def test_invalid_inputs_return_none():
    assert compute_price_position(0, [100] * 10, "x") is None
    assert compute_price_position(None, [100] * 10, "x") is None
    assert compute_price_position(100, [0, -5, None] * 4, "x") is None


def test_huge_or_nonfinite_stored_prices_dropped_not_crash():
    prices = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000]
    # Huge JSON int comparable / own price: OverflowError before the fix.
    pos = compute_price_position(5000, prices + [10**400], "city")
    assert pos["samples"] == 10
    assert pos["max"] == 10000.0
    assert compute_price_position(10**400, prices, "city") is None
    # inf/nan must not leak into the summary (invalid JSON downstream).
    pos = compute_price_position(5000, prices + [float("inf"), float("nan")], "city")
    assert pos["samples"] == 10
    assert pos["max"] == 10000.0
    assert compute_price_position(float("inf"), prices, "city") is None
    assert compute_price_position(float("nan"), prices, "city") is None
    # Normal values unchanged.
    assert compute_price_position(5000, prices, "city")["percentile"] == 45.0

def test_malformed_comparable_container_returns_none_not_fabricated():
    # Bare string iterated per character: "12345678" minted 8 digit
    # samples and a fabricated fair-band summary before the fix.
    assert compute_price_position(5, "12345678", "x") is None
    # None/int crashed uncaught (TypeError) instead of no-summary.
    assert compute_price_position(5, None, "x") is None
    assert compute_price_position(5, 123, "x") is None
    assert compute_price_position(5, {"a": 1}, "x") is None
    # Healthy list/tuple unchanged.
    prices = [10, 20, 30, 40, 50, 60, 70, 80]
    assert compute_price_position(50, prices, "x")["percentile"] == 56.2
    assert compute_price_position(50, tuple(prices), "x")["samples"] == 8
