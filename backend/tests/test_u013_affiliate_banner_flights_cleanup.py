"""U-013: no paid banners/affiliate/misleading flights remnants.

Python is retired (cleanup only; Workers is truth). Paid-banner
surfaces answer explicit 410 with no serving/counting/storage code
behind them, operational site banner refuses affiliate/payment
links (Workers twin), and no flights surface is advertised.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import edge_cache  # noqa: E402
import keywords  # noqa: E402
import media_storage  # noqa: E402
import security_ops  # noqa: E402
import seo_surfaces  # noqa: E402
import server  # noqa: E402
import site_controls  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

CLIENT = TestClient(server.app, raise_server_exceptions=False)
SRC = open(os.path.join(os.path.dirname(__file__), "..", "server.py"),
           encoding="utf-8").read()


def test_paid_banner_surfaces_410_and_no_dead_code():
    for method, path in (("GET", "/api/ads"),
                         ("POST", "/api/ads/x/impression"),
                         ("POST", "/api/ads/x/click"),
                         ("GET", "/api/admin/ads"),
                         ("POST", "/api/admin/ads"),
                         ("PUT", "/api/admin/ads/x"),
                         ("DELETE", "/api/admin/ads/x"),
                         ("GET", "/api/affiliate"),
                         ("POST", "/api/affiliate/click")):
        res = CLIENT.request(method, path)
        assert res.status_code == 410, (method, path, res.status_code)
        assert res.json()["code"] == "feature_removed"
    for gone in ("class AdIn", "class AdPatchIn", "_validated_ad_doc",
                 "_ad_event", "_AD_PUBLIC_FIELDS", "Trip.com",
                 "RATE_LIMIT_ADS"):
        assert gone not in SRC, gone
    # Legacy rows stay frozen for audit/media-reference scans only.
    assert "db.ads.find" in SRC  # reference scan, never serving


def test_no_ads_upload_folder_cache_or_indexes():
    assert "ads" not in media_storage.FOLDERS
    assert all(c != "ads" for c, _, _ in security_ops.INDEX_REGISTRY)
    assert edge_cache.public_route_kind("/api/ads") is None or \
        edge_cache.public_route_kind("/api/ads") != "listings"


def test_operational_banner_refuses_affiliate_payment_links():
    for url in ("https://x.example/affiliate?ref=1",
                "https://x.example/checkout",
                "/wallet/topup", "https://x.example/showcase"):
        out = site_controls.public_banner(
            {"enabled": True, "text_ar": "صيانة", "url": url})
        assert out["url"] == "", url
        try:
            site_controls.validate_site_control("banner", {
                "enabled": True, "text_ar": "صيانة", "url": url})
            raise AssertionError(url)
        except ValueError:
            pass
    ok = site_controls.public_banner(
        {"enabled": True, "text_ar": "صيانة", "url": "/safety"})
    assert ok["url"] == "/safety"


def test_no_misleading_flights_surface():
    assert "/flights" not in keywords.ROUTE_PATTERNS
    assert all(path != "/flights"
               for path, _, _ in server._sitemap_static_pages())
    assert "flights" not in server._build_assistant_prompt("en")
    seo_src = open(seo_surfaces.__file__, encoding="utf-8").read()
    assert "/flights" not in seo_src
    assert "flight offers" not in seo_src
