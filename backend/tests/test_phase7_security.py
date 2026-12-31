"""Phase 7 (7A) security hardening — targeted tests.

Covers: atomic top-bid claim (simultaneous-bid race), computed-trust
moderation gate, fail-closed APP_ENV, admin-only /api/_metrics route,
Saudi FAL license validation/display, verification tiers + expiring
identity badge in computed trust.
"""
from conftest import all_routes
import asyncio
import copy
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import server
import trust_lifecycle as trust
from site_controls import moderation_needs_review

# Wall-clock anchored: the auction fixture feeds
# public_listing_filter, which compares auction_end_at against real
# now — a fixed calendar NOW made every bid 404 once NOW+2d passed.
# All assertions are relative to NOW.
NOW = datetime.now(timezone.utc)


# --------------------------------------------------------------- fake mongo
def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None, False
        cur = cur[part]
    return cur, True


def _match(doc, filt):
    for key, cond in (filt or {}).items():
        if key == "$or":
            if not any(_match(doc, c) for c in cond):
                return False
            continue
        if key == "$and":
            if not all(_match(doc, c) for c in cond):
                return False
            continue
        val, exists = _get(doc, key)
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$exists" and exists != bool(arg):
                    return False
                elif op == "$lte" and not (exists and val is not None and val <= arg):
                    return False
                elif op == "$gt" and not (exists and val is not None and val > arg):
                    return False
                elif op == "$in" and val not in arg:
                    return False
                elif op == "$nin" and val in arg:
                    return False
                elif op == "$ne" and val == arg:
                    return False
        elif cond is None:
            if exists and val is not None:
                return False
        elif val != cond:
            return False
    return True


class _Result:
    def __init__(self, matched=0, modified=0):
        self.matched_count = matched
        self.modified_count = modified


class FakeColl:
    def __init__(self, docs=()):
        self.docs = [copy.deepcopy(d) for d in docs]

    async def find_one(self, filt=None, proj=None, sort=None):
        rows = [d for d in self.docs if _match(d, filt)]
        if sort:
            for key, direction in reversed(sort):
                rows.sort(key=lambda d: _get(d, key)[0] or 0,
                          reverse=direction < 0)
        return copy.deepcopy(rows[0]) if rows else None

    async def update_one(self, filt, update, upsert=False):
        for doc in self.docs:
            if _match(doc, filt):
                for k, v in (update.get("$set") or {}).items():
                    doc[k] = v
                for k in (update.get("$unset") or {}):
                    doc.pop(k, None)
                for k, v in (update.get("$inc") or {}).items():
                    doc[k] = (doc.get(k) or 0) + v
                return _Result(1, 1)
        return _Result(0, 0)

    async def insert_one(self, doc):
        self.docs.append(copy.deepcopy(doc))
        return _Result(1, 1)

    async def count_documents(self, filt=None):
        return sum(1 for d in self.docs if _match(d, filt))


class FakeDB:
    def __init__(self, listings, bids=()):
        self.listings = FakeColl(listings)
        self.bids = FakeColl(bids)


def _auction(**over):
    doc = {
        "id": "auc1", "user_id": "seller", "status": "active",
        "category": "cars", "listing_format": "auction",
        "country_code": "SA", "price": 1000, "currency": "ر.س",
        "title": "سيارة", "custom_fields": {"min_increment": 100},
        "auction_end_at": (NOW + timedelta(days=2)).isoformat(),
    }
    doc.update(over)
    return doc


@pytest.fixture()
def bid_env(monkeypatch):
    async def _noop(*a, **k):
        return None
    monkeypatch.setattr(server, "_analytics_event", _noop)
    monkeypatch.setattr(server, "_broadcast_auction_event", _noop)
    monkeypatch.setattr(server, "_send_user_notification", _noop)
    return monkeypatch


def _bid(db, amount, uid="bidder1"):
    server.db = db
    user = {"id": uid, "country_code": "SA"}
    return asyncio.run(server.place_bid(
        "auc1", server.BidIn(amount=amount), user=user))


def test_first_bid_claims_top_atomically(bid_env):
    db = FakeDB([_auction()])
    out = _bid(db, 1100)
    assert out["success"] is True
    stored = db.listings.docs[0]
    assert stored["auction_top_amount"] == 1100
    assert stored["auction_top_bidder_id"] == "bidder1"
    assert len(db.bids.docs) == 1


def test_simultaneous_lower_bid_loses_race_and_is_not_recorded(bid_env):
    # Bidder A already claimed top=2000 (the race winner). Bidder B's
    # request read the old top (1000) and offers 1500: the conditional
    # claim must reject it and NO bid row may be recorded.
    db = FakeDB([_auction(auction_top_amount=2000,
                          auction_top_bidder_id="winner")],
                bids=[{"id": "b0", "listing_id": "auc1",
                       "user_id": "winner", "amount": 2000}])
    with pytest.raises(HTTPException) as exc:
        _bid(db, 1500, uid="loser")
    assert exc.value.status_code in (400, 409)
    assert len(db.bids.docs) == 1  # only the winner's bid exists
    assert db.listings.docs[0]["auction_top_amount"] == 2000


def test_bid_at_exact_increment_over_claimed_top_wins(bid_env):
    db = FakeDB([_auction(auction_top_amount=2000)],
                bids=[{"id": "b0", "listing_id": "auc1",
                       "user_id": "winner", "amount": 2000}])
    out = _bid(db, 2100, uid="bidder2")
    assert out["bid"]["amount"] == 2100
    assert db.listings.docs[0]["auction_top_amount"] == 2100


