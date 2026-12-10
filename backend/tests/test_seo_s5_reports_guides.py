"""SEO S5 slice A: market price reports + buying guides.

Reports publish median/mean/quartiles from our own dated listings
only above an exact priced-sample gate (page == link == sitemap
gate); below it no median is claimed anywhere. Guides are original
dated Arabic editorial content, brand-published, with truthful
Article/FAQ/HowTo schema and bot/human/markdown parity.
"""
import json
import re
from types import SimpleNamespace

from fastapi.testclient import TestClient

import seo_guides as guides
import seo_surfaces as seo
import server

SITE = "https://www.alhraj.online"
BOT = {"user-agent": "OAI-SearchBot/1.0"}


def _listing(i, **over):
    base = {
        "id": f"l{i}", "slug": f"listing-{i}", "title": f"كامري {i}",
        "description": "وصف", "category": "cars",
        "subcategory": "sedan",
        "price": 50000 + i * 1000, "currency": "ر.س",
        "currency_code": "SAR", "city": "الرياض", "city_id": "sa-ruh",
        "district": "الملقا" if i % 2 else "النرجس",
        "country_code": "SA", "status": "active",
        "user_id": f"u{i % 6}", "views": 100 - i,
        "images": [f"https://img.example/{i}.jpg"],
        "custom_fields": {"brand": "Toyota", "model": "Camry",
                          "year": 2020 + i % 5},
        "created_at": "2026-12-09T00:00:00+00:00",
        "updated_at": "2026-12-09T00:00:00+00:00",
    }
    base.update(over)
    return base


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
        return [dict(row) for row in self.rows]


class _FakeListings:
    """Counts distinguish the priced gate query ($expr currency
    mirror) from scope/window counts, like the real queries."""

    def __init__(self, sample, total=None, priced_total=None,
                 sellers=6, agg_rows=None):
        self.sample = sample
        self.total = len(sample) if total is None else total
        self.priced_total = (self.total if priced_total is None
                             else priced_total)
        self.sellers = sellers
        self.agg_rows = agg_rows

    async def count_documents(self, query):
        if "$expr" in repr(query):
            return self.priced_total
        return self.total

    def find(self, query, projection=None):
        return _Cursor(self.sample)

    async def find_one(self, query, projection=None):
        return dict(self.sample[0]) if self.sample else None

    def aggregate(self, pipeline):
        group = next((stage["$group"] for stage in pipeline
                      if "$group" in stage), {})
        if group.get("_id") == "$user_id":
            return _Cursor([{"n": self.sellers}]
                           if self.sellers else [])
        if self.agg_rows is not None:
            return _Cursor(self.agg_rows(pipeline, group))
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
    server._sitemap_cache_invalidate()

    async def _shell():
        return "<html><body>SPA shell</body></html>"
    monkeypatch.setattr(server, "_frontend_shell_for_listing",
                        lambda: _shell())
    return TestClient(server.app, raise_server_exceptions=False)


def _schema_blocks(html):
    match = re.search(
        r'<script type="application/ld\+json">(.*?)</script>',
        html, re.S)
    return json.loads(match.group(1)) if match else []


# ---- report gate / stats honesty -----------------------------------------
def test_report_gate_thresholds_and_fail_closed_sellers():
    assert seo.market_report_gate(20, 5)["indexable"]
    assert not seo.market_report_gate(19, 9)["indexable"]
    assert not seo.market_report_gate(30, 4)["indexable"]
    # Unknown sellers never publish a "market" median.
    assert not seo.market_report_gate(30, None)["indexable"]
    assert seo.market_report_gate(0, 0)["state"] == "empty"
    env = {"SEO_REPORT_MIN_PRICED": "10",
           "SEO_REPORT_MIN_SELLERS": "3"}
    assert seo.market_report_gate(10, 3, env)["indexable"]
    bad = {"SEO_REPORT_MIN_PRICED": "x",
           "SEO_REPORT_MIN_SELLERS": "0"}
    assert seo.report_thresholds(bad) == (20, 5)


