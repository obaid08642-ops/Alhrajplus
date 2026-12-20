"""SEO S2 slice B: keyword registry integrity + checker contracts."""
import asyncio

import keywords as kw
import taxonomy as tx


def _evidence_row(**overrides):
    row = {
        "keyword_ar": "سيارات مستعملة للبيع",
        "keyword_en": "used cars for sale",
        "country": "SA",
        "category_key": "cars",
        "subcategory_key": "cars_used",
        "city": None,
        "intent": "transactional",
        "evidence_class": "internal-search",
        "evidence_source": "search_terms:count=120",
        "evidence_date": "2026-12-10",
        "target_page": "/category/cars?country_code=SA&sub=cars_used",
        "status": "published",
        "dialect_of": None,
    }
    row.update(overrides)
    return row


# --- registry integrity -------------------------------------------------
def test_seed_registry_is_valid_and_candidate_only():
    rows = kw.load_registry()
    problems, warnings = kw.validate_registry(rows)
    assert problems == []
    assert warnings  # known taxonomy collisions stay visible, not hidden
    summary = kw.registry_summary(rows)
    # Evidence rows imported (S2 integration) are candidate/excluded
    # only: nothing approved/published before human review.
    assert set(summary["by_status"]) <= {"candidate", "excluded"}
    assert summary["by_status"].get("excluded", 0) > 0
    assert summary["by_evidence_class"]["autocomplete"] > 0
    assert summary["by_evidence_class"]["generated-pending"] > 2000
    assert set(summary["by_country"]) == set(kw.COUNTRIES)
    # 20 mains + 205 subs (country-scoped) x 7 + dialect synonyms,
    # minus merged duplicates: comfortably above the base grid.
    assert len(rows) > (20 + 205) * 7 - 100


def test_seed_covers_every_main_and_sub_per_visible_country():
    rows = kw.seed_rows()
    mains = {(r["category_key"], r["country"]) for r in rows
             if r["subcategory_key"] is None
             and r["evidence_source"].startswith("taxonomy:main:")}
    assert len(mains) == 20 * 7
    for cat in tx.TAXONOMY:
        if cat["key"] == "all":
            continue
        for sub in cat["subcategories"]:
            for country in kw.COUNTRIES:
                present = any(
                    r["subcategory_key"] == sub["key"]
                    and r["country"] == country
                    and r["evidence_source"] == f"taxonomy:sub:{sub['key']}"
                    for r in rows)
                # kids/kids_furniture base label is ownership-suppressed
                # (أثاث أطفال -> furniture/children_furniture); browsing
                # and internal search keep the sub, keyword map does not.
                suppressed = (cat["key"], sub["key"]) == ("kids", "kids_furniture")
                assert present == (tx.node_visible_in_country(sub, country)
                                   and not suppressed), \
                    (cat["key"], sub["key"], country)


def test_dialect_rows_present():
    rows = kw.seed_rows()
    dialect = [r for r in rows if r["dialect_of"]]
    assert len(dialect) > 500
    # Egyptian override label for cars, generic kept as dialect_of.
    eg_cars = [r for r in rows if r["category_key"] == "cars"
               and r["subcategory_key"] is None and r["country"] == "EG"
               and r["evidence_source"] == "taxonomy:main:cars"]
    assert eg_cars and eg_cars[0]["keyword_ar"] == "العربيات"
    assert eg_cars[0]["dialect_of"] == "السيارات"
    # Saudi dialect synonym for motorcycles (دباب) maps to the sub hub.
    syn = [r for r in rows if r["keyword_ar"] == "دباب"
           and r["country"] == "SA"]
    assert syn and syn[0]["subcategory_key"] == "motorcycles"
    assert syn[0]["evidence_source"].startswith("taxonomy:synonym:")


