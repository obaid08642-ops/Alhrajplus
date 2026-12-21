"""Slice C (competitor-gap batch 1): trust filters + the visible
individual/trader split (pure logic, no DB).

Derivation honesty rules — ``seller_type`` is a *classification from
declared/observable signals*, never a verification claim:

A listing is ``trader`` when ANY of these real signals is present:

1. ``declared`` — the listing itself declares a commercial seller:
   ``custom_fields.seller_type`` in {dealer, trader, business, store,
   showroom, company, معرض, تاجر} (cars taxonomy), ``listed_by`` in
   {agent, developer} (real estate), ``employer_type`` in {company,
   recruitment_agency, government, startup} (jobs), or a non-empty
   ``company_name``.
2. ``declared_licence`` — the listing carries an advertiser-declared
   licence/permit number (``agent_license`` FAL / ``trakheesi_permit``).
   The number is self-declared; its presence classifies, it does NOT
   verify (the detail payload already labels it advertiser-declared).
3. ``account`` — a legacy account-type field on the user row
   (``account_type``/``seller_type``/``type``) names a commercial type.
4. ``storefront`` — the seller configured a storefront: a store name
   plus at least one of description/logo/cover/business hours. A bare
   store name alone does not count (saving the storefront form once
   defaults the name to the account name).
5. ``active_volume`` — the seller has >= TRADER_ACTIVE_LISTING_THRESHOLD
   (10) simultaneously active public listings in the listing's country.
   Volume is behaviour, not paperwork: a high-volume seller is shown as
   a trader even if every listing declares "individual" (the split
   exists so buyers can tell; letting a declaration hide volume would
   defeat it). Conversely a declared dealer with one listing is a
   trader for that listing.

Everything else is ``individual``. Identity verification, trust tier
and coins play no part in the classification, and the classification
earns no trust points.

Filter semantics (shared by GET /listings and GET /search):

- ``seller_type=individual|trader`` — the classification above.
- ``verified_only=true`` — seller identity verification is active
  (expiry-aware, ``trust_lifecycle.identity_verified_active``), the
  same signal as the card ``verified`` flag. Phone/email verification
  alone does not qualify.
- ``min_trust=<tier>`` — computed trust tier at or above the given
  tier (new < contact_verified < established < trusted), from the
  same honest signals as the badge; never the stored signup default.
- ``has_real_price=true`` — a real asking amount: numeric price > 1
  (1 is the symbolic «على السوم» placeholder) with price_mode not in
  {free, on_request}; jobs count a salary amount > 1, services a
  rate > 1. Free listings are excluded — "real price" means a price.
- ``photo_only=true`` — at least one actual photo in ``images``
  (a stale ``image_count`` without images does not qualify).

Boolean params only act when true; ``false``/absent means no filter.
"""
from __future__ import annotations

import math


def _bson_regex(pattern, options=""):
    # Compiled Regex form: {"$not": {"$regex":…, "$options":…}} is
    # rejected by mongomock (and is the less canonical spelling).
    from bson import Regex
    return Regex(pattern, options)

SELLER_TYPES = ("individual", "trader")
TRUST_TIERS = ("new", "contact_verified", "established", "trusted")
TRADER_ACTIVE_LISTING_THRESHOLD = 10
SYMBOLIC_PRICE_MAX = 1

_DECLARED_TRADER_VALUES = {
    "dealer", "trader", "business", "store", "showroom", "company",
    "معرض", "تاجر",
}
_LISTED_BY_TRADER = {"agent", "developer"}
_EMPLOYER_TRADER = {"company", "recruitment_agency", "government",
                    "startup"}


def _cf(listing) -> dict:
    if not isinstance(listing, dict):
        return {}
    cf = listing.get("custom_fields")
    return cf if isinstance(cf, dict) else {}


