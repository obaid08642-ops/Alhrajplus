"""Admin controls pack: pure merge/decision logic in site_controls."""
from site_controls import (
    apply_catalog_overrides,
    country_disabled,
    moderation_needs_review,
    public_banner,
)

CATS = [
    {"key": "cars", "name_ar": "السيارات", "name_en": "Cars"},
    {"key": "jobs", "name_ar": "وظائف", "name_en": "Jobs"},
    {"key": "phones", "name_ar": "جوالات", "name_en": "Phones"},
]


def test_disabled_categories_filtered():
    out = apply_catalog_overrides(CATS, {"disabled": ["jobs"]})
    assert [c["key"] for c in out] == ["cars", "phones"]


def test_custom_category_appended_once():
    overrides = {"custom": [{"key": "boats", "name_ar": "قوارب", "name_en": "Boats", "icon": "Ship"}]}
    out = apply_catalog_overrides(CATS, overrides)
    assert out[-1]["key"] == "boats" and out[-1]["custom"] is True
    out2 = apply_catalog_overrides(out, overrides)
    assert [c["key"] for c in out2].count("boats") == 1


def test_order_applied_with_unlisted_last():
    out = apply_catalog_overrides(CATS, {"order": ["phones", "cars"]})
    assert [c["key"] for c in out] == ["phones", "cars", "jobs"]


def test_country_disabled_case_insensitive():
    assert country_disabled("qa", {"disabled": ["QA"]}) is True
    assert country_disabled("SA", {"disabled": ["QA"]}) is False
    assert country_disabled(None, {"disabled": ["QA"]}) is False


def test_moderation_rules():
    settings = {"require_review_new_sellers": True, "require_phone_verified": True, "min_trust_score": 60}
    assert moderation_needs_review({"phone_verified": False, "trust_score": 90}, settings) is True
    assert moderation_needs_review({"phone_verified": True, "trust_score": 40}, settings) is True
    assert moderation_needs_review({"phone_verified": True, "trust_score": 80}, settings) is False
    assert moderation_needs_review({"phone_verified": False, "trust_score": 0}, {}) is False
    assert moderation_needs_review({"phone_verified": False}, {"require_review_new_sellers": True, "require_phone_verified": False}) is False


def test_public_banner_gating():
    assert public_banner({}) == {}
    assert public_banner({"enabled": False, "text_ar": "x"}) == {}
    assert public_banner({"enabled": True, "text_ar": "", "text_en": ""}) == {}
    b = public_banner({"enabled": True, "text_ar": "صيانة الليلة", "level": "warning", "url": "https://x"})
    assert b["text_ar"] == "صيانة الليلة" and b["level"] == "warning"
    assert public_banner({"enabled": True, "text_en": "Hi", "level": "weird"})["level"] == "info"


def test_public_banner_drops_backslash_and_whitespace_url_smuggling():
    # Legacy stored documents predate the write gate; the public
    # payload is the defense-in-depth layer and must not serve a
    # URL browsers normalize into a protocol-relative jump.
    for bad in ("/\\evil.example/phish", "/\\/evil.example",
                "/\t/evil.example", "/\n/evil.example",
                "https://ok.example\\@evil.example"):
        b = public_banner({"enabled": True, "text_en": "Hi", "url": bad})
        assert b["url"] == "", bad
    for good in ("https://ok.example/x", "/listings?c=SA", "/"):
        b = public_banner({"enabled": True, "text_en": "Hi", "url": good})
        assert b["url"] == good, good
