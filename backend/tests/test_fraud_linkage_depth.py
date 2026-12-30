"""Fraud depth: account linkage (shared phone/IP-hash/listing
fingerprint/canonical e-mail), deep similarity, human review only.

Privacy pins: outputs and stored review rows contain signal kinds,
points, counts and ids only — never raw phone/e-mail/IP and never a
hash value. No-auto-ban pins: enqueue/decide never touch users.
"""
import asyncio
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import fraud_detection
import fraud_linkage as fl
import server


def run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------- canonical
@pytest.mark.parametrize("raw,cc,expected", [
    ("+966 55 123 4567", "SA", "966551234567"),
    ("00966551234567", "SA", "966551234567"),
    ("0551234567", "SA", "966551234567"),
    ("551234567", "SA", "966551234567"),
    ("+9660551234567", "SA", "966551234567"),
    ("٠٥٥١٢٣٤٥٦٧", "SA", "966551234567"),
    ("01012345678", "EG", "201012345678"),
    ("123", "SA", None),
    (None, "SA", None),
    (966551234567, "SA", None),
])
def test_canonical_phone(raw, cc, expected):
    assert fl.canonical_phone(raw, cc) == expected


@pytest.mark.parametrize("raw,expected", [
    ("Ahmed.Saleh+shop@GoogleMail.com", "ahmedsaleh@gmail.com"),
    ("ahmedsaleh@gmail.com", "ahmedsaleh@gmail.com"),
    ("a.h.m.e.d+1@gmail.com", "ahmed@gmail.com"),
    ("User+tag@Outlook.com", "user@outlook.com"),
    ("user.name@outlook.com", "user.name@outlook.com"),
    ("x_123@x.local", None),
    ("not-an-email", None),
    ("a@@b.com", None),
    (None, None),
])
def test_canonical_email(raw, expected):
    assert fl.canonical_email(raw) == expected


def test_signal_hash_domain_separated_and_keyed(monkeypatch):
    monkeypatch.setenv("FRAUD_LINKAGE_HASH_KEY", "test-key-1")
    a = fl.signal_hash("phone", "966551234567")
    assert a == fl.signal_hash("phone", "966551234567")
    assert a != fl.signal_hash("email", "966551234567")
    monkeypatch.setenv("FRAUD_LINKAGE_HASH_KEY", "test-key-2")
    assert a != fl.signal_hash("phone", "966551234567")
    assert "966551234567" not in a


# ------------------------------------------------------- deep similarity
def listing(**kw):
    base = {"id": "l1", "user_id": "u1", "title": "تويوتا كامري 2022 فل كامل",
            "description": "سيارة نظيفة جدا ماشية ٥٠ الف صيانة وكالة "
                           "للتواصل 0551234567",
            "category": "cars", "subcategory": "sedan", "price": 90000,
            "city_id": "riyadh", "country_code": "SA",
            "images": ["https://res.cloudinary.com/x/upload/v1/car1.jpg"],
            "media_hashes": [{"url_hash": "uh1", "dhash": "ff00ff00ff00ff00"}],
            "status": "active", "moderation": "approved"}
    base.update(kw)
    return base


def test_similarity_identical_fingerprint():
    sim = fl.listing_similarity(listing(), listing(id="l2", user_id="u2"))
    assert sim["score"] == 1.0 and sim["fingerprint_match"] is True
    assert sim["near_duplicate"] is True


def test_similarity_reworded_repost_is_deep():
    other = listing(
        id="l2", user_id="u2",
        title="كامري تويوتا موديل 2022 فل أوبشن",
        description="سيارة نظيفه ماشيه 50 الف صيانه وكاله للتواصل 0551234567",
        price=88000,
        images=["https://res.cloudinary.com/x/upload/w_800/v9/car1.jpg"])
    sim = fl.listing_similarity(listing(), other)
    assert sim["fingerprint_match"] is False
    assert sim["score"] >= 0.6, sim
    assert sim["parts"]["media"] > 0 and sim["parts"]["price"] > 0.9


def test_similarity_unrelated_and_cross_category_capped():
    other = listing(id="l2", title="شقة للإيجار حي النرجس",
                    description="ثلاث غرف وصالة قريبة من الجامعة",
                    category="realestate", price=30000, media_hashes=[],
                    images=[])
    sim = fl.listing_similarity(listing(), other)
    assert sim["score"] <= 0.49 and sim["near_duplicate"] is False


