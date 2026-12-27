"""SEO S3 slice A: backend landing engine.

Gate (per-type thresholds + distinct sellers + fact capsule), model /
job-sector routes + bot HTML, sitemap inclusion with reciprocal
hreflang and image entries, orphan prevention, country isolation,
capsule honesty, and the keyword registry's verified S3 routes.
"""
import asyncio
from types import SimpleNamespace

import pytest

import keywords as kw
import seo_surfaces as seo
import server
from fastapi.testclient import TestClient

SITE = "https://www.shaary.net"
BOT = {"user-agent": "Googlebot/2.1"}


@pytest.fixture(autouse=True)
def _isolate_sitemap_caches():
    server._sitemap_cache_invalidate()
    yield
    server._sitemap_cache_invalidate()


def _listing(i, **over):
    base = {
        "id": f"l{i}", "slug": f"listing-{i}", "title": f"كامري {i}",
        "category": "cars", "price": 50000 + i * 1000, "currency": "ر.س",
        "currency_code": "SAR", "city": "الرياض", "city_id": "sa-ruh",
        "country_code": "SA", "status": "active", "user_id": f"u{i % 4}",
        "images": [f"https://img.example/{i}.jpg"],
        "custom_fields": {"brand": "Toyota", "model": "Camry"},
        "updated_at": "2026-12-09T00:00:00+00:00",
    }
    base.update(over)
    return base


# ---- gate ----------------------------------------------------------------
def test_gate_thresholds_above_old_thin_gate_and_configurable():
    assert seo.LANDING_MIN_LISTINGS == {
        "country-category": 10, "city": 10, "city-category": 8,
        "make-model": 8, "city-make-model": 5, "jobs-segment": 8,
        "jobs-city": 5, "answer-cheapest": 8, "answer-best": 8}
    assert all(v > 3 for v in seo.LANDING_MIN_LISTINGS.values())
    env = {"SEO_LANDING_MIN_MAKE_MODEL": "12",
           "SEO_LANDING_MIN_SELLERS_MAKE_MODEL": "4",
           "SEO_LANDING_MIN_JOBS_CITY": "bogus"}
    assert seo.landing_threshold("make-model", env) == 12
    assert seo.landing_min_sellers("make-model", env) == 4
    assert seo.landing_threshold("jobs-city", env) == 5  # fallback


def test_gate_below_above_sellers_and_capsule():
    capsule = {"distinct_local_text": True}
    assert seo.landing_gate("make-model", 0, 0, capsule)["state"] == "empty"
    assert not seo.landing_gate("make-model", 7, 9, capsule)["indexable"]
    assert seo.landing_gate("make-model", 8, 3, capsule)["indexable"]
    # One-seller doorway: enough listings, not a market page.
    thin = seo.landing_gate("make-model", 30, 1, capsule)
    assert not thin["indexable"] and "distinct sellers" in thin["reasons"][0]
    # Templated text without local facts does not index.
    assert not seo.landing_gate(
        "jobs-city", 9, 4, {"distinct_local_text": False})["indexable"]
    # Jobs allow 2 employers (one firm, several roles is legitimate).
    assert seo.landing_gate("jobs-city", 5, 2, capsule)["indexable"]


# ---- catalog slugs / sectors ---------------------------------------------
def test_catalog_slugs_collision_free_and_other_excluded():
    import catalogs
    for category, brands, models in (
            ("cars", catalogs.car_brands(), catalogs.car_models),
            ("phones", catalogs.phone_brands(), catalogs.phone_models)):
        assert len({seo.catalog_slug(b) for b in brands}) == len(brands)
        for brand in brands:
            slugs = [seo.catalog_slug(m) for m in models(brand)]
            assert len(set(slugs)) == len(slugs), (category, brand)
    # S24 vs S24+ are different models with different slugs.
    assert seo.resolve_model("phones", "samsung", "galaxy-s24") == \
        ("Samsung", "Galaxy S24")
    assert seo.resolve_model("phones", "samsung", "galaxy-s24-plus") == \
        ("Samsung", "Galaxy S24+")
    assert seo.resolve_model("cars", "other", "other") is None
    assert seo.resolve_model("cars", "toyota", "nope") is None
    assert len(seo.model_index()) == 719


def test_canonical_model_value_legacy_variants():
    assert seo.canonical_model_value("cars", "تويوتا", "Camry") == \
        ("Toyota", "Camry")
    assert seo.canonical_model_value("cars", "toyota", "camry") == \
        ("Toyota", "Camry")
    # Legacy Arabic model names are not guessed.
    assert seo.canonical_model_value("cars", "تويوتا", "كامري") is None
    assert seo.canonical_model_value("cars", "Toyota", "Other") is None