def test_report_stats_exclude_non_buy_prices():
    sample = [_listing(i) for i in range(10)]
    sample += [
        _listing(90, category="auctions", price=1000),
        _listing(91, price=0,
                 custom_fields={"price_mode": "free"}),
        _listing(92, price=0,
                 custom_fields={"price_mode": "on_request"}),
        _listing(93, price=9000, currency="ج.م",
                 currency_code="EGP"),
        _listing(94, price=60000,
                 custom_fields={"brand": "Toyota",
                                "model": "Camry",
                                "price_mode": "negotiable"}),
    ]
    stats = seo.market_report_stats(sample, "SA")
    assert stats["priced_n"] == 11
    assert stats["auction_n"] == 1 and stats["free_n"] == 1
    assert stats["on_request_n"] == 1 and stats["foreign_n"] == 1
    assert stats["median"] == 55000
    assert stats["p25"] is not None and stats["p75"] is not None
    assert stats["currency_code"] == "SAR"


def test_report_breakdown_group_median_needs_sample():
    breakdowns = seo.market_report_breakdown([
        ("حسب المدينة", [
            ("الرياض", [(50000, f"u{i}") for i in range(6)], 8),
            ("جدة", [(60000, f"u{i}") for i in range(3)], 4),
            ("الخبر", [(70000, "one-seller")] * 6, 6),
            ("الدمام", [], 2)])])
    rows = {row["label"]: row for row in breakdowns[0]["rows"]}
    assert rows["الرياض"]["median"] == 50000
    assert rows["جدة"]["median"] is None  # <5 priced: counts only
    # One seller's price list is not a market median.
    assert rows["الخبر"]["median"] is None
    assert rows["الخبر"]["n_sellers"] == 1
    assert rows["الدمام"]["n_priced"] == 0
    # A single group says nothing: no breakdown table.
    assert seo.market_report_breakdown(
        [("x", [("a", [(1, f"u{i}") for i in range(9)], 9)])]) == []


def _report_html(gate, priced_total=25):
    sample = [_listing(i) for i in range(25)]
    stats = seo.market_report_stats(sample, "SA")
    return seo.market_report_html(
        SITE, heading="تقرير أسعار سيارات Toyota Camry في السعودية",
        canonical_path="/market/cars/toyota/camry?country_code=SA",
        country="SA", place_name="السعودية",
        subject_ar="سيارات Toyota Camry", stats=stats, gate=gate,
        total_count=25, priced_total=priced_total,
        distinct_sellers=6,
        breakdowns=seo.market_report_breakdown(
            [("الوسيط حسب المدينة",
              [("الرياض", [(50000, f"u{i}") for i in range(6)], 6),
               ("جدة", [(60000, f"u{i}") for i in range(6)], 6)])]),
        as_of="2026-12-10", window_start="2026-09-11",
        alternates=[("ar-SA",
                     f"{SITE}/market/cars/toyota/camry"
                     "?country_code=SA")],
        dataset_url=f"{SITE}/api/seo/market-report?type=model-country",
        link_blocks=[("تصفح أيضًا",
                      [("سيارات Toyota Camry للبيع في السعودية",
                        f"{SITE}/model/cars/toyota/camry"
                        "?country_code=SA")])])


def test_report_html_dataset_article_and_methodology():
    html = _report_html(seo.market_report_gate(25, 6))
    assert 'content="index, follow' in html
    assert "62,000" in html  # median of 50k..74k step 1k
    blocks = _schema_blocks(html)
    types = [block["@type"] for block in blocks]
    assert "Dataset" in types and "Article" in types
    dataset = next(b for b in blocks if b["@type"] == "Dataset")
    assert dataset["temporalCoverage"] == "2026-09-11/2026-12-10"
    assert dataset["distribution"]["encodingFormat"] == \
        "application/json"
    measured = {m["name"]: m["value"]
                for m in dataset["variableMeasured"]}
    assert measured["median asking price"] == 62000
    assert all(m["unitText"] == "SAR"
               for m in dataset["variableMeasured"])
    article = next(b for b in blocks if b["@type"] == "Article")
    assert article["author"] == {"@id": f"{SITE}/#organization"}
    assert "المنهجية والمصدر" in html
    assert "أسعار عرض" in html  # asking, not sold prices
    assert 'hreflang="ar-SA"' in html
    assert 'hreflang="x-default"' in html


def test_thin_report_claims_no_median_anywhere():
    gate = seo.market_report_gate(10, 6)
    html = _report_html(gate, priced_total=10)
    assert 'content="noindex, follow"' in html
    assert "Dataset" not in html and "Article" not in html
    assert "62,000" not in html
    assert "لا توجد بيانات كافية" in html
    sample = [_listing(i) for i in range(25)]
    stats = seo.market_report_stats(sample, "SA")
    markdown = seo.market_report_markdown(
        SITE, heading="تقرير", canonical_path="/market/city/sa-ruh/cars",
        place_name="الرياض", subject_ar="سيارات", stats=stats,
        gate=gate, total_count=10, priced_total=10,
        distinct_sellers=6, breakdowns=[], as_of="2026-12-10",
        window_start="2026-09-11")
    assert "62,000" not in markdown
    assert "لا توجد بيانات كافية" in markdown


