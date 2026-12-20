"""Strong search: normalization, token/prefix index, autocomplete
ranking/narrowing, similar-listings widening (fake Mongo, no services).
"""
import asyncio
import copy
import re

from search_engine import (
    apply_search_index,
    build_search_index,
    fetch_similar,
    normalize_arabic,
    public_listing_filter_for_country,
    rank_similar,
    search_listings,
    similar_match_tier,
    suggest,
    token_clause,
)


# ---- minimal Mongo matcher (only operators the engine emits) ----

def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None, False
        cur = cur[part]
    return cur, True


def _match_value(value, exists, cond):
    if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
        for op, arg in cond.items():
            if op == "$exists":
                if exists != bool(arg):
                    return False
            elif op == "$ne":
                if exists and value == arg:
                    return False
            elif op == "$nin":
                if value in arg:
                    return False
            elif op == "$in":
                hay = value if isinstance(value, list) else [value]
                if not any(v in arg for v in hay):
                    return False
            elif op == "$all":
                if not isinstance(value, list) or not all(
                        v in value for v in arg):
                    return False
            elif op == "$gt":
                if not exists or not value > arg:
                    return False
            elif op == "$gte":
                if not exists or not value >= arg:
                    return False
            elif op == "$lt":
                if not exists or not value < arg:
                    return False
            elif op == "$regex":
                if not exists or not re.search(arg, str(value),
                                               re.I if cond.get("$options") else 0):
                    return False
            elif op == "$options":
                continue
            elif op == "$not":
                pattern = getattr(arg, "pattern", None)
                if pattern is not None and exists and re.search(
                        pattern, str(value), re.I):
                    return False
            else:  # pragma: no cover - guard against new operators
                raise AssertionError(f"unsupported operator {op}")
        return True
    if isinstance(value, list):
        return cond in value
    return exists and value == cond


def _matches(doc, query):
    for key, cond in (query or {}).items():
        if key == "$and":
            if not all(_matches(doc, c) for c in cond):
                return False
        elif key == "$or":
            if not any(_matches(doc, c) for c in cond):
                return False
        else:
            value, exists = _get(doc, key)
            if not _match_value(value, exists, cond):
                return False
    return True


class FakeCursor:
    def __init__(self, docs):
        self._docs = docs

    def sort(self, spec, direction=None):
        pairs = [(spec, direction)] if isinstance(spec, str) else list(spec)
        for key, dirn in reversed(pairs):
            self._docs.sort(
                key=lambda d: (_get(d, key)[0] is None, _get(d, key)[0]),
                reverse=(dirn or 1) < 0)
        return self

    def skip(self, n):
        self._docs = self._docs[n:]
        return self

    def limit(self, n):
        self._docs = self._docs[:n]
        return self

    async def to_list(self, length=None):
        return copy.deepcopy(self._docs[:length] if length else self._docs)


class FakeCollection:
    def __init__(self, docs):
        self.docs = docs
        self.queries = []

    def find(self, query=None, projection=None):
        self.queries.append(copy.deepcopy(query))
        rows = [d for d in self.docs if _matches(d, query or {})]
        if projection:
            include = {k for k, v in projection.items() if v and k != "_id"}
            exclude = {k for k, v in projection.items() if not v}
            projected = []
            for row in rows:
                if include:
                    projected.append({k: copy.deepcopy(row[k])
                                      for k in include if k in row})
                else:
                    projected.append({k: copy.deepcopy(v)
                                      for k, v in row.items()
                                      if k not in exclude})
            rows = projected
        return FakeCursor(rows)

    async def count_documents(self, query):
        self.queries.append(copy.deepcopy(query))
        return sum(1 for d in self.docs if _matches(d, query))


class FakeDB:
    def __init__(self, listings, search_terms=()):
        self.listings = FakeCollection(listings)
        self.search_terms = FakeCollection(list(search_terms))


def listing(id_, title, country="SA", **kw):
    doc = {"id": id_, "title": title, "country_code": country,
           "status": "active", "moderation": "approved",
           "category": kw.pop("category", "cars"),
           "created_at": kw.pop("created_at", "2026-12-01T00:00:00+00:00"),
           "views": kw.pop("views", 0)}
    doc.update(kw)
    return apply_search_index(doc)


# ---- normalization + index fields ----

def test_normalization_variants():
    assert normalize_arabic("مَدْرَسَةٌ") == "مدرسه"          # diacritics + ة/ه
    assert normalize_arabic("على") == normalize_arabic("علي")  # ى/ي
    assert normalize_arabic("أإآٱ") == "اااا"                  # hamza/alef
    assert normalize_arabic("مـــرسيدس") == "مرسيدس"           # tatweel
    assert normalize_arabic("موديل ٢٠٢٠") == "موديل 2020"      # digits
    assert normalize_arabic("Toyota CAMRY") == "toyota camry"  # Latin


