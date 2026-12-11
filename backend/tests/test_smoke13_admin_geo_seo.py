"""Smoke round 13 slice C: admin listings/reports/notifications,
geo/*, SEO data endpoints, static-pages.

Focus: auth-adjacent admin views (moderation flags vs secrets),
country isolation (explicit unsupported country never falls back or
widens), state guards on approve/reject, destructive guards,
audit stamps, rate buckets for expensive public SEO data, geo
cache bounds/upstream filtering, blank-push and schedule guards.
"""
import asyncio
import json
import re
import sys
import types
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import server

ADMIN = {"id": "admin-1", "role": "admin", "email": "boss@example.com"}


# ---------------------------------------------------------------- fake db
def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


def _matches(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in val):
                return False
            continue
        if key == "$and":
            if not all(_matches(doc, sub) for sub in val):
                return False
            continue
        actual = _get(doc, key)
        if isinstance(val, dict):
            if "$regex" in val:
                flags = re.IGNORECASE if "i" in val.get("$options", "") else 0
                if isinstance(actual, list):
                    if not any(re.search(val["$regex"], str(x), flags)
                               for x in actual):
                        return False
                elif not re.search(val["$regex"], str(actual or ""), flags):
                    return False
                continue
            if "$elemMatch" in val:
                rx = val["$elemMatch"].get("$regex", "")
                if not any(re.search(rx, str(x)) for x in (actual or [])):
                    return False
                continue
            if "$in" in val and actual not in val["$in"]:
                return False
            if "$nin" in val and actual in val["$nin"]:
                return False
            if "$ne" in val and actual == val["$ne"]:
                return False
            if "$exists" in val and (actual is not None) != bool(val["$exists"]):
                return False
            if "$gte" in val and not (str(actual or "") >= str(val["$gte"])):
                return False
            if "$lte" in val and not (str(actual or "") <= str(val["$lte"])):
                return False
            if "$lt" in val and not (str(actual or "") < str(val["$lt"])):
                return False
            if "$gt" in val and not (str(actual or "") > str(val["$gt"])):
                return False
            continue
        if actual != val:
            return False
    return True


def _project(doc, proj):
    if not proj:
        return dict(doc)
    included = [k for k, v in proj.items() if v == 1]
    if included:
        out = {}
        for k in included:
            val = _get(doc, k)
            if val is not None:
                out[k] = val
        return out
    return {k: v for k, v in doc.items() if proj.get(k) != 0}


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def sort(self, key, direction=1):
        if isinstance(key, list):
            for k, d in reversed(key):
                self.rows.sort(key=lambda r: str(_get(r, k) or ""),
                               reverse=(d == -1))
            return self
        return _Cursor(sorted(self.rows,
                              key=lambda r: str(_get(r, key) or ""),
                              reverse=(direction == -1)))

    def limit(self, n):
        return _Cursor(self.rows[:n])

    def skip(self, n):
        return _Cursor(self.rows[n:])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]

    def __aiter__(self):
        async def gen():
            for r in self.rows:
                yield dict(r)
        return gen()


class _Result:
    def __init__(self, matched=0, modified=0, deleted=0):
        self.matched_count = matched
        self.modified_count = modified
        self.deleted_count = deleted


class _Coll:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]
        self.agg_rows = []

    def find(self, query=None, proj=None):
        return _Cursor([_project(r, proj) for r in self.rows
                        if _matches(r, query)])

    async def find_one(self, query=None, proj=None, sort=None):
        rows = [r for r in self.rows if _matches(r, query)]
        if sort:
            key, direction = sort[0]
            rows.sort(key=lambda r: str(_get(r, key) or ""),
                      reverse=(direction == -1))
        return _project(rows[0], proj) if rows else None

    async def count_documents(self, query=None):
        return sum(1 for r in self.rows if _matches(r, query))

    async def update_one(self, query, update, upsert=False):
        for r in self.rows:
            if _matches(r, query):
                before = dict(r)
                r.update(update.get("$set", {}))
                return _Result(1, 0 if r == before else 1)
        if upsert:
            doc = {k: v for k, v in (query or {}).items()
                   if not isinstance(v, dict)}
            doc.update(update.get("$set", {}))
            self.rows.append(doc)
            return _Result(0, 0)
        return _Result(0, 0)

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return _Result(1, 1)

    async def insert_many(self, docs, ordered=True):
        self.rows.extend(dict(d) for d in docs)
        return _Result(len(docs), len(docs))

    async def delete_one(self, query):
        for i, r in enumerate(self.rows):
            if _matches(r, query):
                del self.rows[i]
                return _Result(1, 1, 1)
        return _Result(0, 0, 0)

    async def delete_many(self, query):
        before = len(self.rows)
        self.rows = [r for r in self.rows if not _matches(r, query)]
        return _Result(0, 0, before - len(self.rows))

    def aggregate(self, pipeline):
        return _Cursor(self.agg_rows)


