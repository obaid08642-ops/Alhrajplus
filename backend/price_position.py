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

import math

MIN_SAMPLES = 8


def _positive_finite(value) -> float | None:
    """Stored price as a positive finite float, else None.

    Legacy/imported rows can hold a huge JSON integer (10**400), inf or
    nan: bare float() raised uncaught OverflowError on the huge int, and
    inf/nan slipped through into a summary that is not valid JSON.
    """
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and number > 0 else None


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
    # A bare string iterated per character ("12345678" minted 8 digit
    # samples and a fabricated summary); None/int crashed uncaught.
    # Only a real list/tuple of comparables is a sample.
    if not isinstance(comparable_prices, (list, tuple)):
        return None
    prices = sorted(
        number
        for number in (_positive_finite(p) for p in comparable_prices)
        if number is not None
    )
    price = _positive_finite(price)
    if price is None or len(prices) < MIN_SAMPLES:
        return None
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
