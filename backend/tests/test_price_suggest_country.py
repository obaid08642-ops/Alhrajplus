"""Price suggestions must never aggregate across countries/currencies.

Both suggest endpoints used to add country_code only when the client sent
one; an omitted country silently averaged SAR/EGP/AED prices together.
Public discovery on this platform is never global — suggestions now
follow the same law (validated country, platform default otherwise).
"""
import asyncio

import pytest

import server


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def limit(self, n):
        return self

    def sort(self, key, direction=None):
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


class _Listings:
    def __init__(self, rows=()):
        self.rows = list(rows)
        self.queries = []

    def find(self, query, projection=None):
        self.queries.append(dict(query))
        return _Cursor(self.rows)


class _DB:
    def __init__(self, rows=()):
        self.listings = _Listings(rows)


@pytest.fixture()
def captured(monkeypatch):
    fake = _DB(rows=[{"price": 100 + i, "currency": "ر.س"} for i in range(6)])
    monkeypatch.setattr(server, "db", fake)
    return fake.listings


def test_ai_suggest_defaults_to_platform_country(captured):
    out = asyncio.run(server.ai_price_suggest(server.PriceSuggestIn(category="cars")))
    assert "'country_code': 'SA'" in str(captured.queries[0])
    assert out["samples"] == 6


def test_ai_suggest_respects_valid_country(captured):
    asyncio.run(server.ai_price_suggest(server.PriceSuggestIn(category="cars", country_code="EG")))
    assert "'country_code': 'EG'" in str(captured.queries[0])


def test_ai_suggest_invalid_country_falls_back(captured):
    asyncio.run(server.ai_price_suggest(server.PriceSuggestIn(category="cars", country_code="XX")))
    assert "'country_code': 'SA'" in str(captured.queries[0])


def test_market_suggest_defaults_to_platform_country(captured):
    asyncio.run(server.market_based_price_suggest(server.MarketPriceIn(category="cars")))
    assert "'country_code': 'SA'" in str(captured.queries[0])


def test_market_suggest_empty_result_currency_follows_country(monkeypatch):
    fake = _DB(rows=[])
    monkeypatch.setattr(server, "db", fake)
    out = asyncio.run(server.market_based_price_suggest(server.MarketPriceIn(category="cars", country_code="EG")))
    assert "'country_code': 'EG'" in str(fake.listings.queries[0])
    assert out["currency"] == "EGP"
    assert out["confidence"] == "none"