def test_normalize_keyword_unifies_arabic_variants():
    assert kw.normalize_keyword("سيّاراتٌ مستعملة") == \
        kw.normalize_keyword("سيارات مستعمله")
    assert kw.normalize_keyword("آيفون ١٥") == kw.normalize_keyword("ايفون 15")


# --- checker: cannibalization -------------------------------------------
def test_checker_catches_published_cannibalization():
    a = _evidence_row()
    b = _evidence_row(
        subcategory_key=None,
        target_page="/category/cars?country_code=SA")
    problems, _ = kw.validate_registry([a, b])
    assert any("cannibalization" in p for p in problems)


def test_checker_candidate_collision_warns_and_strict_fails():
    a = _evidence_row(status="candidate",
                      evidence_class="generated-pending",
                      evidence_source="taxonomy:sub:cars_used",
                      evidence_date=None)
    b = _evidence_row(status="candidate",
                      evidence_class="generated-pending",
                      evidence_source="taxonomy:main:cars",
                      evidence_date=None, subcategory_key=None,
                      target_page="/category/cars?country_code=SA")
    problems, warnings = kw.validate_registry([a, b])
    assert problems == []
    assert any("cannibalization" in w for w in warnings)
    problems, _ = kw.validate_registry([a, b], strict_candidates=True)
    assert any("cannibalization" in p for p in problems)


def test_same_keyword_other_country_or_intent_is_not_cannibalization():
    a = _evidence_row()
    b = _evidence_row(country="EG",
                      target_page="/category/cars?country_code=EG&sub=cars_used")
    c = _evidence_row(intent="informational", subcategory_key=None,
                      target_page="/category/cars?country_code=SA")
    problems, warnings = kw.validate_registry([a, b, c])
    assert problems == [] and warnings == []


# --- checker: evidence honesty ------------------------------------------
def test_published_without_evidence_fails():
    for overrides in (
        {"evidence_class": "generated-pending"},
        {"evidence_source": ""},
        {"evidence_source": None},
        {"evidence_date": None},
        {"evidence_date": "10/12/2026"},
    ):
        problems, _ = kw.validate_registry([_evidence_row(**overrides)])
        assert problems, overrides
    problems, _ = kw.validate_registry(
        [_evidence_row(status="approved",
                       evidence_class="generated-pending")])
    assert any("not publishable" in p for p in problems)
    # A fully evidenced published row passes.
    problems, warnings = kw.validate_registry([_evidence_row()])
    assert problems == [] and warnings == []


# --- checker: target routes ---------------------------------------------
def test_target_route_must_exist_and_pin_country():
    for target in (
        "/search?q=cars",                       # noindex query space
        "/category/cars",                       # no country pin
        "/category/cars?country_code=EG&sub=cars_used",  # wrong country
        "/category/phones?country_code=SA&sub=cars_used",  # wrong owner
        "/category/nope?country_code=SA",       # unknown category
        "/admin",                               # private route
    ):
        problems, _ = kw.validate_registry(
            [_evidence_row(target_page=target)])
        assert problems, target


def test_schema_rejects_unknown_fields_and_bad_scope():
    row = _evidence_row(volume=1000)
    problems, _ = kw.validate_registry([row])
    assert any("unknown fields" in p for p in problems)
    # buffalo is Egypt-only; an SA row for it is invalid.
    row = _evidence_row(category_key="livestock",
                        subcategory_key="buffalo",
                        target_page="/category/livestock?country_code=SA&sub=buffalo")
    problems, _ = kw.validate_registry([row])
    assert any("not visible" in p for p in problems)
    # Exact duplicates are corruption.
    problems, _ = kw.validate_registry([_evidence_row(), _evidence_row()])
    assert any("exact duplicate" in p for p in problems)


