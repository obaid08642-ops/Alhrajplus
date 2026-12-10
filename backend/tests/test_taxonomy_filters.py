"""Phase 1 slice 1G: generated custom-field search filters.

Pure query-builder tests (no Mongo): clause shapes, dual-read legacy
values, whitelist validation, country scoping.
"""
import pytest

from taxonomy_validation import (
    build_custom_field_filters, custom_field_pairs, parse_custom_field_params,
)


def build(category, pairs, country="SA", subcategory=None):
    return build_custom_field_filters(category, subcategory, country, pairs)


def test_select_dual_read_legacy_arabic():
    clauses = build("cars", [("cf[transmission]", "automatic")])
    assert clauses == [{"custom_fields.transmission":
                         {"$in": ["automatic", "أوتوماتيك"]}}]
    # Legacy Arabic input expands to the same value set.
    legacy = build("cars", [("cf[transmission]", "أوتوماتيك")])
    assert sorted(legacy[0]["custom_fields.transmission"]["$in"]) == \
        sorted(clauses[0]["custom_fields.transmission"]["$in"])


def test_select_any_of_comma_and_repeated():
    clauses = build("cars", [("cf[condition]", "used,new")])
    assert len(clauses) == 1 and len(clauses[0]["$or"]) == 2
    repeated = build("cars", [("cf[condition]", "used"),
                              ("cf[condition]", "new")])
    assert repeated == clauses


def test_multi_field_matches_stored_array_or_string():
    clauses = build("cars", [("cf[features]", "sunroof")], subcategory="cars_used")
    flat = str(clauses)
    assert "sunroof" in flat


def test_boolean_true_false_and_legacy():
    clauses = build("cars", [("cf[negotiable]", "true")])
    values = clauses[0]["custom_fields.negotiable"]["$in"]
    assert True in values and "نعم" in values and "true" in values
    clauses = build("cars", [("cf[negotiable]", "false")])
    values = clauses[0]["custom_fields.negotiable"]["$in"]
    assert False in values and "لا" in values
    with pytest.raises(ValueError):
        build("cars", [("cf[negotiable]", "maybe")])


def test_numeric_range_clause_and_validation():
    clauses = build("cars", [("cf[year][min]", "2018"),
                             ("cf[year][max]", "2022")])
    expr = clauses[0]["$expr"]["$and"]
    assert {"$gte": [expr[1]["$gte"][0], 2018]} == expr[1]
    assert expr[2]["$lte"][1] == 2022
    # Taxonomy key coalesces before the legacy key.
    assert "$custom_fields.year" in str(clauses)
    with pytest.raises(ValueError):
        build("cars", [("cf[year][min]", "abc")])
    with pytest.raises(ValueError):
        build("cars", [("cf[year][min]", "2025"), ("cf[year][max]", "2020")])


def test_catalog_brand_model_dual_read():
    clauses = build("cars", [("cf[brand]", "Toyota"), ("cf[model]", "Camry")])
    assert len(clauses) == 2
    brand_flat = str(clauses[0])
    assert "Toyota" in brand_flat and "تويوتا" in brand_flat
    assert "custom_fields.car_brand" in brand_flat  # legacy key dual-read
    assert "Camry" in str(clauses[1])


def test_unknown_and_non_filterable_rejected():
    with pytest.raises(ValueError):
        build("cars", [("cf[nope]", "x")])
    with pytest.raises(ValueError):
        build("cars", [("cf[vin]", "123")])  # exists but not filterable
    with pytest.raises(ValueError):
        build("cars", [("cf[transmission]", "banana")])
    with pytest.raises(ValueError):
        build("cars", [("cf[transmission][min]", "1")])


def test_country_scoped_field_respected():
    # ejar_registered is Saudi-only; ownership_document_eg is Egypt-only.
    assert build("realestate", [("cf[ejar_registered]", "true")], country="SA")
    with pytest.raises(ValueError):
        build("realestate", [("cf[ejar_registered]", "true")], country="EG")
    assert build("realestate",
                 [("cf[ownership_document_eg]", "registered_deed")],
                 country="EG")
    with pytest.raises(ValueError):
        build("realestate", [("cf[old_rent]", "true")], country="SA")


def test_text_and_date_filters():
    clauses = build("electronics", [("cf[cpu]", "i7")])
    assert clauses[0]["custom_fields.cpu"]["$regex"] == "i7"
    clauses = build("tickets_events", [("cf[event_date][min]", "2026-01-01"),
                                       ("cf[event_date][max]", "2026-01-31")])
    rng = clauses[0]["custom_fields.event_date"]
    assert rng["$gte"] == "2026-01-01"
    assert rng["$lte"].startswith("2026-01-31")


def test_no_category_resolves_whitelist_globally():
    assert build(None, [("cf[transmission]", "manual")])
    with pytest.raises(ValueError):
        build(None, [("cf[nope]", "x")])


def test_parse_and_saved_search_pairs():
    parsed = parse_custom_field_params(
        [("q", "x"), ("cf[year][min]", "2018"), ("cf[brand]", "Toyota")])
    assert parsed == {"year": {"min": "2018"}, "brand": {"value": "Toyota"}}
    pairs = custom_field_pairs({"transmission": "automatic",
                                "condition": ["used", "new"],
                                "year": {"min": 2018, "max": 2022},
                                "negotiable": True})
    clauses = build("cars", pairs)
    assert len(clauses) == 4


def test_filter_count_cap():
    pairs = [(f"cf[field{i}]", "x") for i in range(21)]
    with pytest.raises(ValueError):
        build("cars", pairs)
