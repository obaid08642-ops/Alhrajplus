"""Site controls (admin controls pack): pure merge/decision logic.

The admin panel stores four control documents in db.settings (same
`_key`/`value` pattern as feature flags):

  catalog    {"disabled": [keys], "order": [keys], "custom": [{...}]}
  countries  {"disabled": [codes]}
  banner     {"enabled": bool, "text_ar": str, "text_en": str, "url": str, "level": "info"|"warning"}
  moderation {"require_review_new_sellers": bool, "min_trust_score": int,
              "require_phone_verified": bool}

Everything here is a pure function so the behaviour is unit-testable
without a database; server.py only does the storage and wiring.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re as _re

# A seller counts as brand-new for the require_review_new_sellers hold
# while their account is younger than this, or until their first listing
# has been approved — whichever signal the caller can supply.
NEW_SELLER_MAX_AGE = timedelta(days=7)


def apply_catalog_overrides(categories: list, overrides: dict | None) -> list:
    """Filter disabled categories, append admin-created ones, reorder.

    `order` lists keys in the desired sequence; categories not mentioned
    keep their relative order after the mentioned ones. Custom entries
    use the same shape as seed categories (key/name_ar/name_en/icon).
    """
    overrides = overrides or {}
    disabled = {str(k) for k in overrides.get("disabled") or []}
    out = [c for c in categories if c.get("key") not in disabled]
    existing = {c.get("key") for c in out}
    for custom in overrides.get("custom") or []:
        if not isinstance(custom, dict):
            continue
        key = str(custom.get("key") or "").strip()
        if not key or key in existing or key in disabled:
            continue
        out.append({
            "key": key,
            "name_ar": str(custom.get("name_ar") or key)[:80],
            "name_en": str(custom.get("name_en") or key)[:80],
            "icon": str(custom.get("icon") or "Tag")[:40],
            "order": 999,
            "subcategories": [],
            "fields": [],
            "custom": True,
        })
        existing.add(key)
    order = [str(k) for k in overrides.get("order") or []]
    if order:
        rank = {key: i for i, key in enumerate(order)}
        out.sort(key=lambda c: (rank.get(c.get("key"), len(rank)),))
    return out


def country_disabled(country_code: str | None, overrides: dict | None) -> bool:
    if not country_code:
        return False
    disabled = {str(c).upper() for c in (overrides or {}).get("disabled") or []}
    return str(country_code).upper() in disabled


def _account_created_at(user: dict) -> datetime | None:
    raw = user.get("created_at")
    if isinstance(raw, datetime):
        created = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            created = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return created


def _is_brand_new_seller(user: dict, now: datetime | None = None) -> bool:
    """Brand-new = account younger than 7 days OR zero prior approved
    listings. Each signal only counts when actually supplied: a missing
    ``created_at`` / ``approved_listings_count`` is unknown, not proof of
    newness, so legacy callers keep the documented fail-open behaviour
    (server.py supplies both signals on the create path)."""
    created = _account_created_at(user)
    if created is not None:
        moment = now or datetime.now(timezone.utc)
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        if moment - created < NEW_SELLER_MAX_AGE:
            return True
    approved = user.get("approved_listings_count")
    if approved is not None:
        try:
            if int(approved) <= 0:
                return True
        except (TypeError, ValueError):
            pass
    return False


def moderation_needs_review(user: dict, settings: dict | None,
                            now: datetime | None = None) -> bool:
    """Should a clean (no banned words) listing from this user wait for
    manual review under the admin's auto-moderation rules?

    With the toggle on, a brand-new seller (account < 7 days old or no
    prior approved listing) is always held; phone/trust rules then apply
    on top for everyone else."""
    settings = settings or {}
    if not settings.get("require_review_new_sellers"):
        return False
    if _is_brand_new_seller(user, now):
        return True
    if settings.get("require_phone_verified", True) and not user.get("phone_verified"):
        return True
    min_trust = settings.get("min_trust_score")
    if min_trust is not None:
        # Phase 7: computed trust (real signals) is the gate input. The
        # stored trust_score is a 50/60 signup default and must never
        # satisfy the gate; it is only a legacy fallback for callers that
        # do not supply computed_trust_score at all.
        score = user.get("computed_trust_score")
        if score is None:
            score = user.get("trust_score")
        try:
            if float(score or 0) < float(min_trust):
                return True
        except (TypeError, ValueError):
            pass
    return False


def public_banner(settings: dict | None) -> dict:
    """The banner payload safe to serve publicly ({} when off/empty)."""
    settings = settings or {}
    if not settings.get("enabled"):
        return {}
    text_ar = str(settings.get("text_ar") or "").strip()
    text_en = str(settings.get("text_en") or "").strip()
    if not text_ar and not text_en:
        return {}
    url = str(settings.get("url") or "").strip()[:300]
    # Defense in depth (round 9): only https or in-app relative
    # links are ever served publicly, whatever was stored. Mirror
    # the write gate (_validate_deep_url): whitespace/control/
    # backslash anywhere is dropped, because browsers strip
    # tabs/newlines and treat "\" as "/" in special-scheme URLs,
    # so "/\evil.example" and "/<tab>/evil.example" in a legacy
    # stored document would normalize to a protocol-relative
    # jump off-site despite passing the prefix check below.
    if url and (any(ch.isspace() or ord(ch) < 32 or ch == "\\"
                    for ch in url)
                or not (url.startswith("https://")
                        or (url.startswith("/")
                            and not url.startswith("//")))):
        url = ""
    # U-013: operational notice only — never an affiliate/payment/
    # wallet/showcase/top-up banner link (Workers twin guard).
    if url and _re.search(
            r"affiliate|checkout|payment|wallet|showcase|topup",
            url, _re.IGNORECASE):
        url = ""
    return {
        "text_ar": text_ar,
        "text_en": text_en,
        "url": url,
        "level": "warning" if settings.get("level") == "warning" else "info",
    }


# ---- Smoke15-C: per-key write schemas ---------------------------------
# The admin PUT stored ANY dict per key: a typo'd field silently did
# nothing, a string "disabled" iterated characters in enforcement, a
# huge nested blob became a public-adjacent payload. Validate +
# normalize at the write gate; unknown fields are a 422 so panel/code
# drift surfaces instead of storing dead config.
_KEY_RE = _re.compile(r"^[a-z0-9][a-z0-9_\-]{0,79}$")
_CC_RE = _re.compile(r"^[A-Z]{2}$")


def _str_list(value, field, *, upper=False, pattern=None, cap=200):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > cap:
        raise ValueError(f"{field} must be a list of at most {cap}")
    out = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise ValueError(f"{field} entries must be non-empty strings")
        item = item.strip().upper() if upper else item.strip()
        if pattern and not pattern.match(item):
            raise ValueError(f"{field} entry {item!r} is invalid")
        if item not in out:
            out.append(item)
    return out


def _bool_field(value, field, default=False):
    if value is None:
        return default
    if not isinstance(value, bool):
        raise ValueError(f"{field} must be boolean")
    return value


def _int_field(value, field, default, lo, hi):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{field} must be an integer")
    if not lo <= value <= hi:
        raise ValueError(f"{field} must be between {lo} and {hi}")
    return value


def _text_field(value, field, cap):
    if value is None:
        return ""
    if not isinstance(value, str) or len(value) > cap:
        raise ValueError(f"{field} must be a string of at most {cap} chars")
    if any(ord(c) < 32 and c not in "\n\t" for c in value):
        raise ValueError(f"{field} contains control characters")
    return value.strip()


def validate_site_control(key: str, value) -> dict:
    """Normalized control document for `key`, or ValueError."""
    if not isinstance(value, dict):
        raise ValueError("value must be an object")
    if key == "catalog":
        unknown = set(value) - {"disabled", "order", "custom"}
        if unknown:
            raise ValueError(f"unknown catalog fields: {sorted(unknown)}")
        custom_raw = value.get("custom") or []
        if not isinstance(custom_raw, list) or len(custom_raw) > 50:
            raise ValueError("custom must be a list of at most 50")
        custom = []
        for row in custom_raw:
            if not isinstance(row, dict) or set(row) - {
                    "key", "name_ar", "name_en", "icon"}:
                raise ValueError("custom entries must be "
                                 "{key,name_ar,name_en,icon} objects")
            ckey = str(row.get("key") or "").strip().lower()
            if not _KEY_RE.match(ckey):
                raise ValueError(f"custom key {ckey!r} is invalid")
            custom.append({
                "key": ckey,
                "name_ar": _text_field(row.get("name_ar"), "name_ar", 80) or ckey,
                "name_en": _text_field(row.get("name_en"), "name_en", 80) or ckey,
                "icon": _text_field(row.get("icon"), "icon", 40) or "Tag",
            })
        return {"disabled": _str_list(value.get("disabled"), "disabled",
                                      pattern=_KEY_RE),
                "order": _str_list(value.get("order"), "order",
                                   pattern=_KEY_RE),
                "custom": custom}
    if key == "countries":
        unknown = set(value) - {"disabled"}
        if unknown:
            raise ValueError(f"unknown countries fields: {sorted(unknown)}")
        return {"disabled": _str_list(value.get("disabled"), "disabled",
                                      upper=True, pattern=_CC_RE, cap=50)}
    if key == "banner":
        unknown = set(value) - {"enabled", "text_ar", "text_en", "url",
                                "level"}
        if unknown:
            raise ValueError(f"unknown banner fields: {sorted(unknown)}")
        level = value.get("level") or "info"
        if level not in ("info", "warning"):
            raise ValueError("level must be info or warning")
        if _re.search(r"affiliate|checkout|payment|wallet|showcase|topup",
                      str(value.get("url") or ""), _re.IGNORECASE):
            raise ValueError(
                "banner url must not be an affiliate/payment link")
        return {"enabled": _bool_field(value.get("enabled"), "enabled"),
                "text_ar": _text_field(value.get("text_ar"), "text_ar", 300),
                "text_en": _text_field(value.get("text_en"), "text_en", 300),
                "url": _text_field(value.get("url"), "url", 500),
                "level": level}
    if key == "moderation":
        unknown = set(value) - {"require_review_new_sellers",
                                "require_phone_verified", "min_trust_score"}
        if unknown:
            raise ValueError(f"unknown moderation fields: {sorted(unknown)}")
        return {
            "require_review_new_sellers": _bool_field(
                value.get("require_review_new_sellers"),
                "require_review_new_sellers"),
            "require_phone_verified": _bool_field(
                value.get("require_phone_verified"),
                "require_phone_verified", default=True),
            "min_trust_score": _int_field(
                value.get("min_trust_score"), "min_trust_score", 60, 0, 100),
        }
    if key == "lifecycle":
        unknown = set(value) - {"lifetimes", "default_lifetime_days",
                                "reminder_days", "renew_coins",
                                "masked_numbers"}
        if unknown:
            raise ValueError(f"unknown lifecycle fields: {sorted(unknown)}")
        lifetimes_raw = value.get("lifetimes") or {}
        if not isinstance(lifetimes_raw, dict) or len(lifetimes_raw) > 100:
            raise ValueError("lifetimes must be an object of at most 100")
        lifetimes = {}
        for cat, days in lifetimes_raw.items():
            if not _KEY_RE.match(str(cat).strip().lower()):
                raise ValueError(f"lifetimes key {cat!r} is invalid")
            lifetimes[str(cat).strip().lower()] = _int_field(
                days, f"lifetimes.{cat}", 45, 1, 365)
        masked = value.get("masked_numbers") or {}
        if not isinstance(masked, dict) or set(masked) - {
                "enabled", "provider", "countries"}:
            raise ValueError("masked_numbers must be "
                             "{enabled,provider,countries}")
        return {
            "lifetimes": lifetimes,
            "default_lifetime_days": _int_field(
                value.get("default_lifetime_days"),
                "default_lifetime_days", 45, 1, 365),
            "reminder_days": _int_field(
                value.get("reminder_days"), "reminder_days", 3, 0, 30),
            "renew_coins": _int_field(
                value.get("renew_coins"), "renew_coins", 0, 0, 100000),
            "masked_numbers": {
                "enabled": _bool_field(masked.get("enabled"),
                                       "masked_numbers.enabled"),
                "provider": _text_field(masked.get("provider"),
                                        "masked_numbers.provider", 80),
                "countries": _str_list(masked.get("countries"),
                                       "masked_numbers.countries",
                                       upper=True, pattern=_CC_RE, cap=50),
            },
        }
    raise ValueError("unknown site control")