# --- internal search evidence -------------------------------------------
def test_internal_search_evidence_rows_shape():
    docs = [
        {"q": "آيفون", "count": 50, "zero_count": 0, "hit_count": 40,
         "country_code": "SA", "last_seen": "2026-12-09T10:00:00+00:00"},
        {"q": "عربية", "count": 30, "zero_count": 2, "hit_count": 20,
         "country_code": "EG", "last_seen": "2026-12-08T10:00:00+00:00"},
        {"q": "نادر", "count": 1, "country_code": "SA"},
        {"q": "", "count": 99, "country_code": "SA"},
    ]
    rows = kw.internal_search_evidence_rows(docs, min_count=2)
    assert [r["keyword_ar"] for r in rows] == ["آيفون", "عربية"]
    assert rows[0]["evidence_class"] == "internal-search"
    assert rows[0]["evidence_date"] == "2026-12-09"
    assert rows[0]["country"] == "SA" and rows[1]["country"] == "EG"
    assert all(r["needs_mapping"] and r["target_page"] is None
               and r["status"] == "candidate" for r in rows)


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction):
        return _Cursor(sorted(self.rows, key=lambda r: r.get(key) or 0,
                              reverse=(direction == -1)))

    def limit(self, n):
        return _Cursor(self.rows[:n])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


class _SearchTerms:
    def __init__(self, docs):
        self.docs = docs

    def find(self, flt=None, proj=None):
        flt = flt or {}
        out = []
        for doc in self.docs:
            if "country_code" in flt \
                    and doc.get("country_code") != flt["country_code"]:
                continue
            if int(doc.get("count") or 0) < flt.get("count", {}).get("$gte", 0):
                continue
            out.append(doc)
        return _Cursor(out)


def test_admin_keyword_evidence_endpoint_country_isolated():
    import server

    docs = [
        {"q": "آيفون", "q_lower": "آيفون", "count": 50, "zero_count": 0,
         "hit_count": 40, "country_code": "SA",
         "last_seen": "2026-12-09T10:00:00+00:00"},
        {"q": "آيفون", "q_lower": "آيفون", "count": 5, "zero_count": 1,
         "hit_count": 3, "country_code": "EG",
         "last_seen": "2026-12-09T11:00:00+00:00"},
    ]
    previous = server.db
    server.db = type("DB", (), {"search_terms": _SearchTerms(docs)})()
    try:
        sa = asyncio.run(server.admin_keyword_evidence_report(
            country_code="SA", limit=100, min_count=1))
        all_rows = asyncio.run(server.admin_keyword_evidence_report(
            country_code=None, limit=100, min_count=1))
    finally:
        server.db = previous
    assert [t["country"] for t in sa["terms"]] == ["SA"]
    assert sa["terms"][0]["evidence_source"] == "search_terms:count=50"
    # Unfiltered: same query in two countries stays two rows (isolation).
    assert sorted(t["country"] for t in all_rows["terms"]) == ["EG", "SA"]


def test_search_terms_index_is_country_scoped():
    import os
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "..", "server.py")
    source = open(path, encoding="utf-8").read()
    assert 'create_index("q_lower", unique=True)' not in source
    assert '[("country_code", 1), ("q_lower", 1)]' in source
    assert '_drop_legacy_index(db.search_terms, "q_lower_1")' in source


# --- S2 integration + adversarial closure probes ------------------------
def test_evidence_import_shape():
    rows = kw.evidence_rows()
    assert len(rows) >= 190
    assert all(r["status"] in ("candidate", "excluded") for r in rows)
    excluded = [r for r in rows if r["status"] == "excluded"]
    assert excluded and all(r["target_page"] is None
                            and r["page_type"] == "none-do-not-target"
                            and r["intent"] == "navigational"
                            for r in excluded)
    assert {r["category_key"] for r in rows} == {
        "cars", "realestate", "jobs", "phones"}
    assert {r["country"] for r in rows} == set(kw.COUNTRIES)
    # Price-band demand is a first-class page type, still candidate.
    price_band = [r for r in rows if r["page_type"] == "price-band"]
    assert len(price_band) >= 10
    assert all(r["status"] == "candidate" for r in price_band)
    # No invented volumes: schema has no volume field at all.
    assert all("volume" not in r for r in rows)
    problems, _ = kw.validate_registry(rows)
    assert problems == []