def test_sector_resolution_and_ambiguous_industry():
    assert seo.resolve_sector("drivers_logistics") == "drivers_logistics"
    assert seo.resolve_sector("it") == "it_software"  # legacy industry
    # manufacturing maps to 3 sectors: never guess one.
    assert seo.resolve_sector("manufacturing") is None
    assert seo.sector_industry_values("technicians_crafts") == []
    assert seo.sector_industry_values("it_software") == ["it"]
    assert len(seo.job_sectors()) == 22


def test_dialect_headings():
    assert seo.model_heading_ar("cars", "Toyota", "Camry", "EG") == \
        "عربيات Toyota Camry للبيع في مصر"
    assert seo.model_heading_ar("phones", "Apple", "iPhone 13", "EG") == \
        "موبايلات Apple iPhone 13 للبيع في مصر"
    assert seo.model_heading_ar("phones", "Apple", "iPhone 13", "SA",
                                city_name="الرياض") == \
        "جوالات Apple iPhone 13 للبيع في الرياض"
    assert "وظائف" in seo.sector_heading_ar("drivers_logistics", "SA")


# ---- fact capsule honesty --------------------------------------------------
def test_capsule_price_honesty():
    sample = [_listing(i) for i in range(6)]
    sample += [
        _listing(90, price=1, custom_fields={"price_mode": "on_request"}),
        _listing(91, price=0, custom_fields={"price_mode": "free"}),
        _listing(92, price=10, listing_format="auction",
                 custom_fields={"brand": "Toyota", "model": "Camry"}),
    ]
    capsule = seo.fact_capsule("make-model", 9, sample, "SA",
                               "السعودية", category="cars")
    # Only the 6 honestly-priced listings feed range/median.
    assert capsule["stats"]["n"] == 6
    assert capsule["stats"]["min"] == 50000
    assert capsule["free_count"] == 1
    assert capsule["on_request_count"] == 2
    assert "مجانيًا" in capsule["text_ar"]


def test_capsule_no_stats_below_min_priced_and_truncation_label():
    sample = [_listing(i) for i in range(4)]
    capsule = seo.fact_capsule("make-model", 40, sample, "SA",
                               "السعودية", category="cars")
    assert capsule["stats"] is None  # 4 priced < CAPSULE_MIN_PRICED
    sample = [_listing(i) for i in range(10)]
    capsule = seo.fact_capsule("make-model", 40, sample, "SA",
                               "السعودية", category="cars")
    assert capsule["truncated"] and "بين أحدث 10" in capsule["text_ar"]


def test_capsule_jobs_salary_never_listing_price():
    sample = [
        {"id": str(i), "title": "سائق", "category": "jobs",
         "price": 999999, "city": "الرياض",
         "custom_fields": {"salary_min": 4000 + i * 100,
                           "salary_max": 6000 + i * 100},
         "updated_at": "2026-12-09T00:00:00+00:00"}
        for i in range(6)]
    capsule = seo.fact_capsule("jobs-city", 6, sample, "SA", "الرياض",
                               category="jobs")
    assert capsule["stats"]["kind"] == "salary"
    assert capsule["stats"]["min"] == 4000
    assert capsule["stats"]["max"] == 6500
    assert "999" not in capsule["text_ar"]
    assert "الرواتب الشهرية المعلنة" in capsule["text_ar"]
    # No salary disclosed -> no invented figure.
    sample[0]["custom_fields"] = {}
    for item in sample:
        item["custom_fields"] = {}
    capsule = seo.fact_capsule("jobs-city", 6, sample, "SA", "الرياض",
                               category="jobs")
    assert capsule["stats"] is None
    assert "تُحدد بعد المقابلة" in capsule["text_ar"]


# ---- landing HTML ----------------------------------------------------------
def _capsule(count=12):
    return seo.fact_capsule(
        "make-model", count, [_listing(i) for i in range(10)], "SA",
        "السعودية", category="cars",
        facet_groups=[("المدن الأكثر ظهورًا",
                       [("الرياض", 7), ("جدة", 3)])])