class _DB:
    def __init__(self):
        for name in ("users", "listings", "reports", "search_terms",
                     "analytics_events", "listing_offers", "admin_logs",
                     "notifications", "scheduled_broadcasts", "settings",
                     "push_tokens", "indexnow_outbox", "category_follows",
                     "support_tickets", "messages", "conversations",
                     "buy_requests", "listing_questions"):
            setattr(self, name, _Coll())


@pytest.fixture()
def fake_db(monkeypatch):
    db = _DB()
    monkeypatch.setattr(server, "db", db)
    return db


def run(coro):
    return asyncio.run(coro)


def raises(status, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == status
    return exc.value


def listing(lid="l1", **kw):
    base = {"id": lid, "slug": f"slug-{lid}", "title": "Car",
            "status": "active", "moderation": "pending",
            "country_code": "EG", "user_id": "seller-1",
            "created_at": "2026-01-01T00:00:00", "images": [],
            "videos": []}
    base.update(kw)
    return base


# ---------------------------------------------------------- admin listings
def test_admin_listing_view_keeps_moderation_strips_secrets():
    row = listing(
        moderation_flags=["banned_word:x"], show_phone=False,
        contact_phone="0100", contact_phone_source="profile",
        reserve_price=999, search_blob="blob", lat=30.12345, lng=31.98765,
        custom_fields={"reserve_price": 5, "contact_whatsapp": "0100",
                       "brand": "Toyota"},
        auction_meta={"reserve_price": 7, "ends": "soon"})
    view = server._admin_listing_view(row)
    # The admin panels render these; the public scrub blanked them.
    assert view["moderation"] == "pending"
    assert view["moderation_flags"] == ["banned_word:x"]
    assert view["show_phone"] is False
    # Secrets / hidden contact never reach the admin read.
    assert "reserve_price" not in view and "search_blob" not in view
    assert "contact_phone" not in view
    assert view["custom_fields"] == {"brand": "Toyota"}
    assert view["auction_meta"] == {"ends": "soon"}
    assert view["lat"] == 30.12 and view["lng"] == 31.99
    # Scrubbing must not mutate the stored row's nested dicts.
    assert row["custom_fields"]["reserve_price"] == 5
    shown = server._admin_listing_view(
        listing(show_phone=True, contact_phone="0100"))
    assert shown["contact_phone"] == "0100"


def test_admin_listings_filter_validation(fake_db):
    raises(422, server.admin_listings(status="bogus"))
    raises(422, server.admin_listings(moderation="bogus"))
    raises(422, server.admin_listings(flag_kind="bogus"))
    raises(422, server.admin_listings(country_code="XX"))
    raises(422, server.admin_listings(q="x" * 201))
    fake_db.listings.rows = [listing("a"), listing("b", country_code="SA")]
    out = run(server.admin_listings(country_code="eg", skip=10 ** 9))
    assert out["total"] == 1 and out["skip"] == 100000


def test_admin_pending_country_scope(fake_db):
    fake_db.listings.rows = [listing("a"),
                             listing("b", country_code="SA"),
                             listing("c", moderation="approved")]
    assert [r["id"] for r in run(server.admin_pending("EG"))] == ["a"]
    raises(422, server.admin_pending("XX"))


def _stub_publish_side_effects(monkeypatch):
    calls = {"refresh": [], "invalidate": 0}
    monkeypatch.setattr(server, "_refresh_listings_discovery",
                        lambda rows, removed=False:
                        calls["refresh"].append((rows, removed)))
    monkeypatch.setattr(server, "_cache_invalidate",
                        lambda: calls.__setitem__(
                            "invalidate", calls["invalidate"] + 1))

    async def _noop(*a, **k):
        return None
    monkeypatch.setattr(server, "_send_user_notification", _noop)
    monkeypatch.setattr(server, "_dispatch_saved_search_alerts_bg", _noop)
    return calls


def test_approve_ended_pending_conflict_and_publish_refresh(
        fake_db, monkeypatch):
    calls = _stub_publish_side_effects(monkeypatch)
    fake_db.listings.rows = [listing("sold1", status="sold")]
    raises(409, server.admin_approve("sold1", ADMIN))
    assert fake_db.listings.rows[0]["moderation"] == "pending"
    fake_db.listings.rows = [listing("ok1")]
    out = run(server.admin_approve("ok1", ADMIN))
    assert out["updated"] == 1
    assert fake_db.listings.rows[0]["moderation"] == "approved"
    assert calls["invalidate"] == 1 and len(calls["refresh"]) == 1
    assert [a["action"] for a in fake_db.admin_logs.rows] == [
        "listing_approve"]


def test_reject_sold_preserves_lifecycle_and_live_reject_refreshes(
        fake_db, monkeypatch):
    calls = _stub_publish_side_effects(monkeypatch)
    fake_db.listings.rows = [listing("sold1", status="sold",
                                     moderation="approved")]
    raises(409, server.admin_reject("sold1", ADMIN))
    assert fake_db.listings.rows[0]["status"] == "sold"
    fake_db.listings.rows = [listing("live1", moderation="approved")]
    out = run(server.admin_reject(
        "live1", ADMIN, server.ListingRejectIn(
            reason_code="misleading_info",
            reason_note="معلومات مضللة في الإعلان")))
    assert out["updated"] == 1
    assert fake_db.listings.rows[0]["status"] == "rejected"
    assert calls["refresh"][0][1] is True  # removed=True
    raises(409, server.admin_reject("live1", ADMIN))


def test_lifecycle_validation(fake_db):
    raises(422, server.admin_listing_lifecycle(status="bogus"))
    raises(422, server.admin_listing_lifecycle(age_days=-1))
    raises(422, server.admin_listing_lifecycle(age_days=99999))


def test_bulk_delete_guards_and_dedupe(fake_db, monkeypatch):
    _stub_publish_side_effects(monkeypatch)
    raises(422, server.admin_bulk_delete_listings(
        {"ids": [str(i) for i in range(501)]}, ADMIN))
    raises(422, server.admin_bulk_delete_listings(
        {"older_than_days": -3, "dry_run": True}, ADMIN))
    raises(422, server.admin_bulk_delete_listings(
        {"older_than_days": 1.5, "dry_run": True}, ADMIN))
    raises(422, server.admin_bulk_delete_listings(
        {"ids": ["a"], "status": "bogus"}, ADMIN))
    fake_db.listings.rows = [listing("a"), listing("b")]
    out = run(server.admin_bulk_delete_listings(
        {"ids": ["a", "a", "b"], "dry_run": True}, ADMIN))
    assert out["matched"] == 2 and sorted(out["ids"]) == ["a", "b"]


def test_delete_listing_unknown_404_and_discovery(fake_db, monkeypatch):
    calls = _stub_publish_side_effects(monkeypatch)
    raises(404, server.admin_delete_listing("nope", ADMIN))
    fake_db.listings.rows = [listing("a")]
    out = run(server.admin_delete_listing("a", ADMIN))
    assert out["deleted"] == 1
    assert calls["refresh"][0][1] is True


# ------------------------------------------------------------- admin reports
def test_admin_reports_projection_country_and_close_stamp(fake_db):
    fake_db.reports.rows = [
        {"id": "r1", "status": "open", "country_code": "EG",
         "reason": "spam", "reporter_id": "u1", "secret_future": "x",
         "created_at": "2026-01-02T00:00:00"},
        {"id": "r2", "status": "open", "country_code": "SA",
         "reason": "spam", "created_at": "2026-01-01T00:00:00"},
    ]
    rows = run(server.admin_reports(country_code="EG"))
    assert [r["id"] for r in rows] == ["r1"]
    assert "secret_future" not in rows[0]
    raises(422, server.admin_reports(country_code="XX"))
    out = run(server.admin_close_report("r1", ADMIN))
    assert out["updated"] == 1
    assert fake_db.reports.rows[0]["closed_by"] == "admin-1"
    assert fake_db.reports.rows[0]["closed_at"]
    again = run(server.admin_close_report("r1", ADMIN))
    assert again == {"updated": 0, "already_closed": True}
    assert len(fake_db.admin_logs.rows) == 1  # no duplicate audit
    raises(404, server.admin_close_report("nope", ADMIN))


def test_report_country_validation_and_scoping(fake_db):
    raises(422, server.admin_search_report(country_code="XX"))
    raises(422, server.admin_keyword_evidence_report(country_code="XX"))
    # Center used to fall back to SA for an unsupported country.
    raises(422, server.admin_reports_center(country_code="XX"))
    raises(422, server.admin_funnel_report(country_code="XX"))
    raises(422, server.admin_listing_quality_report(country_code="XX"))
    fake_db.analytics_events.rows = [
        {"event": "search", "country_code": "EG",
         "created_at": "2999-01-01T00:00:00"},
        {"event": "search", "country_code": "SA",
         "created_at": "2999-01-01T00:00:00"},
    ]
    fake_db.listing_offers.rows = [
        {"country_code": "EG", "created_at": "2999-01-01T00:00:00"},
        {"country_code": "SA", "created_at": "2999-01-01T00:00:00"},
    ]
    out = run(server.admin_funnel_report(days=30, country_code="EG"))
    assert out["country_code"] == "EG"
    assert out["steps"][0]["count"] == 1
    assert out["steps"][-1]["count"] == 1
    # Search-report totals come from the aggregate, not the sample.
    fake_db.search_terms.rows = [
        {"q": "a", "count": 5, "zero_count": 1, "hit_count": 4,
         "country_code": "EG"}]
    fake_db.search_terms.agg_rows = [
        {"_id": None, "total": 999, "zero": 90, "hit": 810,
         "distinct": 777}]
    search = run(server.admin_search_report(country_code="EG"))
    assert search["total_searches"] == 999
    assert search["distinct_terms"] == 777
    assert search["sampled_terms"] == 1
    fake_db.listings.rows = [
        listing("a", moderation="approved"),
        listing("b", moderation="approved", country_code="SA"),
    ]
    quality = run(server.admin_listing_quality_report(country_code="EG"))
    assert quality["active_listings"] == 1
    assert quality["country_code"] == "EG"


# ------------------------------------------------------- admin notifications
def test_deep_url_and_https_url_validators():
    assert server._validate_deep_url("/listing/1") == "/listing/1"
    assert server._validate_deep_url("https://example.com/x") == \
        "https://example.com/x"
    for bad in ("//evil.example", "/\\evil.example", "javascript:alert(1)",
                "https://user:pass@example.com/", "https://exa mple.com",
                "/" + "x" * 600, "http://example.com"):
        with pytest.raises(HTTPException):
            server._validate_deep_url(bad)
    assert server._validate_https_url("") is None
    with pytest.raises(HTTPException):
        server._validate_https_url("https://example.com/a b")
    with pytest.raises(HTTPException):
        server._validate_https_url("https://user@example.com/a.png")


def test_broadcast_blank_and_admin_scoped_idempotency(fake_db, monkeypatch):
    async def _push(*a, **k):
        return {}
    monkeypatch.setattr(server, "_send_push", _push)
    fake_db.users.rows = [{"id": "u1", "country_code": "EG",
                           "banned": False}]
    blank = server.BroadcastIn(title="  ", body="hello world",
                               target="country", country_code="EG")
    raises(422, server.broadcast_notification(blank, ADMIN))
    # Another admin's identical key must not drop this send.
    fake_db.notifications.rows = [
        {"id": "n0", "user_id": "u1",
         "dedupe_key": "broadcast:other-admin:key1:u1"}]
    body = server.BroadcastIn(title="Hi there", body="hello world",
                              target="country", country_code="EG",
                              idempotency_key="key1")
    out = run(server.broadcast_notification(body, ADMIN))
    assert out["sent"] == 1
    again = run(server.broadcast_notification(body, ADMIN))
    assert again["duplicate"] is True and again["sent"] == 0


def test_schedule_naive_far_future_blank_and_list(fake_db):
    future = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    naive = server.ScheduleBroadcastIn(
        title="Hi there", body="hello world",
        send_at="2999-01-01T00:00:00")
    exc = raises(400, server.create_scheduled_broadcast(naive, ADMIN))
    assert "timezone" in str(exc.detail)
    far = server.ScheduleBroadcastIn(
        title="Hi there", body="hello world",
        send_at=(datetime.now(timezone.utc)
                 + timedelta(days=400)).isoformat())
    raises(400, server.create_scheduled_broadcast(far, ADMIN))
    blank = server.ScheduleBroadcastIn(
        title="  ", body="hello world", send_at=future)
    raises(422, server.create_scheduled_broadcast(blank, ADMIN))
    ok = server.ScheduleBroadcastIn(
        title="  Hi there ", body=" hello world ", send_at=future,
        target="country", country_code="EG")
    doc = run(server.create_scheduled_broadcast(ok, ADMIN))
    assert doc["title"] == "Hi there" and doc["body"] == "hello world"
    assert doc["send_at"].endswith("+00:00")
    raises(422, server.list_scheduled_broadcasts(status="bogus"))
    fake_db.scheduled_broadcasts.rows[0]["secret_future"] = "x"
    rows = run(server.list_scheduled_broadcasts())
    assert len(rows) == 1 and "secret_future" not in rows[0]


def test_notification_test_sanitizes_push_error_and_audits(
        fake_db, monkeypatch):
    async def _boom(*a, **k):
        raise RuntimeError("provider endpoint with credential detail")
    monkeypatch.setattr(server, "_send_push", _boom)
    out = run(server.admin_notification_test(ADMIN))
    assert out["push"] == {"error": "push_failed"}
    assert [a["action"] for a in fake_db.admin_logs.rows] == [
        "notification_test"]


def test_ai_suggest_sanitizes_model_output(fake_db, monkeypatch):
    monkeypatch.setattr(server, "EMERGENT_LLM_KEY", "test-key")
    payload = json.dumps([
        {"title": "T" * 100, "body": "B" * 200, "evil": "x"},
        {"title": "", "body": "no title"},
        "not-a-dict",
        {"title": "Second", "body": "Body"},
    ])

    class _Chat:
        def __init__(self, **kw):
            pass

        def with_model(self, *a):
            return self

        async def send_message(self, msg):
            return payload

    fake_module = types.ModuleType("llm_shim")
    fake_module.LlmChat = _Chat
    fake_module.UserMessage = lambda text: text
    monkeypatch.setitem(sys.modules, "llm_shim", fake_module)
    out = run(server.ai_suggest_notifications())
    assert out["suggestions"] == [
        {"title": "T" * 60, "body": "B" * 120},
        {"title": "Second", "body": "Body"},
    ]


def test_admin_seo_allowlist_caps_and_blank(fake_db):
    fake_db.settings.rows = [{"_key": "seo", "value": {
        "site_title": "Stored", "injected_key": "leak",
        "site_description": 123}}]
    out = run(server.admin_seo_get())
    assert out["site_title"] == "Stored"
    assert "injected_key" not in out
    assert isinstance(out["site_description"], str)
    raises(422, server.admin_seo_save(
        server.SEOIn(site_title="   "), ADMIN))
    with pytest.raises(Exception):
        server.SEOIn(site_title="x" * 201)
    run(server.admin_seo_save(server.SEOIn(site_title=" New "), ADMIN))
    stored = fake_db.settings.rows[0]["value"]
    assert stored["site_title"] == "New"
    assert "injected_key" not in stored


# --------------------------------------------------------------------- geo
def test_geo_cache_bounded_and_lang_patterns():
    server._GEO_CACHE.clear()
    for i in range(server._GEO_CACHE_MAX + 25):
        server._geo_cache_put(f"k{i}", [])
    assert len(server._GEO_CACHE) == server._GEO_CACHE_MAX
    assert "k0" not in server._GEO_CACHE
    server._GEO_CACHE.clear()
    import inspect
    for fn in (server.geo_reverse, server.geo_search,
               server.geo_districts, server.geo_cities):
        default = inspect.signature(fn).parameters["lang"].default
        patterns = [getattr(m, "pattern", None)
                    for m in default.metadata]
        assert "^(ar|en)$" in patterns


class _FakeResponse:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        return self._payload

    def raise_for_status(self):
        return None


def _fake_httpx(monkeypatch, payload, calls):
    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, params=None, headers=None):
            calls.append((url, params))
            if isinstance(payload, Exception):
                raise payload
            return _FakeResponse(payload)

        async def post(self, url, data=None, headers=None):
            calls.append((url, data))
            if isinstance(payload, Exception):
                raise payload
            return _FakeResponse(payload)
    monkeypatch.setattr(server.httpx, "AsyncClient", _Client)


