"""Smoke15-B: price stats, click/view, location-share, detail scrub,
notifications, masked-call, discovery cursor, mine/support country+
pagination, resume/confirm gates, buy-requests, jobs PATCH/resume,
watches/follow, cars atomic/URL, AI image validation/provider strip."""
import asyncio
import base64
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from pydantic import ValidationError

import car_files
import job_applications as jobs
import server


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
FUTURE = (NOW + timedelta(days=30)).isoformat()
PAST = (NOW - timedelta(days=1)).isoformat()


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["smoke15b"]
    monkeypatch.setattr(server, "db", mock)
    server._LISTING_EVENT_SEEN.clear()
    server._RL_BUCKETS.clear()
    return mock


def listing(**over):
    base = {
        "id": "l1", "slug": "listing-1", "title": "كامري نظيفة",
        "description": "وصف كافٍ للإعلان", "category": "cars",
        "subcategory": "cars_used", "price": 50000, "currency": "ر.س",
        "currency_code": "SAR", "city": "الرياض", "country_code": "SA",
        "status": "active", "moderation": "approved",
        "images": ["https://img.example/1.jpg"],
        "custom_fields": {"brand": "Toyota"},
        "created_at": "2026-12-01T00:00:00+00:00",
        "updated_at": "2026-12-09T00:00:00+00:00",
        "expires_at": FUTURE, "views": 10, "clicks": 3,
        "user_id": "seller1", "show_phone": True,
        "contact_phone": "0500000000",
    }
    base.update(over)
    return base


USER = {"id": "u1", "role": "user", "country_code": "SA", "name": "U"}


def req(ua="Mozilla/5.0", ip="1.2.3.4"):
    return SimpleNamespace(
        headers={"user-agent": ua, "x-forwarded-for": ip},
        client=SimpleNamespace(host=ip), cookies={})


# ---------------- price stats ----------------

def test_price_stats_query_is_public_currency_auction_safe(db):
    q, cc, code = server._price_stats_query("SA", "cars")
    text = str(q)
    assert cc == "SA" and code == "SAR"
    assert "seller_banned" in text and "is_demo" in text
    assert "price_mode" in text and "is_auction" in text
    assert "SAR" in text


# POST90: duplicate /api/ai/price-suggest retired; pollution
# exclusion is asserted on the surviving suggest-price surface.
def test_suggest_price_excludes_pollution(db):
    async def go():
        rows = [listing(id=f"ok{i}", price=10000 + i * 1000)
                for i in range(6)]
        rows += [
            listing(id="expired", price=1, expires_at=PAST),
            listing(id="demo", price=1, is_demo=True),
            listing(id="foreign", price=1, currency_code="EGP",
                    currency="ج.م"),
            listing(id="free", price=1,
                    custom_fields={"price_mode": "free"}),
            listing(id="auction", price=1, listing_format="auction"),
            listing(id="banned", price=1, seller_banned=True),
            listing(id="test", price=1, title="TEST junk"),
            listing(id="eg", price=1, country_code="EG",
                    currency_code="EGP", currency="ج.م"),
        ]
        await db.listings.insert_many(rows)
        out = await server.market_based_price_suggest(
            server.MarketPriceIn(category="cars", country_code="SA"))
        assert out["sample_size"] == 6, out
        assert out["median"] >= 10000
        with pytest.raises(HTTPException) as exc:
            await server.market_based_price_suggest(
                server.MarketPriceIn(category="nope-cat"))
        assert exc.value.status_code == 422
    run(go())


def test_suggest_price_unknown_category_and_bounds(db):
    async def go():
        with pytest.raises(HTTPException):
            await server.market_based_price_suggest(
                server.MarketPriceIn(category="nope-cat"))
        with pytest.raises(HTTPException):
            await server.market_based_price_suggest(
                server.MarketPriceIn(
                    category="cars",
                    custom_fields={f"k{i}": "x" for i in range(21)}))
        out = await server.market_based_price_suggest(
            server.MarketPriceIn(category="cars", country_code="SA"))
        assert out["sample_size"] == 0 and out["currency_code"] == "SAR"
    run(go())


