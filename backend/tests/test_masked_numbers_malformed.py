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
