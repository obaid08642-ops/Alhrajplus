"""Smoke 11 slice C: sitemap capsule parity (aggregation
projection) + nested sitemap index beyond the direct-child cap.

Capsule: server aggregations project capsule_facts (salary-
disclosed count, district/city facet bounds, chosen sector
values); seo_surfaces merges them and gates jobs landings exactly
as the page fact capsule would, while non-jobs (incl. the mixed
city page) stay distinct via disclosure counts.
Nested index: beyond _SITEMAP_NESTED_INDEX_SIZE listing children
the root index lists /sitemaps/listings-index/{shard}.xml shards;
pages/shards beyond the real inventory 404 from the cached count.
"""
from conftest import all_routes
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import seo_surfaces as seo
import server

NONE = "\uffff\uffff"  # projection sentinel: no facet value


def facts(salary_n=0, district=(NONE, ""), city=(NONE, ""),
          sectors=()):
    return {"salary_n": salary_n,
            "district_min": district[0], "district_max": district[1],
            "city_min": city[0], "city_max": city[1],
            "sectors": list(sectors)}


def hub_row(category="jobs", country="SA", n=12, sellers=("a", "b", "c"),
            capsule_facts=None, **key):
    row = {"_id": {"category": category, "country": country, **key},
           "n": n, "sellers": list(sellers), "last": "2026-12-09"}
    if capsule_facts is not None:
        row["capsule_facts"] = capsule_facts
    return row


def paths(rows):
    return {row["path"] for row in rows}


# ---- capsule parity: hub rows -------------------------------------------
def test_jobs_hub_without_capsule_fact_stays_out():
    rows = seo.hub_sitemap_rows(
        [hub_row(capsule_facts=facts(sectors=["sales_retail"]))],
        {"jobs"})
    assert rows == []
    # No projection at all keeps the legacy count+sellers verdict.
    assert "/category/jobs?country_code=SA" in paths(
        seo.hub_sitemap_rows([hub_row()], {"jobs"}))


@pytest.mark.parametrize("capsule_facts", [
    facts(salary_n=1),                                   # disclosed
    facts(district=("حي أ", "حي ب")),                     # facet >=2
    facts(city=("الرياض", "جدة")),
    facts(sectors=["sales_retail", "it_software"]),
    facts(sectors=["sales_retail", "healthcare"]),       # legacy raw
])
def test_jobs_hub_with_capsule_fact_enters(capsule_facts):
    rows = seo.hub_sitemap_rows(
        [hub_row(capsule_facts=capsule_facts)], {"jobs"})
    assert "/category/jobs?country_code=SA" in paths(rows)


def test_jobs_hub_single_value_facets_stay_out():
    rows = seo.hub_sitemap_rows([hub_row(capsule_facts=facts(
        district=("حي أ", "حي أ"), city=("الرياض", "الرياض"),
        sectors=["sales_retail", "sales_retail"]))], {"jobs"})
    assert rows == []


def test_non_jobs_hub_projection_is_distinct_via_disclosure():
    rows = seo.hub_sitemap_rows(
        [hub_row(category="cars", capsule_facts=facts())], {"cars"})
    assert "/category/cars?country_code=SA" in paths(rows)


def test_city_page_of_only_jobs_is_not_capsule_gated():
    # The mixed city page builds a non-jobs capsule (category=None),
    # so a jobs-only city with no salary/facet diversity is still
    # indexable as a city — but its city+category jobs page is not.
    row = hub_row(capsule_facts=facts(sectors=["sales_retail"]),
                  city_candidate="sa-ruh")
    found = paths(seo.hub_sitemap_rows([row], {"jobs"}))
    assert "/city/sa-ruh" in found
    assert "/city/sa-ruh/jobs" not in found
    assert "/category/jobs?country_code=SA" not in found


def test_capsule_facts_union_across_merged_rows():
    # Each constituent has one district; the merged page sample has
    # two, so the facet clears only if bounds union on merge.
    rows = seo.hub_sitemap_rows([
        hub_row(n=6, sellers=("a", "b"),
                capsule_facts=facts(district=("حي أ", "حي أ"))),
        hub_row(n=6, sellers=("c", "d"),
                capsule_facts=facts(district=("حي ب", "حي ب"))),
    ], {"jobs"})
    assert "/category/jobs?country_code=SA" in paths(rows)


