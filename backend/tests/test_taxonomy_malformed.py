"""Malformed stored/request shapes must not crash taxonomy display helpers
or leak a node across markets via substring country matching."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import taxonomy as T


def test_unhashable_keys_return_none():
    assert T.get_category(["cars"]) is None
    assert T.get_category({"x": 1}) is None
    assert T.subcategory_owner(["x"]) is None
    assert T.catalog_payload(["x"]) is None
    assert T.catalog_payload({"x": 1}) is None
    assert T.category_label(["cars"]) == ""


def test_malformed_nodes_do_not_crash_labels():
    assert T.ar_label(None) == ""
    assert T.ar_label("abc") == ""
    assert T.ar_label({"labels": "abc"}) == ""
    assert T.ar_label({"label_ar_by_country": "EG",
                       "labels": {"ar": "x"}}, "EG") == "x"
    assert T.node_label(None) == ""
    assert T.node_label({"labels": ["ar"]}) == ""
    assert T.node_label({"labels": {"ar": "a", "en": "e"}}, lang=["ar"]) == "e"


def test_country_scope_never_substring_matches():
    assert T.node_visible_in_country({"countries": "EGYPT"}, "EG") is False
    assert T.node_visible_in_country({"countries": "EG"}, "G") is False
    assert T.node_visible_in_country({"countries": "EG"}, "EG") is True
    assert T.node_visible_in_country({"countries": ["EG"]}, "EG") is True
    assert T.node_visible_in_country({"countries": ["EG"]}, "SA") is False
    assert T.node_visible_in_country({}, "SA") is True
    assert T.node_visible_in_country(None, "EG") is False
    assert T.node_visible_in_country({"countries": 5}, "EG") is False


def test_malformed_listing_shapes():
    assert T.listing_spec_rows(None) == []
    assert T.listing_spec_rows("abc") == []
    assert T.card_facts(None) == []
    assert T.listing_detail_sections(None) == {"quick_facts": [], "groups": []}
    rows = T.listing_spec_rows({"category": "cars",
                                "country_code": {"x": 1},
                                "custom_fields": {"year": 2020}})
    assert rows and rows[0]["value"] == "2020"


def test_nonfinite_and_huge_spec_values_omitted():
    for bad in (10 ** 5000, float("inf"), float("-inf"), float("nan")):
        rows = T.listing_spec_rows({"category": "cars",
                                    "custom_fields": {"year": bad}})
        assert all(r["value"] not in ("inf", "-inf", "nan") for r in rows)


def test_card_facts_limit_sanitized():
    listing = {"category": "cars", "custom_fields": {"year": 2020}}
    assert T.card_facts(listing, limit=0) == []
    assert T.card_facts(listing, limit=-1) == []
    assert T.card_facts(listing, limit="x") == ["2020"]
    assert T.card_facts(listing, limit=True) == ["2020"]


def test_healthy_paths_unchanged():
    assert T.category_label("cars") == "السيارات"
    rows = T.listing_spec_rows({"category": "cars",
                                "custom_fields": {"year": 2020}})
    assert rows[0]["key"] == "year" and rows[0]["value"] == "2020"
    assert T.card_facts({"category": "cars",
                         "custom_fields": {"year": 2020}}) == ["2020"]
    assert T.catalog_payload("nope") is None
    assert T.get_category("cars")["key"] == "cars"
