"""Per-type listing detail templates: quick facts + grouped specs.

Canonical contract in taxonomy.listing_detail_sections, mirrored by
web/mobile listingDetailFacts.js. Selection is curated per type with
taxonomy-primary fill; grouping is identity -> specs -> condition ->
commerce -> logistics -> compliance -> other, primary-first inside a
group; missing values/groups are hidden, never invented; Arabic
labels/titles follow the listing country's dialect.
"""
import taxonomy as tx


def _keys(rows):
    return [r["key"] for r in rows]


def test_car_quick_facts_curated_order_and_dialect():
    listing = {"category": "cars", "subcategory": "cars_used",
               "country_code": "EG",
               "custom_fields": {
                   "brand": "Toyota", "model": "Corolla", "year": 2020,
                   "kilometers": 120000, "transmission": "automatic",
                   "fuel_type": "petrol", "body_type": "sedan",
                   "condition": "excellent", "color": "white",
                   "drive_type": "fwd", "seats": 5}}
    sections = tx.listing_detail_sections(listing)
    assert _keys(sections["quick_facts"]) == [
        "year", "kilometers", "transmission", "fuel_type",
        "body_type", "condition", "color", "drive_type"]
    labels = {r["key"]: r["label"] for r in sections["quick_facts"]}
    assert labels["kilometers"] == "العداد"      # EG dialect, not الممشى
    assert labels["transmission"] == "الفتيس"    # EG dialect, not القير
    # Brand/model are title duplicates: specs identity, not quick facts.
    assert "brand" not in labels and "model" not in labels


def test_car_grouped_sections_primary_first_and_titles():
    listing = {"category": "cars", "subcategory": "cars_used",
               "country_code": "EG",
               "custom_fields": {
                   "brand": "Toyota", "model": "Corolla", "year": 2020,
                   "drive_type": "fwd", "color": "white",
                   "inspection_status": "passed", "condition": "good",
                   "finance_available": True, "vin": "ABC123",
                   "legacy_mystery": "x"}}
    groups = tx.listing_detail_sections(listing)["groups"]
    # vin is never a spec row (masked identifier only), so no
    # compliance group is invented for it.
    assert [g["key"] for g in groups] == [
        "identity", "specs", "condition", "commerce", "other"]
    by_key = {g["key"]: g for g in groups}
    assert by_key["identity"]["title"] == "بيانات العربية"   # EG dialect
    assert by_key["condition"]["title"] == "الحالة والكشف"   # EG dialect
    # Primary (year/color) before secondary (drive_type) in specs.
    assert _keys(by_key["specs"]["rows"]) == ["year", "color", "drive_type"]
    # Primary condition before secondary inspection_status.
    assert _keys(by_key["condition"]["rows"]) == [
        "condition", "inspection_status"]
    assert _keys(by_key["other"]["rows"]) == ["legacy_mystery"]


def test_realestate_quick_facts_and_groups():
    listing = {"category": "realestate", "subcategory": "apartment",
               "country_code": "SA",
               "custom_fields": {
                   "deal_type": "rent", "rooms": 3, "bathrooms": 2,
                   "area_m2": 120, "floor": 4, "furnished": "furnished",
                   "parking": 1, "age_years": 5, "elevator": True,
                   "ejar_registered": True, "finishing_level": "luxury"}}
    sections = tx.listing_detail_sections(listing)
    assert _keys(sections["quick_facts"]) == [
        "deal_type", "rooms", "bathrooms", "area_m2",
        "floor", "furnished", "parking", "age_years"]
    titles = {g["key"]: g["title"] for g in sections["groups"]}
    assert titles["identity"] == "بيانات العقار"
    assert titles["specs"] == "مواصفات العقار"
    assert titles["logistics"] == "المبنى والمرافق"
    # No commerce values stored -> group hidden, not placeholdered.
    assert "commerce" not in titles


