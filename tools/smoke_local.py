#!/usr/bin/env python3
"""Local live-smoke harness (no production, no real Mongo).

Boots the real FastAPI app in-process against mongomock-motor
(in-memory Mongo), runs the DEPLOY-RUNBOOK smoke checklist as far as
it can run locally, and prints PASS/FAIL per check. Exit 1 on failure.

Requires: pip install mongomock-motor (dev only, not in requirements).
Run:  ~/workspace/.tools/alhraj-venv/bin/python tools/smoke_local.py
"""
import os
import sys
import uuid

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "haraj_smoke_local")

BACKEND = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend")
sys.path.insert(0, os.path.abspath(BACKEND))

# Patch Motor BEFORE importing server so every captured db handle
# (including the locations router built at import time) is the mock.
import motor.motor_asyncio as _motor  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

_motor.AsyncIOMotorClient = AsyncMongoMockClient

import server  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

# mongomock ReplaceOne upserts are O(n^2); re-upserting the full 9.3k-node
# seed at startup would block the loop for minutes (real Mongo bulk_write
# is fine). Pre-seed with insert_many and stub the startup re-import;
# import_nodes itself is exercised on a subset below.
import asyncio  # noqa: E402
import locations_core  # noqa: E402


async def _preseed():
    nodes = locations_core.load_seed_nodes()
    await server.db.locations.insert_many(nodes)
    return len(nodes)


_SEEDED = asyncio.run(_preseed())


async def _noop_import(db, country=None):
    return {"inserted": 0, "updated": 0, "skipped_admin_edited": 0}


locations_core.import_seed = _noop_import

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    return ok


