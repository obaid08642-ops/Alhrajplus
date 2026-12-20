"""Competitor-gap batch 2, slice A: decision numbers + declared
condition block + valuation/days-to-sell + seller response time.

Locks the honesty rules: fabrika needs factory paint AND no accidents,
grades need >=2 declared signals, estimates/days need >=8 samples,
response time needs >=3, inconsistencies are flagged not hidden, and
country isolation holds on every new surface.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from mongomock_motor import AsyncMongoMockClient

import decision_numbers as dn
import server
import taxonomy as tx


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)


def car(cf, price=100000):
    return {"price": price, "category": "cars",
            "subcategory": "cars_used", "custom_fields": cf}


# ------------------------------------------------------------- condition
def test_fabrika_needs_factory_paint_and_no_accidents():
    both = dn.condition_block(car({
        "paint_status": "factory_paint", "accident_history": "none",
        "inspection_status": "recent", "condition": "excellent"}))
    assert "fabrika" in both["badges"]
    assert "no_accidents" in both["badges"]
    assert "inspected" in both["badges"]
    assert both["grade"] == "excellent"
    assert both["declared_not_verified"] is True
    # Factory paint alone must never imply accident-free.
    paint_only = dn.condition_block(car({"paint_status": "factory_paint"}))
    assert paint_only["badges"] == []
    assert paint_only["grade"] is None  # <2 signals: fact, not grade
    # Factory paint + declared accident: no fabrika, grade capped.
    crashed = dn.condition_block(car({
        "paint_status": "factory_paint", "accident_history": "major",
        "condition": "excellent", "inspection_status": "recent"}))
    assert "fabrika" not in crashed["badges"]
    assert crashed["grade"] == "fair"  # one bad caps below good


def test_condition_tones_and_bad_grade():
    block = dn.condition_block(car({
        "condition": "needs_repair", "accident_history": "major",
        "inspection_status": "expired"}))
    tones = {i["key"]: i["tone"] for i in block["items"]}
    assert tones == {"condition": "bad", "accident_history": "bad",
                     "inspection_status": "warn"}
    assert block["grade"] == "needs_attention"


def test_condition_phone_battery_and_warranty():
    block = dn.condition_block({"custom_fields": {
        "condition": "like_new", "battery_health": 91,
        "repair_history": "never", "warranty": "agent_warranty"}})
    assert block["grade"] == "excellent"
    assert "battery_85_plus" in block["badges"]
    assert "never_repaired" in block["badges"]
    assert "warranty_active" in block["badges"]
    weak = dn.condition_block({"custom_fields": {
        "condition": "good", "battery_health": 72}})
    assert {i["key"]: i["tone"] for i in weak["items"]}[
        "battery_health"] == "warn"
    assert "battery_85_plus" not in weak["badges"]
    # Absurd battery % is dropped, never clamped into a claim.
    absurd = dn.condition_block({"custom_fields": {
        "battery_health": 140, "condition": "good"}})
    assert [i["key"] for i in absurd["items"]] == ["condition"]


def test_condition_realestate_and_livestock_and_unknown():
    flat = dn.condition_block({"custom_fields": {
        "condition": "excellent", "finishing_level": "super_lux"}})
    assert flat["grade"] == "excellent"
    assert "lux_finish" in flat["badges"]
    goat = dn.condition_block({"custom_fields": {
        "health_status": "healthy", "condition": "good"}})
    assert "healthy" in goat["badges"]
    # Unknown declared value surfaces neutral, never moves the grade.
    odd = dn.condition_block(car({"condition": "mystery",
                                  "accident_history": "unknown"}))
    assert odd["signals"] == 0 and odd["grade"] is None
    assert all(i["tone"] == "neutral" for i in odd["items"])
    assert dn.condition_block({})["items"] == []


# ------------------------------------------------------- decision numbers
def test_installment_math():
    n = dn.decision_numbers(car({
        "down_payment": 20000, "monthly_installment": 3000,
        "installment_months": 24}))
    assert n["total_installments"] == 72000
    assert n["total_cost"] == 92000
    assert n["remaining_after_down"] == 80000
    assert n["inconsistencies"] == []
    # Years fallback (realestate shape).
    y = dn.decision_numbers({"price": 2000000, "custom_fields": {
        "down_payment": 500000, "monthly_installment": 20000,
        "installment_years": 5}})
    assert y["installment_months"] == 60
    assert y["total_cost"] == 500000 + 20000 * 60


def test_takeover_over_plus_paid():
    n = dn.decision_numbers({"price": 3000000, "custom_fields": {
        "deal_type": "takeover", "over_amount": 400000,
        "paid_amount": 600000}})
    assert n["takeover_total"] == 1000000
    assert n["inconsistencies"] == []
    # Only one side declared: no invented total.
    half = dn.decision_numbers({"custom_fields": {
        "deal_type": "takeover", "over_amount": 400000}})
    assert "takeover_total" not in half


def test_decision_inconsistencies_flagged_not_hidden():
    n = dn.decision_numbers(car({
        "down_payment": 150000, "monthly_installment": 3000}))
    assert "down_payment_exceeds_price" in n["inconsistencies"]
    assert "remaining_after_down" not in n  # no negative remainder
    assert "installment_term_missing" in n["inconsistencies"]
    assert n["down_payment"] == 150000  # declared figure still shows
    mismatch = dn.decision_numbers(car({
        "monthly_installment": 1000, "installment_months": 12,
        "installment_years": 2}))
    assert "installment_term_mismatch" in mismatch["inconsistencies"]
    assert mismatch["installment_months"] == 12  # explicit months wins
    wrong_deal = dn.decision_numbers({"custom_fields": {
        "deal_type": "sale", "over_amount": 1000, "paid_amount": 2000}})
    assert "takeover_amounts_without_takeover" in \
        wrong_deal["inconsistencies"]


def test_decision_sanity_caps():
    n = dn.decision_numbers(car({
        "down_payment": -5, "monthly_installment": "abc",
        "installment_months": 9999, "over_amount": 10 ** 15}))
    # All-invalid still embeds: the warning must reach the buyer.
    assert dn.has_decision_numbers(n)
    assert "invalid_down_payment" in n["inconsistencies"]
    assert "invalid_monthly_installment" in n["inconsistencies"]
    assert "invalid_installment_months" in n["inconsistencies"]
    # over_amount is a realestate field: scoped off a car entirely.
    assert "over_amount" not in n
    re_n = dn.decision_numbers({"price": 100, "category": "realestate",
                                "custom_fields": {
                                    "deal_type": "takeover",
                                    "over_amount": 10 ** 15}})
    assert "over_amount_out_of_range" in re_n["inconsistencies"]
    # Numeric strings (legacy rows) still parse; booleans never do.
    s = dn.decision_numbers(car({
        "down_payment": "20,000", "monthly_installment": True,
        "installment_months": "12"}))
    assert s["down_payment"] == 20000
    assert "monthly_installment" not in s
    # No down payment declared -> total_cost is NOT monthly*months.
    nodown = dn.decision_numbers(car({
        "monthly_installment": 1000, "installment_months": 10}))
    assert nodown["total_installments"] == 10000
    assert "total_cost" not in nodown


# ------------------------------------------------------------ statistics
def test_valuation_gate_and_estimate():
    assert dn.valuation_estimate([100] * 7, "country_category") is None
    est = dn.valuation_estimate(
        [100, 200, 300, 400, 500, 600, 700, 800], "city_subcategory")
    assert est["samples"] == 8 and est["scope"] == "city_subcategory"
    assert est["p25"] <= est["median"] <= est["p75"]
    assert est["confidence"] == "low"
    big = dn.valuation_estimate([1000] * 60, "country_category")
    assert big["confidence"] == "high" and big["median"] == 1000


def test_days_to_sell_gate_bands_and_sanity():
    assert dn.expected_days_to_sell([5] * 7, "x") is None
    fast = dn.expected_days_to_sell([1, 2, 3, 4, 5, 6, 7, 8], "x")
    assert fast["band"] == "fast" and fast["median_days"] <= 14
    slow = dn.expected_days_to_sell([90] * 8, "x")
    assert slow["band"] == "slow"
    # Negative/absurd durations dropped before the gate.
    assert dn.expected_days_to_sell(
        [-1, 99999] + [10] * 7, "x") is None
    same_day = dn.expected_days_to_sell([0] * 8, "x")
    assert same_day["median_days"] == 0  # sold same day is real


def test_response_time_summary_gate_and_buckets():
    assert dn.response_time_summary([30, 40]) is None
    assert dn.response_time_summary([10, 20, 30])["bucket"] == \
        "within_hour"
    assert dn.response_time_summary([300] * 3)["bucket"] == "same_day"
    assert dn.response_time_summary([1000] * 3)["bucket"] == "within_day"
    assert dn.response_time_summary([5000] * 3)["bucket"] == "slower"


def test_first_response_minutes_rules():
    def msg(convo, sender, receiver, minutes, **kw):
        return {"convo_id": convo, "sender_id": sender,
                "receiver_id": receiver,
                "ts": (NOW + timedelta(minutes=minutes)).isoformat(),
                **kw}
    rows = [
        # c1: buyer -> seller reply in 30m (later chatter ignored)
        msg("c1", "buyer", "seller", 0), msg("c1", "seller", "buyer", 30),
        msg("c1", "buyer", "seller", 40), msg("c1", "seller", "buyer", 90),
        # c2: seller opens, buyer answers, seller replies 60m after buyer
        msg("c2", "seller", "buyer", 0), msg("c2", "buyer", "seller", 10),
        msg("c2", "seller", "buyer", 70),
        # c3: never answered -> no sample
        msg("c3", "buyer", "seller", 0),
        # c4: system + self + deleted rows never count
        msg("c4", "system", "seller", 0),
        msg("c4", "seller", "seller", 5),
        msg("c4", "buyer", "seller", 10, deleted=True),
        msg("c4", "seller", "buyer", 20),
    ]
    assert sorted(dn.first_response_minutes(rows, "seller")) == [30, 60]


# -------------------------------------------------------------- taxonomy
def _field(cat, key):
    return next(f for f in tx.get_category(cat)["fields"]
                if f["key"] == key)


def test_taxonomy_batch2_fields_labels_dialect():
    assert tx.validate_taxonomy() == []
    for cat in ("cars", "phones"):
        f = _field(cat, "installment_months")
        assert f["type"] == "number" and f["filterable"] is True
        assert f["group"] == "commerce"
        assert set(f["labels"]) == set(tx.LANGS)
        assert f["label_ar_by_country"]["EG"] == "مدة التقسيط (شهر)"
    for key, eg in (("over_amount", "أوفر"), ("paid_amount", "المدفوع")):
        f = _field("realestate", key)
        assert f["filterable"] is True and f["group"] == "commerce"
        assert f["visible_when"] == {"field": "deal_type",
                                     "in": ["takeover"]}
        assert set(f["labels"]) == set(tx.LANGS)
        assert f["label_ar_by_country"]["EG"] == eg
        assert f["search_synonyms_ar"]
    assert _field("cars", "monthly_installment")[
        "label_ar_by_country"]["EG"] == "القسط"
    assert _field("cars", "down_payment")[
        "label_ar_by_country"]["EG"] == "المقدم"
    # Card projection carries the embed inputs (pruned after compute).
    for key in ("paint_status", "accident_history", "down_payment",
                "monthly_installment", "installment_months",
                "over_amount", "paid_amount"):
        assert f"custom_fields.{key}" in server.CARD_PROJECTION


def test_rate_limit_bucket_covers_new_endpoints():
    assert server._rl_kind("/api/valuation", "POST") == "price_stats"
    assert server._rl_kind(
        "/api/listings/x/valuation", "GET") == "price_stats"
    assert server._rl_kind(
        "/api/sellers/x/response-time", "GET") == "price_stats"


# ----------------------------------------------------------- integration
@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["decision_batch2"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def listing(lid, uid="seller1", *, price=50000, cc="SA", status="active",
            cf=None, city="الرياض", created=None, sold_at=None,
            category="cars", subcategory="cars_used"):
    row = {
        "id": lid, "user_id": uid, "country_code": cc,
        "title": f"Batch2 item {lid}", "description": "وصف",
        "price": price,
        "currency": "ر.س" if cc == "SA" else "ج.م",
        "currency_code": "SAR" if cc == "SA" else "EGP",
        "category": category, "subcategory": subcategory, "city": city,
        "images": ["https://img.example/x.jpg"], "image_count": 1,
        "status": status, "moderation": "approved",
        "created_at": (created or NOW).isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
        "custom_fields": cf or {},
        "search_blob": f"batch2 item {lid}",
    }
    if sold_at:
        row["sold_at"] = sold_at.isoformat()
    return row


async def seed_market(db):
    await db.users.insert_many([
        {"id": "seller1", "country_code": "SA", "name": "S1",
         "created_at": NOW.isoformat()},
        {"id": "seller2", "country_code": "EG", "name": "S2",
         "created_at": NOW.isoformat()},
    ])
    rows = []
    # Subject + 8 SA comparables in same city/subcategory.
    rows.append(listing("subject", price=52000, cf={
        "condition": "excellent", "paint_status": "factory_paint",
        "accident_history": "none", "inspection_status": "recent",
        "down_payment": 10000, "monthly_installment": 2000,
        "installment_months": 24}))
    for i in range(8):
        rows.append(listing(f"comp{i}", uid=f"comp-seller{i}",
                            price=40000 + i * 2000))
    # EG comparables must never enter the SA estimate.
    for i in range(8):
        rows.append(listing(f"eg{i}", uid="seller2", cc="EG",
                            price=900000, city="القاهرة"))
    # 8 sold SA cars, 10 days on market each.
    for i in range(8):
        rows.append(listing(
            f"sold{i}", uid=f"sold-seller{i}", status="sold",
            created=NOW - timedelta(days=20),
            sold_at=NOW - timedelta(days=10)))
    # Expired rows are NOT sales and must not move days-to-sell.
    for i in range(8):
        rows.append(listing(
            f"exp{i}", status="expired",
            created=NOW - timedelta(days=200),
            sold_at=None))
    await db.listings.insert_many(rows)


def test_valuation_endpoint_estimate_days_position(db):
    async def scenario():
        await seed_market(db)
        return await server.listing_valuation("subject")
    out = run(scenario())
    assert out["estimate"]["samples"] == 8
    assert out["estimate"]["scope"] == "city_subcategory"
    assert out["estimate"]["median"] < 100000  # EG 900k never mixed in
    assert out["country_code"] == "SA"
    assert out["currency_code"] == "SAR"
    assert out["position"] is not None
    days = out["expected_days_to_sell"]
    assert days["samples"] == 8 and days["median_days"] == 10
    assert days["band"] == "fast"


def test_valuation_gate_below_eight_and_not_public(db):
    async def scenario():
        await db.users.insert_one(
            {"id": "seller1", "country_code": "SA", "name": "S1"})
        await db.listings.insert_many(
            [listing(f"few{i}", price=10000 + i) for i in range(5)]
            + [listing("hidden", status="paused")])
        post = await server.valuation(server.ValuationIn(
            category="cars", subcategory="cars_used",
            country_code="SA", price=10000))
        hidden = await server.listing_valuation("hidden")
        missing = await server.listing_valuation("nope")
        return post, hidden, missing
    post, hidden, missing = run(scenario())
    assert post["estimate"] is None
    assert post["reason"] == "insufficient_samples"
    assert post["expected_days_to_sell"] is None
    assert hidden["estimate"] is None and hidden["reason"] == "not_public"
    assert missing["estimate"] is None


def test_valuation_post_widening_and_validation(db):
    async def scenario():
        await seed_market(db)
        # Unknown city widens to country+subcategory, still SA-only.
        out = await server.valuation(server.ValuationIn(
            category="cars", subcategory="cars_used", city="جدة",
            country_code="SA", price=50000))
        city_only = await server.valuation(server.ValuationIn(
            category="cars", city="الرياض", country_code="SA",
            price=50000))
        assert city_only["estimate"]["scope"] == "city_category"
        with pytest.raises(Exception) as exc:
            await server.valuation(server.ValuationIn(
                category="cars", subcategory="smartphones",
                country_code="SA"))
        return out, exc.value
    out, exc = run(scenario())
    assert out["estimate"]["scope"] == "country_subcategory"
    assert out["estimate"]["samples"] == 9  # subject counts pre-listing
    assert getattr(exc, "status_code", None) == 422


def test_response_time_endpoint_country_scoped(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "seller1", "country_code": "SA", "name": "S1"},
            {"id": "quiet", "country_code": "SA", "name": "Q"},
        ])
        convos, messages = [], []
        for i, reply_min in enumerate((30, 60, 90)):
            convo = f"buyer{i}_seller1"
            convos.append({"id": convo,
                           "participants": [f"buyer{i}", "seller1"],
                           "country_code": "SA",
                           "last_ts": NOW.isoformat()})
            messages += [
                {"id": f"m{i}a", "convo_id": convo,
                 "sender_id": f"buyer{i}", "receiver_id": "seller1",
                 "country_code": "SA", "ts": NOW.isoformat()},
                {"id": f"m{i}b", "convo_id": convo,
                 "sender_id": "seller1", "receiver_id": f"buyer{i}",
                 "country_code": "SA",
                 "ts": (NOW + timedelta(minutes=reply_min)).isoformat()},
            ]
        # EG conversation for the same seller: other market, excluded.
        convos.append({"id": "egbuyer_seller1",
                       "participants": ["egbuyer", "seller1"],
                       "country_code": "EG", "last_ts": NOW.isoformat()})
        messages += [
            {"id": "ega", "convo_id": "egbuyer_seller1",
             "sender_id": "egbuyer", "receiver_id": "seller1",
             "country_code": "EG", "ts": NOW.isoformat()},
            {"id": "egb", "convo_id": "egbuyer_seller1",
             "sender_id": "seller1", "receiver_id": "egbuyer",
             "country_code": "EG",
             "ts": (NOW + timedelta(minutes=5)).isoformat()},
        ]
        await db.conversations.insert_many(convos)
        await db.messages.insert_many(messages)
        fast = await server.seller_response_time("seller1")
        quiet = await server.seller_response_time("quiet")
        with pytest.raises(Exception) as exc:
            await server.seller_response_time("ghost")
        return fast, quiet, exc.value
    fast, quiet, exc = run(scenario())
    assert fast["samples"] == 3 and fast["median_minutes"] == 60
    assert fast["bucket"] == "within_hour"
    assert quiet["median_minutes"] is None and quiet["samples"] == 0
    assert getattr(exc, "status_code", None) == 404


def test_card_and_detail_embeds_lean_and_full(db):
    async def scenario():
        await seed_market(db)
        subject = await db.listings.find_one({"id": "subject"})
        card = dict(subject)
        card["custom_fields"] = dict(subject["custom_fields"])
        await server._attach_card_extras([card], "ar")
        detail = dict(subject)
        server._attach_decision_blocks(detail)
        plain = listing("plain", cf={"condition": "good"})
        server._attach_decision_blocks(plain, card=True)
        return card, detail, plain
    card, detail, plain = run(scenario())
    # Card: grade+badges only, numbers present, source keys pruned.
    assert card["condition_block"]["grade"] == "excellent"
    assert "fabrika" in card["condition_block"]["badges"]
    assert "items" not in card["condition_block"]
    assert card["decision_numbers"]["total_cost"] == 10000 + 2000 * 24
    assert "price" not in card["decision_numbers"]
    assert "paint_status" not in card["custom_fields"]
    assert "down_payment" not in card["custom_fields"]
    # Detail: full items.
    assert detail["condition_block"]["items"]
    assert detail["condition_block"]["declared_not_verified"] is True
    # Plain cash listing: no decision embed fabricated.
    assert "decision_numbers" not in plain


# ------------------------------------------- re-review regressions (batch2)
def test_legacy_arabic_condition_values_resolve_and_score():
    # Declared MAJOR accident in legacy Arabic must cap the grade —
    # before the fix it was an unscored unknown and grade was excellent.
    crashed = dn.condition_block({"category": "cars", "custom_fields": {
        "paint_status": "factory_paint", "condition": "excellent",
        "accident_history": "حوادث كبيرة"}})
    assert crashed["grade"] == "fair"
    assert {i["key"]: i["value"] for i in crashed["items"]}[
        "accident_history"] == "major"
    # Full legacy-Arabic fabrika combination earns the badge.
    legacy = dn.condition_block({"category": "cars", "custom_fields": {
        "paint_status": "بدي وكالة", "accident_history": "بدون حوادث",
        "condition": "ممتازة", "inspection_status": "فحص حديث"}})
    assert "fabrika" in legacy["badges"]
    assert "inspected" in legacy["badges"]
    assert legacy["grade"] == "excellent"
    # EG dialect label spelling resolves too.
    eg = dn.condition_block({"category": "cars", "custom_fields": {
        "paint_status": "فابريكا بره وجوه",
        "accident_history": "بدون حوادث"}})
    assert "fabrika" in eg["badges"]


def test_condition_junk_types_and_unknown_cap_and_category_scope():
    junk = dn.condition_block({"custom_fields": {
        "condition": True, "paint_status": ["factory_paint"],
        "accident_history": {"x": 1}, "warranty": 123}})
    assert junk["items"] == [] and junk["grade"] is None
    # Unrecognized declared value caps grade at fair.
    odd = dn.condition_block({"category": "cars", "custom_fields": {
        "condition": "excellent", "paint_status": "factory_paint",
        "accident_history": "mystery_bad"}})
    assert odd["grade"] == "fair"
    # Car signals stuffed on a phone mint no fabrika/grade input.
    phone = dn.condition_block({"category": "phones", "custom_fields": {
        "paint_status": "factory_paint", "accident_history": "none",
        "condition": "excellent", "battery_health": 95}})
    assert "fabrika" not in phone["badges"]
    assert {i["key"] for i in phone["items"]} == {
        "condition", "battery_health"}


def test_decision_legacy_deal_type_missing_deal_and_scope():
    legacy = dn.decision_numbers({"price": 100, "category": "realestate",
                                  "custom_fields": {
                                      "deal_type": "للتقبيل",
                                      "over_amount": 10,
                                      "paid_amount": 20}})
    assert legacy["inconsistencies"] == []
    eg = dn.decision_numbers({"price": 100, "category": "realestate",
                              "custom_fields": {
                                  "deal_type": "للتنازل",
                                  "over_amount": 10, "paid_amount": 20}})
    assert eg["inconsistencies"] == []
    missing = dn.decision_numbers({"price": 100, "custom_fields": {
        "over_amount": 10, "paid_amount": 20}})
    assert "takeover_amounts_without_takeover" in \
        missing["inconsistencies"]
    sofa = dn.decision_numbers({"price": 100, "category": "furniture",
                                "custom_fields": {
                                    "down_payment": 10,
                                    "monthly_installment": 5,
                                    "installment_months": 12,
                                    "over_amount": 1, "paid_amount": 2}})
    assert not dn.has_decision_numbers(sofa)
    no_inst = dn.decision_numbers({
        "price": 100000, "category": "realestate", "custom_fields": {
            "installment_available": False, "monthly_installment": 1000,
            "installment_years": 5}})
    assert "installment_numbers_without_installment" in \
        no_inst["inconsistencies"]


def test_first_response_third_party_and_system_variants():
    def msg(convo, sender, receiver, minutes, **kw):
        return {"convo_id": convo, "sender_id": sender,
                "receiver_id": receiver,
                "ts": (NOW + timedelta(minutes=minutes)).isoformat(), **kw}
    rows = [
        msg("c1", "third", "other", 0),          # not to the seller
        msg("c1", "buyer", "seller", 10),
        msg("c1", "seller", "other", 20),        # reply to wrong party
        msg("c1", "seller", "buyer", 70),
        msg("c2", "SYSTEM", "seller", 0),
        msg("c2", "buyer", "seller", 10, type="system_notice"),
        msg("c2", "buyer", "seller", 20),
        msg("c2", "seller", "buyer", 50),
    ]
    assert sorted(dn.first_response_minutes(rows, "seller")) == [30, 60]
    intruder = [msg("c3", "intruder", "seller", 0),
                msg("c3", "seller", "intruder", 5)]
    assert dn.first_response_minutes(
        intruder, "seller",
        participants={"c3": ["buyer", "seller"]}) == []


def test_sold_query_drops_expiry_clauses_and_republished(db):
    q, _cc, _code = server._sold_stats_query("SA", "cars", "cars_used")
    blob = str(q)
    assert "expires_at" not in blob and "auction_end_at" not in blob
    assert "republish_count" in blob

    async def scenario():
        rows = []
        # 8 genuinely sold, expiry already past: must still count.
        for i in range(8):
            row = listing(f"past{i}", uid=f"past-seller{i}",
                          status="sold",
                          created=NOW - timedelta(days=20),
                          sold_at=NOW - timedelta(days=10))
            row["expires_at"] = (NOW - timedelta(days=1)).isoformat()
            rows.append(row)
        # 8 republished-then-sold "1 day" rows: renewal reset
        # created_at, so they must NOT enter the sample.
        for i in range(8):
            row = listing(f"repub{i}", uid=f"repub-seller{i}",
                          status="sold",
                          created=NOW - timedelta(days=2),
                          sold_at=NOW - timedelta(days=1))
            row["republish_count"] = 5
            row["last_republished_at"] = (
                NOW - timedelta(days=2)).isoformat()
            rows.append(row)
        # 8 future-sold_at rows: not sales that happened.
        for i in range(8):
            rows.append(listing(
                f"future{i}", uid=f"future-seller{i}", status="sold",
                created=NOW - timedelta(days=30),
                sold_at=NOW + timedelta(days=5)))
        await db.listings.insert_many(rows)
        return await server._valuation_payload(
            "SA", "cars", "cars_used", city="الرياض")
    out = run(scenario())
    assert out["expected_days_to_sell"]["samples"] == 8
    assert out["expected_days_to_sell"]["median_days"] == 10


def test_valuation_per_seller_cap_blocks_flooding(db):
    async def scenario():
        rows = [listing(f"flood{i}", uid="one-seller", price=1000)
                for i in range(8)]
        rows += [listing(f"floodsold{i}", uid="one-seller",
                         status="sold",
                         created=NOW - timedelta(days=2),
                         sold_at=NOW - timedelta(days=1))
                 for i in range(8)]
        await db.listings.insert_many(rows)
        return await server._valuation_payload(
            "SA", "cars", "cars_used", city="الرياض")
    out = run(scenario())
    # Cap 3/seller: one seller alone never clears the 8-sample gate.
    assert out["estimate"] is None and out["estimate_samples"] == 3
    assert out["expected_days_to_sell"] is None
    assert out["expected_days_samples"] == 3


def test_valuation_post_422s_and_blocked_subject(db):
    async def scenario():
        await seed_market(db)
        with pytest.raises(Exception) as exc:
            await server.valuation(server.ValuationIn(
                category="cars", country_code="XX"))
        assert getattr(exc.value, "status_code", None) == 422
        # Blocked seller's subject: no valuation (batch1 block law).
        await db.users.insert_one(
            {"id": "viewer1", "country_code": "SA", "name": "V"})
        await db.blocks.insert_one(
            {"blocker_id": "viewer1", "blocked_id": "seller1"})

        class _Req:
            headers = {}
            cookies = {}
        orig = server._viewer_blocked_ids

        async def fake_blocked(request):
            return ["seller1"]
        server._viewer_blocked_ids = fake_blocked
        try:
            blocked = await server.listing_valuation("subject", _Req())
        finally:
            server._viewer_blocked_ids = orig
        return blocked
    out = run(scenario())
    assert out["estimate"] is None and out["reason"] == "not_public"
    with pytest.raises(Exception):
        server.ValuationIn(category="cars", price=True)


def test_response_time_excludes_banned_and_blocked_counterparts(db):
    async def scenario():
        await db.users.insert_many([
            {"id": "seller1", "country_code": "SA", "name": "S1"},
            {"id": "banned-buyer", "country_code": "SA", "banned": True},
            {"id": "blocked-buyer", "country_code": "SA"},
        ])
        await db.blocks.insert_one(
            {"blocker_id": "seller1", "blocked_id": "blocked-buyer"})
        convos, messages = [], []
        for buyer in ("banned-buyer", "blocked-buyer", "alt-buyer"):
            convo = f"{buyer}_seller1"
            convos.append({"id": convo,
                           "participants": [buyer, "seller1"],
                           "country_code": "SA",
                           "last_ts": NOW.isoformat()})
            messages += [
                {"id": f"{buyer}a", "convo_id": convo,
                 "sender_id": buyer, "receiver_id": "seller1",
                 "country_code": "SA", "ts": NOW.isoformat()},
                {"id": f"{buyer}b", "convo_id": convo,
                 "sender_id": "seller1", "receiver_id": buyer,
                 "country_code": "SA",
                 "ts": (NOW + timedelta(minutes=5)).isoformat()},
            ]
        await db.conversations.insert_many(convos)
        await db.messages.insert_many(messages)
        return await server.seller_response_time("seller1")
    out = run(scenario())
    # Only the clean counterpart remains: below the 3-sample gate.
    assert out["median_minutes"] is None and out["samples"] == 1


def test_card_surfaces_prune_and_embed(db):
    async def scenario():
        await seed_market(db)
        subject = await db.listings.find_one({"id": "subject"})
        await db.favorites.insert_one(
            {"user_id": "seller1", "listing_id": "subject"})
        favs = await server.list_favorites(
            country_code="SA",
            user={"id": "seller1", "country_code": "SA"})
        detail = dict(subject)
        detail["custom_fields"] = dict(subject["custom_fields"])
        detail["currency_code"] = ""
        detail["country_code"] = "EG"
        server._attach_decision_blocks(detail)
        return favs, detail
    favs, detail = run(scenario())
    card = favs[0]
    assert "fabrika" in card["condition_block"]["badges"]
    assert "paint_status" not in card["custom_fields"]
    assert "down_payment" not in card["custom_fields"]
    assert detail["decision_numbers"]["currency_code"] == "EGP"


def test_decision_absurd_math_never_mints_totals():
    n = dn.decision_numbers({"price": float("nan"), "category": "cars",
                             "custom_fields": {
                                 "down_payment": float("inf"),
                                 "monthly_installment": -100,
                                 "installment_months": 12.5,
                                 "installment_years": 0.04}})
    assert "total_installments" not in n and "total_cost" not in n
    assert "price" not in n
    assert len(n["inconsistencies"]) >= 3


def test_valuation_excludes_pending_demo_banned_comparables(db):
    async def scenario():
        rows = []
        for i in range(8):
            rows.append(listing(f"ok{i}", uid=f"ok-seller{i}",
                                price=50000))
        for i, mutate in enumerate((
                {"moderation": "pending"}, {"moderation": "rejected"},
                {"is_demo": True}, {"seller_banned": True},
                {"title": "TEST flood"}, {"currency_code": "USD",
                                           "currency": "$"},
                {"custom_fields": {"price_mode": "free"}},
                {"listing_format": "auction"})):
            row = listing(f"bad{i}", uid=f"bad-seller{i}", price=1)
            row.update(mutate)
            rows.append(row)
        await db.listings.insert_many(rows)
        return await server._valuation_payload(
            "SA", "cars", "cars_used", city="الرياض")
    out = run(scenario())
    assert out["estimate"]["samples"] == 8
    assert out["estimate"]["median"] == 50000


def test_response_time_banned_seller_404(db):
    async def scenario():
        await db.users.insert_one(
            {"id": "banned-seller", "country_code": "SA", "banned": True})
        with pytest.raises(Exception) as exc:
            await server.seller_response_time("banned-seller")
        return exc.value
    assert getattr(run(scenario()), "status_code", None) == 404


def test_huge_stored_int_is_not_a_number_not_a_crash():
    # Legacy/imported rows can carry a huge JSON int in a numeric
    # custom_field or price; float(10**400) raises OverflowError,
    # which must read as "no usable number", never crash the
    # listing detail embed.
    assert dn._number(10 ** 400) is None
    out = dn.decision_numbers(car({"installment_months": 10 ** 400}))
    assert "invalid_installment_months" in out["inconsistencies"]
    out = dn.decision_numbers(car({}, price=10 ** 400))
    assert "price" not in out
    assert dn._number(2020) == 2020.0


def test_malformed_stats_inputs_never_mint_samples_or_crash():
    # A bare string/dict is one malformed value, not a sample list:
    # "12345678" used to pass the >=8 honesty gate as digit-prices.
    assert dn.valuation_estimate("12345678", "x") is None
    assert dn.valuation_estimate({str(i): 1 for i in range(1, 10)}, "x") is None
    assert dn.expected_days_to_sell("12345678", "x") is None
    assert dn.response_time_summary("123") is None
    assert dn.has_decision_numbers("inconsistencies") is False
    assert dn.has_decision_numbers(["x"]) is False
    msgs = [
        {"convo_id": "c", "sender_id": "b", "receiver_id": "seller1",
         "ts": "2026-01-01T00:00:00Z", "hidden_for": "seller1"},
        {"convo_id": "c", "sender_id": "seller1", "receiver_id": "b",
         "ts": "2026-01-01T01:00:00Z"},
    ]
    assert dn.first_response_minutes(msgs, "seller1", participants=[]) == [60.0]
    # Healthy inputs unchanged.
    assert dn.valuation_estimate([100] * 8, "city")["median"] == 100
    assert dn.has_decision_numbers({"inconsistencies": ["x"]}) is True