def test_job_quick_facts_skip_salary_and_title_dupes():
    listing = {"category": "jobs", "country_code": "EG",
               "custom_fields": {
                   "post_type": "offer", "job_title": "محاسب",
                   "company_name": "شركة", "employment_type": "full_time",
                   "workplace_type": "remote", "experience": "3_5",
                   "education": "bachelor", "vacancies": 2,
                   "salary_min": 8000, "salary_max": 12000,
                   "salary_period": "monthly", "benefits": ["medical"],
                   "urgent_hiring": True}}
    sections = tx.listing_detail_sections(listing)
    assert _keys(sections["quick_facts"]) == [
        "employment_type", "workplace_type", "experience",
        "education", "vacancies", "urgent_hiring"]
    titles = {g["key"]: g["title"] for g in sections["groups"]}
    assert titles["specs"] == "المتطلبات"
    assert titles["commerce"] == "المرتب والمزايا"  # EG dialect
    assert titles["logistics"] == "مكان ومواعيد العمل"
    commerce = next(g for g in sections["groups"] if g["key"] == "commerce")
    assert "salary_min" in _keys(commerce["rows"])  # specs keep salary


def test_phone_quick_facts_and_dialect_title():
    listing = {"category": "phones", "subcategory": "smartphones",
               "country_code": "SA",
               "custom_fields": {
                   "brand": "Apple", "model": "iPhone 15",
                   "storage": "256GB", "ram": "8GB",
                   "condition": "like_new", "battery_health": 91,
                   "warranty": "agent_warranty", "network": "5g",
                   "sim_type": "dual", "color": "black"}}
    sections = tx.listing_detail_sections(listing)
    assert _keys(sections["quick_facts"]) == [
        "storage", "ram", "condition", "battery_health",
        "warranty", "network", "sim_type", "color"]
    titles = {g["key"]: g["title"] for g in sections["groups"]}
    assert titles["identity"] == "بيانات الجوال"  # SA dialect
    assert titles["condition"] == "الحالة والضمان"
    eg = tx.listing_detail_sections({**listing, "country_code": "EG"})
    assert {g["key"]: g["title"] for g in eg["groups"]}["identity"] \
        == "بيانات الموبايل"


def test_primary_fill_for_subcategory_variants():
    # Motorcycle: curated car keys mostly absent; primary fill brings
    # engine_cc/motorcycle_type instead of leaving a thin strip.
    moto = {"category": "cars", "subcategory": "motorcycles",
            "country_code": "SA",
            "custom_fields": {"brand": "Honda", "model": "CB",
                              "year": 2022, "kilometers": 9000,
                              "condition": "excellent",
                              "engine_cc": 500,
                              "motorcycle_type": "sport"}}
    facts = _keys(tx.listing_detail_sections(moto)["quick_facts"])
    assert facts[:3] == ["year", "kilometers", "condition"]
    assert "engine_cc" in facts and "motorcycle_type" in facts
    assert "brand" not in facts and "model" not in facts
    # Land: land_use (primary) fills after the curated RE keys.
    land = {"category": "realestate", "subcategory": "land",
            "country_code": "SA",
            "custom_fields": {"deal_type": "sale", "area_m2": 600,
                              "land_use": "residential"}}
    assert _keys(tx.listing_detail_sections(land)["quick_facts"]) == [
        "deal_type", "area_m2", "land_use"]


def test_honest_empty_and_false_hidden():
    assert tx.listing_detail_sections(
        {"category": "cars", "custom_fields": {}}) == {
            "quick_facts": [], "groups": []}
    listing = {"category": "phones", "subcategory": "smartphones",
               "custom_fields": {"storage": "", "condition": None,
                                 "warranty": False, "color": "black"}}
    sections = tx.listing_detail_sections(listing)
    assert _keys(sections["quick_facts"]) == ["color"]
    assert [g["key"] for g in sections["groups"]] == ["specs"]
    assert tx.listing_detail_sections(
        {"category": "nope", "custom_fields": {"x": 1}})["groups"][0][
            "key"] == "other"


def test_group_titles_all_languages():
    for cat in ("cars", "realestate", "jobs", "phones", None):
        for group in tx.DETAIL_SPEC_GROUP_ORDER:
            for lang in tx.LANGS:
                assert tx.detail_group_title(cat, group, lang, "EG"), \
                    (cat, group, lang)
    assert tx.detail_group_title("jobs", "commerce", "en") == \
        "Salary & benefits"
    assert tx.detail_group_title("cars", "specs", "fr") == \
        "Caractéristiques techniques"


