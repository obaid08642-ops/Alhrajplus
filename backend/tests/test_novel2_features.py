"""Novel features round 2: QR deal receipt, joint inspection
checklist, community price vote, neighborhood heat, structured
haggle.

Locks the abuse law: a receipt code is stored only as a hash and
counts only when BOTH parties confirm the same price+condition;
an inspection edit resets the other signature; vote/heat
aggregates publish nothing below their honesty gates; the haggle
floor/pct never reaches a buyer and auto-counters are capped so
the floor cannot be binary-searched. Country isolation on every
surface; no money moves anywhere.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from mongomock_motor import AsyncMongoMockClient

import novel2
import server

NOW = datetime.now(timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA", "role": "user",
          "email_verified": True,
          "created_at": "2020-01-01T00:00:00+00:00"}
BUYER = {"id": "buyer1", "country_code": "SA", "role": "user",
         "email_verified": True,
         "created_at": "2020-01-01T00:00:00+00:00"}
EGYPTIAN = {"id": "eg1", "country_code": "EG", "role": "user",
            "created_at": "2020-01-01T00:00:00+00:00"}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["novel2_features"]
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


def seed_listing(db, lid="lst1", uid="seller1", **extra):
    row = {
        "id": lid, "user_id": uid, "country_code": "SA",
        "title": "آيفون 15 برو", "description": "حالة ممتازة",
        "price": 1000, "currency": "ر.س", "currency_code": "SAR",
        "category": "phones", "subcategory": "smartphones",
        "city": "الرياض", "city_id": "riyadh", "images": [],
        "status": "active", "moderation": "approved",
        "created_at": NOW.isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
        "custom_fields": {},
    }
    row.update(extra)
    run(db.listings.insert_one(row))
    return row


def resp():
    return Response()


# ------------------------------------------------------------ pure
def test_receipt_code_hashed_and_bound():
    code = novel2.new_receipt_code()
    assert len(code) == 8
    stored = novel2.receipt_code_hash("r1", code)
    assert code not in stored
    assert novel2.receipt_code_matches("r1", code.lower(), stored)
    assert not novel2.receipt_code_matches("r2", code, stored)
    assert not novel2.receipt_code_matches("r1", "WRONG123", stored)
    assert novel2.receipt_qr_payload("r1", code).endswith(code)
    with pytest.raises(ValueError):
        novel2.validate_receipt_terms(0, "good")
    with pytest.raises(ValueError):
        novel2.validate_receipt_terms(100, "minty")


def test_inspection_templates_and_answers():
    car = novel2.inspection_template("cars")
    assert car["template"] == "cars" and len(car["items"]) == 6
    assert novel2.inspection_template(
        "equipment")["template"] == "electronics"
    assert novel2.inspection_template(
        "unknown-thing")["template"] == "generic"
    answers = {i["key"]: "pass" for i in car["items"]}
    assert novel2.validate_inspection_answers(
        "cars", answers) == answers
    with pytest.raises(ValueError):  # incomplete
        novel2.validate_inspection_answers(
            "cars", {"papers_match": "pass"})
    with pytest.raises(ValueError):  # smuggled extra key
        novel2.validate_inspection_answers(
            "cars", {**answers, "free_text": "pass"})
    with pytest.raises(ValueError):
        novel2.validate_inspection_answers(
            "cars", {**answers, "engine_start": "maybe"})


def test_vote_weight_caps():
    old = "2020-01-01T00:00:00+00:00"
    assert novel2.vote_weight(None, old, NOW) == 1.0
    assert novel2.vote_weight(
        {"available": True, "score": 100}, old, NOW) == 2.0
    assert novel2.vote_weight(
        {"available": True, "score": 0}, old, NOW) == 0.5
    # Fresh sockpuppet: capped at floor even with a great score.
    assert novel2.vote_weight(
        {"available": True, "score": 100},
        NOW.isoformat(), NOW) == 0.5


def test_vote_aggregate_gate_and_staleness():
    def vote(uid, v="fair", w=1.0, price=1000):
        return {"user_id": uid, "vote": v, "weight": w,
                "price_at_vote": price}
    below = novel2.price_vote_aggregate(
        [vote(f"u{i}") for i in range(4)], 1000)
    assert below["available"] is False
    assert "fair_pct" not in below
    assert "distinct_voters" not in below
    rows = [vote(f"u{i}") for i in range(4)] + [
        vote("u9", "expensive", w=2.0)]
    agg = novel2.price_vote_aggregate(rows, 1000)
    assert agg["available"] is True
    assert agg["distinct_voters"] == 5
    # Heavy voter share-capped: expensive share < raw 2/6=33%.
    assert agg["expensive_pct"] < 33
    # Price moved >10%: every vote is stale, gate closes again.
    assert novel2.price_vote_aggregate(
        rows, 1300)["available"] is False
    # Duplicate user rows count once.
    dup = rows + [vote("u0", "expensive")]
    assert novel2.price_vote_aggregate(
        dup, 1000)["distinct_voters"] == 5


def test_heat_gate_bands_and_suppression():
    below = novel2.heat_index(
        [f"s{i}" for i in range(6)], [f"w{i}" for i in range(3)],
        active_supply=5)
    assert below["available"] is False
    assert "heat_index" not in below
    hot = novel2.heat_index(
        [f"s{i}" for i in range(12)],
        [f"w{i}" for i in range(2)], active_supply=2)
    assert hot["available"] is True
    assert hot["level"] in ("hot", "very_hot")
    assert hot["sample_band"] == "10-24"
    # Wanted cell of 2 is suppressed; saved cell is banded.
    assert "wanted_posts" not in hot["breakdown"]
    assert "saved_searches" in hot["breakdown"]
    cold = novel2.heat_index(
        [f"s{i}" for i in range(10)], [], active_supply=500)
    assert cold["level"] == "cold" and cold["heat_index"] < 35


def test_haggle_pure():
    rule = novel2.validate_haggle_rule(20, None, 1000)
    assert rule["floor_price"] == 800
    stored = {**rule, "active": True, "auto_counter": True}
    # At/above floor: seller decides normally.
    assert novel2.haggle_decision(stored, 1000, 850) is None
    # Below floor: midpoint counter, floor never in the payload.
    d = novel2.haggle_decision(stored, 1000, 700)
    assert d == {"outcome": "counter", "counter_amount": 850}
    # Far below floor: midpoint would cross it, counter raised
    # to the floor (the lowest pre-approved price).
    d = novel2.haggle_decision(stored, 1000, 500)
    assert d["counter_amount"] == 800
    # Decline mode + min-offer floor binding.
    decline = {**stored, "auto_counter": False}
    assert novel2.haggle_decision(
        decline, 1000, 700) == {"outcome": "decline"}
    d = novel2.haggle_decision(stored, 1000, 700, extra_floor=900)
    assert d["counter_amount"] == 900
    with pytest.raises(ValueError):
        novel2.validate_haggle_rule(10, 900, 1000)  # both
    with pytest.raises(ValueError):
        novel2.validate_haggle_rule(None, 1000, 1000)  # floor=ask
    with pytest.raises(ValueError):
        novel2.validate_haggle_rule(95, None, 1000)


# --------------------------------------------------------- receipt
def _issue(db, user=SELLER, counterparty="buyer1", price=900):
    seed = run(db.listings.find_one({"id": "lst1"}))
    if not seed:
        seed_listing(db)
    return run(server.create_deal_receipt(
        "lst1",
        server.DealReceiptIn(counterparty_id=counterparty,
                             final_price=price, condition="good",
                             consent_public=True),
        resp(), user))


def test_receipt_dual_confirm_feeds_sold_price(db):
    view = _issue(db)
    code = view["code"]
    assert view["qr_payload"].endswith(code)
    assert view["payment"] == "offline_between_parties"
    stored = run(db.deal_receipts.find_one({"id": view["id"]}))
    assert code not in str(stored)  # hash only at rest
    # Counterparty with wrong code / wrong terms: refused.
    with pytest.raises(HTTPException) as exc:
        run(server.confirm_deal_receipt(
            view["id"], server.DealReceiptConfirmIn(
                code="WRONG123", final_price=900,
                condition="good"), resp(), BUYER))
    assert exc.value.status_code == 422
    with pytest.raises(HTTPException):
        run(server.confirm_deal_receipt(
            view["id"], server.DealReceiptConfirmIn(
                code=code, final_price=850, condition="good"),
            resp(), BUYER))
    # Buyer confirms via QR code; not yet counted (seller pending).
    after_buyer = run(server.confirm_deal_receipt(
        view["id"], server.DealReceiptConfirmIn(
            code=code, final_price=900, condition="good",
            consent_public=True), resp(), BUYER))
    assert after_buyer["status"] == "pending"
    assert run(db.deal_confirmations.count_documents({})) == 0
    # Seller confirms: confirmed + sold-price feed + listing sold.
    done = run(server.confirm_deal_receipt(
        view["id"], server.DealReceiptConfirmIn(
            final_price=900, condition="good",
            consent_public=True), resp(), SELLER))
    assert done["status"] == "confirmed"
    assert done["public_display"] is True
    deal = run(db.deal_confirmations.find_one(
        {"id": done["deal_confirmation_id"]}))
    assert deal["status"] == "confirmed"
    assert deal["final_price"] == 900
    assert deal["source"] == "qr_deal_receipt"
    listing = run(db.listings.find_one({"id": "lst1"}))
    assert listing["status"] == "sold"
    # Replay is idempotent, no second sold-price row.
    again = run(server.confirm_deal_receipt(
        view["id"], server.DealReceiptConfirmIn(
            final_price=900, condition="good"), resp(), SELLER))
    assert again["status"] == "confirmed"
    assert run(db.deal_confirmations.count_documents({})) == 1


def test_receipt_code_lock_and_country_isolation(db):
    view = _issue(db)
    for _ in range(novel2.RECEIPT_MAX_CODE_ATTEMPTS):
        with pytest.raises(HTTPException):
            run(server.confirm_deal_receipt(
                view["id"], server.DealReceiptConfirmIn(
                    code="WRONG123", final_price=900,
                    condition="good"), resp(), BUYER))
    with pytest.raises(HTTPException) as exc:
        run(server.confirm_deal_receipt(
            view["id"], server.DealReceiptConfirmIn(
                code=view["code"], final_price=900,
                condition="good"), resp(), BUYER))
    assert exc.value.status_code == 423
    # Cross-country counterparty / listing never resolve.
    with pytest.raises(HTTPException):
        _issue(db, counterparty="eg1")
    with pytest.raises(HTTPException):
        run(server.create_deal_receipt(
            "lst1", server.DealReceiptIn(
                counterparty_id="seller1", final_price=900,
                condition="good", country_code="SA"),
            resp(), EGYPTIAN))
    # Cancel by either party; then confirm is a conflict.
    cancelled = run(server.cancel_deal_receipt(
        view["id"], resp(), BUYER))
    assert cancelled["status"] == "cancelled"
    with pytest.raises(HTTPException):
        run(server.confirm_deal_receipt(
            view["id"], server.DealReceiptConfirmIn(
                final_price=900, condition="good"), resp(), SELLER))


# ------------------------------------------------------ inspection
def _answers(category="phones", value="pass"):
    return {i["key"]: value for i in
            novel2.inspection_template(category)["items"]}


def test_inspection_joint_sign_and_edit_reset(db):
    seed_listing(db)
    tmpl = run(server.get_inspection_template(
        "lst1", resp(), None, BUYER))
    assert tmpl["template"] == "phones"
    view = run(server.create_inspection(
        "lst1", server.InspectionIn(
            counterparty_id="seller1", answers=_answers(),
            notes="اتفقنا عند المقابلة 0551234567"),
        resp(), BUYER))
    assert view["my_signed"] is True
    assert view["status"] == "pending_signatures"
    assert "0551234567" not in view["notes"]  # contact masked
    assert view["signature_kind"] == "in_app_acknowledgement"
    # Stale version/hash cannot sign.
    with pytest.raises(HTTPException) as exc:
        run(server.respond_inspection(
            view["id"], server.InspectionRespondIn(
                action="sign", version=view["version"],
                content_hash="0" * 64), resp(), SELLER))
    assert exc.value.status_code == 409
    # Seller edits instead: new version, buyer signature reset.
    edited = run(server.edit_inspection(
        view["id"], server.InspectionEditIn(
            answers=_answers(value="na"), notes=""),
        resp(), SELLER))
    assert edited["version"] == view["version"] + 1
    assert edited["signed_by"] == ["seller1"]
    # Buyer signs the new version: completed jointly.
    done = run(server.respond_inspection(
        view["id"], server.InspectionRespondIn(
            action="sign", version=edited["version"],
            content_hash=edited["content_hash"]), resp(), BUYER))
    assert done["status"] == "completed"
    assert sorted(done["signed_by"]) == ["buyer1", "seller1"]
    mine = run(server.my_inspections(resp(), None, 50, SELLER))
    assert mine["items"][0]["status"] == "completed"
    # Foreign user / cross-country: not found, never leaked.
    with pytest.raises(HTTPException):
        run(server.get_inspection(view["id"], resp(), EGYPTIAN))


# ------------------------------------------------------------ vote
def test_price_vote_flow_caps_and_gate(db):
    seed_listing(db)
    # Seller cannot vote on own listing.
    with pytest.raises(HTTPException):
        run(server.cast_price_vote(
            "lst1", server.PriceVoteIn(vote="fair"), resp(), SELLER))
    out = run(server.cast_price_vote(
        "lst1", server.PriceVoteIn(vote="expensive"), resp(), BUYER))
    assert out["my_vote"] == "expensive"
    assert out["available"] is False  # below gate: no counts
    assert "fair_pct" not in out
    # Change of mind reuses the one row.
    out = run(server.cast_price_vote(
        "lst1", server.PriceVoteIn(vote="fair"), resp(), BUYER))
    assert out["my_vote"] == "fair"
    assert run(db.price_votes.count_documents({})) == 1
    # Four more distinct voters open the gate.
    for i in range(4):
        uid = f"voter{i}"
        run(db.users.insert_one(
            {"id": uid, "country_code": "SA", "banned": False,
             "created_at": "2020-01-01T00:00:00+00:00"}))
        user = {"id": uid, "country_code": "SA", "role": "user",
                "created_at": "2020-01-01T00:00:00+00:00"}
        out = run(server.cast_price_vote(
            "lst1", server.PriceVoteIn(vote="fair"), resp(), user))
    assert out["available"] is True
    assert out["fair_pct"] == 100
    public = run(server.get_price_vote("lst1", "SA"))
    assert public["available"] is True
    assert "my_vote" not in public
    # Cross-country vote refused; delete removes my vote.
    with pytest.raises(HTTPException):
        run(server.cast_price_vote(
            "lst1", server.PriceVoteIn(vote="fair"), resp(),
            EGYPTIAN))
    out = run(server.delete_price_vote(
        "lst1", resp(), None, BUYER))
    assert out["my_vote"] is None


# ------------------------------------------------------------ heat
def test_heat_endpoint_gate_and_isolation(db):
    seed_listing(db)
    for i in range(12):
        run(db.saved_searches.insert_one({
            "id": f"s{i}", "user_id": f"searcher{i}",
            "country_code": "SA", "category": "phones",
            "city": "الرياض", "city_id": "riyadh", "q": "ايفون",
            "created_at": NOW.isoformat(),
            "updated_at": NOW.isoformat()}))
    # Egypt demand must not heat a Saudi city.
    for i in range(20):
        run(db.saved_searches.insert_one({
            "id": f"eg{i}", "user_id": f"egsearcher{i}",
            "country_code": "EG", "category": "phones",
            "city": "الرياض", "q": "ايفون",
            "created_at": NOW.isoformat(),
            "updated_at": NOW.isoformat()}))
    out = run(server.market_heat("phones", "الرياض", None, "SA"))
    assert out["available"] is True
    assert out["sample_band"] == "10-24"
    assert out["active_supply"] == 1
    cold = run(server.market_heat("cars", "الرياض", None, "SA"))
    assert cold["available"] is False
    assert "heat_index" not in cold
    top = run(server.market_heat_top("الرياض", None, "SA", 5))
    assert [i["category"] for i in top["items"]] == ["phones"]
    with pytest.raises(HTTPException):
        run(server.market_heat("phones", None, None, "SA"))


# ---------------------------------------------------------- haggle
def _offer(db, amount, user=BUYER):
    return run(server.create_listing_offer(
        "lst1", server.OfferIn(amount=amount), None, user))


def test_haggle_rule_privacy_and_auto_counter(db):
    seed_listing(db)
    rule = run(server.set_haggle_rule(
        "lst1", server.HaggleRuleIn(max_discount_pct=20),
        resp(), SELLER))
    assert rule["floor_price"] == 800
    buyer_view = run(server.get_haggle_rule(
        "lst1", resp(), None, BUYER))
    assert buyer_view == {"listing_id": "lst1", "enabled": True,
                          "auto_counter": True}
    # Below floor: auto-counter at midpoint, no floor/pct leak.
    out = _offer(db, 700)
    assert out["status"] == "countered"
    assert out["counter_amount"] == 850
    assert out["haggle"] == {"outcome": "counter"}
    assert "800" not in str(out.get("haggle"))
    # Buyer accepts the system counter through the normal flow.
    decided = run(server.decide_listing_offer(
        out["id"], server.OfferDecisionIn(action="accept"),
        None, BUYER))
    assert decided["status"] == "accepted"
    assert decided["accepted_amount"] == 850


def test_haggle_decline_and_counter_cap(db):
    seed_listing(db)
    run(server.set_haggle_rule(
        "lst1", server.HaggleRuleIn(floor_price=800,
                                    auto_counter=False),
        resp(), SELLER))
    out = _offer(db, 500)
    assert out["status"] == "auto_rejected"
    assert out["auto_reject_reason"] == "haggle_below_floor"
    assert out["haggle"] == {"outcome": "decline"}
    # Switch to auto-counter; probing is capped per buyer.
    run(server.set_haggle_rule(
        "lst1", server.HaggleRuleIn(floor_price=800,
                                    auto_counter=True),
        resp(), SELLER))
    for i in range(novel2.HAGGLE_MAX_AUTO_COUNTERS):
        out = _offer(db, 600 + i)
        assert out["status"] == "countered"
        run(server.decide_listing_offer(
            out["id"], server.OfferDecisionIn(action="reject"),
            None, BUYER))
    out = _offer(db, 650)
    assert out["status"] == "auto_rejected"  # cap -> polite decline
    # At/above floor goes to the seller as a normal pending offer.
    out = _offer(db, 820)
    assert out["status"] == "pending"
    # Delete rule: owner only.
    with pytest.raises(HTTPException):
        run(server.delete_haggle_rule("lst1", resp(), None, BUYER))
    gone = run(server.delete_haggle_rule(
        "lst1", resp(), None, SELLER))
    assert gone["enabled"] is False


# ---------------------------------------------------- wiring/guards
def test_novel2_rate_buckets_and_templates():
    assert server._rl_kind(
        "/api/listings/x/deal-receipt", "POST") == "novel2"
    assert server._rl_kind(
        "/api/deal-receipts/y/confirm", "POST") == "novel2"
    assert server._rl_kind(
        "/api/listings/x/price-vote", "GET") == "public_read"
    assert server._rl_kind(
        "/api/listings/x/price-vote", "POST") == "novel2"
    assert server._rl_kind("/api/market/heat", "GET") \
        == "public_read"
    assert server._rl_kind(
        "/api/listings/x/haggle-rule", "PUT") == "novel2"
    import notification_i18n
    for template in ("deal_receipt", "inspection_checklist",
                     "haggle_counter", "haggle_declined"):
        langs = notification_i18n.TEMPLATES[template]
        assert set(langs) == {"ar", "en", "ur", "hi", "bn", "fr"}


def test_huge_or_nonfinite_numbers_never_crash_pure_helpers():
    huge = 10 ** 400  # valid JSON int, float() raises OverflowError
    with pytest.raises(ValueError):
        novel2.validate_receipt_terms(huge, "good")
    assert novel2.validate_receipt_terms(500, "good") == {
        "final_price": 500.0, "condition": "good"}
    assert novel2.receipt_terms_match(
        {"final_price": huge, "condition": "good"}, 500, "good") \
        is False
    assert novel2.receipt_terms_match(
        {"final_price": 500, "condition": "good"}, 500, "good") \
        is True
    assert novel2.price_vote_aggregate([], huge)["available"] \
        is False
    with pytest.raises(ValueError):
        novel2.validate_haggle_rule(10, None, huge)
    assert novel2.haggle_decision(
        {"mode": "floor", "floor_price": 50}, 100, huge) is None
    assert novel2.vote_weight(
        {"available": True, "score": huge}, None) == 2.0
    assert novel2.vote_weight(
        {"available": True, "score": float("nan")}, None) == 0.5
    users = [str(i) for i in range(10)]
    assert novel2.heat_index(users, [], float("inf"))[
        "active_supply"] == 0
    assert novel2.heat_index(users, [], huge)["heat_index"] == 0


def test_malformed_collections_never_mint_gate_or_crash():
    # A bare string / dict must not mint distinct users past the
    # heat privacy gate by character/key iteration.
    for bad in ("abcdefghij", {c: 1 for c in "abcdefghij"}, 123,
                None, [True] * 10, [["x"]] * 10):
        out = novel2.heat_index(bad, [], 0)
        assert out["available"] is False
        assert "heat_index" not in out
    users = [f"u{i}" for i in range(10)]
    assert novel2.heat_index(users, [], 0)["available"] is True
    # Non-dict stored shapes fail closed, never crash.
    assert novel2.vote_weight("abc", None) == 1.0
    assert novel2.vote_weight(
        {"available": True, "score": True}, None) == 1.0
    assert novel2.haggle_floor("abc", 100) is None
    assert novel2.receipt_terms_match("abc", 100, "good") is False
    assert novel2.price_vote_aggregate(
        [{"user_id": ["x"], "vote": "fair", "weight": 1,
          "price_at_vote": 100}] * 6, 100)["available"] is False
    assert novel2.price_vote_aggregate(123, 100)["available"] \
        is False