def test_landing_html_indexable_hreflang_alt_itemlist():
    html = seo.landing_seo_html(
        SITE, page_type="make-model",
        heading="سيارات Toyota Camry للبيع في السعودية",
        canonical_path="/model/cars/toyota/camry?country_code=SA",
        country="SA", count=12, listings=[_listing(1)],
        listing_url_of=lambda l: f"{SITE}/listing/{l['slug']}",
        capsule=_capsule(), distinct_sellers=4,
        alternates=[("ar-SA", f"{SITE}/model/cars/toyota/camry?country_code=SA"),
                    ("ar-EG", f"{SITE}/model/cars/toyota/camry?country_code=EG")],
        link_blocks=[("موديلات أخرى",
                      [("Toyota Corolla", f"{SITE}/model/cars/toyota/corolla"
                                         "?country_code=SA")])])
    assert 'content="index, follow' in html
    assert 'hreflang="ar-SA"' in html and 'hreflang="ar-EG"' in html
    assert 'hreflang="ar-KW"' not in html  # no doorway alternates
    assert 'hreflang="x-default"' in html
    assert '"@type": "ItemList"' in html
    assert 'alt="كامري 1' in html
    assert "fact-capsule" in html and "الوسيط" in html
    assert "/model/cars/toyota/corolla" in html


def test_landing_html_thin_noindex():
    html = seo.landing_seo_html(
        SITE, page_type="make-model", heading="x",
        canonical_path="/model/cars/toyota/camry?country_code=SA",
        country="SA", count=5, listings=[],
        listing_url_of=lambda l: SITE, capsule=_capsule(5),
        distinct_sellers=4, alternates=[])
    assert 'content="noindex, follow"' in html
    assert 'hreflang="ar-SA"' not in html


# ---- sitemap rows ------------------------------------------------------------
def _model_row(country, city_id, n, sellers, brand="Toyota",
               model="Camry", category="cars"):
    return {"_id": {"category": category, "country": country,
                    "city_id": city_id, "brand": brand, "model": model},
            "n": n, "sellers": sellers, "last": "2026-12-09T00:00:00Z",
            "image": "https://img.example/x.jpg",
            "image_title": "كامري في الرياض"}


def test_landing_sitemap_rows_gate_alternates_images_isolation():
    rows = seo.landing_sitemap_rows([
        _model_row("SA", "sa-ruh", 9, ["a", "b", "c"]),
        _model_row("SA", "sa-jed", 4, ["d", "e"]),       # city thin (<5)
        _model_row("EG", "eg-c-01", 10, ["a", "b", "c", "d"]),
        _model_row("KW", "kw-ku-01", 3, ["a", "b", "c"]),  # country thin
        # Stored variants merge into the SA country total.
        _model_row("SA", None, 2, ["z"], brand="تويوتا", model="camry"),
    ], [])
    paths = {row["path"]: row for row in rows}
    assert "/model/cars/toyota/camry?country_code=SA" in paths
    assert paths["/model/cars/toyota/camry?country_code=SA"]["n"] == 15
    assert "/city/sa-ruh/model/cars/toyota/camry" in paths
    assert "/city/sa-jed/model/cars/toyota/camry" not in paths
    assert "/model/cars/toyota/camry?country_code=KW" not in paths
    # Reciprocal hreflang: SA and EG list the same indexable set.
    sa_alts = dict(paths["/model/cars/toyota/camry?country_code=SA"]["alternates"])
    eg_alts = dict(paths["/model/cars/toyota/camry?country_code=EG"]["alternates"])
    assert sa_alts == eg_alts
    assert set(sa_alts) == {"ar-SA", "ar-EG"}
    # Image sitemap entry carries alt-equivalent title.
    assert paths["/city/sa-ruh/model/cars/toyota/camry"]["images"] == [
        ("https://img.example/x.jpg", "كامري في الرياض")]
    # Isolation: EG row never merges into SA counts.
    assert paths["/model/cars/toyota/camry?country_code=EG"]["n"] == 10


def test_landing_sitemap_sector_rows_and_ambiguous_industry():
    def sector_row(country, city_id, sector, n, sellers):
        return {"_id": {"country": country, "city_id": city_id,
                        "sector": sector},
                "n": n, "sellers": sellers, "last": "2026-12-09",
                "image": None, "image_title": None}
    rows = seo.landing_sitemap_rows([], [
        sector_row("SA", "sa-ruh", "drivers_logistics", 6, ["a", "b"]),
        sector_row("SA", "sa-jed", "drivers_logistics", 4, ["c", "d"]),
        sector_row("SA", "sa-ruh", "manufacturing", 50,
                   ["a", "b", "c"]),  # ambiguous: never assigned
        sector_row("EG", "eg-c-01", "it", 9, ["a", "b"]),  # legacy industry
    ])
    paths = {row["path"] for row in rows}
    assert "/jobs/drivers_logistics?country_code=SA" in paths
    assert "/city/sa-ruh/jobs/drivers_logistics" in paths
    assert "/city/sa-jed/jobs/drivers_logistics" not in paths
    assert "/jobs/it_software?country_code=EG" in paths
    assert not any("manufacturing" in p or "technicians" in p
                   for p in paths)


