"""Phase 1 slice T1 — taxonomy definition machine checks.

Spec: docs/PHASE1-TAXONOMY-DESIGN-AR.md
- 20 mains + all, 205 subcategories (185 after Phase 1 + jobs sectors 4J-1
  2026-12-10), zero duplicated subcategory keys
- every category/subcategory/field/option/catalog entry labelled in
  ar/en/ur/hi/bn/fr (no option ships without all 6 languages)
- every old (pre-Phase-1) category/subcategory key maps somewhere
- field/filter parity data present (filterable + visible_when + catalogs)
- localize_categories output shape unchanged for surviving keys, with
  options/options_ar index-aligned for legacy clients
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import taxonomy as tax
from seed_data import CATEGORIES
from i18n_data import localize_categories

LANGS = ("ar", "en", "ur", "hi", "bn", "fr")


def test_counts_and_zero_duplicated_subcategory_keys():
    counts = tax.taxonomy_counts()
    assert counts["mains"] == 20
    assert counts["subcategories"] == 205
    sub_keys = [s["key"] for c in tax.TAXONOMY for s in c["subcategories"]]
    assert len(sub_keys) == len(set(sub_keys)), "duplicated subcategory keys"
    cat_keys = [c["key"] for c in tax.TAXONOMY]
    assert len(cat_keys) == 21 and "all" in cat_keys
    assert "pets" not in cat_keys and "books_courses" not in cat_keys


def test_validate_taxonomy_clean():
    assert tax.validate_taxonomy() == []


def test_every_label_has_six_languages():
    def check(where, labels):
        for lang in LANGS:
            assert (labels or {}).get(lang), f"{where} missing {lang}"

    for cat in tax.TAXONOMY:
        check(f"category {cat['key']}", cat["labels"])
        for sub in cat["subcategories"]:
            check(f"subcategory {cat['key']}.{sub['key']}", sub["labels"])
            assert sub["icon"]
        for field in cat["fields"]:
            check(f"field {cat['key']}.{field['key']}", field["labels"])
            for opt in field.get("options") or []:
                check(f"option {cat['key']}.{field['key']}={opt['key']}", opt["labels"])
    for name, catalog in tax.CATALOGS.items():
        for entry in tax._catalog_entries(name):
            check(f"catalog {name} entry {entry['key']}", entry["labels"])


def test_every_old_category_and_subcategory_maps_somewhere():
    # merged-away mains resolve
    assert tax.resolve_category_key("pets") == "livestock"
    assert tax.resolve_category_key("books_courses") == "books"
    assert tax.resolve_category_key("cars") == "cars"
    # full legacy inventory (118 subcategories) maps to a live target
    total = 0
    for old_cat, subs in tax._LEGACY_SUBCATEGORIES.items():
        for old_sub in subs:
            total += 1
            resolved = tax.resolve_subcategory(old_cat, old_sub)
            assert resolved, f"{old_cat}.{old_sub} does not resolve"
            new_cat, new_sub, _extra = resolved
            assert tax.subcategory_owner(new_sub) == new_cat, (
                f"{old_cat}.{old_sub} -> {new_cat}.{new_sub} target missing")
    assert total == 118
    # deal type injected from rent/sale subcategories (duplicated question removed)
    assert tax.resolve_subcategory("realestate", "apt_rent") == (
        "realestate", "apartment", {"deal_type": "rent"})
    assert tax.resolve_subcategory("realestate", "villa_sale") == (
        "realestate", "villa", {"deal_type": "sale"})
    assert tax.resolve_subcategory("pets", "cats") == ("livestock", "cats", {})
    assert tax.resolve_subcategory("electronics", "mobiles") == (
        "phones", "smartphones", {})
    assert tax.resolve_subcategory("personal", "perfumes") == (
        "beauty_health", "perfumes", {})
    assert tax.resolve_subcategory("equipment", "trucks") == ("cars", "trucks", {})
    assert tax.resolve_subcategory("nope", "nope") is None


def test_field_filter_parity_data_present():
    counts = tax.taxonomy_counts()
    assert counts["fields"] >= 250
    assert counts["filterable_fields"] >= 150
    for cat in tax.TAXONOMY:
        field_keys = {f["key"] for f in cat["fields"]}
        sub_keys = {s["key"] for s in cat["subcategories"]}
        for field in cat["fields"]:
            if field["type"] in ("select", "multi"):
                assert field.get("options"), f"{cat['key']}.{field['key']} no options"
                keys = [o["key"] for o in field["options"]]
                assert len(keys) == len(set(keys)), f"{cat['key']}.{field['key']} dup option keys"
            if field["type"] == "catalog":
                assert field.get("catalog") in tax.CATALOGS or field["catalog"] in ("cars", "phones")
            for sub in field.get("subcategories") or []:
                assert sub in sub_keys
            vw = field.get("visible_when") or {}
            if vw.get("field"):
                assert vw["field"] in field_keys
    # deal/post type are fields, not subcategories
    re_fields = {f["key"] for f in tax.get_category("realestate")["fields"]}
    assert "deal_type" in re_fields
    assert "post_type" in {f["key"] for f in tax.get_category("jobs")["fields"]}
    assert "post_type" in {f["key"] for f in tax.get_category("services")["fields"]}
    # no payment-holding field anywhere (owner rule)
    for cat in tax.TAXONOMY:
        for field in cat["fields"]:
            for opt in field.get("options") or []:
                assert "escrow" not in opt["key"].lower()
                assert "ضمان وسيط" not in opt["labels"]["ar"]


def test_legacy_aliases_cover_stored_arabic_values():
    aliases = tax.LEGACY_VALUE_ALIASES
    assert aliases["condition"]["ممتاز"] == "excellent"
    assert aliases["condition"]["يحتاج صيانة"] == "needs_repair"
    assert aliases["deal_type"]["للإيجار"] == "rent"
    # RE box stored furnished as نعم/لا; boolean fields map to True/False
    assert aliases["furnished"]["نعم"] == "furnished"
    assert aliases["elevator"]["نعم"] is True
    assert aliases["elevator"]["لا"] is False
    assert aliases["make"]["تويوتا"] == "Toyota"
    assert aliases["breed"]["نجدي"] == "najdi"
    assert aliases["equipment_type"]["حفارات"] == "excavators"
    assert aliases["brand"]["آخر"] == "other"
    # dual-read helper: stable key + legacy Arabic spellings
    values = tax.legacy_alias_values("condition", "excellent")
    assert "excellent" in values and "ممتاز" in values


def test_catalog_payload():
    cars = tax.catalog_payload("cars", "ar")
    assert cars["kind"] == "brands" and len(cars["entries"]) >= 70
    breeds = tax.catalog_payload("livestock_breeds", "en")
    assert "camels" in breeds["groups"] and "cats" in breeds["groups"]
    assert breeds["groups"]["camels"][0]["label"]
    assert tax.catalog_payload("does-not-exist") is None


def test_seed_categories_derived_shape():
    assert len(CATEGORIES) == 21
    assert sum(len(c["subcategories"]) for c in CATEGORIES) == 205
    for cat in CATEGORIES:
        assert cat["key"] and cat["name_ar"] and cat["name_en"] and cat["icon"]
        for sub in cat["subcategories"]:
            assert sub["key"] and sub["name_ar"] and sub["name_en"]
        for field in cat["fields"]:
            assert field["key"] and field["label_ar"] and field["label_en"]
            assert field["type"] in (
                "select", "text", "number", "date", "datetime", "url")
            if "options" in field:
                assert len(field["options"]) == len(field["options_detail"])
                for ar_label, detail in zip(field["options"], field["options_detail"]):
                    assert detail["label_ar"] == ar_label
                    assert detail["key"] not in (None, "")


def test_localize_shape_unchanged_for_surviving_keys():
    for lang in LANGS + ("xx",):
        cats = localize_categories(CATEGORIES, lang)
        assert len(cats) == 21
        cars = next(c for c in cats if c["key"] == "cars")
        assert cars["name_ar"] == "السيارات" and cars["name_en"] == "Cars"
        assert cars["name"]
        used = next(s for s in cars["subcategories"] if s["key"] == "cars_used")
        assert used["name_ar"] == "سيارات مستعملة" and used["name"]
        condition = next(f for f in cars["fields"] if f["key"] == "condition")
        assert condition["label_ar"] == "الحالة" and condition["label"]
        # options localized, options_ar canonical Arabic, index-aligned
        assert len(condition["options"]) == len(condition["options_ar"])
        assert len(condition["options"]) == len(condition["options_detail"])
        assert "ممتاز" in condition["options_ar"]
        idx = condition["options_ar"].index("ممتاز")
        assert condition["options_detail"][idx]["key"] == "excellent"
        assert condition["options"][idx] == condition["options_detail"][idx]["label"]
    en = localize_categories(CATEGORIES, "en")
    cars = next(c for c in en if c["key"] == "cars")
    assert cars["name"] == "Cars"
    condition = next(f for f in cars["fields"] if f["key"] == "condition")
    assert condition["label"] == "Condition"
    assert {"New", "Excellent", "Very Good", "Good", "Needs Repair"} <= set(condition["options"])


def test_competitor_gap_fill_subcategories_and_fields():
    expected = {
        "realestate": {"penthouse", "studio", "twin_house", "hotel_apartment",
                       "clinic", "showroom", "resthouse", "farm"},
        "cars": {"tuk_tuk", "damaged_scrap", "classic_cars",
                 "tires_batteries", "caravans_trailers"},
        "electronics": {"musical_instruments"},
        "services": {"business_services", "photography_video",
                     "appliance_repair", "tailoring", "translation",
                     "consulting", "health_wellness"},
        "furniture": {"lighting", "home_accessories"},
        "kids": {"baby_clothes"},
        "livestock": {"turtles"},
        "sports": {"e_bikes_scooters"},
        "books": {"stationery"},
        "food": {"fresh_produce"},
        "equipment": {"restaurant_equipment"},
        "tickets_events": {"vouchers_coupons"},
        "all": {"free_stuff", "lost_found"},
    }
    for cat_key, subs in expected.items():
        live = {s["key"] for s in tax.get_category(cat_key)["subcategories"]}
        assert subs <= live, f"{cat_key} missing {subs - live}"
    assert "farm_resthouse" not in {
        s["key"] for c in tax.TAXONOMY for s in c["subcategories"]}
    # farm_resthouse split migration: default resthouse; legacy farms -> farm
    assert tax.resolve_subcategory("realestate", "farm_resthouse") == (
        "realestate", "resthouse", {})
    assert tax.resolve_subcategory("realestate", "farms") == (
        "realestate", "farm", {})

    def fields(cat_key):
        return {f["key"]: f for f in tax.get_category(cat_key)["fields"]}

    re_f = fields("realestate")
    for key in ("land_use", "finishing_level", "installment_years",
                "delivery_date", "compound_name", "monthly_installment"):
        assert key in re_f, key
    assert re_f["land_use"]["subcategories"] == ["land"]
    assert re_f["land_use"]["filterable"] and re_f["finishing_level"]["filterable"]
    finishing = {o["key"] for o in re_f["finishing_level"]["options"]}
    assert {"red_brick", "semi_finished", "super_lux", "ultra_lux"} <= finishing

    car_f = fields("cars")
    for key in ("down_payment", "monthly_installment", "features",
                "ev_range_km", "charging_type", "motorcycle_type",
                "originality", "running"):
        assert key in car_f, key
    assert car_f["features"]["type"] == "multi" and car_f["features"]["filterable"]
    assert car_f["ev_range_km"]["visible_when"]["field"] == "fuel_type"

    assert "salary_period" in fields("jobs")
    industry = {o["key"] for o in fields("jobs")["industry"]["options"]}
    assert {"driving_transport", "banking", "oil_gas_energy",
            "beauty_wellness", "textiles_garment", "food_beverage",
            "secretarial_admin", "security", "retail", "agriculture"} <= industry
    purpose = {o["key"] for o in fields("livestock")["purpose"]["options"]}
    assert "adoption" in purpose
    assert "instrument_type" in fields("electronics")
    # negotiable is global except jobs (salary_mode there, 4J-1)
    for cat in tax.TAXONOMY:
        neg = [f for f in cat["fields"] if f["key"] == "negotiable"]
        if cat["key"] == "jobs":
            assert neg == []
        else:
            assert len(neg) == 1 and neg[0]["type"] == "boolean", cat["key"]
