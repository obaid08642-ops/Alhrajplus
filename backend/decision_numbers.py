"""Decision numbers + declared-condition block (competitor-gap batch 2).

Pure functions behind the listing detail/card embeds and the valuation /
seller-response-time endpoints. Everything here is computed ONLY from
values the seller declared in ``custom_fields`` (plus the listing price):
nothing is verified, inferred from photos/text, or invented to fill a
gap. ``declared_not_verified`` rides every payload so clients must label
the block as seller-declared, never as an inspection result.

Honesty gates mirror price_position: a market estimate needs >= 8
comparables, expected-days-to-sell needs >= 8 real sold listings, and a
seller response time needs >= 3 measured first replies. Below the gate
the answer is None + a machine-readable reason, never a guess.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

MIN_VALUATION_SAMPLES = 8
MIN_DAYS_TO_SELL_SAMPLES = 8
MIN_RESPONSE_SAMPLES = 3

# Money sanity ceiling, aligned with _price_stats_query/_finite_prices.
MAX_MONEY = 1_000_000_000_000
MAX_INSTALLMENT_MONTHS = 360  # 30 years; beyond that is a typo, not a term
MAX_DAYS_TO_SELL = 3650

# ---------------------------------------------------------------------------
# Declared condition block
# ---------------------------------------------------------------------------
# key -> {stored value: (tone, score)}. Score feeds the grade only;
# tone is what the UI colours. Unknown declared values still surface as
# neutral items (the seller did declare something) but carry no score,
# so they can never move the grade.
_CONDITION_SIGNALS = {
    "condition": {
        "new": ("good", 2), "new_sealed": ("good", 2),
        "like_new": ("good", 2), "excellent": ("good", 2),
        "new_with_tags": ("good", 1), "very_good": ("good", 1),
        "good": ("good", 1), "used": ("neutral", 0),
        "antique": ("neutral", 0), "collectors": ("neutral", 0),
        "needs_renovation": ("warn", -1),
        "needs_restoration": ("warn", -1),
        "needs_repair": ("bad", -2), "damaged": ("bad", -2),
        "for_parts": ("bad", -2), "for_demolition": ("bad", -2),
    },
    "paint_status": {
        "factory_paint": ("good", 2),
        "exterior_respray": ("warn", -1),
        "interior_respray": ("bad", -2),
        "bodywork": ("bad", -2),
    },
    "accident_history": {
        "none": ("good", 2), "minor": ("warn", -1),
        "major": ("bad", -2), "unknown": ("neutral", None),
    },
    "inspection_status": {
        "recent": ("good", 2), "expired": ("warn", -1),
        "needs_renewal": ("warn", -1), "none": ("warn", -1),
    },
    "repair_history": {
        "never": ("good", 2), "repaired": ("warn", -1),
        "unknown": ("neutral", None),
    },
    "warranty": {
        "active": ("good", 2), "agent_warranty": ("good", 2),
        "store": ("good", 1), "local_warranty": ("good", 1),
        "international_warranty": ("good", 1),
        "uae_warranty": ("good", 1),
        "expired": ("warn", -1), "none": ("neutral", 0),
    },
    "service_history": {
        "documented": ("good", 2), "partial": ("neutral", 0),
        "none": ("warn", -1),
    },
    "finishing_level": {
        "ultra_lux": ("good", 2), "super_lux": ("good", 2),
        "lux": ("good", 1), "full_finished": ("good", 1),
        "semi_finished": ("neutral", 0),
        "plaster": ("warn", -1), "red_brick": ("warn", -1),
    },
    "health_status": {
        "healthy": ("good", 2), "vaccinated_full": ("good", 2),
        "vaccinated_partial": ("neutral", 0),
        "pregnant": ("neutral", 0),
        "under_treatment": ("warn", -1),
        "not_vaccinated": ("warn", -1),
    },
}

# Display order for the unified block (battery_health is numeric and is
# slotted after repair_history, matching the phone spec order).
_CONDITION_ORDER = (
    "condition", "paint_status", "accident_history", "inspection_status",
    "repair_history", "battery_health", "warranty", "service_history",
    "finishing_level", "health_status",
)


def _listing_dict(listing) -> dict:
    # A malformed stored/imported row (str/list/int/bool) is not a
    # listing: fail closed to empty instead of crashing .get().
    return listing if isinstance(listing, dict) else {}


def _cf(listing) -> dict:
    cf = _listing_dict(listing).get("custom_fields")
    return cf if isinstance(cf, dict) else {}

# ---------------------------------------------------------------------------
# Legacy stored values + category scoping (re-review batch2)
# ---------------------------------------------------------------------------
# Legacy clients stored Arabic option labels ("حوادث كبيرة",
# "بدي وكالة", "للتقبيل") instead of stable keys. taxonomy's
# LEGACY_VALUE_ALIASES is the single source for those spellings; without
# resolving them a declared MAJOR accident was an unscored "unknown"
# item and the grade could still come out excellent. Dialect override
# labels (EG "فابريكا بره وجوه") are folded in from AR_COUNTRY_OVERRIDES.
# Signals are also category-scoped from the same taxonomy: paint/
# accident keys stuffed (or left stale after a category change) on a
# phone must never mint a fabrika badge.
_TAXONOMY_CACHE = None


def _taxonomy_maps():
    global _TAXONOMY_CACHE
    if _TAXONOMY_CACHE is not None:
        return _TAXONOMY_CACHE
    aliases, field_categories, categories = {}, {}, set()
    try:
        import taxonomy as _tx
        for field, mapping in (_tx.LEGACY_VALUE_ALIASES or {}).items():
            aliases[field] = {
                str(k).strip(): v for k, v in (mapping or {}).items()
                if isinstance(v, str)}
        for key, overrides in (_tx.AR_COUNTRY_OVERRIDES or {}).items():
            parts = str(key).replace(":", ".").split(".")
            if len(parts) >= 3 and parts[0] == "opt":
                field, value = parts[-2], parts[-1]
                for label in (overrides or {}).values():
                    aliases.setdefault(field, {}).setdefault(
                        str(label).strip(), value)
        for cat in _tx.TAXONOMY or []:
            categories.add(cat.get("key"))
            for field in cat.get("fields") or []:
                field_categories.setdefault(field.get("key"), set()).add(
                    cat.get("key"))
        resolve = _tx.resolve_category_key
    except Exception:  # taxonomy unavailable: stable keys still work
        resolve = lambda k: str(k or "").strip().lower() or None
    _TAXONOMY_CACHE = (aliases, field_categories, categories, resolve)
    return _TAXONOMY_CACHE


def _resolved_category(listing):
    """Canonical category key, or None when missing/unknown (legacy
    rows keep the unscoped behaviour rather than losing every signal)."""
    raw = _listing_dict(listing).get("category")
    if not isinstance(raw, str) or not raw.strip():
        return None
    _aliases, _fields, categories, resolve = _taxonomy_maps()
    try:
        resolved = resolve(raw)
    except Exception:
        return None
    return resolved if resolved in categories and resolved != "all" \
        else None


def _field_allowed(listing, field, extra_categories=()):
    category = _resolved_category(listing)
    if category is None:
        return True
    _aliases, field_categories, _cats, _resolve = _taxonomy_maps()
    allowed = field_categories.get(field) or set()
    return category in allowed or category in extra_categories


def _canonical_value(field, raw):
    """Stable key for a declared select value, or None for non-string
    junk (bool/list/dict/number must never stringify into an item)."""
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    aliases, _f, _c, _r = _taxonomy_maps()
    if text in (aliases.get(field) or {}):
        return aliases[field][text]
    return text.lower()


def _number(raw):
    """Finite float from a stored number/numeric string, else None.

    Booleans are not numbers here (True must never read as 1), and
    Arabic-Indic digits in legacy strings are normalised."""
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, (int, float)):
        try:
            value = float(raw)
        except OverflowError:
            # A stored huge JSON int (legacy/imported rows) is not a
            # usable number, not a detail-page crash.
            return None
    elif isinstance(raw, str):
        text = raw.strip().replace(",", "").translate(
            str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹",
                          "01234567890123456789"))
        if not text or "_" in text:
            return None
        try:
            value = float(text)
        except ValueError:
            return None
    else:
        return None
    return value if math.isfinite(value) else None


def _battery_signal(raw):
    """(value, tone, score) for a declared battery_health %, or None."""
    value = _number(raw)
    if value is None or not (0 < value <= 100):
        return None
    shown = int(value) if float(value).is_integer() else value
    if value >= 90:
        return shown, "good", 2
    if value >= 85:
        return shown, "good", 1
    if value >= 80:
        return shown, "neutral", 0
    if value >= 70:
        return shown, "warn", -1
    return shown, "bad", -2


def condition_block(listing) -> dict:
    """Unified declared condition/inspection block for one listing.

    {items: [{key, value, tone}], grade, badges, signals,
     declared_not_verified: True}

    grade is excellent|good|fair|needs_attention, or None when fewer
    than two scored signals were declared — one signal is a fact to
    show, not a grade to claim. A single bad signal (major accident,
    interior respray, ...) caps the grade at fair however good the
    rest looks; two or more bad signals force needs_attention.
    Legacy Arabic stored values resolve through taxonomy aliases
    first; an unrecognized declared value caps the grade at fair (it
    might be a bad signal we cannot score). Badges are earned only
    by the exact declared combination, e.g.
    ``fabrika`` needs factory paint AND no accidents — factory paint
    alone never implies an accident-free car.
    """
    cf = _cf(listing)
    items, scores, declared = [], [], {}
    unrecognized = False
    for key in _CONDITION_ORDER:
        if not _field_allowed(listing, key):
            continue  # e.g. paint keys on a phone mint no badge/grade
        raw = cf.get(key)
        if raw in (None, "", False, []):
            continue
        if key == "battery_health":
            signal = _battery_signal(raw)
            if signal is None:
                continue  # absurd % is dropped, never clamped to 100
            value, tone, score = signal
        else:
            value = _canonical_value(key, raw)
            if value is None:
                continue  # bool/list/dict/number junk is not a declaration
            if value not in _CONDITION_SIGNALS[key]:
                unrecognized = True
            tone, score = _CONDITION_SIGNALS[key].get(
                value, ("neutral", None))
        items.append({"key": key, "value": value, "tone": tone})
        declared[key] = value
        if score is not None:
            scores.append(score)

    grade = None
    if len(scores) >= 2:
        bad = sum(1 for s in scores if s <= -2)
        average = sum(scores) / len(scores)
        if bad >= 2 or average <= -1.0:
            grade = "needs_attention"
        elif average >= 1.25 and not bad and not unrecognized:
            grade = "excellent"
        elif average >= 0.4 and not bad and not unrecognized:
            grade = "good"
        else:
            grade = "fair"

    badges = []
    if (declared.get("paint_status") == "factory_paint"
            and declared.get("accident_history") == "none"):
        badges.append("fabrika")
    if declared.get("accident_history") == "none":
        badges.append("no_accidents")
    if declared.get("inspection_status") == "recent":
        badges.append("inspected")
    battery = declared.get("battery_health")
    if isinstance(battery, (int, float)) and battery >= 85:
        badges.append("battery_85_plus")
    if declared.get("repair_history") == "never":
        badges.append("never_repaired")
    if declared.get("warranty") in ("active", "agent_warranty"):
        badges.append("warranty_active")
    if declared.get("service_history") == "documented":
        badges.append("documented_service")
    if declared.get("finishing_level") in ("ultra_lux", "super_lux", "lux"):
        badges.append("lux_finish")
    if declared.get("health_status") in ("healthy", "vaccinated_full"):
        badges.append("healthy")

    return {
        "items": items,
        "grade": grade,
        "badges": badges,
        "signals": len(scores),
        "declared_not_verified": True,
    }


# ---------------------------------------------------------------------------
# Decision numbers (installments / takeover أوفر+المدفوع)
# ---------------------------------------------------------------------------
def _money(cf, key, inconsistencies):
    """Declared positive money value, or None (+flag when absurd)."""
    if cf.get(key) in (None, "", False):
        return None
    value = _number(cf.get(key))
    if value is None or value <= 0:
        inconsistencies.append(f"invalid_{key}")
        return None
    if value > MAX_MONEY:
        inconsistencies.append(f"{key}_out_of_range")
        return None
    return round(value, 2)


def _term_months(cf, inconsistencies):
    """Installment term in months from installment_months, falling back
    to installment_years*12. Both declared and disagreeing is flagged,
    never silently averaged; the explicit months value wins."""
    months = years_months = None
    if cf.get("installment_months") not in (None, "", False):
        raw = _number(cf.get("installment_months"))
        if raw is None or raw <= 0 or not float(raw).is_integer() \
                or raw > MAX_INSTALLMENT_MONTHS:
            inconsistencies.append("invalid_installment_months")
        else:
            months = int(raw)
    if cf.get("installment_years") not in (None, "", False):
        raw = _number(cf.get("installment_years"))
        if raw is None or raw <= 0 or not float(raw * 12).is_integer() \
                or raw * 12 > MAX_INSTALLMENT_MONTHS:
            inconsistencies.append("invalid_installment_years")
        else:
            years_months = int(raw * 12)
    if months is not None and years_months is not None \
            and months != years_months:
        inconsistencies.append("installment_term_mismatch")
    return months if months is not None else years_months


def decision_numbers(listing) -> dict:
    """The money numbers a buyer decides on, from declared fields only.

    Present keys only (absence = not declared, never zero-filled):
    down_payment, monthly_installment, installment_months,
    total_installments (= monthly x months), total_cost
    (= down + total_installments, only when BOTH are declared — a
    missing down payment is not assumed to be 0), price,
    remaining_after_down (price - down, omitted when that would be
    negative), over_amount (أوفر), paid_amount (المدفوع),
    takeover_total (= over + paid, only when both are declared).
    ``inconsistencies`` lists machine-readable flags for declared
    combinations that cannot all be true (down > price, takeover
    amounts on a non-takeover deal, a monthly with no term, ...);
    flagged numbers still show — the buyer sees the contradiction
    instead of a silently cleaned-up figure.
    """
    listing = _listing_dict(listing)
    cf = _cf(listing)
    inconsistencies: list[str] = []
    out: dict = {}

    price = _number(listing.get("price"))
    if price is not None and 0 < price <= MAX_MONEY:
        out["price"] = round(price, 2)
    else:
        price = None

    # Category scope (taxonomy): takeover money is a realestate field,
    # installment money cars/realestate/phones. Stale keys left by a
    # category change must not mint decision numbers on a sofa.
    # installment_months also rides realestate as the years alias.
    def scoped(field, extra=()):
        return _money(cf, field, inconsistencies) \
            if _field_allowed(listing, field, extra) else None

    down = scoped("down_payment")
    monthly = scoped("monthly_installment")
    months = _term_months(cf, inconsistencies) if _field_allowed(
        listing, "installment_months", ("realestate",)) or _field_allowed(
        listing, "installment_years") else None
    over = scoped("over_amount")
    paid = scoped("paid_amount")

    if down is not None:
        out["down_payment"] = down
    if monthly is not None:
        out["monthly_installment"] = monthly
    if months is not None:
        out["installment_months"] = months
    if monthly is not None and months is not None:
        out["total_installments"] = round(monthly * months, 2)
        if down is not None:
            out["total_cost"] = round(down + monthly * months, 2)
    if monthly is not None and months is None:
        inconsistencies.append("installment_term_missing")
    if months is not None and monthly is None:
        inconsistencies.append("monthly_installment_missing")

    if down is not None and price is not None:
        if down > price:
            inconsistencies.append("down_payment_exceeds_price")
        else:
            out["remaining_after_down"] = round(price - down, 2)

    if over is not None:
        out["over_amount"] = over
    if paid is not None:
        out["paid_amount"] = paid
    if over is not None and paid is not None:
        out["takeover_total"] = round(over + paid, 2)
        if price is not None and out["takeover_total"] > price:
            inconsistencies.append("takeover_total_exceeds_price")
    # Legacy Arabic deal_type ("للتقبيل"/"للتنازل") resolves first; a
    # MISSING deal_type with takeover money is just as inconsistent as
    # a sale/rent one (the fields only exist on takeover deals).
    deal_type = _canonical_value("deal_type", cf.get("deal_type"))
    if (over is not None or paid is not None) \
            and deal_type != "takeover":
        inconsistencies.append("takeover_amounts_without_takeover")
    installment_flag = cf.get("installment_available")
    if (monthly is not None or months is not None) and (
            installment_flag is False or installment_flag == 0
            or (isinstance(installment_flag, str)
                and installment_flag.strip().lower()
                in ("no", "false", "لا", "غير متاح"))):
        inconsistencies.append("installment_numbers_without_installment")

    out["inconsistencies"] = inconsistencies
    out["declared_not_verified"] = True
    return out


def has_decision_numbers(numbers: dict) -> bool:
    """True when a decision_numbers payload carries any actual number
    or an inconsistency warning (so card/detail embeds stay absent on
    plain cash listings, but an all-invalid declaration still warns
    instead of silently vanishing)."""
    if not isinstance(numbers, dict):
        return False
    if numbers.get("inconsistencies"):
        return True  # the warning itself must reach the buyer
    return any(key not in ("inconsistencies", "declared_not_verified",
                           "price", "currency_code")
               for key in numbers)


# ---------------------------------------------------------------------------
# Valuation / days-to-sell / response-time statistics
# ---------------------------------------------------------------------------
def _quantile(sorted_values, q):
    idx = min(len(sorted_values) - 1,
              max(0, round(q * (len(sorted_values) - 1))))
    return float(sorted_values[idx])


def _clean(values, ceiling):
    # A bare string/dict is one malformed stored value, not samples:
    # iterating "12345678" minted 8 digit-prices past the honesty gate.
    if not isinstance(values, (list, tuple)):
        return []
    out = []
    for raw in values:
        value = _number(raw)
        if value is not None and 0 < value <= ceiling:
            out.append(value)
    return sorted(out)


def valuation_estimate(prices, scope) -> dict | None:
    """{median, p25, p75, samples, scope, confidence} or None below
    the 8-comparable honesty gate."""
    clean = _clean(prices, MAX_MONEY)
    if len(clean) < MIN_VALUATION_SAMPLES:
        return None
    confidence = ("high" if len(clean) >= 50 else
                  "medium" if len(clean) >= 20 else "low")
    return {
        "median": round(_quantile(clean, 0.5), 2),
        "p25": round(_quantile(clean, 0.25), 2),
        "p75": round(_quantile(clean, 0.75), 2),
        "samples": len(clean),
        "scope": scope,
        "confidence": confidence,
    }


def expected_days_to_sell(durations_days, scope) -> dict | None:
    """Median days from listing to sold_at over REAL sold listings.

    Zero (sold the same day) is a real duration; negative/absurd
    durations are dropped. None below 8 samples. Band: fast <= 14d,
    typical <= 45d, slow beyond."""
    clean = []
    for raw in durations_days if isinstance(durations_days, (list, tuple)) else []:
        value = _number(raw)
        if value is not None and 0 <= value <= MAX_DAYS_TO_SELL:
            clean.append(value)
    clean.sort()
    if len(clean) < MIN_DAYS_TO_SELL_SAMPLES:
        return None
    median = _quantile(clean, 0.5)
    return {
        "median_days": round(median, 1),
        "p25_days": round(_quantile(clean, 0.25), 1),
        "p75_days": round(_quantile(clean, 0.75), 1),
        "samples": len(clean),
        "scope": scope,
        "band": ("fast" if median <= 14 else
                 "typical" if median <= 45 else "slow"),
    }


def response_time_summary(minutes) -> dict | None:
    """{median_minutes, bucket, samples} or None below 3 samples.

    Buckets: within_hour <= 60m, same_day <= 12h, within_day <= 24h,
    slower beyond. Negative/absurd (> 90 days) gaps are dropped."""
    clean = []
    for raw in minutes if isinstance(minutes, (list, tuple)) else []:
        value = _number(raw)
        if value is not None and 0 <= value <= 90 * 24 * 60:
            clean.append(value)
    clean.sort()
    if len(clean) < MIN_RESPONSE_SAMPLES:
        return None
    median = _quantile(clean, 0.5)
    return {
        "median_minutes": round(median, 1),
        "bucket": ("within_hour" if median <= 60 else
                   "same_day" if median <= 12 * 60 else
                   "within_day" if median <= 24 * 60 else "slower"),
        "samples": len(clean),
    }


def parse_dt(raw):
    """Aware UTC datetime from an ISO string/datetime, else None."""
    if isinstance(raw, datetime):
        dt = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    try:
        return dt.astimezone(timezone.utc)
    except (OverflowError, ValueError):
        # Stored edge dates (9999-12-31-12:00 / 0001-01-01+12:00)
        # overflow UTC conversion: unusable, not a crash.
        return None


def _convo_key(raw):
    """Conversation id as text, or None when unusable. A stored huge
    int id must not crash str() (4300-digit limit); non-scalar ids
    (list/dict) are not conversation keys."""
    if isinstance(raw, str):
        return raw or None
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    try:
        return str(raw)
    except ValueError:
        return None


def first_response_minutes(messages, seller_id,
                           participants=None) -> list[float]:
    """First-reply latency per conversation, in minutes.

    ``messages`` are raw message rows (convo_id, sender_id,
    receiver_id, ts/created_at, optional deleted/hidden_for/type).
    One sample per conversation: the first incoming message from the
    other party to the seller's first reply after it. Conversations
    the seller opened and never got an answer to, self-messages and
    system rows never produce a sample. The incoming message must be
    addressed TO the seller and the reply TO that counterpart (a
    third-party row in a pair conversation is not a buyer question);
    ``participants`` ({convo_id: [ids]}) further pins both sides to
    the conversation's actual parties when the caller knows them."""
    if not isinstance(participants, dict):
        participants = None
    by_convo: dict[str, list] = {}
    for msg in messages if isinstance(messages, (list, tuple)) else []:
        if not isinstance(msg, dict):
            continue
        sender = msg.get("sender_id")
        msg_type = msg.get("type")
        # Only exact strings can be system markers; str() on a stored
        # huge int sender/type raises ValueError (4300-digit limit).
        if not sender or (isinstance(sender, str)
                          and sender.strip().lower() == "system") \
                or msg.get("is_system") in (True, 1, "true", "yes") \
                or (isinstance(msg_type, str)
                    and "system" in msg_type.lower()):
            continue
        convo_key = _convo_key(msg.get("convo_id"))
        if participants is not None:
            parties = participants.get(convo_key or "")
            if isinstance(parties, (list, tuple, set)) and (
                    sender not in parties
                    or msg.get("receiver_id") not in parties):
                continue
        if msg.get("deleted") is True:
            continue
        hidden_for = msg.get("hidden_for")
        # Only the stored list shape counts: a bare string matched by
        # substring ("s" in "seller1") and hid real buyer questions.
        if isinstance(hidden_for, (list, tuple, set)) and any(
                seller_id == hidden for hidden in hidden_for):
            continue
        if sender == msg.get("receiver_id"):
            continue
        ts = parse_dt(msg.get("ts") or msg.get("created_at"))
        if ts is None:
            continue
        convo = convo_key
        if not convo:
            continue
        by_convo.setdefault(convo, []).append(
            (ts, sender, msg.get("receiver_id")))

    samples = []
    for rows in by_convo.values():
        rows.sort(key=lambda row: row[0])
        first_incoming = counterpart = None
        for ts, sender, receiver in rows:
            if sender != seller_id:
                if first_incoming is None and receiver == seller_id:
                    first_incoming, counterpart = ts, sender
            elif first_incoming is not None and receiver == counterpart:
                minutes = (ts - first_incoming).total_seconds() / 60.0
                if minutes >= 0:
                    samples.append(minutes)
                break
    return samples