def _text(value) -> str:
    # bool is not a declared name/licence ("True" must not classify);
    # a numeric licence/company legacy value still counts, matching
    # declared_trader_clause()'s numeric arm.
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, (int, float)):
        # Non-finite legacy numbers are not a name/licence either;
        # "nan"/"inf" must not classify (and the Mongo clause's
        # numeric arm must agree with the card).
        finite = isinstance(value, int) or math.isfinite(value)
        if not value or not finite:
            return ""
        try:
            return str(value)
        except ValueError:
            # Huge int (>4300 digits) from a malformed legacy/import
            # row: str() raises on the int_max_str_digits limit.
            # It is still a non-zero numeric value, so return a
            # non-empty placeholder — matching declared_trader_
            # clause()'s numeric arm ($type number, $ne 0) for
            # company/licence/store names, and matching no enum
            # value for seller_type/category/price_mode fields.
            return "1"
    if isinstance(value, str):
        return value.strip()
    # A stored list/dict (even empty) stringifies to "[]"/"{}" —
    # that must not read as a company/licence/store name.
    return ""


def declared_trader_basis(listing) -> list:
    """Trader basis from the listing's own declared fields only."""
    cf = _cf(listing)
    basis = []
    # A job SEEKER post is an individual looking for work: stale
    # employer/company fields (kept from an earlier offer draft or a
    # legacy row) name where they worked, not a trading business.
    seeker = _text(cf.get("post_type")).lower() == "seeker"
    if (_text(cf.get("seller_type")).lower() in _DECLARED_TRADER_VALUES
            or _text(cf.get("listed_by")).lower() in _LISTED_BY_TRADER
            or (not seeker and (
                _text(cf.get("employer_type")).lower()
                in _EMPLOYER_TRADER
                or _text(cf.get("company_name"))))):
        basis.append("declared")
    if _text(cf.get("agent_license")) or _text(cf.get("trakheesi_permit")):
        basis.append("declared_licence")
    return basis


def seller_level_trader_basis(user, active_count) -> list:
    """Trader basis from the seller account + behaviour (not listing)."""
    user = user if isinstance(user, dict) else {}
    basis = []
    for key in ("account_type", "seller_type", "type"):
        if _text(user.get(key)).lower() in _DECLARED_TRADER_VALUES:
            basis.append("account")
            break
    hours = user.get("business_hours")
    # An hours dict of empty/closed values is a form-save artefact,
    # not a configured storefront.
    hours_set = isinstance(hours, dict) and any(
        _text(v) if not isinstance(v, (dict, list))
        else any(_text(x) for x in
                 (v.values() if isinstance(v, dict) else v))
        for v in hours.values())
    configured = bool(
        _text(user.get("store_description"))
        or _text(user.get("store_logo"))
        or _text(user.get("store_cover"))
        or hours_set)
    if _text(user.get("store_name")) and configured:
        basis.append("storefront")
    # bool/float counts are malformed (aggregation returns int);
    # int(inf) raised OverflowError uncaught, 10.9 truncated to a
    # trader-making 10. Fail closed to 0.
    if isinstance(active_count, bool) or not isinstance(
            active_count, (int, str)):
        count = 0
    else:
        try:
            count = int(active_count or 0)
        except (TypeError, ValueError, OverflowError):
            count = 0
    if count >= TRADER_ACTIVE_LISTING_THRESHOLD:
        basis.append("active_volume")
    return basis


def classify_seller_type(listing, user=None, active_count=0) -> dict:
    """{"seller_type": individual|trader, "seller_type_basis": [...]}.

    Basis is empty for individuals. Callers that could not load the
    seller row must not present a bare "individual" as fact when only
    the declared half was checked (see server._attach_seller_trust).
    """
    basis = declared_trader_basis(listing)
    for item in seller_level_trader_basis(user, active_count):
        if item not in basis:
            basis.append(item)
    return {
        "seller_type": "trader" if basis else "individual",
        "seller_type_basis": basis,
    }


