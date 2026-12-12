"""Independent re-review of competitor-gap batch 1 (ce162bc hide/
mute, c5fc657 safety, fb6d798 trust filters).

Locks the defects found assuming the batch was wrong: mute country
authority (recipient-country fallback silencing/leaking across
markets), mute exemptions for own-asset/account notices, caller_id
actor coverage, seller-mute cross-country probe, hidden listings on
map/neighbors, cascade orphans, chat-warning FP/FN shapes, trader
derivation honesty (seeker stale company, empty hours, bool/numeric
declared values, clause-vs-card mirroring), individual-filter
signals-outage leak, and exact /search totals.
"""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from starlette.datastructures import QueryParams

import chat_safety
import seller_filters as sf
import server


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
FUTURE = (NOW + timedelta(days=30)).isoformat()
ME = {"id": "me", "role": "user", "country_code": "SA", "name": "Me"}


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["gap_batch1_review"]
    monkeypatch.setattr(server, "db", mock)
    monkeypatch.setattr(server, "db_read", mock)
    return mock


def listing(**over):
    base = {
        "id": "l1", "slug": "listing-1", "title": "كامري نظيفة",
        "description": "وصف", "category": "cars",
        "subcategory": "cars_used", "price": 50000, "currency": "ر.س",
        "currency_code": "SAR", "city": "الرياض", "country_code": "SA",
        "status": "active", "moderation": "approved",
        "images": ["https://img.example/1.jpg"],
        "custom_fields": {"brand": "Toyota"},
        "created_at": NOW.isoformat(), "expires_at": FUTURE,
        "views": 10, "user_id": "seller1", "lat": 24.71, "lng": 46.67,
        "search_blob": "كامري نظيفه",
    }
    base.update(over)
    return base


async def seed(db):
    await db.users.insert_many([
        {"id": "me", "country_code": "SA", "name": "Me"},
        {"id": "seller1", "country_code": "SA", "name": "Seller"},
        {"id": "egseller", "country_code": "EG", "name": "EgSeller"},
        {"id": "banned1", "country_code": "SA", "name": "Banned",
         "banned": True},
    ])
    await db.listings.insert_many([
        listing(),
        listing(id="l-eg", slug="listing-eg", country_code="EG",
                city="القاهرة", currency_code="EGP",
                user_id="egseller"),
        listing(id="l-mine", slug="listing-mine", user_id="me"),
    ])


def req():
    return SimpleNamespace(
        headers={}, cookies={}, query_params=QueryParams(""),
        url=SimpleNamespace(path="/api/listings", query=""))


# ------------------------------------------------------------- mute
def test_mute_country_authority_is_listing_market(db, monkeypatch):
    async def scenario():
        await seed(db)
        pushes = []

        async def fake_push(db_, user_ids, **kw):
            pushes.append(user_ids)
            return {}
        monkeypatch.setattr(server, "_send_push", fake_push)

        async def notify(**kw):
            return await server._send_user_notification(
                "me", title="t", body="b", url="/x", **kw)

        # SA seller mute must NOT silence a notification about the
        # EG listing even when the sender stamps SA (recipient
        # fallback country) — total isolation.
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="seller",
                                      target_id="seller1"), user=ME)
        assert await notify(
            ntype="comment_new",
            extra_data={"listing_id": "l-eg",
                        "user_id": "seller1",
                        "country_code": "SA"}) is None
        # ...and an SA listing mute DOES apply when the stamped
        # country is wrong/absent (recipient switched market).
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="listing",
                                      target_id="l1"), user=ME)
        assert await notify(
            ntype="auction_outbid",
            extra_data={"listing_id": "l1"}) == "muted"
        assert await notify(
            ntype="auction_outbid",
            extra_data={"listing_id": "l1",
                        "country_code": "EG"}) == "muted"
    run(scenario())