def test_index_tokens_prefixes_and_secrets():
    idx = build_search_index({
        "title": "مرسيدس S500 موديل ٢٠٢٠", "category": "cars",
        "custom_fields": {"brand": "mercedes", "reserve_price": "99999",
                          "vin": "SECRET123"}})
    assert "مرسيدس" in idx["search_tokens"]
    assert "2020" in idx["search_tokens"]
    assert "مر" in idx["search_prefixes"]
    assert "مرس" in idx["search_prefixes"]
    assert "99999" not in idx["search_tokens"]
    assert "secret123" not in idx["search_tokens"]


def test_token_clause_is_indexed_equality_not_regex():
    assert "$regex" not in str(token_clause("مرسيدس"))


# ---- indexed search ----

def test_search_prefix_country_isolated_no_regex():
    db = FakeDB([
        listing("sa1", "مرسيدس S500 للبيع"),
        listing("eg1", "مرسيدس S500 للبيع", country="EG"),
        listing("sa2", "تويوتا كامري"),
    ])
    items, total, fuzzy = asyncio.run(search_listings(
        db, "مرس", public_listing_filter_for_country("SA"),
        [("created_at", -1)], limit=10))
    assert [i["id"] for i in items] == ["sa1"]
    assert total == 1 and fuzzy is False
    assert "$regex" not in str(db.listings.queries)


def test_search_dialect_synonym():
    db = FakeDB([listing("eg1", "موتوسيكل للبيع", country="EG",
                         subcategory="motorcycles")])
    items, total, _ = asyncio.run(search_listings(
        db, "دباب", public_listing_filter_for_country("EG"),
        [("created_at", -1)], limit=10))
    assert [i["id"] for i in items] == ["eg1"] and total == 1


def test_search_legacy_blob_fallback():
    legacy = {"id": "old1", "title": "مرسيدس قديمة", "country_code": "SA",
              "status": "active", "moderation": "approved",
              "search_blob": "مرسيدس قديمه",
              "created_at": "2026-01-01T00:00:00+00:00"}
    db = FakeDB([legacy])
    items, total, _ = asyncio.run(search_listings(
        db, "مرسيدس", public_listing_filter_for_country("SA"),
        [("created_at", -1)], limit=10))
    assert [i["id"] for i in items] == ["old1"] and total == 1


# ---- autocomplete ----

def _suggest_db():
    return FakeDB([
        listing("1", "مرسيدس S500", views=10),
        listing("2", "مرسيدس C200", views=900,
                created_at="2026-12-10T00:00:00+00:00"),
        listing("3", "مرسيدس G63 AMG", views=5),
        listing("4", "تويوتا كامري", views=5000),
        listing("5", "مرسيدس مصرية", country="EG", views=9999),
        listing("6", "مرسيدس مخفية", moderation="pending", views=9999),
    ], search_terms=[{"country_code": "SA", "q": "مرسيدس جي كلاس",
                      "q_lower": "مرسيدس جي كلاس", "count": 50}])


def test_suggest_needs_two_chars():
    db = _suggest_db()
    assert asyncio.run(suggest(db, "م", "SA")) == []
    assert asyncio.run(suggest(db, "", "SA")) == []


def test_suggest_narrows_and_is_country_isolated():
    db = _suggest_db()
    wide = asyncio.run(suggest(db, "مر", "SA", limit=8))
    assert "مرسيدس مصرية" not in wide       # EG never leaks into SA
    assert "مرسيدس مخفية" not in wide       # pending moderation hidden
    narrow = asyncio.run(suggest(db, "مرسيدس C", "SA", limit=8))
    assert narrow == ["مرسيدس C200"]        # typing more narrows
    narrower = asyncio.run(suggest(db, "مرسيدس G6", "SA", limit=8))
    assert narrower == ["مرسيدس G63 AMG"]


def test_suggest_ranking_popularity_and_recency():
    db = _suggest_db()
    out = asyncio.run(suggest(db, "مرس", "SA", limit=8))
    # Most viewed + newest title-prefix match first.
    assert out[0] == "مرسيدس C200"
    assert set(out) >= {"مرسيدس S500", "مرسيدس G63 AMG"}


def test_suggest_dialect_prefix():
    db = FakeDB([listing("eg1", "موتوسيكل للبيع", country="EG",
                         subcategory="motorcycles")])
    out = asyncio.run(suggest(db, "دبا", "EG"))
    assert out == ["موتوسيكل للبيع"]


