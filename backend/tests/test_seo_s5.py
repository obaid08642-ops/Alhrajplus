"""SEO S5 slice B — ASO/deep-links/social-deals/comparison contracts."""
from pathlib import Path

import pytest

import seo_s5

ROOT = Path(__file__).resolve().parents[2]
SHA = ":".join(f"{i:02X}" for i in range(32))


def test_association_files_404_until_configured():
    assert seo_s5.android_asset_links({}) == []
    assert seo_s5.apple_app_site_association({}) == {}
    # Placeholders are config-required, never served as identity.
    assert seo_s5.android_asset_links(
        {"ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS":
         "REPLACE_WITH_SHA256"}) == []
    assert seo_s5.apple_app_site_association(
        {"IOS_UNIVERSAL_LINK_APP_IDS":
         "REPLACE_WITH_TEAM.com.harajplus.app"}) == {}
    assert seo_s5.apple_app_site_association(
        {"APPLE_TEAM_ID": "YOUR_TEAM_ID"}) == {}
    # Repeated-byte fingerprint / repeated-char team id are
    # placeholders, never a served identity.
    assert seo_s5.android_asset_links(
        {"ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS":
         ":".join(["00"] * 32)}) == []
    assert seo_s5.apple_app_site_association(
        {"APPLE_TEAM_ID": "AAAAAAAAAA"}) == {}


def test_association_files_generated_from_env():
    statements = seo_s5.android_asset_links(
        {"ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS": SHA.lower()})
    assert statements[0]["target"]["package_name"] == "com.harajplus.app"
    assert statements[0]["target"]["sha256_cert_fingerprints"] == [SHA]
    doc = seo_s5.apple_app_site_association({"APPLE_TEAM_ID": "ABCDE12345"})
    detail = doc["applinks"]["details"][0]
    assert detail["appIDs"] == ["ABCDE12345.com.harajplus.app"]
    paths = {c["/"] for c in detail["components"]
             if not c.get("exclude")}
    assert {"/listing/*", "/category/*", "/city/*"} <= paths
    # Country-prefixed share links (/{cc}/listing/...) must be
    # claimed too, matching Android intent filters + Workers AASA.
    assert {"/*/listing/*", "/*/category/*", "/*/city/*",
            "/*/seller/*", "/*/company/*"} <= paths
    # /compare is web-only: AASA must not claim it into the app,
    # and city report/model/jobs sub-surfaces stay in browser.
    assert "/compare" not in paths
    excluded = {c["/"] for c in detail["components"]
                if c.get("exclude")}
    assert {"/city/*/market/*", "/city/*/model/*",
            "/city/*/jobs/*", "/*/city/*/market/*",
            "/*/city/*/model/*", "/*/city/*/jobs/*"} <= excluded


def test_deep_link_map_covers_listing_category_city():
    web = {r["web"] for r in seo_s5.DEEP_LINK_ROUTES}
    assert {"/listing/:id", "/category/:categoryKey",
            "/city/:slug", "/city/:slug/:categoryKey"} <= web
    status = seo_s5.deep_link_config_status({})
    assert status["android_app_links_configured"] is False
    assert status["missing_env"]
    assert "final_domain_blocked" in status
    # Journey merge (2026-12-31) removed the CityCategory/CitySearch
    # alias routes; city URLs land on canonical screens via
    # mobile/src/deepLink.js parseDeepLink.
    screens = {r["web"]: r["app_screen"]
               for r in seo_s5.DEEP_LINK_ROUTES}
    assert screens["/city/:slug/:categoryKey"] == "CategoryListings"
    assert screens["/city/:slug"] == "Search"
    deep_link = (ROOT / "mobile" / "src" / "deepLink.js").read_text(
        encoding="utf-8")
    assert 'screen: "Search", params: { slug: a' in deep_link
    assert ('screen: "CategoryListings", params: { slug: a, '
            'categoryKey: b') in deep_link


def test_utm_convention_rejects_unknown_taxonomy():
    url = seo_s5.build_utm_url(
        "https://example.test/listing/abc", source="whatsapp",
        campaign="Deal Day", content="abc")
    assert "utm_source=whatsapp" in url
    assert "utm_campaign=deal-day" in url
    with pytest.raises(ValueError):
        seo_s5.build_utm_url("https://example.test/x", source="myspace")
    with pytest.raises(ValueError):
        seo_s5.build_utm_url("javascript:alert(1)", source="copy")


