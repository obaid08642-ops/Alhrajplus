"""Round-6 smoke regressions (source-level guards for defects whose
live proof is tools/smoke_local.py 178 checks).

1. Favorites + saved-search run returned full listing docs -> hidden
   contact_phone leaked to any favoriter. Card projection only.
2. Leaderboard/referral counted unverified sybil signups.
3. Cloudinary signature folder prefix check signed traversals.
4. /search $text fallback kept $text inside $and -> fallback 500ed.
5. AI POST endpoints had no rate-limit bucket (paid providers).
6. Banned seller profile/trust/ratings stayed public; ratings
   exposed author_id and accepted cross-country raters.
"""
import os

SRC = open(os.path.join(os.path.dirname(__file__), "..", "server.py"),
           encoding="utf-8").read()


def test_favorites_and_saved_run_card_projection():
    assert 'public_listing_filter_for_country(active_cc, {"id": {"$in": listing_ids}}), CARD_PROJECTION' in SRC
    assert "db.listings.find(base, CARD_PROJECTION)" in SRC


def test_leaderboard_qualified_only():
    assert '"email_verified": True' in SRC
    assert '{"referred_by": code, "email_verified": True' in SRC


def test_cloudinary_folder_exact():
    assert 'folder not in ("listings", "stories", "avatars", "ads", "chat", "resumes")' in SRC
    assert "folder.startswith(p.rstrip" not in SRC


def test_search_fallback_rebuilds_filter():
    assert "fallback_query = public_listing_filter_for_country(" in SRC


def test_ai_rate_bucket():
    assert "_AI_PAID_POSTS" in SRC


def test_banned_seller_and_rating_privacy():
    assert '{"id": seller_id, "banned": {"$ne": True}}' in SRC
    assert 'r.pop("author_id", None)' in SRC
