"""SEO hardening slice: vercel rewrites, landing cache pinning,
contact-key spec leak, fail-closed seller gate + capsule parity,
answer-type 404, banned-seller exclusion, listing-sitemap paging,
gated llms hub links."""
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import seo_surfaces as seo
import server
import taxonomy as tx
from search_engine import public_listing_filter

ROOT = Path(__file__).resolve().parents[2]
SITE = "https://www.alhraj.online"


# ---- (1) vercel rewrites ------------------------------------------------
def test_vercel_rewrites_cover_landing_prefixes_before_fallback():
    rewrites = json.loads((ROOT / "vercel.json").read_text())["rewrites"]
    fallback = next(i for i, r in enumerate(rewrites)
                    if r["destination"] == "/index.html")
    for source in ("/model/:path*", "/jobs/:path*", "/answer/:path*",
                   "/market/:path*", "/guides", "/guides/:path*",
                   "/compare", "/llms-full.txt", "/agent/home.md"):
        rows = [(i, r) for i, r in enumerate(rewrites)
                if r["source"] == source]
        assert rows, source
        index, row = rows[0]
        assert index < fallback, source
        assert row["destination"].endswith(source), source


# ---- (2) landing cache pinning -------------------------------------------
def _request(params=None):
    return SimpleNamespace(query_params=params or {})


def test_landing_cache_unpinned_is_private_no_store():
    headers = server._landing_cache_headers(
        {"Cache-Control": "public, max-age=300",
         "Vary": "User-Agent, Accept"},
        _request(), pinned=False)
    assert headers["Cache-Control"] == "private, no-store"
    for name in ("User-Agent", "Accept", "Cookie", "CF-IPCountry",
                 "X-Vercel-IP-Country"):
        assert name in headers["Vary"]


def test_landing_cache_pinned_keeps_public_and_vary():
    original = {"Cache-Control": "public, max-age=300",
                "Vary": "User-Agent, Accept"}
    assert server._landing_cache_headers(
        dict(original), _request({"country_code": "EG"}),
        pinned=True) == original


def test_landing_country_pinned_derivation():
    assert server._landing_country_pinned(
        _request({"country_code": "SA"}), "make-model")
    assert server._landing_country_pinned(_request(), "city-make-model")
    assert server._landing_country_pinned(_request(), "answer-best")
    assert not server._landing_country_pinned(_request(), "make-model")
    assert not server._landing_country_pinned(_request(), "jobs-segment")


# ---- (3) contact keys never render as specs -------------------------------
def test_spec_rows_skip_contact_keys():
    listing = {"category": "cars", "subcategory": "cars_used",
               "country_code": "SA",
               "custom_fields": {
                   "year": 2020, "contact_phone": "+966500000000",
                   "whatsapp": "+966500000000", "email": "a@b.example",
                   "seller_phone": "+966500000000",
                   "phone": "+966500000000"}}
    rows = tx.listing_spec_rows(listing)
    keys = {r["key"] for r in rows}
    assert not keys & {"contact_phone", "whatsapp", "email",
                       "seller_phone", "phone"}
    assert "+966500000000" not in " ".join(r["value"] for r in rows)
    assert {"contact_phone", "whatsapp", "email", "seller_phone",
            "phone"} <= tx.SPEC_SKIP_KEYS


# ---- (4) fail-closed sellers + capsule parity ------------------------------
def test_landing_gate_unknown_sellers_fail_closed():
    capsule = {"distinct_local_text": True, "stats": {"n": 9}}
    gate = seo.landing_gate("make-model", 30, None, capsule)
    assert not gate["indexable"]
    assert "distinct sellers unknown" in gate["reasons"]
    # Empty stays empty (not thin) and known sellers still pass.
    assert seo.landing_gate("make-model", 0, None)["state"] == "empty"
    assert seo.landing_gate("make-model", 30, 3, capsule)["indexable"]


def test_entry_gate_capsule_parity_when_row_carries_it():
    base = {"n": 30, "sellers": {"a", "b", "c"}, "sellers_known": True}
    assert seo._entry_gate("make-model", dict(base))["indexable"]
    thin = seo._entry_gate("make-model", {
        **base, "capsule_known": True, "distinct_local_text": False,
        "capsule_stats": None})
    assert not thin["indexable"]
    assert "no distinct local fact capsule" in thin["reasons"]
    unknown = seo._entry_gate("make-model", {
        "n": 30, "sellers": set(), "sellers_known": False})
    assert not unknown["indexable"]