def main():
    suffix = uuid.uuid4().hex[:8]
    check("locations preseed (insert_many)", _SEEDED > 9000, f"n={_SEEDED}")

    async def _import_subset():
        nodes = locations_core.load_seed_nodes("BH")[:50]
        counts = await locations_core.import_nodes(server.db, nodes)
        # admin-edited node must be skipped, never overwritten
        victim = dict(nodes[0])
        await server.db.locations.update_one(
            {"_id": victim["_id"]}, {"$set": {"admin_edited": True, "name_ar": "معدّل"}})
        counts2 = await locations_core.import_nodes(server.db, [victim])
        doc = await server.db.locations.find_one({"_id": victim["_id"]})
        return counts, counts2, doc.get("name_ar")

    _c1, _c2, _name = asyncio.run(_import_subset())
    check("import_nodes bulk upsert subset", _c1["updated"] == 50, str(_c1))
    check("import_nodes skips admin_edited",
          _c2["skipped_admin_edited"] == 1 and _name == "معدّل", f"{_c2} {_name}")

    with TestClient(server.app, raise_server_exceptions=False) as c:
        # --- health / readiness ---
        r = c.get("/health")
        check("health", r.status_code == 200, f"{r.status_code} {r.text[:120]}")
        r = c.get("/api/health/ready")
        check("readiness", r.status_code in (200, 503), f"{r.status_code} {r.text[:200]}")

        # --- categories (dialect per country) ---
        r = c.get("/api/meta/categories", params={"country_code": "SA"})
        cats = r.json() if r.status_code == 200 else {}
        check("categories SA", r.status_code == 200 and bool(cats), f"{r.status_code}")
        r = c.get("/api/meta/categories", params={"country_code": "EG"})
        check("categories EG", r.status_code == 200, f"{r.status_code}")

        # --- locations cascade ---
        r = c.get("/api/locations/countries")
        check("locations countries", r.status_code == 200, f"{r.status_code} {r.text[:120]}")
        r = c.get("/api/locations/children", params={"country_code": "SA"})
        kids = r.json() if r.status_code == 200 else []
        items = kids if isinstance(kids, list) else (kids.get("items") or kids.get("children") or [])
        check("locations children SA (roots)", r.status_code == 200 and len(items) > 0,
              f"{r.status_code} n={len(items)}")
        if items:
            root_id = items[0].get("id") or items[0].get("_id")
            r2 = c.get("/api/locations/children",
                       params={"country_code": "SA", "parent_id": root_id})
            k2 = r2.json() if r2.status_code == 200 else []
            items2 = k2 if isinstance(k2, list) else (k2.get("items") or k2.get("children") or [])
            check("locations cascade level2", r2.status_code == 200 and len(items2) > 0,
                  f"{r2.status_code} parent={root_id} n={len(items2)}")

        # --- register users SA + EG + SA applicant ---
        def register(country, phone):
            return c.post("/api/auth/register", json={
                "name": f"Smoke {country}",
                "email": f"smoke_{country}_{suffix}@example.com",
                "password": "StrongPass@123",
                "phone": phone,
                "country_code": country,
            })

        r_sa = register("SA", f"57{suffix[:7]}")
        check("register SA", r_sa.status_code == 200, f"{r_sa.status_code} {r_sa.text[:160]}")
        r_eg = register("EG", "10" + "".join(str(int(ch,16)%10) for ch in suffix))
        check("register EG", r_eg.status_code == 200, f"{r_eg.status_code} {r_eg.text[:160]}")
        r_app = c.post("/api/auth/register", json={
            "name": "Smoke Applicant",
            "email": f"smoke_app_{suffix}@example.com",
            "password": "StrongPass@123",
            "phone": f"58{suffix[:7]}",
            "country_code": "SA",
        })
        check("register SA applicant", r_app.status_code == 200,
              f"{r_app.status_code} {r_app.text[:160]}")
        if r_sa.status_code != 200:
            return finish()
        h_sa = {"Authorization": f"Bearer {r_sa.json()['access_token']}"}
        h_eg = {"Authorization": f"Bearer {r_eg.json()['access_token']}"} if r_eg.status_code == 200 else {}
        h_app = {"Authorization": f"Bearer {r_app.json()['access_token']}"} if r_app.status_code == 200 else {}

        # --- create car listing SA ---
        r = c.post("/api/listings", json={
            "title": "SMOKE تويوتا كامري 2020",
            "description": "سيارة تويوتا كامري ممتازة بحالة جيدة جداً للفحص المحلي",
            "price": 75000,
            "category": "cars",
            "subcategory": "cars_used",
            "custom_fields": {"make": "تويوتا", "model": "كامري", "year": 2020, "transmission": "automatic",
             "fuel_type": "petrol", "condition": "excellent", "seller_type": "individual"},
            "city": "الرياض", "show_phone": False,
        }, headers=h_sa)
        check("create car listing SA", r.status_code == 200, f"{r.status_code} {r.text[:200]}")
        if r.status_code != 200:
            return finish()
        listing = r.json()
        lid = listing["id"]
        check("listing country SA + active",
              listing.get("country_code") == "SA" and listing.get("status") == "active",
              f"{listing.get('country_code')} {listing.get('status')} {listing.get('moderation')}")

        # --- search + isolation ---
        r = c.get("/api/listings", params={"category": "cars", "country_code": "SA", "q": "كامري"})
        found = [i for i in r.json().get("items", []) if i.get("id") == lid] if r.status_code == 200 else []
        check("search SA finds listing", r.status_code == 200 and len(found) == 1,
              f"{r.status_code} total={r.json().get('total') if r.status_code==200 else '?'}")
        r = c.get("/api/listings", params={"category": "cars", "country_code": "EG", "q": "كامري"})
        leaked = [i for i in r.json().get("items", []) if i.get("id") == lid] if r.status_code == 200 else [1]
        check("isolation: EG search excludes SA listing", r.status_code == 200 and not leaked,
              f"{r.status_code} total={r.json().get('total')} items={[(i.get('country_code'), i.get('title')) for i in r.json().get('items', [])]}")

        # --- detail API + bot HTML ---
        r = c.get(f"/api/listings/{lid}")
        check("detail API", r.status_code == 200 and r.json().get("id") == lid, f"{r.status_code}")
        check("no reserve_price leak", "reserve_price" not in r.text)
        r = c.get(f"/listing/{lid}", headers={"User-Agent": "Googlebot/2.1"})
        html = r.text
        check("bot HTML 200 + title + price",
              r.status_code == 200 and "كامري" in html and "75" in html,
              f"{r.status_code} len={len(html)}")
        check("bot HTML JSON-LD", "application/ld+json" in html)
        check("bot HTML no reserve_price", "reserve_price" not in html)

        # --- category bot page ---
        r = c.get("/category/cars", params={"country_code": "SA"},
                  headers={"User-Agent": "Googlebot/2.1"})
        check("category bot page", r.status_code == 200, f"{r.status_code} len={len(r.text)}")

        # --- robots / llms / sitemap ---
        for path in ("/robots.txt", "/llms.txt"):
            r = c.get(path)
            check(path, r.status_code == 200 and len(r.text) > 50, f"{r.status_code}")

        # --- job listing + apply ---
        r = c.post("/api/listings", json={
            "title": "SMOKE مطلوب مندوب مبيعات",
            "description": "وظيفة مندوب مبيعات في الرياض براتب شهري وبدلات",
            "price": 6000,
            "category": "jobs",
            "subcategory": "sales_retail",
            "custom_fields": {
                "post_type": "offer", "job_title": "مندوب مبيعات",
                "experience": "1_2", "employment_type": "full_time",
                "workplace_type": "on_site", "vacancies": 2,
                "salary_mode": "disclosed", "cv_required": True,
            },
            "city": "الرياض", "show_phone": False,
        }, headers=h_sa)
        check("create job listing SA", r.status_code == 200, f"{r.status_code} {r.text[:240]}")
        if r.status_code == 200:
            jid = r.json()["id"]
            r = c.post(f"/api/listings/{jid}/applications", json={
                "country_code": "SA",
                "resume_url": "https://example.com/cv.pdf",
                "resume_file_name": "cv.pdf",
                "screening_answers": [],
            }, headers=h_app)
            check("job apply", r.status_code == 200, f"{r.status_code} {r.text[:200]}")
            r2 = c.post(f"/api/listings/{jid}/applications", json={
                "country_code": "SA",
                "resume_url": "https://example.com/cv.pdf",
                "screening_answers": [],
            }, headers=h_app)
            check("job apply duplicate idempotent",
                  r2.status_code == 200 and r2.json().get("already_applied") is True,
                  f"{r2.status_code} {r2.text[:160]}")
            if h_eg:
                r3 = c.post(f"/api/listings/{jid}/applications", json={
                    "country_code": "EG",
                    "resume_url": "https://example.com/cv.pdf",
                    "screening_answers": [],
                }, headers=h_eg)
                check("isolation: EG user cannot apply to SA job",
                      r3.status_code in (400, 403, 404), f"{r3.status_code} {r3.text[:160]}")
            # seeker phone privacy on job detail
            r = c.get(f"/api/listings/{jid}")
            check("job detail no applicant phone leak", suffix[:7] not in r.text)
    return finish()


def finish():
    failed = [n for n, ok, _ in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} passed"
          + (f"; FAILED: {failed}" if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
