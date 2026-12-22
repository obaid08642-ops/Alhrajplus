"""SEO S1 slice A (backend): lifecycle HTTP, robots AI policy,
llms/llms-full, Organization/WebSite graph, sitemap honesty,
listing internal links, expiry discovery refresh."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import seo_surfaces as seo
import server
from fastapi.testclient import TestClient

SITE = "https://www.alhraj.online"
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


# ---- robots -------------------------------------------------------------
def _groups(text):
    return {agent: rules for agents, rules in seo._robots_groups(text)
            for agent in agents}


def test_robots_retrieval_allowed_training_disallowed():
    text = seo.default_robots_txt(SITE)
    groups = _groups(text)
    for bot in ("OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot",
                "Claude-User", "PerplexityBot", "Perplexity-User",
                "Googlebot", "Bingbot", "Applebot", "DuckDuckBot",
                "Amazonbot", "YouBot", "MistralAI-User"):
        rules = groups[bot]
        assert ("allow", "/") in rules, bot
        assert ("disallow", "/admin") in rules, bot
        assert ("disallow", "/search") in rules, bot
    for bot in ("GPTBot", "ClaudeBot", "Google-Extended", "anthropic-ai",
                "Applebot-Extended", "CCBot", "Bytespider", "cohere-ai"):
        assert groups[bot] == [("disallow", "/")], bot
    assert "Content-Signal: ai-train=no, search=yes, ai-input=yes" in text
    assert f"Sitemap: {SITE}/sitemap.xml" in text


def test_robots_private_routes_disallowed():
    groups = _groups(seo.default_robots_txt(SITE))
    wildcard = {value for directive, value in groups["*"]
                if directive == "disallow"}
    for path in ("/post", "/my-listings", "/my-applications", "/my-cars",
                 "/favorites", "/watchlist", "/price-alerts", "/offers",
                 "/following", "/saved-searches", "/buy-requests",
                 "/verify-seller", "/login", "/register",
                 "/forgot-password", "/reset-password", "/search"):
        assert path in wildcard, path


def test_custom_robots_validation_strengthened():
    # Missing /admin disallow or any retrieval bot -> rejected.
    assert seo.validate_custom_robots(
        "User-agent: *\nAllow: /\n", SITE) is None
    assert seo.validate_custom_robots(
        "User-agent: *\nDisallow: /admin\n", SITE) is None
    # A training crawler allowed -> rejected (ai-train=no).
    assert seo.validate_custom_robots(
        "User-agent: OAI-SearchBot\nAllow: /\n"
        "User-agent: GPTBot\nAllow: /\n"
        "User-agent: *\nDisallow: /admin\n", SITE) is None
    # Valid custom file: Sitemap + private + training rules appended.
    out = seo.validate_custom_robots(
        "User-agent: OAI-SearchBot\nAllow: /\n"
        "User-agent: *\nDisallow: /admin\n", SITE)
    assert out is not None
    assert f"Sitemap: {SITE}/sitemap.xml" in out
    groups = _groups(out)
    assert groups["GPTBot"] == [("disallow", "/")]
    wildcard = {value for directive, value in groups["*"]
                if directive == "disallow"}
    assert {"/admin", "/search", "/my-listings"} <= wildcard
    # The named retrieval group itself carries the private disallows
    # (it replaces the wildcard group for that agent).
    retrieval = {value for directive, value in groups["OAI-SearchBot"]
                 if directive == "disallow"}
    assert {"/admin", "/search", "/my-listings"} <= retrieval


# ---- llms.txt / llms-full.txt -------------------------------------------
def test_llms_txt_expanded():
    text = server._agent_llms_txt()
    for cc in seo.SUPPORTED_COUNTRIES:
        assert f"({cc}," in text, cc
    assert "Egypt (EG" in text
    for code, _name in seo.SUPPORTED_LANGUAGES:
        assert f"({code})" in text, code
    assert "/category/{category}?country_code={CC}" in text
    assert "/city/{city_id}" in text and "/listing/{slug}" in text
    assert "/sitemap.xml" in text and "/llms-full.txt" in text
    assert "/api/mcp" in text
    assert "ai-train=no" in text and "no escrow" in text


def test_llms_full_txt_and_link_headers():
    text = server._agent_llms_full_txt()
    assert "/category/cars?country_code=EG" in text  # taxonomy hubs
    assert "JobPosting" in text and "Vehicle" in text
    assert "RealEstateListing" in text and "Product" in text
    assert "410" in text and "noindex" in text  # lifecycle policy
    assert "ai-train=no" in text and "no escrow" in text
    assert "llms-full.txt" in server._agent_discovery_link_header()
    client = TestClient(server.app)
    llms = client.get("/llms.txt")
    assert llms.status_code == 200
    assert "llms-full.txt" in llms.headers.get("link", "")
    full = client.get("/llms-full.txt")
    assert full.status_code == 200
    assert "full agent guide" in full.text


# ---- lifecycle state ------------------------------------------------------
def test_lifecycle_state_matrix():
    assert seo.listing_lifecycle_state(_listing(), NOW) == "active"
    # Active but past expires_at: ended even before the sweep flips it.
    assert seo.listing_lifecycle_state(
        _listing(expires_at=_iso(2)), NOW) == "ended_grace"
    assert seo.listing_lifecycle_state(
        _listing(expires_at=_iso(45)), NOW) == "ended_gone"
    assert seo.listing_lifecycle_state(
        _listing(status="sold", sold_at=_iso(3)), NOW) == "ended_grace"
    assert seo.listing_lifecycle_state(
        _listing(status="sold", sold_at=_iso(31)), NOW) == "ended_gone"
    assert seo.listing_lifecycle_state(
        _listing(status="expired", ended_at=_iso(30)), NOW) == "ended_grace"
    assert seo.listing_lifecycle_state(
        _listing(status="ended", ended_at=_iso(60)), NOW) == "ended_gone"
    for status in ("paused", "deleted", "pending", "rejected"):
        assert seo.listing_lifecycle_state(
            _listing(status=status), NOW) == "non_public", status


def test_listing_html_grace_sold_noindex_banner_similar_links():
    similar = [_listing(id="l2", slug="camry-2", title="كامري أخرى")]
    html = server._listing_seo_html(
        _listing(status="sold", sold_at=_iso(2)), similar=similar)
    assert 'content="noindex, follow"' in html
    assert "تم بيعه" in html
    assert "https://schema.org/SoldOut" in html
    assert "إعلانات مشابهة" in html and "/listing/camry-2" in html
    # Internal links: city landing + country-scoped category hub.
    assert "/city/sa-ruh" in html
    assert "/category/cars?country_code=SA" in html
    # Breadcrumb category item is country-scoped too.
    crumbs = server._listing_breadcrumb_schema(
        _listing(), SITE, f"{SITE}/listing/camry-riyadh", "كامري")
    assert crumbs["itemListElement"][1]["item"] == \
        f"{SITE}/category/cars?country_code=SA"


def test_listing_html_active_indexable_and_expired_outofstock():
    active = server._listing_seo_html(_listing())
    assert 'content="index, follow' in active
    assert "https://schema.org/InStock" in active
    expired = server._listing_seo_html(
        _listing(status="expired", ended_at=_iso(1)))
    assert 'content="noindex, follow"' in expired
    assert "https://schema.org/OutOfStock" in expired
    assert "منتهٍ" in expired


def test_ended_job_valid_through_in_past():
    job = _listing(
        category="jobs", status="ended", ended_at=_iso(2),
        custom_fields={"job_title": "محاسب", "company_name": "شركة",
                       "application_deadline": "2027-01-15"})
    html = server._listing_seo_html(job)
    assert '"validThrough": "' + _iso(2) + '"' in html
    assert "2027-01-15" not in html


def test_gone_html_structured():
    similar = [_listing(id="l2", slug="camry-2", title="كامري أخرى")]
    html = server._listing_gone_html(
        _listing(status="expired", ended_at=_iso(90)), similar)
    assert 'content="noindex, follow"' in html
    assert "منتهٍ" in html
    assert "/category/cars?country_code=SA" in html
    assert "/city/sa-ruh" in html
    assert "/listing/camry-2" in html


# ---- lifecycle HTTP routing ------------------------------------------------
def _request(ua="Googlebot", accept="text/html"):
    return SimpleNamespace(
        headers={"user-agent": ua, "accept": accept}, query_params={})


def _route(monkeypatch, listing, request):
    async def fake_find(ref):
        return listing

    async def fake_similar(item, limit=8):
        return [_listing(id="l2", slug="camry-2", title="كامري أخرى")]

    async def fake_shell():
        return '<div id="root">SPA</div>'
    monkeypatch.setattr(server, "_find_active_listing_for_seo", fake_find)
    monkeypatch.setattr(server, "_similar_public_listings", fake_similar)
    monkeypatch.setattr(server, "_frontend_shell_for_listing", fake_shell)
    return asyncio.run(server.primary_listing_page("camry-riyadh", request))


def test_route_gone_bot_and_markdown_410_human_spa(monkeypatch):
    gone = _listing(status="sold", sold_at=_iso(90))
    # Route uses wall-clock now; make the ending unambiguously old.
    gone["sold_at"] = "2020-01-01T00:00:00+00:00"
    bot = _route(monkeypatch, gone, _request())
    assert bot.status_code == 410
    assert bot.headers["x-robots-tag"] == "noindex"
    assert "/listing/camry-2" in bot.body.decode()
    md = _route(monkeypatch, gone, _request(ua="curl", accept="text/markdown"))
    assert md.status_code == 410
    human = _route(monkeypatch, gone, _request(ua="Mozilla/5.0"))
    assert human.status_code == 200
    assert 'id="root"' in human.body.decode()


def test_route_grace_bot_markdown_200_noindex(monkeypatch):
    recent = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    grace = _listing(status="expired", ended_at=recent)
    bot = _route(monkeypatch, grace, _request())
    assert bot.status_code == 200
    assert bot.headers["x-robots-tag"] == "noindex, follow"
    assert "إعلانات مشابهة" in bot.body.decode()
    md = _route(monkeypatch, grace,
                _request(ua="curl", accept="text/markdown"))
    assert md.status_code == 200
    assert md.headers["x-robots-tag"] == "noindex, follow"
    body = md.body.decode()
    assert "robots: noindex, follow" in body and "منتهٍ" in body
    assert "/listing/camry-2" in body
    assert "/city/sa-ruh" in body
    assert "/category/cars?country_code=SA" in body


def test_route_paused_deleted_404(monkeypatch):
    for status in ("paused", "deleted"):
        resp = _route(monkeypatch, _listing(status=status), _request())
        assert resp.status_code == 404, status
    resp = _route(monkeypatch, None, _request())
    assert resp.status_code == 404


def test_similar_query_same_category_country_public(monkeypatch):
    captured = {}

    class _Cursor:
        def sort(self, *a):
            return self

        def limit(self, n):
            captured["limit"] = n
            return self

        async def to_list(self, length=None):
            return []

    class _Listings:
        def find(self, query, projection=None):
            captured["query"] = query
            return _Cursor()

    monkeypatch.setattr(server, "db", SimpleNamespace(listings=_Listings()))
    asyncio.run(server._similar_public_listings(_listing()))
    blob = json.dumps(captured["query"], ensure_ascii=False, default=str)
    assert '"country_code": "SA"' in blob
    assert '"moderation"' in blob and '"is_demo"' in blob  # Phase 9 policy
    # Strong-search engine: each widening pool is capped at 200
    # candidates, ranked in Python by the tier ladder (the old
    # single-query 3x over-fetch contract is retired).
    assert captured["limit"] == 200


# ---- Organization / WebSite graph ------------------------------------------
def test_site_schema_graph():
    org, website = seo.site_schema(SITE)
    assert org["@type"] == "Organization" and org["name"] == "الحراج بلس"
    assert org["logo"] == f"{SITE}/logo-haraj-512.png"
    assert len(org["areaServed"]) == 7
    assert "sameAs" not in org and "sameAs" not in website
    # No SearchAction: sitelinks search box retired Nov 2024 and
    # /search is robots-disallowed query space.
    assert "potentialAction" not in website
    assert website["publisher"] == {"@id": f"{SITE}/#organization"}


def test_graph_injected_listing_category_city():
    listing_html = server._listing_seo_html(_listing())
    assert '"@type": "Organization"' in listing_html
    assert '"@type": "WebSite"' in listing_html
    assert '"publisher": {"@id":' in listing_html
    category = server._category_definition("phones")
    hub_html = server._category_seo_html(category, 5, [], "EG")
    assert '"@type": "Organization"' in hub_html
    assert '"@type": "WebSite"' in hub_html
    node = {"id": "sa-ruh", "name_ar": "الرياض", "country_code": "SA",
            "level": "adm2", "parent_id": "sa-central"}
    city_html = seo.city_seo_html(SITE, node, 9, [], lambda l: SITE)
    assert '"@type": "Organization"' in city_html
    # City hreflang: self (ar) + x-default.
    assert f'hreflang="ar" href="{SITE}/city/sa-ruh"' in city_html
    assert f'hreflang="x-default" href="{SITE}/city/sa-ruh"' in city_html


def test_bot_uas_new_retrieval_agents():
    for ua in ("Amazonbot/0.1", "YouBot", "MistralAI-User/1.0",
               "DuckAssistBot", "meta-externalfetcher/1.1"):
        assert server.BOT_UAS.search(ua), ua


# ---- sitemap ----------------------------------------------------------------
def test_sitemap_hub_threshold_and_lastmod():
    rows = [
        {"_id": {"category": "cars", "country": "SA", "city_id": "sa-ruh"},
         "n": 9, "last": "2026-12-01T00:00:00+00:00",
         "sellers": ["a", "b", "c"]},
        {"_id": {"category": "cars", "country": "EG", "city_id": "eg-cai"},
         "n": 12, "last": "2026-12-09T00:00:00+00:00",
         "sellers": ["a", "b", "c", "d"]},
        {"_id": {"category": "phones", "country": "SA", "city_id": "sa-ruh"},
         "n": 1, "last": "2026-12-05T00:00:00+00:00", "sellers": ["a"]},
    ]
    out = {row["path"]: (row["priority"], row["lastmod"]) for row in
           seo.hub_sitemap_rows(rows, {"cars", "phones"})}
    # S3 gate: country-category hub below 10 stays out, at 12 enters.
    assert "/category/cars?country_code=SA" not in out
    assert out["/category/cars?country_code=EG"] == (0.8, "2026-12-09")
    # City aggregates across categories: sa-ruh 9+1=10 enters (city
    # gate), city-category cars 9>=8 enters, phones 1 stays out.
    assert out["/city/sa-ruh"] == (0.7, "2026-12-05")
    assert "/city/sa-ruh/cars" in out
    assert "/city/sa-ruh/phones" not in out


def test_sitemap_listing_images_cap5_with_titles():
    listing = _listing(images=[f"https://img.example/{i}.jpg"
                               for i in range(8)])
    entry = server._listing_sitemap_entry(listing, SITE)
    assert entry.count("<image:image>") == 5
    assert entry.count("<image:title>") == 5
    assert "كامري 2024" in entry
    paths = [p for p, _prio, _freq in server._sitemap_static_pages()]
    assert "/refunds" in paths and "/download" in paths


def test_sitemap_index_lastmod_honest(monkeypatch):
    class _Cursor:
        def __init__(self, rows):
            self.rows = rows

        def sort(self, *a):
            return self

        def skip(self, n):
            return self

        def limit(self, n):
            return self

        async def to_list(self, length=None):
            return self.rows

    class _Listings:
        def __init__(self, rows):
            self.rows = rows

        async def count_documents(self, query):
            return len(self.rows)

        def find(self, query, projection=None):
            return _Cursor(self.rows)

    rows = [{"updated_at": "2026-11-20T00:00:00+00:00"}]
    monkeypatch.setattr(server, "db",
                        SimpleNamespace(listings=_Listings(rows)))
    xml = asyncio.run(server._build_sitemap_index_xml())
    assert "<lastmod>2026-11-20</lastmod>" in xml
    today = datetime.now(timezone.utc).date().isoformat()
    if today != "2026-11-20":
        assert f"<lastmod>{today}</lastmod>" not in xml
    # No inventory -> lastmod omitted, never fabricated.
    monkeypatch.setattr(server, "db",
                        SimpleNamespace(listings=_Listings([])))
    xml = asyncio.run(server._build_sitemap_index_xml())
    assert "<lastmod>" not in xml


# ---- expiry sweep discovery refresh -----------------------------------------
def test_expiry_sweep_batch_refresh(monkeypatch):
    due = [
        {"id": "a", "slug": "listing-a", "user_id": "u1", "title": "أ",
         "country_code": "SA", "expires_at": _iso(1),
         "moderation": "approved", "is_demo": False},
        {"id": "b", "slug": "listing-b", "user_id": "u2", "title": "ب",
         "country_code": "EG", "expires_at": _iso(1),
         "moderation": "approved", "is_demo": False},
    ]
    projections = []

    class _Cursor:
        def __init__(self, rows):
            self.rows = rows

        def limit(self, n):
            return self

        def sort(self, *a):
            return self

        async def to_list(self, length=None):
            return self.rows

    class _Listings:
        def find(self, query, projection=None):
            projections.append(projection or {})
            if query.get("expires_at", {}).get("$lte"):
                return _Cursor(due)
            return _Cursor([])

        async def update_one(self, query, update):
            return SimpleNamespace(modified_count=1)

    captured = {}

    async def fake_control(name):
        return {}

    async def fake_notify(*args, **kwargs):
        return None

    monkeypatch.setattr(server, "db",
                        SimpleNamespace(listings=_Listings()))
    monkeypatch.setattr(server, "_site_control_value", fake_control)
    monkeypatch.setattr(server, "_send_user_notification", fake_notify)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(
        server, "_refresh_listings_discovery",
        lambda items, removed=False: captured.update(
            items=items, removed=removed))
    counts = asyncio.run(server._process_listing_lifecycle(NOW))
    assert counts["expired"] == 2
    # One batched removal refresh carrying slugs (canonical URLs).
    assert captured["removed"] is True
    assert [i["slug"] for i in captured["items"]] == \
        ["listing-a", "listing-b"]
    assert all(i["status"] == "expired" for i in captured["items"])
    assert any(p.get("slug") == 1 for p in projections)
