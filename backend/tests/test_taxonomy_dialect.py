"""Dialect/country layer tests (spec phase1-dialect-labels.md §3.4).

Covers the 5 specified tests plus country-field validation, catalog
scoping, and translation-audit fixes.
"""
import copy

import taxonomy as tx
from i18n_data import localize_categories
from seed_data import CATEGORIES
from taxonomy_validation import validate_custom_fields


def _cat(cats, key):
    return next(c for c in cats if c["key"] == key)


def _sub(cat, key):
    return next(s for s in cat["subcategories"] if s["key"] == key)


def _field(cat, key):
    return next(f for f in cat["fields"] if f["key"] == key)


# --- spec test 1: validate rejects bad overrides ---------------------------
def test_validate_taxonomy_clean_and_rejects_bad_overrides():
    assert tx.validate_taxonomy() == []
    counts = tx.taxonomy_counts()
    assert counts["subcategories"] == 205
    assert counts["label_override_rows"] >= 110
    assert counts["country_scoped_fields"] >= 25

    moto = _sub(tx.get_category("cars"), "motorcycles")
    original = dict(moto["label_ar_by_country"])
    try:
        moto["label_ar_by_country"] = {"XX": "دبابات"}
        assert any("invalid country" in p for p in tx.validate_taxonomy())
        moto["label_ar_by_country"] = {"EG": "  "}
        assert any("empty override" in p for p in tx.validate_taxonomy())
        moto["label_ar_by_country"] = {"EG": moto["labels"]["ar"]}
        assert any("equals generic" in p for p in tx.validate_taxonomy())
        moto["countries"] = []
        assert any("empty countries" in p for p in tx.validate_taxonomy())
        moto["countries"] = ["ZZ"]
        assert any("invalid country ZZ" in p for p in tx.validate_taxonomy())
    finally:
        moto["label_ar_by_country"] = original
        moto.pop("countries", None)
    assert tx.validate_taxonomy() == []


# --- spec test 2: localize per country, options_ar canonical ---------------
def test_localize_categories_dialect_labels():
    eg = localize_categories(CATEGORIES, "ar", "EG")
    sa = localize_categories(CATEGORIES, "ar", "SA")
    kw = localize_categories(CATEGORIES, "ar", "KW")
    generic = localize_categories(CATEGORIES, "ar", None)

    assert _sub(_cat(eg, "cars"), "motorcycles")["name"] == "موتوسيكلات وسكوترات"
    assert _sub(_cat(sa, "cars"), "motorcycles")["name"] == "دبابات"
    assert _sub(_cat(kw, "cars"), "motorcycles")["name"] == "سياكل"
    assert _sub(_cat(generic, "cars"), "motorcycles")["name"] == "دراجات نارية"
    assert _cat(eg, "cars")["name"] == "العربيات"
    assert _cat(eg, "all")["name"] == "كل الفئات"
    assert _cat(sa, "all")["name"] == "كل الفئات"
    assert _field(_cat(eg, "cars"), "kilometers")["label"] == "العداد"
    assert _field(_cat(sa, "cars"), "kilometers")["label"] == "الممشى"
    assert _field(_cat(eg, "cars"), "transmission")["label"] == "الفتيس"

    # canonical Arabic untouched in every payload
    for cats in (eg, sa, kw, generic):
        moto = _sub(_cat(cats, "cars"), "motorcycles")
        assert moto["name_ar"] == "دراجات نارية"
        cond = _field(_cat(cats, "cars"), "condition")
        assert "مصدوم" in cond["options_ar"]
    cond_eg = _field(_cat(eg, "cars"), "condition")
    assert "مخبوطة / عاملة حادثة" in cond_eg["options"]
    detail = next(d for d in cond_eg["options_detail"] if d["key"] == "damaged")
    assert detail["label"] == "مخبوطة / عاملة حادثة"
    assert detail["label_ar"] == "مصدوم"

    # non-Arabic languages unaffected by dialect layer
    en = localize_categories(CATEGORIES, "en", "EG")
    assert _sub(_cat(en, "cars"), "motorcycles")["name"] == "Motorcycles"


