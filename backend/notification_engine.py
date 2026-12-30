"""Task B: notification policy + the missing periodic sweeps.

Verified existing (kept, not rebuilt): event notifications for
messages / incoming calls / comments / listing approved (ad
accepted), abandoned-draft + abandoned-search follow-ups, viewed-ad
follow-up, inactive re-engagement, admin broadcast (all/segments)
+ scheduled broadcasts, and the daily seller digest *email*.

Built here:
  * one marketing gate — opt-out (notification_prefs.broadcasts /
    notifications_enabled) suppresses in-app AND push (previously
    only push was filtered), plus frequency caps (2/day, 5/week)
    across all marketing types;
  * publish prompt sweep (never published / long-dormant sellers);
  * periodic in-app digest sweep (daily, only when something
    actually happened in the user's own market in 24h);
  * broadcast audience opt-out filter (all/segment/person);
  * priority lanes (POST90 audit 2أ-6) — critical / normal / bulk,
    the same lane names as the job queue. Before this every push
    left at Expo priority "high" with a fixed 24h web TTL, so a
    re-engagement nudge competed with an incoming call for the
    provider's high-priority quota. A lane now decides delivery
    priority, web urgency, TTL and collapse behaviour, and is
    stamped on the notification row + payload. Quota separation:
    only the bulk lane's marketing subset is frequency-capped
    (the gate below); critical/normal event notices are never
    counted against it, and a deliberate admin broadcast rides
    bulk *delivery* without the marketing cap (its audience is
    already opt-out filtered). The Android channel stays the
    owner's single MAX-importance "default" channel in every
    lane — lanes order delivery, they never silence a notice.

Country isolation: every sweep stamps the recipient's own market
and counts only that market's listings/activity.
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone

MARKETING_TYPES = frozenset({
    "abandoned_draft", "abandoned_search", "viewed_no_action",
    "viewed_bought_found", "reengage", "publish_prompt",
    "periodic_digest",
})
MAX_MARKETING_PER_DAY = 2
MAX_MARKETING_PER_WEEK = 5
REENGAGE_COOLDOWN_DAYS = 30
PUBLISH_PROMPT_COOLDOWN_DAYS = 14

# ------------------------------------------------------ priority lanes
LANES = ("critical", "normal", "bulk")

# Time-sensitive or trust/safety outcomes the user must see now.
CRITICAL_TYPES = frozenset({
    "incoming_call", "new_message",
    "auction_outbid", "auction_buy_now", "auction_won",
    "auction_ended", "auction_bid", "viewing",
    "kyc_rejected", "kyc_revoked",
    "listing_rejected", "moderation_flagged",
    "ai_moderation_flagged", "listing_appeal_decided",
    "report_status_update",
})
# Promotional nudges + operator fan-out: deliver, but never ahead
# of chat/alerts and never at high-priority provider quota.
BULK_TYPES = MARKETING_TYPES | {"admin_broadcast", "admin_scheduled"}

# expo_priority: Expo/FCM delivery priority. web_urgency: RFC 8030
# Urgency header. ttl_seconds: how long the push service may hold
# an undelivered message — a stale call/nudge is worse than none.
LANE_POLICY = {
    "critical": {"expo_priority": "high", "web_urgency": "high",
                 "ttl_seconds": 3600},
    "normal": {"expo_priority": "normal", "web_urgency": "normal",
               "ttl_seconds": 86400},
    "bulk": {"expo_priority": "normal", "web_urgency": "normal",
             "ttl_seconds": 43200},
}

# Types where a newer notice about the same entity replaces the
# older undelivered one (web-push Topic; carried in the payload
# for clients). Distinct events (offers, questions) never collapse.
COLLAPSIBLE_TYPES = frozenset({
    "new_message", "incoming_call", "price_drop",
    "price_drop_schedule", "price_alert", "abandoned_draft",
    "abandoned_search", "periodic_digest", "saved_search_match",
    "category_new", "listing_stale_price", "listing_expiring",
})
_COLLAPSE_ID_KEYS = ("conversation_id", "convo_id", "draft_id",
                     "listing_id", "entity_id", "search_id")


def classify_lane(ntype: str, explicit: str = None) -> str:
    """Lane for a notification type; a valid explicit lane wins.
    Unknown types are normal — never silently bulk (a new event
    notice must not be deprioritised) and never critical."""
    if explicit:
        lane = str(explicit).strip().lower()
        if lane not in LANES:
            raise ValueError(
                f"unknown notification lane {explicit!r}; "
                f"expected one of {LANES}")
        return lane
    ntype = str(ntype or "").strip()
    if ntype in CRITICAL_TYPES:
        return "critical"
    if ntype in BULK_TYPES:
        return "bulk"
    return "normal"


def lane_policy(lane: str) -> dict:
    return LANE_POLICY[classify_lane("", explicit=lane)]


def collapse_key(ntype: str, data: dict = None):
    """Stable ≤32-char collapse/topic key, or None. Hashed so raw
    entity ids never ride in a push header."""
    if str(ntype or "") not in COLLAPSIBLE_TYPES:
        return None
    if not isinstance(data, dict):
        return None
    entity = next((str(data[k]) for k in _COLLAPSE_ID_KEYS
                   if data.get(k)), "")
    if not entity:
        return None
    digest = hashlib.sha256(
        f"{ntype}:{entity}".encode()).hexdigest()
    return digest[:32]


def _parse_dt(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(
            tzinfo=timezone.utc)
    if isinstance(value, str) and value.strip():
        try:
            dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return None


def opted_out(user: dict) -> bool:
    # Malformed legacy/imported rows must never crash the gate or
    # the whole broadcast audience filter. A non-dict user or a
    # present-but-unreadable prefs value cannot prove consent, so
    # marketing/broadcast fails closed (opted out); a missing
    # prefs value keeps the old default (not opted out).
    if not isinstance(user, dict) or not user or user.get("banned"):
        return True
    if user.get("notifications_enabled") is False:
        return True
    prefs = user.get("notification_prefs")
    if prefs is None:
        return False
    if not isinstance(prefs, dict):
        return True
    return prefs.get("broadcasts") is False


async def marketing_gate(db, user_id: str, ntype: str, now=None) -> str:
    """'' to send, else the suppression reason. Only the bulk
    lane's marketing subset is capped/opted-out here: critical
    and normal event notices (messages, calls, comments, ad
    accepted, moderation…) always pass and never consume bulk
    quota; admin broadcasts ride bulk delivery uncapped."""
    if ntype not in MARKETING_TYPES:
        return ""
    now = now or datetime.now(timezone.utc)
    user = await db.users.find_one(
        {"id": user_id},
        {"_id": 0, "id": 1, "banned": 1, "notifications_enabled": 1,
         "notification_prefs": 1})
    if not user:
        return "no_user"
    if opted_out(user):
        return "opted_out"
    day = await db.notifications.count_documents({
        "user_id": user_id, "type": {"$in": sorted(MARKETING_TYPES)},
        "ts": {"$gte": (now - timedelta(days=1)).isoformat()}})
    if day >= MAX_MARKETING_PER_DAY:
        return "daily_cap"
    week = await db.notifications.count_documents({
        "user_id": user_id, "type": {"$in": sorted(MARKETING_TYPES)},
        "ts": {"$gte": (now - timedelta(days=7)).isoformat()}})
    if week >= MAX_MARKETING_PER_WEEK:
        return "weekly_cap"
    return ""


async def filter_opted_out(db, user_ids) -> tuple[list, int]:
    """Broadcast audience minus opted-out/banned. Returns
    (kept_ids, skipped_count)."""
    seen = set()
    ids = []
    for u in user_ids or []:
        if not u:
            continue
        try:
            if u in seen:
                continue
            seen.add(u)
        except TypeError:
            continue  # unhashable malformed id: skip, never crash
        ids.append(u)
    if not ids:
        return [], 0
    rows = await db.users.find(
        {"id": {"$in": ids}},
        {"_id": 0, "id": 1, "banned": 1,
         "notifications_enabled": 1, "notification_prefs": 1}
    ).to_list(length=len(ids))
    by_id = {r["id"]: r for r in rows
             if isinstance(r, dict) and r.get("id")}
    kept = [uid for uid in ids
            if uid in by_id and not opted_out(by_id[uid])]
    return kept, len(ids) - len(kept)


async def process_publish_prompts(db, send, now=None, limit=50) -> int:
    """Prompt users who never published (account >=3 days) or whose
    last listing is >=60 days old. 14-day dedupe bucket + the
    marketing gate cap frequency; own-market stamp only."""
    now = now or datetime.now(timezone.utc)
    bucket = int(now.timestamp()) // (
        PUBLISH_PROMPT_COOLDOWN_DAYS * 86400)
    sent = 0
    cursor = db.users.find(
        {"banned": {"$ne": True}, "role": {"$ne": "admin"},
         "created_at": {"$lte": (now - timedelta(days=3)).isoformat()}},
        {"_id": 0, "id": 1, "country_code": 1}).limit(2000)
    async for user in cursor:
        if sent >= limit:
            break
        uid, cc = user.get("id"), str(
            user.get("country_code") or "").upper()
        if not uid or len(cc) != 2:
            continue
        latest = await db.listings.find_one(
            {"user_id": uid}, {"_id": 0, "created_at": 1},
            sort=[("created_at", -1)])
        last_dt = _parse_dt((latest or {}).get("created_at"))
        if last_dt and (now - last_dt) < timedelta(days=60):
            continue
        if await db.notifications.find_one(
                {"user_id": uid,
                 "dedupe_key": f"publish_prompt:{uid}:{bucket}"},
                {"_id": 0, "id": 1}):
            continue  # already prompted this cooldown bucket
        result = await send(
            uid, ntype="publish_prompt", url="/post",
            template="publish_prompt",
            extra_data={"deep_link": "post", "country_code": cc,
                        "dedupe_key": f"publish_prompt:{uid}:{bucket}"},
            pref_key="broadcasts")
        if result not in (False, "muted", "vacation_paused",
                          "opted_out", "daily_cap", "weekly_cap",
                          "no_user"):
            sent += 1
    return sent


async def process_periodic_digest(db, send, now=None, limit=100) -> int:
    """Daily in-app digest for sellers with activity in the last
    24h in their OWN market (new favourites / offers / unread
    messages on own-market listings). Silent when nothing happened;
    the e-mail digest remains the detailed channel."""
    now = now or datetime.now(timezone.utc)
    since = (now - timedelta(hours=24)).isoformat()
    day = now.date().isoformat()
    sent = 0
    seller_ids = await db.listings.distinct(
        "user_id", {"status": "active"})
    for uid in (seller_ids or [])[:2000]:
        if sent >= limit or not uid:
            break
        user = await db.users.find_one(
            {"id": uid, "banned": {"$ne": True}},
            {"_id": 0, "country_code": 1})
        cc = str((user or {}).get("country_code") or "").upper()
        if not user or len(cc) != 2:
            continue
        listing_ids = [r["id"] async for r in db.listings.find(
            {"user_id": uid, "status": "active", "country_code": cc},
            {"_id": 0, "id": 1}).limit(500) if r.get("id")]
        if not listing_ids:
            continue
        favs = await db.favorites.count_documents(
            {"listing_id": {"$in": listing_ids},
             "created_at": {"$gte": since}})
        offers = await db.listing_offers.count_documents(
            {"seller_id": uid, "country_code": cc,
             "listing_id": {"$in": listing_ids},
             "created_at": {"$gte": since}}) \
            if hasattr(db, "listing_offers") else 0
        unread = await db.messages.count_documents(
            {"receiver_id": uid, "read": False,
             "country_code": cc, "ts": {"$gte": since}})
        if not (favs or offers or unread):
            continue
        if await db.notifications.find_one(
                {"user_id": uid,
                 "dedupe_key": f"periodic_digest:{uid}:{day}"},
                {"_id": 0, "id": 1}):
            continue  # today's digest already sent
        result = await send(
            uid, ntype="periodic_digest", url="/my-listings",
            template="periodic_digest",
            params={"favorites": favs, "offers": offers,
                    "messages": unread},
            extra_data={"deep_link": "my-listings",
                        "country_code": cc,
                        "dedupe_key": f"periodic_digest:{uid}:{day}"},
            pref_key="broadcasts")
        if result not in (False, "muted", "vacation_paused",
                          "opted_out", "daily_cap", "weekly_cap",
                          "no_user"):
            sent += 1
    return sent