def test_report_markdown_parity_figures_and_links():
    sample = [_listing(i) for i in range(25)]
    stats = seo.market_report_stats(sample, "SA")
    markdown = seo.market_report_markdown(
        SITE, heading="تقرير أسعار سيارات Toyota Camry في السعودية",
        canonical_path="/market/cars/toyota/camry?country_code=SA",
        place_name="السعودية", subject_ar="سيارات Toyota Camry",
        stats=stats, gate=seo.market_report_gate(25, 6),
        total_count=25, priced_total=25, distinct_sellers=6,
        breakdowns=[], as_of="2026-12-10",
        window_start="2026-09-11",
        link_blocks=[("تصفح أيضًا",
                      [("الموديل", f"{SITE}/model/cars/toyota/camry"
                        "?country_code=SA")])])
    assert "62,000" in markdown
    assert "## المنهجية والمصدر" in markdown
    assert f"[الموديل]({SITE}/model/cars/toyota/camry" in markdown


def test_report_sitemap_rows_gate_alternates_exclusions():
    rows = seo.market_report_sitemap_rows(
        [{"_id": {"category": "cars", "country": "SA",
                  "city_candidate": None, "brand": "Toyota",
                  "model": "Camry"},
          "n": 25, "sellers": [f"u{i}" for i in range(6)],
          "last": "2026-12-09T00:00:00"},
         {"_id": {"category": "cars", "country": "EG",
                  "city_candidate": None, "brand": "Toyota",
                  "model": "Camry"},
          "n": 30, "sellers": [f"u{i}" for i in range(7)],
          "last": "2026-12-08"},
         # City model below priced gate: excluded.
         {"_id": {"category": "cars", "country": "SA",
                  "city_candidate": "sa-ruh", "brand": "Toyota",
                  "model": "Camry"},
          "n": 10, "sellers": [f"u{i}" for i in range(6)],
          "last": "2026-12-09"},
         # Enough priced, too few sellers: excluded.
         {"_id": {"category": "phones", "country": "SA",
                  "city_candidate": None, "brand": "Apple",
                  "model": "iPhone 15"},
          "n": 40, "sellers": ["u1", "u2"], "last": "2026-12-09"}],
        [{"_id": {"category": "cars", "country": "SA",
                  "city_candidate": "sa-ruh"},
          "n": 40, "sellers": [f"u{i}" for i in range(8)],
          "last": "2026-12-09"},
         {"_id": {"category": "jobs", "country": "SA",
                  "city_candidate": "sa-ruh"},
          "n": 99, "sellers": [f"u{i}" for i in range(9)],
          "last": "2026-12-09"}],
        known_categories=["cars", "phones", "jobs"])
    paths = [row["path"] for row in rows]
    assert "/market/cars/toyota/camry?country_code=SA" in paths
    assert "/market/cars/toyota/camry?country_code=EG" in paths
    assert "/market/city/sa-ruh/cars" in paths
    assert not any("sa-ruh/market" in path for path in paths)
    assert not any("iphone" in path for path in paths)
    assert not any("jobs" in path for path in paths)
    sa_row = next(r for r in rows if r["path"].endswith("SA"))
    assert {lang for lang, _ in sa_row["alternates"]} == \
        {"ar-SA", "ar-EG"}


def test_priced_match_mirrors_python_honesty_rules():
    clauses = server._priced_match_clauses()
    text = repr(clauses)
    assert "$expr" in text and "$type" in text
    assert "auction" in text and "free|on_request" in text
    expr = server._priced_currency_expr()
    assert len(expr["$or"]) == len(seo.SUPPORTED_COUNTRIES)


# ---- guides content quality / schema --------------------------------------
def test_guides_content_quality_and_honesty():
    assert len(guides.GUIDES) == 5
    assert len(set(guides.GUIDE_SLUGS)) == 5
    for guide in guides.GUIDES:
        assert guides.guide_word_count(guide) >= 550, guide["slug"]
        assert len(guide["sections"]) >= 4
        assert len(guide["faqs"]) >= 4
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", guide["updated"])
        assert guide["categories"]
        text = json.dumps(guide, ensure_ascii=False)
        # No invented operator/person, no payment-holding claim.
        assert "Person" not in text
        for line in text.splitlines():
            if re.search(r"escrow|ضمان الدفع|حجز المبلغ", line):
                assert re.search(r"لا |لن |بدون", line), line