# ---- capsule parity: landing rows ---------------------------------------
def sector_row(capsule_facts=None, n=9, sellers=("a", "b")):
    row = {"_id": {"country": "SA", "sector": "sales_retail"},
           "n": n, "sellers": list(sellers), "last": "2026-12-09"}
    if capsule_facts is not None:
        row["capsule_facts"] = capsule_facts
    return row


def test_sector_landing_capsule_gate():
    assert seo.landing_sitemap_rows(
        [], [sector_row(facts(sectors=["sales_retail"]))]) == []
    rows = seo.landing_sitemap_rows([], [sector_row(facts(salary_n=2))])
    assert "/jobs/sales_retail?country_code=SA" in paths(rows)
    rows = seo.landing_sitemap_rows(
        [], [sector_row(facts(district=("حي أ", "حي ب")))])
    assert "/jobs/sales_retail?country_code=SA" in paths(rows)


def test_model_landing_projection_is_distinct():
    row = {"_id": {"category": "cars", "country": "SA",
                   "brand": "toyota", "model": "camry"},
           "n": 9, "sellers": ["a", "b", "c"], "last": "2026-12-09",
           "capsule_facts": facts()}
    rows = seo.landing_sitemap_rows([row], [])
    assert "/model/cars/toyota/camry?country_code=SA" in paths(rows)


def test_entry_gate_capsule_facts_directly():
    entry = {"n": 12, "sellers": {"a", "b", "c"},
             "sellers_known": True, "capsule_known": True,
             "capsule_facts_known": True, "capsule_salary_n": 0,
             "capsule_district_min": "حي أ",
             "capsule_district_max": "حي أ",
             "capsule_city_min": None, "capsule_city_max": None,
             "capsule_sectors": {"sales_retail"}}
    gate = seo._entry_gate("jobs-segment", entry, jobs=True,
                           country="SA")
    assert not gate["indexable"]
    assert "no distinct local fact capsule" in gate["reasons"]
    assert seo._entry_gate("city", entry)["indexable"]


# ---- capsule parity: aggregation projection shape -----------------------
def test_aggregation_projects_capsule_facts():
    tail = server._SITEMAP_GROUP_TAIL
    for key in ("capsule_salary_n", "capsule_district_min",
                "capsule_district_max", "capsule_city_min",
                "capsule_city_max", "capsule_sectors"):
        assert key in tail
    salary = str(tail["capsule_salary_n"])
    for field in ("salary_min", "expected_salary_min", "salary_max",
                  "expected_salary_max"):
        assert field in salary
    assert "'bool'" in salary  # _num bool exclusion mirrored
    projected = server._SITEMAP_PROJECT["capsule_facts"]
    assert projected["salary_n"] == "$capsule_salary_n"
    assert projected["sectors"] == {"$slice": ["$capsule_sectors", 16]}
    # Chosen sector mirrors the page facet: subcategory else industry.
    assert "custom_fields.industry" in str(tail["capsule_sectors"])


# ---- capsule parity: counted fallback -----------------------------------
class _Cursor:
    def __init__(self, rows):
        self._rows = rows

    def sort(self, *args):
        return self

    def skip(self, offset):
        return _Cursor(self._rows[offset:])

    def limit(self, n):
        return _Cursor(self._rows[:n])

    async def to_list(self, length=None):
        return list(self._rows)


def _fallback_db(sample):
    class Listings:
        async def distinct(self, field, query):
            return ["jobs"]

        async def count_documents(self, query):
            return 12

        def aggregate(self, pipeline):
            return _Cursor([{"n": 3}])  # distinct sellers

        def find(self, query, projection=None):
            return _Cursor(sample)

    return SimpleNamespace(listings=Listings())


def _job_listing(**fields):
    return {"category": "jobs", "country_code": "SA", "city": "الرياض",
            "district": "حي أ", "subcategory": "sales_retail",
            "custom_fields": fields, "updated_at": "2026-12-09"}


def test_fallback_jobs_hub_needs_capsule_fact(monkeypatch):
    monkeypatch.setattr(server, "db",
                        _fallback_db([_job_listing() for _ in range(12)]))
    rows = asyncio.run(server._fallback_hub_rows())
    assert not any(r["path"].startswith("/category/jobs")
                   for r in rows)
    monkeypatch.setattr(server, "db", _fallback_db(
        [_job_listing(salary_min=5000)] + [_job_listing()] * 11))
    rows = asyncio.run(server._fallback_hub_rows())
    assert "/category/jobs?country_code=SA" in paths(rows)