def test_mute_exemptions_own_asset_and_account(db, monkeypatch):
    async def scenario():
        await seed(db)

        async def fake_push(db_, user_ids, **kw):
            return {}
        monkeypatch.setattr(server, "_send_push", fake_push)
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="listing",
                                      target_id="l1"), user=ME)
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="seller",
                                      target_id="seller1"), user=ME)
        for ntype in ("listing_expired", "listing_expiring",
                      "listing_stale_price", "car_document_expiry",
                      "support_reply", "job_application_status",
                      "listing_approved", "moderation_flagged"):
            out = await server._send_user_notification(
                "me", title="t", body="b", ntype=ntype, url="/x",
                extra_data={"listing_id": "l1",
                            "sender_id": "seller1",
                            "country_code": "SA"})
            assert out is None, ntype
        # Counterparty alerts stay muteable.
        out = await server._send_user_notification(
            "me", title="t", body="b", ntype="comment_new", url="/x",
            extra_data={"listing_id": "l1", "country_code": "SA"})
        assert out == "muted"
    run(scenario())


def test_mute_caller_id_actor(db, monkeypatch):
    async def scenario():
        await seed(db)

        async def fake_push(db_, user_ids, **kw):
            return {}
        monkeypatch.setattr(server, "_send_push", fake_push)
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="seller",
                                      target_id="seller1"), user=ME)
        out = await server._send_user_notification(
            "me", title="t", body="b", ntype="incoming_call",
            url="/chat",
            extra_data={"caller_id": "seller1",
                        "country_code": "SA"})
        assert out == "muted"
    run(scenario())


def test_seller_mute_cross_country_and_banned_probe(db):
    async def scenario():
        await seed(db)
        # EG-only seller: no SA presence -> 404, no name leak.
        with pytest.raises(HTTPException) as e:
            await server.create_notification_mute(
                server.NotificationMuteIn(scope="seller",
                                          target_id="egseller"),
                user=ME)
        assert e.value.status_code == 404
        with pytest.raises(HTTPException) as e:
            await server.create_notification_mute(
                server.NotificationMuteIn(scope="seller",
                                          target_id="banned1"),
                user=ME)
        assert e.value.status_code == 404
        # EG-home seller WITH an SA listing is present in SA.
        await db.listings.insert_one(listing(
            id="l-eg-in-sa", slug="x", user_id="egseller"))
        out = await server.create_notification_mute(
            server.NotificationMuteIn(scope="seller",
                                      target_id="egseller"), user=ME)
        assert out["muted"] is True
    run(scenario())


def test_hidden_excluded_from_map_and_neighbors(db, monkeypatch):
    async def scenario():
        await seed(db)
        await db.listings.insert_one(listing(
            id="l2", slug="listing-2",
            created_at=(NOW + timedelta(hours=1)).isoformat()))

        async def viewer(request):
            return {"id": "me", "country_code": "SA"}
        monkeypatch.setattr(server, "_get_user_from_cookie", viewer)
        await server.hide_listing("l1", user=ME)
        pins = await server.listings_map(
            request=req(), country_code="SA")
        assert "l1" not in {p["id"] for p in pins}
        assert "l2" in {p["id"] for p in pins}
        nb = await server.listing_neighbors(
            "l-mine", request=req(), country_code="SA")
        assert (nb["next"] or {}).get("id") != "l1"
        assert (nb["previous"] or {}).get("id") != "l1"
    run(scenario())


def test_cascade_cleans_hide_mute_rows(db):
    async def scenario():
        await seed(db)
        await server.hide_listing("l1", user=ME)
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="listing",
                                      target_id="l1"), user=ME)
        await db.saved_searches.insert_one(
            {"id": "s1", "user_id": "me", "country_code": "SA",
             "q": "كامري"})
        await server.create_notification_mute(
            server.NotificationMuteIn(scope="search",
                                      target_id="s1"), user=ME)
        deleted = await server._delete_listing_related_records("l1")
        assert deleted["hidden_listings"] == 1
        assert deleted["notification_mutes"] == 1
        await server.delete_saved_search("s1", user=ME)
        assert await db.notification_mutes.count_documents({}) == 0
    run(scenario())