def declared_trader_clause() -> dict:
    """Mongo clause matching exactly declared_trader_basis() rows.

    Case-insensitive on the enum fields (legacy rows carry Arabic /
    mixed-case values); non-empty-string checks for the free-text
    company/licence fields.
    """
    import re as _re

    def _enum(field, values):
        # Mirror _text().lower(): surrounding whitespace on a legacy
        # enum (" dealer ") classifies on the card, so the filter
        # clause must match it too — badge/filter disagreement is a
        # totals defect.
        pattern = r"^\s*(" + "|".join(
            _re.escape(v) for v in sorted(values)) + r")\s*$"
        return {field: {"$regex": pattern, "$options": "i"}}

    def _nonempty(field):
        # String with content, or a non-zero numeric legacy value —
        # exactly _text()'s truthiness.
        return {"$or": [{field: {"$regex": r"\S"}},
                        {field: {"$type": "number", "$ne": 0}}]}

    not_seeker = {"custom_fields.post_type": {
        "$not": _bson_regex(r"^\s*seeker\s*$", "i")}}
    return {"$or": [
        _enum("custom_fields.seller_type", _DECLARED_TRADER_VALUES),
        _enum("custom_fields.listed_by", _LISTED_BY_TRADER),
        {"$and": [not_seeker,
                  _enum("custom_fields.employer_type",
                        _EMPLOYER_TRADER)]},
        {"$and": [not_seeker,
                  _nonempty("custom_fields.company_name")]},
        _nonempty("custom_fields.agent_license"),
        _nonempty("custom_fields.trakheesi_permit"),
    ]}


def _amount(value):
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def has_real_price(listing) -> bool:
    """Pure mirror of has_real_price_clause() for a stored listing."""
    listing = listing if isinstance(listing, dict) else {}
    cf = _cf(listing)
    category = _text(listing.get("category")).lower()
    if category == "jobs":
        return any((_amount(cf.get(k)) or 0) > SYMBOLIC_PRICE_MAX
                   for k in ("salary_min", "expected_salary_min",
                             "expected_salary", "salary_max",
                             "expected_salary_max"))
    if category == "services":
        rate = _amount(listing.get("price"))
        if rate is None or rate <= SYMBOLIC_PRICE_MAX:
            rate = _amount(cf.get("rate"))
        return bool(rate and rate > SYMBOLIC_PRICE_MAX)
    if _text(cf.get("price_mode")).lower() in ("free", "on_request"):
        return False
    price = _amount(listing.get("price"))
    return bool(price and price > SYMBOLIC_PRICE_MAX)


def has_real_price_clause() -> dict:
    """Mongo clause for has_real_price (numeric stored amounts; the
    creation path coerces price/salary/rate to numbers).

    Category/price_mode matching mirrors the pure function
    (strip + case-insensitive): a legacy "Jobs" row or a " Free "
    price_mode must not flip sides between card and filter."""
    gt = {"$gt": SYMBOLIC_PRICE_MAX}

    def _cat(name):
        return {"category": {"$regex": rf"^\s*{name}\s*$",
                             "$options": "i"}}

    return {"$or": [
        {"price": gt,
         "custom_fields.price_mode": {"$not": _bson_regex(
             r"^\s*(free|on_request)\s*$", "i")},
         "$nor": [_cat("jobs"), _cat("services")]},
        {**_cat("jobs"), "$or": [
            {"custom_fields.salary_min": gt},
            {"custom_fields.expected_salary_min": gt},
            {"custom_fields.expected_salary": gt},
            {"custom_fields.salary_max": gt},
            {"custom_fields.expected_salary_max": gt},
        ]},
        {**_cat("services"), "$or": [
            {"price": gt}, {"custom_fields.rate": gt}]},
    ]}


def photo_only_clause() -> dict:
    """At least one real photo; image_count alone never qualifies.

    Any non-empty string element counts — a leading "" placeholder
    before a real photo (or a whitespace/number element) must not
    decide the filter."""
    return {"images": {"$elemMatch": {"$regex": r"\S"}}}


def trust_tier_rank(tier) -> int:
    try:
        return TRUST_TIERS.index(_text(tier).lower())
    except ValueError:
        return -1


