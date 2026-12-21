"""Phase 5 slice 5B: masked-number readiness — design + stub, flag OFF.

Masked numbers (رقم مقنّع/وسيط, OpenSooq pattern) need a telephony
provider (number pool + call/SMS bridging per country) and an owner
decision on provider + budget + regulatory posture per market. Until
then this module is deliberately incapable of placing a call:

- Config lives in the admin `lifecycle` site control:
  {"masked_numbers": {"enabled": false, "provider": null, "countries": []}}
- ``masked_call`` always raises MaskedNumbersUnavailable while disabled
  or unconfigured — the API surfaces an honest 503, never a fake number.
- The provider interface below is the contract a real integration
  (e.g. a CPaaS with SA/EG virtual numbers) must implement.

Design notes: docs/PHASE5-MASKED-NUMBERS-AR.md.
"""
from __future__ import annotations

from typing import Optional, Protocol


class MaskedNumbersUnavailable(Exception):
    """Raised whenever masked calling cannot honestly be performed."""


class MaskedNumberProvider(Protocol):
    """Contract for a real telephony provider integration."""

    def allocate(self, *, country_code: str, listing_id: str,
                 seller_phone: str, ttl_seconds: int) -> dict:
        """Return {"masked_number": str, "expires_at": str} bridging to
        seller_phone without revealing it. Must raise on failure."""
        ...

    def release(self, masked_number: str) -> None:
        ...


def masked_status(config: dict, country_code: Optional[str] = None) -> dict:
    """Public, honest status for clients. enabled is True only when the
    flag is on AND a provider is named AND the country is allowlisted —
    and even then no provider ships in this slice, so calls still 503."""
    # Stored site-control config is legacy/imported data: anything that
    # is not exactly the documented shape fails closed (disabled), never
    # crashes the status/call path and never enables by truthiness
    # ("false" string, countries as one string matched by substring).
    masked = config.get("masked_numbers") if isinstance(config, dict) else None
    if not isinstance(masked, dict):
        masked = {}
    raw_countries = masked.get("countries")
    countries = []
    if isinstance(raw_countries, (list, tuple)):
        for item in raw_countries:
            if isinstance(item, str) and item.strip():
                code = item.strip().upper()
                if code not in countries:
                    countries.append(code)
    provider = masked.get("provider")
    provider_configured = isinstance(provider, str) and bool(provider.strip())
    # country_code arrives from the request: only a real short string is
    # a country. Anything else present-but-malformed (huge JSON int —
    # str() of it raises past the 4300-digit limit — bool, list, dict)
    # fails closed as a non-matching code, never crashes the status/call
    # path and never reads as "no country filter" (None/"" only).
    if country_code is None or (isinstance(country_code, str)
                                and not country_code.strip()):
        cc = ""
    elif isinstance(country_code, str) and len(country_code) <= 16:
        cc = country_code.strip().upper()
    else:
        cc = "\x00invalid"
    configured = bool(masked.get("enabled") is True and provider_configured
                      and (not cc or cc in countries))
    return {
        "enabled": configured,
        "provider_configured": provider_configured,
        "countries": countries,
        # No provider implementation exists yet; clients must not render
        # a call button until this flips with a real integration.
        "available": False,
    }


def masked_call(config: dict, *, country_code: str, listing_id: str,
                seller_phone: str) -> dict:
    status = masked_status(config, country_code)
    if not status["enabled"]:
        raise MaskedNumbersUnavailable("masked_numbers_disabled")
    # Flag on + provider named, but no provider code ships in 5B.
    raise MaskedNumbersUnavailable("masked_numbers_provider_not_integrated")