def test_geo_search_whitespace_filter_dedupe_and_bad_coords(monkeypatch):
    server._GEO_CACHE.clear()
    calls = []
    _fake_httpx(monkeypatch, [], calls)
    assert run(server.geo_search(q="   ", country="EG")) == []
    assert calls == []  # no upstream burn
    payload = [
        {"address": {"city": "Same", "state": "A", "country_code": "eg"},
         "lat": "30.0", "lon": "31.0", "display_name": "Same, EG"},
        {"address": {"city": "Same", "state": "B", "country_code": "sa"},
         "lat": "24.0", "lon": "46.0", "display_name": "Same, SA"},
        {"address": {"city": "Foreign", "country_code": "fr"},
         "lat": "48.0", "lon": "2.0", "display_name": "Foreign"},
        {"address": {"city": "Broken", "country_code": "eg"},
         "lat": "not-a-float", "lon": "31.0", "display_name": "Broken"},
    ]
    _fake_httpx(monkeypatch, payload, calls)
    out = run(server.geo_search(q="Same", country=""))
    # Same name in two markets both survive; foreign + malformed drop.
    assert [(r["name"], r["country"]) for r in out] == [
        ("Same", "EG"), ("Same", "SA")]
    server._GEO_CACHE.clear()
    out = run(server.geo_search(q="Same", country="EG"))
    assert [r["country"] for r in out] == ["EG"]
    server._GEO_CACHE.clear()


