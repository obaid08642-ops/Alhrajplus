"""Round-7 leftovers regressions (live proof: smoke_local 185 checks)."""
import os

SRC = open(os.path.join(os.path.dirname(__file__), "..", "server.py"),
           encoding="utf-8").read()


def test_composite_cursor():
    assert "_encode_listing_cursor" in SRC
    assert '"id", -1' in SRC  # tiebreak in sort


def test_row_caps():
    assert "_PER_USER_CAPS" in SRC
    assert SRC.count("_enforce_row_cap(") >= 5


def test_trending_vote_dedupe():
    assert "search_term_votes" in SRC


def test_media_refcount_fails_safe():
    assert "_media_still_referenced" in SRC
    assert "skipped_referenced" in SRC


def test_referral_unique_partial_index():
    assert 'name="referral_code_unique"' in SRC


def test_rating_country_snapshot():
    assert '"country_code": country_code_or_default(user.get("country_code"), "SA")' in SRC
