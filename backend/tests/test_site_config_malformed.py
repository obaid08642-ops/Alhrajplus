"""Malformed stored env must fail closed, never crash or mint fakes."""
import site_config as s

H = 10 ** 5000


def test_huge_int_env_fails_closed_not_crash():
    assert s.site_url({"SITE_URL": H}) == s.FALLBACK_SITE_URL
    assert s.configured_site_url({"SITE_URL": H}) == ""
    errors = s.env_errors({"SITE_URL": H}, production=True)
    assert any("not set" in e for e in errors)


def test_non_string_values_are_unset_not_stringified():
    assert s.support_email({"SUPPORT_EMAIL": True}).startswith("support@")
    assert s.store_urls({"APP_STORE_URL": ["https://x"]})["app_store"] == ""
    assert s.canonical(H, {}) == s.FALLBACK_SITE_URL


def test_non_mapping_env_fails_closed():
    assert s.site_url(["SITE_URL"]) == s.FALLBACK_SITE_URL
    assert s.env_errors("nope", production=True)


def test_healthy_unchanged():
    assert s.site_url({"SITE_URL": "example.com"}) == "https://example.com"
    assert s.support_email({"SUPPORT_EMAIL": " a@b.com "}) == "a@b.com"
    assert s.canonical("/listing/1", {"SITE_URL": "example.com"}) == \
        "https://example.com/listing/1"