def test_hub_sitemap_rows_sellers_gate_and_non_prefix_city():
    rows = [{"_id": {"category": "cars", "country": "EG",
                     "city_id": "suz-sue"},
             "n": 12, "last": "2026-12-09", "sellers": ["only-one"]}]
    # 12 listings from one seller: no indexable hub/city page.
    assert seo.hub_sitemap_rows(rows, {"cars"}) == []
    rows[0]["sellers"] = ["a", "b", "c"]
    paths = {row["path"] for row in seo.hub_sitemap_rows(rows, {"cars"})}
    # suz-sue (Suez) has no eg- prefix but is a real EG adm2 node.
    assert "/city/suz-sue" in paths and "/city/suz-sue/cars" in paths


def test_orphan_prevention_child_links_only_indexable():
    children = [("A", "/a", 20, 5), ("B", "/b", 4, 5), ("C", "/c", 9, 1)]
    links = seo.indexable_child_links(children, "make-model")
    assert links == [("A", "/a")]  # thin + one-seller children unlinked


# ---- keyword registry --------------------------------------------------------
def test_keywords_s3_types_verified_not_planned():
    for page_type in ("city-category", "make-model", "city-make-model",
                      "jobs-segment", "jobs-city"):
        assert page_type not in kw.PLANNED_PAGE_TYPES
    assert set(kw.PLANNED_PAGE_TYPES) == {
        "price-band", "district-category", "guide", "facet",
        "listing-template"}
    problems, _ = kw.validate_registry(kw.load_registry())
    assert problems == []


def _kw_row(**over):
    row = {"keyword_ar": "كامري للبيع في الرياض", "keyword_en": None,
           "country": "SA", "category_key": "cars",
           "subcategory_key": "cars_used", "city": "sa-ruh",
           "intent": "transactional", "evidence_class": "autocomplete",
           "evidence_source": "test", "evidence_date": "2026-12-10",
           "target_page": "/city/sa-ruh/model/cars/toyota/camry",
           "status": "approved", "dialect_of": None,
           "page_type": "city-make-model", "dialect": "gulf"}
    row.update(over)
    return row


def test_keywords_validator_s3_targets():
    problems, _ = kw.validate_registry([_kw_row()])
    assert problems == []  # approved S3 row with evidence is publishable
    # Invented city slug / model / sector are hard failures.
    for over in ({"city": "sa-invented",
                  "target_page": "/city/sa-invented/model/cars/toyota/camry"},
                 {"target_page": "/city/sa-ruh/model/cars/toyota/nope"},
                 {"page_type": "jobs-city", "category_key": "jobs",
                  "subcategory_key": None,
                  "target_page": "/city/sa-ruh/jobs/nope"}):
        problems, _ = kw.validate_registry([_kw_row(**over)])
        assert problems, over
    # Page type must match its route; country isolation on model page.
    problems, _ = kw.validate_registry([_kw_row(
        page_type="make-model", city=None,
        target_page="/model/cars/toyota/camry?country_code=EG")])
    assert problems
    # Planned types still cannot be approved.
    problems, _ = kw.validate_registry([_kw_row(
        page_type="facet", city=None,
        target_page="/category/cars?country_code=SA")])
    assert problems


# ---- server routes -----------------------------------------------------------
class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *a, **k):
        return self

    def skip(self, n):
        return self

    def limit(self, n):
        return self

    async def to_list(self, length=None):
        return self.rows


class _FakeListings:
    def __init__(self, count, sample, sellers=4, model_rows=None,
                 sector_rows=None):
        self.count, self.sample, self.sellers = count, sample, sellers
        self.model_rows = model_rows or []
        self.sector_rows = sector_rows or []
        self.queries = []

    async def count_documents(self, query):
        self.queries.append(query)
        return self.count

    def find(self, query, projection=None):
        self.queries.append(query)
        return _Cursor(self.sample)

    def aggregate(self, pipeline):
        group = next((stage["$group"] for stage in pipeline
                      if "$group" in stage), {})
        group_id = group.get("_id")
        if group_id == "$user_id":
            return _Cursor([{"n": self.sellers}] if self.sellers else [])
        if isinstance(group_id, dict) and "brand" in group_id:
            # Candidate aggregation returns model_rows; the name-only
            # aggregation (city_only group) returns nothing here.
            return _Cursor([] if "city_only" in group_id
                           else self.model_rows)
        if isinstance(group_id, dict) and "sector" in group_id:
            return _Cursor([] if "city_only" in group_id
                           else self.sector_rows)
        return _Cursor([])


