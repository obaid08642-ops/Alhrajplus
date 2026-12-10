"""Phase 4 closure re-review regressions.

Reserve price secrecy on every public listing surface: the closure audit
found cf.reserve_price leaking via GET /listings?fields=full (all three
return paths), GET /favorites and GET /search/saved/{sid}/run, which
returned full documents without _strip_auction_secrets.
"""
import asyncio
import copy

import server


def _auction_doc():
    return {
        "id": "a1", "title": "سيارة", "price": 1000, "country_code": "SA",
        "status": "active", "user_id": "seller1", "category": "cars",
        "custom_fields": {"is_auction": True, "starting_bid": 1000,
                          "reserve_price": 7777, "buy_now_price": 9000},
        "auction_meta": {"reserve_price": 7777},
    }


def test_strip_removes_reserve_from_cf_and_meta():
    doc = _auction_doc()
    out = server._strip_auction_secrets(doc)
    assert "reserve_price" not in out["custom_fields"]
    assert "reserve_price" not in out["auction_meta"]
    assert out["custom_fields"]["buy_now_price"] == 9000


def test_attach_auction_state_strips_stale_reserve_on_non_auction():
    doc = {"id": "x1", "category": "cars", "status": "active",
           "custom_fields": {"reserve_price": 555}}
    out = asyncio.run(server._attach_auction_state(copy.deepcopy(doc)))
    assert "reserve_price" not in out["custom_fields"]


def test_public_listing_surfaces_strip_reserve_in_source():
    """Guard: every full-document public return path strips secrets.

    Source-level guard (fake-db cannot cheaply drive list_listings'
    cache/ETag path); fails if a future edit drops a strip call.
    """
    import inspect
    for fn in (server.list_listings, server.list_favorites,
               server.run_saved_search):
        src = inspect.getsource(fn)
        assert "_strip_auction_secrets" in src, fn.__name__
    # list_listings has three return paths (search/nearest/paged)
    assert inspect.getsource(server.list_listings).count(
        "_strip_auction_secrets") >= 3


def test_price_text_ar_jobs_services_honest():
    from seo_surfaces import price_text_ar
    job = {"category": "jobs", "price": 99999, "currency": "ر.س",
           "custom_fields": {"salary_min": 5000, "salary_max": 7000,
                             "salary_period": "monthly"}}
    assert price_text_ar(job) == "5,000 – 7,000 ر.س شهرياً"
    seeker = {"category": "jobs", "custom_fields": {"expected_salary": 4000}}
    assert price_text_ar(seeker) == "4,000 ر.س"
    assert price_text_ar({"category": "jobs", "custom_fields": {}}) == \
        "يُحدد بعد المقابلة"
    svc = {"category": "services", "price": None, "currency": "ر.س",
           "custom_fields": {"rate": 150, "pricing_type": "hourly"}}
    assert price_text_ar(svc) == "يبدأ من 150 ر.س بالساعة"
    assert price_text_ar({"category": "services", "custom_fields": {}}) == \
        "حسب الطلب"


