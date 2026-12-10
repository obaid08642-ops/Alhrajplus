"""Phase 1 slice 1E — client payload extensions for taxonomy-driven posting.

- merged same-key fields carry per-subcategory `variants`
- /meta/catalog/{name} cascades cars brand>model>trim, phones variants
- legacy map payload for edit flows (category/subcategory/field-key/value)
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import taxonomy as tax
from i18n_data import localize_categories
from seed_data import CATEGORIES


def _field(cat_key, field_key, lang="en"):
    cats = localize_categories(CATEGORIES, lang)
    cat = next(c for c in cats if c["key"] == cat_key)
    return next(f for f in cat["fields"] if f["key"] == field_key)


def test_merged_field_variants_per_subcategory():
    model = _field("cars", "model")
    variants = model["variants"]
    assert len(variants) == 3
    by_sub = {}
    for v in variants:
        for sub in v.get("subcategories") or []:
            by_sub[sub] = v
    assert by_sub["cars_used"]["field_type"] == "catalog"
    assert by_sub["cars_used"]["catalog"] == "cars"
    assert by_sub["motorcycles"]["field_type"] == "text"
    assert by_sub["car_rental"]["required"] is False
    # merged union still present for old clients
    assert set(model["subcategories"]) >= {"cars_used", "motorcycles", "car_rental"}


def test_variant_options_localized_and_scoped():
    condition = _field("cars", "condition", lang="en")
    parts = next(v for v in condition["variants"]
                 if "spare_parts" in (v.get("subcategories") or []))
    assert [d["key"] for d in parts["options_detail"]] == ["new", "used"]
    assert [d["label"] for d in parts["options_detail"]] == ["New", "Used"]
    assert parts["options_ar"] == ["جديد", "مستعمل"]


def test_catalog_cascade_cars_and_phones():
    brands = tax.catalog_payload("cars", "ar")
    assert brands["kind"] == "brands" and brands["years"]
    brand = brands["entries"][0]["key"]
    models = tax.catalog_payload("cars", "ar", brand=brand)
    assert models["kind"] == "models" and models["entries"]
    trims = tax.catalog_payload(
        "cars", "ar", brand=brand, model=models["entries"][0]["key"])
    assert trims["kind"] == "trims"
    assert isinstance(trims["entries"], list)

    pbrands = tax.catalog_payload("phones", "ar")
    pbrand = pbrands["entries"][0]["key"]
    pmodels = tax.catalog_payload("phones", "ar", brand=pbrand)
    assert pmodels["kind"] == "models" and pmodels["entries"]
    variants = tax.catalog_payload(
        "phones", "ar", brand=pbrand, model=pmodels["entries"][0]["key"])
    assert variants["kind"] == "variants"
    assert isinstance(variants["storage"], list)
    assert isinstance(variants["color"], list)


def test_legacy_map_payload():
    payload = tax.legacy_map_payload()
    assert payload["category_migration"]["pets"] == "livestock"
    assert payload["subcategory_migration"]["pets.cats"] == {
        "category": "livestock", "subcategory": "cats", "extra_fields": {}}
    assert payload["subcategory_migration"]["realestate.apt_rent"][
        "extra_fields"] == {"deal_type": "rent"}
    assert payload["field_key_aliases"]["make"] == "brand"
    assert payload["value_aliases"]["condition"]["ممتاز"] == "excellent"
