"""Malformed edge-cache inputs must fail closed, not crash or
purge single letters (bare-string schedule values)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from edge_cache import CloudflarePurger, edge_policy, public_route_kind  # noqa: E402


def test_bare_string_schedule_is_one_value_not_letters():
    p = CloudflarePurger()
    p.schedule_tags("cc:SA")
    p.schedule_urls("https://example.test/api/listings")
    assert list(p._tags) == ["cc:SA"]
    assert list(p._urls) == ["https://example.test/api/listings"]


def test_non_collection_schedule_schedules_nothing():
    p = CloudflarePurger()
    p.schedule_tags(123)
    p.schedule_prefixes({"cc:SA": 1})
    assert p._tags == {} and p._prefixes == {}


def test_huge_or_bool_coalesce_falls_back_to_default():
    assert CloudflarePurger(coalesce_s=10 ** 400).coalesce_s == 2.0
    assert CloudflarePurger(coalesce_s=True).coalesce_s == 2.0
    assert CloudflarePurger(coalesce_s=5).coalesce_s == 5.0


def test_bool_or_fractional_max_queue_falls_back():
    assert CloudflarePurger(max_queue=True).max_queue == 5000
    assert CloudflarePurger(max_queue=150.9).max_queue == 5000
    assert CloudflarePurger(max_queue=250).max_queue == 250


def test_non_string_config_and_path_do_not_crash():
    p = CloudflarePurger(zone_id=123, api_token=None, site_url=[])
    assert p.configured is False and p.site_url == ""
    assert public_route_kind(123) is None
    assert public_route_kind("/api/listings") == "listings"


def test_non_dict_headers_do_not_crash_and_healthy_unchanged():
    out = edge_policy(method="GET", path="/api/listings",
                      query_string="country_code=EG", status=200,
                      request_headers=None, response_headers=None)
    assert out["Cache-Tag"] == "cc:EG,kind:listings:EG"
    assert "max-age=60" in out["CDN-Cache-Control"]
