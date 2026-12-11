"""Phase 9 re-verification regression tests (cross-phase seam defects).

Covers: SEO finder moderation/demo/test policy, by-slug seeker-phone
parity, stored trust_score never in public payloads, bidder identity
never public, localized-feed Vary, detail cache honesty.
"""
import inspect
from pathlib import Path

import server

ROOT = Path(__file__).resolve().parents[2]
SRC = (ROOT / "backend" / "server.py").read_text(encoding="utf-8")


def test_public_bid_strips_identity():
    bid = {"id": "b1", "user_id": "u-secret", "amount": 500,
           "created_at": "2026-12-10T00:00:00Z", "listing_id": "l1"}
    pub = server._public_bid(bid)
    assert pub == {"amount": 500, "created_at": "2026-12-10T00:00:00Z"}
    assert server._public_bid(None) is None


def test_seo_finder_uses_public_policy():
    src = inspect.getsource(server._find_active_listing_for_seo)
    assert "public_listing_filter" in src
    assert '"active", "expired"' in src


def test_by_slug_seeker_privacy_parity():
    src = inspect.getsource(server.get_listing_by_slug)
    assert "seeker_contact_hidden" in src
    assert "contact_hidden" in src
    assert "comment_count" in src


def test_detail_cache_never_shared():
    for fn in (server.get_listing, server.get_listing_by_slug):
        src = inspect.getsource(fn)
        assert "private, no-cache" in src
        assert "s-maxage" not in src


def test_stored_trust_score_not_in_public_projections():
    # Signup-default trust_score must not ride in seller/following/detail
    # payloads; computed seller_trust is the only public signal.
    import re
    assert not re.search(r'"trust_score": 1[,}]', SRC)
    assert '"trust_score": user.get("trust_score")' not in SRC


def test_bid_broadcasts_use_public_projection():
    assert '"bid": _public_bid(bid)' in SRC
    assert 'public_top = _public_bid(top)' in SRC and '"top_bid": public_top' in SRC
    assert 'it["top_bid"] = _public_bid(top)' in SRC


def test_localized_feeds_vary_on_language():
    # Every public s-maxage listing feed localizes card facts, so the
    # shared cache key must include the language header.
    assert SRC.count('"Vary": "Accept-Encoding",\n            "X-Cache-Ready"') == 0
