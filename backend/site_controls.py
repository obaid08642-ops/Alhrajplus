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


def moderation_needs_review(user: dict, settings: dict | None) -> bool:
    """Should a clean (no banned words) listing from this user wait for
    manual review under the admin's auto-moderation rules?"""
    settings = settings or {}
    if not settings.get("require_review_new_sellers"):
        return False
    if settings.get("require_phone_verified", True) and not user.get("phone_verified"):
        return True
    min_trust = settings.get("min_trust_score")
    if min_trust is not None:
        try:
            if float(user.get("trust_score") or 0) < float(min_trust):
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
    return {
        "text_ar": text_ar,
        "text_en": text_en,
        "url": str(settings.get("url") or "")[:300],
        "level": "warning" if settings.get("level") == "warning" else "info",
    }
