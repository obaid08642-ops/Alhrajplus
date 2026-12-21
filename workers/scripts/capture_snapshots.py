#!/usr/bin/env python3
"""Phase 0 contract snapshot capture for the Cloudflare migration.

Boots the real FastAPI app in-process against mongomock-motor (same
pattern as tools/smoke_local.py), seeds disposable users/listings via
the real API, then attempts EVERY route in workers/contracts/routes.json
exactly once and records status + response shape (keys/types, truncated
normalized samples) into workers/contracts/snapshots/phase{1..7}.json
plus index.json.

Safety: APP_ENV=test, in-memory Mongo only, provider env keys stripped,
outbound sockets blocked (getaddrinfo/connect raise for non-local
hosts), no production anything. Tokens/passwords/phones/emails and
other secret-looking values are redacted; uuid/hex/datetime samples are
normalized to placeholders so fixtures are deterministic.

Run:  ~/workspace/.tools/alhraj-venv/bin/python workers/scripts/capture_snapshots.py
"""
import collections
import datetime as _dt
import json
import os
import re
import socket
import sys
import threading

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))

# --- environment: disposable local only, provider keys stripped -------
for _k in list(os.environ):
    if any(s in _k for s in ("KEY", "SECRET", "TOKEN", "PASSWORD", "DSN")):
        del os.environ[_k]
os.environ.update({
    "APP_ENV": "test",
    "MONGO_URL": "mongodb://localhost:27017",
    "DB_NAME": "haraj_snapshot_capture",
    "ADMIN_EMAIL": "snap-admin@example.com",
    "ADMIN_PASSWORD": "SnapAdmin@123",
    "BACKGROUND_WORKER_MODE": "off",
    "CRON_SECRET": "snap-cron-secret",
    "JWT_SECRET": "snapshot-local-jwt-secret-0123456789abcdef",
    "SITE_URL": "https://example.com",
    "BACKEND_PUBLIC_URL": "https://example.com",
    "RATE_LIMIT_AUTH": "10000",
    "RATE_LIMIT_LISTINGS": "10000",
})
for _k in ("CONTACT", "ANALYTICS", "SUPPORT", "WATCHES", "GEO", "VERIFY",
           "ADMIN", "AI", "AGENT", "PRICE_STATS", "LISTING_EVENT",
           "LOCATION_SHARE", "MASKED_CALL", "BUY_REQUEST", "CHAT_READ",
           "CHAT_WRITE", "PRIVATE_READ", "USER_DELETE", "SEO_PAGE",
           "PUBLIC_READ", "PRIVATE_WRITE", "VIEWINGS", "RISK_PREVIEW",
           "ADJACENT"):
    os.environ[f"RATE_LIMIT_{_k}"] = "10000"

# --- outbound network block (in-process TestClient needs no sockets) --
_orig_gai = socket.getaddrinfo


def _blocked_gai(host, *a, **kw):
    if host in ("localhost", "127.0.0.1", "::1", "testserver", None):
        return _orig_gai(host, *a, **kw)
    raise socket.gaierror(f"outbound blocked in snapshot capture: {host}")


socket.getaddrinfo = _blocked_gai
_orig_connect = socket.socket.connect


def _blocked_connect(self, addr):
    if isinstance(addr, tuple) and addr and addr[0] in ("127.0.0.1", "::1", "localhost"):
        return _orig_connect(self, addr)
    raise OSError(f"outbound blocked in snapshot capture: {addr}")


socket.socket.connect = _blocked_connect

sys.path.insert(0, os.path.join(ROOT, "backend"))
import motor.motor_asyncio as _motor  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

_motor.AsyncIOMotorClient = AsyncMongoMockClient

import asyncio  # noqa: E402

import locations_core  # noqa: E402
import server  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


async def _preseed_locations():
    nodes = locations_core.load_seed_nodes()
    await server.db.locations.insert_many(nodes)
    return len(nodes)


asyncio.run(_preseed_locations())


async def _noop_import(db, country=None):
    return {"inserted": 0, "updated": 0, "skipped_admin_edited": 0}


locations_core.import_seed = _noop_import

# ----------------------------------------------------------------------
# Shape extraction + redaction/normalization
# ----------------------------------------------------------------------
SENSITIVE_KEY = re.compile(
    r"(token|password|passwd|secret|phone|email|otp|authorization|cookie|"
    r"vapid|private|api_?key|referral_code|_pin$|^pin$|^code$|plate|vin$|hash)",
    re.I)
UUID_RE = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I)
JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b")
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
DATETIME_RE = re.compile(r"\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?\b")
DATE_RE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
HEX_RE = re.compile(r"[0-9a-f]{16,}", re.I)
SLUG_SUFFIX_RE = re.compile(r"-[0-9a-f]{6}(?=$|[/?#&\s\"'%])", re.I)
CURSOR_RE = re.compile(r"^[A-Za-z0-9+/=_-]{40,}$")
TIMING_KEY = re.compile(r"(_ms$|^p\d+$|^le_\d+$|uptime|latency|memory_mb|"
                        r"requests_per_min|^slow_)", re.I)
PHONE_RE = re.compile(r"(?<!\d)(\+?\d[\d\s-]{7,}\d)(?!\d)")

KNOWN_SECRETS = []  # seeded ids/emails/phones/tokens replaced in samples


def normalize_text(s, limit=120):
    for v in KNOWN_SECRETS:
        if v and len(str(v)) >= 6:
            s = s.replace(str(v), "<seeded>")
    s = JWT_RE.sub("<jwt>", s)
    s = UUID_RE.sub("<uuid>", s)
    s = EMAIL_RE.sub("<email>", s)
    s = DATETIME_RE.sub("<datetime>", s)
    s = DATE_RE.sub("<date>", s)
    s = HEX_RE.sub("<hex>", s)
    s = SLUG_SUFFIX_RE.sub("-<hex>", s)
    s = re.sub(r"code=[A-Za-z0-9]+", "code=<code>", s)
    s = re.sub(r"\d+ ثانية", "<n> ثانية", s)
    s = PHONE_RE.sub("<phone>", s)
    return s[:limit]


def shape(value, key="", depth=0):
    if SENSITIVE_KEY.search(key or ""):
        t = ("null" if value is None else "boolean" if isinstance(value, bool)
             else "number" if isinstance(value, (int, float))
             else "array" if isinstance(value, list)
             else "object" if isinstance(value, dict) else "string")
        return {"type": t, "redacted": True}
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "boolean", "sample": value}
    if isinstance(value, (int, float)):
        if TIMING_KEY.search(key or ""):
            return {"type": "number", "sample": "<timing>"}
        if isinstance(value, int) and abs(value) > 10**9:
            return {"type": "number", "sample": "<epoch-or-large>"}
        return {"type": "number", "sample": value}
    if isinstance(value, str):
        if "cursor" in (key or "") or CURSOR_RE.match(value.strip()):
            return {"type": "string", "sample": "<cursor-or-opaque>"}
        return {"type": "string", "sample": normalize_text(value, 100)}
    if isinstance(value, list):
        out = {"type": "array", "length": len(value)}
        if key == "collections":
            # db-check collection inventory grows lazily with background
            # writes; its length is not part of the contract.
            del out["length"]
        if value and depth < 6:
            merged = None
            for item in value[:3]:
                s = shape(item, key, depth + 1)
                if merged is None:
                    merged = s
                elif merged.get("type") == "object" and s.get("type") == "object":
                    for k, v in s["keys"].items():
                        merged["keys"].setdefault(k, v)
                    merged["keys"] = dict(sorted(merged["keys"].items()))
            out["items"] = merged
        return out
    if isinstance(value, dict):
        if depth >= 6:
            return {"type": "object", "keys_truncated": True,
                    "key_count": len(value)}
        keys = {normalize_text(str(k), 80): shape(v, k, depth + 1)
                for k, v in sorted(value.items(), key=lambda kv: str(kv[0]))[:80]}
        out = {"type": "object", "keys": keys}
        if len(value) > 80:
            out["keys_truncated"] = True
            out["key_count"] = len(value)
        return out
    return {"type": type(value).__name__}