def test_guide_html_schema_matches_visible_text():
    guide = guides.guide_by_slug("car-inspection")
    html = seo.guide_html(SITE, guide)
    blocks = _schema_blocks(html)
    types = [block["@type"] for block in blocks]
    assert "Article" in types and "FAQPage" in types
    assert "HowTo" in types
    faq = next(b for b in blocks if b["@type"] == "FAQPage")
    assert len(faq["mainEntity"]) == len(guide["faqs"])
    for question, answer in guide["faqs"]:
        assert question in html and answer in html
    howto = next(b for b in blocks if b["@type"] == "HowTo")
    assert len(howto["step"]) == len(guide["steps"])
    article = next(b for b in blocks if b["@type"] == "Article")
    assert article["author"] == {"@id": f"{SITE}/#organization"}
    assert article["datePublished"] == guide["updated"]
    assert 'content="index, follow' in html
    # Renting/job guides have no sequential HowTo claim.
    renting = seo.guide_html(SITE, guides.guide_by_slug(
        "renting-safely"))
    assert "HowTo" not in renting
    markdown = seo.guide_markdown(SITE, guide)
    for section in guide["sections"]:
        assert section["heading"] in markdown
    index = seo.guides_index_html(SITE)
    for guide_row in guides.GUIDES:
        assert f"/guides/{guide_row['slug']}" in index


def test_llms_advertises_reports_and_guides():
    categories = [{"key": "cars", "name_ar": "سيارات",
                   "name_en": "Cars"}]
    llms = seo.llms_txt(SITE, categories)
    assert "/market/{cars|phones}/" in llms
    assert "/market/city/{city_id}/{category}" in llms
    for guide in guides.GUIDES:
        assert f"({SITE}/guides/{guide['slug']})" in llms
    full = seo.llms_full_txt(SITE, categories)
    assert f"at least {seo.REPORT_MIN_PRICED} priced" in full
    assert f"({SITE}/guides)" in full


# ---- server routes: reports ------------------------------------------------
def test_model_country_report_bot_human_markdown(monkeypatch):
    sample = [_listing(i) for i in range(30)]
    client = _client(monkeypatch, _FakeListings(sample))
    url = "/market/cars/toyota/camry?country_code=SA"
    resp = client.get(url, headers=BOT)
    assert resp.status_code == 200
    assert "Dataset" in resp.text
    assert "تقرير أسعار سيارات Toyota Camry في السعودية" in resp.text
    assert "/model/cars/toyota/camry?country_code=SA" in resp.text
    assert "/guides/car-inspection" in resp.text
    assert "x-robots-tag" not in resp.headers
    human = client.get(url)
    assert "SPA shell" in human.text
    md = client.get(url, headers={"accept": "text/markdown"})
    assert "## المنهجية والمصدر" in md.text
    assert "/guides/car-inspection" in md.text


def test_thin_and_empty_report_contract(monkeypatch):
    sample = [_listing(i) for i in range(30)]
    client = _client(monkeypatch, _FakeListings(
        sample, total=30, priced_total=10))
    resp = client.get("/market/city/sa-ruh/cars", headers=BOT)
    assert resp.status_code == 200
    assert resp.headers.get("x-robots-tag") == "noindex, follow"
    assert "Dataset" not in resp.text
    assert "لا توجد بيانات كافية" in resp.text
    payload = client.get("/api/seo/market-report", params={
        "type": "city-category", "city_id": "sa-ruh",
        "category": "cars"}).json()
    assert payload["gate"]["indexable"] is False
    assert payload["price_median"] is None
    assert payload["breakdowns"] == []

    empty = _client(monkeypatch, _FakeListings(
        [], total=0, priced_total=0))
    resp = empty.get("/market/city/sa-ruh/cars", headers=BOT)
    assert resp.status_code == 404
    assert resp.headers.get("x-robots-tag") == "noindex"
    assert "SPA shell" in empty.get("/market/city/sa-ruh/cars").text


