"""Free trust/seller improvements: pre-publish duplicate warning
(own listings only), honest profile completeness, stale-listing
needs-attention reasons. No payments anywhere."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import Response
from mongomock_motor import AsyncMongoMockClient

import seller_ops as so
import server

NOW = datetime(2026, 12, 30, tzinfo=timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA", "role": "user",
          "name": "Ahmed", "phone_verified": True}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["imp_trust"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def test_duplicate_arabic_folding_and_digits():
    draft = {"title": "ايفون ١٥ برو ماكس 256", "category": "phones",
             "price": 3000, "city": "الرياض"}
    own = [{"id": "a", "title": "آيفون 15 برو ماكس 256 للبيع",
            "category": "phones", "price": 3100, "city": "الرياض",
            "status": "active"}]
    out = so.duplicate_candidates(draft, own)
    assert len(out) == 1 and out[0]["similarity"] == 100
    assert "same_title" in out[0]["reasons"]
    assert "close_price" in out[0]["reasons"]


def test_duplicate_never_warns_other_category_or_dead_rows():
    draft = {"title": "تويوتا كامري 2022 فل كامل", "category": "cars",
             "price": 90000}
    own = [
        {"id": "sold", "title": "تويوتا كامري 2022 فل كامل",
         "category": "cars", "status": "sold"},
        {"id": "paused", "title": "تويوتا كامري 2022 فل كامل",
         "category": "cars", "status": "paused"},
        {"id": "othercat", "title": "تويوتا كامري 2022 فل كامل",
         "category": "toys", "status": "active"},
        {"id": "self", "title": "تويوتا كامري 2022 فل كامل",
         "category": "cars", "status": "active"},
    ]
    assert so.duplicate_candidates(
        {**draft, "listing_id": "self"}, own) == []


def test_duplicate_similar_needs_price_or_city_anchor():
    draft = {"title": "كنبة جلد بني كبيرة مريحة", "category": "furniture",
             "price": 1000, "city": "جدة"}
    far = [{"id": "x", "title": "كنبة جلد بني صغيرة",
            "category": "furniture", "price": 5000, "city": "الدمام",
            "status": "active"}]
    assert so.duplicate_candidates(draft, far) == []
    near = [{**far[0], "city": "جدة"}]
    out = so.duplicate_candidates(draft, near)
    assert len(out) == 1 and "same_city" in out[0]["reasons"]


def test_duplicate_short_title_and_garbage_safe():
    assert so.duplicate_candidates({"title": "سيارة"}, [
        {"id": "a", "title": "سيارة", "status": "active"}]) == []
    assert so.duplicate_candidates(None, None) == []
    assert so.duplicate_candidates({"title": 5}, [None, "x"]) == []


def test_profile_completeness_honest_facts_only():
    empty = so.profile_completeness({})
    assert empty["score"] == 0 and len(empty["missing"]) == 6
    full = so.profile_completeness({
        "avatar_url": "https://x/y.jpg", "name": "Ahmed",
        "city": "Riyadh", "phone_verified": True,
        "bio": "بائع سيارات مستعملة منذ سنوات طويلة",
        "email_verified": True})
    assert full["score"] == 100 and full["missing"] == []
    # Truthy-but-not-True verification flags never count.
    fake = so.profile_completeness(
        {"phone_verified": "yes", "email_verified": 1})
    assert fake["score"] == 0


def test_attention_reasons():
    old = {"status": "active", "moderation": "approved",
           "created_at": (NOW - timedelta(days=20)).isoformat(),
           "views": 3, "quality_score": 40, "images": ["a"]}
    assert so.attention_reasons(old, NOW) == [
        "stale_low_views", "low_quality", "few_photos"]
    fresh = {**old, "created_at": NOW.isoformat(), "views": 500,
             "quality_score": 90, "images": ["a", "b", "c"]}
    assert so.attention_reasons(fresh, NOW) == []
    assert so.attention_reasons({**old, "status": "sold"}, NOW) == []
    assert so.attention_reasons(
        {**old, "expires_at": (NOW - timedelta(days=1)).isoformat()},
        NOW) == []


def test_duplicate_endpoint_own_country_only(db):
    async def seed():
        await db.listings.insert_many([
            {"id": "mine", "user_id": "seller1", "country_code": "SA",
             "title": "ايفون 15 برو ماكس 256", "category": "phones",
             "price": 3000, "status": "active",
             "created_at": NOW.isoformat()},
            {"id": "theirs", "user_id": "other", "country_code": "SA",
             "title": "ايفون 15 برو ماكس 256", "category": "phones",
             "price": 3000, "status": "active",
             "created_at": NOW.isoformat()},
            {"id": "foreign", "user_id": "seller1",
             "country_code": "EG",
             "title": "ايفون 15 برو ماكس 256", "category": "phones",
             "price": 3000, "status": "active",
             "created_at": NOW.isoformat()},
        ])
    run(seed())
    body = server.DuplicateCheckIn(
        title="ايفون 15 برو ماكس 256", category="phones",
        price=3050, country_code="SA")
    out = run(server.listing_duplicate_check(
        body, Response(), user=dict(SELLER)))
    assert [m["id"] for m in out["matches"]] == ["mine"]


def test_dashboard_carries_completeness_and_attention(db):
    async def seed():
        await db.listings.insert_one({
            "id": "stale1", "user_id": "seller1", "country_code": "SA",
            "title": "كنبة قديمة", "category": "furniture",
            "status": "active", "moderation": "approved",
            "created_at": (datetime.now(timezone.utc)
                           - timedelta(days=30)).isoformat(),
            "views": 2, "quality_score": 30, "images": []})
    run(seed())
    out = run(server.seller_dashboard(
        Response(), country_code="SA", user=dict(SELLER)))
    assert out["profile_completeness"]["score"] == 40
    attention = out["action_lists"]["needs_attention"]
    assert [r["id"] for r in attention] == ["stale1"]
    assert "stale_low_views" in attention[0]["reasons"]