def test_geo_districts_validation_before_upstream(monkeypatch):
    server._GEO_CACHE.clear()
    calls = []
    _fake_httpx(monkeypatch, [], calls)
    assert run(server.geo_districts(city="Cairo", country="FR")) == []
    assert run(server.geo_districts(city="   ", country="EG")) == []
    assert calls == []


def test_geo_detect_failure_not_cached(monkeypatch):
    server._GEO_CACHE.clear()
    calls = []
    _fake_httpx(monkeypatch, RuntimeError("upstream down"), calls)
    monkeypatch.setattr(server, "_client_ip", lambda req: "8.8.8.8")
    out = run(server.geo_detect_country(object()))
    assert out["reason"] == "lookup_failed"
    assert server._GEO_CACHE == {}


# ------------------------------------------------------------- seo + static
def test_seo_rate_buckets():
    assert server._rl_kind("/api/seo/landing") == "seo_data"
    assert server._rl_kind("/api/seo/answer") == "seo_data"
    assert server._rl_kind("/api/seo/market-report") == "seo_data"
    assert server._rl_kind("/api/seo/listing/abc") == "seo_data"
    assert server._rl_kind("/api/seo/guides") == "meta"
    assert server._rl_kind("/api/seo/compare") == "meta"
    assert server._rl_kind("/api/static-pages/terms") == "meta"
    assert server._rl_kind("/api/seo/indexnow/key") == "internal"
    assert server._rl_kind("/api/admin/seo/deal-post/x") == "admin"
    assert server._rl_kind("/api/admin/notifications/ai-suggest") == "ai"
    assert server._rl_kind("/api/geo/search") == "geo"