def test_price_badge_and_position_subject_gates(db):
    async def go():
        await db.listings.insert_many(
            [listing(id=f"c{i}", price=40000 + i * 1000)
             for i in range(10)])
        await db.listings.insert_one(listing(id="subject", price=45000))
        badge = await server.price_badge("subject")
        assert badge["badge"] in ("deal", "fair", "high")
        pos = await server.listing_price_position("subject")
        assert pos["position"] and pos["position"]["samples"] == 10
        # expired / foreign-currency subjects get nothing
        await db.listings.insert_one(
            listing(id="old", price=45000, expires_at=PAST))
        assert (await server.price_badge("old"))["badge"] is None
        assert (await server.listing_price_position("old"))["position"] is None
        await db.listings.insert_one(listing(
            id="fx", price=45000, currency_code="USD", currency="$"))
        assert (await server.price_badge("fx"))["badge"] is None
    run(go())


def test_price_stats_rl_buckets():
    assert server._rl_kind("/api/listings/suggest-price", "POST") == "price_stats"
    # POST90: duplicate /api/ai/price-suggest retired (404); the
    # suggest-price bucket above is the surviving surface.
    assert server._rl_kind("/api/ai/price-badge/x", "GET") == "price_stats"
    assert server._rl_kind("/api/listings/x/price-position", "GET") == "price_stats"
    assert server._rl_kind("/api/listings/x/click", "POST") == "listing_event"
    assert server._rl_kind("/api/chat/location-share", "POST") == "location_share"
    assert server._rl_kind("/api/chat/location-share/abc", "PATCH") == "location_share"
    assert server._rl_kind("/api/listings/x/masked-call", "POST") == "masked_call"
    assert server._rl_kind("/api/buy-requests", "POST") == "buy_request"


# ---------------- click/view/detail ----------------

def test_click_dedupe_owner_bot(db, monkeypatch):
    async def go():
        await db.listings.insert_one(listing())

        async def anon(request):
            return None
        monkeypatch.setattr(server, "_get_user_from_cookie", anon)
        r1 = await server.track_click("l1", req())
        r2 = await server.track_click("l1", req())
        assert r1["tracked"] is True and r2["tracked"] is False
        doc = await db.listings.find_one({"id": "l1"})
        assert doc["clicks"] == 4
        # bot never counts
        r3 = await server.track_click(
            "l1", req(ua="Googlebot/2.1", ip="9.9.9.9"))
        assert r3["tracked"] is False

        async def owner(request):
            return {"id": "seller1"}
        monkeypatch.setattr(server, "_get_user_from_cookie", owner)
        r4 = await server.track_click("l1", req(ip="8.8.8.8"))
        assert r4["tracked"] is False
        doc = await db.listings.find_one({"id": "l1"})
        assert doc["clicks"] == 4
    run(go())


def test_view_owner_bot_dedupe(db, monkeypatch):
    async def go():
        await db.listings.insert_one(listing())

        async def viewer(request):
            return {"id": "buyer1"}
        monkeypatch.setattr(server, "_get_user_from_cookie", viewer)
        assert (await server.track_view("l1", req()))["tracked"] is True
        assert (await server.track_view("l1", req()))["tracked"] is False
        row = await db.recently_viewed.find_one({"user_id": "buyer1"})
        assert row["country_code"] == "SA"

        async def owner(request):
            return {"id": "seller1"}
        monkeypatch.setattr(server, "_get_user_from_cookie", owner)
        assert (await server.track_view(
            "l1", req(ip="7.7.7.7")))["tracked"] is False
        assert await db.recently_viewed.count_documents(
            {"user_id": "seller1"}) == 0
    run(go())


