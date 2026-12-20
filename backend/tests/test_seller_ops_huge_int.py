"""Huge stored int must not crash seller quality scoring."""
import seller_ops


def test_huge_stored_int_is_not_an_amount_not_a_crash():
    assert seller_ops._amount(10 ** 400) is None
    result = seller_ops.quality_score(
        {"price": 10 ** 400, "title": "car for sale", "custom_fields": {}})
    price = [c for c in result["breakdown"] if c["key"] == "price"][0]
    assert price["points"] == 0


def test_normal_amount_unchanged():
    assert seller_ops._amount(2020) == 2020.0
    assert seller_ops._amount("1e400") is None
    assert seller_ops._amount(True) is None
