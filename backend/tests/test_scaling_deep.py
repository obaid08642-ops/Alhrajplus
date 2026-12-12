"""Axis-3 scaling-deep: deploy cap arithmetic, CDN header split,
capacity table to 1M, degradation order. Pure functions, no server."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import scale_layer as sl  # noqa: E402


def test_old_800_cap_and_new_cap():
    assert sl.deploy_cap(10, 80)["hard_inflight_cap"] == 800
    new = sl.deploy_cap(50, 80)
    assert new["hard_inflight_cap"] == 4000
    assert new["autoscaler_target_inflight"] == 2400


def test_split_cdn_headers_public_smaxage():
    out = sl.split_cdn_headers(
        "public, s-maxage=120, stale-while-revalidate=300")
    assert out["Cache-Control"] == \
        "public, max-age=0, stale-while-revalidate=300"
    assert "max-age=120" in out["CDN-Cache-Control"]
    assert "stale-if-error=3600" in out["CDN-Cache-Control"]
    assert "s-maxage" not in out["Cache-Control"]


def test_split_cdn_headers_never_touches_private():
    assert sl.split_cdn_headers("private, no-store") is None
    assert sl.split_cdn_headers("no-store") is None
    assert sl.split_cdn_headers("public, max-age=60") is None
    assert sl.split_cdn_headers("") is None


def test_split_cdn_headers_immutable_static():
    cc = "public, max-age=31536000, s-maxage=31536000, immutable"
    out = sl.split_cdn_headers(cc)
    assert out["Cache-Control"] == cc


def test_capacity_table_10k_100k_1m_monotonic_and_costed():
    rows = sl.capacity_table()
    assert [r["concurrent_users"] for r in rows] == \
        [10_000, 100_000, 1_000_000]
    rps = [r["offered_rps"] for r in rows]
    assert rps == sorted(rps) and rps[0] > 900 and rps[-1] > 90_000
    for r in rows:
        assert r["origin_rps_after_cdn"] < r["offered_rps"]
        assert 0 < r["app_compute_usd_month_at_duty"] < \
            r["app_compute_usd_month_peak_24x7"]
        assert r["infra_class"] and r["cost_class"]
    # 1M: pool floor alone demands thousands of Mongo connections ->
    # sharding / bigger tier is mandatory, not optional.
    assert rows[-1]["mongo_connections_at_pool_floor"] > 1200


def test_degradation_ladder_core_sheds_last():
    names = [n for n, _ in sl.DEGRADATION_LADDER]
    assert names.index("analytics_impressions") < \
        names.index("browse_detail_reads") < \
        names.index("chat_publish_auth")
