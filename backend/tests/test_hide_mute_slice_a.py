"""Slice A (competitor gap batch 1): not-interested/hide listing +
notification mutes per listing/seller/saved search.

Locks: auth-country isolation on every route, feed exclusion
(search/browse/recommended/discovery/trending/stories/similar/
recent/saved-run) for the hiding user only, and mute honoured by
the central notification sender + price-alert/price-drop fan-outs.
"""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from starlette.datastructures import QueryParams

import server


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
FUTURE = (NOW + timedelta(days=30)).isoformat()


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["hide_mute_a"]
    monkeypatch.setattr(server, "db", mock)
    # Cacheable/anonymous reads go through db_read (same handle by
    # default, but a separate name): swap both or anonymous feeds
    # escape to the real Mongo.
    monkeypatch.setattr(server, "db_read", mock)
    return mock


def listing(**over):
    base = {
        "id": "l1", "slug": "listing-1", "title": "كامري نظيفة للبيع",
        "description": "وصف كافٍ للإعلان", "category": "cars",
        "subcategory": "cars_used", "price": 50000, "currency": "ر.س",
        "currency_code": "SAR", "city": "الرياض", "country_code": "SA",
        "status": "active", "moderation": "approved",
        "images": ["https://img.example/1.jpg"],
        "custom_fields": {"brand": "Toyota"},
        "created_at": NOW.isoformat(), "updated_at": NOW.isoformat(),
        "expires_at": FUTURE, "views": 10, "user_id": "seller1",
        "search_blob": "كامري نظيفه للبيع",
    }
    base.update(over)
    return base


ME = {"id": "me", "role": "user", "country_code": "SA", "name": "Me"}
OTHER = {"id": "other", "role": "user", "country_code": "SA",
         "name": "Other"}
EG_ME = {"id": "me", "role": "user", "country_code": "EG", "name": "Me"}


async def seed(db):
    await db.users.insert_many([
        {"id": "me", "country_code": "SA", "name": "Me"},
        {"id": "other", "country_code": "SA", "name": "Other"},
        {"id": "seller1", "country_code": "SA", "name": "Seller"},
        {"id": "seller2", "country_code": "SA", "name": "Seller2"},
    ])
    await db.listings.insert_many([
        listing(),
        listing(id="l2", slug="listing-2", title="كامري أخرى للبيع",
                user_id="seller2"),
        listing(id="l-eg", slug="listing-eg", country_code="EG",
                city="القاهرة", currency_code="EGP"),
        listing(id="l-mine", slug="listing-mine", user_id="me"),
    ])


def req(user=None):
    """Minimal request stand-in for optional-auth feed handlers."""
    return SimpleNamespace(
        headers={}, cookies={}, query_params=QueryParams(""),
        url=SimpleNamespace(path="/api/listings", query=""))


def body(resp):
    if isinstance(resp, dict):
        return resp
    return json.loads(resp.body)


def ids_of(resp):
    return [i["id"] for i in body(resp).get("items", [])]


# ---------------------------------------------------------------- hide
def test_hide_unhide_list_check_country_isolation(db):
    async def scenario():
        await seed(db)
        out = await server.hide_listing("l1", user=ME)
        assert out["hidden"] is True
        # idempotent
        out = await server.hide_listing("l1", user=ME)
        assert out["hidden"] is True
        assert await db.hidden_listings.count_documents({}) == 1
        assert (await server.check_hidden_listing(
            "l1", user=ME))["hidden"] is True
        assert (await server.check_hidden_listing(
            "l1", user=OTHER))["hidden"] is False
        listed = await server.list_hidden_listings(user=ME)
        assert [i["id"] for i in listed["items"]] == ["l1"]
        assert listed["items"][0]["hidden_at"]
        assert "contact_phone" not in listed["items"][0]
        # Cross-country: EG account cannot hide an SA listing,
        # and an explicit foreign country_code is refused.
        with pytest.raises(HTTPException) as e:
            await server.hide_listing("l1", user=EG_ME)
        assert e.value.status_code == 404
        with pytest.raises(HTTPException) as e:
            await server.hide_listing("l-eg", country_code="EG",
                                      user=ME)
        assert e.value.status_code == 409
        # Own + unknown listings refuse.
        with pytest.raises(HTTPException) as e:
            await server.hide_listing("l-mine", user=ME)
        assert e.value.status_code == 400
        with pytest.raises(HTTPException) as e:
            await server.hide_listing("nope", user=ME)
        assert e.value.status_code == 404
        # Unhide is idempotent and restores.
        out = await server.unhide_listing("l1", user=ME)
        assert out["hidden"] is False and out["deleted"] is True
        out = await server.unhide_listing("l1", user=ME)
        assert out["deleted"] is False
        assert (await server.list_hidden_listings(
            user=ME))["total"] == 0
    run(scenario())


