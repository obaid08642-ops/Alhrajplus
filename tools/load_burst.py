#!/usr/bin/env python3
"""Same-second burst load harness (Axis C, 2026-12-12).

Fires N mixed requests (browse/search/chat/post/delete) released at one
epoch from several client processes (one process cannot hold 4000
sockets under a 4096 fd limit, and a single client process would
measure itself). Connections are pre-warmed keep-alive so the burst
measures the server, not TCP handshakes -- note this is *kinder* than
4000 cold clients; a cold-connection storm is a separate, harsher test
that belongs on isolated hardware.

Prereqs (local only, never production):
  mongod --dbpath <scratch>/db --port 27099 --fork --logpath <scratch>/mongod.log
  cd backend && MONGO_URL=mongodb://127.0.0.1:27099 DB_NAME=shaary_burst \
    APP_ENV=test MAX_INFLIGHT_PER_WORKER=64 MONGO_MAX_POOL_SIZE=10 \
    RATE_LIMIT_LISTINGS=1000000 RATE_LIMIT_CHAT_WRITE=1000000 \
    RATE_LIMIT_AUTH=1000000 RATE_LIMIT_PUBLIC_READ=1000000 \
    uvicorn server:app --port 8124 --workers 2 --timeout-keep-alive 30
Run: python tools/load_burst.py --total 4000 --procs 8 --state <scratch>/state.json
Mix: browse 40% search 25% chat 15% post 10% delete 10% (write-heavy
on purpose: 35% writes is far above a real marketplace minute).
"""
import argparse
import asyncio
import copy
import json
import os
import random
import subprocess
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
    os.environ.get("LOAD_BASE", "http://127.0.0.1:8124"))
MONGO = assert_loopback_mongo_uri(
    os.environ.get("LOAD_MONGO", "mongodb://127.0.0.1:27099"))
DB = os.environ.get("LOAD_DB", "shaary_burst")
MIX = [("browse", 0.40), ("search", 0.25), ("chat", 0.15),
       ("post", 0.10), ("delete", 0.10)]
CARS = [("تويوتا", "كامري"), ("هيونداي", "النترا"), ("نيسان", "باترول"),
        ("كيا", "سيراتو"), ("فورد", "توروس"), ("شيفروليه", "تاهو")]
CITIES = {"SA": ["الرياض", "جدة", "الدمام", "مكة", "المدينة", "الخبر"],
          "EG": ["القاهرة", "الجيزة", "الإسكندرية", "المنصورة", "طنطا"]}
LISTING_BODY = {
    "title": "تويوتا كامري 2020", "description": "سيارة بحالة ممتازة للفحص",
    "price": 75000, "category": "cars", "subcategory": "cars_used",
    "custom_fields": {"make": "تويوتا", "model": "كامري", "year": 2020,
                      "transmission": "automatic", "fuel_type": "petrol",
                      "condition": "excellent", "seller_type": "individual"},
    "city": "الرياض", "show_phone": False,
    "defects_declaration": {"status": "none_declared", "items": []},
}


async def seed(state_path: str, deletable_needed: int):
    random.seed(42)
    db = AsyncIOMotorClient(MONGO)[DB]
    async with httpx.AsyncClient(base_url=BASE, timeout=60,
                                 trust_env=False) as client:
        users = []
        for i in range(60):
            cc = "SA" if i % 2 == 0 else "EG"
            r = await client.post("/api/auth/register", json={
                "name": f"Burst {i}", "email": f"burst{i}@example.com",
                "password": "StrongPass@123",
                "phone": f"5{20000000 + i}" if cc == "SA" else f"10{20000000 + i}",
                "country_code": cc})
            if r.status_code != 200:
                r = await client.post("/api/auth/login", json={
                    "email": f"burst{i}@example.com",
                    "password": "StrongPass@123"})
            assert r.status_code == 200, (r.status_code, r.text[:200])
            users.append({"cc": cc, "token": r.json()["access_token"],
                          "id": r.json()["user"]["id"]})
        if await db.listings.count_documents({}) < 3000:
            r = await client.post(
                "/api/listings", json=LISTING_BODY,
                headers={"Authorization": f"Bearer {users[0]['token']}"})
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
                d["user_id"] = random.choice(
                    [u for u in users if u["cc"] == cc])["id"]
                if isinstance(d.get("custom_fields"), dict):
                    d["custom_fields"].update(
                        {"make": make, "model": model, "year": year})
                if "search_blob" in d:
                    d["search_blob"] = (
                        f"{d['title']} {make} {model} {d['city']}").lower()
                if "slug" in d:
                    d["slug"] = f"burst-{i}-{d['id'][:8]}"
                docs.append(d)
            await db.listings.insert_many(docs)
        # Deletable pool: fresh clones owned round-robin, tagged so a
        # rerun tops the pool up instead of re-deleting the same rows.
        have = await db.listings.count_documents({"load_del": True})
        if have < deletable_needed:
            template = await db.listings.find_one({"country_code": "SA"})
            docs = []
            for i in range(deletable_needed - have):
                owner = users[i % len(users)]
                d = copy.deepcopy(template)
                d.pop("_id", None)
                d["id"] = uuid.uuid4().hex
                d["title"] = f"إعلان حذف حمل {i}"
                d["country_code"] = owner["cc"]
                d["city"] = CITIES[owner["cc"]][0]
                d["user_id"] = owner["id"]
                d["load_del"] = True
                if "slug" in d:
                    d["slug"] = f"burst-del-{d['id'][:12]}"
                docs.append(d)
            await db.listings.insert_many(docs)
        deletable = [{"id": d["id"], "user_id": d["user_id"]}
                     async for d in db.listings.find(
                         {"load_del": True},
                         {"id": 1, "user_id": 1}).limit(deletable_needed)]
        total = await db.listings.count_documents({})
    state = {"users": users, "deletable": deletable}
    with open(state_path, "w") as f:
        json.dump(state, f)
    print(f"seeded users={len(users)} listings={total} "
          f"deletable={len(deletable)}")
    return state


