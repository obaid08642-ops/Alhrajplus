"""Phase 1 slice 1H: listing display labels + SEO spec rows.

listing_spec_rows is the single resolver behind bot HTML, JSON-LD
additionalProperty and the agent markdown; web/mobile spec tables
mirror it from /meta/categories metadata.
"""
import taxonomy as tx

EG_CAR = {
    "category": "cars", "subcategory": "cars_used", "country_code": "EG",
    "custom_fields": {
        "brand": "تويوتا", "model": "Camry", "year": 2020,
        "transmission": "automatic", "condition": "مستعمل",
        "negotiable": True, "features": ["sunroof", "leather_seats"],
        "color": "other", "color_other": "بنفسجي",
        "model_3d_url": "https://x/y.glb", "legacy_thing": "قيمة",
        "inspection_status": False, "empty_note": "",
    },
}


def _by_key(rows):
    return {r["key"]: r for r in rows}


def test_spec_rows_arabic_dialect_and_legacy_values():
    rows = _by_key(tx.listing_spec_rows(EG_CAR, "ar"))
    # Dialect label for Egypt (الفتيس, not القير) + stable key resolved.
    # Rows also carry group/prominence/order for detail templates.
    assert rows["transmission"] == {
        "key": "transmission", "label": "الفتيس", "value": "أوتوماتيك",
        "group": "specs", "prominence": "primary", "order": 8}
    # Legacy Arabic brand stays Arabic on Arabic pages; condition legacy
    # Arabic resolves to its label.
    assert rows["brand"]["value"] == "تويوتا"
    assert rows["condition"]["value"] == "مستعمل"
    assert rows["year"]["value"] == "2020"
    assert rows["negotiable"]["value"] == "نعم"
    assert rows["features"]["value"] == "فتحة سقف، مقاعد جلد"
    # *_other free text replaces the "other" option.
    assert rows["color"]["value"] == "بنفسجي"
    # System keys, False and empty values are not specs.
    assert "model_3d_url" not in rows
    assert "inspection_status" not in rows
    assert "empty_note" not in rows
    # Unknown legacy keys are shown humanely, never dropped.
    assert rows["legacy_thing"] == {
        "key": "legacy_thing", "label": "Legacy Thing", "value": "قيمة",
        "group": "other", "prominence": "secondary", "order": 999}


def test_spec_rows_english_and_saudi_dialect():
    rows = _by_key(tx.listing_spec_rows(EG_CAR, "en"))
    assert rows["brand"] == {
        "key": "brand", "label": "Brand", "value": "Toyota",
        "group": "identity", "prominence": "primary", "order": 0}
    assert rows["transmission"]["value"] == "Automatic"
    assert rows["condition"]["value"] == "Used"
    sa = dict(EG_CAR, country_code="SA")
    assert _by_key(tx.listing_spec_rows(sa, "ar"))["transmission"]["label"] == "القير"


def test_spec_rows_taxonomy_order_and_empty():
    keys = [r["key"] for r in tx.listing_spec_rows(EG_CAR, "ar")]
    assert keys.index("brand") < keys.index("year") < keys.index("legacy_thing")
    assert tx.listing_spec_rows({"category": "cars"}, "ar") == []
    assert tx.listing_spec_rows({}, "ar") == []


def test_category_and_subcategory_dialect_labels():
    assert tx.category_label("phones", "ar", "EG") == "موبايلات وتابلت"
    assert tx.category_label("phones", "ar", "SA") == "جوالات وتابلت"
    assert tx.subcategory_label("cars", "motorcycles", "ar", "EG") == "موتوسيكلات وسكوترات"
    assert tx.subcategory_label("cars", "motorcycles", "ar", "SA") == "دبابات"
    # Legacy category keys resolve before labeling.
    assert tx.category_label("pets", "ar", "SA") == tx.category_label("livestock", "ar", "SA")


def test_seo_schema_and_html_carry_labeled_specs():
    import server
    listing = dict(EG_CAR, id="abc123", title="كامري 2020", price=900000,
                   currency="EGP", city="القاهرة", description="حالة ممتازة",
                   images=[], status="active")
    schema = server._listing_seo_schema(listing, "https://example.com",
                               "https://example.com/listing/abc123")
    props = {p["name"]: p["value"] for p in schema["additionalProperty"]}
    assert props["الفتيس"] == "أوتوماتيك"
    assert props["الماركة"] == "تويوتا"
    assert schema["category"] == "العربيات"  # EG dialect label
    assert schema["offers"]["price"] == 900000

    html = server._listing_seo_html(listing, "abc123")
    assert "كامري 2020" in html and "900000" in html  # title/price raw HTML
    assert "<dt>الفتيس</dt><dd>أوتوماتيك</dd>" in html
    assert "المواصفات" in html

    md = server._listing_agent_markdown(listing, "abc123")
    assert "- **الفتيس:** أوتوماتيك" in md
    assert "**الفئة:** العربيات" in md


def test_category_hub_dialect_title_by_country():
    import server
    category = server._category_definition("phones")
    eg = server._category_seo_html(category, 3, [], "EG")
    sa = server._category_seo_html(category, 3, [], "SA")
    assert "موبايلات وتابلت" in eg
    assert "جوالات وتابلت" in sa
