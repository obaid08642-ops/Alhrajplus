"""Task B: admin fraud detection — suspicious-criteria scoring,
admin alerts queue, and a privacy-safeguarded trace view.

Privacy safeguards (enforced by the server wiring + here):
  * admin role + MFA via the existing require_admin dependency;
  * a written reason is required for every trace access and every
    access is audit-logged by the caller (fail-closed: no log, no
    data — see server wiring);
  * trace returns metadata only: listing summaries, chat *metadata*
    (counts, warning/block codes, timestamps, counterpart ids) —
    never message bodies, never phone/e-mail, never precise
    location; activity is aggregated counts, not a raw event dump;
  * bounded pages everywhere and no bulk-export endpoint exists.

Scoring is explainable: every point comes from a named criterion
with its observed value, so an admin (or an appeal) can see exactly
why a user is in the queue. Score never auto-bans anyone.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

# criterion -> (points at threshold, description ar/en)
CRITERIA = {
    "chat_block_attempts": (30, "محاولات إرسال روابط/أرقام/رموز محظورة في المحادثة",
                            "Blocked link/phone/OTP attempts in chat"),
    "chat_safety_warnings": (20, "تحذيرات احتيال على رسائل صادرة (رابط دفع/QR/عربون)",
                             "Scam warnings on sent messages"),
    "reports_against": (25, "بلاغات مستخدمين ضد الحساب أو إعلاناته",
                        "User reports against the account/listings"),
    "rejected_listings": (15, "إعلانات مرفوضة في المراجعة",
                          "Listings rejected in moderation"),
    "duplicate_listings": (10, "إعلانات مكررة/متشابهة بكثافة",
                           "Dense duplicate listings"),
    "new_account_burst": (15, "حساب جديد ينشر بكثافة فور إنشائه",
                          "New account posting in a burst"),
    "price_anomaly": (10, "أسعار أقل بكثير من السوق في إعلاناته",
                      "Prices far below market"),
    "unverified_high_volume": (10, "حجم نشر عالٍ دون توثيق هوية",
                                "High posting volume without identity verification"),
    "appeals_open": (5, "طلبات مراجعة حظر محادثة مفتوحة",
                     "Open chat-block appeals"),
    "linked_accounts": (20, "حسابات مرتبطة بإشارات مشتركة (هاتف/بريد/شبكة/بصمة إعلان)",
                        "Accounts linked by shared signals (phone/e-mail/network/listing fingerprint)"),
}

LEVELS = ((70, "critical"), (45, "high"), (25, "medium"), (1, "low"))


def _level(score: int) -> str:
    for floor, name in LEVELS:
        if score >= floor:
            return name
    return "none"


def score_signals(signals: dict) -> dict:
    """Pure scoring from observed counts. Caps each criterion so one
    noisy signal cannot dominate; returns explainable breakdown."""
    s = signals or {}

    def n(key):
        try:
            return max(0, int(s.get(key) or 0))
        except (TypeError, ValueError):
            return 0

    parts = []

    def add(code, points, value):
        if points > 0:
            parts.append({"code": code, "points": points, "value": value,
                          "label_ar": CRITERIA[code][1],
                          "label_en": CRITERIA[code][2]})

    add("chat_block_attempts", min(30, n("chat_block_attempts") * 10),
        n("chat_block_attempts"))
    add("chat_safety_warnings", min(20, n("chat_safety_warnings") * 5),
        n("chat_safety_warnings"))
    add("reports_against", min(25, n("reports_against") * 8),
        n("reports_against"))
    add("rejected_listings", min(15, n("rejected_listings") * 5),
        n("rejected_listings"))
    add("duplicate_listings", min(10, n("duplicate_listings") * 2),
        n("duplicate_listings"))
    if s.get("new_account_burst"):
        add("new_account_burst", 15, n("listings_first_day"))
    add("price_anomaly", min(10, n("price_anomaly_listings") * 5),
        n("price_anomaly_listings"))
    if s.get("unverified_high_volume"):
        add("unverified_high_volume", 10, n("active_listings"))
    add("appeals_open", min(5, n("appeals_open") * 5), n("appeals_open"))
    # Linkage depth (fraud_linkage): strongest linked-account score,
    # banded so one weak shared-network link cannot dominate.
    link_score = n("linked_account_score")
    add("linked_accounts",
        20 if link_score >= 70 else 15 if link_score >= 45
        else 10 if link_score >= 25 else 0, link_score)

    score = min(100, sum(p["points"] for p in parts))
    return {"score": score, "level": _level(score), "breakdown": parts}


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


async def collect_signals(db, user: dict, now=None) -> dict:
    """Observed counts for one user (metadata/counts only)."""
    now = now or datetime.now(timezone.utc)
    uid = user.get("id")
    since30 = (now - timedelta(days=30)).isoformat()
    block_attempts = await db.chat_block_events.count_documents(
        {"sender_id": uid, "ts": {"$gte": since30}})
    appeals_open = await db.chat_block_appeals.count_documents(
        {"user_id": uid, "status": "open"})
    warn_msgs = await db.messages.count_documents(
        {"sender_id": uid, "safety_warning_codes.0": {"$exists": True},
         "ts": {"$gte": since30}})
    reports = await db.reports.count_documents(
        {"$or": [{"target_id": uid, "target_type": "user"},
                 {"reported_user_id": uid}],
         "created_at": {"$gte": since30}}) \
        if hasattr(db, "reports") else 0
    rejected = await db.listings.count_documents(
        {"user_id": uid, "moderation": "rejected"})
    active = await db.listings.count_documents(
        {"user_id": uid, "status": "active"})
    # Duplicate titles (same normalised title >=3 times).
    dup = 0
    titles = {}
    async for row in db.listings.find(
            {"user_id": uid}, {"_id": 0, "title": 1}).limit(500):
        key = " ".join(str(row.get("title") or "").lower().split())
        if key:
            titles[key] = titles.get(key, 0) + 1
    dup = sum(c - 1 for c in titles.values() if c >= 3)
    # Price anomaly: listings already stamped by the price-position
    # engine as far below market, when that stamp exists.
    anomaly = await db.listings.count_documents(
        {"user_id": uid, "price_position.label": "far_below_market"})
    created = _parse_dt(user.get("created_at"))
    first_day = 0
    burst = False
    if created:
        first_day = await db.listings.count_documents(
            {"user_id": uid, "created_at": {
                "$gte": created.isoformat(),
                "$lte": (created + timedelta(days=1)).isoformat()}})
        burst = (now - created) <= timedelta(days=7) and first_day >= 10
    verified = bool(user.get("verified"))
    # Strongest OPEN human-review link case involving this account
    # (fraud_linkage.enqueue_reviews). Cheap indexed lookup; the
    # expensive linkage scan itself runs only on trace/links views.
    linked_score = 0
    async for row in db.fraud_link_reviews.find(
            {"status": "open",
             "$or": [{"user_id": uid}, {"linked_user_id": uid}]},
            {"_id": 0, "score": 1}).limit(50):
        linked_score = max(linked_score, int(row.get("score") or 0))
    return {
        "chat_block_attempts": block_attempts,
        "chat_safety_warnings": warn_msgs,
        "reports_against": reports,
        "rejected_listings": rejected,
        "duplicate_listings": dup,
        "new_account_burst": burst,
        "listings_first_day": first_day,
        "price_anomaly_listings": anomaly,
        "active_listings": active,
        "unverified_high_volume": (not verified and active >= 20),
        "appeals_open": appeals_open,
        "linked_account_score": linked_score,
    }


async def alerts_queue(db, *, country_code=None, min_score=25,
                       limit=50, now=None) -> dict:
    """Candidate users from cheap indexed signals, scored, sorted.
    Bounded scan (<=500 candidates); no export shape."""
    limit = max(1, min(int(limit or 50), 100))
    since30 = ((now or datetime.now(timezone.utc))
               - timedelta(days=30)).isoformat()
    candidate_ids = set()
    async for row in db.chat_block_events.find(
            {"ts": {"$gte": since30}}, {"_id": 0, "sender_id": 1}
    ).limit(500):
        if row.get("sender_id"):
            candidate_ids.add(row["sender_id"])
    async for row in db.messages.find(
            {"safety_warning_codes.0": {"$exists": True},
             "ts": {"$gte": since30}}, {"_id": 0, "sender_id": 1}
    ).limit(500):
        if row.get("sender_id"):
            candidate_ids.add(row["sender_id"])
    async for row in db.chat_block_appeals.find(
            {"status": "open"}, {"_id": 0, "user_id": 1}).limit(200):
        if row.get("user_id"):
            candidate_ids.add(row["user_id"])
    if hasattr(db, "reports"):
        async for row in db.reports.find(
                {"target_type": "user",
                 "created_at": {"$gte": since30}},
                {"_id": 0, "target_id": 1}).limit(500):
            if row.get("target_id"):
                candidate_ids.add(row["target_id"])

    async for row in db.fraud_link_reviews.find(
            {"status": "open"},
            {"_id": 0, "user_id": 1, "linked_user_id": 1}).limit(500):
        for key in ("user_id", "linked_user_id"):
            if row.get(key):
                candidate_ids.add(row[key])
    query = {"id": {"$in": sorted(candidate_ids)[:500]},
             "role": {"$ne": "admin"}}
    if country_code:
        query["country_code"] = str(country_code).upper()
    items = []
    async for user in db.users.find(query, {
            "_id": 0, "id": 1, "name": 1, "country_code": 1,
            "created_at": 1, "verified": 1, "banned": 1}).limit(500):
        signals = await collect_signals(db, user, now=now)
        scored = score_signals(signals)
        if scored["score"] >= max(1, int(min_score or 25)):
            items.append({
                "user_id": user["id"], "name": user.get("name"),
                "country_code": user.get("country_code"),
                "account_created_at": user.get("created_at"),
                "verified": bool(user.get("verified")),
                "banned": bool(user.get("banned")),
                **scored})
    items.sort(key=lambda x: -x["score"])
    return {"items": items[:limit], "total": len(items),
            "min_score": int(min_score or 25),
            "country_code": (str(country_code).upper()
                             if country_code else None)}


async def trace_user(db, user_id: str, *, now=None) -> dict | None:
    """Metadata-only trace for ONE user. Caller must have required a
    reason and audit-logged the access before returning this."""
    user = await db.users.find_one(
        {"id": user_id},
        {"_id": 0, "id": 1, "name": 1, "country_code": 1,
         "created_at": 1, "verified": 1, "banned": 1, "last_seen": 1})
    if not user:
        return None
    listings = await db.listings.find(
        {"user_id": user_id},
        {"_id": 0, "id": 1, "title": 1, "price": 1, "currency": 1,
         "status": 1, "moderation": 1, "country_code": 1,
         "created_at": 1}).sort("created_at", -1).limit(50).to_list(50)
    # Chat metadata only — explicitly no text/image/voice/location.
    chat_meta = await db.messages.find(
        {"$or": [{"sender_id": user_id}, {"receiver_id": user_id}]},
        {"_id": 0, "id": 1, "convo_id": 1, "sender_id": 1,
         "receiver_id": 1, "listing_id": 1, "country_code": 1,
         "safety_warning_codes": 1, "ts": 1, "read": 1}
    ).sort("ts", -1).limit(50).to_list(50)
    block_events = await db.chat_block_events.find(
        {"sender_id": user_id},
        {"_id": 0, "codes": 1, "country_code": 1, "ts": 1,
         "receiver_id": 1}).sort("ts", -1).limit(50).to_list(50)
    appeals = await db.chat_block_appeals.find(
        {"user_id": user_id},
        {"_id": 0, "id": 1, "codes": 1, "status": 1, "created_at": 1,
         "note": 1}).sort("created_at", -1).limit(20).to_list(20)
    signals = await collect_signals(db, user, now=now)
    # Account-linkage depth: shared-signal accounts + deep listing
    # similarity, hashes only, human review only (fraud_linkage).
    import fraud_linkage as _linkage
    linkage = await _linkage.link_accounts(db, user_id)
    if linkage and linkage["items"]:
        signals["linked_account_score"] = max(
            signals.get("linked_account_score") or 0,
            linkage["items"][0]["score"])
    activity = {
        "listings_total": await db.listings.count_documents(
            {"user_id": user_id}),
        "messages_sent": await db.messages.count_documents(
            {"sender_id": user_id}),
        "messages_received": await db.messages.count_documents(
            {"receiver_id": user_id}),
        "conversations": len({m.get("convo_id") for m in chat_meta}),
        "reports_against": signals["reports_against"],
        "last_seen": user.get("last_seen"),
    }
    return {"user": user, "score": score_signals(signals),
            "signals": {k: v for k, v in signals.items()},
            "listings": listings, "chat_metadata": chat_meta,
            "block_events": block_events, "appeals": appeals,
            "activity": activity,
            "linked_accounts": linkage,
            "privacy": "metadata_only_no_message_bodies_no_contact_details"}