# ---------------------------------------------------------- safety
def codes(text, prior=0):
    return chat_safety.warning_codes(
        chat_safety.detect_chat_safety_warnings(
            text, prior_message_count=prior))


def test_safety_false_positives_fixed():
    benign = [
        "هل يوجد توصيل؟ هذا موقعي maps.google.com/abc",
        "شوف الإعلان على haraj.com.sa/item وتوصيل متوفر",
        "رابط الإعلان example.com",
        "check my account on instagram.com/foo",
        "لا ترسل عربون لأحد، انتبه من النصب",
        "لا تشارك رمز التحقق مع أي أحد",
        "don't share your OTP with anyone",
        "never pay in advance, meet in person",
        "رقم القطعة pin 1234",
        "حوّل لي موقعك على الخريطة",
        "حول لي الصور",
        "deposit is refundable? how much deposit do you require?",
        "هل العربون مسترد؟",
        "شكرا مقدما",
    ]
    for text in benign:
        assert codes(text) == [], text


def test_safety_false_negatives_fixed():
    assert codes("ادفع من خلال هذا الرابط: example . shop") == \
        ["payment_link"]
    assert codes("example.store ادفع هنا") == ["payment_link"]
    assert codes("pay-example[dot]com ادفع") == ["payment_link"]
    assert codes("اعطيني الرقم اللي جاك برسالة") == ["otp_code"]
    assert codes("send me the 6 digit number you received") == \
        ["otp_code"]
    assert codes("شارك الرقم السري") == ["otp_code"]
    assert codes("حوّل 200 ريال مقدما عشان احجز لك") == \
        ["advance_payment"]
    assert codes("ادفع نصف المبلغ قبل الشحن") == ["advance_payment"]
    assert codes("pay half now to reserve it") == ["advance_payment"]
    assert codes("send 100 SAR first then I ship") == \
        ["advance_payment"]
    assert codes("scan this code with your bank app") == ["qr_code"]
    assert codes("كلمني على الواتس") == ["off_platform_early"]
    assert codes("رقمي واتس 0500000000") == ["off_platform_early"]
    assert codes("حوالة بنكية قبل المقابلة") == ["advance_payment"]
    assert codes("ابعت فلوس الحجز") == ["advance_payment"]
    # Advice paired with a real request still flags.
    assert codes("لا تشارك رمز التحقق مع أحد غيري، "
                 "ارسل لي رمز التحقق") == ["otp_code"]
    assert codes("لا تنتظر، ادفع عربون الآن") == ["advance_payment"]


# ---------------------------------------------------------- trader
def test_trader_derivation_honesty():
    # Job seeker with stale employer/company fields: individual.
    seeker = {"custom_fields": {
        "post_type": "seeker", "employer_type": "company",
        "company_name": "Old Co"}}
    assert sf.classify_seller_type(seeker, {}, 0)["seller_type"] == \
        "individual"
    offer = {"custom_fields": {
        "post_type": "offer", "company_name": "Co"}}
    assert sf.classify_seller_type(offer, {}, 0)["seller_type"] == \
        "trader"
    # Empty/closed hours are not a configured storefront.
    assert sf.classify_seller_type(
        {}, {"store_name": "Shop",
             "business_hours": {"sat": "", "sun": None}}, 1
    )["seller_type"] == "individual"
    assert sf.classify_seller_type(
        {}, {"store_name": "Shop",
             "business_hours": {"sat": "9-5"}}, 1
    )["seller_type"] == "trader"
    # Bool is not a declared licence; numeric licence is.
    assert sf.classify_seller_type(
        {"custom_fields": {"agent_license": True}}, {}, 0
    )["seller_type"] == "individual"
    assert sf.classify_seller_type(
        {"custom_fields": {"agent_license": 1234567}}, {}, 0
    )["seller_type"] == "trader"