def test_quick_fact_keys_are_real_taxonomy_fields():
    for cat_key, keys in tx.DETAIL_QUICK_FACT_KEYS.items():
        field_keys = {f["key"] for f in tx.get_category(cat_key)["fields"]}
        assert set(keys) <= field_keys, cat_key
        assert len(keys) <= tx.DETAIL_QUICK_FACT_LIMIT


# ---------------------------------------------------------- closure fixes
def test_spec_rows_legacy_fallback_dedupes_and_price_mode_hidden():
    listing = {"category": "cars", "subcategory": "cars_used",
               "country_code": "SA",
               "custom_fields": {"car_year": 2019, "year": 2020,
                                 "price_mode": "fixed",
                                 "phone_storage": "128GB"}}
    rows = tx.listing_spec_rows(listing)
    keys = [r["key"] for r in rows]
    assert keys.count("year") == 1
    assert next(r for r in rows if r["key"] == "year")["value"] == "2020"
    assert "car_year" not in keys and "price_mode" not in keys
    # Legacy-only value resolves under the canonical field.
    legacy = tx.listing_spec_rows(
        {"category": "cars", "subcategory": "cars_used",
         "custom_fields": {"car_year": 2018}})
    assert [(r["key"], r["value"]) for r in legacy] == [("year", "2018")]


def test_spec_rows_stale_cross_variant_and_post_type_hidden():
    # engine_cc belongs to motorcycles, not a used sedan.
    car = {"category": "cars", "subcategory": "cars_used",
           "custom_fields": {"year": 2020, "engine_cc": 500}}
    assert "engine_cc" not in _keys(tx.listing_spec_rows(car))
    moto = {"category": "cars", "subcategory": "motorcycles",
            "custom_fields": {"year": 2020, "engine_cc": 500}}
    assert "engine_cc" in _keys(tx.listing_spec_rows(moto))
    # vacancies is an offer field; a seeker post must not show it.
    seeker = {"category": "jobs",
              "custom_fields": {"post_type": "seeker", "vacancies": 3,
                                "experience": "3_5"}}
    keys = _keys(tx.listing_spec_rows(seeker))
    assert "vacancies" not in keys and "experience" in keys
    # Unknown subcategory keeps the union (legacy listings).
    unknown = {"category": "cars", "subcategory": "legacy_sub",
               "custom_fields": {"engine_cc": 500}}
    assert "engine_cc" in _keys(tx.listing_spec_rows(unknown))


def test_spec_rows_nested_values_never_render():
    listing = {"category": "cars", "subcategory": "cars_used",
               "custom_fields": {"year": {"y": 2020},
                                 "mystery": {"a": 1},
                                 "features": [{"x": 1}, "sunroof"]}}
    rows = tx.listing_spec_rows(listing)
    assert all("{" not in r["value"] for r in rows)
    assert "mystery" not in _keys(rows) and "year" not in _keys(rows)


def test_boolean_option_labels_localized_in_meta():
    cats = {c["key"]: c for c in tx.build_legacy_categories()}
    field = next(f for f in cats["jobs"]["fields"]
                 if f["key"] == "urgent_hiring")
    detail = {d["key"]: d for d in field["options_detail"]}
    assert detail[True]["labels"]["en"] == "Yes"
    assert detail[True]["labels"]["fr"] == "Oui"
    assert detail[False]["labels"]["en"] == "No"


def test_bot_html_and_markdown_grouped_sections():
    import server
    listing = {"id": "abc", "category": "cars",
               "subcategory": "cars_used", "country_code": "EG",
               "title": "كامري", "description": "وصف", "price": 100,
               "currency": "EGP", "city": "القاهرة", "images": [],
               "status": "active",
               "custom_fields": {"brand": "Toyota", "year": 2020,
                                 "condition": "good",
                                 "finance_available": True}}
    html = server._listing_seo_html(listing, "abc")
    assert "بيانات العربية" in html  # EG dialect group title
    assert "الحالة والكشف" in html
    md = server._listing_agent_markdown(listing, "abc")
    assert "### بيانات العربية" in md


def test_card_facts_legacy_key_fallback():
    facts = tx.card_facts({"category": "cars", "custom_fields": {
        "car_year": 2019, "kilometers": 5000}})
    assert facts[0] == "2019"
    assert "car_year" in tx.CARD_FACT_FIELD_KEYS