def test_detail_scrub_and_no_view_non_active(db, monkeypatch):
    async def go():
        await db.users.insert_one(
            {"id": "seller1", "name": "S", "phone": "0500000000",
             "phone_full": "0500000000", "country_code": "SA"})
        await db.listings.insert_one(listing(
            status="sold", ai_moderation_score=0.9,
            ai_moderation_reason="secret",
            custom_fields={"brand": "Toyota", "mobile": "0511111111",
                           "contact": "x", "internal_note": "y",
                           "token": "z", "show_phone": True}))
        monkeypatch.setattr(
            server, "_get_user_from_cookie",
            lambda request: asyncio.sleep(0, result=None))
        resp = await server.get_listing("l1", req(), country_code="SA")
        body = json.loads(resp.body)
        assert "ai_moderation_score" not in body
        assert "ai_moderation_reason" not in body
        cf = body["custom_fields"]
        assert cf == {"brand": "Toyota"}, cf
        doc = await db.listings.find_one({"id": "l1"})
        assert doc["views"] == 10  # sold: no view counted
        # by-slug parity + active counts once, deduped
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"status": "active"}})
        await server.get_listing_by_slug(
            "listing-1", req(), country_code="SA")
        await server.get_listing_by_slug(
            "listing-1", req(), country_code="SA")
        doc = await db.listings.find_one({"id": "l1"})
        assert doc["views"] == 11
    run(go())


# ---------------- discovery cursor / empty q ----------------

def test_discovery_composite_cursor_ties_and_empty_q(db):
    async def go():
        stamp = "2026-12-01T00:00:00+00:00"
        await db.listings.insert_many([
            listing(id=f"l{i}", slug=f"s{i}", created_at=stamp,
                    title=f"سيارة رقم {i}")
            for i in range(5)])
        r = await server.discovery_listings(
            country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=2, cursor=None)
        page1 = json.loads(r.body)
        ids1 = [i["id"] for i in page1["items"]]
        assert len(ids1) == 2 and page1["next_cursor"]
        r = await server.discovery_listings(
            country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=2, cursor=page1["next_cursor"])
        page2 = json.loads(r.body)
        ids2 = [i["id"] for i in page2["items"]]
        r = await server.discovery_listings(
            country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=2, cursor=page2["next_cursor"])
        page3 = json.loads(r.body)
        ids3 = [i["id"] for i in page3["items"]]
        assert sorted(ids1 + ids2 + ids3) == [f"l{i}" for i in range(5)]
        assert len(set(ids1 + ids2 + ids3)) == 5
        # empty / tokenless q is a 400, never the whole market
        for bad_q in ("", " ", "a", "!!!"):
            r = await server.discovery_listings(
                country_code="SA", category=None, city=None, q=bad_q,
                lang="ar", limit=20, cursor=None)
            assert r.status_code == 400, bad_q
        r = await server.discovery_listings(
            country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=20, cursor="not-a-cursor!!")
        assert r.status_code == 400
        # legacy ISO cursor still accepted
        r = await server.discovery_listings(
            country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=20, cursor="2026-12-02T00:00:00+00:00")
        assert r.status_code == 200
    run(go())


def test_agent_search_empty_q_and_cursor(db):
    async def go():
        with pytest.raises(ValueError):
            await server._agent_search("SA", q="a")
        out = await server._agent_search("SA", q="")
        assert out["count"] == 0
    run(go())


# ---------------- location share ----------------

