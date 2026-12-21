"""Canonical marketplace country and currency policy.

Phase 2 slice 2A: location validation moved to locations_core (single
source: canonical slug-ID nodes). `seed_data.COUNTRIES` is no longer a
write gate — it only carries country metadata (phone/currency/flag).
The normalize_location/is_city_known helpers below are a pure, DB-free
compat shim over the seed location index for legacy callers/tests;
server write paths resolve against the DB index via locations_core.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Optional

from seed_data import COUNTRIES


@dataclass(frozen=True)
class CountryRules:
    code: str
    currency: str
    currency_code: str
    cities_by_name: dict[str, dict]


def _clean(value: object) -> str:
    # Only a real string is a code/name: stringifying malformed stored
    # values crashed on huge ints (4300-digit str limit) and minted
    # codes from bool/list shapes. Non-strings fail closed as empty;
    # callers that must reject a supplied value check the type first.
    return value.strip() if isinstance(value, str) else ""


def _key(value: object) -> str:
    return _clean(value).casefold()


def supported_country_codes() -> set[str]:
    return {str(country.get("code") or "").upper() for country in COUNTRIES if country.get("code")}


def country_code_or_default(value: Optional[str], default: str = "SA") -> str:
    """Read-path helper: fall back for missing/legacy values.

    Write paths must use country_code_strict instead — silently turning an
    explicitly supplied, unsupported country into the default market writes
    a listing into the wrong country (audit P0).
    """
    supported = supported_country_codes()
    requested = _clean(value).upper() if isinstance(value, str) else ""
    if requested in supported:
        return requested
    # The fallback itself must be a supported market: an unsupported
    # stored/configured default (e.g. "XX") must never leak through as a
    # country scope, or read paths query a market that does not exist.
    fallback = _clean(default).upper() if isinstance(default, str) else ""
    if fallback in supported:
        return fallback
    return "SA" if "SA" in supported else sorted(supported)[0]


def country_code_strict(value: Optional[str]) -> str:
    """Return the normalised code or raise for any supplied-but-unsupported value.

    None/blank means "not supplied" and also raises city-style: callers that
    treat absence as an error decide that themselves; this helper never
    invents a market.
    """
    requested = _clean(value).upper()
    if requested not in supported_country_codes():
        raise ValueError("unsupported_country")
    return requested


def country_rules(country_code: str) -> CountryRules:
    code = _clean(country_code).upper()
    country = next((item for item in COUNTRIES if str(item.get("code") or "").upper() == code), None)
    if not country:
        raise ValueError("unsupported_country")
    cities_by_name: dict[str, dict] = {}
    for city in country.get("cities") or []:
        for alias in (city.get("name_ar"), city.get("name_en")):
            if _key(alias):
                cities_by_name[_key(alias)] = city
    return CountryRules(
        code=code,
        currency=_clean(country.get("currency")),
        currency_code=_clean(country.get("currency_code")).upper(),
        cities_by_name=cities_by_name,
    )


def _seed_location_index(country_code: str):
    from locations_core import seed_index
    return seed_index(country_code)


def normalize_location(country_code: str, city: Optional[str], district: Optional[str]) -> tuple[str, str]:
    """Legacy compat: canonical (city, district) via the seed location
    index (alias-aware: حي الملقا = الملقا). Raises ValueError with the
    same machine codes as before. Server writes use locations_core
    resolve_location against the DB index instead."""
    from locations_core import LocationError, resolve_location
    try:
        snap = resolve_location(_seed_location_index(country_code),
                                country_code, city=city, district=district)
    except LocationError as exc:
        raise ValueError(str(exc)) from exc
    return snap["city"] or "", snap["district"] or ""


def city_country_codes(city: Optional[str]) -> set[str]:
    """Every supported country whose location index knows this city name."""
    from locations_core import SUPPORTED_COUNTRIES
    if not isinstance(city, str) or not _clean(city):
        return set()
    matches = set()
    for code in SUPPORTED_COUNTRIES:
        if _seed_location_index(code).find_by_name(code, city, levels=("adm2",)):
            matches.add(code)
    return matches


def is_city_known_for_country(country_code: str, city: Optional[str]) -> bool:
    if not isinstance(city, str) or not _clean(city):
        return False
    try:
        return bool(_seed_location_index(country_code).find_by_name(
            country_code, city, levels=("adm2", "adm1")))
    except Exception:
        return False


def normalize_currency(country_code: str, currency: Optional[str], currency_code: Optional[str] = None) -> tuple[str, str]:
    """Return the canonical currency symbol and ISO code for the country.

    Clients may submit either the display symbol or ISO code. Any known or
    unknown alternative is rejected rather than stored against the wrong market.
    """
    rules = country_rules(country_code)
    # A supplied non-string currency is malformed input, not "absent":
    # it must be rejected, never silently replaced by the canonical one.
    if any(value is not None and not isinstance(value, str)
           for value in (currency, currency_code)):
        raise ValueError("currency_not_in_country")
    supplied = {_clean(value).upper() for value in (currency, currency_code) if _clean(value)}
    expected = {rules.currency.upper(), rules.currency_code}
    if supplied and not supplied.issubset(expected):
        raise ValueError("currency_not_in_country")
    return rules.currency, rules.currency_code


def known_currency_values() -> set[str]:
    values: set[str] = set()
    for code in supported_country_codes():
        rules = country_rules(code)
        values.update({rules.currency.upper(), rules.currency_code})
    return values


def countries_for_city_aliases(cities: Iterable[str]) -> dict[str, set[str]]:
    """Small deterministic helper for integrity reports and pure tests."""
    if cities is None:
        return {}
    # A bare string is one city name, not an iterable of characters.
    # A non-iterable / mapping is malformed report input, not a crash.
    if isinstance(cities, str):
        items = [cities]
    elif isinstance(cities, (dict, bytes, bytearray)):
        return {}
    else:
        try:
            items = list(cities)
        except TypeError:
            return {}
    return {_clean(city): city_country_codes(city) for city in items
            if isinstance(city, str) and _clean(city)}
