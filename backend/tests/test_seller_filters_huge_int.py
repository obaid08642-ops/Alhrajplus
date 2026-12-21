"""Huge-int stored values must not crash seller classification.

str() on an int with >4300 digits raises ValueError
(int_max_str_digits); _text() stringified numeric legacy values
unguarded, so a malformed company/licence/store/enum field crashed
declared_trader_basis / seller_level_trader_basis / has_real_price /
parse_seller_filters instead of failing closed.
"""
import seller_filters as sf

HUGE = 10 ** 5000


def test_huge_int_declared_fields_do_not_crash():
    # Non-zero numeric company/licence still counts as declared,
    # matching declared_trader_clause()'s numeric arm.
    assert sf.declared_trader_basis(
        {"custom_fields": {"company_name": HUGE}}) == ["declared"]
    assert sf.declared_trader_basis(
        {"custom_fields": {"agent_license": HUGE}}) == ["declared_licence"]
    assert sf.declared_trader_basis(
        {"custom_fields": {"company_name": -HUGE}}) == ["declared"]
    # A huge int is not a trader enum value.
    assert sf.declared_trader_basis(
        {"custom_fields": {"seller_type": HUGE}}) == []
    assert sf.declared_trader_materialized(
        {"custom_fields": {"company_name": HUGE}}) is True


def test_huge_int_seller_level_fields_do_not_crash():
    assert sf.seller_level_trader_basis(
        {"store_name": HUGE, "store_description": "shop"}, 0) == ["storefront"]
    assert sf.seller_level_trader_basis({"account_type": HUGE}, 0) == []
    assert sf.classify_seller_type(
        {"custom_fields": {"company_name": HUGE}}) == {
        "seller_type": "trader", "seller_type_basis": ["declared"]}


def test_huge_int_price_and_filter_fields_do_not_crash():
    assert sf.has_real_price({"category": HUGE, "price": 100}) is True
    assert sf.has_real_price(
        {"price": 100, "custom_fields": {"price_mode": HUGE}}) is True
    assert sf.trust_tier_rank(HUGE) == -1
    for kwargs in ({"seller_type": HUGE}, {"min_trust": HUGE}):
        try:
            sf.parse_seller_filters(**kwargs)
        except ValueError as exc:
            assert "must be one of" in str(exc)
        else:
            raise AssertionError("expected ValueError")


def test_healthy_unchanged():
    assert sf.declared_trader_basis(
        {"custom_fields": {"company_name": 123}}) == ["declared"]
    assert sf.declared_trader_basis(
        {"custom_fields": {"company_name": 0}}) == []
    assert sf.declared_trader_basis(
        {"custom_fields": {"company_name": float("inf")}}) == []
    assert sf.declared_trader_basis(
        {"custom_fields": {"seller_type": " dealer "}}) == ["declared"]
    assert sf.classify_seller_type({"custom_fields": {}}) == {
        "seller_type": "individual", "seller_type_basis": []}
    assert sf.has_real_price({"price": 100}) is True
    assert sf.has_real_price({"price": 1}) is False
    assert sf.parse_seller_filters(seller_type="trader") == {
        "seller_type": "trader"}
