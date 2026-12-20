"""Slice B coins economy: earning, invites, welcome, share,
levels/discounts, anti-farming (COINS-ECONOMY-AR.md sections
4, 5, 7). Publish 5/approved cap 30/day + milestones, 48h hold,
7d clawback, duplicate fingerprint; qualified invites 20/20 +
milestones cap 200/mo rollover; welcome 30 once; share 1 cap
10/day; levels 1-4 with 10/15% feature discounts; spend locked
until verified + approved listing.
"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import coins_economy as eco  # noqa: E402
import server  # noqa: E402

NOW = datetime.now(timezone.utc)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["slice_b"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def run(coro):
    return asyncio.run(coro)


async def _user(db, uid="seller", balance=0, **extra):
    doc = {"id": uid, "name": uid, "country_code": "SA",
           "coins_balance": balance, "email_verified": True,
           "created_at": (NOW - timedelta(days=30)).isoformat(),
           "referral_code": f"REF-{uid}".upper()}
    doc.update(extra)
    await db.users.insert_one(doc)
    return {"id": uid, "country_code": "SA", "role": "user"}


async def _listing(db, lid, uid="seller", **extra):
    doc = {"id": lid, "user_id": uid, "country_code": "SA",
           "status": "active", "moderation": "approved",
           "category": "cars", "subcategory": "sedan",
           "city": "Riyadh", "title": f"Car {lid}",
           "description": f"Unique description {lid}",
           "price": 50000, "images": [f"https://cdn.example/{lid}.jpg"],
           "is_boosted": False,
           "created_at": NOW.isoformat()}
    doc.update(extra)
    await db.listings.insert_one(doc)
    return doc


async def _balance(db, uid="seller"):
    return (await db.users.find_one({"id": uid}))["coins_balance"]


# ------------------------------------------------------------ publish
def test_publish_pending_48h_then_releases(db):
    async def go():
        await _user(db)
        doc = await _listing(db, "l1")
        out = await server._coins_on_listing_approved(doc, NOW)
        assert out["earned"] == 5 and out["pending"] is True
        assert await _balance(db) == 0  # held, not spendable
        # Idempotent per listing; early sweep releases nothing.
        again = await server._coins_on_listing_approved(doc, NOW)
        assert again["duplicate"] is True
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=47))
        assert sweep["publish_released"] == 0
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=49))
        assert sweep["publish_released"] == 5
        assert await _balance(db) == 5
        row = await db.coins_ledger.find_one(
            {"purpose": "publish_reward"})
        assert row["amount"] == 5
        assert row["metadata"]["expires_at"]  # 180d lot stamped
        # Replay sweep never double-pays.
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=50))
        assert sweep["publish_released"] == 0
        assert await _balance(db) == 5
    run(go())


def test_publish_daily_cap_30_and_milestone_once(db):
    async def go():
        await _user(db)
        total = 0
        for i in range(8):  # 8 approved same day: base capped 30
            doc = await _listing(db, f"l{i}")
            out = await server._coins_on_listing_approved(doc, NOW)
            total += out["earned"]
        # base 30 (6x5) + milestone at 5 listings (+25) = 55
        assert total == 55
        events = await db.coins_publish_events.find(
            {}).to_list(length=20)
        assert sum(e["base_amount"] for e in events) == 30
        assert [e["milestone_amount"] for e in events
                if e["milestone_amount"]] == [25]
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=49))
        assert sweep["publish_released"] == 55
        assert await _balance(db) == 55
    run(go())


def test_publish_milestones_ladder_pure():
    cfg = eco.normalize_economy_config(None, 30)
    assert eco.milestones_due(cfg["publish_milestones"], 250) == [
        (5, 25), (10, 50), (25, 100), (50, 200), (100, 400),
        (250, 800)]
    assert eco.milestones_due(cfg["referral_milestones"], 50) == [
        (5, 50), (10, 120), (25, 300), (50, 700)]


def test_duplicate_fingerprint_no_reearn(db):
    async def go():
        await _user(db)
        await _user(db, "other")
        first = await _listing(db, "l1")
        out = await server._coins_on_listing_approved(first, NOW)
        assert out["earned"] == 5
        # Same content, CDN transform/query + punctuation edits,
        # different listing and even a different account: no earn.
        dupe = await _listing(
            db, "l2", uid="other", title="Car l1!",
            description="Unique description l1.",
            images=["https://cdn.example/l1.jpg?w=800"])
        out = await server._coins_on_listing_approved(dupe, NOW)
        assert out["earned"] == 0
        assert out["reason"] == "duplicate_fingerprint"
        # A genuinely different listing earns.
        fresh = await _listing(db, "l3", uid="other")
        out = await server._coins_on_listing_approved(fresh, NOW)
        assert out["earned"] == 5
    run(go())


def test_clawback_pending_and_released_within_7d(db):
    async def go():
        await _user(db, balance=0)
        doc = await _listing(db, "l1")
        await server._coins_on_listing_approved(doc, NOW)
        # Deleted inside hold: pending cancelled, nothing minted.
        out = await server._coins_clawback_listing(
            "l1", "deleted", NOW + timedelta(days=1))
        assert out["pending_cancelled"] == 5
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=49))
        assert sweep["publish_released"] == 0
        # Released then rejected on day 5: deducted, ledgered.
        doc2 = await _listing(db, "l2")
        await server._coins_on_listing_approved(doc2, NOW)
        await server._process_coins_earn_sweep(
            NOW + timedelta(hours=49))
        assert await _balance(db) == 5
        out = await server._coins_clawback_listing(
            "l2", "rejected", NOW + timedelta(days=5))
        assert out["clawed"] == 5
        assert await _balance(db) == 0
        row = await db.coins_ledger.find_one(
            {"purpose": "publish_clawback"})
        assert row["amount"] == -5
        # After 7 days a released award is final.
        doc3 = await _listing(db, "l3")
        await server._coins_on_listing_approved(doc3, NOW)
        await server._process_coins_earn_sweep(
            NOW + timedelta(hours=49))
        out = await server._coins_clawback_listing(
            "l3", "deleted", NOW + timedelta(days=8))
        assert out["clawed"] == 0
        assert out["reason"] == "window_expired"
        assert await _balance(db) == 5
    run(go())


def test_pending_not_released_while_moderation_pending(db):
    async def go():
        await _user(db)
        doc = await _listing(db, "l1")
        await server._coins_on_listing_approved(doc, NOW)
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"moderation": "pending"}})
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=49))
        assert sweep["publish_released"] == 0
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"moderation": "approved"}})
        sweep = await server._process_coins_earn_sweep(
            NOW + timedelta(hours=74))
        assert sweep["publish_released"] == 5
    run(go())


# ------------------------------------------------------------- invites
async def _invite(db, invitee="invitee", inviter="inviter",
                  age_days=10, verified=True, approved=True):
    await _user(db, inviter)
    await _user(db, invitee, email_verified=verified,
                created_at=(NOW - timedelta(days=age_days)).isoformat())
    await db.referral_events.insert_one({
        "id": f"ref-{invitee}", "inviter_code": f"REF-{inviter}".upper(),
        "invitee_id": invitee, "status": "pending",
        "country_code": "SA",
        "created_at": (NOW - timedelta(days=age_days)).isoformat()})
    if approved:
        doc = await _listing(db, f"ad-{invitee}", uid=invitee)
        await server._coins_on_listing_approved(doc, NOW)


def test_invite_qualification_triple_gate_20_20(db):
    async def go():
        # Email alone (old rule) no longer pays.
        await _invite(db, approved=False)
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is False
        assert await _balance(db, "inviter") == 0
        # Approved listing but account too young: still pending.
        await db.users.update_one(
            {"id": "invitee"},
            {"$set": {"created_at": NOW.isoformat()}})
        doc = await _listing(db, "ad-1", uid="invitee")
        await server._coins_on_listing_approved(doc, NOW)
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is False and out["age_ok"] is False
        # All three conditions: 20 inviter + 20 invitee, once.
        await db.users.update_one(
            {"id": "invitee"},
            {"$set": {"created_at":
                      (NOW - timedelta(days=8)).isoformat()}})
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is True
        assert out["inviter_awarded"] == 20
        assert out["invitee_awarded"] == 20
        assert await _balance(db, "inviter") == 20
        assert await _balance(db, "invitee") == 20
        out = await server._coins_referral_check_invitee("invitee", NOW)
        assert out["qualified"] is False
        assert await _balance(db, "inviter") == 20
    run(go())


def test_invite_milestone_and_monthly_cap_rollover(db):
    async def go():
        await _user(db, "inviter")
        # Pre-claim most of this month's referral cap.
        month, _s, _e = eco.month_window(NOW)
        await db.coins_cap_counters.insert_one({
            "id": "seed", "kind": "referral_month",
            "scope": "inviter", "period": month, "used": 190})
        for i in range(5):
            invitee = f"inv{i}"
            await _user(
                db, invitee,
                created_at=(NOW - timedelta(days=9)).isoformat())
            await db.referral_events.insert_one({
                "id": f"ref-{i}", "inviter_code": "REF-INVITER",
                "invitee_id": invitee, "status": "pending",
                "country_code": "SA",
                "created_at": (NOW - timedelta(days=9)).isoformat()})
            doc = await _listing(db, f"ad-{i}", uid=invitee)
            await server._coins_on_listing_approved(doc, NOW)
        # 5 qualified: base 5x20 + milestone 50 = 150 intended;
        # cap room was 10, so 10 now and 140 rolls to next month.
        assert await _balance(db, "inviter") == 10
        pending = await db.coins_pending_awards.find(
            {"user_id": "inviter", "kind": "referral_rollover",
             "status": "pending"}).to_list(length=20)
        assert sum(p["amount"] for p in pending) == 140
        event = await db.referral_events.find_one({"id": "ref-4"})
        assert event["milestone_amount"] == 50
        # Next month sweep releases the rollover (cap resets).
        nxt = server._next_month_start(NOW) + timedelta(days=1)
        sweep = await server._process_coins_earn_sweep(nxt)
        assert sweep["rollover_released"] == 140
        assert await _balance(db, "inviter") == 150
    run(go())


# ----------------------------------------------------- welcome / share
def test_welcome_30_once_on_verification(db):
    async def go():
        await _user(db, "newbie", email_verified=False)
        out = await server._coins_welcome_award("newbie", NOW)
        assert out["awarded"] == 0  # unverified: nothing
        await db.users.update_one(
            {"id": "newbie"}, {"$set": {"phone_verified": True}})
        out = await server._coins_welcome_award("newbie", NOW)
        assert out["awarded"] == 30
        assert await _balance(db, "newbie") == 30
        out = await server._coins_welcome_award("newbie", NOW)
        assert out["duplicate"] is True
        assert await _balance(db, "newbie") == 30
        # Claim endpoint agrees: already received.
        with pytest.raises(HTTPException) as exc:
            await server.coins_claim_welcome_bonus(
                {"id": "newbie", "country_code": "SA"})
        assert exc.value.status_code == 409
    run(go())


def test_share_open_1_cap_10_day(db, monkeypatch):
    async def no_user(_request):
        return None
    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)

    async def go():
        await _user(db, "sharer")
        await db.listing_shares.insert_one({
            "id": "share-1", "listing_id": "l1",
            "sharer_id": "sharer", "country_code": "SA"})
        results = []
        for i in range(13):
            results.append(await server.qualify_listing_share_open(
                "share-1",
                server.ShareOpenIn(visitor_id=f"visitor-{i:04d}",
                                   session_id=f"session-{i:04d}",
                                   platform="web"),
                object()))
        assert [r["qualified"] for r in results] == \
            [True] * 10 + [False] * 3
        assert results[0]["reward"] == 1
        assert results[-1]["reason"] == "daily_cap"
        assert await _balance(db, "sharer") == 10
    run(go())


def test_share_network_group_cap(db, monkeypatch):
    async def no_user(_request):
        return None
    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)
    monkeypatch.setattr(server, "_client_ip",
                        lambda _r: "203.0.113.7")

    class Req:
        headers = {"user-agent": "test-agent"}

    async def go():
        # Two sharers, one opener network: group cap 20/day total
        # binds before either sharer's own 10/day x2 = 20... use a
        # tighter admin config to prove the group cap itself.
        await db.economy_config.insert_one({
            "id": "default", "economy_version": eco.ECONOMY_VERSION,
            "share_network_daily_cap": 3})
        for sharer in ("s1", "s2"):
            await _user(db, sharer)
            await db.listing_shares.insert_one({
                "id": f"share-{sharer}", "listing_id": "l1",
                "sharer_id": sharer, "country_code": "SA"})
        results = []
        for i, sharer in enumerate(["s1", "s2", "s1", "s2", "s1"]):
            results.append(await server.qualify_listing_share_open(
                f"share-{sharer}",
                server.ShareOpenIn(visitor_id=f"visitor-{i:04d}",
                                   session_id=f"session-{i:04d}",
                                   platform="web"),
                Req()))
        assert [r["qualified"] for r in results] == \
            [True, True, True, False, False]
        assert results[-1]["reason"] == "group_daily_cap"
    run(go())


# ------------------------------------------------------ levels/spend
def test_levels_computation_pure():
    base = dict(verified=True, approved_listings=0,
                qualified_invites=0)
    assert eco.compute_level(**base) == 1
    assert eco.compute_level(**{**base, "approved_listings": 10}) == 2
    assert eco.compute_level(**{**base, "qualified_invites": 5}) == 2
    assert eco.compute_level(**{
        **base, "approved_listings": 50, "rating_avg": 4.5,
        "rating_count": 3}) == 3
    # 50 listings without proven rating / with open reports: not L3.
    assert eco.compute_level(**{
        **base, "approved_listings": 50}) == 2
    assert eco.compute_level(**{
        **base, "approved_listings": 50, "rating_avg": 4.5,
        "rating_count": 3, "open_reports": 1}) == 2
    assert eco.compute_level(**{**base, "qualified_invites": 25}) == 4


def test_level_maintained_and_discount_in_feature_pricing(db):
    async def go():
        user = await _user(db, balance=1000)
        for i in range(50):
            await _listing(db, f"l{i}")
        for i in range(3):
            await db.ratings.insert_one({
                "id": f"r{i}", "author_id": f"a{i}",
                "seller_id": "seller", "stars": 5,
                "country_code": "SA"})
        state = await server._coins_recompute_level("seller")
        assert state["level"] == 3
        doc = await db.users.find_one({"id": "seller"})
        assert doc["coins_level"] == 3
        quote = await server.boost_quote(
            "l0", product_id="feature_24h", user=user)
        q = quote["quote"]
        assert q["level"] == 3 and q["discount_pct"] == 10
        assert q["base_cost"] == 100 and q["discounted_cost"] == 90
        assert q["final_cost"] == 90
        assert q["concurrent_limit"] == 3
        out = await server.boost_listing(
            "l0", user=user,
            body={"product_id": "feature_24h",
                  "idempotency_key": "disc-1", "expected_cost": 90})
        assert out["charged_coins"] == 90
        # L4 ambassador: 25 qualified invites -> 15% discount.
        for i in range(25):
            await db.referral_events.insert_one({
                "id": f"ref-{i}", "inviter_code": "REF-SELLER",
                "invitee_id": f"inv{i}", "status": "rewarded"})
        state = await server._coins_recompute_level("seller")
        assert state["level"] == 4
        quote = await server.boost_quote(
            "l1", product_id="feature_2h", user=user)
        q = quote["quote"]
        assert q["discount_pct"] == 15
        assert q["discounted_cost"] == 22  # ceil(25 * 0.85)
    run(go())


def test_new_account_cannot_spend_until_verified_and_approved(db):
    async def go():
        user = await _user(db, "newbie", balance=500,
                           email_verified=False)
        await _listing(db, "l1", uid="newbie",
                       moderation="pending")
        with pytest.raises(HTTPException) as exc:
            await server.coins_spend(
                server.CoinsSpendIn(amount=10, purpose="test_spend",
                                    idempotency_key="spend-lock-1"),
                user=user)
        assert exc.value.status_code == 403
        assert exc.value.detail["code"] == "coins_spend_locked"
        assert set(exc.value.detail["reasons"]) == {
            "not_verified", "no_approved_listing"}
        # Verified but still no approved listing: locked.
        await db.users.update_one(
            {"id": "newbie"}, {"$set": {"email_verified": True}})
        gate = await server._coins_spend_gate("newbie")
        assert gate["allowed"] is False
        assert gate["reasons"] == ["no_approved_listing"]
        # Approved listing unlocks spend (and boost).
        await db.listings.update_one(
            {"id": "l1"}, {"$set": {"moderation": "approved"}})
        out = await server.coins_spend(
            server.CoinsSpendIn(amount=10, purpose="test_spend",
                                idempotency_key="spend-lock-1"),
            user=user)
        assert out["balance"] == 490
    run(go())


def test_config_defaults_slice_b(db):
    cfg = run(server._economy_config())
    assert cfg["welcome_coins"] == 30
    assert cfg["referral_coins"] == 20
    assert cfg["referral_invitee_coins"] == 20
    assert cfg["share_open_coins"] == 1
    assert cfg["share_daily_cap"] == 10
    assert cfg["publish_coins"] == 5
    assert cfg["publish_daily_cap"] == 30
    assert cfg["publish_hold_hours"] == 48
    assert cfg["referral_monthly_cap"] == 200
    assert cfg["level_discounts"] == {"3": 10, "4": 15}


def test_poisoned_ledger_rows_do_not_crash_lot_replay():
    # One non-dict row / non-dict metadata / bool amount among healthy
    # rows must not crash the replay or invent a 1-coin lot.
    entries = [
        {"id": "a", "amount": 10, "created_at": "2026-01-01",
         "metadata": {"expires_at": "2027-06-01T00:00:00+00:00"}},
        "poison",
        {"id": "b", "amount": 5, "created_at": "2026-01-02",
         "metadata": "poison"},
        {"id": "c", "amount": True, "created_at": "2026-01-03"},
        {"id": "d", "amount": -3, "created_at": "2026-01-04"},
    ]
    lots = eco.remaining_lots(entries)
    assert [(lot["lot_id"], lot["remaining"]) for lot in lots] == [
        ("a", 7), ("b", 5)]
    assert eco.remaining_lots("poison") == []
    assert eco.is_earn_entry("poison") is False
    assert eco.is_earn_entry({"amount": True}) is False
    assert eco.is_earn_entry({"amount": 5, "purpose": "publish"}) is True
    summary = eco.expiring_summary(entries, "poison")
    assert summary["warning_days"] == 14
    assert summary["expiring_soon_amount"] == 0