def test_report_api_payload_and_validation(monkeypatch):
    sample = [_listing(i) for i in range(30)]
    client = _client(monkeypatch, _FakeListings(sample))
    payload = client.get("/api/seo/market-report", params={
        "type": "model-country", "category": "cars",
        "brand": "toyota", "model": "camry",
        "country_code": "SA"}).json()
    assert payload["gate"]["indexable"] is True
    assert payload["price_median"] == 64500
    assert payload["priced_total"] == 30
    assert payload["distinct_sellers"] == 6
    assert payload["window_days"] == seo.REPORT_WINDOW_DAYS
    assert payload["breakdowns"]
    assert payload["canonical_path"] == \
        "/market/cars/toyota/camry?country_code=SA"
    for params in (
            {"type": "nope", "category": "cars"},
            {"type": "city-category", "city_id": "sa-ruh",
             "category": "jobs"},
            {"type": "city-category", "city_id": "sa-ruh",
             "category": "services"},
            {"type": "model-country", "category": "cars",
             "brand": "toyota", "model": "camry",
             "country_code": "XX"},
            {"type": "model-city", "category": "cars",
             "brand": "toyota", "model": "camry"}):
        assert client.get("/api/seo/market-report",
                          params=params).status_code == 404
    # Route-level validation + canonical casing redirect.
    assert client.get("/market/city/sa-ruh/jobs",
                      headers=BOT).status_code == 404
    assert client.get("/market/cars/toyota/camry?country_code=XX",
                      headers=BOT).status_code == 404
    redirect = client.get("/market/CARS/Toyota/Camry?country_code=sa",
                          headers=BOT, follow_redirects=False)
    assert redirect.status_code == 301
    assert redirect.headers["location"] == \
        "/market/cars/toyota/camry?country_code=SA"


def test_internal_links_from_landings_hub_answer(monkeypatch):
    sample = [_listing(i) for i in range(30)]
    client = _client(monkeypatch, _FakeListings(sample))
    city = client.get("/city/sa-ruh/cars", headers=BOT)
    assert "/market/city/sa-ruh/cars" in city.text
    assert "/guides/car-inspection" in city.text
    city_md = client.get("/city/sa-ruh/cars",
                         headers={"accept": "text/markdown"})
    assert "/market/city/sa-ruh/cars" in city_md.text
    assert "/guides/car-inspection" in city_md.text
    model = client.get("/model/cars/toyota/camry?country_code=SA",
                       headers=BOT)
    assert "/market/cars/toyota/camry?country_code=SA" in model.text
    assert "/guides/car-ownership-transfer" in model.text
    hub = client.get("/category/cars?country_code=SA", headers=BOT)
    assert "/guides/car-inspection" in hub.text
    answer = client.get("/answer/best/sa-ruh/cars", headers=BOT)
    assert "/guides/car-inspection" in answer.text


def test_thin_report_not_linked_from_city(monkeypatch):
    sample = [_listing(i) for i in range(30)]
    client = _client(monkeypatch, _FakeListings(
        sample, total=30, priced_total=10))
    city = client.get("/city/sa-ruh/cars", headers=BOT)
    assert "/market/city/sa-ruh/cars" not in city.text
    # Guides are editorial and always linked.
    assert "/guides/car-inspection" in city.text


def test_priced_sample_fallback_when_newest_mostly_unpriced(
        monkeypatch):
    priced = [_listing(i) for i in range(30)]
    unpriced = [_listing(100 + i, price=0,
                         custom_fields={"brand": "Toyota",
                                        "model": "Camry",
                                        "price_mode": "on_request"})
                for i in range(30)]

    class _FallbackListings(_FakeListings):
        def find(self, query, projection=None):
            if "$expr" in repr(query):
                return _Cursor(priced)
            return _Cursor(unpriced)

    client = _client(monkeypatch, _FallbackListings(
        unpriced, total=2000, priced_total=30))
    payload = client.get("/api/seo/market-report", params={
        "type": "model-country", "category": "cars",
        "brand": "toyota", "model": "camry",
        "country_code": "SA"}).json()
    assert payload["gate"]["indexable"] is True
    assert payload["sample_priced_n"] == 30
    assert payload["price_median"] == 64500
    assert "أحدث 30 إعلانًا مسعّرًا" in " ".join(
        payload["methodology_ar"])


