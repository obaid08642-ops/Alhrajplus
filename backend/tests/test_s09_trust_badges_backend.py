"""S09 (Python part): trust badges / KYC / admin grants.

Locks: admin identity+licence grants need an evidence reference AND
a different second reviewer acting themselves, expiry capped at
min(one year, document expiry) — never 3650 days; the KYC flag
cannot be flipped from the admin API (env/legal only); no coins on
KYC/identity approval (earned referral coins untouched); viewing
stake/burn stay removed while check-in works with no balance;
self-marked "sold" never inflates trust (both-confirmed deals
only); legacy ratings never mix into deal-confirmed averages and
legacy rating creation is stopped.
"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient
from pydantic import ValidationError

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

import server  # noqa: E402
import trust_lifecycle as tl  # noqa: E402

NOW = datetime.now(timezone.utc)
ADMIN1 = {"id": "admin1", "role": "admin", "country_code": "SA"}
ADMIN2 = {"id": "admin2", "role": "admin", "country_code": "SA"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["s09_trust"]
    monkeypatch.setattr(server, "db", mock)
    server._SELLER_SIGNALS_CACHE.clear()

    async def noop(*_a, **_k):
        return None

    monkeypatch.setattr(server, "_admin_log", noop)
    monkeypatch.setattr(server, "_tsweep_notify", noop)
    return mock


def raises(status, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == status, exc.value.detail
    return exc.value


# ------------------------------------------------------------- KYC flag

def test_kyc_flag_locked_to_environment(monkeypatch):
    monkeypatch.delenv("FEATURE_FLAG_KYC_IDENTITY_VERIFICATION",
                       raising=False)
    # Stored admin True (legacy or panel flip) is ignored.
    assert server._resolved_feature_flags(
        {"kyc_identity_verification": True}
    )["kyc_identity_verification"] is False
    # Only an environment/legal decision can enable it.
    monkeypatch.setenv("FEATURE_FLAG_KYC_IDENTITY_VERIFICATION", "true")
    assert server._resolved_feature_flags(
        {})["kyc_identity_verification"] is True
    monkeypatch.setenv("FEATURE_FLAG_KYC_IDENTITY_VERIFICATION", "false")
    assert server._resolved_feature_flags(
        {"kyc_identity_verification": True}
    )["kyc_identity_verification"] is False


def test_admin_api_cannot_enable_kyc_flag(db, monkeypatch):
    monkeypatch.delenv("FEATURE_FLAG_KYC_IDENTITY_VERIFICATION",
                       raising=False)
    raises(403, server.update_admin_feature_flags(
        {"flags": {"kyc_identity_verification": True}}, ADMIN1))
    # Turning it off / other flags still work; flag stays off.
    out = run(server.update_admin_feature_flags(
        {"flags": {"kyc_identity_verification": False,
                   "image_search": False}}, ADMIN1))
    assert out["flags"]["kyc_identity_verification"] is False
    assert out["flags"]["image_search"] is False
    assert "kyc_identity_verification" in out["locked_flags"]


# ------------------------------------------------------- identity grant

def test_identity_grant_needs_evidence_and_second_reviewer(db):
    run(db.users.insert_one(
        {"id": "u1", "country_code": "SA", "verified": False,
         "coins_balance": 7}))
    body = server.IdentityVerificationIn
    # 3650 days is no longer even expressible.
    with pytest.raises(ValidationError):
        body(verified=True, expires_days=3650,
             evidence_reference="ticket-123")
    # No evidence reference -> refused, nothing written.
    raises(422, server.admin_set_identity_verification(
        "u1", body(verified=True), ADMIN1))
    # Self-grant refused.
    raises(403, server.admin_set_identity_verification(
        "admin1", body(verified=True,
                       evidence_reference="ticket-123"), ADMIN1))
    doc_expiry = (NOW + timedelta(days=90)).isoformat()
    # First reviewer: pending only, badge NOT granted, no coins move.
    out = run(server.admin_set_identity_verification(
        "u1", body(verified=True, expires_days=365,
                   evidence_reference="ticket-123",
                   document_expires_at=doc_expiry), ADMIN1))
    assert out["granted"] is False
    assert out["pending_second_review"] is True
    assert out["identity_verified"] is False
    # Same admin again is not a second reviewer.
    out = run(server.admin_set_identity_verification(
        "u1", body(verified=True, expires_days=365,
                   evidence_reference="ticket-123",
                   document_expires_at=doc_expiry), ADMIN1))
    assert out["granted"] is False
    # Different evidence from the second admin does not confirm.
    raises(409, server.admin_set_identity_verification(
        "u1", body(verified=True,
                   evidence_reference="other-ticket"), ADMIN2))
    # Different second reviewer, same evidence: granted, expiry is
    # the document expiry (sooner than one year), coins untouched.
    out = run(server.admin_set_identity_verification(
        "u1", body(verified=True, expires_days=365,
                   evidence_reference="ticket-123",
                   document_expires_at=doc_expiry), ADMIN2))
    assert out["granted"] is True and out["identity_verified"] is True
    stored = run(db.users.find_one({"id": "u1"}))
    assert stored["identity_expires_at"] == doc_expiry
    assert stored["identity_review_requested_by"] == "admin1"
    assert stored["identity_second_reviewer_id"] == "admin2"
    assert stored["identity_evidence_reference"] == "ticket-123"
    assert stored["coins_balance"] == 7
    assert run(db.coins_ledger.count_documents({})) == 0
    # Revoke is immediate, no second review needed.
    out = run(server.admin_set_identity_verification(
        "u1", body(verified=False), ADMIN1))
    assert out["identity_verified"] is False


def test_admin_grant_expiry_cap_pure():
    cap = tl.admin_grant_expiry(NOW, 3650)
    assert cap == NOW + timedelta(days=365)
    soon = (NOW + timedelta(days=10)).isoformat()
    assert tl.admin_grant_expiry(NOW, 365, soon) == NOW + timedelta(days=10)
    with pytest.raises(ValueError):
        tl.admin_grant_expiry(
            NOW, 365, (NOW - timedelta(days=1)).isoformat())
    with pytest.raises(ValueError):
        tl.admin_grant_expiry(NOW, 365, "not-a-date")
    assert tl.clean_evidence_reference(" x ") is None
    assert tl.clean_evidence_reference("ticket-9") == "ticket-9"


# -------------------------------------------------------- licence grant

def test_licence_grant_needs_evidence_second_reviewer_and_cap(db):
    declared_expiry = (NOW + timedelta(days=60)).isoformat()
    run(db.users.insert_one({
        "id": "u1", "country_code": "SA",
        "licence_declared": {
            "licence_type": "commercial", "number_masked": "***123",
            "country_code": "SA",
            "declared_expires_at": declared_expiry}}))
    body = server.LicenceVerificationIn
    with pytest.raises(ValidationError):
        body(verified=True, expires_days=3650,
             evidence_reference="registry-1")
    raises(422, server.admin_set_licence_verification(
        "u1", body(verified=True), ADMIN1))
    out = run(server.admin_set_licence_verification(
        "u1", body(verified=True, expires_days=365,
                   evidence_reference="registry-1"), ADMIN1))
    assert out["granted"] is False
    assert out["pending_second_review"] is True
    levels = {lv["key"]: lv["status"] for lv in out["levels"]}
    assert levels["licence"] == "declared"  # not verified yet
    out = run(server.admin_set_licence_verification(
        "u1", body(verified=True, expires_days=365,
                   evidence_reference="registry-1"), ADMIN2))
    assert out["granted"] is True
    stored = run(db.users.find_one({"id": "u1"}))
    # Capped at the declared licence expiry, not now+365.
    assert stored["licence_expires_at"] == declared_expiry
    assert stored["licence_review_requested_by"] == "admin1"
    assert stored["licence_second_reviewer_id"] == "admin2"
    assert stored["licence_evidence_reference"] == "registry-1"


# ------------------------------------------------- sold / ratings trust

def test_sold_signal_ignored_confirmed_deals_count():
    base = {"phone_verified": True, "age_days": 400}
    sold_only = tl.compute_trust({**base, "sold_count": 10}, now=NOW)
    crit = {c["key"]: c for c in sold_only["criteria"]}
    assert crit["completed_listings"]["points"] == 0
    assert sold_only["signals"]["confirmed_deals_count"] == 0
    confirmed = tl.compute_trust(
        {**base, "confirmed_deals_count": 10}, now=NOW)
    crit = {c["key"]: c for c in confirmed["criteria"]}
    assert crit["completed_listings"]["points"] == 15
    assert confirmed["signals"]["sold_count"] == 10


def test_signals_map_uses_confirmed_deals_and_blind_ratings(db):
    async def go():
        await db.users.insert_one({
            "id": "s1", "country_code": "SA", "phone_verified": True,
            "email_verified": True, "verified": False,
            "created_at": (NOW - timedelta(days=400)).isoformat()})
        # Self-marked sold listings: must not count.
        for i in range(10):
            await db.listings.insert_one({
                "id": f"l{i}", "user_id": "s1", "status": "sold",
                "country_code": "SA"})
        # One both-confirmed deal counts; a pending one does not.
        await db.deal_confirmations.insert_one({
            "id": "d1", "seller_id": "s1", "buyer_id": "b1",
            "status": "confirmed", "country_code": "SA"})
        await db.deal_confirmations.insert_one({
            "id": "d2", "seller_id": "s1", "buyer_id": "b2",
            "status": "pending", "country_code": "SA"})
        # Legacy 1-star must not drag the blind 5-star average.
        await db.ratings.insert_one({
            "id": "r-legacy", "seller_id": "s1", "author_id": "b9",
            "stars": 1, "country_code": "SA"})
        await db.ratings.insert_one({
            "id": "r-blind", "seller_id": "s1", "author_id": "b1",
            "stars": 5, "source": "blind_deal", "country_code": "SA"})
        trust = (await server._seller_trust_map(["s1"]))["s1"]
        assert trust["signals"]["confirmed_deals_count"] == 1
        assert trust["signals"]["rating_count"] == 1
        assert trust["signals"]["rating_avg"] == 5.0
    run(go())


def test_legacy_rating_creation_stopped_and_rows_labelled(db, monkeypatch):
    async def go():
        await db.users.insert_many([
            {"id": "s1", "name": "Seller", "country_code": "SA"},
            {"id": "b1", "name": "Buyer", "country_code": "SA"}])
        await db.ratings.insert_many([
            {"id": "r1", "seller_id": "s1", "author_id": "b1",
             "stars": 1, "country_code": "SA",
             "created_at": NOW.isoformat()},
            {"id": "r2", "seller_id": "s1", "author_id": "b1",
             "stars": 5, "source": "blind_deal", "country_code": "SA",
             "created_at": NOW.isoformat()}])
    run(go())

    async def no_blocks(_request):
        return set()

    monkeypatch.setattr(server, "_viewer_blocked_ids", no_blocks)
    rows = run(server.get_seller_ratings("s1"))
    proof = {r["id"]: (r["deal_confirmed"], r["proof"]) for r in rows}
    assert proof["r1"] == (False, "legacy_unverified")
    assert proof["r2"] == (True, "deal_confirmed")
    # Creation via the legacy endpoint is stopped outright.
    raises(410, server.rate_seller(
        "s1", server.RatingIn(stars=5),
        user={"id": "b1", "country_code": "SA"}))
    assert run(db.ratings.count_documents({})) == 2


# ------------------------------------------------------ viewing check-in

def test_checkin_without_stake_moves_no_coins(db):
    async def go():
        await db.users.insert_many([
            {"id": "buyer1", "country_code": "SA", "coins_balance": 0},
            {"id": "seller1", "country_code": "SA",
             "coins_balance": 0}])
        await db.viewing_appointments.insert_one({
            "id": "v1", "buyer_id": "buyer1", "seller_id": "seller1",
            "country_code": "SA", "status": "accepted",
            "listing_id": "l1", "listing_title": "Item",
            "proposed_at": NOW.isoformat(), "history": []})
    run(go())
    out = run(server.check_in_viewing(
        "v1", server.ViewingCheckInIn(), Response(),
        user={"id": "buyer1", "country_code": "SA"}))
    assert out["checkin"]["buyer_at"]
    assert out["stake"] is None
    out = run(server.check_in_viewing(
        "v1", server.ViewingCheckInIn(), Response(),
        user={"id": "seller1", "country_code": "SA"}))
    assert out["checkin"]["seller_at"]
    assert run(db.coins_ledger.count_documents({})) == 0
    # Stake placement and burn decisions stay removed/refused.
    raises(410, server.stake_on_viewing(
        "v1", server.ViewingStakeIn(tier=5), Response(),
        user={"id": "buyer1", "country_code": "SA"}))