def test_embedded_contact_hashes_match_across_formats():
    a = fl.embedded_contact_hashes(listing())
    b = fl.embedded_contact_hashes(listing(
        description="للتواصل +966 55 123 4567 أو Shop+1@Gmail.com"))
    c = fl.embedded_contact_hashes(listing(
        description="ايميل shop@gmail.com"))
    assert a & b  # same phone, different format
    assert b & c  # same canonical gmail
    assert all(len(h) == 64 for h in a | b | c)


# ------------------------------------------------------------- linkage
@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["fraud_link"]
    monkeypatch.setattr(server, "db", mock)
    return mock


ADMIN = {"id": "adm", "role": "admin", "country_code": "SA",
         "name": "Admin"}


async def seed(db):
    now = datetime.now(timezone.utc).isoformat()
    await db.users.insert_many([
        {"id": "target", "name": "Target", "role": "user",
         "country_code": "SA", "email": "ahmed.saleh+shop@gmail.com",
         "phone": "0551234567", "phone_full": "+966551234567",
         "coins_network_hash": "net-hash-1",
         "coins_device_hash": "dev-hash-1", "created_at": now,
         "verified": False, "banned": False},
        # Same operator: canonical gmail twin + same phone variant +
        # same device hash.
        {"id": "twin", "name": "Twin", "role": "user",
         "country_code": "SA", "email": "ahmedsaleh@googlemail.com",
         "phone": "551234567", "phone_full": "00966551234567",
         "coins_network_hash": "net-hash-9",
         "coins_device_hash": "dev-hash-1", "created_at": now,
         "verified": False, "banned": False},
        # Only shares the network (carrier NAT): below threshold.
        {"id": "neighbour", "name": "Neighbour", "role": "user",
         "country_code": "SA", "email": "someone@outlook.com",
         "phone_full": "+966559999999",
         "coins_network_hash": "net-hash-1",
         "coins_device_hash": "dev-hash-2", "created_at": now,
         "verified": True, "banned": False},
        # Listing copier: identical fingerprint + media + identifier.
        {"id": "copier", "name": "Copier", "role": "user",
         "country_code": "SA", "email": "copier@outlook.com",
         "phone_full": "+966558888888", "created_at": now,
         "verified": False, "banned": False},
        {"id": "clean", "name": "Clean", "role": "user",
         "country_code": "SA", "email": "clean@outlook.com",
         "phone_full": "+966557777777", "created_at": now,
         "verified": True, "banned": False},
    ])
    await db.listings.insert_many([
        listing(id="own1", user_id="target", created_at=now,
                identifiers={"imei": {"hash": "imei-hash-1"}}),
        listing(id="copy1", user_id="copier", created_at=now,
                identifiers={"imei": {"hash": "imei-hash-1"}}),
        listing(id="clean1", user_id="clean", created_at=now,
                title="هيونداي النترا 2020",
                description="حالة جيدة للبيع في جدة",
                price=45000, city_id="jeddah", media_hashes=[],
                images=[]),
    ])
    await db.auth_sessions.insert_many([
        {"id": "s1", "user_id": "target", "ip": "203.0.113.10"},
        {"id": "s2", "user_id": "neighbour", "ip": "203.0.113.99"},
    ])


def test_link_accounts_signals_privacy_and_threshold(db):
    async def scenario():
        await seed(db)
        out = await fl.link_accounts(db, "target")
        assert out["auto_ban"] is False
        assert out["action"] == "human_review_only"
        by_id = {i["user_id"]: i for i in out["items"]}
        assert set(by_id) == {"twin", "copier"}  # neighbour/clean out
        twin_codes = {s["code"] for s in by_id["twin"]["signals"]}
        assert {"shared_phone", "shared_canonical_email",
                "shared_device_hash"} <= twin_codes
        assert by_id["twin"]["score"] == 100  # 40+35+25 capped
        copier_codes = {s["code"] for s in by_id["copier"]["signals"]}
        assert {"listing_fingerprint", "media_overlap",
                "shared_identifier", "embedded_contact"} <= copier_codes
        assert by_id["copier"]["listing_pairs"][0][
            "other_listing_id"] == "copy1"
        blob = str(out)
        for raw in ("966551234567", "ahmedsaleh", "ahmed.saleh",
                    "203.0.113", "net-hash-1", "dev-hash-1",
                    "imei-hash-1", "uh1"):
            assert raw not in blob, raw
        # Weak signal alone surfaces only under a lowered threshold.
        low = await fl.link_accounts(db, "target", threshold=1)
        neighbour = {i["user_id"]: i for i in low["items"]}["neighbour"]
        assert neighbour["score"] == 15
        assert {s["code"] for s in neighbour["signals"]} == {
            "shared_network_hash"}
        assert await fl.link_accounts(db, "missing") is None

    run(scenario())


