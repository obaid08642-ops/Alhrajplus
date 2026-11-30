"""Price-position computation (batch 5, feature 2).

Pure functions behind GET /api/listings/{id}/price-position: where does
this listing's price sit inside the distribution of comparable active
listings? Hatla2ee-style price transparency was one of the round-2
competitor features worth copying — buyers trust a price they can see in
context, and sellers get a concrete reason to price realistically.

Kept separate from the older /ai/price-badge endpoint, which returns a
coarse 3-way label from a small category-only sample; this module works
on widening comparable scopes (city+subcategory, then country+
subcategory, then country+category) and returns the full distribution
summary the UI bar needs.
"""
from __future__ import annotations

MIN_SAMPLES = 8


def _quantile(sorted_prices: list[float], q: float) -> float:
    if not sorted_prices:
        return 0.0
    idx = min(len(sorted_prices) - 1, max(0, round(q * (len(sorted_prices) - 1))))
    return float(sorted_prices[idx])


def compute_price_position(price: float, comparable_prices: list[float], scope: str) -> dict | None:
    """Return the position summary, or None when the sample is too small.

    Percentile uses the mid-rank definition: the share of comparables
    below this price plus half the share equal to it, so identical prices
    land mid-pack instead of at an edge.
    """
    prices = sorted(float(p) for p in comparable_prices if p and float(p) > 0)
    if price is None or float(price) <= 0 or len(prices) < MIN_SAMPLES:
        return None
    price = float(price)
    below = sum(1 for p in prices if p < price)
    equal = sum(1 for p in prices if p == price)
    percentile = round(100.0 * (below + 0.5 * equal) / len(prices), 1)
    if percentile <= 25:
        band = "deal"
    elif percentile <= 75:
        band = "fair"
    else:
        band = "high"
    return {
        "price": price,
        "percentile": percentile,
        "band": band,
        "median": _quantile(prices, 0.5),
        "p25": _quantile(prices, 0.25),
        "p75": _quantile(prices, 0.75),
        "min": float(prices[0]),
        "max": float(prices[-1]),
        "samples": len(prices),
        "scope": scope,
    }
