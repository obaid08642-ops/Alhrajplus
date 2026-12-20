"""Novel features (pure logic, no DB): coin-stake meetup commitment,
smart price-drop schedule, wanted-ads (مطلوب شراء) matching.

Owner model invariants honoured everywhere here and in server.py:
- Coins are EARNED ONLY points. A stake is a temporary hold of the
  staker's OWN earned coins; a refund returns exactly those coins and
  a burned stake goes to a community pool counter — NEVER to the
  counterparty (paying the other party would make no-show baiting /
  stake farming profitable). No money, no purchase, no cash-out.
- Country isolation is enforced by the endpoint layer; the matchers
  here also refuse cross-country pairs so a wiring mistake cannot
  leak alerts across the market wall.
- Honest labelling: a price-drop schedule is publicly labelled with
  its percent/interval/next drop, but the seller's floor price is
  owner-only (publishing the floor would just move negotiation to
  the floor and punish the seller for opting in).

Stake settlement law (``stake_settlement``):
- both parties checked in            -> refund both (immediate)
- one checked in, other staked+absent -> refund the present party;
  the absent stake is held through the dispute window, then burned
  to the community pool + seriousness record
- both staked, neither checked in     -> both held through the
  dispute window, then both burned (mutual commitment broken;
  cancelling before the time is the free exit and refunds)
- sole staker absent, counterparty also absent (never staked)
  -> refund: nobody waited, there is no victim and no evidence
- sole staker present                 -> refund (the counterparty
  risked nothing, so nothing is owed either way)
A dispute filed inside the window freezes the burn for admin review;
it never moves coins by itself.
"""
from __future__ import annotations

import hashlib
import math
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

# ---------------------------------------------------------- stake meetup
STAKE_TIERS = (5, 10, 20)
# Check-in opens 30 min before the appointment and closes after a
# 60-minute grace period; settlement runs only after grace ends.
CHECKIN_EARLY = timedelta(minutes=30)
CHECKIN_GRACE = timedelta(minutes=60)
# A pending burn can be disputed for 48h after grace ends.
DISPUTE_WINDOW = timedelta(hours=48)
# Anti-farming / anti-churn caps (enforced in server.py).
MAX_CONCURRENT_STAKES = 5
MAX_STAKES_PER_PAIR_30D = 3

STAKE_PARTY_STATUSES = (
    "held", "checked_in", "refunded", "pending_burn", "disputed",
    "burned",
)