class _FakeLocations:
    def find(self, query):
        async def gen():
            if False:
                yield {}
        return gen()


def _client(monkeypatch, listings):
    monkeypatch.setattr(server, "db", SimpleNamespace(
        listings=listings, locations=_FakeLocations()))
    server._LANDING_SITEMAP_CACHE.update({"rows": None, "ts": 0.0})
    monkeypatch.setattr(server, "_frontend_shell_for_listing",
                        lambda: _shell())
    return TestClient(server.app, raise_server_exceptions=False)


async def _shell():
    return "<html><body>SPA shell</body></html>"


def test_model_route_indexable_bot_html(monkeypatch):
    sample = [_listing(i) for i in range(12)]
    listings = _FakeListings(
        12, sample, sellers=4,
        model_rows=[_model_row("SA", "sa-ruh", 9, ["a", "b", "c"]),
                    _model_row("EG", "eg-c-01", 10, ["a", "b", "c"]),
                    _model_row("SA", "sa-ruh", 9, ["a", "b", "c"],
                               model="Corolla")])
    client = _client(monkeypatch, listings)
    resp = client.get("/model/cars/toyota/camry?country_code=SA", headers=BOT)
    assert resp.status_code == 200
    assert 'content="index, follow' in resp.text
    assert "سيارات Toyota Camry للبيع في السعودية" in resp.text
    assert 'hreflang="ar-SA"' in resp.text
    assert 'hreflang="ar-EG"' in resp.text
    assert 'hreflang="ar-KW"' not in resp.text
    assert "الوسيط" in resp.text and 'alt="كامري' in resp.text
    # Internal links: city variant + sibling model (orphan prevention).
    assert "/city/sa-ruh/model/cars/toyota/camry" in resp.text
    assert "/model/cars/toyota/corolla?country_code=SA" in resp.text
    # Human gets the SPA shell at the same URL.
    human = client.get("/model/cars/toyota/camry?country_code=SA")
    assert "SPA shell" in human.text


def test_model_route_thin_zero_and_invalid(monkeypatch):
    client = _client(monkeypatch, _FakeListings(
        5, [_listing(i) for i in range(5)], sellers=4))
    resp = client.get("/model/cars/toyota/camry?country_code=SA", headers=BOT)
    assert resp.status_code == 200
    assert 'content="noindex, follow"' in resp.text
    assert resp.headers.get("x-robots-tag") == "noindex, follow"

    client = _client(monkeypatch, _FakeListings(0, [], sellers=0))
    assert client.get("/model/cars/toyota/camry?country_code=SA",
                      headers=BOT).status_code == 404
    human = client.get("/model/cars/toyota/camry?country_code=SA")
    assert human.status_code == 200 and "SPA shell" in human.text

    client = _client(monkeypatch, _FakeListings(12, [_listing(1)]))
    assert client.get("/model/cars/toyota/nope?country_code=SA",
                      headers=BOT).status_code == 404
    assert client.get("/model/cars/toyota/camry?country_code=XX",
                      headers=BOT).status_code == 404
    redirect = client.get("/model/cars/Toyota/Camry?country_code=SA",
                          headers=BOT, follow_redirects=False)
    assert redirect.status_code == 301
    assert redirect.headers["location"] == \
        "/model/cars/toyota/camry?country_code=SA"


def test_jobs_sector_route_salary_capsule_and_alias(monkeypatch):
    sample = [{
        "id": str(i), "slug": f"job-{i}", "title": f"سائق {i}",
        "category": "jobs", "subcategory": "drivers_logistics",
        "price": 999999, "city": "الرياض", "city_id": "sa-ruh",
        "country_code": "SA", "user_id": f"u{i % 3}", "images": [],
        "custom_fields": {"salary_min": 4000, "salary_max": 6000},
        "updated_at": "2026-12-09T00:00:00+00:00"} for i in range(10)]
    client = _client(monkeypatch, _FakeListings(10, sample, sellers=3))
    resp = client.get("/jobs/drivers_logistics?country_code=SA",
                      headers=BOT)
    assert resp.status_code == 200
    assert 'content="index, follow' in resp.text
    assert "الرواتب الشهرية المعلنة" in resp.text and "999" not in resp.text
    # Legacy industry alias 301s; ambiguous industry 404s.
    redirect = client.get("/jobs/it?country_code=SA", headers=BOT,
                          follow_redirects=False)
    assert redirect.status_code == 301
    assert "/jobs/it_software" in redirect.headers["location"]
    assert client.get("/jobs/manufacturing?country_code=SA",
                      headers=BOT).status_code == 404


