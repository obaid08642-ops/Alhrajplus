"""SEO S4 slice A (backend): local buy-answer pages, agent search
API/MCP, AI crawler policy audit + access-log evidence.

Answer pages reuse the S3 landing engine/gate; agent search and MCP
share one privacy-stripped, country-scoped implementation ending in
listing links (no payment/checkout/contact/reserve data).
"""
import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import seo_surfaces as seo
import server

SITE = "https://www.alhraj.online"
BOT = {"user-agent": "OAI-SearchBot/1.0"}


def _listing(i, **over):
    base = {
        "id": f"l{i}", "slug": f"listing-{i}", "title": f"كامري {i}",
        "description": "وصف", "category": "cars",
        "price": 50000 + i * 1000, "currency": "ر.س",
        "currency_code": "SAR", "city": "الرياض", "city_id": "sa-ruh",
        "country_code": "SA", "status": "active", "user_id": f"u{i % 4}",
        "views": 100 - i,
        "images": [f"https://img.example/{i}.jpg"],
        "custom_fields": {"brand": "Toyota", "model": "Camry"},
        "created_at": f"2026-12-0{1 + i % 9}T00:00:00+00:00",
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
    def __init__(self, count, sample, sellers=4):
        self.count, self.sample, self.sellers = count, sample, sellers
        self.queries = []

    async def count_documents(self, query):
        self.queries.append(query)
        return self.count

    def find(self, query, projection=None):
        self.queries.append(query)
        return _Cursor(self.sample)

    async def find_one(self, query, projection=None):
        return dict(self.sample[0]) if self.sample else None

    def aggregate(self, pipeline):
        group = next((stage["$group"] for stage in pipeline
                      if "$group" in stage), {})
        if group.get("_id") == "$user_id":
            return _Cursor([{"n": self.sellers}] if self.sellers else [])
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
    server._RL_BUCKETS.clear()

    async def _shell():
        return "<html><body>SPA shell</body></html>"
    monkeypatch.setattr(server, "_frontend_shell_for_listing",
                        lambda: _shell())
    return TestClient(server.app, raise_server_exceptions=False)


# ---- answer gate / copy honesty -------------------------------------------
def test_answer_gate_needs_priced_sample_for_cheapest():
    priced = {"distinct_local_text": True, "stats": {"median": 1}}
    unpriced = {"distinct_local_text": True, "stats": None}
    assert seo.landing_gate(
        "answer-cheapest", 8, 3, priced)["indexable"]
    thin = seo.landing_gate("answer-cheapest", 30, 9, unpriced)
    assert not thin["indexable"]
    assert any("priced sample" in r for r in thin["reasons"])
    # Best does not claim prices, so no priced sample is required.
    assert seo.landing_gate("answer-best", 8, 3, unpriced)["indexable"]
    assert not seo.landing_gate("answer-best", 7, 9, priced)["indexable"]
    assert not seo.landing_gate("answer-best", 30, 1, priced)["indexable"]


def test_answer_heading_path_and_intro_facts():
    assert seo.answer_heading_ar("cheapest", "موبايلات", "القاهرة") == \
        "أرخص موبايلات في القاهرة"
    assert seo.answer_path("best", "sa-ruh", "cars") == \
        "/answer/best/sa-ruh/cars"
    capsule = seo.fact_capsule(
        "answer-cheapest", 9, [_listing(i) for i in range(9)],
        "SA", "الرياض", category="cars")
    intro = seo.answer_intro_ar(
        "cheapest", "سيارات", "الرياض", capsule,
        [_listing(i) for i in range(9)], "SA")
    assert "50,000" in intro and "2026-12-09" in intro
    assert "من بين 9" in intro
    best = seo.answer_intro_ar(
        "best", "سيارات", "الرياض", capsule, [], "SA")
    # No invented quality ranking: most-viewed, labelled as such.
    assert "لا تصنّف المنصة جودة" in best and "الأكثر مشاهدة" in best


def test_priced_value_in_market_honesty():
    assert seo.priced_value_in_market(_listing(1), "SA") == 51000
    assert seo.priced_value_in_market(
        _listing(1, currency="ج.م", currency_code="EGP"), "SA") is None
    assert seo.priced_value_in_market(_listing(
        1, custom_fields={"price_mode": "on_request"}), "SA") is None
    assert seo.priced_value_in_market(_listing(
        1, listing_format="auction"), "SA") is None


def test_answer_top_ranking():
    sample = [_listing(i) for i in range(6)]
    cheap = server._answer_top_listings("cheapest", sample, "SA")
    assert [x["price"] for x in cheap] == sorted(
        x["price"] for x in sample)
    best = server._answer_top_listings("best", sample, "SA")
    assert best[0]["views"] == max(x["views"] for x in sample)


# ---- answer routes ----------------------------------------------------------
def test_answer_route_indexable_bot_html_and_markdown(monkeypatch):
    sample = [_listing(i) for i in range(9)]
    client = _client(monkeypatch, _FakeListings(9, sample, sellers=4))
    resp = client.get("/answer/cheapest/sa-ruh/cars", headers=BOT)
    assert resp.status_code == 200
    assert 'content="index, follow' in resp.text
    assert "أرخص" in resp.text and "في الرياض" in resp.text
    assert "answer-intro" in resp.text and "fact-capsule" in resp.text
    assert "الأقل سعرًا" in resp.text and "الوسيط" in resp.text
    assert "/city/sa-ruh/cars" in resp.text  # parent internal link
    assert "/answer/best/sa-ruh/cars" in resp.text
    md = client.get("/answer/best/sa-ruh/cars",
                    headers={**BOT, "accept": "text/markdown"})
    assert md.status_code == 200
    assert "الأكثر مشاهدة" in md.text and "لا تصنّف" in md.text


def test_answer_route_thin_zero_excluded_and_casing(monkeypatch):
    client = _client(monkeypatch, _FakeListings(
        5, [_listing(i) for i in range(5)], sellers=4))
    resp = client.get("/answer/cheapest/sa-ruh/cars", headers=BOT)
    assert resp.status_code == 200
    assert 'content="noindex, follow"' in resp.text
    assert resp.headers.get("x-robots-tag") == "noindex, follow"

    client = _client(monkeypatch, _FakeListings(0, [], sellers=0))
    assert client.get("/answer/cheapest/sa-ruh/cars",
                      headers=BOT).status_code == 404

    client = _client(monkeypatch, _FakeListings(
        9, [_listing(i) for i in range(9)]))
    # Jobs/services mint no buy-answer page; unknown kind/city 404.
    assert client.get("/answer/cheapest/sa-ruh/jobs",
                      headers=BOT).status_code == 404
    assert client.get("/answer/cheapest/sa-ruh/services",
                      headers=BOT).status_code == 404
    assert client.get("/answer/newest/sa-ruh/cars",
                      headers=BOT).status_code == 404
    assert client.get("/answer/cheapest/nope-404/cars",
                      headers=BOT).status_code == 404
    resp = client.get("/answer/cheapest/SA-RUH/CARS", headers=BOT,
                      follow_redirects=False)
    assert resp.status_code == 301
    assert resp.headers["location"].endswith(
        "/answer/cheapest/sa-ruh/cars")


def test_answer_json_contract_matches_gate(monkeypatch):
    sample = [_listing(i, contact_phone="0500000000",
                        custom_fields={"brand": "Toyota",
                                       "model": "Camry",
                                       "reserve_price": 1})
              for i in range(9)]
    client = _client(monkeypatch, _FakeListings(9, sample, sellers=4))
    resp = client.get("/api/seo/answer", params={
        "kind": "cheapest", "city_id": "sa-ruh", "category": "cars"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["gate"]["indexable"] is True
    assert body["count"] == 9 and body["price_median"] == 54000
    assert body["updated_at"] == "2026-12-09"
    assert body["top_listings"][0]["price"] == 50000
    assert body["top_listings"][0]["url"].endswith("/listing/listing-0")
    assert "0500000000" not in resp.text
    assert "reserve" not in resp.text
    assert client.get("/api/seo/answer", params={
        "kind": "cheapest", "city_id": "sa-ruh",
        "category": "jobs"}).status_code == 404


def test_city_category_links_only_gate_clearing_answers(monkeypatch):
    sample = [_listing(i) for i in range(9)]
    client = _client(monkeypatch, _FakeListings(9, sample, sellers=4))
    resp = client.get("/city/sa-ruh/cars", headers=BOT)
    assert "/answer/cheapest/sa-ruh/cars" in resp.text
    assert "/answer/best/sa-ruh/cars" in resp.text
    # Thin parent: no answer links (they would be noindex too).
    client = _client(monkeypatch, _FakeListings(
        5, [_listing(i) for i in range(5)], sellers=4))
    resp = client.get("/city/sa-ruh/cars", headers=BOT)
    assert "/answer/" not in resp.text


# ---- agent search API -------------------------------------------------------
def test_agent_search_privacy_isolation_and_sort(monkeypatch):
    sample = [_listing(i, contact_phone="0500000000", phone="05",
                        user_id="secret-user",
                        custom_fields={"reserve_price": 7})
              for i in range(4)]
    listings = _FakeListings(4, sample)
    client = _client(monkeypatch, listings)
    resp = client.get("/api/agent/search", params={
        "q": "كامري", "country_code": "SA", "sort": "price_desc"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["read_only"] is True and body["country_code"] == "SA"
    prices = [item["price"] for item in body["items"]]
    assert prices == sorted(prices, reverse=True)
    assert body["items"][0]["url"].endswith("/listing/listing-3")
    for leaked in ("0500000000", "secret-user", "reserve_price",
                   "contact_phone", '"phone"'):
        assert leaked not in resp.text
    # Query was country-scoped to SA.
    assert "SA" in str(listings.queries[-1])
    assert resp.headers["x-ratelimit-limit"] == str(
        server._RL_LIMITS["agent"])


def test_agent_search_validation_never_other_market(monkeypatch):
    client = _client(monkeypatch, _FakeListings(0, []))
    assert client.get("/api/agent/search", params={
        "country_code": "XX"}).status_code == 400
    assert client.get("/api/agent/search", params={
        "sort": "random"}).status_code == 400
    assert client.get("/api/agent/search", params={
        "min_price": 10, "max_price": 5}).status_code == 400
    # Lowercase supported code resolves to that market only.
    resp = client.get("/api/agent/search",
                      params={"country_code": "eg"})
    assert resp.json()["country_code"] == "EG"


def test_agent_rate_limit_bucket(monkeypatch):
    assert server._rl_kind("/api/agent/search") == "agent"
    assert server._rl_kind("/api/mcp") == "agent"
    assert server._rl_kind("/api/discovery/listings") == "agent"
    client = _client(monkeypatch, _FakeListings(0, []))
    monkeypatch.setitem(server._RL_LIMITS, "agent", 2)
    assert client.get("/api/agent/search").status_code == 200
    assert client.get("/api/agent/search").status_code == 200
    resp = client.get("/api/agent/search")
    assert resp.status_code == 429
    assert resp.headers["retry-after"]


def test_mcp_search_filters_strict_country_and_schema(monkeypatch):
    tools = {tool["name"]: tool for tool in server._mcp_tools()}
    props = tools["search_public_listings"]["inputSchema"]["properties"]
    assert {"category", "city", "min_price", "max_price",
            "sort"} <= set(props)
    sample = [_listing(i, contact_phone="0500000000") for i in range(3)]
    _client(monkeypatch, _FakeListings(3, sample))
    result = asyncio.run(server._mcp_call_tool(
        "search_public_listings",
        {"query": "كامري", "country_code": "SA", "category": "cars",
         "sort": "price_asc", "limit": 2}))
    assert [x["price"] for x in result["items"]] == [50000, 51000]
    assert result["items"][0]["url"].endswith("/listing/listing-0")
    assert "0500000000" not in json.dumps(result)
    with pytest.raises(ValueError):
        asyncio.run(server._mcp_call_tool(
            "search_public_listings",
            {"query": "x", "country_code": "XX"}))
    with pytest.raises(ValueError):
        asyncio.run(server._mcp_call_tool(
            "search_public_listings",
            {"query": "x", "min_price": 9, "max_price": 1}))


def test_openapi_and_llms_advertise_agent_surfaces():
    doc = server._public_openapi_document()
    assert "/agent/search" in doc["paths"]
    assert doc["x-rate-limit"][
        "agent_search_and_mcp_per_ip_per_minute"] == \
        server._RL_LIMITS["agent"]
    catalog = json.dumps(server._api_catalog_document())
    assert "/api/agent/search" in catalog
    llms = seo.llms_txt(SITE, [{"key": "cars", "name_ar": "سيارات",
                                "name_en": "Cars"}])
    assert "/answer/{cheapest|best}/{city_id}/{category}" in llms
    assert "/api/agent/search" in llms
    full = seo.llms_full_txt(SITE, [])
    assert "no payment" in full and "most-viewed" in full


# ---- crawler policy + log evidence -----------------------------------------
def test_robots_policy_audit_default_and_tampered():
    report = seo.audit_robots_policy(seo.default_robots_txt(SITE))
    assert report["ok"], report["problems"]
    for bot in ("OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"):
        assert report["retrieval"][bot]["public_allowed"] is True
        assert report["retrieval"][bot]["private_allowed"] is False
    for bot in ("GPTBot", "ClaudeBot", "Google-Extended", "CCBot",
                "Bytespider", "Meta-ExternalAgent"):
        assert report["training"][bot]["public_allowed"] is False
    # Tampered: retrieval blocked, training allowed -> both flagged.
    bad = seo.audit_robots_policy(
        "User-agent: OAI-SearchBot\nDisallow: /\n\n"
        "User-agent: GPTBot\nAllow: /\n")
    assert not bad["ok"]
    assert any("OAI-SearchBot" in p for p in bad["problems"])
    assert any("GPTBot" in p for p in bad["problems"])
    # Admin custom robots can never widen beyond policy.
    custom = seo.validate_custom_robots(
        "User-agent: *\nDisallow: /admin\n\n"
        "User-agent: GPTBot\nAllow: /\n\n"
        "User-agent: OAI-SearchBot\nAllow: /\n", SITE)
    assert custom is None or seo.audit_robots_policy(custom)["ok"]


def test_crawler_log_summary_combined_and_json():
    lines = [
        '1.2.3.4 - - [10/Dec/2026:10:00:00 +0300] "GET /robots.txt '
        'HTTP/1.1" 200 123 "-" "Mozilla/5.0 (compatible; '
        'OAI-SearchBot/1.0)"',
        '1.2.3.4 - - [10/Dec/2026:10:01:00 +0300] "GET /listing/x '
        'HTTP/1.1" 200 123 "-" "OAI-SearchBot/1.0"',
        '5.6.7.8 - - [10/Dec/2026:10:02:00 +0300] "GET /listing/y '
        'HTTP/1.1" 403 123 "-" "PerplexityBot/1.0"',
        json.dumps({"timestamp": "2026-12-10T07:03:00Z",
                    "path": "/listing/z", "status": 200,
                    "user_agent": "GPTBot/1.2"}),
        json.dumps({"timestamp": "2026-12-10T07:04:00Z",
                    "ClientRequestURI": "/city/sa-ruh/cars",
                    "EdgeResponseStatus": 200,
                    "ClientRequestUserAgent": "Claude-SearchBot/1.0"}),
        "not a log line",
        '9.9.9.9 - - [10/Dec/2026:10:05:00 +0300] "GET / HTTP/1.1" '
        '200 1 "-" "Mozilla/5.0 Chrome/120"',
    ]
    report = seo.summarize_crawler_logs(lines)
    assert report["total_lines"] == 7 and report["parsed_lines"] == 6
    assert report["bots"]["OAI-SearchBot"]["hits"] == 2
    assert report["bots"]["OAI-SearchBot"]["robots_hits"] == 1
    assert report["bots"]["PerplexityBot"]["statuses"] == {403: 1}
    assert "Claude-SearchBot" in report["retrieval_seen"]
    assert "ChatGPT-User" in report["retrieval_missing"]
    # Training bot served despite ai-train=no: flagged as evidence.
    assert report["training_served_200"] == {"GPTBot": 1}
    # Claude-SearchBot must not classify as training ClaudeBot.
    assert seo.classify_user_agent("Claude-SearchBot/1.0") == (
        "Claude-SearchBot", "retrieval")
    assert seo.classify_user_agent("Meta-ExternalFetcher/1.1") == (
        "Meta-ExternalFetcher", "retrieval")


# ---- S4 closure re-review regressions --------------------------------------
def test_closure_crawler_audit_and_classification():
    # Applebot-Extended is training, not retrieval Applebot.
    assert seo.classify_user_agent("Applebot-Extended/1.0") == (
        "Applebot-Extended", "training")
    assert seo.classify_user_agent("Mozilla/5.0 Applebot/0.1") == (
        "Applebot", "retrieval")
    # Audit probes every private route + Content-Signal + sitemap,
    # including the wildcard group (previously /admin only).
    tampered = seo.default_robots_txt(SITE).replace(
        "Disallow: /chat", "Allow: /chat", 1).replace(
        "ai-train=no", "ai-train=yes", 1)
    report = seo.audit_robots_policy(tampered)
    assert not report["ok"]
    assert any("/chat" in p for p in report["problems"])
    assert any("ai-train" in p for p in report["problems"])
    assert seo.audit_robots_policy(
        seo.default_robots_txt(SITE))["ok"]
    # Training bot fetching robots.txt (200) is not served content;
    # a listing 200 is. Combined-format first/last compare as dates.
    lines = [
        '1.1.1.1 - - [10/Dec/2026:10:00:00 +0300] "GET /robots.txt '
        'HTTP/1.1" 200 1 "-" "GPTBot/1.2"',
        '1.1.1.1 - - [02/Jan/2027:10:00:00 +0300] "GET /listing/x '
        'HTTP/1.1" 200 1 "-" "GPTBot/1.2"',
    ]
    summary = seo.summarize_crawler_logs(lines)
    assert summary["training_served_200"] == {"GPTBot": 1}
    assert summary["bots"]["GPTBot"]["first_seen"].startswith("10/Dec")
    assert summary["bots"]["GPTBot"]["last_seen"].startswith("02/Jan")


def test_closure_agent_validation_and_price_query(monkeypatch):
    listings = _FakeListings(0, [])
    client = _client(monkeypatch, listings)
    # Unknown category / lang / cursor misuse are errors, not
    # silently-empty or page-1-forever results.
    assert client.get("/api/agent/search", params={
        "category": "boguscat"}).status_code == 400
    assert client.get("/api/agent/search", params={
        "lang": "xx"}).status_code == 400
    assert client.get("/api/agent/search", params={
        "sort": "price_asc",
        "cursor": "2026-12-01T00:00:00+00:00"}).status_code == 400
    assert client.get("/api/agent/search", params={
        "cursor": "not-a-cursor"}).status_code == 400
    with pytest.raises(ValueError):
        asyncio.run(server._mcp_call_tool(
            "search_public_listings",
            {"query": "x", "category": "boguscat"}))
    # Price sort query excludes auctions + foreign currency.
    resp = client.get("/api/agent/search", params={
        "country_code": "SA", "sort": "price_asc", "city": "sa-ruh"})
    assert resp.status_code == 200
    query = str(listings.queries[-1])
    assert "auction" in query and "SAR" in query
    assert "location_path_ids" in query  # city node id accepted


def test_closure_agent_privacy_inside_custom_fields(monkeypatch):
    sample = [_listing(i, custom_fields={
        "brand": "Toyota", "contact_phone": "0500000000",
        "whatsapp_number": "0500000001", "seller_email": "a@b.c"})
        for i in range(2)]
    client = _client(monkeypatch, _FakeListings(2, sample))
    resp = client.get("/api/agent/search",
                      params={"country_code": "SA"})
    assert resp.status_code == 200
    for leaked in ("0500000000", "0500000001", "a@b.c",
                   "contact_phone", "whatsapp"):
        assert leaked not in resp.text


def test_closure_answer_sibling_link_needs_own_gate(monkeypatch):
    # 9 listings, none priced: «best» is indexable, «cheapest» is
    # noindex (no priced sample) and must not be linked from best.
    sample = [_listing(i, price=None,
                       custom_fields={"price_mode": "on_request"})
              for i in range(9)]
    client = _client(monkeypatch, _FakeListings(9, sample, sellers=4))
    resp = client.get("/answer/best/sa-ruh/cars", headers=BOT)
    assert resp.status_code == 200
    assert 'content="index, follow' in resp.text
    assert "/answer/cheapest/sa-ruh/cars" not in resp.text
    md = client.get("/answer/best/sa-ruh/cars",
                    headers={**BOT, "accept": "text/markdown"})
    assert "/city/sa-ruh/cars" in md.text  # markdown link parity
    assert "/answer/cheapest" not in md.text
