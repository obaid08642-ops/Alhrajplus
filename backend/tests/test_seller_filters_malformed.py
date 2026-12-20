"""Malformed stored rows must not crash or misclassify seller type."""
import seller_filters as sf


def test_non_dict_listing_and_user_do_not_crash():
    assert sf.classify_seller_type([1])["seller_type"] == "individual"
    assert sf.classify_seller_type("x")["seller_type"] == "individual"
    assert sf.seller_level_trader_basis("x", 0) == []
    assert sf.has_real_price([1]) is False


def test_container_and_nonfinite_names_do_not_classify():
    for bad in ([], {}, ["dealer"], {"name": "x"},
                float("nan"), float("inf")):
        assert sf.declared_trader_basis(
            {"custom_fields": {"company_name": bad}}) == []
        assert sf.declared_trader_basis(
            {"custom_fields": {"agent_license": bad}}) == []
    # Normal declared signals unchanged.
    assert sf.declared_trader_basis(
        {"custom_fields": {"company_name": "Acme"}}) == ["declared"]
    assert sf.declared_trader_basis(
        {"custom_fields": {"agent_license": 123}}) == ["declared_licence"]


def test_malformed_active_count_fails_closed():
    for bad in (float("inf"), float("nan"), 10.9, True, [12], None):
        assert "active_volume" not in sf.seller_level_trader_basis({}, bad)
    assert "active_volume" in sf.seller_level_trader_basis({}, 10)
    assert "active_volume" in sf.seller_level_trader_basis({}, "12")


def test_empty_container_hours_and_store_name_not_storefront():
    user = {"store_name": [], "business_hours": {"mon": [[]]}}
    assert sf.seller_level_trader_basis(user, 0) == []
    user = {"store_name": "Shop", "business_hours": {"mon": ["9-5"]}}
    assert sf.seller_level_trader_basis(user, 0) == ["storefront"]