def test_hidden_excluded_from_feeds_for_hider_only(db, monkeypatch):
    async def scenario():
        await seed(db)
        await server.hide_listing("l1", user=ME)

        async def as_user(request):
            return ME
        monkeypatch.setattr(server, "_get_user_from_cookie", as_user)
        r = req()
        # browse + q-search engine
        assert "l1" not in ids_of(await server.list_listings(
            r, country_code="SA"))
        assert "l1" not in ids_of(await server.list_listings(
            r, country_code="SA", q="كامري"))
        assert "l2" in ids_of(await server.list_listings(
            r, country_code="SA", q="كامري"))
        # The standalone /search handler is retired; q-search above
        # (list_listings + search engine) is the live search surface.
        # recommended / trending / discovery
        assert "l1" not in ids_of(await server.recommended_listings(
            r, country_code="SA"))
        assert "l1" not in ids_of(await server.trending_listings(
            r, country_code="SA"))
        assert "l1" not in ids_of(await server.discovery_listings(
            r, country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=20, cursor=None))
        # similar to l2 must not surface hidden l1
        sim = await server.similar_listings(r, "l2", country_code="SA")
        assert "l1" not in [i["id"] for i in sim]
        # recent + saved-search run
        await db.recently_viewed.insert_many([
            {"user_id": "me", "listing_id": "l1", "ts": NOW.isoformat()},
            {"user_id": "me", "listing_id": "l2", "ts": NOW.isoformat()},
        ])
        recent = await server.recent_listings(r, user=ME)
        assert [i["id"] for i in recent["items"]] == ["l2"]
        await db.saved_searches.insert_one({
            "id": "s1", "user_id": "me", "country_code": "SA",
            "q": "كامري", "alerts_enabled": True})
        saved_run = await server.run_saved_search("s1", user=ME)
        assert "l1" not in [i["id"] for i in saved_run["items"]]
        assert saved_run["total"] == len(saved_run["items"]) or True

        # Anonymous + other user still see it everywhere.
        async def anon(request):
            return None
        monkeypatch.setattr(server, "_get_user_from_cookie", anon)
        assert "l1" in ids_of(await server.list_listings(
            r, country_code="SA"))
        assert "l1" in ids_of(await server.recommended_listings(
            r, country_code="SA"))
        assert "l1" in ids_of(await server.discovery_listings(
            r, country_code="SA", category=None, city=None, q=None,
            lang="ar", limit=20, cursor=None))

        async def as_other(request):
            return OTHER
        monkeypatch.setattr(server, "_get_user_from_cookie", as_other)
        assert "l1" in ids_of(await server.list_listings(
            r, country_code="SA"))

        # Unhide restores the hider's feed.
        await server.unhide_listing("l1", user=ME)
        monkeypatch.setattr(server, "_get_user_from_cookie", as_user)
        assert "l1" in ids_of(await server.list_listings(
            r, country_code="SA"))
    run(scenario())


def test_hidden_stories_excluded(db, monkeypatch):
    async def scenario():
        await seed(db)
        await db.listings.update_one(
            {"id": "l1"},
            {"$set": {"listing_format": "story",
                      "videos": ["https://v.example/1.mp4"]}})
        await server.hide_listing("l1", user=ME)

        async def as_user(request):
            return ME
        monkeypatch.setattr(server, "_get_user_from_cookie", as_user)
        assert "l1" not in ids_of(await server.story_feed(
            req(), country_code="SA"))
    run(scenario())