def response_shape(resp):
    ctype = resp.headers.get("content-type", "")
    if "json" in ctype:
        try:
            return shape(resp.json())
        except Exception:
            pass
    text = resp.text or ""
    return {"type": "text", "length": len(text),
            "sample": normalize_text(text, 240)}


def normalized_location(resp):
    loc = resp.headers.get("location")
    if not loc:
        return None
    base, _, qs = loc.partition("?")
    out = normalize_text(base, 160)
    if qs:
        out += "?" + "&".join(sorted(p.split("=")[0] for p in qs.split("&")))
    return out


# ----------------------------------------------------------------------
# OpenAPI body/query synthesis
# ----------------------------------------------------------------------
OPENAPI = {}
SCHEMAS = {}


def resolve(schema):
    seen = 0
    while isinstance(schema, dict) and "$ref" in schema and seen < 10:
        schema = SCHEMAS.get(schema["$ref"].rsplit("/", 1)[-1], {})
        seen += 1
    return schema if isinstance(schema, dict) else {}


STRING_BY_NAME = [
    (r"email", "snap-user@example.com"),
    (r"password", "StrongPass@123"),
    (r"phone", "551234567"),
    (r"country_code|^country$", "SA"),
    (r"currency", "SAR"),
    (r"categor", "cars"),
    (r"city", "الرياض"),
    (r"language|^lang$", "ar"),
    (r"url|link|website|avatar|image|photo|media", "https://example.com/snap.jpg"),
    (r"title|name|subject", "عنوان لقطة تجريبي"),
    (r"description|message|text|body|reason|note|comment|bio|content",
     "نص تجريبي للقطة العقد المحلية بحالة ممتازة"),
    (r"code|otp", "123456"),
    (r"slug", "snap-slug"),
    (r"make|brand", "تويوتا"),
    (r"model", "كامري"),
    (r"q$|query|keyword|search", "كامري"),
    (r"date|time|_at$", "2027-01-15T10:00:00Z"),
    (r"id$", "snap-dummy-id"),
]
NUMBER_BY_NAME = [
    (r"lat", 24.7136), (r"lng|lon", 46.6753),
    (r"price|amount|budget|salary|bid|total|cost", 50000),
    (r"year", 2021), (r"rating|score|stars", 5),
    (r"limit|count|quantity|vacancies|days|duration", 3),
    (r"radius|distance|km|percent|discount", 10),
    (r"min", 1000), (r"max", 90000),
]


def synth(schema, name="", depth=0):
    schema = resolve(schema)
    if "default" in schema:
        return schema["default"]
    if "example" in schema:
        return schema["example"]
    if schema.get("examples"):
        return schema["examples"][0]
    if schema.get("enum"):
        return schema["enum"][0]
    for comb in ("allOf",):
        if comb in schema:
            merged = {}
            for sub in schema[comb]:
                v = synth(sub, name, depth + 1)
                if isinstance(v, dict):
                    merged.update(v)
            return merged
    for comb in ("anyOf", "oneOf"):
        if comb in schema:
            for sub in schema[comb]:
                if resolve(sub).get("type") != "null":
                    return synth(sub, name, depth + 1)
            return None
    t = schema.get("type")
    if t is None and "properties" in schema:
        t = "object"
    if depth > 5:
        return None
    if t == "object" or "properties" in schema:
        props = schema.get("properties", {})
        required = set(schema.get("required", []))
        out = {}
        for k, sub in props.items():
            if k in required or "default" in resolve(sub):
                out[k] = synth(sub, k, depth + 1)
        if not out and schema.get("additionalProperties") not in (None, False):
            out = {"snap_key": "snap_value"}
        return out
    if t == "array":
        return [synth(schema.get("items", {}), name, depth + 1)]
    if t == "boolean":
        return True
    if t in ("number", "integer"):
        for pat, val in NUMBER_BY_NAME:
            if re.search(pat, name, re.I):
                return val
        return 1
    # string / unknown
    pat = schema.get("pattern") or ""
    m_alt = re.fullmatch(r"\^\(([^()]+)\)\$", pat)
    if m_alt and "|" in m_alt.group(1):
        return m_alt.group(1).split("|")[0]
    fmt = schema.get("format", "")
    if fmt == "email":
        return "snap-user@example.com"
    if fmt == "date-time":
        return "2027-01-15T10:00:00Z"
    if fmt == "date":
        return "2027-01-15"
    if fmt == "uuid":
        return "00000000-0000-4000-8000-000000000001"
    if fmt in ("uri", "url"):
        return "https://example.com/snap"
    for pat, val in STRING_BY_NAME:
        if re.search(pat, name, re.I):
            v = val
            break
    else:
        v = "snap"
    min_len = schema.get("minLength") or 0
    if len(v) < min_len:
        v = v + "x" * (min_len - len(v))
    max_len = schema.get("maxLength")
    if max_len and len(v) > max_len:
        v = v[:max_len]
    return v


QUERY_VALUES = {
    "country_code": "SA", "country": "SA", "limit": 5, "offset": 0,
    "skip": 0, "page": 1, "category": "cars", "subcategory": "cars_used",
    "city": "الرياض", "q": "كامري", "lang": "ar", "language": "ar",
    "lat": 24.7136, "lng": 46.6753, "brand": "تويوتا", "model": "كامري",
    "days": 7, "sort": "newest", "reason": "فحص لقطة العقد المحلية",
    "access_reason": "فحص لقطة العقد المحلية", "locations": "الرياض",
    "have_category": "cars", "want_category": "cars",
    "min_price": 1000, "max_price": 100000, "min_lat": 24.0,
    "max_lat": 25.0, "min_lng": 46.0, "max_lng": 47.0,
    "include_inactive": "false", "fields": "full",
}
QUERY_OPTIONAL_OK = set(QUERY_VALUES) | {"token", "ids", "listing_id",
                                         "other_user_id", "reason", "role",
                                         "resource_type", "folder"}


# ----------------------------------------------------------------------
# Seeding (disposable, via real API where feasible)
# ----------------------------------------------------------------------
SEED_LOG = []
REG = {}       # name -> id/value
ACTORS = {}    # name -> headers


def seed_note(name, resp):
    ok = resp is not None and resp.status_code < 300
    SEED_LOG.append(f"{name}: {resp.status_code if resp is not None else 'ERR'}")
    return ok


