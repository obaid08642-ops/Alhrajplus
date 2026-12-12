"""Phase 3 slice 3B — field prominence contract (design §8).

- every field carries prominence/group/order; required non-derived
  fields are primary; primary count per subcategory/country within cap
- reference scenarios (§4.2) primary counts match the design table
- duplicate pairs resolved: experience_level derived from experience,
  negotiable derived from unified price_mode, seller_type/appliance_type/
  book title/event name/post_type suggested, never double-asked
- legacy payload (/meta/categories shape) exposes the contract
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import taxonomy as tax
import taxonomy_validation as tv
from seed_data import CATEGORIES
from i18n_data import localize_categories


def _primary_keys(cat_key, sub_key, country="SA"):
    out = []
    for f in tax.get_category(cat_key)["fields"]:
        if f["prominence"] != "primary":
            continue
        if f.get("subcategories") and sub_key not in f["subcategories"]:
            continue
        if not tax.node_visible_in_country(f, country):
            continue
        vw = f.get("visible_when") or {}
        if vw.get("field"):
            continue
        if vw.get("subcategory_in") and sub_key not in vw["subcategory_in"]:
            continue
        if vw.get("subcategory_not_in") and \
                sub_key in vw["subcategory_not_in"]:
            continue
        out.append(f["key"])
    return out


def test_prominence_complete_and_valid():
    assert tax.validate_taxonomy() == []
    for cat in tax.TAXONOMY:
        orders = [f["order"] for f in cat["fields"]]
        assert orders == list(range(len(orders))), cat["key"]
        for f in cat["fields"]:
            assert f["prominence"] in tax.PROMINENCES
            assert f["group"] in tax.FIELD_GROUPS
            if f["required"] and not f.get("derive_from") \
                    and not f.get("suggest_from"):
                assert f["prominence"] == "primary", (cat["key"], f["key"])


def test_reference_scenario_primary_counts():
    # Design §8.2 primary lists / §4.2 visible-control targets.
    assert _primary_keys("cars", "cars_used") == [
        "brand", "model", "trim", "year", "kilometers", "transmission",
        "fuel_type", "body_type", "condition", "color"]
    assert len(_primary_keys("realestate", "apartment")) == 8
    assert len(_primary_keys("phones", "smartphones")) == 8
    assert len(_primary_keys("jobs", "accounting_finance")) == 7
    assert len(_primary_keys("furniture", "bedroom")) == 6
    for cat in tax.TAXONOMY:
        for sub in cat["subcategories"]:
            for cc in ("SA", "EG"):
                assert len(_primary_keys(cat["key"], sub["key"], cc)) \
                    <= tax.PRIMARY_FIELD_CAP, (cat["key"], sub["key"], cc)


def test_duplicate_pairs_contract():
    def field(cat, key):
        return next(f for f in tax.get_category(cat)["fields"]
                    if f["key"] == key)
    assert field("jobs", "experience_level")["derive_from"] == "experience"
    assert field("jobs", "experience_level")["prominence"] == "advanced"
    for cat in tax.TAXONOMY:
        for f in cat["fields"]:
            if f["key"] == "negotiable":
                assert f["derive_from"] == "price_mode"
    assert field("cars", "seller_type")["suggest_from"] == \
        "profile:account_type"
    assert field("books", "title")["suggest_from"] == "listing_title"
    assert field("tickets_events", "event_name")["suggest_from"] == \
        "listing_title"
    assert field("jobs", "post_type")["suggest_from"] == "intent"
    # Deviation: appliance kind is not derivable from subcategory.
    appliance = field("electronics", "appliance_type")
    assert appliance["prominence"] == "primary"
    assert appliance["suggest_from"] == "subcategory"
    assert field("auctions", "end_date")["derive_from"] == \
        "auction_duration"
    assert field("auctions", "min_increment")["suggest_from"] == \
        "starting_bid"


def test_experience_level_derived_server_side():
    out, errors = tv.validate_custom_fields(
        "jobs", "it_software",
        {"post_type": "offer", "job_title": "x", "salary_min": 5000,
         "experience": "3_5", "employment_type": "full_time",
         "workplace_type": "remote",
         "experience_level": "director"},
        enforce_required=True, country="SA")
    assert errors == []
    # One question: the derived value wins over any sent duplicate.
    assert out["experience_level"] == "mid"


def test_negotiable_derived_from_price_mode():
    base = {"brand": "Toyota", "model": "Camry", "year": 2022,
            "transmission": "automatic", "fuel_type": "petrol",
            "condition": "excellent", "seller_type": "individual"}
    out, errors = tv.validate_custom_fields(
        "cars", "cars_used", {**base, "price_mode": "negotiable",
                              "negotiable": False},
        enforce_required=True, country="SA")
    assert errors == []
    assert out["negotiable"] is True
    out, errors = tv.validate_custom_fields(
        "cars", "cars_used", {**base, "price_mode": "fixed"},
        enforce_required=True, country="SA")
    assert errors == [] and out["negotiable"] is False
    # Legacy clients without price_mode keep sending negotiable directly.
    out, errors = tv.validate_custom_fields(
        "cars", "cars_used", {**base, "negotiable": True},
        enforce_required=True, country="SA")
    assert errors == [] and out["negotiable"] is True
    out, errors = tv.validate_custom_fields(
        "cars", "cars_used", {**base, "price_mode": "whatever"},
        enforce_required=True, country="SA")
    assert any("price_mode" in e for e in errors)
    assert "price_mode" not in out


def test_legacy_payload_exposes_contract():
    cats = {c["key"]: c for c in localize_categories(CATEGORIES, "ar", "SA")}
    cars = {f["key"]: f for f in cats["cars"]["fields"]}
    assert cars["brand"]["prominence"] == "primary"
    assert cars["brand"]["group"] == "identity"
    assert "vin" not in cars  # UX closure: duplicate VIN field deleted
    assert cars["seller_type"]["suggest_from"] == "profile:account_type"
    assert cars["negotiable"]["derive_from"] == "price_mode"
    assert isinstance(cars["brand"]["order"], int)
    jobs = {f["key"]: f for f in cats["jobs"]["fields"]}
    assert jobs["experience_level"]["derive_from"] == "experience"
    # Variants carry their own contract too.
    model_variants = cars["model"].get("variants") or []
    assert model_variants and all(
        "prominence" in v for v in model_variants)
