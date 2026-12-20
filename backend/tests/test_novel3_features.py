"""Novel completion: round-1 remaining + round-2 top-10 +
competitor partials. Pure logic + endpoint flows with fake DB.
No money moves anywhere; country isolation on every surface."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient

import novel3
import server

NOW = datetime.now(timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA", "role": "user",
          "email_verified": True, "coins_balance": 0,
          "created_at": "2020-01-01T00:00:00+00:00"}
BUYER = {"id": "buyer1", "country_code": "SA", "role": "user",
         "email_verified": True, "coins_balance": 0,
         "created_at": "2020-01-01T00:00:00+00:00"}
EGYPTIAN = {"id": "eg1", "country_code": "EG", "role": "user",
            "coins_balance": 0,
            "created_at": "2020-01-01T00:00:00+00:00"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["novel3_features"]
    monkeypatch.setattr(server, "db", mock)
    sent = []

    async def fake_notify(user_id, **kwargs):
        sent.append({"user_id": user_id, **kwargs})
        return True

    monkeypatch.setattr(server, "_send_user_notification",
                        fake_notify)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    mock.sent_notifications = sent
    for user in (SELLER, BUYER, EGYPTIAN):
        run(mock.users.insert_one({**user, "banned": False}))
    return mock


def seed(db, lid="lst1", uid="seller1", **extra):
    row = {"id": lid, "user_id": uid, "country_code": "SA",
           "title": "آيفون 15", "description": "حالة ممتازة",
           "price": 3000, "category": "phones", "city": "الرياض",
           "status": "active", "listing_mode": "standard",
           "moderation": "approved", "images": ["x.jpg"],
           "created_at": NOW.isoformat(), **extra}
    run(db.listings.insert_one(dict(row)))
    return row


# ------------------------------------------------ pure logic
def test_swap_chain_triple_only():
    rows = [
        {"id": "b", "user_id": "u2", "category": "phones",
         "city": "الرياض", "barter": {"want_category": "cars"}},
        {"id": "c", "user_id": "u3", "category": "cars",
         "city": "الرياض",
         "barter": {"want_category": "furniture"}},
        {"id": "d", "user_id": "u4", "category": "phones",
         "barter": {"want_category": "furniture"}},
    ]
    chains = novel3.find_swap_chains(
        rows, my_id="me", have_category="furniture",
        want_category="phones")
    assert len(chains) == 1
    assert chains[0]["listing_ids"] == ["b", "c"]


def test_moving_discount_escalates_and_expires():
    row = novel3.validate_moving(
        (NOW + timedelta(days=10)).isoformat(), 40, now=NOW)
    assert novel3.moving_discount_pct(row, NOW) == 0
    mid = novel3.moving_discount_pct(
        row, NOW + timedelta(days=5))
    assert 19 <= mid <= 21
    assert novel3.moving_discount_pct(
        row, NOW + timedelta(days=11)) is None
    with pytest.raises(ValueError):
        novel3.validate_moving(
            (NOW - timedelta(days=1)).isoformat(), 40, now=NOW)


def test_trust_possession_season():
    s = novel3.trust_circle_summary(["a", "b"], ["b", "c"])
    assert s["mutual_vouches"] == 1 and s["in_your_circle"]
    expired = {"possession": {"badge_expires_at":
               (NOW - timedelta(days=1)).isoformat()}}
    assert novel3.possession_renewal_state(
        expired, NOW)["renewal_due"]
    aug = datetime(2026, 8, 20, tzinfo=timezone.utc)
    assert novel3.season_for_date(aug)["key"] == "back_to_school"
    # Ramadan is never guessed from the Gregorian calendar.
    assert novel3.season_for_date(
        datetime(2026, 3, 15, tzinfo=timezone.utc))["key"] is None


def test_guardian_and_no_fee():
    hit = novel3.guardian_check(
        "حوّل عربون الآن أنا مسافر بره البلد")
    assert hit["risk"] and hit["hold_seconds"] == 10
    assert not novel3.guardian_check("متاح بكرة للمعاينة؟")["risk"]
    assert novel3.job_fee_request("ادفع رسوم توظيف للتقديم")
    bad = novel3.validate_no_fee_job(
        {"title": "وظيفة", "description": "رسوم تقديم 500",
         "custom_fields": {}})
    assert not bad["ok"]
    assert "fee_request_forbidden" in bad["problems"]
    good = novel3.validate_no_fee_job({
        "title": "محاسب", "description": "دوام كامل",
        "city": "الرياض",
        "custom_fields": {"salary_min": 5000,
                          "work_type": "full_time"}})
    assert good["ok"] and good["badge"]


def test_agreement_waitlist_dialect_intent():
    summary = novel3.agreement_summary([
        {"text": "السعر 2500 ريال"}, {"text": "فيه خدش بسيط"},
        {"text": "نتقابل عند المترو بكرة الساعة 5"}])
    assert summary["last_price_mentioned"] == 2500
    assert summary["disclosed_defects"]
    assert summary["is_contract"] is False
    assert novel3.demand_band(3)["exact"] is None
    assert novel3.demand_band(37)["exact"] == 37
    cand = novel3.dialect_candidate("عجلة", "EG", 0)
    assert cand["status"] == "pending_review"
    assert novel3.dialect_candidate("عجلة", "EG", 5) is None
    assert novel3.classify_intent("هاجي بكرة أشوفها") \
        == "ready_to_meet"
    assert novel3.classify_intent("بكام؟") == "price_only"


def test_car_timeline_relist_units_missions_story():
    result = novel3.odometer_anomalies([
        {"date": "2025-01-01", "odometer_km": 90000},
        {"date": "2025-06-01", "odometer_km": 70000}])
    assert result["warnings"][0]["code"] \
        == "odometer_decreased"
    car = {"id": "c1", "city": "الرياض", "price": 50000,
           "created_at": "2025-01-01", "status": "sold",
           "custom_fields": {"make": "تويوتا", "model": "كامري",
                             "year": 2020, "vin_masked": "****123456",
                             "odometer_km": 90000}}
    fp = novel3.car_fingerprint(car)
    hist = novel3.relist_history([car], fp)
    assert hist[0]["odometer_km"] == 90000
    unit = {"id": "u1", "user_id": "b1", "city": "القاهرة",
            "district": "نصر", "title": "شقة 3 غرف",
            "price": 100,
            "custom_fields": {"rooms": 3, "area": 120,
                              "commission_pct": 2}}
    unit2 = {**unit, "id": "u2", "user_id": "b2", "price": 110}
    groups = novel3.group_units([unit, unit2])
    assert groups[0]["count"] == 2
    assert novel3.unit_key({"title": "شقة",
                            "custom_fields": {}}) is None
    assert novel3.mission_award("close_sold", 0) == 5
    assert novel3.mission_award("close_sold", 99) == 0
    story = novel3.deal_story(
        {"final_price": 2500,
         "confirmed_at": NOW.isoformat()},
        {"category": "phones", "city": "الرياض", "price": 3000,
         "created_at": (NOW - timedelta(days=9)).isoformat()},
        consent_both=True, note="اتصل 01012345678")
    assert story["days_to_sell"] == 9
    assert "01012345678" not in story["note"]
    assert novel3.deal_story({}, {}, consent_both=False) is None


def test_why_we_warn_reasons():
    out = novel3.why_we_warn(
        {"price": 100, "images": []},
        {"created_at": NOW.isoformat()}, median_price=1000,
        now=NOW)
    codes = {r["code"] for r in out["reasons"]}
    assert {"new_account", "price_far_below_median",
            "no_photos", "unverified_seller"} <= codes


# ------------------------------------------------ endpoints
def test_moving_and_trust_and_renewals(db):
    seed(db)
    resp = Response()
    out = run(server.set_moving_mode(
        "lst1", server.MovingModeIn(
            deadline=(NOW + timedelta(days=14)).isoformat(),
            max_discount_pct=30), resp, user=SELLER))
    assert out["label"]["mode"] == "leaving_moving"
    with pytest.raises(HTTPException):
        run(server.set_moving_mode(
            "lst1", server.MovingModeIn(
                deadline=(NOW + timedelta(days=14)).isoformat(),
                max_discount_pct=30), resp, user=EGYPTIAN))
    run(server.trust_vouch(server.VouchIn(user_id="buyer1"),
                           resp, user=SELLER))
    # buyer vouches seller; seller's circle vs buyer listing:
    seed(db, lid="lst2", uid="buyer1")
    circle = run(server.listing_trust_circle(
        "lst2", resp, user=SELLER))
    assert circle["seller_id"] == "buyer1"
    renewals = run(server.possession_renewals(resp, user=SELLER))
    assert any(i["listing_id"] == "lst1"
               for i in renewals["items"])


def test_guardian_waitlist_empty_search(db):
    resp = Response()
    hit = run(server.chat_guardian(
        server.GuardianIn(
            text="ابعت رمز التحقق اللي وصلك",
            action="i_understand_continue"), resp, user=BUYER))
    assert hit["risk"] and hit["logged"]
    run(server.waitlist_create(
        server.WaitlistIn(category="phones", max_price=2000,
                          city="الرياض"), resp, user=BUYER))
    demand = run(server.waitlist_demand(
        "phones", resp, city="الرياض", user=SELLER))
    assert demand["exact"] is None  # 1 waiter: banded, private
    empty = run(server.empty_search(
        server.EmptySearchIn(term="عجلة", result_count=0),
        resp, user=BUYER))
    assert empty["recorded_for_review"]


def test_agreement_and_inbox(db):
    resp = Response()
    convo = "_".join(sorted(["seller1", "buyer1"]))
    run(db.messages.insert_one({
        "id": "m1", "convo_id": convo, "sender_id": "buyer1",
        "receiver_id": "seller1", "country_code": "SA",
        "listing_id": "lst1", "text": "هاجي بكرة، السعر 2500؟",
        "ts": NOW.isoformat()}))
    run(db.conversations.insert_one({
        "id": convo, "participants": ["buyer1", "seller1"],
        "country_code": "SA", "listing_id": "lst1",
        "last_ts": NOW.isoformat(), "unread_seller1": 1}))
    summary = run(server.agreement_summary(
        "buyer1", resp, listing_id="lst1", user=SELLER))
    assert summary["last_price_mentioned"] == 2500
    run(server.agreement_confirm(
        server.AgreementConfirmIn(other_user_id="buyer1",
                                  listing_id="lst1"),
        resp, user=SELLER))
    done = run(server.agreement_confirm(
        server.AgreementConfirmIn(other_user_id="seller1",
                                  listing_id="lst1"),
        resp, user=BUYER))
    assert done["both_confirmed"]
    inbox = run(server.inbox_intents(resp, user=SELLER))
    assert inbox["items"][0]["intent"] == "ready_to_meet"


def test_mission_follower_offer_why_warn(db):
    seed(db, status="sold")
    resp = Response()
    out = run(server.mission_claim(
        "close_sold",
        server.MissionClaimIn(evidence_ref="lst1"),
        resp, user=SELLER))
    assert out["coins_awarded"] == 5
    with pytest.raises(HTTPException):  # same evidence twice
        run(server.mission_claim(
            "close_sold",
            server.MissionClaimIn(evidence_ref="lst1"),
            resp, user=SELLER))
    seed(db, lid="lst9")
    run(db.follows.insert_one(
        {"follower_id": "buyer1", "seller_id": "seller1",
         "country_code": "SA"}))
    offer = run(server.follower_offer(
        "lst9", server.FollowerOfferIn(discount_pct=10),
        resp, user=SELLER))
    assert offer["followers_notified"] == 1
    warn = run(server.why_we_warn("lst9", resp, user=BUYER))
    assert "reasons" in warn


def test_deal_story_needs_both_consents(db):
    seed(db, status="sold")
    run(db.deal_confirmations.insert_one({
        "id": "deal1", "country_code": "SA",
        "listing_id": "lst1", "seller_id": "seller1",
        "buyer_id": "buyer1", "status": "confirmed",
        "final_price": 2800, "consent_public": {},
        "confirmed_at": NOW.isoformat()}))
    resp = Response()
    first = run(server.deal_story_create(
        "deal1", server.DealStoryIn(note="بيع سريع"),
        resp, user=SELLER))
    assert not first["published"]
    second = run(server.deal_story_create(
        "deal1", server.DealStoryIn(note="بيع سريع"),
        resp, user=BUYER))
    assert second["published"]
    stories = run(server.deal_stories_list(resp, user=BUYER))
    assert len(stories["items"]) == 1
    assert "seller1" not in str(stories["items"][0])


def test_rate_buckets_novel3():
    assert server._rl_kind("/api/waitlist", "POST") == "novel2"
    assert server._rl_kind(
        "/api/listings/x/moving-mode", "GET") == "private_read"
    assert server._rl_kind("/api/missions", "GET") \
        == "private_read"


def test_no_fee_job_enforced_at_posting():
    # Fee request in text is rejected for any job post.
    with pytest.raises(HTTPException) as exc:
        server._enforce_no_fee_job(
            "jobs", {"post_type": "offer", "salary_min": 5000},
            "مطلوب موظف", "ادفع رسوم توظيف ٥٠٠ أولا", None, "الرياض")
    assert exc.value.status_code == 422
    # Employer offer without disclosed salary is rejected.
    with pytest.raises(HTTPException):
        server._enforce_no_fee_job(
            "jobs", {"post_type": "offer"}, "مطلوب موظف",
            "وظيفة ممتازة", None, "الرياض")
    # Offer with salary + city passes; seeker needs no salary;
    # non-jobs are untouched.
    server._enforce_no_fee_job(
        "jobs", {"post_type": "offer", "salary_min": 5000},
        "مطلوب موظف", "وظيفة ممتازة", None, "الرياض")
    server._enforce_no_fee_job(
        "jobs", {"post_type": "seeker"}, "أبحث عن عمل",
        "خبرة خمس سنوات", None, None)
    server._enforce_no_fee_job(
        "cars", {}, "سيارة", "رسوم توظيف", None, None)


def test_car_timeline_put_appends_entries(db):
    seed(db)
    resp = Response()
    run(server.car_timeline_put(
        "lst1", server.CarTimelineIn(entries=[
            {"date": "2026-01-01", "odometer_km": 90000}]),
        resp, user=SELLER))
    out = run(server.car_timeline_put(
        "lst1", server.CarTimelineIn(entries=[
            {"date": "2026-06-01", "odometer_km": 95000}]),
        resp, user=SELLER))
    assert len(out["entries"]) == 2
    # Re-adding the same reading does not duplicate it.
    out = run(server.car_timeline_put(
        "lst1", server.CarTimelineIn(entries=[
            {"date": "2026-06-01", "odometer_km": 95000}]),
        resp, user=SELLER))
    assert len(out["entries"]) == 2


def test_huge_or_nonfinite_numbers_never_crash_pure_helpers():
    huge = 10 ** 400
    inf = float("inf")
    deadline = (NOW + timedelta(days=10)).isoformat()
    start = (NOW - timedelta(days=1)).isoformat()
    end = (NOW + timedelta(days=9)).isoformat()
    row = {"started_at": start, "deadline": end,
           "max_discount_pct": huge}
    for bad in (lambda: novel3.validate_moving(deadline, huge),
                lambda: novel3.validate_waitlist("cars", huge),
                lambda: novel3.validate_follower_offer(huge, 24),
                lambda: novel3.validate_follower_offer(10, inf)):
        with pytest.raises(ValueError):
            bad()
    assert novel3.moving_discount_pct(row) == 0.0
    label = novel3.moving_public_label(
        {**row, "max_discount_pct": 20}, huge)
    assert "effective_price" not in label
    assert novel3.demand_band(inf) == {"band": "0-4",
                                       "exact": None}
    assert novel3.inbox_sort_key(
        {"intent": "general", "unread": inf})[1] == 0
    assert novel3.unit_key(
        {"custom_fields": {"rooms": 3, "area": huge},
         "title": "flat", "city": "x"}) is None
    assert novel3.mission_award("fast_reply", inf) == 0
    seller = {"phone_verified": True}
    listing = {"price": huge, "images": ["a"]}
    codes = [r["code"] for r in
             novel3.why_we_warn(listing, seller, 1000)["reasons"]]
    assert "price_far_below_median" not in codes
    codes = [r["code"] for r in novel3.why_we_warn(
        {"price": 100, "images": ["a"]}, seller,
        huge)["reasons"]]
    assert "price_far_below_median" not in codes
    summary = novel3.agreement_summary(
        [{"text": "السعر " + "9" * 400 + " ريال"}])
    assert summary["last_price_mentioned"] is None
    # Normal paths unchanged.
    assert novel3.validate_moving(
        deadline, 20)["max_discount_pct"] == 20.0
    assert novel3.validate_waitlist(
        "cars", 5000)["max_price"] == 5000.0
    assert novel3.validate_follower_offer(10, 24) == {
        "discount_pct": 10.0, "hours": 24}
    assert novel3.demand_band(7) == {"band": None, "exact": 7}
    assert novel3.mission_award("fast_reply", 0) == 3
