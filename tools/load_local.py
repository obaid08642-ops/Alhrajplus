#!/usr/bin/env python3
"""Local load/simulation harness (no production, no real Mongo).

Boots the real FastAPI app in-process against mongomock-motor, seeds
realistic listings (cloned from an API-created document), then runs a
concurrent virtual-user ladder: browse / search / detail / categories /
post / chat-send mix. Reports per-stage rps, p50/p95/p99, error rate.

Caveat: mongomock is single-process in-memory Python — absolute numbers
are a LOWER bound vs real Mongo + multiple uvicorn workers; relative
bottlenecks (which endpoint degrades first) are the signal.

Run: ~/workspace/.tools/shaary-venv/bin/python tools/load_local.py [stages]
  e.g. tools/load_local.py 100,500,1000,5000
"""
import asyncio
import copy
import os
import random
import statistics
import sys
import time
import uuid

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "shaary_load_local")
os.environ.setdefault("ADMIN_EMAIL", "load-admin@example.com")
os.environ.setdefault("ADMIN_PASSWORD", "LoadAdmin@123")
os.environ.setdefault("BACKGROUND_WORKER_MODE", "off")
os.environ.setdefault("CRON_SECRET", "load-cron-secret")
for _k in ("AUTH", "LISTINGS", "CONTACT", "ANALYTICS", "SUPPORT", "WATCHES",
           "GEO", "VERIFY", "ADMIN", "AI", "AGENT", "PRICE_STATS",
           "LISTING_EVENT", "LOCATION_SHARE", "MASKED_CALL", "BUY_REQUEST",
           "CHAT_READ", "CHAT_WRITE", "PRIVATE_READ", "USER_DELETE",
           "SEO_PAGE", "PUBLIC_READ", "PRIVATE_WRITE", "VIEWINGS",
           "RISK_PREVIEW", "ADJACENT"):
    os.environ.setdefault(f"RATE_LIMIT_{_k}", "1000000")

BACKEND = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend")
sys.path.insert(0, os.path.abspath(BACKEND))

import motor.motor_asyncio as _motor  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

_motor.AsyncIOMotorClient = AsyncMongoMockClient

import server  # noqa: E402
import locations_core  # noqa: E402
import httpx  # noqa: E402

random.seed(42)
CARS = [("تويوتا", "كامري"), ("هيونداي", "النترا"), ("نيسان", "باترول"),
        ("كيا", "سيراتو"), ("فورد", "توروس"), ("شيفروليه", "تاهو")]
CITIES_SA = ["الرياض", "جدة", "الدمام", "مكة", "المدينة", "الخبر"]
CITIES_EG = ["القاهرة", "الجيزة", "الإسكندرية", "المنصورة", "طنطا"]


async def seed(client):
    nodes = locations_core.load_seed_nodes()
    await server.db.locations.insert_many(nodes)

    async def _noop(db, country=None):
        return {"inserted": 0, "updated": 0, "skipped_admin_edited": 0}
    locations_core.import_seed = _noop

    users = []
    for i in range(30):
        cc = "SA" if i % 2 == 0 else "EG"
        r = await client.post("/api/auth/register", json={
            "name": f"Load {i}", "email": f"load{i}@example.com",
            "password": "StrongPass@123",
            "phone": f"5{10000000 + i}" if cc == "SA" else f"10{10000000 + i}",
            "country_code": cc})
        assert r.status_code == 200, (r.status_code, r.text[:200])
        users.append((cc, r.json()["access_token"], r.json()["user"]["id"]))

    # One real listing via API as the clone template.
    r = await client.post("/api/listings", json={
        "title": "تويوتا كامري 2020", "description": "سيارة بحالة ممتازة للفحص",
        "price": 75000, "category": "cars", "subcategory": "cars_used",
        "custom_fields": {"make": "تويوتا", "model": "كامري", "year": 2020,
                          "transmission": "automatic", "fuel_type": "petrol",
                          "condition": "excellent", "seller_type": "individual"},
        "city": "الرياض", "show_phone": False,
        "defects_declaration": {"status": "none_declared", "items": []},
    }, headers={"Authorization": f"Bearer {users[0][1]}"})
    assert r.status_code == 200, (r.status_code, r.text[:300])
    template = (await server.db.listings.find_one({"id": r.json()["id"]})
                or await server.db.listings.find_one({"title": "تويوتا كامري 2020"}))
    assert template, "template listing doc not found"

    docs, ids = [], []
    for i in range(3000):
        d = copy.deepcopy(template)
        cc = "SA" if i % 3 else "EG"
        make, model = random.choice(CARS)
        year = random.randint(2015, 2024)
        d["_id"] = uuid.uuid4().hex
        d["id"] = d["_id"]
        d["title"] = f"{make} {model} {year} رقم {i}"
        d["price"] = random.randint(15000, 250000)
        d["country_code"] = cc
        d["city"] = random.choice(CITIES_SA if cc == "SA" else CITIES_EG)
        seller = random.choice([u for u in users if u[0] == cc])
        for k in ("seller_id", "user_id", "owner_id"):
            if k in d:
                d[k] = seller[2]
        if isinstance(d.get("custom_fields"), dict):
            d["custom_fields"].update({"make": make, "model": model, "year": year})
        if "search_blob" in d:
            d["search_blob"] = f"{d['title']} {make} {model} {d['city']}".lower()
        docs.append(d)
        ids.append((d["_id"], cc))
    await server.db.listings.insert_many(docs)
    print(f"seeded locations={len(nodes)} users={len(users)} listings={len(docs) + 1}")
    return users, ids


