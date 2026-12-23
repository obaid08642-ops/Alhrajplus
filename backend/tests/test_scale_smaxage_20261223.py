"""Scale 2026-12-23: FastAPI public reads carry s-maxage (not only
CDN-Cache-Control) so generic shared caches and pollers are served at
the edge; detail sub-reads are shared-cached, the phone-bearing main
detail route is never promoted."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from edge_cache import edge_policy, public_route_kind  # noqa: E402


def _policy(path, headers=None, response=None):
    return edge_policy(
        method="GET", path=path, query_string="country_code=EG&lang=ar",
        status=200, request_headers=headers or {},
        response_headers=response or {"cache-control": "public, max-age=60"})


def test_listings_and_detail_subreads_carry_smaxage():
    for path, edge in (("/api/listings", 60),
                       ("/api/listings/abc/comments", 120),
                       ("/api/listings/abc/similar", 120),
                       ("/api/sellers/abc", 120)):
        out = _policy(path, response={"cache-control": "public, max-age=600"})
        assert out is not None, path
        assert f"s-maxage={edge}" in out["Cache-Control"], (path, out)
        assert "stale-if-error=" in out["Cache-Control"]
        assert f"max-age={edge}" in out["CDN-Cache-Control"]


def test_main_detail_with_phone_never_promoted():
    # /api/listings/{id} carries seller phone: no shared-cache kind.
    assert public_route_kind("/api/listings/abc") is None
    out = _policy("/api/listings/abc",
                  response={"cache-control": "private, no-cache"})
    assert out is None


def test_authenticated_and_private_never_shared():
    out = _policy("/api/listings",
                  headers={"authorization": "Bearer x"})
    assert out["Cache-Control"] == "private, no-cache"
    assert _policy("/api/listings",
                   response={"cache-control": "private, max-age=60"}) is None