# ---- nested sitemap index ------------------------------------------------
class _Listings:
    def __init__(self, rows):
        self.rows = rows

    async def count_documents(self, query):
        return len(self.rows)

    def find(self, query, projection=None):
        return _Cursor(self.rows)


def _listing(i):
    return {"id": f"l{i}", "slug": f"s{i}", "title": f"T{i}",
            "updated_at": "2026-12-09T00:00:00+00:00", "images": []}


@pytest.fixture
def nested(monkeypatch):
    # 9 listings, page size 2 -> 5 pages; nested size 2 -> 3 shards.
    monkeypatch.setattr(server, "_SITEMAP_LISTING_PAGE_SIZE", 2)
    monkeypatch.setattr(server, "_SITEMAP_NESTED_INDEX_SIZE", 2)
    monkeypatch.setattr(server, "db", SimpleNamespace(
        listings=_Listings([_listing(i) for i in range(9)])))
    monkeypatch.setattr(server, "_landing_and_report_sitemap_rows",
                        lambda: _empty())
    server._sitemap_cache_invalidate()
    yield
    server._sitemap_cache_invalidate()


async def _empty():
    return []


def test_root_index_nests_beyond_cap(nested):
    xml = asyncio.run(server._build_sitemap_index_xml())
    for shard in (1, 2, 3):
        assert f"/sitemaps/listings-index/{shard}.xml" in xml
    assert "/sitemaps/listings/1.xml" not in xml
    assert "/sitemaps/static.xml" in xml


def test_nested_shard_lists_its_children(nested):
    xml = asyncio.run(server._build_listing_index_shard_xml(1))
    assert "/sitemaps/listings/1.xml" in xml
    assert "/sitemaps/listings/2.xml" in xml
    assert "/sitemaps/listings/3.xml" not in xml
    xml = asyncio.run(server._build_listing_index_shard_xml(3))
    assert "/sitemaps/listings/5.xml" in xml
    assert "/sitemaps/listings/6.xml" not in xml
    with pytest.raises(HTTPException) as beyond:
        asyncio.run(server._build_listing_index_shard_xml(4))
    assert beyond.value.status_code == 404


def test_listing_page_beyond_old_cap_serves_and_beyond_end_404s(nested):
    xml = asyncio.run(server._build_listing_sitemap_xml(5))
    assert xml.count("<url>") == 1
    for page in (6, 10_000):
        with pytest.raises(HTTPException) as beyond:
            asyncio.run(server._build_listing_sitemap_xml(page))
        assert beyond.value.status_code == 404
    # Cached route path agrees, including the nested kind.
    xml = asyncio.run(server._cached_sitemap_document(
        "listings-index", 2))
    assert "/sitemaps/listings/3.xml" in xml
    with pytest.raises(HTTPException):
        asyncio.run(server._cached_sitemap_document("listings", 99))


def test_below_cap_root_is_direct_and_shard_404s(monkeypatch):
    monkeypatch.setattr(server, "_SITEMAP_LISTING_PAGE_SIZE", 2)
    monkeypatch.setattr(server, "_SITEMAP_NESTED_INDEX_SIZE", 2)
    monkeypatch.setattr(server, "db", SimpleNamespace(
        listings=_Listings([_listing(i) for i in range(3)])))
    monkeypatch.setattr(server, "_landing_and_report_sitemap_rows",
                        lambda: _empty())
    server._sitemap_cache_invalidate()
    try:
        xml = asyncio.run(server._build_sitemap_index_xml())
        assert "/sitemaps/listings/1.xml" in xml
        assert "/sitemaps/listings/2.xml" in xml
        assert "listings-index" not in xml
        with pytest.raises(HTTPException):
            asyncio.run(server._build_listing_index_shard_xml(1))
    finally:
        server._sitemap_cache_invalidate()


def test_sitemap_child_cache_is_bounded(nested, monkeypatch):
    monkeypatch.setattr(server, "_SITEMAP_CACHE_MAX_PAGES", 3)
    for page in range(1, 6):
        asyncio.run(server._cached_sitemap_document("listings", page))
    assert len(server._SITEMAP_CACHE["listing_pages"]) <= 3


def test_nested_index_route_registered():
    route_paths = {route.path for route in all_routes(server.app)}
    assert "/sitemaps/listings-index/{shard}.xml" in route_paths
    assert "/api/sitemaps/listings-index/{shard}.xml" in route_paths