# ---- server routes: guides -------------------------------------------------
def test_guide_routes_bot_human_markdown_api(monkeypatch):
    def agg_rows(pipeline, group):
        group_id = group.get("_id") or {}
        if group_id.get("category") == "$category":
            # Indexable cars hub in SA only: guide hub links are
            # gate-checked, never to empty/thin country hubs.
            return [{
                "_id": {"category": "cars", "country": "SA",
                        "city_candidate": None},
                "n": 30, "sellers": [f"u{i}" for i in range(6)],
                "last": "2026-12-09T00:00:00+00:00"}]
        return []

    client = _client(monkeypatch, _FakeListings(
        [], agg_rows=agg_rows))
    index = client.get("/guides", headers=BOT)
    assert index.status_code == 200
    for guide in guides.GUIDES:
        assert f"/guides/{guide['slug']}" in index.text
    assert "SPA shell" in client.get("/guides").text
    detail = client.get("/guides/car-inspection", headers=BOT)
    assert detail.status_code == 200
    assert "FAQPage" in detail.text and "HowTo" in detail.text
    assert "/category/cars?country_code=SA" in detail.text
    assert "/category/cars?country_code=EG" not in detail.text
    assert "/guides/car-ownership-transfer" in detail.text
    assert "SPA shell" in client.get("/guides/car-inspection").text
    md = client.get("/guides/car-inspection",
                    headers={"accept": "text/markdown"})
    assert "## أسئلة شائعة" in md.text
    payload = client.get("/api/seo/guide",
                         params={"slug": "car-inspection"}).json()
    assert payload["slug"] == "car-inspection"
    assert payload["sections"] and payload["faqs"]
    listing = client.get("/api/seo/guides").json()
    assert len(listing["guides"]) == 5
    # Unknown guide: bot 404+noindex, human SPA not-found state.
    missing = client.get("/guides/nope", headers=BOT)
    assert missing.status_code == 404
    assert "SPA shell" in client.get("/guides/nope").text
    assert client.get("/api/seo/guide",
                      params={"slug": "nope"}).status_code == 404
    redirect = client.get("/guides/Car-Inspection", headers=BOT,
                          follow_redirects=False)
    assert redirect.status_code == 301
    assert redirect.headers["location"] == "/guides/car-inspection"


# ---- sitemaps ---------------------------------------------------------------
def test_static_sitemap_includes_guides(monkeypatch):
    client = _client(monkeypatch, _FakeListings([]))
    xml = client.get("/sitemaps/static.xml").text
    assert f"{SITE}/guides</loc>" in xml
    for guide in guides.GUIDES:
        assert f"{SITE}/guides/{guide['slug']}</loc>" in xml
        assert f"<lastmod>{guide['updated']}</lastmod>" in xml


def test_landing_sitemap_includes_gated_reports(monkeypatch):
    def agg_rows(pipeline, group):
        group_id = group.get("_id") or {}
        if "brand" in group_id and "city_only" not in group_id:
            return [{
                "_id": {"category": "cars", "country": "SA",
                        "city_candidate": None, "brand": "Toyota",
                        "model": "Camry"},
                "n": 25, "sellers": [f"u{i}" for i in range(6)],
                "last": "2026-12-09T00:00:00+00:00"}]
        if "category" in group_id and "brand" not in group_id \
                and "city_only" not in group_id \
                and "sector" not in group_id:
            return [{
                "_id": {"category": "cars", "country": "SA",
                        "city_candidate": "sa-ruh"},
                "n": 40, "sellers": [f"u{i}" for i in range(8)],
                "last": "2026-12-09T00:00:00+00:00"}]
        return []

    sample = [_listing(i) for i in range(30)]
    client = _client(monkeypatch, _FakeListings(
        sample, agg_rows=agg_rows))
    xml = client.get("/sitemaps/landings/1.xml").text
    assert "/market/cars/toyota/camry?country_code=SA" in xml
    assert "/market/city/sa-ruh/cars" in xml
    index = client.get("/sitemap.xml").text
    assert "/sitemaps/landings/1.xml" in index


def test_closure_numeric_price_and_thin_head_honesty():
    # String/bool/inf prices are excluded by the exact Mongo gate
    # count, so sample figures must exclude and disclose them.
    stats = seo.market_report_stats([
        _listing(1, price="50000"), _listing(2, price=True),
        _listing(3, price=float("inf"))], "SA")
    assert stats["priced_n"] == 0 and stats["invalid_n"] == 3
    assert stats["median"] is None
    # Thin report head: complete OG card, no hreflang self-claim.
    thin = _report_html(seo.market_report_gate(3, 2), priced_total=3)
    assert 'property="og:image"' in thin
    assert 'name="twitter:card"' in thin
    guide = seo.guide_html(SITE, guides.GUIDES[0])
    assert 'property="og:image"' in guide