def test_city_model_and_jobs_city_routes(monkeypatch):
    sample = [_listing(i) for i in range(6)]
    client = _client(monkeypatch, _FakeListings(6, sample, sellers=3))
    resp = client.get("/city/sa-ruh/model/cars/toyota/camry", headers=BOT)
    assert resp.status_code == 200
    assert 'content="index, follow' in resp.text  # city-model gate = 5
    assert "في الرياض" in resp.text
    assert client.get("/city/nope-404/model/cars/toyota/camry",
                      headers=BOT).status_code == 404

    jobs = [dict(_listing(i), category="jobs",
                 subcategory="drivers_logistics",
                 custom_fields={"salary_min": 4000, "salary_max": 6000})
            for i in range(6)]
    client = _client(monkeypatch, _FakeListings(6, jobs, sellers=2))
    resp = client.get("/city/sa-ruh/jobs/drivers_logistics", headers=BOT)
    assert resp.status_code == 200
    assert 'content="index, follow' in resp.text


def test_city_node_non_prefix_id_resolves(monkeypatch):
    _client(monkeypatch, _FakeListings(0, []))
    node = asyncio.run(server._city_node("suz-sue"))
    assert node and node["country_code"] == "EG"
    assert node["level"] == "adm2"


def test_landing_queries_country_isolated():
    query = server._model_listing_query("cars", "Toyota", "Camry", "EG")
    assert "EG" in str(query) and "SA" not in str(query)
    query = server._sector_listing_query("drivers_logistics", "KW")
    assert "KW" in str(query)
    # Ambiguous industry never enters a sector query.
    query = server._sector_listing_query("technicians_crafts", "SA")
    assert "manufacturing" not in str(query)


def test_landing_data_endpoint_matches_bot_gate(monkeypatch):
    sample = [_listing(i) for i in range(12)]
    listings = _FakeListings(
        12, sample, sellers=4,
        model_rows=[_model_row("SA", "sa-ruh", 9, ["a", "b", "c"]),
                    _model_row("EG", "eg-c-01", 10, ["a", "b", "c"]),
                    _model_row("SA", "sa-ruh", 9, ["a", "b", "c"],
                               model="Corolla")])
    client = _client(monkeypatch, listings)
    resp = client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "camry", "country_code": "SA"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["canonical_path"] == \
        "/model/cars/toyota/camry?country_code=SA"
    assert data["count"] == 12 and data["distinct_sellers"] == 4
    assert data["gate"]["indexable"] is True
    assert data["price_median"] is not None
    assert sorted(data["available_languages"]) == ["ar-EG", "ar-SA"]
    assert data["siblings"]["models"]
    assert data["siblings"]["cities"]
    # Phase B edge split (edge_cache.edge_policy via the header-policy
    # middleware): the handler's pinned "public, max-age=60" is split
    # into a revalidating browser header (max-age=0 + SWR) and the
    # 60s TTL moved to CDN-Cache-Control for the edge. The payload is
    # aggregate-only (counts/medians/gate, no seller phone/personal
    # data) and the market is pinned in the query string, so shared
    # edge caching is the intended contract -- not the raw handler
    # header the pre-edge test asserted.
    assert resp.headers["cache-control"] == (
        "public, max-age=0, s-maxage=60, stale-while-revalidate=300, "
        "stale-if-error=3600")
    assert resp.headers["cdn-cache-control"] == (
        "public, max-age=60, stale-while-revalidate=300, "
        "stale-if-error=3600")
    assert "cc:SA" in resp.headers["cache-tag"]
    # The split must never promote the unsafe variants: an unpinned
    # request (country from geo/cookie/default, so one URL serves
    # different markets) stays private/no-store with no edge header,
    # and an authenticated pinned request is downgraded to
    # private/no-cache, also with no edge header.
    unpinned = client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "camry"})
    assert unpinned.status_code == 200
    assert unpinned.headers["cache-control"] == "private, no-store"
    assert "cdn-cache-control" not in unpinned.headers
    authed = client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "camry", "country_code": "SA"},
        headers={"Authorization": "Bearer test-token"})
    assert authed.status_code == 200
    assert authed.headers["cache-control"] == "private, no-cache"
    assert "cdn-cache-control" not in authed.headers
    assert "cache-tag" not in authed.headers

    # Invalid explicit country / city-country mismatch never falls
    # back into another market.
    assert client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "camry", "country_code": "XX"}).status_code == 404
    assert client.get("/api/seo/landing", params={
        "type": "city-make-model", "category": "cars",
        "brand": "toyota", "model": "camry", "city_id": "sa-ruh",
        "country_code": "EG"}).status_code == 404
    assert client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "nope", "country_code": "SA"}).status_code == 404


