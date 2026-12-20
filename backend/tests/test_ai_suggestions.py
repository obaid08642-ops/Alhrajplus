"""Phase 3 slice 3F: AI suggestions are taxonomy-validated, unknown
keys/values dropped, confidence carried only when supplied."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from ai_suggestions import (  # noqa: E402
    field_spec_for_prompt, sanitize_condition_and_price,
    sanitize_subcategory, sanitize_suggestions,
)


def test_valid_suggestions_pass_with_confidence():
    sugg, dropped = sanitize_suggestions("cars", "cars_used", [
        {"key": "transmission", "value": "automatic", "confidence": 0.9},
        {"key": "year", "value": "2020"},
        {"key": "brand", "value": "Toyota", "confidence": 80},
    ])
    by_key = {s["key"]: s for s in sugg}
    assert by_key["transmission"]["value"] == "automatic"
    assert by_key["transmission"]["confidence"] == 0.9
    assert by_key["year"]["value"] == 2020
    assert by_key["year"]["confidence"] is None  # not invented
    assert by_key["brand"]["confidence"] == 0.8  # percent normalized
    assert dropped == []


def test_unknown_keys_and_values_dropped():
    sugg, dropped = sanitize_suggestions("cars", "cars_used", [
        {"key": "not_a_field", "value": "x"},
        {"key": "transmission", "value": "warp_drive"},
        {"key": "brand", "value": "NonexistentMake9000"},
        {"key": "year", "value": "not-a-year"},
        {"key": "negotiable", "value": True},
        {"key": "fuel_type", "value": "petrol"},
    ])
    assert [s["key"] for s in sugg] == ["fuel_type"]
    assert set(dropped) == {"not_a_field", "transmission", "brand",
                            "year", "negotiable"}


def test_legacy_arabic_value_normalizes():
    sugg, _ = sanitize_suggestions("cars", "cars_used",
                                   {"transmission": "أوتوماتيك"})
    assert sugg and sugg[0]["value"] == "automatic"


def test_multi_and_country_scoping():
    sugg, dropped = sanitize_suggestions(
        "cars", "cars_used",
        [{"key": "features", "value": ["sunroof", "bogus_feature"]}])
    # One bogus member poisons the suggestion rather than storing junk.
    assert sugg == [] and dropped == ["features"]


def test_subcategory_must_belong_to_category():
    assert sanitize_subcategory("cars", "cars_used") == "cars_used"
    assert sanitize_subcategory("cars", "smartphones") == ""
    assert sanitize_subcategory("cars", "story") == ""
    assert sanitize_subcategory("", "cars_used") == ""


def test_prompt_spec_lists_option_keys_only_for_category():
    spec = field_spec_for_prompt("cars", "cars_used")
    assert '"transmission"' in spec and '"automatic"' in spec
    assert "negotiable" not in spec
    assert field_spec_for_prompt("nope") == "{}"


def test_unhashable_model_condition_dropped_not_crash():
    for cond in ({"x": 1}, ["new"]):
        out = sanitize_condition_and_price(
            {"condition": cond, "suggested_price_min": 100,
             "suggested_price_max": 200, "currency": "SAR"}, {"SAR"})
        assert out == (None, 100.0, 200.0, "SAR")
    assert sanitize_condition_and_price(
        {"condition": "new", "suggested_price_min": 100,
         "suggested_price_max": 200, "currency": "SAR"},
        {"SAR"})[0] == "new"


def test_huge_int_model_numbers_dropped_not_crash():
    huge = 10 ** 400
    sugg, dropped = sanitize_suggestions("cars", "cars_used", [
        {"key": "transmission", "value": "automatic",
         "confidence": huge}])
    assert sugg[0]["confidence"] is None and dropped == []
    for field in ("suggested_price_min", "suggested_price_max"):
        data = {"condition": "used", "suggested_price_min": 100,
                "suggested_price_max": 200, "currency": "SAR"}
        data[field] = huge
        assert sanitize_condition_and_price(data, {"SAR"}) == \
            ("used", 0, 0, None)
    # Normal values unchanged.
    assert sanitize_condition_and_price(
        {"condition": "used", "suggested_price_min": 100,
         "suggested_price_max": 200, "currency": "SAR"},
        {"SAR"}) == ("used", 100.0, 200.0, "SAR")


def test_bool_and_non_dict_model_price_dropped_not_minted_or_crash():
    # bool is an int subclass: float(True) minted a 1.0 price range.
    for field in ("suggested_price_min", "suggested_price_max"):
        data = {"condition": "used", "suggested_price_min": 100,
                "suggested_price_max": 200, "currency": "SAR"}
        data[field] = True
        assert sanitize_condition_and_price(data, {"SAR"}) == \
            ("used", 0, 0, None)
    # Non-dict model payloads drop to unknown, never crash on .get.
    for bad in (["x"], "x", 5, None):
        assert sanitize_condition_and_price(bad, {"SAR"}) == \
            (None, 0, 0, None)
    # A bare-string currency allowlist is one code, not its letters;
    # a missing allowlist drops the range instead of crashing.
    data = {"suggested_price_min": 5, "suggested_price_max": 9,
            "currency": "S"}
    assert sanitize_condition_and_price(data, "SAR") == (None, 0, 0, None)
    data["currency"] = "SAR"
    assert sanitize_condition_and_price(data, None) == (None, 0, 0, None)
    assert sanitize_condition_and_price(data, "SAR") == (None, 5.0, 9.0, "SAR")
