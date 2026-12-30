"""SEO S1 independent closure re-review: regression tests for defects
found adversarially after slices A-D (robots bypasses, OG lifecycle,
auction time-ending, thin category hubs, sitemap honesty)."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import seo_surfaces as seo
import server
from fastapi.testclient import TestClient

SITE = "https://www.shaary.net"
NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)


def _iso(days_ago):
    return (NOW - timedelta(days=days_ago)).isoformat()


def _listing(**over):
    base = {
        "id": "l1", "slug": "camry-riyadh", "title": "كامري 2024",
        "description": "نظيفة", "category": "cars", "price": 95000,
        "currency": "ر.س", "currency_code": "SAR", "city": "الرياض",
        "city_id": "sa-ruh", "country_code": "SA", "status": "active",
        "images": ["https://img.example/1.jpg"], "custom_fields": {},
        "updated_at": _iso(1),
    }
    base.update(over)
    return base


# ---- robots bypasses ------------------------------------------------------
def test_custom_robots_allow_cannot_reopen_private():
    out = seo.validate_custom_robots(
        "User-agent: OAI-SearchBot\nAllow: /\nAllow: /admin\n"
        "Allow: /profile/public\nAllow: /search*\n"
        "Content-Signal: ai-train=yes, search=yes\n"
        "User-agent: *\nDisallow: /admin\n"
        "Sitemap: https://evil.example/x.xml\n# agentmap: suppressed\n",
        SITE)
    assert out is not None
    assert "Allow: /admin" not in out
    assert "Allow: /profile" not in out
    assert "ai-train=yes" not in out
    assert "evil.example" not in out
    assert f"Sitemap: {SITE}/sitemap.xml" in out
    assert f"Agentmap: {SITE}/.well-known/ai-catalog.json" in out
    # New private routes from App.js are disallowed everywhere.
    for path in ("/support", "/car-report", "/map"):
        assert f"Disallow: {path}" in out
        assert f"Disallow: {path}" in seo.default_robots_txt(SITE)


def test_custom_robots_mixed_training_group_split_not_site_block():
    out = seo.validate_custom_robots(
        "User-agent: *\nUser-agent: GPTBot\n"
        "User-agent: OAI-SearchBot\nAllow: /\nDisallow: /admin\n", SITE)
    assert out is not None
    groups = {a: r for agents, r in seo._robots_groups(out) for a in agents}
    assert groups["GPTBot"] == [("disallow", "/")]
    assert ("allow", "/") in groups["*"]


def test_robots_cache_control(monkeypatch):
    async def fake_build():
        return seo.default_robots_txt(SITE)
    monkeypatch.setattr(server, "_build_robots_txt", fake_build)
    client = TestClient(server.app)
    resp = client.get("/robots.txt")
    assert resp.status_code == 200
    # Phase B edge split (edge_cache.edge_policy): /robots.txt is a
    # "seo_page" edge route, so the handler's "public, max-age=3600"
    # becomes a revalidating browser header plus the seo_page edge
    # TTL (capped at 300s) on CDN-Cache-Control.
    assert resp.headers.get("cache-control") == (
        "public, max-age=0, s-maxage=300, stale-while-revalidate=3600, "
        "stale-if-error=86400")
    assert resp.headers.get("cdn-cache-control") == (
        "public, max-age=300, stale-while-revalidate=3600, "
        "stale-if-error=86400")


# ---- lifecycle ------------------------------------------------------------
def test_sold_legacy_future_expires_uses_updated_proxy():
    listing = _listing(status="sold", expires_at="2027-06-01T00:00:00+00:00",
                       updated_at=_iso(90))
    assert seo.listing_lifecycle_state(listing, NOW) == "ended_gone"


def test_auction_time_ended_active_is_ended():
    listing = _listing(category="auctions", auction_end_at=_iso(2),
                       listing_format="auction")
    assert seo.listing_lifecycle_state(listing, NOW) == "ended_grace"
    listing["auction_end_at"] = _iso(90)
    assert seo.listing_lifecycle_state(listing, NOW) == "ended_gone"
    # Auction price is a bid, never a sale Offer.
    assert seo.offer_schema(_listing(category="auctions"), SITE) is None
    # Legacy date-only end_date = end of day, still live that evening.
    legacy = _listing(category="auctions",
                      custom_fields={"end_date": "2026-12-10"})
    assert seo.listing_lifecycle_state(legacy, NOW) == "active"


def test_ended_free_and_on_request_availability():
    for fields, price in (({"price_mode": "free"}, 0),
                          ({"price_mode": "on_request"}, 0)):
        html = server._listing_seo_html(_listing(
            status="sold", sold_at=_iso(1), price=price,
            custom_fields=fields))
        assert "https://schema.org/SoldOut" in html, fields


def test_similar_unknown_country_no_mixed_rail():
    rows = asyncio.run(server._similar_public_listings(
        _listing(country_code="XX")))
    assert rows == []


def test_strip_reserve_top_level():
    item = {"reserve_price": 5, "custom_fields": {"reserve_price": 5}}
    server._strip_auction_secrets(item)
    assert "reserve_price" not in item
    assert "reserve_price" not in item["custom_fields"]


# ---- OG endpoint ------------------------------------------------------------
def _og(monkeypatch, listing, country=None):
    async def fake_find(ref):
        return listing
    monkeypatch.setattr(server, "_find_active_listing_for_seo", fake_find)
    return asyncio.run(server._og_listing_share("l1", country))


def test_og_non_sa_and_lifecycle(monkeypatch):
    eg = _listing(country_code="EG", city="القاهرة", city_id="eg-cai")
    resp = _og(monkeypatch, eg)  # no country_code: must not default SA
    assert resp.status_code == 200
    assert _og(monkeypatch, eg, "SA").status_code == 404  # isolation
    recent = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    grace = _og(monkeypatch, _listing(status="sold", sold_at=recent))
    assert grace.status_code == 200
    assert grace.headers["x-robots-tag"] == "noindex, follow"
    assert "SoldOut" in grace.body.decode()
    assert "og:image:width" not in grace.body.decode()  # user image dims unknown
    gone = _og(monkeypatch, _listing(
        status="sold", sold_at="2020-01-01T00:00:00+00:00"))
    assert gone.status_code == 410
    assert _og(monkeypatch, None).status_code == 404


# ---- category hub thin / hreflang ------------------------------------------
def test_category_hub_thin_noindex_and_hreflang():
    category = server._category_definition("phones")
    thin = server._category_seo_html(category, 2, [], "EG")
    assert 'content="noindex, follow"' in thin
    assert 'hreflang="ar-EG"' not in thin
    # Indexable needs proven distinct sellers + capsule facts
    # (unknown sellers fail closed in landing_gate).
    full = server._category_seo_html(
        category, 12, [], "EG", indexable_countries=["EG", "SA"],
        capsule={"distinct_local_text": True, "text_ar": "حقائق محلية"},
        distinct_sellers=4)
    assert 'content="index, follow' in full
    assert 'hreflang="ar-EG"' in full and 'hreflang="ar-SA"' in full
    assert 'hreflang="ar-KW"' not in full


# ---- sitemap ----------------------------------------------------------------
def test_sitemap_all_category_and_bad_lastmod():
    rows = [{"_id": {"category": "all", "country": "SA",
                     "city_id": "sa-ruh"}, "n": 9, "last": "garbage!!"}]
    assert seo.hub_sitemap_rows(rows, {"all"}) == []
    entry = server._listing_sitemap_entry(
        _listing(updated_at="</lastmod><evil>", created_at="2026-01-02"),
        SITE)
    assert "<evil>" not in entry
    assert "<lastmod>2026-01-02</lastmod>" in entry


def test_llms_factual_counts_and_routes():
    text = server._agent_llms_txt()
    assert "Categories (20)" in text
    assert "/company/{employer_id}" in text and "/flights" not in text  # U-013
    full = server._agent_llms_full_txt()
    assert "20 categories" in full and "/flights" not in full  # U-013
    assert "SearchAction" not in full