# ---- S3 closure re-review regressions -------------------------------------
def test_capsule_never_pools_periods_or_currencies():
    jobs = [{"category": "jobs", "custom_fields": {
        "salary_min": v, "salary_max": v, "salary_period": period,
        "salary_currency": cur}}
        for v, period, cur in [(4000, "monthly", "SAR"),
                               (5000, "monthly", "SAR"),
                               (6000, "monthly", "SAR"),
                               (7000, "monthly", "SAR"),
                               (8000, "monthly", "SAR"),
                               (120000, "annual", "SAR"),
                               (50, "hourly", "USD"),
                               (9000, "monthly", "EGP")]]
    capsule = seo.fact_capsule("jobs-segment", 8, jobs, "SA",
                               "السعودية", category="jobs")
    assert capsule["stats"]["n"] == 5
    assert capsule["stats"]["max"] == 8000
    assert capsule["stats"]["period"] == "monthly"
    assert "شهريًا" in capsule["text_ar"]

    cars = [_listing(i) for i in range(5)] + [
        _listing(90, price=900000, currency="ج.م", currency_code="EGP"),
        _listing(91, price=100, currency="$", currency_code="USD")]
    capsule = seo.fact_capsule("make-model", 7, cars, "SA",
                               "السعودية", category="cars")
    assert capsule["stats"]["n"] == 5
    assert capsule["stats"]["max"] == 54000

    services = [{"category": "services", "price": v,
                 "custom_fields": {"pricing_type": period}}
                for v, period in [(100, "hourly"), (200, "per_visit"),
                                  (3000, "monthly"), (150, "hourly"),
                                  (250, "per_visit"), (4000, "monthly")]]
    capsule = seo.fact_capsule("city-category", 6, services, "SA",
                               "الرياض", category="services")
    assert capsule["stats"] is None  # mixed periods: no pooled median
    assert "بسعر بداية معلن" in capsule["text_ar"]
    assert capsule["distinct_local_text"]


def test_auction_never_free_and_llms_patterns_real():
    auction = _listing(1, price=10, listing_format="auction",
                       custom_fields={"price_mode": "free"})
    assert seo.price_text_ar(auction).startswith("مزاد")
    capsule = seo.fact_capsule("make-model", 1, [auction], "SA",
                               "السعودية", category="cars")
    assert capsule["free_count"] == 0
    assert capsule["on_request_count"] == 1
    for text in (seo.llms_txt("https://x.test", []),
                 seo.llms_full_txt("https://x.test", [])):
        assert "/model/{cars|phones}/" in text
        assert "/city/{city_id}/model/" in text
        assert "x.test/{cars|phones}/" not in text


def test_sitemap_rows_expand_stored_variants_and_city_scope():
    # Brand under legacy key, model under legacy key, city via
    # candidate unwind: the page query counts it, so must sitemap.
    rows = seo.landing_sitemap_rows([{
        "_id": {"category": "cars", "country": "SA",
                "city_candidate": "sa-ruh", "brand": "Other",
                "make": "Toyota", "model": None,
                "car_model": "Camry"},
        "n": 6, "sellers": ["a", "b"], "last": "2026-12-09",
        "image": "https://img.example/x.jpg", "image_title": "كامري"}], [])
    paths = {row["path"]: row for row in rows}
    assert "/city/sa-ruh/model/cars/toyota/camry" in paths
    # City-scope alternates: ar self, matching bot HTML.
    assert paths["/city/sa-ruh/model/cars/toyota/camry"]["alternates"] == [
        ("ar", "/city/sa-ruh/model/cars/toyota/camry")]
    # Sector via industry while subcategory says something else, and
    # legacy job_offer subcategory -> general_jobs.
    rows = seo.landing_sitemap_rows([], [
        {"_id": {"country": "SA", "city_candidate": None,
                 "sector": "general_jobs", "industry": "it"},
         "n": 9, "sellers": ["a", "b"], "last": "2026-12-09",
         "image": None, "image_title": None},
        {"_id": {"country": "SA", "city_candidate": "sa-ruh",
                 "sector": "job_offer", "industry": None},
         "n": 6, "sellers": ["a", "b"], "last": "2026-12-09",
         "image": None, "image_title": None}])
    paths = {row["path"] for row in rows}
    assert "/jobs/it_software?country_code=SA" in paths
    assert "/jobs/general_jobs?country_code=SA" in paths
    assert "/city/sa-ruh/jobs/general_jobs" in paths
    # Legacy name-only city listings resolve via the verified name map.
    rows = seo.hub_sitemap_rows([{
        "_id": {"category": "cars", "country": "SA",
                "city_name": "الرياض", "city_id": None, "city_only": 1},
        "n": 12, "sellers": ["a", "b", "c"], "last": "2026-12-09",
        "image": "https://img.example/x.jpg", "image_title": "سيارة"}],
        {"cars"}, city_name_ids={"SA": {"الرياض": ["sa-ruh"]}})
    paths = {row["path"]: row for row in rows}
    assert "/city/sa-ruh" in paths and "/city/sa-ruh/cars" in paths
    assert "/category/cars?country_code=SA" not in paths  # city scope only
    assert paths["/city/sa-ruh"]["images"]