def test_declared_clause_mirrors_card_classify(db):
    async def scenario():
        rows = [
            listing(id="ws", custom_fields={"seller_type": " Dealer "}),
            listing(id="numlic",
                    custom_fields={"agent_license": 1234567}),
            listing(id="seeker", category="jobs", custom_fields={
                "post_type": "seeker", "company_name": "Old Co",
                "employer_type": "company"}),
            listing(id="plain", custom_fields={}),
        ]
        await db.listings.insert_many(rows)
        clause = sf.declared_trader_clause()
        matched = {d["id"] async for d in db.listings.find(clause)}
        card = {r["id"] for r in rows
                if sf.declared_trader_basis(r)}
        assert matched == card == {"ws", "numlic"}
    run(scenario())


def test_price_photo_clause_mirrors_pure(db):
    async def scenario():
        rows = [
            listing(id="free-ws", price=500,
                    custom_fields={"price_mode": " Free "}),
            listing(id="jobs-case", category="Jobs", price=0,
                    custom_fields={"salary_min": 4000}),
            listing(id="photo2", images=["", "https://img/x.jpg"]),
            listing(id="photo-ws", images=[" "]),
            listing(id="photo-num", images=[123]),
        ]
        await db.listings.insert_many(rows)
        priced = {d["id"] async for d in db.listings.find(
            sf.has_real_price_clause())}
        assert "free-ws" not in priced
        assert "jobs-case" in priced
        assert priced == {r["id"] for r in rows
                          if sf.has_real_price(r)}
        photos = {d["id"] async for d in db.listings.find(
            sf.photo_only_clause())}
        assert photos == {"free-ws", "jobs-case", "photo2"}
    run(scenario())


def test_individual_filter_signals_outage_no_leak(db, monkeypatch):
    async def scenario():
        await seed(db)
        await db.users.update_one(
            {"id": "seller1"},
            {"$set": {"store_name": "معرض",
                      "store_description": "سيارات"}})

        # Normal path: storefront trader l1 excluded, genuine
        # individual l-mine included (seller_type resolves via
        # _seller_level_trader_ids since the set-wise rewrite, not
        # _seller_signals_map).
        query = server.public_listing_filter_for_country("SA")
        await server._apply_seller_filters(
            query, "SA", {"seller_type": "individual"})
        got = {d["id"] async for d in db.listings.find(query)}
        assert got == {"l-mine"}
        # Outage path: trader resolution failing yields an honest
        # empty result, never unchecked rows labelled individual.
        async def outage(cc):
            raise RuntimeError("signals down")
        monkeypatch.setattr(
            server, "_seller_level_trader_ids", outage)
        query = server.public_listing_filter_for_country("SA")
        await server._apply_seller_filters(
            query, "SA", {"seller_type": "individual"})
        got = {d["id"] async for d in db.listings.find(query)}
        assert got == set()
    run(scenario())


def test_search_total_is_exact_not_page_size(db):
    async def scenario():
        await seed(db)
        rows = [listing(id=f"s{i}", slug=f"s{i}",
                        title=f"كامري رقم {i}",
                        description="كامري")
                for i in range(25)]
        await db.listings.insert_many(rows)
        # Standalone /search retired POST90; exact totals now
        # locked on the live q-search surface (list_listings).
        r = req()
        # Cache identity is the URL: an empty query would read a
        # page cached by an earlier test in the same process.
        r.url.query = "q=%D9%83%D8%A7%D9%85%D8%B1%D9%8A&country_code=SA&limit=20"
        resp = await server.list_listings(
            r, q="كامري", country_code="SA", limit=20)
        body = json.loads(resp.body) if hasattr(resp, "body") else resp
        assert len(body["items"]) == 20
        # 25 seeded matches + l1/l-mine titles containing كامري.
        assert body["total"] == 27
    run(scenario())