def parse_dt(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str) and value.strip():
        try:
            dt = datetime.fromisoformat(
                value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def validate_stake_tier(tier) -> int:
    """Fixed small tiers only — free-form amounts would turn the
    commitment into a wager and let rich accounts intimidate."""
    if isinstance(tier, bool):
        raise ValueError("stake_tier_invalid")
    if isinstance(tier, float) and not tier.is_integer():
        # 5.9 must not silently truncate into the 5-coin tier.
        raise ValueError("stake_tier_invalid")
    try:
        value = int(tier)
    except (TypeError, ValueError, OverflowError):
        # int(inf) raises OverflowError, not ValueError: a malformed
        # tier is a 422, never a 500.
        raise ValueError("stake_tier_invalid")
    if value not in STAKE_TIERS:
        raise ValueError("stake_tier_invalid")
    return value


def new_checkin_code() -> str:
    """6-digit code a party shows in person; only its hash is stored."""
    return f"{secrets.randbelow(1_000_000):06d}"


def checkin_code_hash(viewing_id: str, user_id: str, code: str) -> str:
    blob = f"stake-checkin:{viewing_id}:{user_id}:{str(code).strip()}"
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def checkin_window(proposed_at: datetime) -> tuple:
    return (proposed_at - CHECKIN_EARLY,
            proposed_at + CHECKIN_GRACE)


def stake_settlement(stake: dict, proposed_at: datetime,
                     now: datetime) -> Optional[dict]:
    """Decide a stake's fate once grace has ended.

    Returns None while grace is still running (or nothing is held).
    Otherwise {refund: [roles], pending_burn: [roles],
    dispute_until: iso} — refunds are immediate, burns wait out the
    dispute window. Roles are "buyer"/"seller".
    """
    stake = stake if isinstance(stake, dict) else {}
    _opens, grace_end = checkin_window(proposed_at)
    if now < grace_end:
        return None
    parties = {}
    for role in ("buyer", "seller"):
        party = stake.get(role)
        party = party if isinstance(party, dict) else {}
        if party.get("amount"):
            parties[role] = party
    held = {role: p for role, p in parties.items()
            if p.get("status") in ("held", "checked_in")}
    if not held:
        return None
    checked = {role for role, p in parties.items()
               if p.get("status") == "checked_in"
               or p.get("checkin_at")}
    # A counterparty who never staked can still check in; server.py
    # records that on the stake doc as ``<role>_checked_in_at``.
    for role in ("buyer", "seller"):
        if stake.get(f"{role}_checked_in_at"):
            checked.add(role)
    refund, pending_burn = [], []
    both_staked = len(parties) == 2
    for role, party in held.items():
        other = "seller" if role == "buyer" else "buyer"
        if role in checked:
            refund.append(role)
        elif other in checked or both_staked:
            # Someone waited (or both promised): absence burns.
            pending_burn.append(role)
        else:
            # Sole staker, nobody showed: no victim, refund.
            refund.append(role)
    return {
        "refund": sorted(refund),
        "pending_burn": sorted(pending_burn),
        "dispute_until": (grace_end + DISPUTE_WINDOW).isoformat(),
        "grace_ended_at": grace_end.isoformat(),
    }


# ------------------------------------------------------- price-drop plan
DROP_PCT_MIN, DROP_PCT_MAX = 1, 30
DROP_INTERVAL_MIN, DROP_INTERVAL_MAX = 1, 30


def validate_price_drop(pct, interval_days, floor_price,
                        current_price) -> dict:
    """Normalize a seller opt-in schedule or raise ValueError(code)."""
    if isinstance(pct, bool) or isinstance(interval_days, bool) \
            or isinstance(floor_price, bool) \
            or isinstance(current_price, bool):
        raise ValueError("price_drop_invalid")
    if isinstance(interval_days, float) \
            and not interval_days.is_integer():
        raise ValueError("price_drop_invalid")
    try:
        pct_v = float(pct)
        interval_v = int(interval_days)
        floor_v = float(floor_price)
        price_v = float(current_price)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("price_drop_invalid")
    if not all(math.isfinite(v) for v in (pct_v, floor_v, price_v)):
        raise ValueError("price_drop_invalid")
    if pct_v != int(pct_v) or not (DROP_PCT_MIN <= pct_v <= DROP_PCT_MAX):
        raise ValueError("price_drop_pct_range")
    if not (DROP_INTERVAL_MIN <= interval_v <= DROP_INTERVAL_MAX):
        raise ValueError("price_drop_interval_range")
    if price_v <= 0:
        raise ValueError("price_drop_no_price")
    if floor_v <= 0 or floor_v >= price_v:
        raise ValueError("price_drop_floor_range")
    return {"pct": int(pct_v), "interval_days": interval_v,
            "floor_price": round(floor_v, 2)}


def next_drop_price(current_price, pct, floor_price) -> Optional[float]:
    """Price after one scheduled drop; None when already at/below
    the floor (schedule complete). Never increases, never below
    floor, always strictly below the current price."""
    try:
        price = float(current_price)
        floor = float(floor_price)
        pct_v = float(pct)
    except (TypeError, ValueError, OverflowError):
        return None
    if not all(math.isfinite(v) for v in (price, floor, pct_v)):
        return None
    if price <= floor:
        return None
    dropped = round(price * (100 - pct_v) / 100.0, 2)
    candidate = max(floor, dropped)
    if candidate >= price:  # tiny prices: rounding ate the drop
        candidate = max(floor, round(price - 0.01, 2))
    if candidate >= price:
        return None
    return candidate


def public_drop_label(schedule: dict) -> Optional[dict]:
    """Honest public label for an active schedule. The floor price
    is deliberately NOT included (owner-only)."""
    if not isinstance(schedule, dict) \
            or schedule.get("status") != "active":
        return None
    drops = schedule.get("drops")
    return {
        "active": True,
        "pct": schedule.get("pct"),
        "interval_days": schedule.get("interval_days"),
        "next_drop_at": schedule.get("next_drop_at"),
        # Only a real list counts: a stored string must not report
        # its character count, a stored int must not crash (500).
        "drops_done": len(drops) if isinstance(drops, (list, tuple))
        else 0,
    }


# ------------------------------------------------------------ wanted ads
WANTED_CONDITIONS = ("new", "used", "any")
MAX_WANTED_KEYWORDS = 8
MAX_WANTED_KEYWORD_LEN = 40

_DIACRITICS = re.compile(r"[\u064B-\u0652\u0640]")
_NON_WORD = re.compile(r"[^0-9a-z\u0600-\u06FF]+")


def normalize_text(value) -> str:
    text = _DIACRITICS.sub("", str(value or "").lower())
    # Unify common Arabic letter variants so «ايفون» matches «آيفون».
    text = (text.replace("أ", "ا").replace("إ", "ا")
            .replace("آ", "ا").replace("ة", "ه")
            .replace("ى", "ي"))
    return " ".join(_NON_WORD.sub(" ", text).split())


def normalize_keywords(raw) -> list:
    """Structured wanted keywords: bounded, deduped, normalized."""
    if raw is None:
        return []
    if isinstance(raw, str):
        raw = re.split(r"[,،]", raw)
    if not isinstance(raw, list):
        raise ValueError("wanted_keywords_invalid")
    out, seen = [], set()
    for item in raw[:MAX_WANTED_KEYWORDS * 2]:
        keyword = normalize_text(item)[:MAX_WANTED_KEYWORD_LEN].strip()
        if keyword and keyword not in seen:
            seen.add(keyword)
            out.append(keyword)
        if len(out) >= MAX_WANTED_KEYWORDS:
            break
    return out


def wanted_match(wanted: dict, listing: dict, *,
                 category_values=None,
                 subcategory_values=None) -> Optional[dict]:
    """Score a listing against a wanted post; None = no match.

    Hard gates: same country, wanted still open/unexpired is the
    caller's query, category matches, budget window contains the
    price (when set), city matches (when the wanted post pins one),
    condition matches (when not "any"), and at least one keyword
    hits the listing text (when keywords are set). Subcategory is a
    hard gate only when the wanted post pins one.
    """
    # One malformed stored row must not crash the whole dispatch
    # loop and lose every later wanted match: no match, fail closed.
    wanted = wanted if isinstance(wanted, dict) else {}
    listing = listing if isinstance(listing, dict) else {}
    w_cc = str(wanted.get("country_code") or "").upper()
    l_cc = str(listing.get("country_code") or "").upper()
    if not w_cc or w_cc != l_cc:
        return None
    if wanted.get("user_id") and \
            wanted.get("user_id") == listing.get("user_id"):
        return None  # never alert a seller about their own listing
    cats = {str(c).lower() for c in (category_values or [])}
    listing_cat = str(listing.get("category") or "").lower()
    if cats:
        if listing_cat not in cats:
            return None
    elif str(wanted.get("category") or "").lower() != listing_cat:
        return None
    wanted_sub = str(wanted.get("subcategory") or "").lower()
    if wanted_sub:
        subs = {str(s).lower()
                for s in (subcategory_values or [wanted_sub])}
        if str(listing.get("subcategory") or "").lower() not in subs:
            return None
    price = listing.get("price")
    try:
        price_v = float(price) if price is not None else None
    except (TypeError, ValueError, OverflowError):
        price_v = None
    if price_v is not None and not math.isfinite(price_v):
        price_v = None
    budget_min, budget_max = wanted.get("budget_min"), \
        wanted.get("budget_max")
    for raw_budget in (budget_min, budget_max):
        if raw_budget is None:
            continue
        try:
            budget_v = float(raw_budget)
        except (TypeError, ValueError, OverflowError):
            return None  # malformed stored budget: never alert
        if not math.isfinite(budget_v):
            return None
    if budget_max is not None:
        if price_v is None or price_v > float(budget_max):
            return None
    if budget_min is not None and price_v is not None \
            and price_v < float(budget_min):
        return None
    if wanted.get("city_id") and listing.get("city_id") and \
            str(wanted["city_id"]) != str(listing["city_id"]):
        return None
    condition = str(wanted.get("condition") or "any").lower()
    if condition in ("new", "used"):
        custom = listing.get("custom_fields")
        listing_condition = str(
            (custom if isinstance(custom, dict) else {}).get("condition")
            or listing.get("condition") or "").lower()
        # Unknown listing condition does not hard-fail (most
        # categories never collect it); a known opposite does.
        known = {"new": "new", "used": "used",
                 "excellent": "used", "good": "used",
                 "fair": "used", "like_new": "used"}
        mapped = known.get(listing_condition)
        if mapped and mapped != condition:
            return None
    try:
        keywords = normalize_keywords(wanted.get("keywords") or [])
    except ValueError:
        return None  # malformed stored keywords: never alert
    hits = []
    if keywords:
        haystack = normalize_text(" ".join(str(listing.get(k) or "")
                                           for k in
                                           ("title", "description",
                                            "category",
                                            "subcategory")))
        hits = [k for k in keywords if k in haystack]
        if not hits:
            return None
    score = 10 + 5 * len(hits)
    if wanted_sub:
        score += 5
    if wanted.get("city_id") and \
            str(wanted.get("city_id")) == str(listing.get("city_id")):
        score += 3
    if budget_max is not None and price_v is not None:
        score += 2
    return {"score": score, "keyword_hits": hits}