def _listing(**over):
    base = {"id": "l1", "slug": "camry-2020", "title": "كامري 2020",
            "category": "cars", "city": "الرياض", "price": 75000,
            "currency_code": "SAR", "status": "active",
            "images": ["/uploads/camry.jpg"], "custom_fields": {}}
    base.update(over)
    return base


def test_deal_post_manual_honest_price_and_utm():
    post = seo_s5.deal_post(
        _listing(), site="https://example.test",
        canonical_url="https://example.test/listing/camry-2020",
        channel="telegram")
    assert post["manual_only"] is True and post["auto_posting"] is False
    assert "75,000 SAR" in post["text"]
    assert "utm_source=telegram" in post["url"]
    assert post["share_intents"]["whatsapp"].startswith("https://wa.me/")
    # Auction/job/on-request/ended never advertise a price.
    for over in ({"listing_format": "auction"}, {"category": "jobs"},
                 {"category": "services"}, {"category": "auctions"},
                 {"custom_fields": {"price_mode": "on_request"}},
                 {"custom_fields": {"price_mode": "free"}},
                 {"price": "75000"}, {"currency_code": ""},
                 {"status": "sold"}):
        post = seo_s5.deal_post(
            _listing(**over), site="https://example.test",
            canonical_url="https://example.test/listing/camry-2020")
        assert "75,000" not in post["text"], over


def test_og_audit_and_image_normalization():
    assert seo_s5.absolute_image_url(
        "/uploads/a.jpg", "https://example.test") == \
        "https://example.test/uploads/a.jpg"
    assert seo_s5.absolute_image_url(
        "data:image/png;base64,xx", "https://example.test").endswith(
        "/og-image.png")
    good = seo_s5.comparison_html("https://example.test", "ar")
    assert seo_s5.audit_og_tags(good)["ok"] is True
    bad = '<meta property="og:image" content="/relative.jpg" />'
    audit = seo_s5.audit_og_tags(bad)
    assert audit["ok"] is False and "og:title" in audit["missing"]


def test_comparison_dated_sourced_no_hidden_metadata():
    for lang in ("ar", "en"):
        payload = seo_s5.comparison_payload(lang)
        assert payload["reviewed_at"] == "2026-08-16"
        assert payload["updated_at"] == "2026-12-10"
        assert {p["key"] for p in payload["platforms"]} == {
            "shaary", "haraj", "opensooq", "dubizzle"}
        assert all(p["source"] for p in payload["platforms"][1:])
        html_doc = seo_s5.comparison_html("https://example.test", lang)
        assert 'name="keywords"' not in html_doc
        assert "display:none" not in html_doc.replace(" ", "")
        import html as _h
        assert payload["disclaimer"] in _h.unescape(html_doc)
        # Not-observed wording, never an absence claim.
        assert ("غير مذكور في الصفحة المدققة" in html_doc if lang == "ar"
                else "Not stated on the audited page" in html_doc)
        markdown = seo_s5.comparison_markdown(
            "https://example.test", lang)
        assert payload["reviewed_at"] in markdown
        assert payload["disclaimer"] in markdown
        assert payload["rows"][0]["feature"] in markdown


def test_aso_doc_has_no_competitor_names():
    aso = (ROOT / "docs" / "SEO-S5-ASO-AR.md").read_text(encoding="utf-8")
    for name in ("opensooq", "dubizzle", "haraj.com", "دوبزل",
                 "السوق المفتوح"):
        assert name not in aso.lower()
    assert "محظور عند المالك" in aso


def test_share_urls_reject_malformed_host_port_and_backslash():
    site = "https://example.test"
    for bad in (r"/\evil.example/x.jpg", "https://[::1/x.jpg",
                "https://example.com:abc/x.jpg",
                "https://example.com:99999/x.jpg",
                "https://example.com:0/x.jpg",
                "https://user:pass@example.com/x.jpg",
                "https:///x.jpg"):
        assert seo_s5.absolute_image_url(bad, site) == \
            f"{site}/og-image.png", bad
        with pytest.raises(ValueError):
            seo_s5.build_utm_url(bad, source="whatsapp")
    assert seo_s5.absolute_image_url(
        "https://res.cloudinary.com/a.jpg", site) == \
        "https://res.cloudinary.com/a.jpg"
    assert seo_s5.absolute_image_url(
        "/uploads/a.jpg", site) == f"{site}/uploads/a.jpg"
    assert "utm_source=whatsapp" in seo_s5.build_utm_url(
        "https://example.test:8443/listing/x", source="whatsapp")