# ============================================================ D5/D6/D7/D8/D2
"""Phase 4 closure backend slice: human-404 hubs (D5), hub projection
(D6), site-controls enforcement (D7), employer country isolation (D8),
location-share coordinate scrub (D2), analytics allowlist."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import job_applications as jobs
from site_controls import moderation_needs_review

NOW = datetime.now(timezone.utc)
HUMAN_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
            "AppleWebKit/605.1.15 Safari/604.1")
BOT_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"


class _Req:
    def __init__(self, headers=None, query_params=None):
        self.headers = headers or {}
        self.query_params = query_params or {}
        self.cookies = {}

        class _Url:
            query = ""
        self.url = _Url()


def _shell(monkeypatch, html='<div id="root">SPA-SHELL</div>'):
    async def fake_shell():
        return html
    monkeypatch.setattr(server, "_frontend_shell_for_listing", fake_shell)


# ---- D5: empty hub — humans get the SPA, bots keep 404/noindex ----------
def test_d5_empty_category_hub_human_shell_bot_404(monkeypatch):
    async def no_inventory(category_key, limit=20, country_code=None):
        return 0, []

    async def no_links(category_key, country_code, limit=12):
        return []
    monkeypatch.setattr(server, "_category_public_inventory", no_inventory)
    monkeypatch.setattr(server, "_hub_city_links", no_links)
    _shell(monkeypatch)

    human = asyncio.run(server.primary_category_page(
        "cars", _Req({"user-agent": HUMAN_UA})))
    assert human.status_code == 200
    assert b"SPA-SHELL" in human.body

    bot = asyncio.run(server.primary_category_page(
        "cars", _Req({"user-agent": BOT_UA})))
    assert bot.status_code == 404
    assert bot.headers.get("x-robots-tag") == "noindex"

    agent = asyncio.run(server.primary_category_page(
        "cars", _Req({"user-agent": HUMAN_UA, "accept": "text/markdown"})))
    assert agent.status_code == 404
    assert agent.headers.get("x-robots-tag") == "noindex"


def test_d5_empty_city_hub_human_shell_bot_404(monkeypatch):
    async def fake_node(slug):
        return {"id": "sa-riyadh", "name_ar": "الرياض", "level": "adm2",
                "country_code": "SA"}

    async def no_inventory(node, category_key=None, limit=20):
        return 0, []
    monkeypatch.setattr(server, "_city_node", fake_node)
    monkeypatch.setattr(server, "_city_public_inventory", no_inventory)
    _shell(monkeypatch)

    human = asyncio.run(server.primary_city_page(
        "sa-riyadh", _Req({"user-agent": HUMAN_UA})))
    assert human.status_code == 200 and b"SPA-SHELL" in human.body

    bot = asyncio.run(server.primary_city_page(
        "sa-riyadh", _Req({"user-agent": BOT_UA})))
    assert bot.status_code == 404
    assert bot.headers.get("x-robots-tag") == "noindex"


def test_d5_empty_hub_shell_unavailable_keeps_404(monkeypatch):
    async def no_inventory(category_key, limit=20, country_code=None):
        return 0, []

    async def no_links(category_key, country_code, limit=12):
        return []
    monkeypatch.setattr(server, "_category_public_inventory", no_inventory)
    monkeypatch.setattr(server, "_hub_city_links", no_links)
    _shell(monkeypatch, html=None)
    human = asyncio.run(server.primary_category_page(
        "cars", _Req({"user-agent": HUMAN_UA})))
    assert human.status_code == 404


# ---- D6: hub projection carries price-rendering fields ------------------
def test_d6_hub_projection_includes_price_fields():
    import inspect
    src = inspect.getsource(server._category_public_inventory)
    for field in ('"custom_fields": 1', '"currency_code": 1',
                  '"category": 1'):
        assert field in src, field
    src_city = inspect.getsource(server._city_public_inventory)
    assert '"category": 1' in src_city


def test_d6_free_and_job_listings_render_honest_price_in_hub_html():
    category = {"key": "cars", "name_ar": "سيارات"}
    free = {"id": "f1", "slug": "free-1", "title": "أريكة مجانية",
            "price": 0, "currency": "ر.س", "currency_code": "SAR",
            "category": "furniture", "city": "الرياض",
            "custom_fields": {"price_mode": "free"}}
    html = server._category_seo_html(category, 1, [free], "SA")
    assert "مجاني" in html
    job = {"id": "j1", "slug": "job-1", "title": "محاسب", "price": 99999,
           "currency": "ر.س", "currency_code": "SAR", "category": "jobs",
           "city": "الرياض",
           "custom_fields": {"salary_min": 5000, "salary_max": 7000,
                             "salary_period": "monthly"}}
    html = server._category_seo_html(
        {"key": "jobs", "name_ar": "وظائف"}, 1, [job], "SA")
    assert "5,000 – 7,000" in html and "99,999" not in html


# ---- D7a: brand-new sellers held when the toggle is on ------------------
def test_d7_brand_new_seller_held():
    settings = {"require_review_new_sellers": True,
                "require_phone_verified": True, "min_trust_score": 10}
    verified = {"phone_verified": True, "trust_score": 90}
    young = {**verified, "created_at": (NOW - timedelta(days=2)).isoformat(),
             "approved_listings_count": 5}
    assert moderation_needs_review(young, settings, now=NOW) is True
    just_under = {**verified,
                  "created_at": (NOW - timedelta(days=6, hours=23)).isoformat(),
                  "approved_listings_count": 5}
    assert moderation_needs_review(just_under, settings, now=NOW) is True
    old_no_approved = {**verified,
                       "created_at": (NOW - timedelta(days=90)).isoformat(),
                       "approved_listings_count": 0}
    assert moderation_needs_review(old_no_approved, settings, now=NOW) is True
    established = {**verified,
                   "created_at": (NOW - timedelta(days=90)).isoformat(),
                   "approved_listings_count": 3}
    assert moderation_needs_review(established, settings, now=NOW) is False
    exactly_seven = {**verified,
                     "created_at": (NOW - timedelta(days=7)).isoformat(),
                     "approved_listings_count": 3}
    assert moderation_needs_review(exactly_seven, settings, now=NOW) is False
    # toggle off: nobody held on newness alone
    assert moderation_needs_review(young, {}, now=NOW) is False
    # unknown signals stay fail-open (legacy callers)
    assert moderation_needs_review(dict(verified), settings, now=NOW) is False


# ---- D7b: edit path enforces country pause + disabled category ----------
class _EditListings:
    def __init__(self, item):
        self.item = dict(item)

    async def find_one(self, *_args, **_kwargs):
        return dict(self.item)

    async def update_one(self, _query, operation):
        self.item.update(operation.get("$set", {}))


class _EditSettings:
    def __init__(self, values):
        self.values = values

    async def find_one(self, query, _proj=None):
        value = self.values.get(query.get("_key"))
        return {"value": value} if value is not None else None


class _EditDB:
    def __init__(self, item, controls):
        self.listings = _EditListings(item)
        self.settings = _EditSettings(controls)


def _edit_item(**kw):
    return {"id": "l1", "user_id": "u1", "country_code": "SA",
            "title": "هاتف للبيع بحالة ممتازة",
            "description": "وصف كامل للهاتف بحالة ممتازة.",
            "category": "cars", "subcategory": None, "city": "الرياض",
            "district": None, "currency": "ر.س", "currency_code": "SAR",
            "images": [], "videos": [], "custom_fields": {}, "price": 1000,
            **kw}


def _run_edit(monkeypatch, item, controls, body):
    fake = _EditDB(item, controls)
    monkeypatch.setattr(server, "db", fake)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)

    async def _noop(*_a, **_k):
        return None
    monkeypatch.setattr(server, "ai_moderate_listing", _noop)
    monkeypatch.setattr(server, "_generate_listing_seo_localizations", _noop)
    return asyncio.run(server.update_listing(
        "l1", body, {"id": "u1", "country_code": "SA", "role": "user"}))


def test_d7_edit_paused_country_403(monkeypatch):
    controls = {"site_controls_countries": {"disabled": ["SA"]}}
    with pytest.raises(HTTPException) as exc:
        _run_edit(monkeypatch, _edit_item(), controls,
                  server.ListingUpdateIn(title="عنوان جديد للإعلان هنا"))
    assert exc.value.status_code == 403


def test_d7_edit_into_disabled_category_422(monkeypatch):
    controls = {"site_controls_catalog": {"disabled": ["phones"]}}
    with pytest.raises(HTTPException) as exc:
        _run_edit(monkeypatch, _edit_item(), controls,
                  server.ListingUpdateIn(category="phones"))
    assert exc.value.status_code == 422


def test_d7_edit_staying_in_disabled_category_not_trapped(monkeypatch):
    controls = {"site_controls_catalog": {"disabled": ["phones"]}}
    out = _run_edit(monkeypatch, _edit_item(category="phones"), controls,
                    server.ListingUpdateIn(title="عنوان جديد للإعلان هنا"))
    assert out["title"] == "عنوان جديد للإعلان هنا"
    assert out["category"] == "phones"


def test_d7_edit_no_controls_succeeds(monkeypatch):
    out = _run_edit(monkeypatch, _edit_item(), {},
                    server.ListingUpdateIn(title="عنوان جديد للإعلان هنا"))
    assert out["title"] == "عنوان جديد للإعلان هنا"


# ---- D8: employer profile country isolation -----------------------------
class _JobsCursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *_a):
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _JobsDB:
    def __init__(self, user):
        self._user = user

        class _Users:
            async def find_one(_self, query, _proj=None):
                return dict(user) if query.get("id") == user["id"] else None

        class _Listings:
            def find(_self, _query, _proj=None):
                return _JobsCursor([])
        self.users = _Users()
        self.listings = _Listings()


def test_d8_employer_profile_cross_country_404():
    db = _JobsDB({"id": "emp1", "name": "شركة", "country_code": "SA"})
    profile = asyncio.run(jobs.employer_profile(db, "emp1", "SA"))
    assert profile["country_code"] == "SA"
    # no requested country: the account's own market
    assert asyncio.run(jobs.employer_profile(db, "emp1", None))["id"] == "emp1"
    with pytest.raises(HTTPException) as exc:
        asyncio.run(jobs.employer_profile(db, "emp1", "EG"))
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        asyncio.run(jobs.employer_profile(db, "emp1", "eg"))
    assert exc.value.status_code == 404


# ---- D2: location-share coords scrubbed on stop/expiry ------------------
def _dotted_get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None, False
        cur = cur[part]
    return cur, True


class _ShareColl:
    def __init__(self, docs=()):
        self.docs = [copy.deepcopy(d) for d in docs]

    async def find_one(self, query, _proj=None):
        for doc in self.docs:
            if all(_dotted_get(doc, k)[0] == v for k, v in query.items()):
                return copy.deepcopy(doc)
        return None

    def _apply(self, doc, update):
        for key, val in (update.get("$set") or {}).items():
            parts = key.split(".")
            cur = doc
            for part in parts[:-1]:
                cur = cur.setdefault(part, {})
            cur[parts[-1]] = val

    async def update_one(self, query, update):
        for doc in self.docs:
            if all(_dotted_get(doc, k)[0] == v for k, v in query.items()):
                self._apply(doc, update)
                break

    async def update_many(self, query, update):
        for doc in self.docs:
            if all(_dotted_get(doc, k)[0] == v for k, v in query.items()):
                self._apply(doc, update)


class _ShareDB:
    def __init__(self, shares, messages):
        self.location_shares = _ShareColl(shares)
        self.messages = _ShareColl(messages)


def _share_doc(**kw):
    return {"id": "s1", "sender_id": "u1", "receiver_id": "u2",
            "country_code": "SA", "lat": 24.7136, "lng": 46.6753,
            "active": True,
            "expires_at": (NOW + timedelta(minutes=15)).isoformat(),
            "created_at": NOW.isoformat(), **kw}


def _share_messages():
    return [
        {"id": "m1", "convo_id": "u1_u2", "sender_id": "u1",
         "receiver_id": "u2", "text": "📍 شارك موقعه الحي",
         "location": {"lat": 24.7136, "lng": 46.6753,
                      "live_share_id": "s1",
                      "expires_at": NOW.isoformat()}},
        {"id": "m2", "convo_id": "u1_u2", "sender_id": "u2",
         "receiver_id": "u1", "text": "تمام",
         "reply_to": {"id": "m1", "location": {
             "lat": 24.7136, "lng": 46.6753, "live_share_id": "s1"}}},
    ]


def _assert_scrubbed(fake):
    share = fake.location_shares.docs[0]
    assert share["active"] is False
    assert share["lat"] is None and share["lng"] is None
    msg, reply = fake.messages.docs
    assert msg["location"]["lat"] is None
    assert msg["location"]["lng"] is None
    assert msg["location"]["live_share_id"] == "s1"  # ended-state renders
    assert reply["reply_to"]["location"]["lat"] is None
    assert reply["reply_to"]["location"]["lng"] is None


def test_d2_stop_scrubs_persisted_coords(monkeypatch):
    fake = _ShareDB([_share_doc()], _share_messages())
    monkeypatch.setattr(server, "db", fake)
    out = asyncio.run(server.stop_location_share(
        "s1", {"id": "u1", "country_code": "SA"}))
    assert out == {"success": True}
    _assert_scrubbed(fake)
    # receiver view exposes nothing either
    view = asyncio.run(server.get_location_share(
        "s1", {"id": "u2", "country_code": "SA"}))
    assert view["lat"] is None and view["lng"] is None


def test_d2_lazy_expiry_view_scrubs_persisted_coords(monkeypatch):
    expired = _share_doc(
        expires_at=(NOW - timedelta(minutes=1)).isoformat())
    fake = _ShareDB([expired], _share_messages())
    monkeypatch.setattr(server, "db", fake)
    view = asyncio.run(server.get_location_share(
        "s1", {"id": "u2", "country_code": "SA"}))
    assert view["active"] is False
    assert view["lat"] is None and view["lng"] is None
    _assert_scrubbed(fake)


def test_d2_legacy_stopped_share_view_scrubs_message_copy(monkeypatch):
    # Stopped before the scrub existed: share row inactive, coords still
    # persisted on the chat copy. First receiver view must clean it.
    fake = _ShareDB([_share_doc(active=False)], _share_messages())
    monkeypatch.setattr(server, "db", fake)
    view = asyncio.run(server.get_location_share(
        "s1", {"id": "u2", "country_code": "SA"}))
    assert view["lat"] is None and view["lng"] is None
    _assert_scrubbed(fake)


def test_d2_live_share_keeps_coords(monkeypatch):
    fake = _ShareDB([_share_doc()], _share_messages())
    monkeypatch.setattr(server, "db", fake)
    view = asyncio.run(server.get_location_share(
        "s1", {"id": "u2", "country_code": "SA"}))
    assert view["active"] is True
    assert view["lat"] == 24.7136 and view["lng"] == 46.6753
    assert fake.messages.docs[0]["location"]["lat"] == 24.7136


# ---- Analytics: client session/signup events allowlisted ----------------
def test_analytics_client_events_allowlisted(monkeypatch):
    for event in ("session_start", "session_end", "signup_started"):
        assert event in server._ANALYTICS_EVENTS

    inserted = []

    class _Analytics:
        async def insert_one(self, doc):
            inserted.append(doc)

    class _DB:
        analytics_events = _Analytics()
    monkeypatch.setattr(server, "db", _DB())
    req = _Req()
    req.cookies = {}
    for event in ("session_start", "session_end", "signup_started"):
        out = asyncio.run(server.record_analytics_event(
            req, {"event": event, "visitor_id": "visitor-1",
                  "session_id": "session-1"}))
        assert out == {"ok": True}
    assert [d["event"] for d in inserted] == [
        "session_start", "session_end", "signup_started"]
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.record_analytics_event(
            req, {"event": "not_a_real_event", "visitor_id": "visitor-1"}))
    assert exc.value.status_code == 400