def test_seo_data_param_guards(fake_db):
    req = types.SimpleNamespace(
        query_params={}, headers={}, cookies={})
    resp = run(server.seo_market_report_data(
        req, type="model-country", city_id="eg-cairo",
        category="cars", brand="toyota", model="camry"))
    assert resp.status_code == 404
    resp = run(server.seo_landing_data(
        req, type="city", city_id="x" * 201))
    assert resp.status_code == 404
    resp = run(server.seo_answer_data(
        kind="cheapest", city_id="x" * 201, category="cars"))
    assert resp.status_code == 404
    resp = run(server.seo_guide_data(slug="x" * 201))
    assert resp.status_code == 404


def test_seo_listing_404_headers_and_static_pages(fake_db):
    req = types.SimpleNamespace(headers={})
    resp = run(server.seo_listing_html("x" * 201, req))
    assert resp.status_code == 404
    assert resp.headers["cache-control"] == "no-store"
    assert resp.headers["x-robots-tag"] == "noindex"
    resp = run(server.seo_listing_html("missing-id", req))
    assert resp.status_code == 404
    slug = next(iter(server.STATIC_PAGES))
    ar = run(server.get_static_page(slug, lang="enx"))
    assert json.loads(ar.body)["lang"] == "ar"
    en = run(server.get_static_page(slug, lang="en-US"))
    assert json.loads(en.body)["lang"] == "en"
    assert en.headers["cache-control"] == "public, max-age=3600"
    raises(404, server.get_static_page("no-such-page"))


def test_indexnow_resubmit_hourly_guard(fake_db):
    fake_db.indexnow_outbox.rows = [
        {"id": "evt1", "trigger": "admin_resubmit",
         "created_at": "2999-01-01T00:00:00"}]
    resp = run(server.seo_resubmit_all_listings(ADMIN))
    assert resp.status_code == 429
    assert resp.headers["retry-after"] == "3600"