def test_checker_catches_brand_future_home_and_cross_country_city():
    base = _evidence_row(page_type="country-category", dialect=None)
    probes = [
        # competitor-brand keyword published
        dict(base, keyword_ar="سيارات للبيع حراج"),
        # future-dated evidence
        dict(base, evidence_date="2999-01-01"),
        # home target without country pin (isolation bypass)
        dict(base, country="EG", target_page="/"),
        # city slug from another country
        dict(base, country="EG", city="sa-riyadh",
             target_page="/city/sa-riyadh/cars"),
        # sub in target but not declared on the row
        dict(base, subcategory_key=None),
        # repeated query key smuggling a second country
        dict(base, target_page="/category/cars?country_code=SA&country_code=EG&sub=cars_used"),
        # planned page type approved before its S3 route exists
        dict(base, page_type="price-band"),
        # excluded row carrying a target
        dict(base, status="excluded", intent="navigational",
             page_type="none-do-not-target"),
        # single-listing target (expiring page)
        dict(base, target_page="/listing/abc?country_code=SA"),
    ]
    for row in probes:
        problems, _ = kw.validate_registry([row])
        assert problems, row


def test_punctuation_variants_cannibalize():
    a = _evidence_row(keyword_ar="سيارات للبيع!",
                      page_type="country-category", dialect=None)
    b = _evidence_row(keyword_ar="سيارات للبيع؟", subcategory_key=None,
                      target_page="/category/cars?country_code=SA",
                      page_type="country-category", dialect=None)
    problems, _ = kw.validate_registry([a, b])
    assert any("cannibalization" in p for p in problems)


def test_published_vs_candidate_rival_is_problem_not_warning():
    a = _evidence_row(page_type="country-category", dialect=None)
    b = _evidence_row(status="candidate",
                      evidence_class="generated-pending",
                      evidence_source="taxonomy:main:cars",
                      evidence_date=None, subcategory_key=None,
                      target_page="/category/cars?country_code=SA",
                      page_type="country-category", dialect=None)
    problems, warnings = kw.validate_registry([a, b])
    assert any("cannibalization" in p for p in problems)
    assert warnings == []


def test_excluded_and_published_same_keyword_contradiction():
    a = _evidence_row(keyword_ar="وظائف البحرين وزارة العمل",
                      category_key="jobs", subcategory_key=None,
                      country="BH", intent="navigational",
                      target_page="/category/jobs?country_code=BH",
                      page_type="country-category", dialect=None)
    b = dict(a, status="excluded", target_page=None,
             page_type="none-do-not-target")
    problems, _ = kw.validate_registry([a, b])
    assert any("contradiction" in p for p in problems)


def test_dialect_canonical_forms_country_scoped():
    rows = kw.seed_rows()
    assert {r["country"] for r in rows if r["keyword_ar"] == "عربيات"
            and r["evidence_source"].startswith("taxonomy:synonym")} == {"EG"}
    assert "EG" not in {r["country"] for r in rows
                        if r["keyword_ar"] == "جوالات"
                        and r["evidence_source"].startswith("taxonomy:synonym")}


def test_internal_search_pii_dropped_and_variants_aggregated():
    docs = [
        {"q": "اتصل 01001234567", "count": 9, "country_code": "EG"},
        {"q": "a@b.com سيارة", "count": 8, "country_code": "EG"},
        {"q": "سيارات مستعملة", "count": 5, "country_code": "EG",
         "last_seen": "2026-12-09T00:00:00+00:00"},
        {"q": "سيارات مستعمله", "count": 7, "country_code": "EG",
         "last_seen": "2026-12-10T00:00:00+00:00"},
        {"q": "ايفون 15 ب5000", "count": 3, "country_code": "SA"},
    ]
    rows = kw.internal_search_evidence_rows(docs)
    assert [r["keyword_ar"] for r in rows] == ["سيارات مستعمله", "ايفون 15 ب5000"]
    assert rows[0]["count"] == 12
    assert rows[0]["evidence_date"] == "2026-12-10"
    assert kw.looks_like_pii("+966 55 123 4567")
    assert not kw.looks_like_pii("كامري 2020 ب5000 ريال")


