"""Competitor-gap batch 3, slice A: seller dashboard + quality score
+ rejection/appeal + closed report loop + reconfirmation.

Locks: country isolation on every new surface, quality computed only
from filled-in facts, rejection requires code+note, appeal once per
rejection, reporter never sees target/admin identity, reconfirming
never bumps created_at (no rank hack), and auto-expire only after an
actual prompt + grace.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient

import notification_i18n as notif
import seller_ops as so
import server
from taxonomy_validation import applicable_fields


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA", "role": "user",
          "coins_balance": 120, "coins_level": 2}
ADMIN = {"id": "admin1", "role": "admin", "country_code": "SA"}


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["seller_ops_batch3"]
    monkeypatch.setattr(server, "db", mock)
    sent = []

    async def fake_notify(user_id, **kwargs):
        sent.append({"user_id": user_id, **kwargs})
        return True

    async def fake_log(*args, **kwargs):
        return True

    monkeypatch.setattr(server, "_send_user_notification", fake_notify)
    monkeypatch.setattr(server, "_admin_log", fake_log)
    monkeypatch.setattr(server, "_refresh_listings_discovery",
                        lambda *a, **k: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)

    async def fake_clawback(*args, **kwargs):
        return None

    monkeypatch.setattr(server, "_coins_clawback_listing", fake_clawback)
    mock.sent_notifications = sent
    return mock


def listing(lid, uid="seller1", *, cc="SA", status="active",
            moderation="approved", created=None, confirmed=None,
            expires=None, **extra):
    row = {
        "id": lid, "user_id": uid, "country_code": cc,
        "title": f"Item {lid}", "description": "وصف تفصيلي",
        "price": 50000, "currency_code": "SAR",
        "category": "cars", "subcategory": "cars_used",
        "city": "الرياض", "images": ["https://img.example/x.jpg"],
        "status": status, "moderation": moderation,
        "created_at": (created or NOW).isoformat(),
        "expires_at": (expires or NOW + timedelta(days=30)).isoformat(),
        "availability_confirmed_at": (confirmed or NOW).isoformat(),
        "custom_fields": {"condition": "excellent"},
        "views": 10, "favorites": 2,
    }
    row.update(extra)
    return row


def raises(status, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == status


# ------------------------------------------------------------- quality
def test_quality_full_and_empty_and_tips():
    defs = applicable_fields("cars", "cars_used", "SA")
    primary = [f for f in defs if f.get("required")
               or f.get("prominence") == "primary"]
    real_values = {
        "brand": "toyota", "model": "camry", "trim": "le",
        "year": 2021, "kilometers": 85000,
        "transmission": "automatic", "fuel_type": "petrol",
        "body_type": "sedan", "condition": "excellent",
        "color": "white", "seller_type": "individual",
    }
    full = {
        "title": "تويوتا كامري 2021 فل كامل نظيفة",
        "description": (
            "سيارة عائلية نظيفة من الداخل والخارج صيانة دورية "
            "في الوكالة مع فواتير موثقة فحص شامل حديث بدون "
            "حوادث أو رش إطارات جديدة بطارية تحت الضمان "
            "مكيف بارد قير ومكينة بحالة ممتازة استخدام شخصي "
            "خفيف داخل المدينة سبب البيع الترقية لموديل أحدث "
            "المعاينة في حي النرجس والفحص على حساب المشتري"),
        "price": 52000,
        "category": "cars", "subcategory": "cars_used",
        "images": [f"https://img.example/{i}.jpg" for i in range(6)],
        "city": "الرياض", "district": "النرجس",
        "custom_fields": {f["key"]: real_values.get(f["key"], "value")
                          for f in primary},
    }
    out = so.quality_score(full, defs)
    assert out["score"] == 100 and out["grade"] == "excellent"
    assert out["tips"] == []
    empty = so.quality_score(
        {"title": "سيارة", "description": "للبيع", "price": 1,
         "category": "cars", "custom_fields": {}}, defs)
    assert empty["grade"] == "weak" and empty["score"] < 20
    for tip in ("add_first_photo", "lengthen_title",
                "lengthen_description", "set_real_price",
                "complete_category_fields", "add_city",
                "declare_condition"):
        assert tip in empty["tips"]
    fields = next(c for c in empty["breakdown"]
                  if c["key"] == "category_fields")
    assert "brand" in fields["missing_required"]
    assert fields["points"] <= 10  # required-missing cap
    no_cat = so.quality_score({}, [])
    assert "choose_category" in no_cat["tips"]
    cond = next(c for c in no_cat["breakdown"] if c["key"] == "condition")
    assert cond["status"] == "not_applicable" and cond["max_points"] == 0


def test_quality_price_modes_jobs_and_symbolic():
    def price_points(listing_row):
        out = so.quality_score(listing_row, [])
        return next(c for c in out["breakdown"]
                    if c["key"] == "price")["points"]
    assert price_points({"category": "cars", "price": 50000}) == 15
    assert price_points({"category": "cars", "price": 1}) == 3
    assert price_points({"category": "cars", "price": None,
                         "custom_fields": {"price_mode": "free"}}) == 10
    assert price_points({"category": "cars", "price": None,
                         "custom_fields": {
                             "price_mode": "on_request"}}) == 6
    assert price_points({"category": "jobs", "price": None,
                         "custom_fields": {"salary_min": 5000}}) == 15
    assert price_points({"category": "jobs", "price": 50000,
                         "custom_fields": {}}) == 0
    assert price_points({"category": "cars", "price": True}) == 0
    assert price_points({"category": "services", "price": None,
                         "custom_fields": {"rate": 200}}) == 15


def test_quality_endpoint_country_and_validation(db):
    async def scenario():
        out = await server.listing_quality_score(
            server.QualityScoreIn(
                title="تويوتا كامري 2021", description="وصف " * 30,
                price=50000, category="cars", subcategory="cars_used",
                images=["a", "b", "c"], city="الرياض",
                custom_fields={"condition": "excellent"}),
            Response(), user=SELLER)
        assert out["country_code"] == "SA" and out["score"] > 50
        assert {c["key"] for c in out["breakdown"]} == {
            "photos", "title", "description", "price",
            "category_fields", "location", "condition"}
    run(scenario())
    raises(409, server.listing_quality_score(
        server.QualityScoreIn(category="cars", country_code="EG"),
        Response(), user=SELLER))
    raises(422, server.listing_quality_score(
        server.QualityScoreIn(category="nope"), Response(), user=SELLER))
    raises(422, server.listing_quality_score(
        server.QualityScoreIn(category="cars",
                              subcategory="smartphones"),
        Response(), user=SELLER))
    with pytest.raises(Exception):
        server.QualityScoreIn(price=True)


def test_quality_stored_fields_and_public_scrub():
    stored = server._quality_fields(
        {"title": "تويوتا كامري 2021 فل", "description": "وصف " * 40,
         "price": 50000, "category": "cars",
         "subcategory": "cars_used", "images": [f"https://img.example/{i}.jpg" for i in range(5)],
         "city": "الرياض", "district": "النرجس",
         "custom_fields": {"condition": "excellent"}}, "SA")
    assert stored["quality_score"] > 50
    assert stored["quality_grade"] in ("excellent", "good", "fair")
    assert stored["quality_breakdown"] and "quality_tips" in stored
    item = {**stored, "rejection_reason_code": "spam",
            "rejection_reason_note": "note", "appeal_status": "pending",
            "reconfirm_prompted_at": NOW.isoformat(),
            "availability_confirmed_at": NOW.isoformat(),
            "custom_fields": {"condition": "excellent"}}
    server._attach_decision_blocks(item)
    assert item["confirmed_available_at"] is not None
    server._strip_auction_secrets(item)
    server._public_feed_scrub(item)
    for key in ("quality_score", "quality_breakdown",
                "rejection_reason_code", "rejection_reason_note",
                "appeal_status", "reconfirm_prompted_at"):
        assert key not in item
    stale = {"availability_confirmed_at":
             (NOW - timedelta(days=20)).isoformat(),
             "custom_fields": {}}
    server._attach_decision_blocks(stale)
    assert stale["confirmed_available_at"] is None


# ----------------------------------------------------------- dashboard
def test_dashboard_aggregates_isolation_blocks(db):
    async def scenario():
        await db.listings.insert_many([
            listing("active1", quality_score=80, views=100,
                    is_boosted=True,
                    boost_until=(NOW + timedelta(hours=5)).isoformat()),
            listing("active2", quality_score=60, views=50,
                    expires=NOW + timedelta(days=2),
                    confirmed=NOW - timedelta(days=20)),
            listing("pending1", moderation="pending", quality_score=40),
            listing("rejected1", status="rejected",
                    moderation="rejected",
                    rejection_reason_code="spam",
                    rejection_reason_note="مكرر",
                    rejected_at=NOW.isoformat()),
            listing("sold1", status="sold"),
            listing("expired1", status="active",
                    expires=NOW - timedelta(days=1)),
            listing("paused1", status="paused"),
            listing("eg1", cc="EG"),  # other market: excluded
            {**listing("legacy1"), "country_code": None},
            {k: v for k, v in listing("legacy2").items()
             if k != "moderation"},  # pre-moderation legacy row
            listing("other1", uid="someone-else"),
        ])
        await db.blocks.insert_one(
            {"blocker_id": "seller1", "blocked_id": "blocked-buyer"})
        await db.listing_offers.insert_many([
            {"id": "o1", "seller_id": "seller1", "buyer_id": "b1",
             "country_code": "SA", "status": "pending",
             "expires_at": (NOW + timedelta(days=1)).isoformat()},
            {"id": "o2", "seller_id": "seller1", "buyer_id": "b2",
             "country_code": "SA", "status": "pending",
             "expires_at": (NOW - timedelta(days=1)).isoformat()},
            {"id": "o3", "seller_id": "seller1",
             "buyer_id": "blocked-buyer", "country_code": "SA",
             "status": "pending",
             "expires_at": (NOW + timedelta(days=1)).isoformat()},
            {"id": "o4", "seller_id": "seller1", "buyer_id": "b3",
             "country_code": "EG", "status": "pending"},
            {"id": "o5", "seller_id": "seller1", "buyer_id": "b4",
             "country_code": "SA", "status": "accepted"},
        ])
        await db.conversations.insert_many([
            {"id": "b1_seller1", "participants": ["b1", "seller1"],
             "country_code": "SA", "unread_seller1": 3},
            {"id": "blocked-buyer_seller1",
             "participants": ["blocked-buyer", "seller1"],
             "country_code": "SA", "unread_seller1": 9},
            {"id": "eg_seller1", "participants": ["eg", "seller1"],
             "country_code": "EG", "unread_seller1": 5},
        ])
        await db.reports.insert_many([
            {"id": "r1", "reported_user_id": "seller1",
             "country_code": "SA", "status": "open",
             "review_status": "received"},
            {"id": "r2", "reported_user_id": "seller1",
             "country_code": "SA", "status": "closed",
             "review_status": "action_taken"},
            {"id": "r3", "reported_user_id": "seller1",
             "country_code": "EG", "status": "open"},
        ])
        await db.listing_appeals.insert_one(
            {"id": "a1", "user_id": "seller1", "country_code": "SA",
             "status": "pending", "listing_id": "rejected1"})
        resp = Response()
        out = await server.seller_dashboard(resp, user=SELLER)
        assert resp.headers["Cache-Control"] == "private, no-store"
        return out
    out = run(scenario())
    counts = out["listings"]
    assert counts["total"] == 9  # EG + other seller excluded
    assert counts["active"] == 4  # + legacy1/legacy2
    assert counts["pending"] == 1 and counts["rejected"] == 1
    assert counts["sold"] == 1 and counts["expired"] == 1
    assert counts["paused"] == 1
    assert counts["views_active"] == 170
    assert counts["quality"]["average"] == 60.0
    assert counts["quality"]["scored"] == 3
    # Earned-coins featured count is on the seller dashboard.
    assert counts["featured_active"] == 1
    assert counts["expiring_soon_count"] == 1
    assert counts["reconfirm_due_count"] == 1
    assert out["offers"]["total"] == 3  # blocked + EG excluded
    assert out["offers"]["pending"] == 2
    assert out["offers"]["actionable"] == 1  # expired pending excluded
    assert out["chats"] == {"conversations": 1, "unread": 3}
    assert out["coins"]["featured_active"] == 1
    assert out["coins"]["featured_limit"] >= 1
    assert out["reports_on_my_listings"] == {
        "total": 2, "open": 1, "action_taken": 1,
        "no_violation": 0, "closed": 0}
    assert out["appeals"]["pending"] == 1
    assert out["action_lists"]["rejected"][0][
        "rejection_reason_code"] == "spam"
    assert out["action_lists"]["reconfirm_due"][0]["id"] == "active2"
    raises(409, server.seller_dashboard(
        Response(), country_code="EG", user=SELLER))


def test_dashboard_bucket_mirror():
    rows = [
        ({"status": "active", "moderation": "approved"}, "active"),
        ({"status": "active", "moderation": "pending"}, "pending"),
        ({"status": "rejected", "moderation": "approved"}, "rejected"),
        ({"status": "sold", "moderation": "rejected"}, "rejected"),
        ({"status": "sold"}, "sold"),
        ({"status": "active",
          "expires_at": (NOW - timedelta(days=1)).isoformat()}, "expired"),
        ({"status": "paused", "moderation": "pending"}, "pending"),
        ({"status": "hidden"}, "other"),
    ]
    for row, expected in rows:
        assert so.dashboard_bucket(row, NOW) == expected


# ---------------------------------------------------- rejection/appeal
def test_reject_requires_reason_and_appeal_once(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "seller1", "country_code": "SA"},
            {"id": "admin1", "role": "admin"}])
        await db.listings.insert_one(listing("live1"))
        # No reason -> 422; bogus code -> 422.
        for body in (None, server.ListingRejectIn(
                reason_code="bogus", reason_note="ملاحظة كافية")):
            with pytest.raises(HTTPException) as exc:
                await server.admin_reject("live1", ADMIN, body)
            assert exc.value.status_code == 422
        out = await server.admin_reject(
            "live1", ADMIN, server.ListingRejectIn(
                reason_code="misleading_info",
                reason_note="السعر مختلف عن الوصف 0500000000"))
        assert out["rejection_reason_code"] == "misleading_info"
        row = await db.listings.find_one({"id": "live1"}, {"_id": 0})
        assert row["status"] == "rejected"
        assert row["rejection_id"] == out["rejection_id"]
        assert "0500000000" not in row["rejection_reason_note"]
        card = server._owner_listing_card(row)
        assert card["rejection_reason_code"] == "misleading_info"
        notif_row = db.sent_notifications[-1]
        assert notif_row["template"] == "listing_rejected"
        assert notif_row["params"]["reason"] == "misleading_info"
        # Appeal: other user 403, owner ok, second appeal 409.
        with pytest.raises(HTTPException) as exc:
            await server.appeal_listing_rejection(
                "live1", server.AppealIn(message="أطلب مراجعة القرار"),
                user={"id": "intruder", "country_code": "SA"})
        assert exc.value.status_code == 403
        appeal = await server.appeal_listing_rejection(
            "live1", server.AppealIn(
                message="السعر صحيح وتم تصحيح الوصف بالكامل"),
            user=SELLER)
        assert appeal["status"] == "pending"
        with pytest.raises(HTTPException) as exc:
            await server.appeal_listing_rejection(
                "live1", server.AppealIn(message="استئناف ثانٍ مكرر هنا"),
                user=SELLER)
        assert exc.value.status_code == 409
        return appeal["appeal_id"]
    appeal_id = run(scenario())

    async def decide():
        queue = await server.admin_listing_appeals()
        assert queue["total"] == 1
        assert queue["items"][0]["listing"]["title"] == "Item live1"
        out = await server.admin_decide_appeal(
            appeal_id, server.AppealDecisionIn(decision="approve"),
            user=ADMIN)
        assert out["listing_status"] == "pending_review"
        row = await db.listings.find_one({"id": "live1"}, {"_id": 0})
        assert row["status"] == "active"
        assert row["moderation"] == "pending"  # re-review, not publish
        assert "rejection_reason_code" not in row
        with pytest.raises(HTTPException) as exc:
            await server.admin_decide_appeal(
                appeal_id, server.AppealDecisionIn(decision="deny",
                                                   reason_code="other"),
                user=ADMIN)
        assert exc.value.status_code == 409
    run(decide())


def test_appeal_deny_final_and_rate_limit(db):
    async def scenario():
        await db.listings.insert_one(listing(
            "rej1", status="rejected", moderation="rejected",
            rejection_reason_code="spam", rejection_id="rej-key-1"))
        appeal = await server.appeal_listing_rejection(
            "rej1", server.AppealIn(message="ليس إعلانًا مكررًا أبدًا"),
            user=SELLER)
        with pytest.raises(HTTPException) as exc:
            await server.admin_decide_appeal(
                appeal["appeal_id"],
                server.AppealDecisionIn(decision="deny"), user=ADMIN)
        assert exc.value.status_code == 422  # deny needs reason code
        out = await server.admin_decide_appeal(
            appeal["appeal_id"], server.AppealDecisionIn(
                decision="deny", reason_code="rejection_upheld",
                note="تم التحقق من التكرار"), user=ADMIN)
        assert out["listing_status"] == "rejected"
        row = await db.listings.find_one({"id": "rej1"}, {"_id": 0})
        assert row["appeal_status"] == "denied"
        assert row["appeal_decision_reason_code"] == "rejection_upheld"
        # Final for this rejection: no second appeal.
        with pytest.raises(HTTPException) as exc:
            await server.appeal_listing_rejection(
                "rej1", server.AppealIn(message="محاولة استئناف أخرى"),
                user=SELLER)
        assert exc.value.status_code == 409
        # Rate limit across listings.
        for i in range(3):
            await db.listing_appeals.insert_one({
                "id": f"old{i}", "user_id": "seller1",
                "listing_id": f"x{i}", "rejection_key": f"k{i}",
                "status": "denied", "created_at": NOW.isoformat()})
        await db.listings.insert_one(listing(
            "rej2", status="rejected", moderation="rejected",
            rejection_id="rej-key-2"))
        with pytest.raises(HTTPException) as exc:
            await server.appeal_listing_rejection(
                "rej2", server.AppealIn(message="استئناف جديد آخر هنا"),
                user=SELLER)
        assert exc.value.status_code == 429
    run(scenario())


def test_appeal_superseded_when_listing_moved_on(db):
    async def scenario():
        await db.listings.insert_one(listing(
            "rej1", status="rejected", moderation="rejected",
            rejection_id="k1"))
        appeal = await server.appeal_listing_rejection(
            "rej1", server.AppealIn(message="أطلب إعادة النظر بالقرار"),
            user=SELLER)
        # Seller edited instead: back to pending re-review.
        await db.listings.update_one(
            {"id": "rej1"},
            {"$set": {"status": "active", "moderation": "pending"}})
        with pytest.raises(HTTPException) as exc:
            await server.admin_decide_appeal(
                appeal["appeal_id"],
                server.AppealDecisionIn(decision="approve"), user=ADMIN)
        assert exc.value.status_code == 409
        row = await db.listing_appeals.find_one(
            {"id": appeal["appeal_id"]}, {"_id": 0})
        assert row["status"] == "superseded"
    run(scenario())


# --------------------------------------------------------- report loop
def test_report_submit_severity_sla_duplicate_mine(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "seller1", "country_code": "SA"},
            {"id": "buyer1", "country_code": "SA"},
            {"id": "eg1", "country_code": "EG"}])
        await db.listings.insert_one(listing("live1"))
        buyer = {"id": "buyer1", "country_code": "SA"}
        out = await server.submit_report(server.ReportIn(
            target_type="listing", target_id="live1",
            reason="يطلب تحويلًا قبل المعاينة", category="fraud"),
            user=buyer)
        assert out["status"] == "received"
        assert out["severity"] == "high"
        dup = await server.submit_report(server.ReportIn(
            target_type="listing", target_id="live1",
            reason="بلاغ مكرر عن نفس الإعلان"), user=buyer)
        assert dup["duplicate"] is True and dup["id"] == out["id"]
        assert dup["status"] == "received"
        with pytest.raises(HTTPException) as exc:
            await server.submit_report(server.ReportIn(
                target_type="listing", target_id="live1",
                reason="سبب آخر تمامًا هنا", category="bogus"),
                user={"id": "other", "country_code": "SA"})
        assert exc.value.status_code == 422
        mine = await server.my_reports(Response(), user=buyer)
        assert mine["total"] == 1
        view = mine["items"][0]
        assert view["status"] == "received"
        assert view["sla_target_hours"] == 24
        assert view["timeline"][0]["status"] == "received"
        assert "reported_user_id" not in view
        assert "closed_by" not in view and "target_id" not in view
        # Another reporter's list is empty; EG scope is refused.
        other = await server.my_reports(
            Response(), user={"id": "seller1", "country_code": "SA"})
        assert other["total"] == 0
        return out["id"]
    report_id = run(scenario())
    raises(409, server.my_reports(Response(), country_code="EG",
                                  user={"id": "buyer1",
                                        "country_code": "SA"}))

    async def transitions():
        out = await server.admin_report_status(
            report_id, server.ReportStatusIn(status="under_review"),
            user=ADMIN)
        assert out == {"updated": 1, "status": "under_review",
                       "outcome_code": None}
        again = await server.admin_report_status(
            report_id, server.ReportStatusIn(status="under_review"),
            user=ADMIN)
        assert again["updated"] == 0
        with pytest.raises(HTTPException) as exc:
            await server.admin_report_status(
                report_id, server.ReportStatusIn(
                    status="no_violation",
                    outcome_code="listing_removed"), user=ADMIN)
        assert exc.value.status_code == 422
        out = await server.admin_close_report(
            report_id, user=ADMIN, body=server.ReportCloseIn(
                outcome="action_taken", outcome_code="listing_removed",
                note="internal admin note"))
        assert out["status"] == "action_taken"
        mine = await server.my_reports(
            Response(), user={"id": "buyer1", "country_code": "SA"})
        view = mine["items"][0]
        assert view["status"] == "action_taken"
        assert view["outcome_code"] == "listing_removed"
        assert [e["status"] for e in view["timeline"]] == [
            "received", "under_review", "action_taken"]
        assert "internal admin note" not in str(view)
        notes = [n for n in db.sent_notifications
                 if n.get("template") == "report_status_update"]
        assert [n["params"]["status"] for n in notes] == [
            "under_review", "action_taken"]
        assert all(n["user_id"] == "buyer1" for n in notes)
        closed = await server.admin_report_status(
            report_id, server.ReportStatusIn(status="under_review"),
            user=ADMIN)
        assert closed["already_closed"] is True
    run(transitions())


def test_report_legacy_row_transition(db):
    async def scenario():
        await db.reports.insert_one({
            "id": "legacy1", "reporter_id": "buyer1",
            "target_type": "listing", "target_id": "x",
            "listing_id": "x", "reported_user_id": "seller1",
            "reason": "بلاغ قديم", "status": "open",
            "country_code": "SA",
            "created_at": (NOW - timedelta(days=2)).isoformat()})
        out = await server.admin_report_status(
            "legacy1", server.ReportStatusIn(status="under_review"),
            user=ADMIN)
        assert out["updated"] == 1
        row = await db.reports.find_one({"id": "legacy1"}, {"_id": 0})
        assert row["review_status"] == "under_review"
        assert [e["status"] for e in row["timeline"]] == [
            "received", "under_review"]
    run(scenario())


def test_report_legacy_view_and_overdue_and_severity_scan():
    legacy_open = {"id": "l1", "status": "open",
                   "created_at": (NOW - timedelta(days=10)).isoformat(),
                   "reason": "هذا احتيال واضح", "target_type": "listing",
                   "listing_id": "x", "reported_user_id": "secret"}
    view = so.report_view(legacy_open, NOW)
    assert view["status"] == "received"
    assert view["severity"] == "high"  # keyword scan
    assert view["overdue"] is True
    assert "secret" not in str(view)
    legacy_closed = {**legacy_open, "status": "closed",
                     "closed_at": NOW.isoformat()}
    view = so.report_view(legacy_closed, NOW)
    assert view["status"] == "closed"  # outcome unknown, not invented
    assert view["overdue"] is False
    assert so.report_severity("safety") == "critical"
    assert so.report_severity(None, "إعلان عادي") == "medium"
    assert so.SLA_TARGET_HOURS == {"critical": 12, "high": 24,
                                   "medium": 72, "low": 120}


# -------------------------------------------------------- reconfirmation
def test_reconfirm_due_and_still_available_and_sold(db):
    async def scenario():
        created = NOW - timedelta(days=40)
        await db.listings.insert_many([
            listing("stale1", created=created,
                    confirmed=NOW - timedelta(days=20)),
            listing("fresh1", confirmed=NOW - timedelta(days=2)),
            listing("soon1", confirmed=NOW - timedelta(days=10),
                    expires=NOW + timedelta(days=2)),
            listing("egstale", cc="EG",
                    confirmed=NOW - timedelta(days=20)),
            listing("pausedstale", status="paused",
                    confirmed=NOW - timedelta(days=20)),
        ])
        due = await server.reconfirm_due_listings(Response(), user=SELLER)
        assert {i["id"] for i in due["items"]} == {"stale1", "soon1"}
        reasons = {i["id"]: i["reason"] for i in due["items"]}
        assert reasons == {"stale1": "stale_confirmation",
                           "soon1": "expiring_soon"}
        out = await server.reconfirm_listing(
            "stale1", server.ReconfirmIn(action="still_available"),
            user=SELLER)
        assert out["ok"] is True and out["next_due_at"] > NOW.isoformat()
        row = await db.listings.find_one({"id": "stale1"}, {"_id": 0})
        # Freshness only: created_at (rank) untouched.
        assert row["created_at"] == created.isoformat()
        assert row["availability_confirmed_at"] >= NOW.isoformat()
        due = await server.reconfirm_due_listings(Response(), user=SELLER)
        assert {i["id"] for i in due["items"]} == {"soon1"}
        sold = await server.reconfirm_listing(
            "soon1", server.ReconfirmIn(action="sold"), user=SELLER)
        assert sold["action"] == "sold"
        row = await db.listings.find_one({"id": "soon1"}, {"_id": 0})
        assert row["status"] == "sold" and row["sold_at"]
        again = await server.reconfirm_listing(
            "soon1", server.ReconfirmIn(action="sold"), user=SELLER)
        assert again["already_sold"] is True
    run(scenario())
    raises(403, server.reconfirm_listing(
        "fresh1", server.ReconfirmIn(action="still_available"),
        user={"id": "intruder", "country_code": "SA"}))
    raises(409, server.reconfirm_listing(
        "egstale", server.ReconfirmIn(action="still_available"),
        user=SELLER))


def test_reconfirm_sweep_prompt_once_then_expire_after_grace(db):
    async def scenario():
        await db.listings.insert_many([
            listing("stale1", confirmed=NOW - timedelta(days=30)),
            listing("boosted1", confirmed=NOW - timedelta(days=30),
                    is_boosted=True,
                    boost_until=(NOW + timedelta(hours=3)).isoformat(),
                    reconfirm_prompted_at=(
                        NOW - timedelta(days=10)).isoformat(),
                    reconfirm_prompted_for=(
                        NOW - timedelta(days=30)).isoformat()),
            listing("prompted1", confirmed=NOW - timedelta(days=30),
                    reconfirm_prompted_at=(
                        NOW - timedelta(days=10)).isoformat(),
                    reconfirm_prompted_for=(
                        NOW - timedelta(days=30)).isoformat()),
            listing("answered1", confirmed=NOW - timedelta(days=1),
                    reconfirm_prompted_at=(
                        NOW - timedelta(days=10)).isoformat()),
        ])
        counts = await server._process_listing_lifecycle(NOW)
        assert counts["reconfirm_prompted"] == 1  # stale1 only
        # A running earned feature exempts reconfirm expiry.
        assert counts["reconfirm_expired"] == 1  # prompted1 only
        rows = {r["id"]: r async for r in db.listings.find({}, {"_id": 0})}
        assert rows["stale1"]["status"] == "active"
        assert rows["stale1"]["reconfirm_prompted_at"]
        assert rows["prompted1"]["status"] == "expired"
        assert rows["prompted1"]["expired_reason"] == \
            "reconfirmation_timeout"
        assert rows["boosted1"]["status"] == "active"
        assert rows["answered1"]["status"] == "active"
        # Second sweep: no re-prompt for the same confirmation.
        counts = await server._process_listing_lifecycle(NOW)
        assert counts["reconfirm_prompted"] == 0
        notes = [n for n in db.sent_notifications
                 if n.get("template") == "listing_reconfirm_due"]
        assert len(notes) == 1
    run(scenario())


def test_reconfirm_expire_requires_prompt():
    stale = {"status": "active", "moderation": "approved",
             "availability_confirmed_at":
                 (NOW - timedelta(days=90)).isoformat(),
             "expires_at": (NOW + timedelta(days=30)).isoformat()}
    assert so.reconfirm_due(stale, NOW)[0] is True
    assert so.reconfirm_expire_due(stale, NOW) is False
    prompted = {**stale, "reconfirm_prompted_at":
                (NOW - timedelta(days=8)).isoformat()}
    assert so.reconfirm_expire_due(prompted, NOW) is True


# ------------------------------------------------------------ plumbing
def test_rate_limit_buckets_and_templates():
    assert server._rl_kind("/api/seller/dashboard", "GET") == \
        "private_read"
    assert server._rl_kind("/api/reports/mine", "GET") == "private_read"
    assert server._rl_kind("/api/listings/reconfirm-due", "GET") == \
        "private_read"
    assert server._rl_kind("/api/listings/quality-score", "POST") == \
        "private_write"
    assert server._rl_kind("/api/listings/x/appeal", "POST") == \
        "private_write"
    assert server._rl_kind("/api/listings/x/reconfirm", "POST") == \
        "private_write"
    assert server._rl_kind("/api/admin/listings/appeals", "GET") == \
        "admin"
    for template in ("listing_rejected", "listing_appeal_new",
                     "listing_appeal_decided", "report_status_update",
                     "listing_reconfirm_due",
                     "listing_reconfirm_expired"):
        assert set(notif.TEMPLATES[template]) == set(notif.LANGUAGES)
    assert set(notif.REJECTION_REASON_LABELS) == \
        set(so.REJECTION_REASON_CODES)
    assert set(notif.REPORT_STATUS_LABELS) == \
        set(so.REPORT_PUBLIC_STATUSES) | {"closed"}
    for labels in (notif.REJECTION_REASON_LABELS,
                   notif.REPORT_STATUS_LABELS,
                   notif.APPEAL_DECISION_LABELS):
        for entry in labels.values():
            assert set(entry) == set(notif.LANGUAGES)


# ------------------------------------------- independent re-review fixes
def test_quality_gaming_junk_never_scores_high():
    defs = applicable_fields("cars", "cars_used", "SA")
    junk = {"title": "a" * 30, "description": "b" * 300, "price": 2,
            "category": "cars", "subcategory": "cars_used",
            "images": ["same.jpg"] * 6, "city": "x", "district": "y",
            "custom_fields": {f["key"]: "x" for f in defs}}
    out = so.quality_score(junk, defs)
    assert out["score"] < 50
    photos = next(c for c in out["breakdown"] if c["key"] == "photos")
    assert photos["count"] == 1  # duplicates are one photo
    fields = next(c for c in out["breakdown"]
                  if c["key"] == "category_fields")
    assert fields["filled"] < fields["total"]
    # Legacy Arabic select labels and a declared boolean False count.
    legacy = so.quality_score(
        {"category": "cars", "custom_fields": {
            "transmission": "أوتوماتيك", "condition": "ممتاز"}},
        defs)
    cond = next(c for c in legacy["breakdown"]
                if c["key"] == "condition")
    assert cond["points"] == cond["max_points"]
    assert so._field_filled({"type": "boolean"}, False) is True
    assert so._field_filled({"type": "number"}, "x") is False
    assert so._field_filled({"type": "number"}, "2021") is True


def test_bare_close_is_terminal_for_reporter(db):
    async def scenario():
        await db.reports.insert_one({
            "id": "r-bare", "reporter_id": "buyer1",
            "target_type": "listing", "target_id": "l1",
            "listing_id": "l1", "reported_user_id": "seller1",
            "reason": "سبب", "status": "open",
            "review_status": "received", "category": "fraud",
            "severity": "high", "country_code": "SA",
            "created_at": (NOW - timedelta(days=3)).isoformat(),
            "timeline": [{"status": "received",
                          "at": NOW.isoformat()}]})
        out = await server.admin_close_report("r-bare", user=ADMIN)
        assert out == {"updated": 1, "status": "closed"}
        row = await db.reports.find_one({"id": "r-bare"}, {"_id": 0})
        view = so.report_view(row, NOW)
        assert view["status"] == "closed" and view["overdue"] is False
        assert [e["status"] for e in view["timeline"]] == [
            "received", "closed"]
        assert any(n["user_id"] == "buyer1"
                   for n in db.sent_notifications)
        again = await server.admin_close_report("r-bare", user=ADMIN)
        assert again["updated"] == 0 and again["already_closed"] is True
    run(scenario())
    # Legacy rows closed before the fix read as closed too.
    legacy = {"review_status": "under_review", "status": "closed",
              "created_at": NOW.isoformat(),
              "closed_at": NOW.isoformat(),
              "timeline": [{"status": "received", "at": NOW.isoformat()}]}
    assert so.report_public_status(legacy) == "closed"
    assert so.report_timeline(legacy)[-1]["status"] == "closed"


def test_report_outcome_and_severity_correction(db):
    async def scenario():
        await db.reports.insert_one({
            "id": "r-sev", "reporter_id": "buyer1",
            "target_type": "listing", "target_id": "l1",
            "reason": "سبام", "status": "open",
            "review_status": "received", "category": "safety",
            "severity": "critical", "country_code": "SA",
            "created_at": NOW.isoformat(),
            "sla_due_at": (NOW + timedelta(hours=12)).isoformat(),
            "timeline": [{"status": "received",
                          "at": NOW.isoformat()}]})
        # Inflated severity is correctable; SLA recomputes from receipt.
        out = await server.admin_report_status(
            "r-sev",
            server.ReportStatusIn(status="under_review",
                                  severity="medium"),
            user=ADMIN)
        assert out["updated"] == 1
        row = await db.reports.find_one({"id": "r-sev"}, {"_id": 0})
        assert row["severity"] == "medium"
        assert row["sla_due_at"] == (
            NOW + timedelta(hours=72)).isoformat()
        # Same-status severity-only correction applies, no timeline dup.
        out = await server.admin_report_status(
            "r-sev",
            server.ReportStatusIn(status="under_review",
                                  severity="low"),
            user=ADMIN)
        assert out["updated"] == 1
        row = await db.reports.find_one({"id": "r-sev"}, {"_id": 0})
        assert row["severity"] == "low"
        assert [e["status"] for e in row["timeline"]] == [
            "received", "under_review"]
    run(scenario())
    # No outcome may leak before the decision.
    raises(422, server.admin_report_status(
        "r-sev",
        server.ReportStatusIn(status="under_review",
                              outcome_code="listing_removed"),
        user=ADMIN))


def test_message_report_rate_limit_and_duplicate_race(db):
    async def scenario():
        await db.messages.insert_one({
            "id": "m1", "convo_id": "seller1_buyer1",
            "sender_id": "buyer1", "country_code": "SA"})
        for i in range(10):
            await db.reports.insert_one({
                "id": f"mr{i}", "reporter_id": "seller1",
                "target_type": "message", "target_id": f"old{i}",
                "status": "closed",
                "created_at": NOW.isoformat()})
        with pytest.raises(HTTPException) as exc:
            await server.report_chat_message(
                "m1", server.ReportIn(reason="إزعاج متكرر"),
                user=SELLER)
        assert exc.value.status_code == 429
        # Unique partial index: second open insert resolves duplicate.
        await db.reports.create_index(
            [("reporter_id", 1), ("target_type", 1),
             ("target_id", 1)], unique=True,
            partialFilterExpression={"status": "open"})
        doc = {"id": "dup1", "reporter_id": "buyer9",
               "target_type": "listing", "target_id": "l9",
               "status": "open", "reason": "سبب",
               "created_at": NOW.isoformat()}
        assert await server._insert_report(dict(doc)) is None
        dup = await server._insert_report({**doc, "id": "dup2"})
        assert dup["duplicate"] is True and dup["id"] == "dup1"
    run(scenario())


def test_appeal_claim_and_approve_clears_stale_fields(db):
    async def scenario():
        await db.listings.insert_one(listing(
            "rej1", status="rejected", moderation="rejected",
            rejection_reason_code="spam",
            rejection_reason_note="ملاحظة", rejected_at=NOW.isoformat(),
            rejection_id="rej-uuid-1", appeal_status="denied",
            appeal_decision_reason_code="rejection_upheld",
            appeal_decision_note="قرار سابق"))
        # Claim blocks a fresh appeal while appeal_status is set, even
        # with no appeal row for this rejection key.
        with pytest.raises(HTTPException) as exc:
            await server.appeal_listing_rejection(
                "rej1",
                server.AppealIn(message="أرجو إعادة مراجعة إعلاني"),
                user=SELLER)
        assert exc.value.status_code == 409
        await db.listings.update_one(
            {"id": "rej1"}, {"$set": {"appeal_status": None}})
        out = await server.appeal_listing_rejection(
            "rej1",
            server.AppealIn(message="أرجو إعادة مراجعة إعلاني"),
            user=SELLER)
        row = await db.listings.find_one({"id": "rej1"}, {"_id": 0})
        assert row["appeal_status"] == "pending"
        assert row["appeal_decision_note"] is None
        decided = await server.admin_decide_appeal(
            out["appeal_id"],
            server.AppealDecisionIn(decision="approve"), user=ADMIN)
        assert decided["listing_status"] == "pending_review"
        row = await db.listings.find_one({"id": "rej1"}, {"_id": 0})
        assert row["moderation"] == "pending"
        assert "rejection_reason_code" not in row
        assert row["appeal_decision_note"] is None
        # Admin approve clears any stale rejection fields for good.
        await db.listings.update_one(
            {"id": "rej1"},
            {"$set": {"rejection_reason_code": "spam",
                      "rejection_id": "stale"}})
        await server.admin_approve("rej1", user=ADMIN)
        row = await db.listings.find_one({"id": "rej1"}, {"_id": 0})
        assert row["moderation"] == "approved"
        assert "rejection_reason_code" not in row
        assert "rejection_id" not in row
    run(scenario())


def test_reconfirm_answer_sticks_and_badge_live_only(db):
    soon = listing("soon2", confirmed=NOW - timedelta(days=10),
                   expires=NOW + timedelta(days=2))
    due, reason, _ = so.reconfirm_due(soon, NOW)
    assert due and reason == "expiring_soon"
    answered = {**soon, "availability_confirmed_at": NOW.isoformat()}
    assert so.reconfirm_due(answered, NOW)[0] is False
    for status in ("sold", "paused", "expired", "rejected"):
        row = listing("x", status=status, confirmed=NOW)
        assert so.confirmed_available_at(row, NOW) is None
    assert so.confirmed_available_at(
        listing("x", confirmed=NOW), NOW) is not None


def test_stale_prompt_reprompts_instead_of_expiring(db):
    async def scenario():
        old_prompt = NOW - timedelta(days=40)
        await db.listings.insert_one(listing(
            "ghost1", created=NOW - timedelta(days=90),
            confirmed=NOW - timedelta(days=60),
            expires=NOW + timedelta(days=30),
            reconfirm_prompted_at=old_prompt.isoformat(),
            reconfirm_prompted_for=(
                NOW - timedelta(days=60)).isoformat()))
        counts = await server._process_listing_lifecycle(NOW)
        row = await db.listings.find_one({"id": "ghost1"}, {"_id": 0})
        assert row["status"] == "active"  # not expired on stale prompt
        assert counts["reconfirm_expired"] == 0
        # Re-prompted in the same sweep with a fresh grace clock.
        assert row.get("reconfirm_prompted_at") == NOW.isoformat()
    run(scenario())


def test_dashboard_exact_reconfirm_count_and_robust_coins(db):
    async def scenario():
        await db.listings.insert_many([
            listing(f"stale{i}", created=NOW - timedelta(days=40),
                    confirmed=NOW - timedelta(days=20))
            for i in range(60)])
        user = {**SELLER, "coins_balance": "999.9",
                "coins_era_balance": "120.9",
                "coins_level": "bad"}
        dash = await server.seller_dashboard(Response(), user=user)
        assert dash["listings"]["reconfirm_due_count"] == 60
        assert len(dash["action_lists"]["reconfirm_due"]) == 5
        # Malformed coin fields cannot break the dashboard; the
        # earned-coins block reads them defensively.
        assert dash["coins"]["balance"] == 120
        assert dash["coins"]["level"] == 1
        due = await server.reconfirm_due_listings(
            Response(), limit=5, user=SELLER)
        assert due["total"] == 60 and len(due["items"]) == 5
    run(scenario())
