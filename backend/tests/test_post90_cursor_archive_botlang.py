"""POST90 audit 2أ-7/8/10: search+jobs cursor pagination with
approximate counts, expired-listing archive job, bot HTML languages
ur/hi/bn/fr. Fake Mongo only — no services."""
import asyncio
import copy
import re
from datetime import datetime, timezone

import pytest

import job_applications as jobs
import listing_archive as archive
import seo_s5
import seo_surfaces as seo
from search_engine import (
    APPROX_COUNT_CAP,
    apply_search_index,
    decode_search_cursor,
    public_listing_filter_for_country,
    search_listings,
    search_listings_page,
)

run = asyncio.run
NEWEST = [("is_boosted", -1), ("created_at", -1), ("id", -1)]


# ---- minimal Mongo matcher (operators these modules emit) ----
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
            elif op == "$lte":
                if not exists or not value <= arg:
                    return False
            elif op == "$regex":
                if not exists or not re.search(
                        arg, str(value),
                        re.I if cond.get("$options") else 0):
                    return False
            elif op == "$options":
                continue
            elif op == "$not":
                pattern = getattr(arg, "pattern", None)
                if pattern is not None and exists and re.search(
                        pattern, str(value), re.I):
                    return False
            else:  # pragma: no cover
                raise AssertionError(f"unsupported operator {op}")
        return True
    if isinstance(value, list):
        return cond in value
    if cond is None:
        return not exists or value is None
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


class _Result:
    def __init__(self, deleted=0, matched=0, modified=0):
        self.deleted_count = deleted
        self.matched_count = matched
        self.modified_count = modified


class FakeCursor:
    def __init__(self, docs):
        self._docs = docs
        self.skipped = 0

    def sort(self, spec, direction=None):
        pairs = [(spec, direction)] if isinstance(spec, str) else list(spec)
        for key, dirn in reversed(pairs):
            self._docs.sort(
                key=lambda d: (_get(d, key)[0] is not None,
                               _get(d, key)[0]),
                reverse=(dirn or 1) < 0)
        return self

    def skip(self, n):
        self.skipped = n
        self._docs = self._docs[n:]
        return self

    def limit(self, n):
        self._docs = self._docs[:n]
        return self

    async def to_list(self, length=None):
        return copy.deepcopy(self._docs[:length] if length else self._docs)


class FakeCollection:
    def __init__(self, docs=()):
        self.docs = [copy.deepcopy(d) for d in docs]
        self.count_limits = []
        self.skip_calls = 0

    def find(self, query=None, projection=None):
        rows = [copy.deepcopy(d) for d in self.docs
                if _matches(d, query or {})]
        if projection:
            include = {k for k, v in projection.items() if v and k != "_id"}
            exclude = {k for k, v in projection.items() if not v}
            rows = [
                ({k: r[k] for k in include if k in r} if include else
                 {k: v for k, v in r.items() if k not in exclude})
                for r in rows]
        cursor = FakeCursor(rows)
        orig_skip = cursor.skip

        def skip(n, _orig=orig_skip):
            self.skip_calls += 1
            return _orig(n)
        cursor.skip = skip
        return cursor

    async def find_one(self, query, projection=None):
        rows = await self.find(query, projection).to_list(length=1)
        return rows[0] if rows else None

    async def count_documents(self, query, limit=None):
        self.count_limits.append(limit)
        total = sum(1 for d in self.docs if _matches(d, query))
        return min(total, limit) if limit else total

    async def insert_one(self, doc):
        if any(d.get("id") == doc.get("id") for d in self.docs):
            raise Exception("duplicate id")
        self.docs.append(copy.deepcopy(doc))
        return _Result()

    async def replace_one(self, query, doc, upsert=False):
        for i, row in enumerate(self.docs):
            if _matches(row, query):
                self.docs[i] = copy.deepcopy(doc)
                return _Result(matched=1, modified=1)
        if upsert:
            self.docs.append(copy.deepcopy(doc))
        return _Result()

    async def delete_one(self, query):
        for i, row in enumerate(self.docs):
            if _matches(row, query):
                del self.docs[i]
                return _Result(deleted=1)
        return _Result()


class FakeDB:
    def __init__(self, listings=(), applications=(), users=()):
        self.listings = FakeCollection(listings)
        self.listings_archive = FakeCollection()
        self.job_applications = FakeCollection(applications)
        self.users = FakeCollection(users)
        self.blocks = FakeCollection()
        self.search_terms = FakeCollection()


def _listing(id_, created, boosted=False, title="مرسيدس للبيع"):
    doc = {"id": id_, "title": title, "country_code": "SA",
           "status": "active", "moderation": "approved",
           "category": "cars", "created_at": created,
           "is_boosted": boosted, "views": 0}
    return apply_search_index(doc)