def test_location_share_date_ttl_convo_patch_sync(db):
    async def go():
        await db.users.insert_many([
            {"id": "u1", "country_code": "SA"},
            {"id": "u2", "country_code": "SA", "name": "Two"}])
        out = await server.share_live_location(
            server.LocationShareIn(receiver_id="u2", lat=24.7, lng=46.7,
                                   duration_minutes=15), user=USER)
        assert isinstance(out["expires_at"], str)
        stored = await db.location_shares.find_one({"id": out["id"]})
        # BSON Date for the TTL index, not an ISO string
        assert isinstance(stored["expires_at"], datetime), stored
        convo = await db.conversations.find_one(
            {"id": "u1_u2"})
        assert convo and convo["unread_u2"] == 1
        assert convo["country_code"] == "SA"
        # PATCH syncs the chat message copy
        patched = await server.update_location_share(
            out["id"], server.LocationShareUpdateIn(lat=25.0, lng=47.0),
            user=USER)
        assert patched["lat"] == 25.0
        msg = await db.messages.find_one(
            {"location.live_share_id": out["id"]})
        assert msg["location"]["lat"] == 25.0
        assert msg["location"]["lng"] == 47.0
        # legacy ISO-string expiry still patches
        await db.location_shares.update_one(
            {"id": out["id"]},
            {"$set": {"expires_at": FUTURE}})
        patched = await server.update_location_share(
            out["id"], server.LocationShareUpdateIn(lat=26.0, lng=48.0),
            user=USER)
        assert patched["lat"] == 26.0
    run(go())


# ---------------- notifications ----------------

def test_notifications_read_all_legacy_country_matched(db):
    async def go():
        await db.notifications.insert_many([
            {"id": "n1", "user_id": "u1", "country_code": "SA",
             "read": False, "ts": "2026-12-01"},
            {"id": "n2", "user_id": "u1"},  # legacy: no read/country
            {"id": "n3", "user_id": "u1", "country_code": "EG",
             "read": False},
            {"id": "n4", "user_id": "u1",
             "data": {"country_code": "EG"}, "read": False},
            {"id": "n5", "user_id": "u1", "country_code": "SA",
             "read": True},
        ])
        assert (await server.notifications_unread_count(USER))["count"] == 2
        out = await server.mark_all_read(USER)
        assert out["matched"] == 2 and out["modified"] == 2, out
        assert (await server.notifications_unread_count(USER))["count"] == 0
        eg = await db.notifications.find_one({"id": "n3"})
        assert eg["read"] is False  # other market untouched
        items = await server.my_notifications(USER)
        assert {i["id"] for i in items} == {"n1", "n2", "n5"}
    run(go())


# ---------------- masked call ----------------

def test_masked_call_gates(db):
    async def go():
        await db.listings.insert_one(listing())
        # happy path reaches the honest 503 stub
        with pytest.raises(HTTPException) as exc:
            await server.masked_call("l1", user=USER)
        assert exc.value.status_code == 503
        # own listing
        with pytest.raises(HTTPException) as exc:
            await server.masked_call(
                "l1", user={**USER, "id": "seller1"})
        assert exc.value.status_code == 400
        # cross-country account
        with pytest.raises(HTTPException) as exc:
            await server.masked_call(
                "l1", user={**USER, "country_code": "EG"})
        assert exc.value.status_code in (404, 409)
        # sold listing
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"status": "sold"}})
        with pytest.raises(HTTPException) as exc:
            await server.masked_call("l1", user=USER)
        assert exc.value.status_code == 404
        # hidden phone
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"status": "active",
                                    "show_phone": False}})
        with pytest.raises(HTTPException) as exc:
            await server.masked_call("l1", user=USER)
        assert exc.value.status_code == 403
        # blocked
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"show_phone": True}})
        await db.blocks.insert_one(
            {"blocker_id": "seller1", "blocked_id": "u1"})
        with pytest.raises(HTTPException) as exc:
            await server.masked_call("l1", user=USER)
        assert exc.value.status_code == 403
    run(go())


# ---------------- mine / buy-mine / support ----------------