def build_plan(total: int, state: dict, seed_no: int):
    """Deterministic mixed plan; delete items consume unique rows."""
    rnd = random.Random(seed_no)
    counts, acc = {}, 0
    for kind, frac in MIX:
        counts[kind] = int(total * frac)
        acc += counts[kind]
    counts["browse"] += total - acc
    by_id = {u["id"]: u for u in state["users"]}
    plan = []
    dels = list(state["deletable"])
    rnd.shuffle(dels)
    assert len(dels) >= counts["delete"], "deletable pool too small"
    for d in dels[:counts["delete"]]:
        plan.append(("delete", by_id[d["user_id"]], d["id"]))
    for kind in ("browse", "search", "chat", "post"):
        for _ in range(counts[kind]):
            plan.append((kind, rnd.choice(state["users"]), None))
    rnd.shuffle(plan)
    return plan


async def fire_one(client, kind, user, arg, out, t_start):
    h = {"Authorization": f"Bearer {user['token']}"}
    cc = user["cc"]
    t0 = time.monotonic()
    try:
        if kind == "browse":
            r = await client.get("/api/listings", params={
                "country_code": cc, "category": "cars", "limit": 20})
        elif kind == "search":
            r = await client.get("/api/listings", params={
                "country_code": cc,
                "q": random.choice(["كامري", "النترا", "باترول",
                                    "تاهو", "سيراتو", "توروس"])})
        elif kind == "chat":
            r = await client.post("/api/chat/send", json={
                "receiver_id": arg, "text": "هل ما زال متاحًا؟"}, headers=h)
        elif kind == "post":
            body = dict(LISTING_BODY)
            body["title"] = f"إعلان حمل {uuid.uuid4().hex[:6]}"
            body["city"] = "الرياض" if cc == "SA" else "القاهرة"
            r = await client.post("/api/listings", json=body, headers=h)
        else:  # delete
            r = await client.request(
                "DELETE", f"/api/listings/{arg}", headers=h)
        out.append((kind, (time.monotonic() - t0) * 1000,
                    r.status_code, len(r.content),
                    (time.monotonic() - t_start) * 1000))
    except Exception as e:  # noqa: BLE001
        out.append((kind, (time.monotonic() - t0) * 1000,
                    type(e).__name__, 0,
                    (time.monotonic() - t_start) * 1000))