def _search_db(n=7):
    docs = [_listing(f"l{i}", f"2026-12-{10 + i:02d}T00:00:00+00:00")
            for i in range(n)]
    docs.append(_listing("boost", "2026-12-01T00:00:00+00:00",
                         boosted=True))
    return FakeDB(docs)


# ---- 2أ-7 search cursor + approximate count ----
def test_search_cursor_pages_without_skip_or_count():
    db = _search_db()
    base = public_listing_filter_for_country("SA")
    page1 = run(search_listings_page(db, "مرسيدس", base, NEWEST, limit=3))
    assert [i["id"] for i in page1["items"]] == ["boost", "l6", "l5"]
    assert page1["total"] == 8 and page1["total_approx"] is False
    assert page1["next_cursor"]
    counts_before = len(db.listings.count_limits)
    page2 = run(search_listings_page(
        db, "مرسيدس", base, NEWEST, limit=3,
        cursor=page1["next_cursor"]))
    assert [i["id"] for i in page2["items"]] == ["l4", "l3", "l2"]
    assert page2["total"] is None  # cursor mode skips the count
    assert len(db.listings.count_limits) == counts_before
    page3 = run(search_listings_page(
        db, "مرسيدس", base, NEWEST, limit=3,
        cursor=page2["next_cursor"]))
    assert [i["id"] for i in page3["items"]] == ["l1", "l0"]
    assert page3["next_cursor"] is None
    assert db.listings.skip_calls == 0