def test_review_queue_human_only_no_ban(db):
    async def scenario():
        await seed(db)
        linkage = await fl.link_accounts(db, "target")
        result = await fl.enqueue_reviews(
            db, linkage, created_by="adm")
        assert result["created"] == 2 and result["auto_ban"] is False
        again = await fl.enqueue_reviews(db, linkage, created_by="adm")
        assert again["created"] == 0 and again["updated"] == 2
        queue = await fl.list_reviews(db, status="open")
        assert queue["total"] == 2
        assert "pair_key" not in str(queue)
        review = queue["items"][0]
        decided = await fl.decide_review(
            db, review["id"], decision="confirmed_link",
            reason="same phone and device", admin_id="adm")
        assert decided["status"] == "confirmed_link"
        assert decided["auto_ban"] is False
        # Deciding again / bad decision: no-op None.
        assert await fl.decide_review(
            db, review["id"], decision="dismissed",
            reason="second decision", admin_id="adm") is None
        assert await fl.decide_review(
            db, review["id"], decision="ban",
            reason="not a decision", admin_id="adm") is None
        # Nobody was banned/restricted by any of this.
        async for user in db.users.find({}):
            assert user.get("banned") is not True
        # Dismissed pair stays dismissed at same score, reopens only
        # on materially stronger evidence.
        other = queue["items"][1]
        await fl.decide_review(db, other["id"], decision="dismissed",
                               reason="family account", admin_id="adm")
        res = await fl.enqueue_reviews(db, linkage, created_by="adm")
        assert res["skipped"] == 1
        stronger = {"user_id": "target", "items": [
            {**next(i for i in linkage["items"]
                    if i["user_id"] == other["linked_user_id"]),
             "score": 100}]}
        if other["score"] < 85:
            res = await fl.enqueue_reviews(
                db, stronger, created_by="adm")
            assert res["updated"] == 1
            row = await db.fraud_link_reviews.find_one(
                {"id": other["id"]})
            assert row["status"] == "open"

    run(scenario())


def test_scoring_band_and_alerts_candidate(db):
    assert fraud_detection.score_signals(
        {"linked_account_score": 24})["score"] == 0
    assert fraud_detection.score_signals(
        {"linked_account_score": 25})["score"] == 10
    assert fraud_detection.score_signals(
        {"linked_account_score": 80})["score"] == 20

    async def scenario():
        await seed(db)
        linkage = await fl.link_accounts(db, "target")
        await fl.enqueue_reviews(db, linkage, created_by="adm")
        queue = await fraud_detection.alerts_queue(db, min_score=10)
        ids = {i["user_id"] for i in queue["items"]}
        assert "target" in ids  # open link case surfaces in alerts
        trace = await fraud_detection.trace_user(db, "target")
        assert trace["linked_accounts"]["total"] == 2
        codes = {b["code"] for b in trace["score"]["breakdown"]}
        assert "linked_accounts" in codes

    run(scenario())


def test_admin_endpoints_reason_audit_and_flow(db, monkeypatch):
    async def scenario():
        await seed(db)
        with pytest.raises(HTTPException) as exc:
            await server.admin_fraud_links(
                "target", reason="", user=ADMIN)
        assert exc.value.status_code == 422

        links = await server.admin_fraud_links(
            "target", reason="investigating linked accounts",
            user=ADMIN)
        assert links["total"] == 2 and links["auto_ban"] is False

        enq = await server.admin_fraud_links_enqueue(
            "target",
            server.FraudLinkEnqueueIn(
                reason="queue for human review"),
            user=ADMIN)
        assert enq["created"] == 2

        queue = await server.admin_fraud_link_reviews(
            reason="weekly link review", user=ADMIN)
        assert queue["total"] == 2
        decided = await server.admin_fraud_link_decide(
            queue["items"][0]["id"],
            server.FraudLinkDecideIn(
                decision="needs_more_info",
                reason="waiting on seller history"),
            user=ADMIN)
        assert decided["status"] == "needs_more_info"

        logs = await db.admin_logs.find({}).to_list(20)
        actions = {row["action"] for row in logs}
        assert {"fraud_links_view", "fraud_links_enqueue",
                "fraud_link_reviews_view",
                "fraud_link_needs_more_info"} <= actions

        async def broken_log(*a, **k):
            return False

        monkeypatch.setattr(server, "_admin_log", broken_log)
        with pytest.raises(HTTPException) as exc:
            await server.admin_fraud_links(
                "target", reason="valid reason here", user=ADMIN)
        assert exc.value.status_code == 503

    run(scenario())
