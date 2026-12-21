"""Malformed country/currency values must fail closed with the existing
machine codes, never crash on str() of a huge int (4300-digit limit)
and never silently accept a supplied non-string currency."""
import pytest

import country_policy as cp

HUGE = 10 ** 5000


def test_huge_int_country_is_unsupported_not_a_str_crash():
    with pytest.raises(ValueError, match="unsupported_country"):
        cp.country_code_strict(HUGE)
    with pytest.raises(ValueError, match="unsupported_country"):
        cp.country_rules(HUGE)
    with pytest.raises(ValueError, match="unsupported_country"):
        cp.country_code_strict(True)


def test_supplied_non_string_currency_is_rejected_not_replaced():
    with pytest.raises(ValueError, match="currency_not_in_country"):
        cp.normalize_currency("SA", HUGE)
    with pytest.raises(ValueError, match="currency_not_in_country"):
        cp.normalize_currency("SA", None, 123)


def test_aliases_non_iterable_is_empty_not_a_crash():
    assert cp.countries_for_city_aliases(123) == {}
    assert cp.countries_for_city_aliases({"Riyadh": 1}) == {}
    assert cp.countries_for_city_aliases([HUGE, None, ""]) == {}


def test_healthy_unchanged():
    assert cp.country_code_strict(" sa ") == "SA"
    assert cp.country_code_or_default("XX") == "SA"
    symbol, code = cp.normalize_currency("SA", "SAR")
    assert code == "SAR" and symbol
    assert cp.normalize_currency("SA", None, None)[1] == "SAR"
