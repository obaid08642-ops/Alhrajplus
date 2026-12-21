"""Malformed stored rows must fail closed, never crash decision numbers."""
import decision_numbers as dn

HUGE = 10 ** 5000
BASE = {"convo_id": "c1", "sender_id": "buyer", "receiver_id": "seller",
        "ts": "2026-12-21T00:00:00Z"}


def test_non_dict_listing_fails_closed():
    for junk in ("x", [1], 5, True, None):
        assert dn.condition_block(junk)["items"] == []
        assert dn.decision_numbers(junk) == {
            "inconsistencies": [], "declared_not_verified": True}


def test_huge_int_message_ids_do_not_crash():
    for field in ("sender_id", "convo_id", "type"):
        assert dn.first_response_minutes(
            [{**BASE, field: HUGE}], "seller") == []
    assert dn.first_response_minutes(
        [{**BASE, "convo_id": HUGE}], "seller",
        {"c1": ["buyer", "seller"]}) == []


def test_unhashable_seller_id_hidden_for_set():
    assert dn.first_response_minutes(
        [{**BASE, "hidden_for": {"x"}}], ["seller"]) == []


def test_parse_dt_utc_overflow_is_none():
    assert dn.parse_dt("9999-12-31T23:00:00-12:00") is None
    assert dn.parse_dt("0001-01-01T01:00:00+12:00") is None


def test_healthy_unchanged():
    reply = {**BASE, "sender_id": "seller", "receiver_id": "buyer",
             "ts": "2026-12-21T00:30:00Z"}
    assert dn.first_response_minutes([BASE, reply], "seller") == [30.0]
    block = dn.condition_block(
        {"custom_fields": {"condition": "new", "battery_health": 95}})
    assert block["grade"] == "excellent"
    assert dn.decision_numbers({"price": 1000, "custom_fields": {}}) == {
        "price": 1000.0, "inconsistencies": [],
        "declared_not_verified": True}
    assert dn.parse_dt("2026-12-21T03:00:00+03:00").hour == 0