def test_mine_country_pagination(db):
    async def go():
        await db.listings.insert_many([
            listing(id=f"sa{i}", user_id="u1",
                    created_at=f"2026-12-0{i+1}T00:00:00+00:00")
            for i in range(3)] + [
            listing(id="eg1", user_id="u1", country_code="EG")])
        page = await server.my_listings(limit=2, offset=0, user=USER)
        assert len(page) == 2
        page2 = await server.my_listings(limit=2, offset=2, user=USER)
        assert len(page2) == 1
        assert all(i["country_code"] == "SA" for i in page + page2)
        with pytest.raises(HTTPException):
            await server.my_listings(country_code="EG", user=USER)
    run(go())


def test_support_country_pagination(db):
    async def go():
        await db.support_tickets.insert_many([
            {"id": f"t{i}", "user_id": "u1", "country_code": "SA",
             "updated_at": f"2026-12-0{i+1}"} for i in range(3)] + [
            {"id": "teg", "user_id": "u1", "country_code": "EG",
             "updated_at": "2026-12-09"}])
        rows = await server.list_support_tickets(
            limit=2, offset=0, user=USER)
        assert len(rows) == 2
        rows = await server.list_support_tickets(limit=200, offset=0, user=USER)
        assert {r["id"] for r in rows} == {"t0", "t1", "t2"}
        admin = {**USER, "role": "admin"}
        rows = await server.list_support_tickets(
            country_code="EG", limit=200, offset=0, user=admin)
        assert {r["id"] for r in rows} == {"teg"}
    run(go())


# ---------------- resume / confirm ----------------

def test_resume_conditional_and_confirm_gates(db):
    async def go():
        owner = {**USER, "id": "seller1"}
        await db.listings.insert_one(listing(
            status="paused", previous_status="active"))
        out = await server.resume_listing("l1", user=owner)
        assert out["status"] == "active"
        # confirm active ok
        out = await server.confirm_listing_availability("l1", user=owner)
        assert out["ok"] is True
        # rejected moderation cannot resume
        await db.listings.update_one(
            {"id": "l1"},
            {"$set": {"status": "paused", "previous_status": "active",
                      "moderation": "rejected"}})
        with pytest.raises(HTTPException) as exc:
            await server.resume_listing("l1", user=owner)
        assert exc.value.status_code == 409
        # expired cannot confirm
        await db.listings.update_one(
            {"id": "l1"},
            {"$set": {"status": "active", "moderation": "approved",
                      "expires_at": PAST}})
        with pytest.raises(HTTPException) as exc:
            await server.confirm_listing_availability("l1", user=owner)
        assert exc.value.status_code == 409
        # cross-country owner cannot resume
        await db.listings.update_one(
            {"id": "l1"},
            {"$set": {"status": "paused", "previous_status": "active",
                      "expires_at": FUTURE}})
        with pytest.raises(HTTPException):
            await server.resume_listing(
                "l1", user={**owner, "country_code": "EG"})
    run(go())


# ---------------- buy requests ----------------

def test_buy_request_category_expiry_caps_unique(db, monkeypatch):
    async def go():
        body = server.BuyRequestIn(
            title="أبحث عن كامري", category="cars", country_code="SA")
        out = await server.create_buy_request(body, user=USER)
        assert out["category"] == "cars"
        with pytest.raises(HTTPException):
            await server.create_buy_request(
                server.BuyRequestIn(title="طلب شراء", category="nope",
                                    country_code="SA"), user=USER)
        with pytest.raises(HTTPException):
            await server.create_buy_request(
                server.BuyRequestIn(
                    title="طلب شراء", category="cars",
                    country_code="SA",
                    expires_at=(NOW + timedelta(days=365)).isoformat()),
                user=USER)
        # respond + duplicate
        seller = {**USER, "id": "seller9"}
        match = await server.respond_buy_request(
            out["id"],
            server.BuyRequestRespondIn(message="عندي واحدة"),
            user=seller)
        assert match["country_code"] == "SA"
        with pytest.raises(HTTPException) as exc:
            await server.respond_buy_request(
                out["id"],
                server.BuyRequestRespondIn(message="مرة أخرى"),
                user=seller)
        assert exc.value.status_code == 409
        # mine country + pagination
        rows = await server.my_buy_requests(limit=1, offset=0, user=USER)
        assert len(rows) == 1
        # list category filter resolves
        rows = await server.list_buy_requests(
            category="cars", city=None, limit=50, offset=0, user=seller)
        assert len(rows) == 1
        with pytest.raises(HTTPException):
            await server.list_buy_requests(category="nope", city=None, limit=50, offset=0, user=seller)
    run(go())