# --- spec test 3: country-scoped field visibility + validation ------------
def test_country_scoped_fields_payload_and_validation():
    eg = localize_categories(CATEGORIES, "ar", "EG")
    sa = localize_categories(CATEGORIES, "ar", "SA")
    generic = localize_categories(CATEGORIES, "ar", None)

    # transferable_iqama hidden in EG, present SA + generic (4J-1)
    assert "transferable_iqama" not in [f["key"] for f in _cat(eg, "jobs")["fields"]]
    assert "transferable_iqama" in [f["key"] for f in _cat(sa, "jobs")["fields"]]
    assert "transferable_iqama" in [f["key"] for f in _cat(generic, "jobs")["fields"]]
    # Egypt-only fields present in EG only
    assert "traffic_department" in [f["key"] for f in _cat(eg, "cars")["fields"]]
    assert "traffic_department" not in [f["key"] for f in _cat(sa, "cars")["fields"]]
    assert "ejar_registered" in [f["key"] for f in _cat(sa, "realestate")["fields"]]
    assert "ejar_registered" not in [f["key"] for f in _cat(eg, "realestate")["fields"]]
    # subcategories: plates/falcons/floor hidden EG; buffalo Egypt-only
    assert "plates" not in [s["key"] for s in _cat(eg, "cars")["subcategories"]]
    assert "falcons" not in [s["key"] for s in _cat(eg, "livestock")["subcategories"]]
    assert "floor" not in [s["key"] for s in _cat(eg, "realestate")["subcategories"]]
    assert "buffalo" in [s["key"] for s in _cat(eg, "livestock")["subcategories"]]
    assert "buffalo" not in [s["key"] for s in _cat(sa, "livestock")["subcategories"]]

    # validation keyed to listing country: reject create, strip edit
    out, errors = validate_custom_fields(
        "jobs", "general_jobs", {"transferable_iqama": "new_visa"}, country="EG")
    assert errors and out == {}
    out, errors = validate_custom_fields(
        "jobs", "general_jobs", {"transferable_iqama": "new_visa"}, country="SA")
    assert not errors and out["transferable_iqama"] == "new_visa"
    out, errors = validate_custom_fields(
        "jobs", "general_jobs", {"transferable_iqama": "new_visa"},
        country="EG", edit=True)
    assert not errors and out == {}
    # country-scoped option + catalog entry values
    _out, errors = validate_custom_fields(
        "auctions", "rare_items", {"payment_method": "vodafone_cash"}, country="SA")
    assert errors
    out, errors = validate_custom_fields(
        "auctions", "rare_items", {"payment_method": "vodafone_cash"}, country="EG")
    assert not errors
    _out, errors = validate_custom_fields(
        "livestock", "sheep_goats", {"breed": "rahmani"}, country="SA")
    assert errors
    out, errors = validate_custom_fields(
        "livestock", "sheep_goats", {"breed": "rahmani"}, country="EG")
    assert not errors and out["breed"] == "rahmani"


# --- spec test 4: search synonyms both directions --------------------------
def test_search_blob_and_query_synonyms():
    from search_engine import build_search_blob, expand_query_token, normalize_arabic

    blob = build_search_blob({
        "title": "موتوسيكل هوندا", "category": "cars",
        "subcategory": "motorcycles", "country_code": "EG",
        "custom_fields": {},
    })
    assert normalize_arabic("دباب") in blob
    assert normalize_arabic("سيكل") in blob

    blob_sa = build_search_blob({
        "title": "دباب ياماها", "category": "cars",
        "subcategory": "motorcycles", "country_code": "SA",
        "custom_fields": {},
    })
    assert normalize_arabic("موتوسيكل") in blob_sa

    equivalents = expand_query_token(normalize_arabic("دباب"))
    assert normalize_arabic("موتوسيكل") in equivalents
    assert normalize_arabic("سيكل") in equivalents
    # generic modifier must not leak into expansions
    assert normalize_arabic("صغير") not in equivalents
    assert expand_query_token("iphone") == ["iphone"]


# --- spec test 5: client refetch on country switch (source contract) -------
def test_clients_refetch_categories_on_country_switch():
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[2]
    expectations = {
        "frontend/src/pages/PostListing.js": "[lang, ctxCountryCode]",
        "frontend/src/pages/CategoryPage.js": "[categoryKey, lang, country]",
        "frontend/src/pages/HomePage.js": "[country, lang, reloadKey]",
        "mobile/src/screens/PostScreen.js": "[lang, country?.code]",
        "mobile/src/screens/SearchScreen.js": "[lang, country?.code]",
        "mobile/src/screens/MoreScreens.js": "[lang, country?.code]",
    }
    for rel, needle in expectations.items():
        assert needle in (root / rel).read_text(), rel
    # catalog caches key on country
    web = (root / "frontend/src/components/TaxonomyFields.js").read_text()
    assert "hp_country" in web and "|${cc}" in web
    mobile = (root / "mobile/src/components/TaxonomyFieldsMobile.js").read_text()
    assert "${safeName}:${safeLang}:${safeCountry}" in mobile


