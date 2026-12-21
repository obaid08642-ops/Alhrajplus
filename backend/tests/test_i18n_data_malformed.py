"""Malformed i18n_data inputs must fail closed, not crash or leak
country-scoped nodes via substring matching on a bare string."""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import i18n_data as m  # noqa: E402

BAD = [None, True, 123, 1.5, math.nan, {"x": 1}, ["x"], b"x", 10 ** 5000]


def test_non_string_text_and_lang_fail_closed():
    for bad in BAD:
        assert m.t_option(bad, "en") == ""
        assert m.t_category(bad, "en") == ""
        assert m.t_label(bad, "en") == ""
    for bad in BAD:
        assert m.t_label("الماركة", bad) == "الماركة"


def test_healthy_translation_unchanged():
    assert m.t_label("الماركة", "en") == "Make"
    assert m.t_label("الماركة", "ar") == "الماركة"
    assert m.t_category("متفرقات", "en") == "Misc"
    assert m.t_option("غير موجود", "en") == "غير موجود"
    assert m.t_option("", "en") == ""


def test_localize_malformed_shapes_do_not_crash():
    for bad in [None, "abc", 123, {"a": 1}]:
        assert m.localize_categories(bad, "ar") == []
    out = m.localize_categories(
        ["x", {"name_ar": "أ", "labels": "bad", "subcategories": "xy",
               "fields": {"k": 1}, "label_ar_by_country": "SA"}],
        ["en"], 123)
    assert len(out) == 1 and out[0]["name"] == "أ"
    assert out[0]["subcategories"] == [] and out[0]["fields"] == []


def test_localize_malformed_field_parts():
    cat = [{"name_ar": "أ", "fields": [
        {"label_ar": "ح", "options": ["o1", 123],
         "options_detail": ["bad", None], "variants": "xy"},
        "bad",
    ]}]
    out = m.localize_categories(cat, "en", "SA")
    field = out[0]["fields"][0]
    assert field["options_ar"] == ["o1", 123]
    assert field["options"] == ["o1", ""]
    assert field["variants"] == []


def test_country_scope_exact_not_substring():
    cat = [{"name_ar": "أ", "subcategories": [
        {"name_ar": "س", "countries": "SA"},
        {"name_ar": "ص", "countries": ["SA"]},
        {"name_ar": "ع"},
    ]}]
    names = [s["name"] for s in
             m.localize_categories(cat, "ar", "S")[0]["subcategories"]]
    assert names == ["ع"]
    names = [s["name"] for s in
             m.localize_categories(cat, "ar", "SA")[0]["subcategories"]]
    assert names == ["ص", "ع"]


def test_healthy_localize_unchanged():
    cat = [{"name_ar": "سيارات", "name_en": "Cars",
            "labels": {"ar": "سيارات", "en": "Cars"},
            "subcategories": [{"name_ar": "سيدان", "name_en": "Sedan",
                               "labels": {"ar": "سيدان", "en": "Sedan"}}],
            "fields": [{"label_ar": "الماركة", "label_en": "Make",
                        "labels": {"ar": "الماركة", "en": "Make"},
                        "options": ["جديد"], "options_detail": [
                            {"label_ar": "جديد", "label_en": "New",
                             "labels": {"ar": "جديد", "en": "New"}}]}]}]
    out = m.localize_categories(cat, "en", "SA")
    assert out[0]["name"] == "Cars"
    assert out[0]["subcategories"][0]["name"] == "Sedan"
    assert out[0]["fields"][0]["label"] == "Make"
    assert out[0]["fields"][0]["options"] == ["New"]
    assert out[0]["fields"][0]["options_ar"] == ["جديد"]
    assert m.localize_categories(cat, "xx")[0]["name"] == "سيارات"