async def vu(client, users, ids, duration, stats):
    end = time.monotonic() + duration
    while time.monotonic() < end:
        roll = random.random()
        cc, token, _uid = random.choice(users)
        h = {"Authorization": f"Bearer {token}"}
        t0 = time.monotonic()
        try:
            if roll < 0.35:
                kind = "browse"
                r = await client.get("/api/listings", params={
                    "country_code": cc, "category": "cars", "limit": 20})
            elif roll < 0.55:
                kind = "search"
                r = await client.get("/api/listings", params={
                    "country_code": cc, "q": random.choice(["كامري", "النترا", "باترول"])})
            elif roll < 0.80:
                kind = "detail"
                lid, lcc = random.choice(ids)
                r = await client.get(f"/api/listings/{lid}", params={"country_code": lcc})
            elif roll < 0.88:
                kind = "categories"
                r = await client.get("/api/meta/categories", params={"country_code": cc})
            elif roll < 0.94:
                kind = "chat"
                peer = random.choice([u for u in users if u[0] == cc])
                r = await client.post("/api/chat/send", json={
                    "receiver_id": peer[2], "text": "هل ما زال متاحًا؟",
                    "client_msg_id": uuid.uuid4().hex}, headers=h)
            else:
                kind = "post"
                r = await client.post("/api/listings", json={
                    "title": f"إعلان حمل {uuid.uuid4().hex[:6]}",
                    "description": "وصف إعلان اختبار حمل محلي",
                    "price": 50000, "category": "cars", "subcategory": "cars_used",
                    "custom_fields": {"make": "تويوتا", "model": "كامري", "year": 2021,
                                      "transmission": "automatic", "fuel_type": "petrol",
                                      "condition": "good", "seller_type": "individual"},
                    "city": "الرياض" if cc == "SA" else "القاهرة",
                    "show_phone": False,
                    "defects_declaration": {"status": "none_declared", "items": []},
                }, headers=h)
            dt = (time.monotonic() - t0) * 1000
            stats.setdefault(kind, []).append((dt, r.status_code))
        except Exception as e:  # noqa: BLE001
            dt = (time.monotonic() - t0) * 1000
            stats.setdefault("exception", []).append((dt, repr(e)[:80]))


def pct(vals, p):
    if not vals:
        return 0
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * p / 100))]


async def main():
    stages = [int(x) for x in (sys.argv[1] if len(sys.argv) > 1 else "100,500,1000").split(",")]
    duration = float(sys.argv[2]) if len(sys.argv) > 2 else 20
    transport = httpx.ASGITransport(app=server.app)
    async with server.app.router.lifespan_context(server.app):
        async with httpx.AsyncClient(transport=transport, base_url="http://load",
                                     timeout=60) as client:
            users, ids = await seed(client)
            # warm single-request latencies
            for name, coro in [
                ("browse", client.get("/api/listings", params={"country_code": "SA", "category": "cars"})),
                ("search", client.get("/api/listings", params={"country_code": "SA", "q": "كامري"})),
                ("detail", client.get(f"/api/listings/{ids[0][0]}", params={"country_code": ids[0][1]})),
            ]:
                t0 = time.monotonic(); r = await coro
                print(f"warm {name}: {r.status_code} {(time.monotonic()-t0)*1000:.0f}ms bytes={len(r.content)}")
            warm = {}
            await asyncio.gather(*[vu(client, users, ids, 3, warm) for _ in range(20)])
            print("warmup done", {k: len(v) for k, v in warm.items()})
            for n in stages:
                stats = {}
                t0 = time.monotonic()
                await asyncio.gather(*[vu(client, users, ids, duration, stats)
                                       for _ in range(n)])
                wall = time.monotonic() - t0
                total = sum(len(v) for v in stats.values())
                errs = sum(1 for v in stats.values() for _, s in v
                           if not isinstance(s, int) or s >= 500)
                print(f"\n=== {n} VU x {duration:.0f}s: {total} req, {total/wall:.0f} rps, "
                      f"5xx/exc={errs} ({100*errs/max(total,1):.2f}%)")
                for kind in sorted(stats):
                    vals = [d for d, _ in stats[kind]]
                    codes = {}
                    for _, s in stats[kind]:
                        codes[s] = codes.get(s, 0) + 1
                    print(f"  {kind:10s} n={len(vals):6d} p50={pct(vals,50):7.0f}ms "
                          f"p95={pct(vals,95):7.0f}ms p99={pct(vals,99):7.0f}ms codes={codes}")


if __name__ == "__main__":
    asyncio.run(main())
