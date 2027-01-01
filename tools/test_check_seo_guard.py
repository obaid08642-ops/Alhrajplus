#!/usr/bin/env python3
"""Unit tests for the SEO guard (SEO S1 slice C).

Run: python3 -m unittest tools.test_check_seo_guard
     python3 tools/test_check_seo_guard.py

A minimal tree satisfying every contract is built in a temp dir;
each test then breaks one contract and asserts the named check
fails. The deliberately-broken cases are the point: a guard that
passes a tree with training bots allowed, a missing llms-full
route, or an unverified sameAs is decoration, not a guard.
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_seo_guard as guard

SERVER = '''
import re
from urllib.parse import quote

BOT_UAS = re.compile(
    r"(googlebot|bingbot|duckduckbot|facebookexternalhit|twitterbot|"
    r"whatsapp|telegrambot|oai-searchbot|chatgpt|claude|perplexity|"
    r"applebot)", re.IGNORECASE)


def _build_robots_txt():
    return (
        "User-agent: *\\n"
        "Content-Signal: ai-train=no, search=yes, ai-input=yes\\n"
        "Allow: /\\n"
        "Disallow: /admin\\nDisallow: /api/\\nDisallow: /chat\\n"
        "Disallow: /profile\\nDisallow: /settings\\nDisallow: /wallet\\n"
        "Disallow: /notifications\\nDisallow: /auth/\\n"
        "User-agent: OAI-SearchBot\\nAllow: /\\n"
        "User-agent: ChatGPT-User\\nAllow: /\\n"
        "User-agent: Claude-SearchBot\\nAllow: /\\n"
        "User-agent: PerplexityBot\\nAllow: /\\n"
        "User-agent: GPTBot\\nDisallow: /\\n"
        "User-agent: ClaudeBot\\nDisallow: /\\n"
        "User-agent: Google-Extended\\nDisallow: /\\n"
        "User-agent: anthropic-ai\\nDisallow: /\\n"
        "User-agent: Applebot-Extended\\nDisallow: /\\n"
        "Sitemap: https://example.test/sitemap.xml\\n"
    )


def _agent_llms_txt(site="https://example.test"):
    countries = ", ".join(SUPPORTED_COUNTRIES)
    key = "cars"
    return (f"Countries: {countries}\\n"
            f"- [Cars]({site}/category/{quote(key)}?country_code=SA)\\n"
            f"- [Sitemap]({site}/sitemap.xml)\\n")


def _agent_llms_full_txt():
    return _agent_llms_txt() + "Full index.\\n"


@app.api_route("/llms.txt", methods=["GET"])
async def llms_txt():
    return _agent_llms_txt()


@app.api_route("/llms-full.txt", methods=["GET"])
async def llms_full_txt():
    return _agent_llms_full_txt()


def _sitemap_static_pages():
    return [("", 1.0, "daily"), ("/about", 0.5, "monthly")]


def _listing_sitemap_entry(listing, site):
    return ("<url><loc>x</loc><priority>0.7</priority>"
            '<xhtml:link rel="alternate" hreflang="ar" href="x"/>'
            '<xhtml:link rel="alternate" hreflang="x-default" href="x"/>'
            "<image:image><image:loc>i</image:loc></image:image></url>")


def _sitemap_hub_rows():
    threshold = CITY_INDEX_MIN_LISTINGS
    return [(f"/city/{c}", 0.7) for c, n in [] if n >= threshold]


def _build_listing_sitemap_xml(page):
    return ('<urlset xmlns:image="http://www.google.com/schemas/'
            'sitemap-image/1.1" xmlns:xhtml="http://www.w3.org/1999/xhtml">'
            "</urlset>")


_SITEMAP_NESTED_INDEX_SIZE = 1000
_CAPSULE_TAIL = {"capsule_salary_n": 0, "capsule_facts": {}}


def _build_listing_index_shard_xml(shard):
    return "<sitemapindex></sitemapindex>"


@app.api_route("/sitemaps/listings-index/{shard}.xml", methods=["GET"])
async def listings_index_sitemap(shard):
    return _build_listing_index_shard_xml(shard)


def _listing_seo_schema(listing, canonical):
    return {"@type": "Product",
            "seller": {"@type": "Organization", "name": "x"}}


def _listing_seo_html(listing):
    robots = "index, follow"
    if listing.get("status") == "expired":
        robots = "noindex, follow"
    if listing.get("status") == "sold":
        robots = "noindex, follow"
    return ('<link rel="canonical" href="x" />'
            '<link rel="alternate" hreflang="x-default" href="x" />'
            f'<meta name="robots" content="{robots}" />')


def _category_seo_html(category):
    doc = {"@type": "CollectionPage",
           "mainEntity": {"@type": "ItemList", "itemListElement": []}}
    return ('<link rel="canonical" href="x" />'
            '<link rel="alternate" hreflang="x-default" href="x" />')


def _refresh_listing_discovery(listing, removed=False):
    _seo_submit_bg(db, [listing["url"]], "example.test")


async def _process_listing_lifecycle(now):
    for item in []:
        item["status"] = "expired"
        _refresh_listing_discovery(item, removed=True)


async def create_listing(body):
    _refresh_listing_discovery(body)


async def mark_sold(listing_id):
    _refresh_listing_discovery({"status": "sold"}, removed=True)


@app.get("/model/{category}/{make_slug}/{model_slug}")
async def model_page(category, make_slug, model_slug):
    return landing_seo_html()


@app.get("/city/{slug}/model/{category}/{make_slug}/{model_slug}")
async def city_model_page(slug, category, make_slug, model_slug):
    return landing_seo_html()


@app.get("/jobs/{sector_key}")
async def jobs_sector_page(sector_key):
    return landing_seo_html()


@app.get("/city/{slug}/jobs/{sector_key}")
async def city_jobs_page(slug, sector_key):
    return landing_seo_html()


@app.get("/seo/landing")
async def seo_landing():
    return {}


@app.api_route("/sitemaps/landings/{page}.xml", methods=["GET"])
async def landings_sitemap(page):
    return _landing_sitemap_rows()


async def _landing_sitemap_rows():
    return []


def _validate_city_sitemap_rows(rows):
    return rows


def _landing_child_links(country):
    return _landing_sitemap_rows()


# S5-B surfaces (deep links / comparison / deal posts)
ROUTES_S5B = ("/seo/deep-links", "/compare", "/seo/compare",
              "/admin/seo/deal-post/{listing_id}")
ASSOCIATION_404 = ("Android App Links are not configured",
                   "iOS Universal Links are not configured")


# S5-A surfaces (market reports / buying guides)
ROUTES_S5A = ("/market/city/{slug}/{category_key}",
              "/market/{category}/{make_slug}/{model_slug}",
              "/city/{slug}/market/{category}/{make_slug}/{model_slug}",
              "/seo/market-report", "/guides", "/guides/{slug}",
              "/seo/guides", "/seo/guide")


def _priced_match_clauses():
    return []


async def _market_report_sitemap_rows():
    return []


async def _landing_and_report_sitemap_rows():
    return []


async def _report_link(scope, site):
    return None


def _guide_links(category, site):
    return []
'''

SEO_SURFACES = '''
SUPPORTED_COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
CITY_INDEX_MIN_LISTINGS = 8

LANDING_MIN_LISTINGS = {
    "country-category": 10, "city": 10, "city-category": 8,
    "make-model": 8, "city-make-model": 5, "jobs-segment": 8,
    "jobs-city": 5}
LANDING_MIN_SELLERS = {"make-model": 3}
CAPSULE_MIN_PRICED = 5


def landing_gate(page_type, count, sellers=None, capsule=None):
    return {"indexable": count >= LANDING_MIN_LISTINGS[page_type],
            "distinct_local_text": True}


def fact_capsule(page_type, count, sample, country, place):
    salary = [x["custom_fields"]["salary_min"] for x in sample]
    priced = [x for x in sample if price_mode_of(x) == "fixed"
              and not is_auction_listing(x)]
    return {"salary": salary, "priced": priced,
            "min_priced": CAPSULE_MIN_PRICED,
            "distinct_local_text": True}


def _listing_items_html(listings):
    return '<img src="x" alt="title" />'


def landing_seo_html(site=None):
    gate = landing_gate("make-model", 9)
    robots = "index, follow" if gate["indexable"] else "noindex, follow"
    doc = {"@type": "ItemList", "itemListElement": []}
    return ('<link rel="canonical" href="x" />'
            '<link rel="alternate" hreflang="x-default" href="x" />'
            f'<meta name="robots" content="{robots}" />')


def _row_capsule(row):
    return {"facts": row.get("capsule_facts")}


def landing_sitemap_rows(model_rows, sector_rows):
    rows = []
    for row in model_rows:
        if _entry_gate("make-model", row)["indexable"]:
            rows.append({"alternates": []})
    return rows


LLMS_PATTERNS = "/model/{{cars|phones}}/ /city/{{city_id}}/model/"


def indexable_child_links(children, page_type):
    return [(label, path) for label, path, n, sellers in children
            if landing_gate(page_type, n, sellers)["indexable"]]


def job_posting_schema(listing):
    return {"@type": "JobPosting"}


def vehicle_schema(listing):
    return {"@type": "Vehicle"}


def real_estate_schema(listing):
    return {"@type": "RealEstateListing"}


def city_seo_html(site, node):
    breadcrumb = {"@type": "BreadcrumbList", "itemListElement": []}
    return ('<link rel="canonical" href="x" />'
            '<link rel="alternate" hreflang="x-default" href="x" />')


# S5-A market reports + guides
REPORT_WINDOW_DAYS = 90
REPORT_MIN_PRICED = 20
REPORT_MIN_SELLERS = 5
REPORT_EXCLUDED_CATEGORIES = ("jobs", "services", "auctions", "all")
REPORT_BREAKDOWN_MIN_SELLERS = 3
OG = "og:image"
LLMS_S5A_PATTERNS = "/market/{{cars|phones}}/ /guides/{{slug}}/"


def market_report_gate(priced_total, sellers):
    return {"indexable": priced_total >= REPORT_MIN_PRICED}


def market_report_html(site):
    return {"@type": "Dataset", "temporalCoverage": "2026-01-01/2026-04-01",
            "measurementTechnique": "median of asking prices",
            "article": {"@type": "Article"}}


def market_report_markdown(site):
    return "# report"


def market_report_sitemap_rows(model_rows, citycat_rows):
    return []


def guide_html(site, guide):
    return {"@type": "FAQPage", "howto": {"@type": "HowTo"}}


def guides_index_html(site):
    return "guides"


def llms_guide_lines(site, guides):
    return [site + guide_path(guide['slug']) for guide in guides]
'''

SEO_S5 = '''
ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS = "env"
IOS_UNIVERSAL_LINK_APP_IDS = "env"
_PLACEHOLDER = ("example",)
DEEP_LINK_ROUTES = [
    {"web": "/listing/:id", "app_screen": "ListingDetail"},
    {"web": "/category/:categoryKey", "app_screen": "CategoryListings"},
    {"web": "/city/:slug/:categoryKey", "app_screen": "CategoryListings"},
    {"web": "/city/:slug", "app_screen": "Search"},
]
COMPARISON_REVIEWED_AT = "2026-12-10"
UTM_SOURCES = ("share",)


def comparison_payload(lang):
    return {"manual_only": True, "auto_posting": False}


def comparison_html(site, lang):
    return "<html></html>"


def comparison_markdown(site, lang):
    return "# compare"
'''

SEO_GUIDES = '''
GUIDES = [
    {"slug": "car-inspection"},
    {"slug": "car-ownership-transfer"},
    {"slug": "renting-safely"},
    {"slug": "phone-buying-safety"},
    {"slug": "job-safety"},
]
'''


KEYWORDS = '''
PLANNED_PAGE_TYPES = ("price-band", "district-category", "guide",
                      "facet", "listing-template")
PAGE_TYPE_PATTERNS = {"make-model": ("/model/{category_key}/{make_slug}/{model_slug}",)}
ROUTE_PATTERNS = ("/model/{category_key}/{make_slug}/{model_slug}",
                  "/jobs/{sector_key}")


def verified_city_ids(country):
    return {"sa-ruh"}
'''

INDEX_HTML = '''<!doctype html>
<html lang="ar"><head>
<meta name="robots" content="index, follow" />
<link rel="canonical" href="https://example.test/" />
<script type="application/ld+json">
{"@context": "https://schema.org", "@type": "Organization",
 "name": "x", "url": "https://example.test"}
</script>
<script type="application/ld+json">
{"@context": "https://schema.org", "@type": "WebSite",
 "url": "https://example.test",
 "potentialAction": {"@type": "SearchAction",
   "target": "https://example.test/search?q={search_term_string}"}}
</script>
</head><body><div id="root"></div></body></html>
'''

APP_JS = (
    'export const A = () => <img src="/logo.png" alt="logo" />;\n'
    '<Route path="/compare" />\n'
    '<Route path="/market/city/:slug/:categoryKey" />\n'
    '<Route path="/market/:categoryKey/:brand/:model" />\n'
    '<Route path="/city/:slug/market/:categoryKey/:brand/:model" />\n'
    '<Route path="/guides" />\n'
    '<Route path="/guides/:slug" />\n')


def build_tree(root: Path, overrides: dict[str, str] | None = None) -> Path:
    files = {
        "backend/server.py": SERVER,
        "backend/seo_surfaces.py": SEO_SURFACES,
        "backend/keywords.py": KEYWORDS,
        "frontend/public/index.html": INDEX_HTML,
        "frontend/src/App.js": APP_JS,
        "frontend/src/pages/IntentLandingPage.js":
            'api.get("/seo/landing"); landingFromEndpoint(data);',
        "frontend/src/pages/CategoryPage.js":
            'api.get("/seo/landing");',
        "frontend/src/pages/AnswerPage.js":
            'api.get("/seo/answer");',
        "backend/seo_s5.py": SEO_S5,
        "backend/seo_guides.py": SEO_GUIDES,
        "docs/SEO-S5-ASO-AR.md": "# ASO pack\nStore copy.\n",
        "mobile/App.js": 'Search: "search" '
                         'CategoryListings: "category/:categoryKey"',
        "mobile/src/deepLink.js":
            'screen: "Search", params: { slug: a, country } '
            'screen: "CategoryListings", params: { slug: a, '
            'categoryKey: b, country }',
        "frontend/src/pages/MarketReportPage.js":
            'api.get("/seo/market-report");',
        "frontend/src/pages/GuidePage.js":
            'api.get("/seo/guide"); api.get("/seo/guides");',
        "tools/seo_guard_allowlist.json": json.dumps(
            {"same_as": {}, "img_alt": {}}),
        "vercel.json": json.dumps({
            "rewrites": [
                {"source": source,
                 "destination": "https://backend.example" + source.replace(
                     ":cc(sa|ae|kw|qa|bh|om|eg)", ":cc")}
                for source in guard.REQUIRED_VERCEL_REWRITES] + [
                {"source": "/(.*)", "destination": "/index.html"}],
            "headers": [
                {"source": source, "headers": [
                    {"key": "Cache-Control", "value": "no-cache"}]}
                for source in ("/sw.js", "/boot.js", "/config.js",
                               "/posthog-loader.js", "/voice-call.js")]}),
    }
    files.update(overrides or {})
    for rel, content in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    return root


class SeoGuardTest(unittest.TestCase):
    def run_guard(self, overrides=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = build_tree(Path(tmp.name), overrides)
        return {r.name: r for r in guard.run_checks(root)}

    def assertFails(self, overrides, check):
        results = self.run_guard(overrides)
        self.assertIn(check, results)
        self.assertFalse(results[check].ok,
                         f"{check} should fail: {results[check].detail}")

    def assertPasses(self, overrides, check):
        results = self.run_guard(overrides)
        self.assertTrue(results[check].ok,
                        f"{check} should pass: {results[check].detail}")

    def test_minimal_tree_passes_everything(self):
        results = self.run_guard()
        failed = [f"{r.name}: {r.detail}" for r in results.values()
                  if not r.ok]
        self.assertEqual(failed, [])
        self.assertGreaterEqual(len(results), 25)

    def test_missing_vercel_landing_rewrite_fails(self):
        rewrites = [{"source": source,
                     "destination": "https://backend.example" + source.replace(
                         ":cc(sa|ae|kw|qa|bh|om|eg)", ":cc")}
                    for source in guard.REQUIRED_VERCEL_REWRITES
                    if source != "/model/:path*"]
        rewrites.append({"source": "/(.*)",
                         "destination": "/index.html"})
        self.assertFails(
            {"vercel.json": json.dumps({"rewrites": rewrites})},
            "vercel.rewrites")

    def test_training_bot_allowed_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace(
                "User-agent: GPTBot\\nDisallow: /",
                "User-agent: GPTBot\\nAllow: /")},
            "robots.training_disallows")

    def test_retrieval_bot_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace(
                '"User-agent: PerplexityBot\\nAllow: /\\n"\n', "")},
            "robots.retrieval_allows")

    def test_private_path_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace("Disallow: /wallet\\n",
                                                 "")},
            "robots.private_disallows")

    def test_robots_loop_tuple_style_passes(self):
        loop_server = SERVER.replace(
            '''        "User-agent: GPTBot\\nDisallow: /\\n"
        "User-agent: ClaudeBot\\nDisallow: /\\n"
        "User-agent: Google-Extended\\nDisallow: /\\n"
        "User-agent: anthropic-ai\\nDisallow: /\\n"
        "User-agent: Applebot-Extended\\nDisallow: /\\n"''',
            '''        + "".join(f"User-agent: {bot}\\nDisallow: /\\n"
                  for bot in TRAINING_BOTS)''')
        loop_server = "TRAINING_BOTS = (\"GPTBot\", \"ClaudeBot\", " \
            "\"Google-Extended\", \"anthropic-ai\", " \
            "\"Applebot-Extended\")\n" + loop_server
        self.assertPasses({"backend/server.py": loop_server},
                          "robots.training_disallows")

    def test_robots_group_helper_style_passes(self):
        # seo_surfaces style: for bot in TRAINING_BOTS:
        #     parts.append(_robots_group(bot, ["Disallow: /"]))
        surfaces = SEO_SURFACES + '''
TRAINING_BOTS = ("GPTBot", "ClaudeBot", "Google-Extended",
                 "anthropic-ai", "Applebot-Extended")


def _robots_group(agent, rules):
    return "\\n".join([f"User-agent: {agent}", *rules])


def default_robots_txt(site):
    parts = []
    for bot in TRAINING_BOTS:
        parts.append(_robots_group(bot, ["Disallow: /"]))
    return "\\n".join(parts)
'''
        server = SERVER.replace(
            '''        "User-agent: GPTBot\\nDisallow: /\\n"
        "User-agent: ClaudeBot\\nDisallow: /\\n"
        "User-agent: Google-Extended\\nDisallow: /\\n"
        "User-agent: anthropic-ai\\nDisallow: /\\n"
        "User-agent: Applebot-Extended\\nDisallow: /\\n"''',
            '''        + default_robots_txt("x")''')
        self.assertPasses(
            {"backend/server.py": server,
             "backend/seo_surfaces.py": surfaces},
            "robots.training_disallows")

    def test_robots_reused_loop_var_attribution(self):
        # Same variable for retrieval then training loops: directives
        # must attribute per loop block, not per variable name.
        surfaces = SEO_SURFACES + '''
RETRIEVAL_BOTS = ("OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot",
                  "PerplexityBot")
TRAINING_BOTS = ("GPTBot", "ClaudeBot", "Google-Extended",
                 "anthropic-ai", "Applebot-Extended")


def _robots_group(agent, rules):
    return "\\n".join([f"User-agent: {agent}", *rules])


def default_robots_txt(site):
    parts = []
    for bot in RETRIEVAL_BOTS:
        parts.append(_robots_group(bot, ["Allow: /"]))
    for bot in TRAINING_BOTS:
        parts.append(_robots_group(bot, ["Disallow: /"]))
    return "\\n".join(parts)
'''
        server = SERVER
        for bot in ("OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot",
                    "PerplexityBot"):
            server = server.replace(
                f'        "User-agent: {bot}\\nAllow: /\\n"\n', "")
        for bot in ("GPTBot", "ClaudeBot", "Google-Extended",
                    "anthropic-ai", "Applebot-Extended"):
            server = server.replace(
                f'        "User-agent: {bot}\\nDisallow: /\\n"\n', "")
        overrides = {"backend/server.py": server,
                     "backend/seo_surfaces.py": surfaces}
        self.assertPasses(overrides, "robots.retrieval_allows")
        self.assertPasses(overrides, "robots.training_disallows")

    def test_lifecycle_helper_reference_passes(self):
        server = SERVER.replace(
            '''    if listing.get("status") == "sold":
        robots = "noindex, follow"
''',
            '''    if listing_lifecycle_state(listing) == "ended_grace":
        robots = "noindex, follow"
''')
        self.assertPasses({"backend/server.py": server},
                          "lifecycle.sold_noindex_or_410")

    def test_llms_full_route_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace("/llms-full.txt",
                                                 "/llms-full")},
            "llms.route/llms-full.txt")

    def test_llms_country_missing_fails(self):
        server = SERVER.replace(
            'countries = ", ".join(SUPPORTED_COUNTRIES)',
            'countries = "SA AE KW QA BH OM"')  # EG dropped
        self.assertFails({"backend/server.py": server}, "llms.countries")

    def test_bot_uas_token_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace("duckduckbot|", "")},
            "bot_uas.coverage")

    def test_sitemap_priority_above_one_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace('("", 1.0, "daily")',
                                                 '("", 1.5, "daily")')},
            "sitemap.priority_range")

    def test_sitemap_image_namespace_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace("xmlns:image",
                                                 "xmlns:img")},
            "sitemap.image_namespace")

    def test_hub_threshold_not_used_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace(
                "threshold = CITY_INDEX_MIN_LISTINGS",
                "threshold = 1")},
            "sitemap.hub_threshold")

    def test_capsule_projection_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace(
                "capsule_facts", "capsule_x")},
            "sitemap.capsule_projection")

    def test_nested_index_missing_fails(self):
        self.assertFails(
            {"backend/server.py": SERVER.replace(
                "/sitemaps/listings-index/{shard}.xml",
                "/sitemaps/listings-index.xml")},
            "sitemap.nested_index")

    def test_schema_type_missing_fails(self):
        self.assertFails(
            {"frontend/public/index.html": INDEX_HTML.replace(
                '"@type": "WebSite"', '"@type": "WebPage"')},
            "schema.types")

    def test_city_x_default_missing_fails(self):
        self.assertFails(
            {"backend/seo_surfaces.py": SEO_SURFACES.replace(
                '\'<link rel="alternate" hreflang="x-default" '
                'href="x" />\')', "'')")},
            "bot_html.hreflang_x_default_city")

    def test_sold_handling_missing_fails(self):
        server = SERVER.replace(
            '''    if listing.get("status") == "sold":
        robots = "noindex, follow"
''', "")
        self.assertFails({"backend/server.py": server},
                         "lifecycle.sold_noindex_or_410")

    def test_indexnow_sweep_missing_fails(self):
        server = SERVER.replace(
            "        _refresh_listing_discovery(item, removed=True)\n", "")
        self.assertFails({"backend/server.py": server},
                         "indexnow.from_expiry_sweep")

    def test_same_as_unverified_and_placeholder_fail(self):
        index = INDEX_HTML.replace(
            '"name": "x",',
            '"name": "x", "sameAs": ["https://twitter.com/shaary"],')
        self.assertFails({"frontend/public/index.html": index},
                         "frontend.same_as_verified")
        placeholder = INDEX_HTML.replace(
            '"name": "x",',
            '"name": "x", "sameAs": ["https://example.com/shaary"],')
        self.assertFails({"frontend/public/index.html": placeholder},
                         "frontend.same_as_verified")

    def test_same_as_allowlisted_passes_stale_fails(self):
        index = INDEX_HTML.replace(
            '"name": "x",',
            '"name": "x", "sameAs": ["https://twitter.com/shaary"],')
        allow = json.dumps({"same_as": {
            "https://twitter.com/shaary":
                "ownership verified 2026-12-10"}, "img_alt": {}})
        self.assertPasses(
            {"frontend/public/index.html": index,
             "tools/seo_guard_allowlist.json": allow},
            "frontend.same_as_verified")
        self.assertFails({"tools/seo_guard_allowlist.json": allow},
                         "frontend.same_as_verified")

    def test_img_without_alt_fails_allowlist_exact_count(self):
        app = APP_JS + 'export const B = () => <img src="/x.png" />;\n'
        self.assertFails({"frontend/src/App.js": app}, "frontend.img_alt")
        allow = json.dumps({"same_as": {}, "img_alt": {
            "frontend/src/App.js": {"count": 1,
                                    "reason": "decorative spacer"}}})
        self.assertPasses(
            {"frontend/src/App.js": app,
             "tools/seo_guard_allowlist.json": allow},
            "frontend.img_alt")
        # Stale: allowlist remains after the img gains an alt.
        self.assertFails({"tools/seo_guard_allowlist.json": allow},
                         "frontend.img_alt")

    def test_img_alt_inside_expression_tag(self):
        app = ('export const A = () => '
               '<img src={pick(a > b ? x : y)} alt={title} />;\n')
        self.assertPasses({"frontend/src/App.js": app}, "frontend.img_alt")

    def test_escrow_claim_fails_negation_passes(self):
        index = INDEX_HTML.replace(
            "</body>", "<p>We hold your payment in escrow.</p></body>")
        self.assertFails({"frontend/public/index.html": index},
                         "claims.no_escrow")
        negated = INDEX_HTML.replace(
            "</body>", "<p>We provide no escrow and never hold "
                       "your payment.</p></body>")
        self.assertPasses({"frontend/public/index.html": negated},
                          "claims.no_escrow")

    def test_aggregate_rating_fails(self):
        server = SERVER.replace(
            '{"@type": "Product",',
            '{"@type": "Product", "aggregateRating": '
            '{"@type": "AggregateRating", "ratingValue": "4.9"},')
        self.assertFails({"backend/server.py": server},
                         "claims.no_fake_rating")

    def test_cli_exit_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = build_tree(Path(tmp))
            self.assertEqual(guard.main(["--root", str(root)]), 0)
            (root / "frontend/src/App.js").write_text(
                "<img src='/x.png' />\n", encoding="utf-8")
            self.assertEqual(guard.main(["--root", str(root)]), 1)
            self.assertEqual(
                guard.main(["--root", str(root), "--list"]), 0)


if __name__ == "__main__":
    unittest.main()
