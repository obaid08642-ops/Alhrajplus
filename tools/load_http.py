#!/usr/bin/env python3
"""Real-HTTP load harness against a locally running backend + real Mongo.

Prereqs (local only):
  mongod --dbpath /tmp/mongodata --port 27099 --fork --logpath /tmp/mongod.log
  cd backend && MONGO_URL=mongodb://127.0.0.1:27099 DB_NAME=shaary_load \
    APP_ENV=test BACKGROUND_WORKER_MODE=off RATE_LIMIT_*=1000000 \
    uvicorn server:app --port 8123 --workers 2
Run: python tools/load_http.py 100,500,1000,5000 20
Seeds 30 users + 3000 listings (cloned from an API-created doc) once.
"""
import asyncio
import copy
import os
import random
import sys
import time
import uuid

import httpx
from motor.motor_asyncio import AsyncIOMotorClient

try:
    from load_guard import assert_loopback_http_base, assert_loopback_mongo_uri
except ImportError:  # python -m tools.<module> from repo root
    from tools.load_guard import assert_loopback_http_base, assert_loopback_mongo_uri

# Hard guard (tools/load_guard.py): loopback only, no override.
# LOAD_BASE/LOAD_MONGO pointed at production used to run as-is.
BASE = assert_loopback_http_base(
    os.environ.get("LOAD_BASE", "http://127.0.0.1:8123"))
MONGO = assert_loopback_mongo_uri(
    os.environ.get("LOAD_MONGO", "mongodb://127.0.0.1:27099"))
DB = os.environ.get("LOAD_DB", "shaary_load")
random.seed(42)
CARS = [("تويوتا", "كامري"), ("هيونداي", "النترا"), ("نيسان", "باترول"),
        ("كيا", "سيراتو"), ("فورد", "توروس"), ("شيفروليه", "تاهو")]
CITIES = {"SA": ["الرياض", "جدة", "الدمام", "مكة", "المدينة", "الخبر"],
          "EG": ["القاهرة", "الجيزة", "الإسكندرية", "المنصورة", "طنطا"]}


async def seed(client):
    db = AsyncIOMotorClient(MONGO)[DB]
    users = []
    for i in range(30):
        cc = "SA" if i % 2 == 0 else "EG"
        r = await client.post("/api/auth/register", json={
            "name": f"Load {i}", "email": f"load{i}@example.com",
            "password": "StrongPass@123",
            "phone": f"5{10000000 + i}" if cc == "SA" else f"10{10000000 + i}",
            "country_code": cc})
        if r.status_code != 200:  # rerun: login instead
            r = await client.post("/api/auth/login", json={
                "email": f"load{i}@example.com", "password": "StrongPass@123"})
        assert r.status_code == 200, (r.status_code, r.text[:200])
        users.append((cc, r.json()["access_token"], r.json()["user"]["id"]))
    existing = await db.listings.count_documents({})
    if existing < 3000:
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
        template = await db.listings.find_one({"id": r.json()["id"]})
        docs = []
        for i in range(3000):
            d = copy.deepcopy(template)
            cc = "SA" if i % 3 else "EG"
            make, model = random.choice(CARS)
            year = random.randint(2015, 2024)
            d.pop("_id", None)
            d["id"] = uuid.uuid4().hex
            d["title"] = f"{make} {model} {year} رقم {i}"
            d["price"] = random.randint(15000, 250000)
            d["country_code"] = cc
            d["city"] = random.choice(CITIES[cc])
            d["user_id"] = random.choice([u for u in users if u[0] == cc])[2]
            cat = random.choices(
                ["cars", "real_estate", "phones", "electronics", "furniture",
                 "fashion", "jobs", "services"],
                weights=[30, 15, 15, 10, 10, 8, 7, 5])[0]
            d["category"] = cat
            if cat != "cars":
                d["subcategory"] = cat
            if isinstance(d.get("custom_fields"), dict):
                d["custom_fields"].update({"make": make, "model": model, "year": year})
            if "search_blob" in d:
                d["search_blob"] = f"{d['title']} {make} {model} {d['city']}".lower()
            if "slug" in d:
                d["slug"] = f"load-{i}-{d['id'][:8]}"
            docs.append(d)
        await db.listings.insert_many(docs)
    ids = [(d["id"], d["country_code"]) async for d in
           db.listings.find({}, {"id": 1, "country_code": 1}).limit(3000)]
    print(f"seeded users={len(users)} listings={await db.listings.count_documents({})}")
    return users, ids