def test_legacy_auction_top_backfilled_before_claim(bid_env):
    # Bids exist but no auction_top_amount (pre-Phase-7 auction): a bid
    # below the real top must not slip through the first-bid branch.
    db = FakeDB([_auction()],
                bids=[{"id": "b0", "listing_id": "auc1",
                       "user_id": "winner", "amount": 5000}])
    with pytest.raises(HTTPException):
        _bid(db, 2000, uid="loser")
    assert len(db.bids.docs) == 1
    # A valid bid backfills the legacy top, then claims atomically.
    out = _bid(db, 5100, uid="bidder2")
    assert out["success"] is True
    assert db.listings.docs[0]["auction_top_amount"] == 5100


# --------------------------------------------------------------- trust gate
def test_moderation_gate_uses_computed_not_stored_trust():
    settings = {"require_review_new_sellers": True,
                "require_phone_verified": False, "min_trust_score": 40}
    old = {"created_at": (NOW - timedelta(days=400)).isoformat(),
           "approved_listings_count": 5, "phone_verified": True,
           "trust_score": 60}  # signup default would pass the old gate
    assert moderation_needs_review(
        {**old, "computed_trust_score": 10}, settings, now=NOW) is True
    assert moderation_needs_review(
        {**old, "computed_trust_score": 80}, settings, now=NOW) is False


# --------------------------------------------------------------- APP_ENV
def test_app_env_fail_closed_defaults():
    # conftest declares APP_ENV=test; the module must honour explicit
    # dev/test and treat anything else as production for MFA.
    assert server.APP_ENV == "test"
    assert server.IS_DEV_ENV is True
    src = open(server.__file__, encoding="utf-8").read()
    assert 'or "production")' in src
    assert 'default="development"' not in src


# --------------------------------------------------------------- metrics
def test_metrics_route_requires_admin():
    routes = [r for r in all_routes(server.app)
              if getattr(r, "path", "") == "/api/_metrics"]
    assert len(routes) == 1
    deps = [d.call for d in routes[0].dependant.dependencies]
    assert server.require_admin in deps


# --------------------------------------------------------------- FAL license
def test_fal_required_for_sa_agent_and_format_validated():
    with pytest.raises(HTTPException) as exc:
        server._validate_re_license(
            "realestate", "SA", {"listed_by": "agent"})
    assert exc.value.status_code == 422
    cf = {"listed_by": "agent", "agent_license": "١٢٣٤٥٦٧٨٩٠"}
    server._validate_re_license("realestate", "SA", cf)
    assert cf["agent_license"] == "1234567890"  # normalized digits
    with pytest.raises(HTTPException):
        server._validate_re_license(
            "realestate", "SA",
            {"listed_by": "owner", "agent_license": "abc"})
    # Owner without a number and non-SA listings are not forced.
    server._validate_re_license("realestate", "SA", {"listed_by": "owner"})
    server._validate_re_license("realestate", "EG", {"listed_by": "agent"})
    server._validate_re_license("cars", "SA", {"listed_by": "agent"})


def test_re_license_display_block_is_honest():
    block = server._re_license_block({
        "category": "realestate", "country_code": "SA",
        "custom_fields": {"agent_license": "1234567890"}})
    assert block["number"] == "1234567890" and block["type"] == "fal"
    assert block["country_code"] == "SA" and block["verified"] is False
    assert block["source"] == "advertiser_declared"
    assert block["label_ar"] == "رقم فال (مُدخل من المعلن)"
    assert server._re_license_block(
        {"category": "cars", "custom_fields": {"agent_license": "1"}}) is None
    assert server._re_license_block(
        {"category": "realestate", "custom_fields": {}}) is None


# --------------------------------------------------------------- verification
def test_verification_tiers_and_expiry():
    base = {"phone_verified": True, "email_verified": True}
    assert trust.verification_block(base, now=NOW)["tier"] == "contact"
    assert trust.verification_block({}, now=NOW)["tier"] == "none"
    live = {**base, "verified": True,
            "identity_expires_at": (NOW + timedelta(days=30)).isoformat()}
    block = trust.verification_block(live, now=NOW)
    assert block["tier"] == "identity" and block["identity_expired"] is False
    dead = {**base, "verified": True,
            "identity_expires_at": (NOW - timedelta(days=1)).isoformat()}
    block = trust.verification_block(dead, now=NOW)
    assert block["tier"] == "contact" and block["identity_expired"] is True
    assert block["identity_verified"] is False


def test_expired_identity_earns_no_trust_points():
    signals = {"phone_verified": True, "email_verified": True,
               "identity_verified": True, "age_days": 400,
               "confirmed_deals_count": 10, "rating_avg": 5, "rating_count": 20}
    live = trust.compute_trust(
        {**signals,
         "identity_expires_at": (NOW + timedelta(days=10)).isoformat()},
        now=NOW)
    dead = trust.compute_trust(
        {**signals,
         "identity_expires_at": (NOW - timedelta(days=10)).isoformat()},
        now=NOW)
    assert live["score"] - dead["score"] == trust.POINTS["identity_verified"]
    assert dead["signals"]["identity_expired"] is True
    # Legacy verified without expiry still counts.
    legacy = trust.compute_trust(signals, now=NOW)
    assert legacy["score"] == live["score"]