# --- ownership resolutions (34 -> 15 -> 8 warnings) --------------------
def test_ownership_resolutions_single_owner():
    rows = kw.load_registry()
    problems, warnings = kw.validate_registry(rows)
    assert problems == []
    # Remaining queue is exactly the human-decision groups.
    assert len(warnings) == 8
    assert all(("سيكل" in w or "سياكل" in w) for w in warnings)
    owners = {}
    for row in rows:
        key = kw.normalize_keyword(row["keyword_ar"])
        if key in ("استراحه", "شاليه", "جوالات", "موبايلات", "اثاث اطفال"):
            owners.setdefault((key, row["country"]), set()).add(
                (row["category_key"], row["subcategory_key"]))
    for (term, _country), targets in owners.items():
        assert len(targets) == 1, (term, targets)
    assert {t for (term, _), ts in owners.items()
            if term == "استراحه" for t in ts} == {
                ("realestate", "resthouse")}
    assert {t for (term, _), ts in owners.items()
            if term == "شاليه" for t in ts} == {("realestate", "chalet")}
    assert {t for (term, _), ts in owners.items()
            if term in ("جوالات", "موبايلات") for t in ts} == {
                ("phones", "smartphones")}
    assert {t for (term, _), ts in owners.items()
            if term == "اثاث اطفال" for t in ts} == {
                ("furniture", "children_furniture")}
    # EG has no resthouse node: استراحة unseeded there, not
    # mis-targeted at chalet.
    assert ("استراحه", "EG") not in owners
    # Resolution approves nothing: surviving rows stay candidate.
    assert all(r["status"] == "candidate" for r in rows
               if kw.normalize_keyword(r["keyword_ar"]) in
               ("استراحه", "شاليه", "جوالات", "موبايلات", "اثاث اطفال"))


def test_ownership_resolution_keeps_search_synonyms():
    # Keyword ownership must not narrow internal search: taxonomy
    # cross-synonyms stay, so a سيكل/شاليه query still expands.
    assert "شاليه" in tx.SEARCH_SYNONYMS_AR["sub:resthouse"]
    assert "استراحة" in tx.SEARCH_SYNONYMS_AR["sub:chalet"]
    assert "سيكل" in tx.SEARCH_SYNONYMS_AR["sub:motorcycles"]
    assert "سيكل" in tx.SEARCH_SYNONYMS_AR["sub:bicycles"]


def test_internal_search_nonfinite_or_garbage_counts_never_crash():
    # Legacy/imported search_terms counters: inf/nan/garbage must
    # degrade to 0, a huge int is capped, normal counts unchanged.
    docs = [
        {"q": "car", "country_code": "SA", "count": float("inf"),
         "zero_count": float("nan"), "hit_count": "abc"},
        {"q": "bike", "country_code": "SA", "count": 10 ** 400},
        {"q": "phone", "country_code": "SA", "count": 5,
         "zero_count": 1, "hit_count": 4},
    ]
    rows = {r["keyword_ar"]: r
            for r in kw.internal_search_evidence_rows(docs, min_count=0)}
    assert (rows["car"]["count"], rows["car"]["zero_count"],
            rows["car"]["hit_count"]) == (0, 0, 0)
    assert rows["bike"]["count"] == 1_000_000_000
    assert (rows["phone"]["count"], rows["phone"]["zero_count"],
            rows["phone"]["hit_count"]) == (5, 1, 4)