def test_hub_sitemap_rows_capsule_and_unknown_sellers():
    def row(sellers, **extra):
        return {"_id": {"category": "cars", "country": "SA"},
                "n": 30, "sellers": sellers,
                "last": "2026-12-09", **extra}

    known = {"cars"}
    assert seo.hub_sitemap_rows(
        [row(["a", "b", "c"])], known)
    assert not seo.hub_sitemap_rows([row(None)], known)
    assert not seo.hub_sitemap_rows(
        [row(["a", "b", "c"], distinct_local_text=False)], known)
    assert seo.hub_sitemap_rows(
        [row(["a", "b", "c"], distinct_local_text=True)], known)


# ---- (5) /api/seo/landing type=answer-* is 404, not 500 --------------------
@pytest.mark.parametrize("page_type", ["answer-cheapest", "answer-best",
                                       "answer-", "nonsense"])
def test_seo_landing_answer_type_404(page_type):
    response = asyncio.run(server.seo_landing_data(
        _request(), type=page_type))
    assert response.status_code == 404


# ---- (6) banned sellers excluded from public/SEO ---------------------------
def test_public_filter_excludes_seller_banned():
    assert {"seller_banned": {"$ne": True}} in \
        public_listing_filter()["$and"]
    listing = {"status": "active", "title": "Camry",
               "seller_banned": True}
    assert not server._listing_is_indexable(listing)