async def vu(client, users, ids, duration, stats, think=0.0, ramp=0.0):
    # LOAD_RAMP_S (load-verify 2026-12-12): without a ramp every VU
    # fires its first request in the same instant, so a "sustained
    # think-time" stage is really a same-second burst + tail. Stagger
    # first requests uniformly over `ramp` seconds for sustained load;
    # ramp=0 keeps the old burst behaviour.
    if ramp:
        await asyncio.sleep(random.uniform(0, ramp))
    end = time.monotonic() + duration
    while time.monotonic() < end:
        roll = random.random()
        cc, token, uid = random.choice(users)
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
                    "country_code": cc,
                    "q": random.choice(["كامري", "النترا", "باترول", "تاهو", "سيراتو", "توروس"])})
            elif roll < 0.80:
                kind = "detail"
                lid, lcc = random.choice(ids)
                r = await client.get(f"/api/listings/{lid}", params={"country_code": lcc})
            elif roll < 0.88:
                kind = "categories"
                # Home shape (Phase 2 summary payload), as real
                # home clients now request.
                r = await client.get("/api/meta/categories", params={"country_code": cc, "view": "summary"})
            elif roll < 0.94:
                kind = "chat"
                peer = random.choice(
                    [u for u in users if u[0] == cc and u[2] != uid])
                r = await client.post("/api/chat/send", json={
                    "receiver_id": peer[2], "text": "هل ما زال متاحًا؟"}, headers=h)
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
            stats.setdefault(kind, []).append(((time.monotonic() - t0) * 1000, r.status_code))
        except Exception as e:  # noqa: BLE001
            stats.setdefault("exception", []).append(
                ((time.monotonic() - t0) * 1000, type(e).__name__))
        if think:
            await asyncio.sleep(random.uniform(0, think))


def pct(vals, p):
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * p / 100))] if vals else 0


async def main():
    stages = [int(x) for x in (sys.argv[1] if len(sys.argv) > 1 else "100,500").split(",")]
    duration = float(sys.argv[2]) if len(sys.argv) > 2 else 20
    think = float(sys.argv[3]) if len(sys.argv) > 3 else 0.0
    limits = httpx.Limits(max_connections=6000, max_keepalive_connections=2000)
    _timeout = float(os.environ.get("LOAD_TIMEOUT", "60"))
    async with httpx.AsyncClient(base_url=BASE, timeout=_timeout, limits=limits, trust_env=False) as client:
        users, ids = await seed(client)
        for name, url, params in [
                ("browse", "/api/listings", {"country_code": "SA", "category": "cars"}),
                ("search", "/api/listings", {"country_code": "SA", "q": "كامري"}),
                ("detail", f"/api/listings/{ids[0][0]}", {"country_code": ids[0][1]}),
                ("categories-summary", "/api/meta/categories", {"country_code": "SA", "view": "summary"}),
                ("categories-full", "/api/meta/categories", {"country_code": "SA"})]:
            t0 = time.monotonic(); r = await client.get(url, params=params)
            print(f"warm {name}: {r.status_code} {(time.monotonic()-t0)*1000:.0f}ms bytes={len(r.content)}")
        warm = {}
        await asyncio.gather(*[vu(client, users, ids, 3, warm) for _ in range(50)])
        print("warmup", {k: len(v) for k, v in warm.items()})
        for n in stages:
            stats = {}
            t0 = time.monotonic()
            ramp = float(os.environ.get("LOAD_RAMP_S", "0"))
            await asyncio.gather(*[vu(client, users, ids, duration, stats,
                                      think, ramp)
                                   for _ in range(n)])
            wall = time.monotonic() - t0
            total = sum(len(v) for v in stats.values())
            errs = sum(1 for v in stats.values() for _, s in v
                       if not isinstance(s, int) or s >= 500)
            print(f"\n=== {n} VU x {duration:.0f}s think={think}: {total} req, "
                  f"{total/wall:.0f} rps, 5xx/exc={errs} ({100*errs/max(total,1):.2f}%)")
            for kind in sorted(stats):
                vals = [d for d, _ in stats[kind]]
                codes = {}
                for _, s in stats[kind]:
                    codes[s] = codes.get(s, 0) + 1
                print(f"  {kind:10s} n={len(vals):6d} p50={pct(vals,50):7.0f}ms "
                      f"p95={pct(vals,95):7.0f}ms p99={pct(vals,99):7.0f}ms codes={codes}")


if __name__ == "__main__":
    asyncio.run(main())
