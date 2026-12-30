"""Earned-only referral coins (S06 amended, owner 2026-12-30).

No payments, wallet, purchase or top-up anywhere. The only coins
that exist are earned by inviting others: a qualified invite pays
the fixed referral amount below to the INVITER only (20; the
invitee earns 0 and there are no milestones — Workers contract,
workers/src/phase5-coins.ts), capped per month and per network,
country-isolated, and spent only on featuring/upgrading the
owner's own listings (boost/feature packages below). Welcome /
publish / share / mission earning is retired: those defaults stay
only so historical data parses, share rewards are forced off in
normalize_economy_config, and server.py refuses every earn/spend
purpose except qualified referral and listing boost (see
backend/no_payments.py and the _coin_mutation choke point).
Referral amounts/caps are pinned to the owner-fixed numbers in
normalize_economy_config: a stored admin config (admin economy
config itself is 410) cannot change what an invite pays.

Coins economy core rules (Slices A+B) — pure logic, no DB access.

Owner model (COINS-ECONOMY-AR.md): listings are free and unlimited,
renew/republish every 24h is free, and Coins are EARNED ONLY — there
is no purchase, top-up, cash wallet, or payment provider anywhere.
Coins are spent only on the Workers packages: boost_24h 10/24h,
feature_1h 15/1h, feature_24h 30/24h.

Scarcity comes from the earn rate plus three guardrails enforced here
and wired in server.py:
- a per-user concurrent-featured limit that rises with level
  (default level 1 = 1; Slice B maintains ``users.coins_level``),
- an inventory cap: featured listings may not exceed 20% of the
  public section x city pool (country-isolated), and
- disclosed scarcity pricing: above 15% featured share the price
  rises 50%, quoted to the user before any charge.

Referral-era coins expire 180 days after they are earned (14-day
warning in server.py). Pre-epoch (legacy) balances are FROZEN and
never spendable: Mongo has no migration-stamped epoch like Workers
0051, so server.py stamps every referral-era credit/spend/expiry
with ``metadata.referral_era`` and maintains the spendable era
balance in ``users.coins_era_balance`` (absent = 0 = all legacy
frozen); ``users.coins_balance`` remains the legacy-inclusive total
for audit. Legacy lots never expire and never fund a spend.
Monthly earning is capped (default 600) via ``_coins_award`` in
server.py, the interface every Slice B earn hook routes through.

Slice B earning (design sections 4, 5, 7): publish 5/approved
listing capped 30/day, held pending 48h and clawed back on
delete/reject within 7 days; duplicate fingerprints never re-earn.
Qualified invites (verified + approved listing + 7-day-old account)
pay the inviter 20 only, capped 200/month with rollover. Welcome
30 once on verification, share-open 1 capped 10/day. (All of those
non-referral earn paths and level discounts are retired by S06;
levels remain a display signal, concurrent limit is a flat 3.)
"""
from __future__ import annotations

import hashlib
import ipaddress
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

ECONOMY_VERSION = 2

# Workers contract packages (phase5-coins.ts DEFAULT_CONFIG),
# pinned: a stored legacy admin config can neither reprice nor
# resurrect a removed product (admin economy config is 410).
DEFAULT_FEATURE_PRODUCTS = [
    {"id": "boost_24h", "kind": "boost", "cost": 10,
     "duration_hours": 24, "strength": 1},
    {"id": "feature_1h", "kind": "feature", "cost": 15,
     "duration_hours": 1, "strength": 1},
    {"id": "feature_24h", "kind": "feature", "cost": 30,
     "duration_hours": 24, "strength": 2},
]
ALLOWED_FEATURE_HOURS = (1, 24)
LEGACY_PRODUCT_ALIASES = {}
REMOVED_PRODUCT_IDS = {"boost_72h", "boost_7d", "feature_2h"}
# Referral-era constants (Workers contract).
REFERRAL_COINS = 20
REFERRAL_INVITEE_COINS = 0
COINS_EXPIRY_DAYS = 180
COINS_EXPIRY_WARNING_DAYS = 14
CONCURRENT_FEATURED_LIMIT = 3