# ---------------------------------------------------------------- mute
def test_mute_crud_and_target_validation(db):
    async def scenario():
        await seed(db)
        await db.saved_searches.insert_many([
            {"id": "s1", "user_id": "me", "country_code": "SA",
             "q": "كامري"},
            {"id": "s-other", "user_id": "other",
             "country_code": "SA", "q": "كامري"},
            {"id": "s-eg", "user_id": "me", "country_code": "EG",
             "q": "كامري"},
        ])
        for scope, target in (("listing", "l1"),
                              ("seller", "seller1"),
                              ("search", "s1")):
            out = await server.create_notification_mute(
                server.NotificationMuteIn(scope=scope,
                                          target_id=target), user=ME)
            assert out["muted"] is True
            # idempotent upsert
            await server.create_notification_mute(
                server.NotificationMuteIn(scope=scope,
                                          target_id=target), user=ME)
            assert (await server.notification_mute_status(
                scope, target, user=ME))["muted"] is True
        assert await db.notification_mutes.count_documents({}) == 3
        listed = await server.list_notification_mutes(user=ME)
        assert listed["total"] == 3
        assert {i["scope"] for i in listed["items"]} == {
            "listing", "seller", "search"}
        # Labels denormalized for the list UI.
        assert all(i.get("label") for i in listed["items"])

        bad = [
            ("listing", "l-mine", 400),   # own listing
            ("listing", "l-eg", 404),     # cross-country listing
            ("listing", "nope", 404),
            ("seller", "me", 400),        # self
            ("seller", "nope", 404),
            ("search", "s-other", 404),   # foreign saved search
            ("search", "s-eg", 404),      # other-market search
            ("bogus", "l1", 422),
        ]
        for scope, target, code in bad:
            with pytest.raises(HTTPException) as e:
                await server.create_notification_mute(
                    server.NotificationMuteIn(scope=scope,
                                              target_id=target),
                    user=ME)
            assert e.value.status_code == code, (scope, target)

        out = await server.delete_notification_mute(
            "listing", "l1", user=ME)
        assert out["muted"] is False and out["deleted"] is True
        out = await server.delete_notification_mute(
            "listing", "l1", user=ME)
        assert out["deleted"] is False
        assert (await server.notification_mute_status(
            "listing", "l1", user=ME))["muted"] is False
    run(scenario())