def test_keywords_canonical_targets_only():
    for over in ({"page_type": "make-model", "city": None,
                  "target_page": "/model/cars/Toyota/Camry?country_code=SA"},
                 {"page_type": "city-category",
                  "target_page": "/city/sa-ruh/cars?country_code=SA"}):
        problems, _ = kw.validate_registry([_kw_row(**over)])
        assert problems, over


def test_landing_endpoint_combo_validation(monkeypatch):
    client = _client(monkeypatch, _FakeListings(
        12, [_listing(i) for i in range(12)], sellers=4))
    # make-model + city_id is a different page/gate: 404, not a
    # country-gate verdict for a city page.
    assert client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "camry", "city_id": "sa-ruh"}).status_code == 404
    assert client.get("/api/seo/landing", params={
        "type": "city-make-model", "category": "cars",
        "brand": "toyota", "model": "camry"}).status_code == 404
    assert client.get("/api/seo/landing", params={
        "type": "country-category", "category": "cars",
        "city_id": "sa-ruh", "country_code": "SA"}).status_code == 404


def test_casing_redirects_one_hop(monkeypatch):
    client = _client(monkeypatch, _FakeListings(
        12, [_listing(i) for i in range(12)], sellers=4))
    for url, location in [
            ("/model/CARS/toyota/camry?country_code=SA",
             "/model/cars/toyota/camry?country_code=SA"),
            ("/model/cars/toyota/camry?country_code=sa",
             "/model/cars/toyota/camry?country_code=SA"),
            ("/city/SA-RUH/model/cars/toyota/camry",
             "/city/sa-ruh/model/cars/toyota/camry"),
            ("/city/SA-RUH", "/city/sa-ruh"),
            ("/city/sa-ruh/CARS", "/city/sa-ruh/cars"),
            ("/category/CARS?country_code=sa",
             "/category/cars?country_code=SA"),
            ("/jobs/IT?country_code=SA",
             "/jobs/it_software?country_code=SA")]:
        resp = client.get(url, headers=BOT, follow_redirects=False)
        assert resp.status_code == 301, url
        assert resp.headers["location"] == location, url


def test_indexable_page_always_has_hreflang(monkeypatch):
    # No sitemap rows at all (stale cache): indexable bot page and
    # endpoint still emit a self hreflang, never an empty set.
    client = _client(monkeypatch, _FakeListings(
        12, [_listing(i) for i in range(12)], sellers=4))
    resp = client.get("/model/cars/toyota/camry?country_code=SA",
                      headers=BOT)
    assert 'hreflang="ar-SA"' in resp.text
    data = client.get("/api/seo/landing", params={
        "type": "make-model", "category": "cars", "brand": "toyota",
        "model": "camry", "country_code": "SA"}).json()
    assert data["available_languages"] == ["ar-SA"]
    # Thin page: x-default only, no hreflang to a noindex page.
    client = _client(monkeypatch, _FakeListings(
        5, [_listing(i) for i in range(5)], sellers=4))
    resp = client.get("/model/cars/toyota/camry?country_code=SA",
                      headers=BOT)
    assert 'hreflang="ar-SA"' not in resp.text
    assert 'hreflang="x-default"' in resp.text


def test_trailing_slash_301_not_307(monkeypatch):
    client = _client(monkeypatch, _FakeListings(
        12, [_listing(i) for i in range(12)], sellers=4))
    for path, target in (
            ("/model/cars/toyota/camry/?country_code=SA",
             "/model/cars/toyota/camry?country_code=SA"),
            ("/city/sa-ruh/", "/city/sa-ruh"),
            ("/category/cars/?country_code=SA",
             "/category/cars?country_code=SA")):
        r = client.get(path, headers={"user-agent": "Googlebot"},
                       follow_redirects=False)
        assert r.status_code == 301, path
        assert r.headers["location"].endswith(target), path