class _FakeCursor:
    def __init__(self, rows):
        self._rows = rows

    def sort(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def skip(self, *_a, **_k):
        return self

    async def to_list(self, length=None):
        return list(self._rows)


class _FakeListings:
    def __init__(self, rows):
        self.rows = rows
        self.updates = []

    def find(self, query, projection=None):
        uid = query.get("user_id")
        return _FakeCursor(
            [r for r in self.rows if r.get("user_id") == uid])

    async def update_many(self, query, update):
        self.updates.append((query, update))
        changed = 0
        for row in self.rows:
            if isinstance(query.get("id"), dict) and \
                    row.get("id") not in query["id"].get("$in", []):
                continue
            if "user_id" in query and isinstance(
                    query["user_id"], dict):
                ids = query["user_id"].get("$in")
                nin = query["user_id"].get("$nin")
                if ids is not None and row.get("user_id") not in ids:
                    continue
                if nin is not None and row.get("user_id") in nin:
                    continue
            elif "user_id" in query \
                    and row.get("user_id") != query["user_id"]:
                continue
            if query.get("seller_banned") == {"$ne": True} \
                    and row.get("seller_banned") is True:
                continue
            if query.get("seller_banned") is True \
                    and row.get("seller_banned") is not True:
                continue
            row.update(update["$set"])
            changed += 1
        return SimpleNamespace(modified_count=changed,
                               matched_count=changed)


class _FakeUsers:
    def __init__(self, banned_ids):
        self._banned_ids = banned_ids

    async def distinct(self, field, query):
        assert field == "id" and query == {"banned": True}
        return list(self._banned_ids)


def test_sync_and_backfill_seller_banned(monkeypatch):
    listings = _FakeListings([
        {"id": "l1", "slug": "a", "user_id": "u1"},
        {"id": "l2", "slug": "b", "user_id": "u2",
         "seller_banned": True},
        {"id": "l3", "slug": "c", "user_id": "u3"},
    ])
    monkeypatch.setattr(server, "db", SimpleNamespace(
        listings=listings, users=_FakeUsers(["u1"])))
    refreshed = []
    monkeypatch.setattr(
        server, "_refresh_listings_discovery",
        lambda rows, removed=False: refreshed.append((rows, removed)))
    monkeypatch.setattr(server, "_sitemap_cache_invalidate",
                        lambda: None)

    # Backfill: u1 banned pre-slice (no flag) stamped; u2 stale flag
    # cleared; u3 untouched.
    result = asyncio.run(server._backfill_seller_banned())
    assert result == {"banned_sellers": 1, "stamped": 1, "cleared": 1}
    flags = {r["id"]: r.get("seller_banned") for r in listings.rows}
    assert flags == {"l1": True, "l2": False, "l3": None}

    # Ban/unban sync flips the flag and refreshes discovery.
    assert asyncio.run(server._sync_seller_banned("u3", True)) == 1
    assert listings.rows[2]["seller_banned"] is True
    assert refreshed[-1][1] is True
    assert asyncio.run(server._sync_seller_banned("u3", False)) == 1
    assert listings.rows[2]["seller_banned"] is False
    assert refreshed[-1][1] is False


# ---- (7) listing sitemap paging + gated llms hubs ---------------------------
class _SitemapCursor:
    def __init__(self, rows):
        self._rows = rows

    def sort(self, *args):
        return self

    def skip(self, offset):
        return _SitemapCursor(self._rows[offset:])

    def limit(self, n):
        return _SitemapCursor(self._rows[:n])

    async def to_list(self, length=None):
        return list(self._rows)


def test_listing_sitemap_beyond_end_and_cap_404(monkeypatch):
    rows = [{"id": f"l{i}", "slug": f"s{i}", "title": f"T{i}",
             "updated_at": "2026-12-09T00:00:00+00:00", "images": []}
            for i in range(3)]

    async def count_documents(query):
        return len(rows)

    fake = SimpleNamespace(find=lambda q, p=None: _SitemapCursor(rows),
                           count_documents=count_documents)
    server._sitemap_cache_invalidate()
    monkeypatch.setattr(server, "db", SimpleNamespace(listings=fake))
    monkeypatch.setattr(server, "_SITEMAP_LISTING_PAGE_SIZE", 2)

    page1 = asyncio.run(server._build_listing_sitemap_xml(1))
    assert page1.count("<url>") == 2
    page2 = asyncio.run(server._build_listing_sitemap_xml(2))
    assert page2.count("<url>") == 1
    with pytest.raises(HTTPException) as beyond:
        asyncio.run(server._build_listing_sitemap_xml(3))
    assert beyond.value.status_code == 404
    with pytest.raises(HTTPException) as capped:
        asyncio.run(server._build_listing_sitemap_xml(
            server._SITEMAP_MAX_LISTING_PAGES + 1))
    assert capped.value.status_code == 404
    with pytest.raises(HTTPException):
        asyncio.run(server._cached_sitemap_document(
            "listings", server._SITEMAP_MAX_LISTING_PAGES + 1))
    server._sitemap_cache_invalidate()


def test_listing_sitemap_page1_empty_is_valid(monkeypatch):
    async def count_documents(query):
        return 0

    fake = SimpleNamespace(find=lambda q, p=None: _SitemapCursor([]),
                           count_documents=count_documents)
    server._sitemap_cache_invalidate()
    monkeypatch.setattr(server, "db", SimpleNamespace(listings=fake))
    xml = asyncio.run(server._build_listing_sitemap_xml(1))
    assert "<urlset" in xml and "<url>" not in xml
    server._sitemap_cache_invalidate()


def test_llms_hub_links_only_indexable_when_gated():
    categories = [{"key": "cars", "name_ar": "سيارات",
                   "name_en": "Cars"},
                  {"key": "phones", "name_ar": "جوالات",
                   "name_en": "Phones"}]
    gated = {"/category/cars?country_code=EG"}
    text = seo.llms_txt(SITE, categories, indexable_hubs=gated)
    assert f"({SITE}/category/cars?country_code=EG)" in text
    assert "/category/phones?country_code=" not in text
    assert "/category/cars?country_code=SA" not in text

    full = seo.llms_full_txt(SITE, categories, indexable_hubs=gated)
    assert f"[EG]({SITE}/category/cars?country_code=EG)" in full
    assert "country_code=SA" not in full.split("## Categories")[1] \
        .split("## Buying guides")[0]
    assert "phones" not in full.split("## Categories")[1] \
        .split("## Buying guides")[0]

    empty = seo.llms_txt(SITE, categories, indexable_hubs=set())
    assert "/category/cars?country_code=" not in empty
    assert "No category hub currently clears" in empty
    # Legacy ungated callers still list every hub.
    assert "/category/cars?country_code=SA" in seo.llms_txt(
        SITE, categories)