ECONOMY_DEFAULTS = {
    "referral_coins": 20,
    "referral_invitee_coins": 0,
    "share_open_coins": 1,
    "referral_enabled": True,
    "share_rewards_enabled": False,
    # Concurrent featured listings by level (design section 5).
    "concurrent_featured_limit": 3,
    "level_concurrent_limits": {"1": 3, "2": 3, "3": 3, "4": 3},
    # Inventory guardrails (design section 3).
    "inventory_cap_pct": 100,
    "scarcity_threshold_pct": 15,
    "scarcity_markup_pct": 0,
    # Coin lifetime + monthly earn ceiling (design section 4).
    "coins_expiry_days": 180,
    "coins_expiry_warning_days": 14,
    "monthly_earn_cap": 600,
    # Slice B earning (design section 4).
    "publish_coins": 5,
    "publish_daily_cap": 30,
    "publish_hold_hours": 48,
    "publish_clawback_days": 7,
    # No milestones in the Workers contract (inviter 20 flat).
    "publish_milestones": {},
    "referral_milestones": {},
    "referral_monthly_cap": 200,
    "referral_qualify_days": 7,
    "share_daily_cap": 10,
    # Anti-farming group caps (design section 7): hashed network
    # (subnet) / device signals, generous vs NAT households.
    "publish_network_daily_cap": 90,
    "share_network_daily_cap": 20,
    "share_visitor_daily_cap": 3,
    "referral_network_monthly_cap": 200,
    "welcome_network_daily_cap": 300,
    # Level feature discounts (design section 5).
    "level_discounts": {},
}

# Public/admin-visible economy keys, in display order.
ECONOMY_PUBLIC_KEYS = (
    "welcome_coins", "referral_coins", "referral_invitee_coins",
    "share_open_coins", "referral_enabled", "share_rewards_enabled",
    "boost_products", "concurrent_featured_limit",
    "level_concurrent_limits", "inventory_cap_pct",
    "scarcity_threshold_pct", "scarcity_markup_pct",
    "coins_expiry_days", "coins_expiry_warning_days",
    "monthly_earn_cap", "publish_coins", "publish_daily_cap",
    "publish_hold_hours", "publish_clawback_days",
    "publish_milestones", "referral_milestones",
    "referral_monthly_cap", "referral_qualify_days",
    "share_daily_cap", "publish_network_daily_cap",
    "share_network_daily_cap", "share_visitor_daily_cap",
    "referral_network_monthly_cap", "welcome_network_daily_cap",
    "level_discounts",
)

_INT_BOUNDS = {
    "welcome_coins": (0, 100_000),
    "referral_coins": (0, 100_000),
    "share_open_coins": (0, 10_000),
    "concurrent_featured_limit": (1, 50),
    "inventory_cap_pct": (1, 100),
    "scarcity_threshold_pct": (0, 100),
    "scarcity_markup_pct": (0, 500),
    "coins_expiry_days": (1, 3650),
    "coins_expiry_warning_days": (0, 90),
    "monthly_earn_cap": (0, 1_000_000),
    "referral_invitee_coins": (0, 100_000),
    "publish_coins": (0, 10_000),
    "publish_daily_cap": (0, 100_000),
    "publish_hold_hours": (0, 24 * 30),
    "publish_clawback_days": (0, 90),
    "referral_monthly_cap": (0, 1_000_000),
    "referral_qualify_days": (0, 365),
    "share_daily_cap": (0, 10_000),
    "publish_network_daily_cap": (0, 1_000_000),
    "share_network_daily_cap": (0, 1_000_000),
    "share_visitor_daily_cap": (0, 10_000),
    "referral_network_monthly_cap": (0, 1_000_000),
    "welcome_network_daily_cap": (0, 1_000_000),
}


def _clamp_int(value, default: int, lo: int, hi: int) -> int:
    if isinstance(value, bool):
        return default
    try:
        return max(lo, min(hi, int(value)))
    except (TypeError, ValueError, OverflowError):
        return default


