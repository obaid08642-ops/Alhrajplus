"""Phase 1 slice 1C — taxonomy data migration + dual-read.

Pure-transform tests (no live Mongo available; the CLI's motor path is
unverified against a real database). Contract: idempotent, originals
preserved in custom_fields_legacy, unmapped kept verbatim + reported.
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import migrate_taxonomy as mig
from taxonomy_validation import (
    category_match_values, custom_field_match_values, custom_field_query,
    subcategory_match_values,
)


def _listing(**overrides):
    doc = {"id": "l1", "category": "cars", "subcategory": "cars_used",
           "custom_fields": {}}
    doc.update(overrides)
    return doc


def test_apt_rent_injects_deal_type_and_preserves_originals():
    doc = _listing(category="realestate", subcategory="apt_rent",
                   custom_fields={"rooms": "3", "furnishing": "مفروشة بالكامل",
                                  "property_type": "شقة"})
    new, changed = mig.transform_listing(doc)
    assert changed
    assert new["category"] == "realestate"
    assert new["subcategory"] == "apartment"
    assert new["custom_fields"]["deal_type"] == "rent"
    assert new["custom_fields"]["rooms"] == 3
    assert new["custom_fields"]["furnished"] == "furnished"
    assert "furnishing" not in new["custom_fields"]
    # property_type has no taxonomy field: kept verbatim, not dropped.
    assert new["custom_fields"]["property_type"] == "شقة"
    assert new["custom_fields_legacy"] == doc["custom_fields"]


def test_idempotent_second_run_no_change():
    doc = _listing(category="pets", subcategory="cats",
                   custom_fields={"breed": "شيرازي", "vaccinated": "نعم"})
    once, changed1 = mig.transform_listing(doc)
    assert changed1
    assert once["category"] == "livestock"
    assert once["custom_fields"]["vaccinated"] is True
    twice, changed2 = mig.transform_listing(once)
    assert not changed2
    assert twice == once
    # Originals preserved once, never overwritten by the second run.
    assert twice["custom_fields_legacy"] == doc["custom_fields"]


def test_arabic_values_and_legacy_keys_normalize():
    doc = _listing(custom_fields={
        "make": "تويوتا", "model": "Camry", "transmission": "أوتوماتيك",
        "fuel_type": "بنزين", "condition": "مستعمل ممتاز", "year": "2020"})
    new, changed = mig.transform_listing(doc)
    assert changed
    cf = new["custom_fields"]
    assert cf["brand"] == "Toyota" and "make" not in cf
    assert cf["transmission"] == "automatic"
    assert cf["fuel_type"] == "petrol"
    assert cf["condition"] == "excellent"
    assert cf["year"] == 2020


def test_unmapped_kept_and_reported_not_dropped():
    report = mig.new_report()
    doc = _listing(category="phones", subcategory="smartphones",
                   custom_fields={"storage": "آخر", "brand": "Apple",
                                  "model": "iPhone 15", "condition": "جديد"})
    new, _ = mig.transform_listing(doc, report)
    # storage=آخر aliases to "other": outside this field's option subset
    # but real shared vocabulary, so it normalizes to the stable key.
    assert new["custom_fields"]["storage"] == "other"
    # A value with no alias at all is kept verbatim + reported.
    report3 = mig.new_report()
    doc3 = _listing(category="phones", subcategory="smartphones",
                    custom_fields={"storage": "999ZB", "brand": "Apple",
                                   "model": "iPhone 15", "condition": "جديد"})
    new3, _ = mig.transform_listing(doc3, report3)
    assert new3["custom_fields"]["storage"] == "999ZB"
    assert any(k.startswith("storage=") for k in report3["unmapped_value"])

    report2 = mig.new_report()
    weird = _listing(category="nope_cat", subcategory="whatever",
                     custom_fields={"x": 1})
    new2, changed2 = mig.transform_listing(weird, report2)
    assert not changed2 and new2 == weird
    assert report2["unmapped_category"]["nope_cat"] == 1


def test_dropped_field_reported_with_counts():
    report = mig.new_report()
    doc = _listing(custom_fields={"mileage": "10,000 - 50,000 كم",
                                  "brand": "Toyota", "model": "Camry",
                                  "condition": "used", "year": 2019,
                                  "transmission": "automatic",
                                  "fuel_type": "petrol",
                                  "seller_type": "individual"})
    new, _ = mig.transform_listing(doc, report)
    # Bucket string cannot become kilometers:number — kept + reported.
    assert new["custom_fields"]["mileage"] == "10,000 - 50,000 كم"
    assert report["dropped_or_transformed_field"]["mileage"] >= 1


def test_commercial_uses_legacy_property_type():
    doc = _listing(category="realestate", subcategory="commercial",
                   custom_fields={"property_type": "مكتب", "area_m2": 80,
                                  "deal_type": "rent"})
    new, _ = mig.transform_listing(doc)
    assert new["subcategory"] == "office"
    doc2 = _listing(category="realestate", subcategory="commercial",
                    custom_fields={"area_m2": 80, "deal_type": "sale"})
    new2, _ = mig.transform_listing(doc2)
    assert new2["subcategory"] == "shop"


def test_saved_search_and_follow_translate():
    saved, changed = mig.transform_saved_search(
        {"id": "s1", "category": "pets", "subcategory": "dogs"})
    assert changed
    assert saved["category"] == "livestock" and saved["subcategory"] == "dogs"
    follow, changed2 = mig.transform_category_follow(
        {"user_id": "u", "category": "books_courses"})
    assert changed2 and follow["category"] == "books"


def test_dual_read_match_values():
    assert set(category_match_values("pets")) == {"livestock", "pets"}
    assert set(category_match_values("livestock")) == {"livestock", "pets"}
    assert set(subcategory_match_values("realestate", "apartment")) == {
        "apartment", "apt_rent", "apt_sale"}
    assert set(subcategory_match_values("realestate", "apt_rent")) == {
        "apartment", "apt_rent", "apt_sale"}
    values = custom_field_match_values("condition", "excellent")
    assert "excellent" in values and "ممتاز" in values
    values_ar = custom_field_match_values("condition", "ممتاز")
    assert "excellent" in values_ar and "ممتاز" in values_ar
    clause = custom_field_query("brand", "Toyota")
    text = str(clause)
    assert "custom_fields.brand" in text and "custom_fields.make" in text
    assert "تويوتا" in text and "Toyota" in text


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def limit(self, n):
        return self

    def sort(self, key, direction=None):
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


class _Listings:
    def __init__(self, rows=()):
        self.rows = list(rows)
        self.queries = []

    def find(self, query, projection=None):
        self.queries.append(query)
        return _Cursor(self.rows)


class _DB:
    def __init__(self, rows=()):
        self.listings = _Listings(rows)


def test_price_suggest_dual_read_query(monkeypatch):
    import server
    fake = _DB(rows=[{"price": 100 + i, "currency": "ر.س"} for i in range(6)])
    monkeypatch.setattr(server, "db", fake)
    asyncio.run(server.market_based_price_suggest(server.MarketPriceIn(
        category="pets", subcategory="cats",
        custom_fields={"condition": "ممتاز"}, country_code="SA")))
    q = fake.listings.queries[0]
    # Query shape gained country/status wrappers since Phase 1; the
    # dual-read contract is that legacy+canonical values both appear.
    text_q = str(q)
    assert "livestock" in text_q and "pets" in text_q
    assert "cats" in text_q
    text = str(q["$and"])
    assert "excellent" in text and "ممتاز" in text


def test_category_page_301_for_legacy(monkeypatch):
    import server

    class _Req:
        class url:
            query = "lang=ar"
        headers = {}
        query_params = {}

    resp = asyncio.run(server.primary_category_page("pets", _Req()))
    assert resp.status_code == 301
    assert resp.headers["location"] == "/category/livestock?lang=ar"
    resp2 = asyncio.run(server.primary_category_page("books_courses", _Req()))
    assert resp2.status_code == 301
    assert resp2.headers["location"].startswith("/category/books")


def test_malformed_custom_fields_kept_verbatim_not_crash():
    # Stored custom_fields as list/str/number (corrupt/imported rows)
    # used to crash the whole migration (ValueError/AttributeError in
    # dict(...) / .get). Contract: kept verbatim + reported.
    for bad in (["rooms"], "rooms=3", 42):
        report = mig.new_report()
        new, _changed = mig.transform_listing(
            _listing(custom_fields=bad), report)
        assert new["custom_fields"] == bad
        assert report["dropped_or_transformed_field"]["custom_fields"] == 1
    # jobs/commercial resolution paths read cf before the guard.
    new, _ = mig.transform_listing(
        _listing(category="jobs", subcategory="job_offer",
                 custom_fields=["industry"]))
    assert new["custom_fields"] == ["industry"]
    new, _ = mig.transform_listing(
        _listing(category="realestate", subcategory="commercial",
                 custom_fields=42))
    assert new["custom_fields"] == 42
    new, _ = mig.transform_saved_search(
        {"id": "s1", "category": "jobs", "subcategory": "job_offer",
         "custom_fields": "x"})
    assert new["custom_fields"] == "x"
    # Non-string category on a follow is kept verbatim, not stringified.
    report = mig.new_report()
    new, changed = mig.transform_category_follow(
        {"id": "f1", "category": ["cars"]}, report)
    assert new["category"] == ["cars"] and changed is False
    assert report["unmapped_category"]
    # Valid rows still migrate (deal_type injection unchanged).
    new, _ = mig.transform_listing(
        _listing(category="realestate", subcategory="apt_rent",
                 custom_fields={"rooms": "3"}))
    assert new["custom_fields"]["deal_type"] == "rent"
