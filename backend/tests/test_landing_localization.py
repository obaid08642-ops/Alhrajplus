"""Landing heading/capsule localisation + hreflang earning.

Generated heading/capsule/price content is produced per language
from the same live facts; only an indexable localised landing
advertises ?lang= hreflang variants, and a thin page never does.
"""
import re

import seo_surfaces as seo


def _sample(n=12):
    return [{"id": str(i), "title": "سيارة للبيع", "price": 1000 + i * 100,
             "currency": "ر.س", "category": "cars",
             "updated_at": "2026-12-01", "user_id": f"u{i}"}
            for i in range(n)]


def test_capsule_text_all_languages_same_facts():
    capsule = seo.fact_capsule(
        "make-model", 40, _sample(10), "SA", "السعودية",
        facet_groups=[("المدن الأكثر ظهورًا",
                       [("الرياض", 5), ("جدة", 3)])])
    for lang in seo.BOT_LANGUAGES:
        text = seo.capsule_text(capsule, lang)
        assert text and "40" in text and "1,000" in text
        if lang != "ar":
            # No Arabic capsule sentence leaks into another language;
            # proper place names in facets may stay Arabic.
            assert "يوجد حاليًا" not in text
            assert "SAR" in text
    assert "Saudi Arabia" in seo.capsule_text(capsule, "en")
    # Legacy capsule without structured facts: no fabricated text.
    assert seo.capsule_text({"text_ar": "x"}, "en") is None
    assert seo.capsule_text({"text_ar": "x"}, "ar") == "x"


def test_capsule_facet_labels_localised():
    capsule = seo.fact_capsule(
        "jobs-segment", 8,
        [{"id": str(i), "category": "jobs",
          "custom_fields": {"salary_min": 3000, "salary_max": 5000}}
         for i in range(8)],
        "SA", "السعودية",
        facet_groups=[("القطاعات الأكثر ظهورًا",
                       [("مبيعات وتجزئة", 5), ("خدمة عملاء وكول سنتر", 3)],
                       {"en": ["Sales & Retail", "Customer Service"]})])
    text = seo.capsule_text(capsule, "en")
    assert "Most frequent sectors" in text
    assert "Sales & Retail (5)" in text
    assert "مبيعات" not in text


def test_headings_localised():
    for lang in seo.BOT_LANGUAGES:
        assert seo.model_heading("cars", "Toyota", "Camry", "SA",
                                 lang=lang)
        assert seo.sector_heading("sales_retail", "SA", lang=lang)
        assert seo.answer_heading("cheapest", "Cars", "Riyadh", lang)
    assert seo.model_heading("cars", "Toyota", "Camry", "SA",
                             lang="en") == \
        "Cars Toyota Camry for sale in Saudi Arabia"
    assert "Sales & Retail" in seo.sector_heading(
        "sales_retail", "SA", lang="en")
    assert seo.answer_heading("cheapest", "Cars", "Riyadh", "en") == \
        "Cheapest Cars in Riyadh"


def test_price_text_localised_branches():
    assert seo.price_text({"category": "cars", "price": 100,
                           "currency": "ر.س"}, "en") == "100 SAR"
    assert seo.price_text({"category": "cars", "price": None,
                           "custom_fields": {"price_mode": "free"}},
                          "fr") == "Gratuit"
    assert seo.price_text({"category": "jobs", "custom_fields": {}},
                          "en") == "Set after the interview"


def test_indexable_city_earns_hreflang_thin_does_not():
    capsule = seo.fact_capsule("city", 12, _sample(), "SA", "الرياض")
    node = {"id": "riyadh", "name_ar": "الرياض", "name_en": "Riyadh",
            "country_code": "SA"}
    html = seo.city_seo_html(
        "https://example.test", node, 12, _sample(),
        lambda row: f"https://example.test/listing/{row['id']}",
        capsule=capsule, distinct_sellers=12, lang="en")
    assert 'rel="canonical" href="https://example.test/city/riyadh?lang=en"' in html
    for lang in seo.BOT_LANGUAGES:
        assert f'hreflang="{lang}"' in html
    assert 'hreflang="x-default" href="https://example.test/city/riyadh"' in html
    assert "<h1>Listings in Riyadh</h1>" in html
    assert "There are currently 12 listings in Riyadh" in html
    # Reciprocal: the Arabic document lists the same set.
    ar = seo.city_seo_html(
        "https://example.test", node, 12, _sample(),
        lambda row: f"https://example.test/listing/{row['id']}",
        capsule=capsule, distinct_sellers=12, lang="ar")
    assert sorted(re.findall(r'hreflang="([^"]+)"', ar)) == \
        sorted(re.findall(r'hreflang="([^"]+)"', html))
    # Thin page: noindex and no language alternates (no doorway).
    thin = seo.city_seo_html(
        "https://example.test", node, 3, _sample(3),
        lambda row: "", capsule=capsule, distinct_sellers=3, lang="en")
    assert 'hreflang="en"' not in thin
    assert 'rel="canonical" href="https://example.test/city/riyadh"' in thin


def test_country_alternates_expand_per_language():
    capsule = seo.fact_capsule("make-model", 12, _sample(), "SA",
                               "السعودية")
    html = seo.landing_seo_html(
        "https://example.test", page_type="make-model",
        heading="Cars Toyota Camry for sale in Saudi Arabia",
        canonical_path="/model/cars/toyota/camry?country_code=SA",
        country="SA", count=12, listings=_sample(),
        listing_url_of=lambda row: "https://example.test/listing/1",
        capsule=capsule, distinct_sellers=12,
        alternates=[("ar-SA", "https://example.test/model/cars/toyota/camry?country_code=SA"),
                    ("ar-EG", "https://example.test/model/cars/toyota/camry?country_code=EG")],
        lang="en", localized=True)
    assert 'hreflang="en-SA" href="https://example.test/model/cars/toyota/camry?country_code=SA&amp;lang=en"' in html
    assert 'hreflang="fr-EG"' in html
    assert 'hreflang="ar-KW"' not in html and 'hreflang="en-KW"' not in html
    assert 'rel="canonical" href="https://example.test/model/cars/toyota/camry?country_code=SA&amp;lang=en"' in html