def parse_seller_filters(seller_type=None, verified_only=None,
                         min_trust=None, has_real_price_param=None,
                         photo_only=None) -> dict:
    """Validate raw query params; ValueError on a bad enum value.

    Returns the normalized filter dict (booleans True-only)."""
    out = {}
    if seller_type is not None and _text(seller_type):
        value = _text(seller_type).lower()
        if value not in SELLER_TYPES:
            raise ValueError(
                "seller_type must be one of: " + ", ".join(SELLER_TYPES))
        out["seller_type"] = value
    if min_trust is not None and _text(min_trust):
        value = _text(min_trust).lower()
        if value not in TRUST_TIERS:
            raise ValueError(
                "min_trust must be one of: " + ", ".join(TRUST_TIERS))
        out["min_trust"] = value
    if verified_only:
        out["verified_only"] = True
    if has_real_price_param:
        out["has_real_price"] = True
    if photo_only:
        out["photo_only"] = True
    return out


# --- Materialized declared-trader flag (performance, exact) ---------
# The declared half of the classification depends only on the
# listing's own custom_fields, so it is materialized on the listing
# row at create/edit time (and self-healed on card reads / by
# tools/backfill_seller_type_declared.py). The seller-level half
# (account/storefront/volume) is time-varying and is resolved
# set-wise at query time in server._seller_level_trader_ids — never
# materialized, so a volume threshold crossing or a storefront save
# is reflected immediately and country isolation is unchanged.
# Rows without a boolean flag (legacy / not yet backfilled) fall back
# to the exact declared_trader_clause(), so results are identical
# before and after backfill; the flag only removes the regex work.
MATERIALIZED_DECLARED_FIELD = "seller_type_declared_trader"


def declared_trader_materialized(listing) -> bool:
    """The boolean to store in MATERIALIZED_DECLARED_FIELD."""
    return bool(declared_trader_basis(listing))


def _materialized_missing() -> dict:
    # Missing OR non-boolean legacy junk: $not $type matches both.
    return {MATERIALIZED_DECLARED_FIELD: {"$not": {"$type": "bool"}}}


def declared_trader_match_clause() -> dict:
    """Declared-trader rows: materialized flag, exact fallback."""
    return {"$or": [
        {MATERIALIZED_DECLARED_FIELD: True},
        {"$and": [_materialized_missing(), declared_trader_clause()]},
    ]}


def not_declared_trader_clause() -> dict:
    """Exact complement of declared_trader_match_clause()."""
    return {"$or": [
        {MATERIALIZED_DECLARED_FIELD: False},
        {"$and": [_materialized_missing(),
                  {"$nor": [declared_trader_clause()]}]},
    ]}


def seller_level_candidate_clause() -> dict:
    """Users who MIGHT carry an account/storefront trader basis.

    A superset filter for the set-wise resolution: every row it
    returns is re-checked with seller_level_trader_basis() in
    Python, so this clause only needs to never miss a true trader.
    Volume traders are resolved separately by aggregation.
    """
    import re as _re

    def _enum(field, values):
        pattern = r"^\s*(" + "|".join(
            _re.escape(v) for v in sorted(values)) + r")\s*$"
        return {field: {"$regex": pattern, "$options": "i"}}

    def _nonempty(field):
        return {"$or": [{field: {"$regex": r"\S"}},
                        {field: {"$type": "number", "$ne": 0}}]}

    return {"$or": [
        _enum("account_type", _DECLARED_TRADER_VALUES),
        _enum("seller_type", _DECLARED_TRADER_VALUES),
        _enum("type", _DECLARED_TRADER_VALUES),
        # Storefront: name + one configured field. business_hours is
        # a dict; its mere presence as a non-empty dict is the
        # candidate signal (Python re-checks for real content).
        {"$and": [_nonempty("store_name"),
                  {"$or": [_nonempty("store_description"),
                           _nonempty("store_logo"),
                           _nonempty("store_cover"),
                           {"business_hours": {"$type": "object",
                                               "$ne": {}}}]}]},
    ]}