def test_buy_request_open_cap(db):
    async def go():
        await db.buy_requests.insert_many([
            {"id": f"b{i}", "user_id": "u1", "country_code": "SA",
             "status": "open", "expires_at": FUTURE, "category": "cars",
             "title": "x", "created_at": NOW.isoformat()}
            for i in range(20)])
        with pytest.raises(HTTPException) as exc:
            await server.create_buy_request(
                server.BuyRequestIn(title="طلب جديد", category="cars",
                                    country_code="SA"), user=USER)
        assert exc.value.status_code == 422
    run(go())


# ---------------- jobs ----------------

def test_jobs_patch_country_and_resume_revalidate(db):
    async def go():
        await db.job_applications.insert_one({
            "id": "a1", "listing_id": "job1", "applicant_id": "app1",
            "owner_id": "boss1", "country_code": "EG",
            "status": "submitted", "status_history": [],
            "resume_url": "javascript:alert(1)"})
        boss_sa = {"id": "boss1", "country_code": "SA"}
        with pytest.raises(HTTPException) as exc:
            await jobs.update_application_status(
                db, "a1", "viewed", boss_sa)
        assert exc.value.status_code == 404
        boss_eg = {"id": "boss1", "country_code": "EG"}
        out = await jobs.update_application_status(
            db, "a1", "viewed", boss_eg)
        assert out["status"] == "viewed"
        # resume scrub on read
        assert jobs.safe_resume_url("javascript:alert(1)") is None
        assert jobs.safe_resume_url(
            "https://trusted@evil.example/cv.pdf") is None
        assert jobs.safe_resume_url(
            "https://files.example/cv.pdf") == \
            "https://files.example/cv.pdf"
        rows = await jobs.my_applications(
            db, {"id": "app1", "country_code": "EG"})
        assert rows[0]["resume_url"] is None
    run(go())


def test_saved_resume_revalidated_on_apply(db):
    async def go():
        await db.listings.insert_one(listing(
            id="job1", category="jobs", subcategory="jobs_offer",
            custom_fields={"post_type": "offer"}))
        await db.users.insert_one({
            "id": "app1", "country_code": "SA",
            "resume": {"url": "javascript:alert(1)",
                       "file_name": "cv.pdf"}})
        with pytest.raises(HTTPException) as exc:
            await jobs.apply_to_job(
                db, "job1", {}, {"id": "app1", "country_code": "SA"},
                "SA")
        assert exc.value.status_code == 400  # CV required, bad URL ignored
    run(go())


# ---------------- watches / follow ----------------

def test_watch_bounds_and_idempotent_rewatch(db):
    async def go():
        await db.listings.insert_one(listing())
        with pytest.raises(ValidationError):
            server.WatchIn(listing_id="l1", target_price=-5)
        with pytest.raises(ValidationError):
            server.WatchIn(listing_id="l1", target_price=float("nan"))
        with pytest.raises(ValidationError):
            server.WatchIn(listing_id="x" * 121)
        out1 = await server.add_watch(
            server.WatchIn(listing_id="l1", target_price=40000), user=USER)
        out2 = await server.add_watch(
            server.WatchIn(listing_id="l1", target_price=39000), user=USER)
        assert out1["watch"]["id"] == out2["watch"]["id"]
        assert out2["watch"]["target_price"] == 39000
        assert await db.watches.count_documents({}) == 1
    run(go())