async def worker(idx, procs, total, state_path, start_epoch, out_path,
                 seed_no):
    with open(state_path) as f:
        state = json.load(f)
    plan = build_plan(total, state, seed_no)
    # Chat peers must share the sender's country.
    rnd = random.Random(seed_no + idx)
    mine = []
    for i, (kind, user, arg) in enumerate(plan):
        if i % procs != idx:
            continue
        if kind == "chat":
            peers = [u for u in state["users"]
                     if u["cc"] == user["cc"] and u["id"] != user["id"]]
            arg = rnd.choice(peers)["id"]
        mine.append((kind, user, arg))
    limits = httpx.Limits(max_connections=len(mine) + 50,
                          max_keepalive_connections=len(mine) + 50)
    timeout = float(os.environ.get("LOAD_TIMEOUT", "60"))
    async with httpx.AsyncClient(base_url=BASE, timeout=timeout,
                                 limits=limits, trust_env=False) as client:
        # Pre-warm one keep-alive connection per planned request.
        await asyncio.gather(*[
            client.get("/health") for _ in mine], return_exceptions=True)
        delay = start_epoch - time.time()
        if delay > 0:
            await asyncio.sleep(delay)
        out = []
        t_start = time.monotonic()
        await asyncio.gather(*[
            fire_one(client, k, u, a, out, t_start) for k, u, a in mine])
    with open(out_path, "w") as f:
        for row in out:
            f.write(json.dumps(row) + "\n")
    print(f"worker {idx}: {len(out)} done")


def pct(vals, p):
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * p / 100))] if vals else 0


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--total", type=int, default=4000)
    ap.add_argument("--procs", type=int, default=8)
    ap.add_argument("--state", required=True)
    ap.add_argument("--seed-no", type=int, default=7)
    ap.add_argument("--worker", type=int, default=-1)
    ap.add_argument("--start-epoch", type=float, default=0)
    ap.add_argument("--out", default="")
    ap.add_argument("--label", default="burst")
    args = ap.parse_args()
    if args.worker >= 0:
        await worker(args.worker, args.procs, args.total, args.state,
                     args.start_epoch, args.out, args.seed_no)
        return
    n_delete = int(args.total * 0.10) + 50
    await seed(args.state, n_delete)
    # Warm browse/search caches the way a live site would be warm.
    async with httpx.AsyncClient(base_url=BASE, timeout=60,
                                 trust_env=False) as client:
        for name, params in [
                ("browse-SA", {"country_code": "SA", "category": "cars"}),
                ("browse-EG", {"country_code": "EG", "category": "cars"}),
                ("search-SA", {"country_code": "SA", "q": "كامري"}),
                ("search-EG", {"country_code": "EG", "q": "كامري"})]:
            t0 = time.monotonic()
            r = await client.get("/api/listings", params=params)
            print(f"warm {name}: {r.status_code} "
                  f"{(time.monotonic() - t0) * 1000:.0f}ms "
                  f"cache={r.headers.get('x-cache')}")
    start_epoch = time.time() + 12
    procs, outs = [], []
    for i in range(args.procs):
        out = f"{args.state}.out{i}.jsonl"
        outs.append(out)
        procs.append(subprocess.Popen(
            [sys.executable, __file__, "--worker", str(i),
             "--procs", str(args.procs), "--total", str(args.total),
             "--state", args.state, "--start-epoch", str(start_epoch),
             "--out", out, "--seed-no", str(args.seed_no)]))
    t0 = time.monotonic()
    for p in procs:
        p.wait()
    wall = time.monotonic() - t0
    rows = []
    for out in outs:
        with open(out) as f:
            rows += [json.loads(line) for line in f]
    print(f"\n=== {args.label}: {args.total} same-second mixed, "
          f"{len(rows)} completed, wall incl. prewarm {wall:.1f}s")
    for kind in ("browse", "search", "chat", "post", "delete"):
        sel = [r for r in rows if r[0] == kind]
        if not sel:
            continue
        vals = [r[1] for r in sel]
        codes = {}
        for r in sel:
            codes[r[2]] = codes.get(r[2], 0) + 1
        ok = sum(1 for r in sel if isinstance(r[2], int) and r[2] < 300)
        print(f"  {kind:7s} n={len(sel):5d} ok={ok:5d} "
              f"p50={pct(vals, 50):7.0f}ms p95={pct(vals, 95):7.0f}ms "
              f"p99={pct(vals, 99):7.0f}ms max={max(vals):7.0f}ms "
              f"codes={codes}")
    done_by = [r[4] for r in rows]
    for horizon in (1000, 2000, 5000, 10000, 30000):
        print(f"  completed within {horizon // 1000}s: "
              f"{sum(1 for d in done_by if d <= horizon)}/{len(rows)}")
    # Recovery probe: first request after the burst.
    async with httpx.AsyncClient(base_url=BASE, timeout=60,
                                 trust_env=False) as client:
        t0 = time.monotonic()
        r = await client.get("/api/listings", params={
            "country_code": "SA", "category": "cars"})
        print(f"  recovery browse: {r.status_code} "
              f"{(time.monotonic() - t0) * 1000:.0f}ms "
              f"cache={r.headers.get('x-cache')}")


if __name__ == "__main__":
    asyncio.run(main())
