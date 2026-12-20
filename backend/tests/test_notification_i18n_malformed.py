"""Malformed stored values must never crash notification rendering."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import notification_i18n as n  # noqa: E402


def test_render_non_str_template_id():
    assert n.render(["kyc_approved"], "en") == ("", "")
    assert n.render({"a": 1}, "en") == ("", "")
    assert n.render(None, "en") == ("", "")


def test_email_non_str_kind_and_name():
    out = n.email_strings(["verify_email"], "en", name=["Ahmed"])
    assert out["lang"] == "en" and out["dir"] == "ltr"
    out = n.email_strings("verify_email", "en", name=123)
    assert "Ahmed" not in out["greeting"] and "123" not in out["greeting"]


def test_render_container_param_not_stringified():
    title, body = n.render("support_reply", "en", text=["x"])
    assert "['x']" not in body
    title, body = n.render("support_reply", "en", text="hello")
    assert body.endswith("hello")


def test_normalize_language_non_str():
    assert n.normalize_language(["en"]) == "ar"
    assert n.normalize_language(123) == "ar"
    assert n.normalize_language("EN-us") == "en"
    assert n.normalize_language("ar") == "ar"


def test_valid_inputs_unchanged():
    title, body = n.render("kyc_approved", "en")
    assert title == "Your identity is verified"
    out = n.email_strings("verify_email", "en", name="Ahmed")
    assert out["greeting"].startswith("Hello Ahmed")