def test_follow_idempotent_desired_state(db):
    async def go():
        await db.users.insert_one(
            {"id": "seller1", "country_code": "SA"})
        out = await server.follow_seller(
            "seller1", following=True, user=USER)
        assert out["following"] is True
        out = await server.follow_seller(
            "seller1", following=True, user=USER)  # retry: still true
        assert out["following"] is True
        assert await db.follows.count_documents({}) == 1
        out = await server.unfollow_seller("seller1", user=USER)
        assert out["following"] is False
        out = await server.unfollow_seller("seller1", user=USER)
        assert out["following"] is False
        # legacy toggle still works
        out = await server.follow_seller("seller1", user=USER)
        assert out["following"] is True
        out = await server.follow_seller("seller1", user=USER)
        assert out["following"] is False
    run(go())


# ---------------- cars ----------------

def test_car_url_scheme_and_atomic_records(db):
    async def go():
        coll = db.user_cars
        with pytest.raises(car_files.CarFileError):
            await car_files.create_car(coll, "u1", "SA", {
                "brand": "Toyota", "model": "Camry", "year": 2020,
                "photo_url": "javascript:alert(1)"})
        car = await car_files.create_car(coll, "u1", "SA", {
            "brand": "Toyota", "model": "Camry", "year": 2020,
            "photo_url": "https://img.example/car.jpg"})
        with pytest.raises(car_files.CarFileError):
            await car_files.add_record(coll, "u1", car["id"], "SA", {
                "kind": "service", "title": "زيت",
                "receipt_url": "data:text/html;base64,PHNjcmlwdD4="})
        car = await car_files.add_record(coll, "u1", car["id"], "SA", {
            "kind": "service", "title": "تغيير زيت", "mileage_km": 50000,
            "receipt_url": "https://files.example/r.pdf"})
        rec_id = car["records"][0]["id"]
        assert car["mileage_km"] == 50000
        car = await car_files.add_record(coll, "u1", car["id"], "SA", {
            "kind": "mileage", "title": "", "mileage_km": 40000})
        assert car["mileage_km"] == 50000  # never backwards
        assert len(car["records"]) == 2
        car = await car_files.delete_record(
            coll, "u1", car["id"], "SA", rec_id)
        assert len(car["records"]) == 1
        with pytest.raises(car_files.CarFileError):
            await car_files.delete_record(
                coll, "u1", car["id"], "SA", rec_id)
        # legacy bad photo never reaches sell draft
        legacy = {"id": "c9", "brand": "Kia", "model": "K5",
                  "year": 2021, "photo_url": "javascript:alert(1)",
                  "records": [], "documents": {}}
        assert car_files.sell_draft_payload(legacy)["images"] == []
    run(go())


# ---------------- AI image ----------------

def _png_b64():
    raw = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200
    return base64.b64encode(raw).decode()


def test_ai_image_validation(db):
    ok = server._validate_ai_image(_png_b64())
    assert ok.startswith("data:image/png;base64,")
    ok = server._validate_ai_image(
        "data:image/png;base64," + _png_b64())
    assert ok.startswith("data:image/png")
    for bad in ("data:image/jpeg;base64," + _png_b64(),  # mime mismatch
                base64.b64encode(b"%PDF-1.4" + b"x" * 200).decode(),
                "!!!not-base64!!!",
                "data:text/html;base64," + _png_b64()):
        with pytest.raises(HTTPException):
            server._validate_ai_image(bad)


def test_ai_image_search_strips_provider(db, monkeypatch):
    async def go():
        async def fake_text(operation, prompt, image_base64=None):
            return {"text": "تويوتا كامري", "provider": "secret-provider",
                    "attempts": [{"provider": "x"}],
                    "request_id": "req-1"}
        monkeypatch.setattr(server.ai_orchestrator, "text", fake_text)
        out = await server.ai_image_search(
            server.AIImageSearchIn(image_base64=_png_b64()), user=USER)
        assert out == {"query": "تويوتا كامري"}
    run(go())
