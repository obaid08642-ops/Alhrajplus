"""Malformed stored masked-numbers config fails closed, never crashes."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import masked_numbers


def test_malformed_config_is_disabled_not_crash():
    for cfg in ([{"x": 1}], "on", {"masked_numbers": "on"},
                {"masked_numbers": [{"enabled": True}]},
                {"masked_numbers": {"enabled": "false", "provider": "p",
                                    "countries": ["SA"]}},
                {"masked_numbers": {"enabled": True, "provider": "p",
                                    "countries": "SAX"}}):
        status = masked_numbers.masked_status(cfg, "SA")
        assert status["enabled"] is False
        assert status["available"] is False
        assert isinstance(status["countries"], list)
    try:
        masked_numbers.masked_call({"masked_numbers": "on"},
                                   country_code="SA", listing_id="L1",
                                   seller_phone="+966500000000")
    except masked_numbers.MaskedNumbersUnavailable as exc:
        assert str(exc) == "masked_numbers_disabled"
    else:
        raise AssertionError("malformed config must stay unavailable")


def test_well_formed_config_unchanged():
    cfg = {"masked_numbers": {"enabled": True, "provider": "p",
                              "countries": ["sa", "EG", "SA", 7, ""]}}
    status = masked_numbers.masked_status(cfg, "SA")
    assert status == {"enabled": True, "provider_configured": True,
                      "countries": ["SA", "EG"], "available": False}
    assert masked_numbers.masked_status(cfg, "KW")["enabled"] is False
    assert masked_numbers.masked_status({}, "SA")["enabled"] is False


def test_malformed_country_code_fails_closed_not_crash():
    cfg = {"masked_numbers": {"enabled": True, "provider": "p",
                              "countries": ["SA", "EG"]}}
    # Huge JSON int: str() raised ValueError (4300-digit limit) on main,
    # crashing status/call instead of the honest disabled/503 path.
    for bad in (10 ** 5000, True, ["SA"], {"cc": "SA"}, "S" * 100):
        status = masked_numbers.masked_status(cfg, bad)
        assert status["enabled"] is False
        assert status["available"] is False
    try:
        masked_numbers.masked_call(cfg, country_code=10 ** 5000,
                                   listing_id="L1",
                                   seller_phone="+966500000000")
    except masked_numbers.MaskedNumbersUnavailable as exc:
        assert str(exc) == "masked_numbers_disabled"
    else:
        raise AssertionError("malformed country_code must stay unavailable")
    # Healthy unchanged: real code matches case-insensitively, absent
    # country keeps the no-filter configured status.
    assert masked_numbers.masked_status(cfg, " sa ")["enabled"] is True
    assert masked_numbers.masked_status(cfg)["enabled"] is True
    assert masked_numbers.masked_status(cfg, "")["enabled"] is True
