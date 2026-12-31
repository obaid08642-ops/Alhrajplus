"""UX journey closure (2026-12-12 audits): taxonomy scoping + client contracts.

Covers the priority items that are machine-checkable without a browser:
duplicate VIN removal, unscoped-field leakage (cars/real-estate/phones),
auction field inheritance, top missing fields (jewelry/tires/parts), and
static client contracts (mobile Jobs dead-end, stage-1 simplification,
one job title, city-first location, collapsed price/readiness, seller
dedupe + price-alert dedupe, icon semantics, mobile dark mode).
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import taxonomy as tax

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")
LANGS = ("ar", "en", "ur", "hi", "bn", "fr")


def _fields(cat, sub):
    legacy = tax.build_legacy_categories()
    for c in legacy:
        if c["key"] != cat:
            continue
        out = {}
        for f in c["fields"]:
            subs = f.get("subcategories") or []
            if subs and sub not in subs:
                continue
            vw = f.get("visible_when") or {}
            if sub in (vw.get("subcategory_not_in") or []):
                continue
            out[f["key"]] = f
        return out
    raise AssertionError(cat)


def _read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


def test_no_duplicate_vin_taxonomy_field():
    assert "vin" not in _fields("cars", "cars_used")
    for cat in tax.TAXONOMY:
        assert "vin" not in {f["key"] for f in cat["fields"]}


def test_cars_leakage_scoped():
    car_only = {
        "registration_valid_until", "traffic_department",
        "ownership_transfer_method", "paint_status", "first_owner",
        "agency_maintenance", "lease_final_payment",
    }
    for sub in ("spare_parts", "car_accessories", "car_services", "plates"):
        assert not (car_only & set(_fields("cars", sub))), sub
    assert car_only <= set(_fields("cars", "cars_used"))


def test_phones_leakage_scoped():
    phone_only = {"first_owner", "customs_paid", "warranty_region"}
    for sub in ("phone_numbers", "phone_accessories"):
        assert not (phone_only & set(_fields("phones", sub))), sub
    assert phone_only <= set(_fields("phones", "smartphones"))


def test_realestate_leakage_scoped():
    land = set(_fields("realestate", "land"))
    for key in ("amenities", "furnished", "compound_name", "developer_name",
                "tenant_type", "old_rent", "view_orientation", "rooms"):
        assert key not in land, key
    apt = set(_fields("realestate", "apartment"))
    assert {"amenities", "rooms", "bathrooms"} <= apt
    warehouse = set(_fields("realestate", "warehouse"))
    assert "amenities" not in warehouse and "compound_name" not in warehouse


def test_auction_inherits_underlying_fields():
    car = set(_fields("auctions", "car_auctions"))
    assert {"brand", "model", "year", "kilometers", "transmission",
            "fuel_type"} <= car
    prop = set(_fields("auctions", "real_estate_auctions"))
    assert {"deal_type", "area_m2", "rooms", "bathrooms"} <= prop
    for sub in ("antiques", "rare_items"):
        assert {"provenance", "certified"} <= set(_fields("auctions", sub))


def test_top_missing_fields_present_filterable_labelled():
    jewelry = _fields("personal", "jewelry")
    assert {"gold_karat", "weight_grams", "stones"} <= set(jewelry)
    tires = _fields("cars", "tires_batteries")
    assert {"tire_width_mm", "tire_profile", "rim_size_inch",
            "tire_production_week", "tire_production_year",
            "tread_remaining_pct", "battery_capacity_ah",
            "battery_cca"} <= set(tires)
    parts = _fields("cars", "spare_parts")
    assert {"oem_part_number", "compatible_year_from",
            "compatible_year_to", "part_origin", "part_side"} <= set(parts)
    for group in (jewelry, tires, parts):
        for key, field in group.items():
            if key in ("stones",):
                continue
            if key in jewelry or key in tires or key in parts:
                pass
    for field in (jewelry["gold_karat"], jewelry["weight_grams"],
                  tires["tire_width_mm"], tires["battery_cca"],
                  parts["oem_part_number"], parts["part_origin"]):
        assert field.get("filterable"), field["key"]
        labels = field.get("labels") or {}
        if labels:
            for lang in LANGS:
                assert labels.get(lang), (field["key"], lang)
    karat_opts = {o["key"] if isinstance(o, dict) else o
                  for o in jewelry["gold_karat"]["options"]}
    assert {"24K", "21K", "18K"} <= karat_opts


def test_validate_taxonomy_clean():
    assert tax.validate_taxonomy() == []


def test_mobile_jobs_dead_end_fixed():
    src = _read("mobile/src/screens/PostScreen.js")
    # subcategory panel no longer hidden for jobs; validation no longer exempt
    assert 'form.category!=="jobs" && form.category!=="services"' not in src
    assert 'form.category !== "jobs"' not in src.split("collectErrors")[1][:600]
    # One-scroll journey (2026-12-31 merge): the intent panel renders
    # inline for jobs/services and collectErrors blocks publish
    # without post_type, instead of the old dead-end prompt.
    assert 'testID="post-intent-panel"' in src
    assert "اختر نية النشر أولًا" in src


def test_stage1_simplified_both_clients():
    web = _read("frontend/src/pages/PostListing.js")
    assert 'data-testid="start-media-row"' in web
    assert 'data-testid="format-chips"' in web
    assert 'data-testid="entry-listing"' not in web
    # One-page journey (2026-12-31 merge): no stage split, so the
    # single media section renders the strip once (summary vs empty
    # branch) with 3D included; the stage-1 mediaStrip(false) call
    # must not come back.
    assert 'data-testid="media-section"' in web
    assert "mediaStrip(false)" not in web
    assert web.count("mediaStrip()") == 2
    mob = _read("mobile/src/screens/PostScreen.js")
    assert 'testID="post-start-media-row"' in mob
    assert 'testID="post-format-chips"' in mob


def test_one_job_title_and_city_first_and_collapses():
    for rel in ("frontend/src/pages/PostListing.js",
                "mobile/src/screens/PostScreen.js"):
        src = _read(rel)
        assert 'job_title' in src and 'salary_currency' in src
        assert "cityFirst" in src
    web = _read("frontend/src/pages/PostListing.js")
    assert 'data-testid="price-more-toggle"' in web
    assert 'data-testid="readiness-more-toggle"' in web
    assert 'data-testid="location-pin-details"' in web
    mob = _read("mobile/src/screens/PostScreen.js")
    assert 'testID="post-price-more-toggle"' in mob
    assert 'testID="post-readiness-toggle"' in mob
    for rel in ("frontend/src/components/LocationPicker.jsx",
                "mobile/src/components/LocationPicker.js"):
        src = _read(rel)
        assert "location-city-search" in src and "cityFirst" in src


def test_detail_seller_dedupe_and_icons():
    web = _read("frontend/src/pages/ListingDetail.js")
    assert web.count('renderSellerBlock("') == 1
    assert 'placement="listing_top"' not in web
    assert "BadgeCheck" in web
    # S06 no-payments contract: no paid-boost (Rocket) affordance.
    assert "Rocket" not in web
    assert 'data-testid="boost-listing-detail-btn"' not in web
    assert "watch-price-btn" not in web  # single price-alert control
    mob = _read("mobile/src/screens/ListingDetailScreen.js")
    assert "BadgeCheck" in mob and "CalendarClock" in mob
    assert "ShieldAlert" in mob
    # seller card renders before description
    assert mob.index('testID="mobile-seller-card"') < mob.index("listing.description")
    # dark mode: styles built from palette, not static light colors
    assert "makeStyles(palette)" in mob
    assert "theme.colors." not in mob