# ---- similar listings ----

def _car(id_, model="camry", year=2020, brand="toyota", **kw):
    return listing(id_, f"{brand} {model} {year}", subcategory="sedan",
                   custom_fields={"brand": brand, "model": model,
                                  "year": year}, **kw)


def test_similar_tier_ladder():
    base = _car("base", district="الملقا", city="الرياض", region="الرياض")
    assert similar_match_tier(base, _car("a", year=2020)) == 0
    assert similar_match_tier(base, _car("b", year=2021)) == 1
    assert similar_match_tier(base, _car("c", year=2018)) == 2
    assert similar_match_tier(base, _car("d", year=2010)) == 3
    assert similar_match_tier(base, _car("e", model="corolla")) == 4
    other_sub = listing("f", "شيء", subcategory="sedan")
    assert similar_match_tier(base, other_sub) == 5
    other_cat = listing("g", "شيء آخر", subcategory="suv")
    assert similar_match_tier(base, other_cat) == 6


def test_rank_similar_widening_geo_and_exclusions():
    base = _car("base", district="الملقا", city="الرياض", region="الرياض")
    candidates = [
        base,
        _car("exact-far", city="جدة", region="مكة"),
        _car("exact-district", district="الملقا", city="الرياض",
             region="الرياض"),
        _car("exact-city", district="النرجس", city="الرياض", region="الرياض"),
        _car("plus1-district", year=2021, district="الملقا",
             city="الرياض", region="الرياض"),
        _car("plus2", year=2022, city="الرياض", region="الرياض"),
        _car("any-year", year=2010, district="الملقا", city="الرياض",
             region="الرياض"),
        _car("same-make", model="corolla", district="الملقا",
             city="الرياض", region="الرياض"),
        listing("same-sub", "سيارة أخرى", subcategory="sedan",
                district="الملقا", city="الرياض", region="الرياض"),
        _car("eg-twin", country="EG", district="الملقا"),
        _car("banned", district="الملقا", seller_banned=True),
        _car("hidden", district="الملقا"),
        _car("sold", district="الملقا", status="sold"),
    ]
    ranked = rank_similar(base, candidates, limit=20,
                          exclude_ids=["hidden"])
    assert [c["id"] for c in ranked] == [
        "exact-district", "exact-city", "exact-far",   # tier 0, geo order
        "plus1-district", "plus2", "any-year",          # widening years
        "same-make", "same-sub",
    ]


def test_fetch_similar_country_isolated_and_excludes():
    base = _car("base", district="الملقا", city="الرياض", region="الرياض")
    db = FakeDB([
        base,
        _car("near", district="الملقا", city="الرياض", region="الرياض"),
        _car("eg", country="EG"),
        _car("blocked-seller", user_id="bad"),
        _car("hidden-one"),
    ])
    ranked = asyncio.run(fetch_similar(
        db, base, limit=12, exclude_ids=["hidden-one"],
        blocked_user_ids=["bad"]))
    assert [c["id"] for c in ranked] == ["near"]
    # Unknown-market base gets no mixed-country rail.
    alien = dict(base, country_code="XX")
    assert asyncio.run(fetch_similar(db, alien)) == []


def test_nonfinite_or_huge_views_never_crash_suggest_or_similar():
    import time as _time
    from search_engine import _suggest_score
    for bad in (float("inf"), float("-inf"), float("nan"), 10**400, "abc"):
        score = _suggest_score({"title": "car", "views": bad},
                               "car", "car", _time.time())
        assert score >= 100.0  # title-prefix points survive
    normal = _suggest_score({"title": "car", "views": 100},
                            "car", "car", _time.time())
    assert normal > 100.0
    base = listing("base", "toyota camry")
    for bad in (float("inf"), float("nan"), 10**400):
        cand = listing("cand", "toyota camry", views=bad)
        assert [c["id"] for c in rank_similar(base, [cand])] == ["cand"]


def test_malformed_barter_sort_and_limit_never_crash_search():
    from search_engine import build_search_blob, cursor_sort_supported, encode_search_cursor
    for bad in ("swap", ["swap"], 42):
        blob = build_search_blob({"title": "Toyota Camry", "listing_mode": "barter", "barter": bad})
        assert "toyota" in blob and "barter" in blob
    assert cursor_sort_supported([("created_at", "-1")]) is True
    assert encode_search_cursor("junk")
    base = listing("base", "toyota camry")
    cand = listing("cand", "toyota camry")
    for bad_limit in ("12", 1.5, True, None):
        assert [c["id"] for c in rank_similar(base, [cand], limit=bad_limit)] == ["cand"]
    assert rank_similar("junk", [cand]) == []