def _strict_int(value):
    """Exact int from admin/stored config, else None.

    bool is not 1 coin/1 hour here, and a fractional float must not
    truncate into a cheaper product (cost 1.9 -> 1) or a shorter
    duration; integer-valued floats and numeric strings keep the
    shape older stored configs already use."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float):
        return int(value) if value.is_integer() else None
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return None


def normalize_level_limits(raw, fallback_limit: int) -> dict:
    """{"1": 1, ...} with int levels 1-10 and limits 1-50."""
    out = dict(ECONOMY_DEFAULTS["level_concurrent_limits"])
    if isinstance(raw, dict):
        for key, value in raw.items():
            try:
                level = int(key)
            except (TypeError, ValueError, OverflowError):
                continue
            if 1 <= level <= 10:
                out[str(level)] = _clamp_int(value, fallback_limit, 1, 50)
    return out


def normalize_milestones(raw, default_key: str) -> dict:
    """{"5": 25, ...} cumulative threshold -> one-time coins."""
    out = dict(ECONOMY_DEFAULTS[default_key])
    if isinstance(raw, dict) and raw:
        cleaned = {}
        for key, value in raw.items():
            try:
                threshold = int(key)
            except (TypeError, ValueError, OverflowError):
                continue
            if 1 <= threshold <= 1_000_000:
                cleaned[str(threshold)] = _clamp_int(
                    value, 0, 0, 1_000_000)
        if cleaned:
            out = cleaned
    return out


def normalize_level_discounts(raw) -> dict:
    """{"3": 10, "4": 15} level -> feature discount percent."""
    out = dict(ECONOMY_DEFAULTS["level_discounts"])
    if isinstance(raw, dict):
        for key, value in raw.items():
            try:
                level = int(key)
            except (TypeError, ValueError, OverflowError):
                continue
            if 1 <= level <= 10:
                out[str(level)] = _clamp_int(value, 0, 0, 90)
    return out


def normalize_products(raw) -> Optional[list]:
    """Validate an admin product list; None when unusable.

    Durations are restricted to the Workers 1h/24h set so a stale
    stored config cannot resurrect the removed 2h/72h/7d ladder.
    (normalize_economy_config pins the contract packages anyway.)
    """
    if not isinstance(raw, list) or not raw:
        return None
    products, seen = [], set()
    for item in raw[:10]:
        if not isinstance(item, dict):
            return None
        pid = str(item.get("id") or "").strip().lower()[:80]
        cost = _strict_int(item.get("cost"))
        hours = _strict_int(item.get("duration_hours"))
        strength = _strict_int(item.get("strength", 1))
        if cost is None or hours is None or strength is None:
            return None
        if (not pid or pid in seen or pid in REMOVED_PRODUCT_IDS
                or not (1 <= cost <= 1_000_000)
                or hours not in ALLOWED_FEATURE_HOURS
                or not (1 <= strength <= 100)):
            return None
        seen.add(pid)
        kind = str(item.get("kind") or "").strip().lower()
        if kind not in ("boost", "feature"):
            kind = "boost" if pid.startswith("boost") else "feature"
        products.append({"id": pid, "kind": kind, "cost": cost,
                         "duration_hours": hours, "strength": strength})
    return products or None


def normalize_economy_config(stored, welcome_default: int) -> dict:
    """Merge the stored admin config over defaults, defensively.

    A stored config written before ECONOMY_VERSION 2 may still carry
    the old 100/250/500 product ladder; its products are ignored (the
    new 15/25/100 defaults apply) while its other settings survive.
    The next admin save stamps the version and its products count.
    """
    stored = stored if isinstance(stored, dict) else {}
    cfg = {"id": "default", "economy_version": ECONOMY_VERSION,
           "welcome_coins": welcome_default, **ECONOMY_DEFAULTS}
    cfg["level_concurrent_limits"] = dict(
        ECONOMY_DEFAULTS["level_concurrent_limits"])
    for _key in ("publish_milestones", "referral_milestones",
                 "level_discounts"):
        cfg[_key] = dict(ECONOMY_DEFAULTS[_key])
    for key, (lo, hi) in _INT_BOUNDS.items():
        if key in stored:
            cfg[key] = _clamp_int(stored.get(key), cfg[key], lo, hi)
    # S06 amended (owner 2026-12-30): referral earn is the ONLY
    # earn path and pays the fixed numbers above; a stored admin
    # config can neither disable it, reprice it, nor re-enable
    # share (or any other) earning.
    cfg["referral_enabled"] = True
    cfg["share_rewards_enabled"] = False
    for _key in ("referral_coins", "referral_invitee_coins",
                 "referral_monthly_cap",
                 "referral_network_monthly_cap",
                 "referral_qualify_days", "monthly_earn_cap"):
        cfg[_key] = ECONOMY_DEFAULTS[_key]
    # Workers-contract pinning: invitee 0, no milestones, flat
    # concurrent limit 3, no level discount / scarcity markup /
    # inventory cap (package price is the exact charge), expiry
    # 180d + 14d warning, contract packages. A stored legacy config
    # can change none of these.
    cfg["referral_invitee_coins"] = REFERRAL_INVITEE_COINS
    cfg["coins_expiry_days"] = COINS_EXPIRY_DAYS
    cfg["coins_expiry_warning_days"] = COINS_EXPIRY_WARNING_DAYS
    cfg["concurrent_featured_limit"] = CONCURRENT_FEATURED_LIMIT
    cfg["level_concurrent_limits"] = dict(
        ECONOMY_DEFAULTS["level_concurrent_limits"])
    cfg["inventory_cap_pct"] = 100
    cfg["scarcity_markup_pct"] = 0
    cfg["publish_milestones"] = {}
    cfg["referral_milestones"] = {}
    cfg["level_discounts"] = {}
    cfg["boost_products"] = [dict(p) for p in DEFAULT_FEATURE_PRODUCTS]
    return cfg


def resolve_product(cfg: dict, product_id: str) -> Optional[dict]:
    pid = str(product_id or "").strip().lower()
    pid = LEGACY_PRODUCT_ALIASES.get(pid, pid)
    if pid in REMOVED_PRODUCT_IDS:
        return None
    cfg = cfg if isinstance(cfg, dict) else {}
    products = cfg.get("boost_products")
    if not isinstance(products, (list, tuple)):
        return None
    return next((p for p in products
                 if isinstance(p, dict) and p.get("id") == pid), None)


def concurrent_limit(cfg: dict, level) -> int:
    """Featured-at-once limit for a user level (default level 1)."""
    try:
        level = int(level)
    except (TypeError, ValueError, OverflowError):
        level = 1
    cfg = cfg if isinstance(cfg, dict) else {}
    limits = cfg.get("level_concurrent_limits")
    limits = limits if isinstance(limits, dict) else {}
    if str(level) in limits:
        return _clamp_int(limits[str(level)], 1, 1, 50)
    # Unknown/higher level: never below the base limit, never above
    # the highest configured level limit.
    base = _clamp_int(cfg.get("concurrent_featured_limit"), 1, 1, 50)
    configured = [_clamp_int(v, base, 1, 50) for v in limits.values()]
    return max([base] + configured) if level > 1 else base


def _count(value) -> int:
    """Non-negative count/cost from stored or JSON input.

    Malformed, boolean and non-finite values (JSON ``1e999`` parses
    to ``inf``) read as 0 — the same fallback ``int(value or 0)``
    intended — instead of raising OverflowError/ValueError/
    TypeError. Huge ints stay exact; callers use integer math.
    """
    if isinstance(value, bool):
        return 0
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError, OverflowError):
        return 0


def inventory_allowed(total: int, cfg: dict) -> int:
    """Max featured in a section x city pool of ``total`` listings.

    floor(total * cap%) with a minimum of one slot, so a tiny pool can
    still feature a single listing instead of being locked out.
    """
    cfg = cfg if isinstance(cfg, dict) else {}
    total = _count(total)
    if total == 0:
        return 0
    cap = _clamp_int(cfg.get("inventory_cap_pct"), 20, 1, 100)
    return max(1, (total * cap) // 100)


def level_discount_pct(cfg: dict, level) -> int:
    try:
        level = int(level)
    except (TypeError, ValueError, OverflowError):
        level = 1
    cfg = cfg if isinstance(cfg, dict) else {}
    discounts = cfg.get("level_discounts")
    discounts = discounts if isinstance(discounts, dict) else {}
    if str(level) in discounts:
        return _clamp_int(discounts[str(level)], 0, 0, 90)
    # A level above every configured tier keeps the best discount;
    # levels below the first discount tier (1-2) get none.
    tiers = []
    for key, value in discounts.items():
        try:
            tiers.append((int(key), _clamp_int(value, 0, 0, 90)))
        except (TypeError, ValueError, OverflowError):
            continue
    eligible = [pct for tier, pct in tiers if level >= tier]
    return max(eligible) if eligible else 0


def feature_quote(base_cost: int, total: int, featured: int,
                  cfg: dict, discount_pct: int = 0) -> dict:
    """Price + inventory state for one feature purchase.

    ``featured``/``total`` describe the pool BEFORE this purchase.
    Scarcity markup applies when the current featured share is above
    the threshold; the caller must disclose ``final_cost`` and get the
    client's confirmation before charging it.
    """
    cfg = cfg if isinstance(cfg, dict) else {}
    total = _count(total)
    featured = _count(featured)
    base = _count(base_cost)
    # Featured share in hundredths of a percent, rounded half-even
    # with integer math only: float division overflows on huge
    # stored counts (10**400) even though the ratio is ordinary.
    if total:
        scaled, rem = divmod(featured * 10_000, total)
        if 2 * rem > total or (2 * rem == total and scaled % 2):
            scaled += 1
        # Cap the displayed share: featured > total is malformed
        # pool data, and an uncapped ratio can overflow float.
        share_pct = min(scaled, 1_000_000) / 100.0
    else:
        share_pct = 0.0
    threshold = _clamp_int(cfg.get("scarcity_threshold_pct"), 15, 0, 100)
    markup = _clamp_int(cfg.get("scarcity_markup_pct"), 50, 0, 500)
    scarcity = bool(total) and share_pct > threshold and markup > 0
    # Level discount first, scarcity markup on the discounted price;
    # both disclosed in the quote before any charge.
    discount = _clamp_int(discount_pct, 0, 0, 90)
    # Integer ceil: float math overflows on a huge stored base cost.
    discounted = -(-base * (100 - discount) // 100) if discount else base
    final = -(-discounted * (100 + markup) // 100) \
        if scarcity else discounted
    allowed = inventory_allowed(total, cfg)
    return {
        "base_cost": base,
        "discount_pct": discount,
        "discounted_cost": discounted,
        "final_cost": final,
        "scarcity_applied": scarcity,
        "scarcity_markup_pct": markup if scarcity else 0,
        "pool_total": total,
        "pool_featured": featured,
        "featured_share_pct": share_pct,
        "inventory_cap_pct": _clamp_int(cfg.get("inventory_cap_pct"), 20, 1, 100),
        "inventory_allowed": allowed,
        # A pool of 0/unknown section-city is not capped (caller passes
        # total=0 when the listing has no category/city to bucket by).
        "cap_reached": bool(total) and featured >= allowed,
    }


# ---------------------------------------------------------------- lots
def parse_dt(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str) and value:
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def lot_expiry(created_at, cfg: dict) -> str:
    start = parse_dt(created_at) or datetime.now(timezone.utc)
    cfg = cfg if isinstance(cfg, dict) else {}
    days = _clamp_int(cfg.get("coins_expiry_days"), 180, 1, 3650)
    return (start + timedelta(days=days)).isoformat()


def remaining_lots(entries: list) -> list:
    """FIFO lot replay over ledger entries (oldest first).

    Positive entries open a lot (expiry from ``metadata.expires_at``;
    absent = grandfathered, never expires). Negative entries consume
    the oldest lots first, so spending always burns the coins closest
    to expiry. Returns lots with remaining > 0, oldest first.
    """
    lots = []
    # One poisoned legacy/imported ledger row (non-dict entry, or
    # metadata stored as a string/list) must not crash the whole
    # replay and take down balance/expiry reads for the user;
    # healthy rows around it still count. Bool amounts read as
    # malformed, matching _count.
    rows = [e for e in entries if isinstance(e, dict)] \
        if isinstance(entries, (list, tuple)) else []
    for entry in sorted(rows,
                        key=lambda e: str(e.get("created_at") or "")):
        if isinstance(entry.get("amount"), bool):
            continue
        try:
            amount = int(entry.get("amount") or 0)
        except (TypeError, ValueError, OverflowError):
            continue
        if amount > 0:
            meta = entry.get("metadata")
            meta = meta if isinstance(meta, dict) else {}
            lots.append({
                "lot_id": entry.get("id"),
                "remaining": amount,
                "earned_at": entry.get("created_at"),
                "expires_at": meta.get("expires_at"),
                "purpose": entry.get("purpose"),
            })
        elif amount < 0:
            to_consume = -amount
            for lot in lots:
                if to_consume <= 0:
                    break
                take = min(lot["remaining"], to_consume)
                lot["remaining"] -= take
                to_consume -= take
    return [lot for lot in lots if lot["remaining"] > 0]


def expiring_summary(entries: list, cfg: dict,
                     now: Optional[datetime] = None) -> dict:
    """Coins expiring within the warning window + already-expired lots."""
    now = now or datetime.now(timezone.utc)
    cfg = cfg if isinstance(cfg, dict) else {}
    warn_days = _clamp_int(cfg.get("coins_expiry_warning_days"), 14, 0, 90)
    horizon = now + timedelta(days=warn_days)
    soon_amount, soon_earliest, expired = 0, None, []
    for lot in remaining_lots(entries):
        expires = parse_dt(lot.get("expires_at"))
        if expires is None:
            continue
        if expires <= now:
            expired.append(lot)
        elif expires <= horizon:
            soon_amount += lot["remaining"]
            if soon_earliest is None or expires < soon_earliest:
                soon_earliest = expires
    return {
        "expiring_soon_amount": soon_amount,
        "expiring_soon_earliest_at": (
            soon_earliest.isoformat() if soon_earliest else None),
        "warning_days": warn_days,
        "expired_lots": expired,
    }


# ------------------------------------------------------- monthly cap
# Positive ledger rows that are NOT earning: admin grants (ops) and
# refunds/reversals of a previous spend must not eat the earn cap.
NON_EARN_PURPOSES = {"admin_grant", "refund", "coins_refund",
                     "boost_refund", "listing_renew_refund",
                     # Meetup-stake refund returns the staker's own
                     # held coins; it is not earning and must not
                     # eat the monthly earn cap.
                     "meetup_stake_refund"}
NON_EARN_TYPES = {"grant", "refund"}


def is_earn_entry(entry: dict) -> bool:
    if not isinstance(entry, dict) \
            or isinstance(entry.get("amount"), bool):
        return False
    try:
        if int(entry.get("amount") or 0) <= 0:
            return False
    except (TypeError, ValueError, OverflowError):
        return False
    return (str(entry.get("purpose") or "") not in NON_EARN_PURPOSES
            and str(entry.get("type") or "") not in NON_EARN_TYPES)


def month_window(now: Optional[datetime] = None) -> tuple:
    """(month_key, start_iso, end_iso) for the UTC calendar month."""
    now = now or datetime.now(timezone.utc)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    end = (start.replace(year=start.year + 1, month=1)
           if start.month == 12 else start.replace(month=start.month + 1))
    return start.strftime("%Y-%m"), start.isoformat(), end.isoformat()


# ----------------------------------------------------- Slice B earn
def milestones_due(milestones: dict, count: int) -> list:
    """[(threshold, coins)] reached at ``count``, ascending."""
    due = []
    if not isinstance(milestones, dict):
        return due
    reached = _count(count)
    for key, coins in milestones.items():
        threshold, amount = _strict_int(key), _strict_int(coins)
        if threshold is None or amount is None:
            continue
        if threshold >= 1 and reached >= threshold and amount > 0:
            due.append((threshold, amount))
    return sorted(due)


def compute_level(*, verified: bool, approved_listings: int,
                  qualified_invites: int, rating_avg: float = 0,
                  rating_count: int = 0,
                  open_reports: int = 0) -> int:
    """Levels 1-4 (design section 5).

    L1 verified account (unverified also reports 1: it cannot spend
    at all, so the concurrent limit is moot). L2: 10 approved
    listings or 5 qualified invites. L3 trusted seller: 50 approved
    + proven good rating (>=3 ratings averaging >=4) + no open
    reports (no confirmed-report state exists; open is the strict
    reading). L4 ambassador: 25 qualified invites.
    """
    qualified_invites = _count(qualified_invites)
    approved_listings = _count(approved_listings)
    rating_count = _count(rating_count)
    open_reports = _count(open_reports) if not (
        isinstance(open_reports, (int, float))
        and not isinstance(open_reports, bool)
        and open_reports < 0) else 0
    try:
        rating_avg = float(rating_avg)
    except (TypeError, ValueError, OverflowError):
        rating_avg = 0.0
    if rating_avg != rating_avg or rating_avg in (
            float("inf"), float("-inf")):
        rating_avg = 0.0
    if qualified_invites >= 25:
        return 4
    if (approved_listings >= 50 and rating_count >= 3
            and rating_avg >= 4.0 and open_reports <= 0):
        return 3
    if approved_listings >= 10 or qualified_invites >= 5:
        return 2
    return 1


_TEXT_NORM = re.compile(r"[^0-9a-z\u0600-\u06FF]+")
_DIACRITICS = re.compile(r"[\u064B-\u0652\u0640]")


def _norm_text(value) -> str:
    text = _DIACRITICS.sub("", str(value or "").lower())
    return " ".join(_TEXT_NORM.sub(" ", text).split())


def _norm_media(url) -> str:
    """Image identity without CDN transforms/query/version noise."""
    raw = str(url or "").strip().lower()
    raw = raw.split("?")[0].split("#")[0]
    # Cloudinary: /upload/<transforms>/v<ver>/<public_id>.<ext>
    if "/upload/" in raw:
        tail = raw.split("/upload/", 1)[1]
        parts = [seg for seg in tail.split("/") if seg]
        while parts and not re.match(r"^v\d+$", parts[0]):
            parts = parts[1:]
        if parts:
            raw = "/".join(parts[1:])
    return re.sub(r"\.(jpg|jpeg|png|webp|gif|avif)$", "", raw)


def listing_fingerprint(listing: dict) -> str:
    """Duplicate fingerprint: normalized title+description+category
    +price+sorted image identities. Exact reposts (even with CDN
    transform/query changes or punctuation/diacritic edits) collide;
    a genuinely different listing does not."""
    listing = listing if isinstance(listing, dict) else {}
    raw_images = listing.get("images")
    # A bare string is one malformed value, not per-character images.
    images = sorted({_norm_media(u) for u in raw_images if u}) \
        if isinstance(raw_images, (list, tuple)) else []
    blob = "|".join([
        _norm_text(listing.get("title")),
        _norm_text(listing.get("description")),
        str(listing.get("category") or "").strip().lower(),
        str(listing.get("subcategory") or "").strip().lower(),
        str(listing.get("price") or ""),
        ",".join(images),
    ])
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def network_hash(ip) -> Optional[str]:
    """Hashed subnet identity (/24 IPv4, /64 IPv6) for group caps.
    Raw IPs are never stored on earn rows. Unknown/test peers yield
    None and group caps simply do not apply."""
    try:
        addr = ipaddress.ip_address(str(ip or "").strip())
    except ValueError:
        return None
    if addr.is_private or addr.is_loopback or addr.is_unspecified:
        # Still hash private subnets: in production the client IP is
        # the public peer; in tests/NAT it groups the household.
        pass
    prefix = 24 if addr.version == 4 else 64
    network = ipaddress.ip_network(f"{addr}/{prefix}", strict=False)
    return hashlib.sha256(
        f"net:{network.network_address}".encode()).hexdigest()[:32]


def device_hash(ip, user_agent) -> Optional[str]:
    """Hashed network+UA device-ish signal (no device id exists)."""
    net = network_hash(ip)
    if not net:
        return None
    ua = " ".join(str(user_agent or "").lower().split())[:200]
    return hashlib.sha256(f"dev:{net}:{ua}".encode()).hexdigest()[:32]