# --- catalog country treatment ---------------------------------------------
def test_catalog_payload_country_scoping_and_labels():
    eg = tx.catalog_payload("livestock_breeds", "ar", country="EG")
    sa = tx.catalog_payload("livestock_breeds", "ar", country="SA")
    eg_sheep = [e["key"] for e in eg["groups"]["sheep_goats"]]
    sa_sheep = [e["key"] for e in sa["groups"]["sheep_goats"]]
    assert {"rahmani", "osimi", "barqi"} <= set(eg_sheep)
    assert not ({"rahmani", "osimi", "barqi"} & set(sa_sheep))
    assert "buffalo" in eg["groups"]
    fridge = tx.catalog_payload("appliance_types", "ar", country="EG")["entries"][0]
    assert fridge["key"] == "refrigerator" and fridge["label"] == "تلاجة"
    fridge_sa = tx.catalog_payload("appliance_types", "ar", country="SA")["entries"][0]
    assert fridge_sa["label"] == "ثلاجة"


# --- §4 translation audit fixes --------------------------------------------
def test_translation_audit_fixes():
    for key in ("light_load", "medium_load", "heavy_load", "very_heavy_load"):
        labels = tx.OPTION_LABELS[key]
        for lang in ("ur", "hi", "bn", "fr"):
            assert "(" in labels[lang], (key, lang)
    assert "(" in tx.FIELD_LABELS["screen_size"]["fr"]
    provided = tx.OPTION_LABELS["provided"]
    assert provided["ur"] != "ویزا فراہم"
    assert provided["hi"] != "वीज़ा उपलब्ध"
    assert provided["bn"] != "ভিসা প্রদান"
    assert tx.OPTION_LABELS["legal"]["ur"] == "قانونی"
    assert tx.OPTION_LABELS["usufruct"]["ur"] != tx.OPTION_LABELS["usufruct"]["ar"]
    # Bengali numerals unified to Latin
    import re
    for src in (tx.OPTION_LABELS, tx.FIELD_LABELS):
        for key, labels in src.items():
            assert not re.search(r"[০-৯]", labels["bn"]), key


# --- batch 4 dialect audit: owner example + Gulf extension ----------
def test_batch4_dialect_owner_example_and_gulf_extension():
    """سياكل in every Gulf market, دراجة (عجلة) in Egypt (owner
    example); Gulf field terms no longer fall back to generic in
    AE/QA/BH/OM while SA/KW show dialect."""
    for cc in ("SA", "KW", "AE", "QA", "BH", "OM"):
        cats = localize_categories(CATEGORIES, "ar", cc)
        assert _sub(_cat(cats, "sports"), "bicycles")["name"] == "سياكل", cc
        assert _sub(_cat(cats, "kids"), "kids_bikes")["name"] == \
            "سياكل أطفال", cc
        assert _field(_cat(cats, "cars"), "kilometers")["label"] == \
            "الممشى", cc
        assert _field(_cat(cats, "cars"), "body_type")["label"] == \
            "البدي", cc
        # UX closure: duplicate taxonomy VIN deleted; the identifier
        # field is the single VIN ask, so no dialect label remains.
        assert "vin" not in {f["key"] for f in _cat(cats, "cars")["fields"]}
    eg = localize_categories(CATEGORIES, "ar", "EG")
    assert _sub(_cat(eg, "sports"), "bicycles")["name"] == "دراجة (عجلة)"
    assert _sub(_cat(eg, "kids"), "kids_bikes")["name"] == \
        "دراجة أطفال (عجلة)"
    assert _sub(_cat(eg, "cars"), "motorcycles")["name"] == \
        "موتوسيكلات وسكوترات"
    ae = localize_categories(CATEGORIES, "ar", "AE")
    assert _sub(_cat(ae, "phones"), "smartphones")["name"] == "موبايلات"
    # Canonical generic labels untouched by the dialect layer.
    generic = localize_categories(CATEGORIES, "ar", None)
    assert _sub(_cat(generic, "sports"), "bicycles")["name"] == \
        "دراجات هوائية"
    assert tx.validate_taxonomy() == []