def soon(days=2):
    return (_dt.datetime.now(_dt.timezone.utc)
            + _dt.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def car_body(title, price=75000, **extra):
    body = {
        "title": title,
        "description": "سيارة تويوتا كامري ممتازة بحالة جيدة جداً للقطة المحلية",
        "price": price, "category": "cars", "subcategory": "cars_used",
        "custom_fields": {"make": "تويوتا", "model": "كامري", "year": 2020,
                          "transmission": "automatic", "fuel_type": "petrol",
                          "condition": "excellent", "seller_type": "individual"},
        "city": "الرياض", "show_phone": False,
        "defects_declaration": {"status": "none_declared", "items": []},
    }
    body.update(extra)
    return body


def register(c, name, local, phone):
    r = c.post("/api/auth/register", json={
        "name": name, "email": f"{local}@example.com",
        "password": "StrongPass@123", "phone": phone, "country_code": "SA"})
    seed_note(f"register {local}", r)
    if r.status_code != 200:
        return {}, None, None
    data = r.json()
    KNOWN_SECRETS.extend([data.get("access_token"), data.get("refresh_token"),
                      f"{local}@example.com", phone])
    headers = {"Authorization": f"Bearer {data['access_token']}"}
    me = c.get("/api/auth/me", headers=headers)
    uid = me.json().get("id") if me.status_code == 200 else None
    if uid:
        KNOWN_SECRETS.append(uid)
    return headers, uid, data.get("refresh_token")


def extract_id(resp, *keys):
    if resp is None or resp.status_code >= 300:
        return None
    try:
        data = resp.json()
    except Exception:
        return None
    if isinstance(data, dict):
        for k in keys or ("id",):
            if data.get(k):
                KNOWN_SECRETS.append(str(data[k]))
                return data[k]
        for v in data.values():
            if isinstance(v, dict) and v.get("id"):
                KNOWN_SECRETS.append(str(v["id"]))
                return v["id"]
    return None


def seed(c):
    ACTORS["seller"], REG["seller_id"], _ = register(c, "Snap Seller", "snap-seller", "551111111")
    ACTORS["buyer"], REG["buyer_id"], _ = register(c, "Snap Buyer", "snap-buyer", "552222222")
    ACTORS["third"], REG["third_id"], _ = register(c, "Snap Third", "snap-third", "553333333")
    ACTORS["sac"], REG["sac_id"], REG["sac_refresh"] = register(c, "Snap Sac", "snap-sac", "554444444")
    ACTORS["sac2"], REG["sac2_id"], _ = register(c, "Snap Sac2", "snap-sac2", "555555555")
    ACTORS["sac3"], REG["sac3_id"], _ = register(c, "Snap Sac3", "snap-sac3", "557777777")
    ACTORS["sac4"], REG["sac4_id"], _ = register(c, "Snap Sac4", "snap-sac4", "558888888")
    r = c.post("/api/auth/login", json={"email": os.environ["ADMIN_EMAIL"],
                                        "password": os.environ["ADMIN_PASSWORD"]})
    seed_note("admin login", r)
    if r.status_code == 200:
        ACTORS["admin"] = {"Authorization": f"Bearer {r.json()['access_token']}"}
        KNOWN_SECRETS.append(r.json()["access_token"])
        me = c.get("/api/auth/me", headers=ACTORS["admin"])
        REG["admin_id"] = me.json().get("id") if me.status_code == 200 else None
        if REG["admin_id"]:
            KNOWN_SECRETS.append(REG["admin_id"])
    S, B, T, A = ACTORS["seller"], ACTORS["buyer"], ACTORS["third"], ACTORS.get("admin", {})

    def post(name, path, headers, body=None, keys=("id",)):
        r = c.post(path, json=body, headers=headers) if body is not None \
            else c.post(path, headers=headers)
        seed_note(name, r)
        return r, extract_id(r, *keys)

    r, REG["listing_id"] = post("main listing", "/api/listings", S,
                                car_body("SNAP تويوتا كامري 2020"))
    if r.status_code == 200:
        REG["listing_slug"] = r.json().get("slug")
    job = {"title": "SNAP مطلوب مندوب مبيعات",
           "description": "وظيفة مندوب مبيعات في الرياض براتب شهري وبدلات",
           "price": 6000, "category": "jobs", "subcategory": "sales_retail",
           "custom_fields": {"post_type": "offer", "job_title": "مندوب مبيعات",
                             "experience": "1_2", "employment_type": "full_time",
                             "workplace_type": "on_site", "vacancies": 2,
                             "salary_mode": "disclosed", "salary_min": 6000,
                             "cv_required": True},
           "city": "الرياض", "show_phone": False}
    _, REG["job_id"] = post("job listing", "/api/listings", S, job)
    auc = car_body("SNAP مزاد كامري", 1000, listing_format="auction")
    auc["custom_fields"].update({"starting_bid": 1000, "min_increment": 100,
                                 "reserve_price": 54321, "buy_now_price": 98765,
                                 "auction_duration": "3_days"})
    _, REG["auction_id"] = post("auction listing", "/api/listings", S, auc)
    REG["sac_listings"] = []
    for i in range(14):
        _, lid = post(f"sac listing {i}", "/api/listings", S,
                      car_body(f"SNAP سيارة تضحية {i}", 40000 + i * 1000))
        if lid:
            REG["sac_listings"].append(lid)
    _, REG["buyer_listing_id"] = post("buyer listing", "/api/listings", B,
                                      car_body("SNAP سيارة المشتري", 60000))
    L, J = REG.get("listing_id"), REG.get("job_id")

    # engagement entities on the main listing
    post("favorite", f"/api/favorites/{L}", B)
    post("watch", "/api/watches", B, {"listing_id": L})
    post("price alert", f"/api/price-alerts/{L}", B, {"target_price": 70000})
    post("follow seller", f"/api/sellers/{REG['seller_id']}/follow", B)
    _, REG["comment_id"] = post("comment", f"/api/listings/{L}/comments", B,
                                {"text": "تعليق تجريبي على الإعلان"})
    _, REG["question_id"] = post("question", f"/api/listings/{L}/questions", B,
                                 {"text": "هل السيارة متاحة للفحص؟"})
    _, REG["offer_id"] = post("offer", f"/api/listings/{L}/offers", B,
                              {"amount": 65000, "message": "عرض شراء تجريبي"})
    r, _ = post("chat send", "/api/chat/send", B,
                {"receiver_id": REG["seller_id"], "text": "مرحبًا، هل الإعلان متاح؟",
                 "listing_id": L})
    if r.status_code == 200:
        d = r.json()
        REG["convo_id"] = d.get("conversation_id") or d.get("convo_id") or \
            (d.get("conversation") or {}).get("id")
        REG["message_id"] = d.get("id") or (d.get("message") or {}).get("id")
        for v in (REG["convo_id"], REG["message_id"]):
            if v:
                KNOWN_SECRETS.append(str(v))
    if not REG.get("convo_id"):
        r = c.get("/api/chat/conversations", headers=B)
        seed_note("chat conversations (seed lookup)", r)
        if r.status_code == 200 and isinstance(r.json(), list) and r.json():
            REG["convo_id"] = r.json()[0].get("id")
    if REG.get("convo_id") and not REG.get("message_id"):
        r = c.get(f"/api/chat/messages/{REG['convo_id']}", headers=B)
        if r.status_code == 200:
            msgs = r.json() if isinstance(r.json(), list) else r.json().get("messages", [])
            if msgs:
                REG["message_id"] = msgs[0].get("id")
    _, REG["application_id"] = post(
        "job application", f"/api/listings/{J}/applications", T,
        {"country_code": "SA", "resume_url": "https://example.com/cv.pdf",
         "resume_file_name": "cv.pdf", "screening_answers": []})
    _, REG["collection_id"] = post("collection", "/api/collections", B,
                                   {"title": "مجموعة لقطة", "name": "مجموعة لقطة"})
    if REG.get("collection_id"):
        post("collection item", f"/api/collections/{REG['collection_id']}/items",
             B, {"listing_id": L})
    _, REG["saved_search_id"] = post("saved search", "/api/search/save", B,
                                     {"q": "كامري", "category": "cars",
                                      "alerts_enabled": True})
    _, REG["buy_request_id"] = post("buy request", "/api/buy-requests", B,
                                    {"title": "أبحث عن كامري", "category": "cars",
                                     "country_code": "SA", "budget_max": 80000})
    _, REG["viewing_id"] = post("viewing", "/api/viewings", B,
                                {"listing_id": L, "proposed_at": soon(2),
                                 "place_name": "حي الياسمين، الرياض",
                                 "note": "أرغب بمعاينة السيارة"})
    _, REG["report_id"] = post("report", "/api/reports", T,
                               {"target_type": "listing", "target_id": REG["sac_listings"][0],
                                "reason": "محتوى مخالف للفحص"})
    _, REG["ticket_id"] = post("support ticket", "/api/support/tickets", B,
                               {"subject": "استفسار لقطة", "message": "رسالة دعم تجريبية",
                                "category": "general"})
    _, REG["contact_message_id"] = post("contact", "/api/contact", {},
                                        {"name": "Snap", "email": "snap-buyer@example.com",
                                         "message": "رسالة تواصل تجريبية", "subject": "لقطة"})
    _, REG["waitlist_id"] = post("waitlist", "/api/waitlist", B,
                                 {"category": "cars", "max_price": 80000,
                                  "city": "الرياض", "keywords": ["كامري"],
                                  "country_code": "SA"})
    # draft + car file
    r, REG["draft_id"] = post("draft", "/api/users/me/listing-drafts", S,
                              {"kind": "create", "client_draft_id": "snap-draft-1",
                               "payload": {"title": "SNAP مسودة", "category": "cars",
                                           "step": "details"}})
    _, REG["draft_del_id"] = post("draft (delete target)", "/api/users/me/listing-drafts", S,
                                  {"kind": "create", "client_draft_id": "snap-draft-2",
                                   "payload": {"title": "SNAP مسودة حذف", "category": "cars"}})
    _, REG["draft_pub_id"] = post("draft (publish target)", "/api/users/me/listing-drafts", S,
                                  {"kind": "create", "client_draft_id": "snap-draft-3",
                                   "payload": car_body("SNAP مسودة نشر كامري", 66000)})
    r, REG["car_id"] = post("car file", "/api/users/me/cars", S,
                            {"payload": {"brand": "تويوتا", "model": "كامري", "year": 2022,
                                         "mileage_km": 80000, "transmission": "automatic",
                                         "fuel_type": "petrol"}})
    if REG.get("car_id"):
        r, _ = post("car record", f"/api/users/me/cars/{REG['car_id']}/records", S,
                    {"payload": {"kind": "service", "title": "تغيير زيت",
                                 "mileage_km": 81000, "cost": 300, "currency": "SAR"}})
        if r.status_code == 200:
            recs = r.json().get("records") or []
            if recs:
                REG["record_id"] = recs[-1].get("id")
        r = c.put(f"/api/users/me/cars/{REG['car_id']}/share",
                  json={"enabled": True}, headers=S)
        seed_note("car share enable", r)
        if r.status_code == 200:
            REG["car_share_token"] = (r.json().get("share") or {}).get("token")
            if REG["car_share_token"]:
                KNOWN_SECRETS.append(REG["car_share_token"])
    # admin-created entities
    if A:
        _, REG["ad_id"] = post("admin ad", "/api/admin/ads", A,
                               {"title": "إعلان لقطة", "image_url": "https://example.com/ad.jpg",
                                "link_url": "https://example.com", "placement": "home",
                                "country_code": "SA", "active": True})
        post("admin banned word", "/api/admin/banned-words", A, {"word": "snapbannedword"})
        _, REG["template_id"] = post("notif template", "/api/admin/notifications/templates", A,
                                     {"name": "قالب لقطة", "title": "عنوان لقطة",
                                      "body": "نص قالب اللقطة", "target": "all"})
        _, REG["schedule_id"] = post("notif schedule", "/api/admin/notifications/schedule", A,
                                     {"title": "مجدول لقطة", "body": "نص مجدول للقطة",
                                      "send_at": "2027-02-01T10:00:00Z",
                                      "target": "all"})
        post("admin coins grant", "/api/admin/coins/grant", A,
             {"user_id": REG["buyer_id"], "amount": 500, "reason": "snapshot seed",
              "idempotency_key": "snap-grant-1"})
    # notification for buyer (offer/chat side effects may exist; also
    # seller reply to buyer)
    post("chat reply", "/api/chat/send", S,
         {"receiver_id": REG["buyer_id"], "text": "نعم متاح، أهلًا بك"})
    r = c.get("/api/notifications", params={"limit": 5}, headers=B)
    seed_note("notifications lookup", r)
    if r.status_code == 200:
        items = r.json() if isinstance(r.json(), list) else r.json().get("items", [])
        if items:
            REG["notification_id"] = items[0].get("id")
    # sacrificial session id for DELETE /api/auth/sessions/{id}
    r = c.get("/api/auth/sessions", headers=ACTORS["sac2"])
    seed_note("sac sessions lookup", r)
    if r.status_code == 200:
        items = r.json() if isinstance(r.json(), list) else r.json().get("sessions", [])
        if items:
            REG["session_id"] = items[0].get("id") or items[0].get("session_id")
    # bundle / inspection / deal / rental / reservation attempts
    if len(REG["sac_listings"]) >= 2:
        _, REG["bundle_id"] = post("bundle offer", "/api/bundle-offers", B,
                                   {"listing_ids": REG["sac_listings"][:2],
                                    "discount_percent": 10,
                                    "message": "عرض حزمة",
                                    "client_bundle_id": "snap-bundle-1"})
    r = c.get(f"/api/listings/{L}/inspection-template", headers=B)
    seed_note("inspection template lookup", r)
    answers = {}
    if r.status_code == 200:
        tmpl = r.json()
        items = tmpl.get("items") or tmpl.get("questions") or tmpl.get("checklist") or []
        for it in items if isinstance(items, list) else []:
            if isinstance(it, dict) and it.get("key"):
                answers[it["key"]] = "pass"
    _, REG["inspection_id"] = post("inspection", f"/api/listings/{L}/inspections", B,
                                   {"counterparty_id": REG["seller_id"],
                                    "answers": answers, "notes": "طلب فحص تجريبي"})
    _, REG["deal_id"] = post("deal confirmation", f"/api/listings/{L}/deal-confirmation", B,
                             {"counterparty_id": REG["seller_id"],
                              "final_price": 70000})
    _, REG["receipt_id"] = post("deal receipt", f"/api/listings/{L}/deal-receipt", B,
                                {"counterparty_id": REG["seller_id"],
                                 "final_price": 70000, "condition": "excellent"})
    post("reserve request", f"/api/listings/{REG['sac_listings'][1]}/reserve-request", B,
         {"message": "طلب حجز تجريبي"})
    r = c.get("/api/reservations/mine", headers=B)
    seed_note("reservations lookup", r)
    if r.status_code == 200:
        items = r.json() if isinstance(r.json(), list) else r.json().get("items", [])
        if items:
            REG["reservation_id"] = items[0].get("id")
    furn = {"title": "SNAP كنب للمقايضة",
            "description": "كنب بحالة ممتازة ونظيفة للمقايضة المحلية",
            "price": 900, "category": "furniture", "subcategory": "majlis_sofas",
            "custom_fields": {"furniture_type": "sofa", "condition": "excellent"},
            "city": "الرياض", "show_phone": False, "listing_mode": "barter",
            "barter": {"want_category": "furniture", "want_text": "طاولة طعام",
                       "cash_difference": "either"}}
    _, REG["barter_id"] = post("barter listing", "/api/listings", S, furn)
    furn2 = dict(furn, title="SNAP طاولة للمقايضة", price=850,
                 barter={"want_category": "furniture", "want_text": "كنب مجلس",
                         "cash_difference": "none"})
    post("barter listing 2", "/api/listings", B, furn2)
    post("licence declaration (third)", "/api/users/me/licence-declaration", T,
         {"licence_type": "commercial", "licence_number": "SNAP654321",
          "country_code": "SA"})
    # location share
    r, REG["share_id"] = post("location share", "/api/chat/location-share", B,
                              {"receiver_id": REG["seller_id"],
                               "conversation_id": REG.get("convo_id"),
                               "lat": 24.7136, "lng": 46.6753,
                               "duration_minutes": 30})
    _, REG["listing_share_id"] = post("listing share", f"/api/listings/{L}/shares", B,
                                      {"channel": "copy_link",
                                       "client_share_id": "snap-share-1"})
    rent = {"title": "SNAP كنب للإيجار",
            "description": "كنب بحالة ممتازة ونظيفة للإيجار اليومي",
            "price": 100, "category": "furniture", "subcategory": "majlis_sofas",
            "custom_fields": {"furniture_type": "sofa", "condition": "excellent"},
            "city": "الرياض", "show_phone": False, "listing_mode": "rental",
            "images": [f"https://res.cloudinary.com/snapcloud/image/upload/"
                       f"listings/{REG['seller_id']}/rent{i}.jpg" for i in range(3)],
            "rental_terms": {"min_days": 2, "max_days": 10,
                             "deposit_amount": 500, "min_condition_photos": 2}}
    _, REG["rental_listing_id"] = post("rental listing", "/api/listings", S, rent)
    if REG.get("rental_listing_id"):
        _, REG["rental_id"] = post(
            "rental request",
            f"/api/listings/{REG['rental_listing_id']}/rental-requests", B,
            {"start_date": soon(3)[:10], "end_date": soon(5)[:10],
             "message": "لمناسبة عائلية"})
    _, REG["question2_id"] = post("question (report target)",
                                  f"/api/listings/{L}/questions", T,
                                  {"text": "سؤال ثانٍ للفحص؟"})
    me = c.get("/api/auth/me", headers=S)
    if me.status_code == 200:
        REG["seller_referral_code"] = me.json().get("referral_code")
    print("SEED:", "; ".join(SEED_LOG), file=sys.stderr)
    print("REGISTRY:", {k: ("set" if v else "MISSING") for k, v in REG.items()},
          file=sys.stderr)


# ----------------------------------------------------------------------
# Per-route request construction
# ----------------------------------------------------------------------
DUMMY = "snap-dummy-id"

# sacrificial listing per state-changing suffix (index into sac pool)
SAC_SUFFIX = {
    "/mark-sold": 2, "/pause": 3, "/resume": 3, "/republish": 4,
    "/renew": 5, "/reconfirm": 6, "/boost": 7, "/possession-challenge": 8,
    "/possession-challenge/complete": 8, "/appeal": 9,
}


def param_value(route, name):
    path, method = route["path"], route["method"]
    sac = REG.get("sac_listings") or [DUMMY]
    if name == "listing_id":
        if path.startswith("/api/auctions/") or path.startswith("/api/ws/auctions/"):
            return REG.get("auction_id") or DUMMY
        for suffix, idx in SAC_SUFFIX.items():
            if path.endswith(suffix) and idx < len(sac):
                return sac[idx]
        if method == "DELETE" and path == "/api/listings/{listing_id}":
            return sac[10] if len(sac) > 10 else DUMMY
        if path.endswith("/applications") and method == "POST":
            return REG.get("job_id") or DUMMY
        if path.endswith("/rental-requests") and method == "POST":
            return REG.get("rental_listing_id") or DUMMY
        if path.endswith("/screening-questions"):
            return REG.get("job_id") or DUMMY
        if path.endswith("/deal-confirmation") or path.endswith("/deal-receipt"):
            return sac[11] if len(sac) > 11 else DUMMY
        return REG.get("listing_id") or DUMMY
    if name == "lid":
        return sac[12] if len(sac) > 12 else DUMMY
    if name == "listing_ref":
        return REG.get("listing_id") or DUMMY
    table = {
        "uid": REG.get("sac3_id"), "target_id": REG.get("third_id"),
        "user_id": REG.get("seller_id"), "seller_id": REG.get("seller_id"),
        "employer_id": REG.get("seller_id"), "vouched_id": REG.get("buyer_id"),
        "car_id": REG.get("car_id"), "record_id": REG.get("record_id"),
        "draft_id": (REG.get("draft_del_id") if method == "DELETE"
                     else REG.get("draft_pub_id") if path.endswith("/publish")
                     else REG.get("draft_id")),
        "comment_id": REG.get("comment_id"),
        "question_id": (REG.get("question2_id") if path.endswith("/report")
                        else REG.get("question_id")),
        "convo_id": REG.get("convo_id"), "message_id": REG.get("message_id"),
        "offer_id": REG.get("offer_id"), "application_id": REG.get("application_id"),
        "collection_id": REG.get("collection_id"),
        "viewing_id": REG.get("viewing_id"), "request_id": REG.get("buy_request_id"),
        "bundle_id": REG.get("bundle_id"), "deal_id": REG.get("deal_id"),
        "receipt_id": REG.get("receipt_id"), "inspection_id": REG.get("inspection_id"),
        "rental_id": REG.get("rental_id"), "reservation_id": REG.get("reservation_id"),
        "rid": REG.get("report_id"), "ticket_id": REG.get("ticket_id"),
        "aid": REG.get("ad_id"), "tid": REG.get("template_id"),
        "nid": REG.get("notification_id"), "waitlist_id": REG.get("waitlist_id"),
        "share_id": (REG.get("listing_share_id") if path.startswith("/api/shares/")
                     else REG.get("share_id")), "session_id": REG.get("session_id"),
        "slug": REG.get("listing_slug") or "snap-slug",
        "key": "banner", "name": "cars", "category_key": "cars",
        "category": "cars", "sector_key": "sales_retail",
        "kind": "compound" if "/entities/" in path else "cheapest",
        "scope": "listing", "word": "snapbannedword",
        "page": "1", "shard": "0", "make_slug": "toyota", "model_slug": "camry",
        "loc_id": "sa-ruh" if method == "GET" else DUMMY,
        "submission_id": DUMMY, "side": "front",
    }
    if name == "sid":
        return REG.get("schedule_id") if "/notifications/" in path \
            else REG.get("saved_search_id") or DUMMY
    if name == "message_id" and "/contact-messages/" in path:
        return REG.get("contact_message_id") or DUMMY
    if name == "target_id" and "/notification-mutes/" in path:
        return REG.get("listing_id") or DUMMY
    if name == "target_id" and "/blocks/" in path:
        return REG.get("sac2_id") or DUMMY
    if name == "slug" and ("/city/" in path or "/market/" in path
                           or "/answer/" in path or "/entities/" in path):
        return "sa-ruh"
    if name == "slug" and "/guides/" in path:
        return "car-inspection"
    if name == "slug" and "/static-pages/" in path:
        return "terms"
    if name == "slug" and "/answer/" in path:
        return "sa-ruh"
    if name == "key" and path == "/{key}.txt":
        return "snap-indexnow-key"
    if name == "key" and "/missions/" in path:
        return "disclose_defect"
    return table.get(name) or DUMMY


AUTHED_GET_HINTS = ("/me", "/mine", "/listings/recent", "boost/quote",
                    "car-timeline", "moving-mode", "no-fee-job",
                    "price-drop-schedule", "haggle-rule", "inspection-template",
                    "trust-circle", "why-we-warn", "follow-status",
                    "/real-estate/", "/buy-requests", "ice-servers",
                    "discovery-profile", "/market/season", "/favorites", "/following", "/hidden-listings",
                    "/notifications", "/coins", "/wallet", "/referral/me",
                    "/push/", "/watches", "/price-alerts", "/search/history",
                    "/search/saved", "/chat/", "/blocks/", "/seller/",
                    "/reports/mine", "/support/tickets", "/inbox/",
                    "/notification-mutes", "/deal-", "/inspections",
                    "/rental-requests", "/reservations", "/viewings",
                    "/buy-requests/mine", "/bundle-offers/mine",
                    "/offers/mine", "/seller-offers", "/collections/mine",
                    "/ai/assistant/history", "/auth/me", "/auth/sessions",
                    "/auth/mfa/status", "/users/me", "/listings/me",
                    "/listings/reconfirm-due", "/barter/matches",
                    "/barter/swap-chains", "/missions", "/waitlist",
                    "/chat/presence", "/voice/calls")


def actor_for(route):
    path, method = route["path"], route["method"]
    if "/admin/" in path or path.startswith("/api/admin"):
        return "admin"
    if path in ("/api/_metrics", "/api/debug/db-check", "/api/debug/listings-raw",
                "/api/seo/indexnow/key", "/api/locations/cache/stats",
                "/api/ai/providers/status", "/api/seo/indexnow/resubmit-all",
                "/api/wallet/topup"):
        return "admin"
    if "/users/me/cars" in path or "/users/me/listing-drafts" in path:
        return "seller"
    if path.startswith("/api/listing-questions/") and method == "POST" \
            and not path.endswith("/report"):
        return "seller"
    if re.search(r"/listings/\{listing_id\}/(boost|confirm-availability|"
                 r"mark-sold|pause|resume|renew|republish|reconfirm|"
                 r"possession-challenge|price-drop-schedule|follower-offer|"
                 r"offer-to-interested|appeal|screening-questions|"
                 r"car-timeline|moving-mode|haggle-rule)", path):
        return "seller"
    if path in ("/api/seller/showcase", "/api/seller/scheduled-renew",
                "/api/seller/bulk-import/preview", "/api/seller/bulk-import/commit",
                "/api/seller/auto-reply", "/api/seller/auto-reply/preview",
                "/api/seller/bundle-preset"):
        return "seller"
    if path in ("/api/chat/messages/{message_id}/report",
                "/api/listing-comments/{comment_id}/report",
                "/api/listing-questions/{question_id}/report"):
        return "third"
    if path.endswith("/respond") and ("/buy-requests/" in path
                                      or "/bundle-offers/" in path
                                      or "/seller-offers/" in path
                                      or "/viewings/" in path
                                      or "/rental-requests/" in path
                                      or "/reservations/" in path
                                      or "/inspections/" in path):
        return "seller"
    if path.startswith("/api/auth/") and path in (
            "/api/auth/phone-verification/start",
            "/api/auth/phone-verification/confirm",
            "/api/auth/resend-verification"):
        return "buyer"
    if path in ("/api/auth/request-account-deletion", "/api/auth/mfa/enroll",
                "/api/auth/mfa/disable", "/api/auth/mfa/enroll/verify",
                "/api/auth/mfa/recovery-codes", "/api/auth/mfa/status"):
        return "sac"
    if path == "/api/auth/sessions" or path.startswith("/api/auth/sessions/"):
        return "sac2"
    if path == "/api/auth/logout":
        return "sac3"
    if path == "/api/auth/sessions/logout-all":
        return "sac4"
    if path in ("/api/barter/matches", "/api/barter/swap-chains",
                "/api/cloudinary/signature"):
        return "seller" if path.startswith("/api/barter") else "buyer"
    if path in ("/api/auctions/{listing_id}/room/live",
                "/api/listing-offers/{offer_id}",
                "/api/job-applications/{application_id}",
                "/api/listings/{listing_id}/discovery-profile"):
        return "seller"
    if path.endswith("/applications") and method == "GET":
        return "seller"
    if path.endswith("/offers") and method == "GET":
        return "seller"
    if path.endswith("/offers") and method == "POST":
        return "third"
    if "/api/listings/{listing_id}/" in path and method in ("PUT", "DELETE", "PATCH"):
        return "seller"
    if path in ("/api/listings/{listing_id}",) and method in ("PUT", "DELETE"):
        return "seller"
    if method in ("GET", "API_ROUTE"):
        if "/users/me/kyc" in path:
            return "buyer"
        if any(h in path for h in AUTHED_GET_HINTS):
            return "buyer"
        return "guest"
    if path.startswith("/api/auth/") and path not in (
            "/api/auth/me", "/api/auth/logout"):
        return "guest"
    return "buyer"


# explicit body overrides: (method, path) -> dict | callable
def body_overrides(route):
    m, p = route["method"], route["path"]
    L = REG.get("listing_id")
    table = {
        ("POST", "/api/auth/register"): {"name": "Snap New", "email": "snap-new@example.com",
                                         "password": "StrongPass@123", "phone": "556666666",
                                         "country_code": "SA"},
        ("POST", "/api/auth/login"): {"email": "snap-buyer@example.com",
                                      "password": "StrongPass@123"},
        ("POST", "/api/auth/refresh"): {"refresh_token": REG.get("sac_refresh") or "dummy"},
        ("POST", "/api/auth/forgot-password"): {"email": "snap-buyer@example.com"},
        ("POST", "/api/auth/resend-verification"): {"email": "snap-buyer@example.com"},
        ("POST", "/api/auth/reset-password"): {"token": "snap-dummy-token",
                                               "new_password": "StrongPass@123"},
        ("POST", "/api/auth/google"): {"credential": "snap-dummy-credential"},
        ("POST", "/api/listings"): car_body("SNAP إعلان التقاط جديد", 72000),
        ("PUT", "/api/listings/{listing_id}"): car_body("SNAP تويوتا كامري محدثة", 73000),
        ("POST", "/api/auctions/{listing_id}/bid"): {"amount": 1500},
        ("POST", "/api/chat/send"): {"receiver_id": REG.get("seller_id"),
                                     "text": "رسالة التقاط تجريبية", "listing_id": L},
        ("POST", "/api/listings/{listing_id}/offers"): {"amount": 64000,
                                                        "message": "عرض التقاط"},
        ("POST", "/api/listings/{listing_id}/comments"): {"text": "تعليق التقاط تجريبي"},
        ("POST", "/api/listings/{listing_id}/questions"): {"text": "سؤال التقاط: هل متاحة؟"},
        ("POST", "/api/listings/{listing_id}/applications"):
            {"country_code": "SA", "resume_url": "https://example.com/cv.pdf",
             "screening_answers": []},
        ("POST", "/api/reports"): {"target_type": "listing",
                                   "target_id": (REG.get("sac_listings") or [DUMMY])[13]
                                   if len(REG.get("sac_listings") or []) > 13 else DUMMY,
                                   "reason": "بلاغ التقاط تجريبي"},
        ("POST", "/api/support/tickets"): {"subject": "تذكرة التقاط",
                                           "message": "نص تذكرة التقاط", "category": "general"},
        ("POST", "/api/contact"): {"name": "Snap", "email": "snap-buyer@example.com",
                                   "message": "رسالة التقاط", "subject": "التقاط"},
        ("POST", "/api/waitlist"): {"email": "snap-wait2@example.com", "country_code": "SA"},
        ("POST", "/api/search/save"): {"q": "هيونداي", "category": "cars",
                                       "alerts_enabled": True},
        ("POST", "/api/buy-requests"): {"title": "أبحث عن هيونداي", "category": "cars",
                                        "country_code": "SA", "budget_max": 70000},
        ("POST", "/api/viewings"): {"listing_id": (REG.get("sac_listings") or [L])[0],
                                    "proposed_at": soon(3),
                                    "message": "طلب معاينة التقاط"},
        ("POST", "/api/collections"): {"title": "مجموعة التقاط", "name": "مجموعة التقاط"},
        ("POST", "/api/users/me/listing-drafts"):
            {"kind": "create", "client_draft_id": "snap-draft-capture",
             "payload": {"title": "SNAP مسودة التقاط", "category": "cars"}},
        ("PUT", "/api/users/me/listing-drafts/{draft_id}"):
            {"payload": car_body("SNAP مسودة محدثة", 61000), "base_version": 1},
        ("POST", "/api/users/me/listing-drafts/{draft_id}/publish"):
            {"idempotency_key": "snap-publish-1"},
        ("POST", "/api/users/me/cars"):
            {"payload": {"brand": "هيونداي", "model": "سوناتا", "year": 2021,
                         "mileage_km": 90000}},
        ("PUT", "/api/admin/controls/{key}"): {"value": {"enabled": False}},
        ("POST", "/api/admin/coins/grant"):
            {"user_id": REG.get("third_id"), "amount": 100, "reason": "snapshot capture",
             "idempotency_key": "snap-grant-capture"},
        ("POST", "/api/coins/spend"): {"amount": 10, "purpose": "boost",
                                       "idempotency_key": "snap-spend-1"},
        ("POST", "/api/wallet/spend"): {"amount": 10, "purpose": "boost",
                                        "idempotency_key": "snap-wallet-spend-1"},
        ("POST", "/api/mcp"): {"jsonrpc": "2.0", "id": 1, "method": "tools/list",
                               "params": {}},
        ("DELETE", "/api/admin/banned-words"): {"word": "snapbannedcapture"},
        ("POST", "/api/admin/data-integrity/repair"): {},
        ("POST", "/api/admin/data-integrity/rollback"): {},
        ("POST", "/api/admin/listings/bulk-delete"):
            {"ids": [(REG.get("sac_listings") or [L])[13]
                     if len(REG.get("sac_listings") or []) > 13 else L]},
        ("DELETE", "/api/admin/demo-listings"): {"confirm": "DELETE_DEMO"},
        ("POST", "/api/analytics/events"): {"event": "page_view", "path": "/"},
        ("POST", "/api/push/register"):
            {"expo_token": "ExponentPushToken[snapdummy12345]", "platform": "ios"},
        ("POST", "/api/push/web/subscribe"):
            {"endpoint": "https://fcm.googleapis.com/fcm/send/snapdummy",
             "keys": {"p256dh": "snapdummykey", "auth": "snapdummyauth"}},
        ("POST", "/api/waitlist"): {"category": "cars", "max_price": 90000,
                                    "city": "الرياض", "keywords": ["هيونداي"],
                                    "country_code": "SA"},
        ("POST", "/api/viewings"):
            {"listing_id": (REG.get("sac_listings") or [L])[0],
             "proposed_at": soon(3),
             "place_name": "حي الياسمين، الرياض", "note": "معاينة التقاط"},
        ("PUT", "/api/users/me"): {"name": "Snap Buyer", "city": "الرياض",
                                   "language": "ar"},
        ("PUT", "/api/auth/me"): {"name": "Snap Buyer", "city": "الرياض"},
        ("POST", "/api/users/me/licence-declaration"):
            {"licence_type": "commercial", "licence_number": "SNAP123456",
             "country_code": "SA"},
        ("POST", "/api/collections/{collection_id}/items"):
            {"listing_id": (REG.get("sac_listings") or [L])[0]},
        ("POST", "/api/watches"): {"listing_id": (REG.get("sac_listings") or [L])[1]
                                   if len(REG.get("sac_listings") or []) > 1 else L},
        ("POST", "/api/price-alerts/{listing_id}"): {"target_price": 70000},
        ("PATCH", "/api/job-applications/{application_id}"): {"status": "shortlisted"},
        ("POST", "/api/chat/location-share"):
            {"receiver_id": REG.get("seller_id"), "lat": 24.7136, "lng": 46.6753,
             "duration_minutes": 30},
        ("POST", "/api/trust-circle/vouch"): {"vouched_id": REG.get("seller_id"),
                                              "user_id": REG.get("seller_id")},
        ("POST", "/api/notification-mutes"): {"scope": "listing", "target_id": L},
        ("POST", "/api/admin/banned-words"): {"word": "snapbannedcapture"},
        ("POST", "/api/shares/{share_id}/open"):
            {"visitor_id": "snap-visitor-1", "session_id": "snap-session-1",
             "platform": "web"},
        ("POST", "/api/referral/open"):
            {"code": REG.get("seller_referral_code") or "snap",
             "visitor_id": "snap-visitor-2", "session_id": "snap-session-2",
             "platform": "web"},
        ("PUT", "/api/listings/{listing_id}/moving-mode"):
            {"deadline": soon(14), "max_discount_pct": 20, "country_code": "SA"},
        ("PUT", "/api/listings/{listing_id}/haggle-rule"):
            {"max_discount_pct": 15, "auto_counter": True, "country_code": "SA"},
        ("POST", "/api/listings/{listing_id}/translate"): {"target_lang": "en"},
        ("POST", "/api/seller/bulk-import/preview"):
            {"rows": [{"title": "SNAP استيراد", "price": 1000, "category": "cars"}]},
        ("POST", "/api/seller/bulk-import/commit"):
            {"rows": [{"title": "SNAP استيراد", "price": 1000, "category": "cars"}]},
        ("POST", "/api/seller/scheduled-renew"):
            {"listing_id": (REG.get("sac_listings") or [L])[0], "run_at": soon(2)},
        ("POST", "/api/seller/showcase"):
            {"listing_ids": [L], "idempotency_key": "snap-showcase-1"},
        ("POST", "/api/users/me/cars/{car_id}/records"):
            {"payload": {"kind": "service", "title": "فحص دوري",
                         "mileage_km": 82000, "cost": 200, "currency": "SAR"}},
        ("POST", "/api/bundle-offers"):
            {"listing_ids": (REG.get("sac_listings") or [L, L])[2:4],
             "discount_percent": 10, "message": "عرض حزمة التقاط",
             "client_bundle_id": "snap-bundle-capture"},
        ("POST", "/api/listings/{listing_id}/deal-confirmation"):
            {"counterparty_id": REG.get("seller_id"), "final_price": 69000},
        ("POST", "/api/listings/{listing_id}/deal-receipt"):
            {"counterparty_id": REG.get("seller_id"), "final_price": 69000,
             "condition": "excellent"},
        ("POST", "/api/listings/{listing_id}/offer-to-interested"):
            {"discount_percent": 10},
        ("PUT", "/api/seller/bundle-preset"):
            {"tiers": {"2": 5, "3": 10}, "country_code": "SA"},
        ("POST", "/api/viewings/{viewing_id}/stake"): {"tier": 5},
        ("PATCH", "/api/admin/contact-messages/{message_id}"): {"status": "read"},
        ("POST", "/api/admin/listings/{lid}/reject"):
            {"reason_code": "misleading_info", "note": "رفض لقطة تجريبي"},
        ("POST", "/api/admin/team/grant-by-email"):
            {"email": "snap-third@example.com"},
        ("POST", "/api/analytics/events"):
            {"event": "page_view", "path": "/", "visitor_id": "snap-visitor-3",
             "session_id": "snap-session-3"},
    }
    if (m, p) in table:
        return table[(m, p)]
    if p == "/api/admin/feature-flags" and m == "PUT":
        return {"flags": {"image_search": True}}
    if p == "/api/admin/referrals/config" and m == "PUT":
        return {"enabled": True}
    if p == "/api/admin/theme" and m == "POST":
        return {"primary_color": "#0a7d4f"}
    if p.startswith("/api/admin/") and m in ("PUT", "POST") and p.endswith("/config"):
        return {"enabled": True}
    return None


def classify(route):
    p, m = route["path"], route["method"]
    if m == "WEBSOCKET":
        return "websocket"
    if "/api/cron/" in p:
        return "cron"
    if re.search(r"/auth/(google|apple|x|snapchat)(/|$)", p):
        return "external_provider_oauth"
    if p.startswith("/api/ai/") or p in ("/api/listings/quality-score",):
        return "external_provider_ai"
    if p in ("/api/media/upload", "/api/ai/transcribe", "/api/ai/image-search",
             "/api/locations/admin/import", "/api/users/me/kyc"):
        return "upload_multipart"
    if p in ("/api/cloudinary/signature", "/api/media/storage/status",
             "/api/geo/reverse", "/api/push/test", "/api/admin/digest/test",
             "/api/seo/indexnow/resubmit-all", "/api/listings/{listing_id}/masked-call",
             "/api/auth/phone-verification/start",
             "/api/auth/phone-verification/confirm",
             "/api/listings/{listing_id}/translate",
             "/api/admin/media-cleanup/scan",
             "/api/push/web/vapid-public-key"):
        return "external_provider"
    if m == "DELETE" or p in (
            "/api/auth/logout", "/api/auth/sessions/logout-all",
            "/api/auth/request-account-deletion", "/api/admin/listings/bulk-delete",
            "/api/admin/demo-listings", "/api/admin/media-cleanup/delete") \
            or re.search(r"/admin/users/\{uid\}/ban$|data-integrity/(fix|repair|rollback)$", p) \
            or p in ("/api/locations/admin/import-seed",
                     "/api/admin/kyc/purge-expired"):
        return "destructive"
    return "captured"


def order_key(route):
    p, m = route["path"], route["method"]
    cls = classify(route)
    if m in ("GET", "API_ROUTE", "HEAD"):
        tier = 0
    elif m == "WEBSOCKET":
        tier = 2
    elif m == "DELETE":
        tier = 4
    elif cls in ("destructive",) or p in (
            "/api/auth/reset-password", "/api/auth/mfa/disable",
            "/api/auth/mfa/enroll", "/api/auth/mfa/enroll/verify"):
        tier = 5
    elif p.startswith("/api/admin/"):
        tier = 3  # admin writes after user writes (config toggles etc.)
    else:
        tier = 1
    # pause before resume; mfa before logout/logout-all (session revoke)
    sub = 0 if p.endswith("/pause") else 1 if p.endswith("/resume") else 0
    if tier == 5:
        sub = 0 if "/mfa/" in p else 2 if "logout" in p else 1
    if p.endswith("/buy-now"):
        sub = 2  # room/messages needs the auction still active
    if "/records/" in p and m == "DELETE":
        sub = -1  # before the car itself is deleted
    return (tier, sub, p, m)


def build_request(route):
    m, p = route["method"], route["path"]
    url = re.sub(r"\{(\w+)(?::path)?\}",
                 lambda mm: str(param_value(route, mm.group(1))), p)
    op = OPENAPI.get("paths", {}).get(p, {}).get(
        "get" if m == "API_ROUTE" else m.lower(), {})
    params = {}
    for prm in op.get("parameters", []):
        if prm.get("in") != "query":
            continue
        name = prm["name"]
        if name in QUERY_VALUES:
            params[name] = QUERY_VALUES[name]
        elif name == "token" and "/cars/" in p:
            params[name] = REG.get("car_share_token") or "snap-dummy"
        elif name == "ids":
            params[name] = REG.get("listing_id") or DUMMY
        elif name == "listing_id":
            params[name] = REG.get("listing_id") or DUMMY
        elif name == "other_user_id":
            params[name] = REG.get("seller_id") or DUMMY
        elif name == "role":
            params[name] = "buyer"
        elif name == "resource_type":
            params[name] = "image"
        elif name == "folder":
            params[name] = "listings"
        elif prm.get("required"):
            params[name] = synth(prm.get("schema", {}), name)
    if p in ("/api/locations/admin/import", "/api/locations/admin/import-seed"):
        params["country"] = "BH"
    if p in ("/api/barter/matches", "/api/barter/swap-chains"):
        params["listing_id"] = REG.get("barter_id") or DUMMY
    if p == "/api/search/history" and route["method"] == "DELETE":
        params["all"] = "true"
    if p == "/api/job-applications/{application_id}":
        params["status"] = "viewed"
    if p == "/api/locations/children":
        params.setdefault("country_code", "SA")
    if "country_code" not in params and p.startswith(("/api/listings", "/api/auctions",
                                                      "/api/search", "/api/deals",
                                                      "/api/barter", "/api/market",
                                                      "/api/discovery", "/api/agent",
                                                      "/api/seo", "/api/meta")):
        params["country_code"] = "SA"
    headers = {}
    actor = actor_for(route)
    if actor != "guest":
        headers.update(ACTORS.get(actor, {}))
    if "/api/cron/" in p:
        headers["X-Cron-Secret"] = os.environ["CRON_SECRET"]
        actor = "cron"
    kwargs = {"params": params, "headers": headers}
    if m in ("POST", "PUT", "PATCH", "DELETE"):
        override = body_overrides(route)
        body = override
        content = (op.get("requestBody") or {}).get("content") or {}
        if body is None and content:
            if "application/json" in content:
                body = synth(content["application/json"].get("schema", {}))
            elif "multipart/form-data" in content:
                schema = content["multipart/form-data"].get("schema", {})
                fields = synth(schema)
                files = {}
                data = {}
                for k, v in (fields.items() if isinstance(fields, dict) else []):
                    if isinstance(v, (dict, list)):
                        continue
                    data[k] = str(v)
                files["file"] = ("snap.txt", b"snapshot", "text/plain")
                kwargs["files"] = files
                kwargs["data"] = data
                body = None
            elif "application/x-www-form-urlencoded" in content:
                fields = synth(content["application/x-www-form-urlencoded"].get("schema", {}))
                kwargs["data"] = {k: str(v) for k, v in
                                  (fields.items() if isinstance(fields, dict) else [])}
                body = None
        if body is not None:
            kwargs["json"] = body
    return url, kwargs, actor


def capture_websocket(c, route):
    url, _, actor = build_request(route)
    token = ACTORS.get("buyer", {}).get("Authorization", "").replace("Bearer ", "")
    sep = "&" if "?" in url else "?"
    full = f"{url}{sep}token={token}&country_code=SA"
    entry = {"method": "WEBSOCKET", "path": route["path"], "phase": route["phase"],
             "actor": "buyer", "capture_class": "websocket"}
    try:
        with c.websocket_connect(full) as ws:
            entry["status"] = 101
            entry["accepted"] = True
            result = {}

            def _recv():
                try:
                    result["frame"] = ws.receive_json()
                except Exception as e:  # noqa: BLE001
                    result["error"] = type(e).__name__

            t = threading.Thread(target=_recv, daemon=True)
            t.start()
            t.join(timeout=3)
            if "frame" in result:
                entry["first_frame_shape"] = shape(result["frame"])
            elif "error" in result:
                entry["first_frame_error"] = result["error"]
            else:
                entry["first_frame"] = "none_within_3s"
    except Exception as e:  # noqa: BLE001
        entry["status"] = getattr(e, "code", None) or 0
        entry["accepted"] = False
        entry["error"] = type(e).__name__
    entry["content_type"] = None
    return entry


def main():
    global OPENAPI, SCHEMAS
    routes_doc = json.load(open(os.path.join(ROOT, "workers/contracts/routes.json")))
    routes = routes_doc["routes"]
    # routes.json is the inventory of record (583 at task start; a
    # concurrent Phase-0 slice extended it to 609 mid-run) — capture
    # every route it lists, exactly once.
    assert len(routes) == routes_doc.get("count", len(routes))
    OPENAPI = server.app.openapi()
    SCHEMAS = OPENAPI.get("components", {}).get("schemas", {})

    entries = []
    with TestClient(server.app, raise_server_exceptions=False) as c:
        seed(c)
        for route in sorted(routes, key=order_key):
            if route["method"] == "WEBSOCKET":
                entries.append(capture_websocket(c, route))
                continue
            url, kwargs, actor = build_request(route)
            method = "GET" if route["method"] == "API_ROUTE" else route["method"]
            entry = {"method": route["method"], "path": route["path"],
                     "phase": route["phase"], "actor": actor,
                     "capture_class": classify(route)}
            try:
                resp = c.request(method, url, follow_redirects=False, **kwargs)
                entry["status"] = resp.status_code
                entry["content_type"] = (resp.headers.get("content-type") or "") \
                    .split(";")[0] or None
                loc = normalized_location(resp)
                if loc:
                    entry["location"] = loc
                entry["response_shape"] = response_shape(resp)
            except Exception as e:  # noqa: BLE001
                entry["status"] = 0
                entry["content_type"] = None
                entry["error"] = f"{type(e).__name__}: {normalize_text(str(e), 160)}"
            entries.append(entry)

    entries.sort(key=lambda e: (e["phase"], e["path"], e["method"]))
    out_dir = os.path.join(ROOT, "workers/contracts/snapshots")
    os.makedirs(out_dir, exist_ok=True)
    by_phase = collections.defaultdict(list)
    for e in entries:
        by_phase[e["phase"]].append(e)
    index = {"generated_by": "workers/scripts/capture_snapshots.py",
             "source_routes": "workers/contracts/routes.json",
             "total": len(entries), "phases": {}}
    for phase in sorted(by_phase):
        items = by_phase[phase]
        doc = {"phase": phase, "count": len(items), "entries": items}
        path = os.path.join(out_dir, f"phase{phase}.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, sort_keys=True, indent=1)
            f.write("\n")
        index["phases"][str(phase)] = {
            "count": len(items),
            "status_classes": dict(sorted(collections.Counter(
                f"{e['status'] // 100}xx" if e["status"] else "error"
                for e in items).items())),
            "capture_classes": dict(sorted(collections.Counter(
                e["capture_class"] for e in items).items())),
        }
    index["status_classes"] = dict(sorted(collections.Counter(
        f"{e['status'] // 100}xx" if e["status"] else "error"
        for e in entries).items()))
    index["capture_classes"] = dict(sorted(collections.Counter(
        e["capture_class"] for e in entries).items()))
    with open(os.path.join(out_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, sort_keys=True, indent=1)
        f.write("\n")
    print(json.dumps(index, ensure_ascii=False, indent=1))
    bad = [e for e in entries if e["status"] >= 500 or e["status"] == 0]
    print(f"5xx/error: {len(bad)}", file=sys.stderr)
    for e in bad:
        print(" ", e["method"], e["path"], e["status"],
              e.get("error", ""), file=sys.stderr)


if __name__ == "__main__":
    main()