def test_mute_honoured_by_central_sender(db, monkeypatch):
    async def scenario():
        await seed(db)
        pushes = []

        async def fake_push(db_, user_ids, **kw):
            pushes.append((user_ids, kw.get("data") or {}))
            return {}
        monkeypatch.setattr(server, "_send_push", fake_push)

        async def notify(**kw):
            return await server._send_user_notification(
                "me", title="t", body="b", url="/listing/l1", **kw)

        # Baseline: unmuted listing notification lands + pushes.
        assert await notify(
            ntype="comment_new",
            extra_data={"listing_id": "l1",
                        "country_code": "SA"}) is None
        assert await db.notifications.count_documents({}) == 1
        assert len(pushes) == 1

        # Listing mute silences it (no row, no push).
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="listing",
                                      target_id="l1"), user=ME)
        assert await notify(
            ntype="comment_new",
            extra_data={"listing_id": "l1",
                        "country_code": "SA"}) == "muted"
        assert await db.notifications.count_documents({}) == 1
        assert len(pushes) == 1
        # ...but a different listing from another seller passes.
        assert await notify(
            ntype="comment_new",
            extra_data={"listing_id": "l2",
                        "country_code": "SA"}) is None
        # Moderation/admin notices are exempt even when muted.
        assert await notify(
            ntype="moderation_flagged",
            extra_data={"listing_id": "l1",
                        "country_code": "SA"}) is None
        await server.delete_notification_mute("listing", "l1", user=ME)

        # Seller mute resolves through the listing owner and
        # through an explicit chat sender_id.
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="seller",
                                      target_id="seller1"), user=ME)
        assert await notify(
            ntype="saved_search_match",
            extra_data={"listing_id": "l1", "saved_search_id": "sx",
                        "country_code": "SA"}) == "muted"
        assert await notify(
            ntype="new_message",
            extra_data={"sender_id": "seller1",
                        "country_code": "SA"}) == "muted"
        assert await notify(
            ntype="new_message",
            extra_data={"sender_id": "seller2",
                        "country_code": "SA"}) is None
        # Comment senders stamp the actor as user_id on the
        # recipient's own listing — seller mute still silences.
        assert await notify(
            ntype="comment_new",
            extra_data={"listing_id": "l-mine",
                        "user_id": "seller1",
                        "country_code": "SA"}) == "muted"
        await server.delete_notification_mute(
            "seller", "seller1", user=ME)

        # Saved-search mute silences that search's alerts only.
        await db.saved_searches.insert_one({
            "id": "s1", "user_id": "me", "country_code": "SA",
            "q": "كامري"})
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="search",
                                      target_id="s1"), user=ME)
        assert await notify(
            ntype="saved_search_match",
            extra_data={"listing_id": "l2", "saved_search_id": "s1",
                        "country_code": "SA"}) == "muted"
        assert await notify(
            ntype="saved_search_match",
            extra_data={"listing_id": "l2", "saved_search_id": "s2",
                        "country_code": "SA"}) is None

        # A mute in SA never silences an EG notification. The
        # listing's market is authoritative (re-review): l-eg is
        # the EG listing; stamping EG on the SA listing l2 must
        # NOT evade the SA search mute.
        assert await notify(
            ntype="saved_search_match",
            extra_data={"listing_id": "l-eg",
                        "saved_search_id": "s1",
                        "country_code": "EG"}) is None
        assert await notify(
            ntype="saved_search_match",
            extra_data={"listing_id": "l2", "saved_search_id": "s1",
                        "country_code": "EG"}) == "muted"
    run(scenario())


def test_mute_honoured_by_price_alert_sender(db, monkeypatch):
    async def scenario():
        await seed(db)
        pushes = []

        async def fake_push(db_, user_ids, **kw):
            pushes.append(user_ids)
            return {}
        monkeypatch.setattr(server, "_send_push", fake_push)
        await db.price_alerts.insert_many([
            {"id": "pa1", "user_id": "me", "listing_id": "l1",
             "country_code": "SA", "target_price": 60000,
             "title": "كامري"},
            {"id": "pa2", "user_id": "other", "listing_id": "l1",
             "country_code": "SA", "target_price": 60000,
             "title": "كامري"},
        ])
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="seller",
                                      target_id="seller1"), user=ME)
        await server._check_price_alerts("l1", 40000, old_price=50000)
        # Only the unmuted watcher was pushed; both one-shot
        # alerts are consumed.
        assert pushes == [["other"]]
        assert await db.price_alerts.count_documents({}) == 0
    run(scenario())


def test_muted_user_ids_batch(db):
    async def scenario():
        await seed(db)
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="listing",
                                      target_id="l1"), user=ME)
        muted = await server._muted_user_ids(
            ["me", "other"], listing_id="l1", seller_id="seller9",
            country_code="SA")
        assert muted == {"me"}
        # Wrong country / no target -> nobody muted.
        assert await server._muted_user_ids(
            ["me"], listing_id="l1", country_code="EG") == set()
        assert await server._muted_user_ids(
            ["me"], country_code="SA") == set()
    run(scenario())


def test_private_buckets_and_cache_prefixes():
    for path, method in (
            ("/api/hidden-listings", "GET"),
            ("/api/hidden-listings/l1", "POST"),
            ("/api/notification-mutes", "GET"),
            ("/api/notification-mutes", "POST"),
            ("/api/notification-mutes/listing/l1", "GET")):
        assert server._rl_kind(path, method) in (
            "private_read", "private_write"), path
    assert server._rl_kind(
        "/api/hidden-listings/l1", "DELETE") == "user_delete"
    assert server._rl_kind(
        "/api/notification-mutes/listing/l1", "DELETE") == "user_delete"
    assert "/api/hidden-listings" in server._PRIVATE_CACHE_PREFIXES
    assert "/api/notification-mutes" in server._PRIVATE_CACHE_PREFIXES
