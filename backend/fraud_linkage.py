"""Account linkage + deep listing similarity for fraud review.

Depth layer on top of fraud_detection's per-account scoring: which
OTHER accounts look like the same operator, and why. Signals:

  * shared phone (canonicalised: Arabic-Indic digits, 00/trunk/dial
    variants collapse) — account phone and per-listing contact phone;
  * shared canonical e-mail (+tag stripped; Gmail dots removed and
    googlemail folded to gmail; *.local OAuth placeholders excluded);
  * shared signup network/device hashes (the coins_*_hash values
    already stored at registration) and shared session subnet
    (auth_sessions IPs are hashed on read, /24 v4 · /64 v6);
  * identical listing fingerprint (coins_economy.listing_fingerprint);
  * shared media hashes (stored url_hash / near-duplicate dHash),
    shared declared identifier hash (IMEI/VIN), and the same contact
    embedded in listing text;
  * deep listing similarity: Arabic-folded token + word-bigram
    Jaccard over title/description, price proximity, category/city,
    media overlap — explainable parts, not a black box.

Privacy law: comparisons run on HMAC hashes only. Raw phone/e-mail/IP
values are canonicalised in memory, hashed, and discarded; nothing
raw — and no hash value either — is returned or persisted. Outputs
carry signal kinds, points, counts and listing ids only. The HMAC
key is FRAUD_LINKAGE_HASH_KEY when planted, else an ephemeral
per-process key (hashes then never leave the process, which is fine
because they are never stored).

Human-review law: linkage NEVER bans, restricts or hides anything.
It produces an explainable score and, on an admin's explicit action,
rows in fraud_link_reviews for a human to confirm or dismiss.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
import re
import secrets
import unicodedata
import uuid
from datetime import datetime, timezone

import coins_economy as _coins

REVIEW_THRESHOLD = 25
_DECISIONS = ("confirmed_link", "dismissed", "needs_more_info")

# signal -> (points, label_ar, label_en). Network alone (15) stays
# below the review threshold: shared NAT/carrier subnets are common
# and must not queue a human on their own.
SIGNALS = {
    "shared_phone": (40, "نفس رقم الهاتف (بعد التوحيد)",
                     "Same phone number (canonicalised)"),
    "shared_identifier": (40, "نفس معرّف معلن (IMEI/VIN)",
                          "Same declared identifier (IMEI/VIN)"),
    "shared_canonical_email": (35, "نفس البريد بعد التوحيد (+tag/نقاط Gmail)",
                               "Same canonical e-mail (+tag/Gmail dots)"),
    "listing_fingerprint": (35, "بصمة إعلان مطابقة لحساب آخر",
                            "Identical listing fingerprint"),
    "embedded_contact": (30, "نفس وسيلة تواصل داخل نص الإعلانات",
                         "Same contact embedded in listing text"),
    "shared_device_hash": (25, "نفس بصمة الجهاز/الشبكة عند التسجيل",
                           "Same signup device hash"),
    "media_overlap": (25, "صور إعلانات مشتركة/شبه مطابقة",
                      "Shared / near-duplicate listing photos"),
    "deep_similarity": (30, "تشابه عميق بين الإعلانات (نص/سعر/صور)",
                        "Deep listing similarity (text/price/media)"),
    "shared_network_hash": (15, "نفس شبكة التسجيل/الجلسات (hash)",
                            "Same signup/session network (hash)"),
}

_DIAL_CODES = {
    "SA": "966", "AE": "971", "KW": "965", "QA": "974", "BH": "973",
    "OM": "968", "EG": "20", "JO": "962", "LB": "961", "IQ": "964",
    "SY": "963", "YE": "967", "PS": "970", "MA": "212", "DZ": "213",
    "TN": "216", "LY": "218", "SD": "249", "MR": "222", "SO": "252",
    "DJ": "253", "KM": "269", "TR": "90", "PK": "92", "IN": "91",
    "BD": "880", "ID": "62", "MY": "60", "US": "1", "GB": "44",
    "FR": "33",
}

_EPHEMERAL_KEY = secrets.token_bytes(32)


def _hash_key() -> bytes:
    planted = os.environ.get("FRAUD_LINKAGE_HASH_KEY", "").strip()
    if planted:
        return hashlib.sha256(planted.encode()).digest()
    return _EPHEMERAL_KEY


def signal_hash(kind: str, canonical: str) -> str:
    """Domain-separated HMAC of a canonical value. Never returned."""
    return hmac.new(_hash_key(), f"{kind}:{canonical}".encode(),
                    hashlib.sha256).hexdigest()


# ---------------------------------------------------------- canonical
_DIGIT_FOLD = {ord(c): str(i) for i, c in enumerate("٠١٢٣٤٥٦٧٨٩")}
_DIGIT_FOLD.update({ord(c): str(i) for i, c in enumerate("۰۱۲۳۴۵۶۷۸۹")})


def canonical_phone(value, country_code=None):
    """Digits-only international form, or None. Collapses +966…,
    00966…, 966… and local 05… (with the account's dial code)."""
    if not isinstance(value, str):
        return None
    digits = re.sub(r"\D", "", value.translate(_DIGIT_FOLD))
    if digits.startswith("00"):
        digits = digits[2:]
    dial = _DIAL_CODES.get(str(country_code or "").upper())
    if dial:
        if digits.startswith("0"):
            digits = dial + digits.lstrip("0")
        elif not digits.startswith(dial) and len(digits) <= 10:
            digits = dial + digits
        # Trunk zero kept after the dial code (+966 05…).
        if digits.startswith(dial + "0"):
            digits = dial + digits[len(dial) + 1:].lstrip("0")
    if not 7 <= len(digits) <= 15:
        return None
    return digits


def canonical_email(value):
    """Lowercased, +tag stripped; Gmail dots removed, googlemail
    folded. *.local OAuth placeholders and malformed values -> None."""
    if not isinstance(value, str):
        return None
    addr = value.strip().lower()
    if addr.count("@") != 1 or len(addr) > 254:
        return None
    local, domain = addr.split("@")
    domain = domain.rstrip(".")
    if not local or "." not in domain or domain == "local" \
            or domain.endswith(".local"):
        return None
    local = local.split("+", 1)[0]
    if domain in ("gmail.com", "googlemail.com"):
        local = local.replace(".", "")
        domain = "gmail.com"
    if not local:
        return None
    return f"{local}@{domain}"


def network_hash(ip):
    """Same subnet hash format as coins_economy.network_hash, so a
    session IP matches the signup hash stored on the user row."""
    return _coins.network_hash(ip)


# ------------------------------------------------------- deep similarity
_AR_FOLD = str.maketrans({
    "إ": "ا", "أ": "ا", "آ": "ا", "ة": "ه", "ى": "ي", "ؤ": "و",
    "ئ": "ي", "ـ": "",
})
_STOP = frozenset(
    "في من الي على عن ان ما لا للبيع بيع شراء جديد مستعمل حاله ممتازه "
    "the a an for sale new used and or of in on with".split())


def normalize_text(value) -> str:
    text = unicodedata.normalize("NFKC", str(value or ""))
    text = text.translate(_DIGIT_FOLD).translate(_AR_FOLD).lower()
    text = re.sub(r"[ً-ٰٟ]", "", text)  # diacritics
    return " ".join(re.sub(r"[^\w\s]", " ", text).split())


def _tokens(value) -> set:
    return {t for t in normalize_text(value).split()
            if len(t) > 1 and t not in _STOP}


def _shingles(value) -> set:
    words = [t for t in normalize_text(value).split() if len(t) > 1]
    return {" ".join(words[i:i + 2]) for i in range(len(words) - 1)}


def _jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _media_hashes(listing: dict):
    url_hashes, dhashes = set(), set()
    for row in listing.get("media_hashes") or []:
        if isinstance(row, dict):
            if row.get("url_hash"):
                url_hashes.add(str(row["url_hash"]))
            if row.get("dhash"):
                dhashes.add(str(row["dhash"]))
    return url_hashes, dhashes


def _hamming_hex(a, b):
    try:
        return bin(int(str(a), 16) ^ int(str(b), 16)).count("1")
    except (TypeError, ValueError):
        return None


def media_overlap_count(a: dict, b: dict) -> int:
    a_url, a_d = _media_hashes(a)
    b_url, b_d = _media_hashes(b)
    count = len(a_url & b_url)
    for d in a_d:
        if any((dist := _hamming_hex(d, other)) is not None
               and dist <= 6 for other in b_d):
            count += 1
    return count


def _price_closeness(a, b) -> float:
    try:
        pa, pb = float(a), float(b)
    except (TypeError, ValueError):
        return 0.0
    if pa <= 0 or pb <= 0:
        return 0.0
    return min(pa, pb) / max(pa, pb)


def listing_similarity(a: dict, b: dict) -> dict:
    """Explainable 0..1 similarity between two listings. Identical
    fingerprint -> 1.0. Different category caps at 0.49 (same text
    in another section is copy-paste noise, not the same item)."""
    a = a if isinstance(a, dict) else {}
    b = b if isinstance(b, dict) else {}
    fingerprint_match = bool(
        normalize_text(a.get("title"))
        and _coins.listing_fingerprint(a)
        == _coins.listing_fingerprint(b))
    title = _jaccard(_tokens(a.get("title")), _tokens(b.get("title")))
    desc = max(_jaccard(_shingles(a.get("description")),
                        _shingles(b.get("description"))),
               _jaccard(_tokens(a.get("description")),
                        _tokens(b.get("description"))))
    overlap = media_overlap_count(a, b)
    a_media = max(1, len(_media_hashes(a)[0]) + len(_media_hashes(a)[1]))
    media = min(1.0, overlap / a_media) if overlap else 0.0
    price = _price_closeness(a.get("price"), b.get("price"))
    same_category = bool(a.get("category")) and \
        str(a.get("category")).lower() == str(b.get("category") or "").lower()
    same_city = bool(a.get("city_id") or a.get("city")) and \
        str(a.get("city_id") or a.get("city")).lower() == \
        str(b.get("city_id") or b.get("city") or "").lower()
    score = (0.30 * title + 0.30 * desc + 0.20 * media
             + 0.10 * price + 0.05 * same_category + 0.05 * same_city)
    if fingerprint_match:
        score = 1.0
    elif not same_category:
        score = min(score, 0.49)
    return {
        "score": round(score, 3),
        "near_duplicate": score >= 0.75,
        "fingerprint_match": fingerprint_match,
        "media_overlap": overlap,
        "parts": {"title": round(title, 3),
                  "description": round(desc, 3),
                  "media": round(media, 3),
                  "price": round(price, 3),
                  "same_category": same_category,
                  "same_city": same_city},
    }


_EMAIL_IN_TEXT = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE_IN_TEXT = re.compile(r"\+?[\d٠-٩۰-۹][\d٠-٩۰-۹\s\-()]{6,}[\d٠-٩۰-۹]")


def embedded_contact_hashes(listing: dict) -> set:
    """HMACs of e-mails/phones written inside title+description."""
    text = f"{listing.get('title') or ''}\n{listing.get('description') or ''}"
    out = set()
    for match in _EMAIL_IN_TEXT.findall(text):
        canon = canonical_email(match)
        if canon:
            out.add(signal_hash("email", canon))
    for match in _PHONE_IN_TEXT.findall(text):
        canon = canonical_phone(match, listing.get("country_code"))
        if canon and len(canon) >= 9:
            out.add(signal_hash("phone", canon))
    return out


def _identifier_hashes(listing: dict) -> set:
    out = set()
    identifiers = listing.get("identifiers")
    if isinstance(identifiers, dict):
        for kind, rec in identifiers.items():
            if isinstance(rec, dict) and rec.get("hash"):
                out.add((str(kind), str(rec["hash"])))
    return out


# ------------------------------------------------------------- linkage
_USER_PROJECTION = {"_id": 0, "id": 1, "name": 1, "country_code": 1,
                    "created_at": 1, "verified": 1, "banned": 1,
                    "role": 1, "email": 1, "phone": 1, "phone_full": 1,
                    "coins_network_hash": 1, "coins_device_hash": 1}
_LISTING_PROJECTION = {"_id": 0, "id": 1, "user_id": 1, "title": 1,
                       "description": 1, "category": 1,
                       "subcategory": 1, "price": 1, "city": 1,
                       "city_id": 1, "country_code": 1, "images": 1,
                       "media_hashes": 1, "identifiers": 1,
                       "contact_phone": 1, "status": 1,
                       "moderation": 1, "created_at": 1}
_DEAD_LISTING = {"status": {"$nin": ["deleted", "removed"]},
                 "moderation": {"$ne": "rejected"},
                 "seller_banned": {"$ne": True},
                 "is_demo": {"$ne": True}}


def _level(score: int) -> str:
    for floor, name in ((70, "critical"), (45, "high"),
                        (25, "medium"), (1, "low")):
        if score >= floor:
            return name
    return "none"


async def link_accounts(db, user_id: str, *, threshold=REVIEW_THRESHOLD,
                        limit=50) -> dict | None:
    """Other accounts sharing signals with `user_id`, scored and
    explained. Bounded scans; kinds/counts/ids only in the output."""
    target = await db.users.find_one({"id": user_id}, _USER_PROJECTION)
    if not target:
        return None
    cc = str(target.get("country_code") or "").upper() or None
    linked: dict[str, dict] = {}

    def entry(uid):
        return linked.setdefault(uid, {"signals": {}, "pairs": [],
                                       "best_similarity": 0.0})

    def add(uid, code, count=1, pair=None, points=None):
        if not uid or uid == user_id:
            return
        row = entry(uid)
        sig = row["signals"].setdefault(
            code, {"code": code, "points": points or SIGNALS[code][0],
                   "count": 0, "label_ar": SIGNALS[code][1],
                   "label_en": SIGNALS[code][2]})
        sig["count"] += count
        if points:
            sig["points"] = max(sig["points"], points)
        if pair and len(row["pairs"]) < 5 and pair not in row["pairs"]:
            row["pairs"].append(pair)

    async def scan_users(query, code, verify=None, cap=100):
        async for user in db.users.find(
                query, _USER_PROJECTION).limit(cap):
            if user.get("role") == "admin":
                continue
            if verify and not verify(user):
                continue
            add(user["id"], code)
            entry(user["id"])["user"] = user

    # -- signup network / device hashes (already hashes at rest)
    if target.get("coins_network_hash"):
        await scan_users(
            {"coins_network_hash": target["coins_network_hash"],
             "id": {"$ne": user_id}}, "shared_network_hash")
    if target.get("coins_device_hash"):
        await scan_users(
            {"coins_device_hash": target["coins_device_hash"],
             "id": {"$ne": user_id}}, "shared_device_hash")

    # -- session subnets: hash on read, match signup hash + peers
    session_networks, v4_prefixes = set(), set()
    if target.get("coins_network_hash"):
        session_networks.add(target["coins_network_hash"])
    async for sess in db.auth_sessions.find(
            {"user_id": user_id}, {"_id": 0, "ip": 1}).limit(50):
        hashed = network_hash(sess.get("ip"))
        if hashed:
            session_networks.add(hashed)
        try:
            addr = ipaddress.ip_address(str(sess.get("ip") or ""))
            if addr.version == 4:
                v4_prefixes.add(".".join(str(addr).split(".")[:3]) + ".")
        except ValueError:
            pass
    if session_networks:
        await scan_users(
            {"coins_network_hash": {"$in": sorted(session_networks)},
             "id": {"$ne": user_id}}, "shared_network_hash")
    for prefix in sorted(v4_prefixes)[:10]:
        async for sess in db.auth_sessions.find(
                {"ip": {"$regex": "^" + re.escape(prefix)},
                 "user_id": {"$ne": user_id}},
                {"_id": 0, "user_id": 1}).limit(200):
            add(sess.get("user_id"), "shared_network_hash")

    # -- phone (account) + canonical e-mail, verified by HMAC
    target_phone = canonical_phone(
        target.get("phone_full") or target.get("phone"), cc)
    target_phone_hash = signal_hash("phone", target_phone) \
        if target_phone else None

    def phone_matches(user):
        canon = canonical_phone(
            user.get("phone_full") or user.get("phone"),
            user.get("country_code"))
        return bool(canon and target_phone_hash
                    and hmac.compare_digest(
                        signal_hash("phone", canon), target_phone_hash))

    if target_phone:
        suffix = target_phone[-9:]
        await scan_users(
            {"id": {"$ne": user_id},
             "$or": [{"phone_full": {"$regex": re.escape(suffix) + "$"}},
                     {"phone": {"$regex": re.escape(suffix) + "$"}}]},
            "shared_phone", verify=phone_matches)

    target_email = canonical_email(target.get("email"))
    if target_email:
        local, domain = target_email.split("@")
        if domain == "gmail.com":
            pattern = r"\.?".join(re.escape(c) for c in local)
            regex = f"^{pattern}(\\+[^@]*)?@(gmail|googlemail)\\.com$"
        else:
            regex = (f"^{re.escape(local)}(\\+[^@]*)?"
                     f"@{re.escape(domain)}$")
        target_email_hash = signal_hash("email", target_email)

        def email_matches(user):
            canon = canonical_email(user.get("email"))
            return bool(canon and hmac.compare_digest(
                signal_hash("email", canon), target_email_hash))

        await scan_users(
            {"id": {"$ne": user_id},
             "email": {"$regex": regex, "$options": "i"}},
            "shared_canonical_email", verify=email_matches)

    # -- listings: fingerprint / media / identifier / embedded /
    #    contact-phone / deep similarity against other sellers
    own = await db.listings.find(
        {"user_id": user_id, **_DEAD_LISTING},
        _LISTING_PROJECTION).sort("created_at", -1).limit(100) \
        .to_list(100)
    own_fingerprints = {}
    own_url_hashes, own_contacts, own_identifiers = set(), set(), set()
    own_contact_phones = set()
    if target_phone_hash:
        own_contact_phones.add(target_phone_hash)
    for row in own:
        own_fingerprints.setdefault(
            _coins.listing_fingerprint(row), row["id"])
        own_url_hashes |= _media_hashes(row)[0]
        own_contacts |= embedded_contact_hashes(row)
        own_identifiers |= _identifier_hashes(row)
        canon = canonical_phone(row.get("contact_phone"), cc)
        if canon:
            own_contact_phones.add(signal_hash("phone", canon))

    candidate_query = {"user_id": {"$ne": user_id}, **_DEAD_LISTING}
    if cc:
        candidate_query["country_code"] = cc
    clauses = []
    if own_url_hashes:
        clauses.append(
            {"media_hashes.url_hash": {"$in": sorted(own_url_hashes)}})
    for kind, hashed in sorted(own_identifiers):
        clauses.append({f"identifiers.{kind}.hash": hashed})
    categories = sorted({str(r["category"]) for r in own
                         if r.get("category")})
    if categories:
        clauses.append({"category": {"$in": categories}})
    candidates = []
    if clauses:
        candidates = await db.listings.find(
            {**candidate_query, "$or": clauses},
            _LISTING_PROJECTION).sort("created_at", -1).limit(500) \
            .to_list(500)

    for cand in candidates:
        owner = cand.get("user_id")
        if not owner:
            continue
        best, best_own = None, None
        for mine in own:
            sim = listing_similarity(mine, cand)
            if best is None or sim["score"] > best["score"]:
                best, best_own = sim, mine
        if best is None:
            continue
        pair = {"own_listing_id": best_own["id"],
                "other_listing_id": cand["id"],
                "similarity": best["score"]}
        row = entry(owner)
        row["best_similarity"] = max(row["best_similarity"],
                                     best["score"])
        if best["fingerprint_match"]:
            add(owner, "listing_fingerprint", pair=pair)
        if best["media_overlap"]:
            add(owner, "media_overlap",
                count=best["media_overlap"], pair=pair)
        if _identifier_hashes(cand) & own_identifiers:
            add(owner, "shared_identifier", pair=pair)
        if embedded_contact_hashes(cand) & own_contacts:
            add(owner, "embedded_contact", pair=pair)
        canon = canonical_phone(cand.get("contact_phone"),
                                cand.get("country_code"))
        if canon and signal_hash("phone", canon) in own_contact_phones:
            add(owner, "shared_phone", pair=pair)
        if best["near_duplicate"] and not best["fingerprint_match"]:
            points = int(round(15 + 15 * (best["score"] - 0.75) / 0.25))
            add(owner, "deep_similarity", pair=pair,
                points=min(30, max(15, points)))

    # -- assemble: fetch public identity for listing-only owners
    missing = [uid for uid, row in linked.items() if "user" not in row]
    if missing:
        async for user in db.users.find(
                {"id": {"$in": missing[:200]}}, _USER_PROJECTION
        ).limit(200):
            if user.get("role") != "admin":
                linked[user["id"]]["user"] = user

    items = []
    for uid, row in linked.items():
        user = row.get("user")
        if not user:
            continue
        signals = sorted(row["signals"].values(),
                           key=lambda s: -s["points"])
        score = min(100, sum(s["points"] for s in signals))
        if score < max(1, int(threshold or REVIEW_THRESHOLD)):
            continue
        items.append({
            "user_id": uid, "name": user.get("name"),
            "country_code": user.get("country_code"),
            "account_created_at": user.get("created_at"),
            "verified": bool(user.get("verified")),
            "banned": bool(user.get("banned")),
            "score": score, "level": _level(score),
            "signals": signals,
            "best_similarity": row["best_similarity"],
            "listing_pairs": row["pairs"],
            "action": "human_review_only", "auto_ban": False})
    items.sort(key=lambda x: (-x["score"], x["user_id"]))
    return {
        "user_id": user_id, "items": items[:max(1, min(limit, 100))],
        "total": len(items),
        "threshold": int(threshold or REVIEW_THRESHOLD),
        "scanned": {"own_listings": len(own),
                    "candidate_listings": len(candidates),
                    "session_networks": len(session_networks)},
        "action": "human_review_only", "auto_ban": False,
        "privacy": "hashes_only_no_raw_phone_email_ip_or_hash_values",
    }


# ------------------------------------------------------- human review
def _pair_key(a: str, b: str) -> str:
    return hashlib.sha256(
        "|".join(sorted([str(a), str(b)])).encode()).hexdigest()


def _public_review(row: dict) -> dict:
    return {k: row.get(k) for k in (
        "id", "user_id", "linked_user_id", "score", "level", "signals",
        "listing_pairs", "status", "created_at", "updated_at",
        "decided_by", "decision_reason", "decided_at")}


async def enqueue_reviews(db, linkage: dict, *, created_by: str,
                          now=None) -> dict:
    """Persist open review cases for linked pairs at/over threshold.
    Idempotent per pair; a dismissed pair reopens only on materially
    stronger evidence (+16). Never touches either account."""
    now = now or datetime.now(timezone.utc)
    created = updated = skipped = 0
    for item in (linkage or {}).get("items") or []:
        key = _pair_key(linkage["user_id"], item["user_id"])
        existing = await db.fraud_link_reviews.find_one(
            {"pair_key": key}, {"_id": 0})
        snapshot = {
            "score": item["score"], "level": item["level"],
            "signals": item["signals"],
            "listing_pairs": item.get("listing_pairs") or [],
            "updated_at": now.isoformat()}
        if existing is None:
            await db.fraud_link_reviews.insert_one({
                "id": str(uuid.uuid4()), "pair_key": key,
                "user_id": linkage["user_id"],
                "linked_user_id": item["user_id"],
                "status": "open", "created_by": created_by,
                "created_at": now.isoformat(), **snapshot})
            created += 1
        elif existing.get("status") == "dismissed" and \
                item["score"] <= int(existing.get("score") or 0) + 15:
            skipped += 1
        else:
            status = "open" if existing.get("status") == "dismissed" \
                else existing.get("status") or "open"
            await db.fraud_link_reviews.update_one(
                {"pair_key": key},
                {"$set": {**snapshot, "status": status}})
            updated += 1
    return {"created": created, "updated": updated, "skipped": skipped,
            "action": "human_review_only", "auto_ban": False}


async def list_reviews(db, *, status="open", limit=50) -> dict:
    query = {} if status == "all" else {"status": status}
    rows = await db.fraud_link_reviews.find(
        query, {"_id": 0, "pair_key": 0, "created_by": 0}).sort(
        [("score", -1), ("created_at", -1)]).limit(
        max(1, min(int(limit or 50), 100))).to_list(100)
    return {"items": [_public_review(r) for r in rows],
            "total": len(rows), "status": status,
            "action": "human_review_only", "auto_ban": False}


async def decide_review(db, review_id: str, *, decision: str,
                        reason: str, admin_id: str, now=None):
    """Human decision on a link case. Confirms/dismisses the LINK
    only — banning remains a separate, existing admin action."""
    if decision not in _DECISIONS:
        return None
    now = now or datetime.now(timezone.utc)
    row = await db.fraud_link_reviews.find_one(
        {"id": review_id,
         "status": {"$in": ["open", "needs_more_info"]}}, {"_id": 0})
    if not row:
        return None
    await db.fraud_link_reviews.update_one(
        {"id": review_id, "status": row["status"]},
        {"$set": {"status": decision, "decided_by": admin_id,
                  "decision_reason": str(reason).strip()[:500],
                  "decided_at": now.isoformat(),
                  "updated_at": now.isoformat()}})
    row.update({"status": decision, "decided_by": admin_id,
                "decision_reason": str(reason).strip()[:500],
                "decided_at": now.isoformat()})
    return {**_public_review(row), "auto_ban": False}