def test_search_cursor_ties_and_oldest():
    docs = [_listing(f"t{i}", "2026-12-10T00:00:00+00:00")
            for i in range(5)]
    db = FakeDB(docs)
    base = public_listing_filter_for_country("SA")
    seen, cursor = [], None
    for _ in range(4):
        page = run(search_listings_page(db, "مرسيدس", base, NEWEST,
                                        limit=2, cursor=cursor))
        seen += [i["id"] for i in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert seen == ["t4", "t3", "t2", "t1", "t0"]  # no skip/repeat
    oldest = [("is_boosted", -1), ("created_at", 1), ("id", 1)]
    page = run(search_listings_page(db, "مرسيدس", base, oldest, limit=2))
    page2 = run(search_listings_page(db, "مرسيدس", base, oldest, limit=2,
                                     cursor=page["next_cursor"]))
    assert [i["id"] for i in page["items"] + page2["items"]] == [
        "t0", "t1", "t2", "t3"]


def test_search_approx_count_capped_and_pushed_to_mongo():
    db = _search_db(APPROX_COUNT_CAP + 50)
    page = run(search_listings_page(
        db, "مرسيدس", public_listing_filter_for_country("SA"), NEWEST,
        limit=5))
    assert page["total"] == APPROX_COUNT_CAP
    assert page["total_approx"] is True
    assert APPROX_COUNT_CAP + 1 in db.listings.count_limits


def test_search_invalid_cursor_and_unsupported_sort():
    db = _search_db()
    base = public_listing_filter_for_country("SA")
    with pytest.raises(ValueError):
        run(search_listings_page(db, "مرسيدس", base, NEWEST,
                                 cursor="!!!not-a-cursor!!!"))
    page = run(search_listings_page(
        db, "مرسيدس", base, [("is_boosted", -1), ("price", 1)], limit=3))
    assert page["next_cursor"] is None  # price sort: offset only
    with pytest.raises(ValueError):
        run(search_listings_page(
            db, "مرسيدس", base, [("price", 1)],
            cursor=page["items"][0]["id"] and
            __import__("search_engine").encode_search_cursor(
                page["items"][0])))


def test_search_legacy_cursor_and_legacy_source_chain():
    legacy = {"id": "old1", "title": "مرسيدس قديمة", "country_code": "SA",
              "status": "active", "moderation": "approved",
              "search_blob": "مرسيدس قديمه",
              "created_at": "2026-01-02T00:00:00+00:00"}
    legacy2 = {**legacy, "id": "old2",
               "created_at": "2026-01-01T00:00:00+00:00"}
    db = FakeDB([legacy, legacy2])
    base = public_listing_filter_for_country("SA")
    page = run(search_listings_page(db, "مرسيدس", base, NEWEST, limit=1))
    assert [i["id"] for i in page["items"]] == ["old1"]
    assert decode_search_cursor(page["next_cursor"])[3] == "legacy"
    page2 = run(search_listings_page(db, "مرسيدس", base, NEWEST, limit=1,
                                     cursor=page["next_cursor"]))
    assert [i["id"] for i in page2["items"]] == ["old2"]
    # plain-ISO legacy feed cursor still pages
    page3 = run(search_listings_page(
        db, "مرسيدس", base, NEWEST, limit=5,
        cursor="2026-01-02T00:00:00+00:00"))
    assert [i["id"] for i in page3["items"]] == ["old2"]


def test_search_offset_compat_unchanged_shape():
    db = _search_db()
    items, total, fuzzy = run(search_listings(
        db, "مرسيدس", public_listing_filter_for_country("SA"), NEWEST,
        limit=3, skip=3))
    assert total == 8 and fuzzy is False and len(items) == 3


# ---- 2أ-7 jobs cursor ----
def _apps_db():
    apps = [{"id": f"a{i}", "listing_id": "job1", "applicant_id": "u1",
             "owner_id": "emp1", "country_code": "SA",
             "status": "submitted",
             "created_at": "2026-12-10T00:00:00+00:00"}
            for i in range(5)]
    return FakeDB(applications=apps,
                  listings=[{"id": "job1", "title": "وظيفة",
                             "country_code": "SA", "user_id": "emp1"}])


def test_jobs_cursor_opt_in_and_legacy_list():
    db = _apps_db()
    user = {"id": "u1", "country_code": "SA"}
    legacy = run(jobs.my_applications(db, user, limit=2, offset=0))
    assert isinstance(legacy, list) and len(legacy) == 2
    seen, cursor = [], ""
    for _ in range(4):
        page = run(jobs.my_applications(db, user, limit=2,
                                        cursor=cursor))
        assert isinstance(page, dict)
        seen += [r["id"] for r in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert seen == ["a4", "a3", "a2", "a1", "a0"]
    with pytest.raises(Exception):
        run(jobs.my_applications(db, user, cursor="garbage!!"))


# ---- 2أ-8 archive ----
NOW = datetime(2026, 12, 12, tzinfo=timezone.utc)


def _expired(id_, expires, **kw):
    doc = {"id": id_, "user_id": "u1", "country_code": "SA",
           "status": "expired", "title": "إعلان منتهٍ",
           "created_at": "2026-01-01T00:00:00+00:00",
           "expires_at": expires, "ended_at": expires}
    doc.update(kw)
    return doc


def test_archive_moves_only_past_grace_expired():
    db = FakeDB([
        _expired("old", "2026-08-01T00:00:00+00:00"),
        _expired("recent", "2026-12-01T00:00:00+00:00"),
        _expired("sold1", "2026-01-01T00:00:00+00:00", status="sold"),
        _expired("active1", "2026-01-01T00:00:00+00:00",
                 status="active"),
        # reconfirm-expired: ended long ago, expires_at still future
        _expired("reconf", "2027-06-01T00:00:00+00:00",
                 ended_at="2026-08-01T00:00:00+00:00"),
    ])
    dry = run(archive.archive_expired_listings(db, now=NOW, dry_run=True))
    assert dry["scanned"] == 2 and len(db.listings.docs) == 5
    counts = run(archive.archive_expired_listings(db, now=NOW))
    assert counts["archived"] == 2 and counts["skipped_race"] == 0
    assert {d["id"] for d in db.listings.docs} == {
        "recent", "sold1", "active1"}
    assert {d["id"] for d in db.listings_archive.docs} == {"old", "reconf"}
    again = run(archive.archive_expired_listings(db, now=NOW))
    assert again["scanned"] == 0  # idempotent


def test_archive_renew_race_rolls_back_copy():
    db = FakeDB([_expired("race", "2026-08-01T00:00:00+00:00")])
    orig_replace = db.listings_archive.replace_one

    async def renew_during_copy(query, doc, upsert=False):
        result = await orig_replace(query, doc, upsert=upsert)
        db.listings.docs[0]["status"] = "active"
        db.listings.docs[0]["expires_at"] = "2027-01-01T00:00:00+00:00"
        return result
    db.listings_archive.replace_one = renew_during_copy
    counts = run(archive.archive_expired_listings(db, now=NOW))
    assert counts["archived"] == 0 and counts["skipped_race"] == 1
    assert db.listings.docs[0]["status"] == "active"
    assert db.listings_archive.docs == []


def test_archive_restore_owner_only_and_owner_list():
    db = FakeDB([_expired("old", "2026-08-01T00:00:00+00:00")])
    run(archive.archive_expired_listings(db, now=NOW))
    owned = run(archive.archived_listings_for_owner(db, "u1", "SA"))
    assert [r["id"] for r in owned] == ["old"]
    assert owned[0]["archived"] is True
    assert run(archive.archived_listings_for_owner(db, "u1", "EG")) == []
    with pytest.raises(PermissionError):
        run(archive.restore_archived_listing(db, "old", user_id="other"))
    restored = run(archive.restore_archived_listing(db, "old",
                                                    user_id="u1"))
    assert restored["status"] == "expired"
    assert "archived_at" not in restored
    assert [d["id"] for d in db.listings.docs] == ["old"]
    assert db.listings_archive.docs == []
    assert run(archive.restore_archived_listing(db, "missing")) is None


def test_archive_worker_handler_and_bulk_lane():
    import scale_foundation
    import scale_worker
    assert scale_foundation.classify_lane(
        "archive_expired_listings") == "bulk"

    class _Server:
        db = FakeDB([_expired("old", "2026-08-01T00:00:00+00:00")])
    handlers = scale_worker.build_handlers(_Server)
    assert "archive_expired_listings" in handlers
    run(handlers["archive_expired_listings"]({"grace_days": 90}))
    assert _Server.db.listings.docs == []
    assert len(_Server.db.listings_archive.docs) == 1


def test_archive_huge_or_nonfinite_bounds_never_crash():
    # int(inf) / timedelta(days=10**400) raised uncaught
    # OverflowError, killing the sweep / owner list.
    assert archive.grace_days(
        {"LISTING_ARCHIVE_GRACE_DAYS": float("inf")}) == 90
    assert archive.grace_days(
        {"LISTING_ARCHIVE_GRACE_DAYS": "30"}) == 30
    db = FakeDB([_expired("old", "2026-08-01T00:00:00+00:00")])
    counts = run(archive.archive_expired_listings(
        db, now=NOW, days=10 ** 400, batch=float("inf"),
        dry_run=True))
    assert counts["grace_days"] == 3650 and counts["scanned"] == 0
    counts = run(archive.archive_expired_listings(
        db, now=NOW, days=float("nan"), dry_run=True))
    assert counts["grace_days"] == 90 and counts["scanned"] == 1
    assert run(archive.archived_listings_for_owner(
        db, "u1", "SA", limit=float("inf"))) == []


# ---- 2أ-10 bot HTML languages ----
def test_compare_all_six_languages_hreflang():
    for lang in seo_s5.COMPARE_LANGUAGES:
        data = seo_s5.comparison_payload(lang)
        assert data["lang"] == lang and len(data["rows"]) == 11
        assert all(r["feature"] for r in data["rows"])
        html_doc = seo_s5.comparison_html("https://example.test", lang)
        assert f'<html lang="{lang}"' in html_doc
        for code in seo_s5.COMPARE_LANGUAGES:
            assert f'hreflang="{code}"' in html_doc
        assert 'hreflang="x-default"' in html_doc
        md = seo_s5.comparison_markdown("https://example.test", lang)
        assert f"language: {lang}" in md
    assert seo_s5.comparison_payload("xx")["lang"] == "ar"
    assert 'dir="rtl"' in seo_s5.comparison_html("https://x.test", "ur")
    assert 'dir="ltr"' in seo_s5.comparison_html("https://x.test", "fr")


def test_landing_city_gone_chrome_languages_no_doorway_hreflang():
    for lang in seo.BOT_LANGUAGES:
        t = seo.bot_strings(lang)
        html_doc = seo.landing_seo_html(
            "https://example.test", page_type="city",
            heading="إعلانات الرياض", canonical_path="/city/riyadh",
            country="SA", count=3,
            listings=[{"id": "1", "title": "سيارة", "price": 10,
                       "currency": "SAR"}],
            listing_url_of=lambda row: "https://example.test/listing/1",
            lang=lang)
        assert f'<html lang="{lang}" dir="{seo.bot_dir(lang)}">' in html_doc
        assert t["latest"] in html_doc and t["brand"] in html_doc
        # canonical + hreflang stay on the Arabic document
        assert 'rel="canonical" href="https://example.test/city/riyadh"' \
            in html_doc
        assert f'hreflang="{lang}"' not in html_doc or lang == "ar"
        city = seo.city_seo_html(
            "https://example.test",
            {"id": "riyadh", "name_ar": "الرياض", "name_en": "Riyadh",
             "country_code": "SA"},
            3, [], lambda row: "", lang=lang)
        assert f'<html lang="{lang}"' in city
        gone = seo.listing_gone_html(
            "https://example.test", {"title": "x", "status": "sold"}, [],
            lambda row: "", lang=lang)
        assert f'<html lang="{lang}"' in gone
        assert t["ended_sold"].replace("'", "&#x27;") in gone
    assert seo.bot_lang("xx") == "ar"
    md = seo.landing_agent_markdown(
        "https://example.test", heading="إعلانات الرياض",
        canonical_path="/city/riyadh", count=3, listings=[],
        listing_url_of=lambda row: "", lang="fr")
    assert "language: fr" in md
    assert seo.bot_strings("fr")["count_line"].format(count=3) in md
