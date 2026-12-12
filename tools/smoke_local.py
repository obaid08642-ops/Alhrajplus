#!/usr/bin/env python3
"""Local live-smoke harness (no production, no real Mongo).

Boots the real FastAPI app in-process against mongomock-motor
(in-memory Mongo), runs the DEPLOY-RUNBOOK smoke checklist as far as
it can run locally, and prints PASS/FAIL per check. Exit 1 on failure.

Coverage (228 + round-9 checks): locations seed/import, health/readiness,
categories, locations cascade, register (SA/EG), car + job listings,
search + country isolation, detail/bot HTML, robots/llms, job apply;
auction (create, reserve_price secrecy on every public surface,
self/low/stale/cross-country bid rejection, outbid, state, masked
bid list, buy-now end + post-end rejection); draft resume (create,
client_draft_id retry, autosave version bump, stale-version 409,
resume/list, owner-only read, publish + same-key idempotent retry +
different-key 409); admin site controls via the admin API (non-admin
403, unknown key 404, catalog disable/custom/restore, moderation
hold for new sellers + release, country pause/unpause, banner
on/off); city landing quality gates (empty bot 404+noindex / human
SPA shell, thin 200 noindex, distinct-seller gate, indexable city
and city-category, empty city-category 404, unknown city/category
404) with a local stub for the frontend shell so human-vs-bot parity
is deterministic and offline. Round 3 adds: notification language
(ar/en/ur via moderation-hold + admin approve, language switch),
saved-search alerts (match, country isolation, alerts-off, own
listing, duplicate dispatch/approval, non-match), car file
(create/records/reminders, expiry sweep once-only, share report
plate/VIN/cost/receipt stripping + revoke, sell-draft prefill,
country isolation), daily digest (cron secret header-only, one
claimed run sending per seller with the mail transport stubbed to
capture payloads, second run already-sent, scheduler claim/due). Round 4 adds: points wallet (economy config,
welcome gate, admin grant idempotency, boost charge/double-tap/
replayed key, spend idempotency/insufficient, paid renew +
insufficient, cash wallet 410s, no buy-points route, seeker pays
nothing), reports (listing/user, duplicate idempotent, validation/
self/cross-country refusal, reporter privacy, admin queue/overview/
centre, close semantics, trust penalty + restore), blocks (chat/
comment refusal both ways, authed search/detail hiding both ways
with anonymous unaffected, EG market isolation, unblock restore). Round 5 adds: points earn/grant
(referral pending->email-verify pays once, bogus/cross-country code
earns nothing, share-open pays/dedupes/self-refuses + visitor-rotation
daily cap, grant/spend idempotency-key mismatch 409), offers
(create/replay/revise, seller-only list, counter/accept/reject/expiry,
role gates, block freeze), chat (idempotent send + key mismatch,
unread/read, reply snapshot, reactions, delete scopes, message
report {reason} dedupe, no phone leak in conversation list),
stories/reels (story feed country/category isolation, no-video/
general refusal, reel = video listing outside story feed, explicit
standard never resurrects, blocked seller hidden authed), verification
tiers (none->contact via stubbed phone code->identity via admin,
welcome earn once, expiry/revoke drop on every surface). Round 6 adds:
search price-band/full-text isolation, favorites/saved-search card-only
payloads (hidden phone), price alerts, leaderboard qualified-only,
storefront moderation/https, ratings chat-gate/country/author privacy,
AI auth gates, Cloudinary signature folder exact-match, banned seller
public-surface removal. Round 7 adds: composite cursor pagination,
per-user row caps, trending vote dedupe, media refcount,
referral unique index, reputation country snapshot. Round 8 adds:
forgot/reset constant-shape + hashed token + session revocation,
CORS vercel pinning, OAuth mobile_redirect allowlist + MFA gate +
revocable sessions, refresh mfa-claim, MFA-enroll session revoke,
edit auto-approve + republish/mark-sold/pause state machine,
deals/fields=full/similar/map raw-doc leaks + block feeds,
body country_code isolation (job/buy), OAuth email-link verified
checks, mfa_secret serializer, web-push SSRF + token hijack,
chat WS token type + typing authorization, limit clamps.

Requires: pip install mongomock-motor (dev only, not in requirements).
Run:  ~/workspace/.tools/alhraj-venv/bin/python tools/smoke_local.py
"""
import os
import sys
import uuid

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "haraj_smoke_local")
# Local-only admin seed credentials so the admin-controls section can
# log in through the real auth path (startup seeds this account).
os.environ.setdefault("ADMIN_EMAIL", "smoke-admin@example.com")
os.environ.setdefault("ADMIN_PASSWORD", "SmokeAdmin@123")
# Deterministic round-3 digest checks: the in-process scheduler/smart
# worker must not race the cron-claim assertions (the scheduler itself
# is exercised directly with an injected clock/runner below), and the
# cron endpoint needs a known secret. Local-only values.
os.environ.setdefault("BACKGROUND_WORKER_MODE", "off")
os.environ.setdefault("CRON_SECRET", "smoke-cron-secret")
# The harness drives >30 auth + >100 listing calls from one IP inside
# a minute (rounds 4-5 register ~25 users); prod limits stay default.
os.environ.setdefault("RATE_LIMIT_AUTH", "10000")
os.environ.setdefault("RATE_LIMIT_LISTINGS", "10000")
for _k in ("CONTACT", "ANALYTICS", "SUPPORT", "WATCHES", "GEO", "VERIFY",
           "ADMIN", "AI", "AGENT", "PRICE_STATS", "LISTING_EVENT",
           "LOCATION_SHARE", "MASKED_CALL", "BUY_REQUEST",
           "CHAT_READ", "CHAT_WRITE", "PRIVATE_READ",
           "USER_DELETE", "SEO_PAGE", "PUBLIC_READ",
           "PRIVATE_WRITE", "VIEWINGS", "RISK_PREVIEW",
           "ADJACENT"):
    os.environ.setdefault(f"RATE_LIMIT_{_k}", "10000")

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
        # Smoke16-C: httpx 0.28 TestClient.delete() rejects json=/
        # content=, which forced body-DELETEs through c.request(
        # "DELETE", ...) where route coverage could not see them.
        # Wrap delete so every call site is an honest c.delete(...).
        _orig_delete = c.delete
        def _delete_with_body(url, *args, json=None, content=None,
                              **kwargs):
            if json is None and content is None:
                return _orig_delete(url, *args, **kwargs)
            return c.request("DELETE", url, json=json,
                             content=content, **kwargs)
        c.delete = _delete_with_body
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
            "defects_declaration": {"status": "none_declared",
                                    "items": []},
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
                "salary_mode": "disclosed", "salary_min": 6000,
                "cv_required": True,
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

        # ============================================================
        # Auction: create, reserve secrecy, bids, buy-now
        # ============================================================
        def car_payload(title, price, city="الرياض", **extra):
            body = {
                "title": title,
                "description": "وصف تفصيلي كافٍ لفحص الدخان المحلي بحالة ممتازة",
                "price": price,
                "category": "cars",
                "subcategory": "cars_used",
                "custom_fields": {"make": "تويوتا", "model": "كامري", "year": 2021,
                                  "transmission": "automatic", "fuel_type": "petrol",
                                  "condition": "excellent", "seller_type": "individual"},
                "city": city, "show_phone": False,
                "defects_declaration": {"status": "none_declared",
                                        "items": []},
            }
            body.update(extra)
            return body

        r_bidder = c.post("/api/auth/register", json={
            "name": "Smoke Bidder",
            "email": f"smoke_bidder_{suffix}@example.com",
            "password": "StrongPass@123",
            "phone": f"59{suffix[:7]}",
            "country_code": "SA",
        })
        check("register SA bidder", r_bidder.status_code == 200,
              f"{r_bidder.status_code} {r_bidder.text[:120]}")
        h_bidder = ({"Authorization": f"Bearer {r_bidder.json()['access_token']}"}
                    if r_bidder.status_code == 200 else {})

        # Distinctive reserve (54321) so a leak is greppable in any payload.
        auc_body = car_payload("SMOKE مزاد كامري", 1000, listing_format="auction")
        auc_body["custom_fields"].update({
            "starting_bid": 1000, "min_increment": 100,
            "reserve_price": 54321, "buy_now_price": 98765,
            "auction_duration": "3_days",
        })
        r = c.post("/api/listings", json=auc_body, headers=h_sa)
        check("create auction listing SA",
              r.status_code == 200 and r.json().get("listing_format") == "auction"
              and r.json().get("status") == "active",
              f"{r.status_code} {r.text[:200]}")
        if r.status_code == 200 and h_bidder:
            aid = r.json()["id"]
            # Reserve secrecy on every public surface (owner create
            # response above may carry it; public reads must not).
            r_detail = c.get(f"/api/listings/{aid}")
            r_state = c.get(f"/api/auctions/{aid}/state",
                            params={"country_code": "SA"})
            r_active = c.get("/api/auctions/active",
                             params={"country_code": "SA"})
            check("auction reserve secret (detail/state/active)",
                  all("reserve_price" not in x.text and "54321" not in x.text
                      for x in (r_detail, r_state, r_active))
                  and r_state.json().get("has_reserve") is True
                  and r_state.json().get("reserve_met") is False,
                  "leak=" + ",".join(
                      n for n, x in (("detail", r_detail),
                                      ("state", r_state),
                                      ("active", r_active))
                      if "reserve_price" in x.text or "54321" in x.text)
                  + f" state={r_state.text[:120]}")
            r_bot = c.get(f"/listing/{aid}",
                          headers={"User-Agent": "Googlebot/2.1"})
            check("auction reserve secret (bot HTML)",
                  r_bot.status_code == 200
                  and "reserve_price" not in r_bot.text
                  and "54321" not in r_bot.text,
                  f"{r_bot.status_code} len={len(r_bot.text)}")
            # Search oracle: the reserve must not be indexed either
            # (search_blob was built from every custom_fields value).
            r = c.get("/api/listings", params={
                "category": "cars", "country_code": "SA", "q": "54321"})
            oracle = [i for i in r.json().get("items", [])
                      if i.get("id") == aid] if r.status_code == 200 else [1]
            check("auction reserve not searchable (no search oracle)",
                  r.status_code == 200 and not oracle,
                  f"{r.status_code} total={r.json().get('total') if r.status_code == 200 else '?'}")
            r = c.post(f"/api/auctions/{aid}/bid", json={"amount": 1100},
                       headers=h_sa)
            check("auction self-bid rejected", r.status_code == 400,
                  f"{r.status_code} {r.text[:120]}")
            r = c.post(f"/api/auctions/{aid}/bid", json={"amount": 1050},
                       headers=h_app)
            check("auction below-increment bid rejected",
                  r.status_code == 400, f"{r.status_code} {r.text[:120]}")
            r = c.post(f"/api/auctions/{aid}/bid", json={"amount": 1100},
                       headers=h_app)
            check("auction bid accepted",
                  r.status_code == 200 and r.json().get("bid_count") == 1,
                  f"{r.status_code} {r.text[:160]}")
            r = c.post(f"/api/auctions/{aid}/bid", json={"amount": 1200},
                       headers=h_bidder)
            check("auction outbid accepted",
                  r.status_code == 200 and r.json().get("bid_count") == 2,
                  f"{r.status_code} {r.text[:160]}")
            # Race basics: a bid priced off the stale top (1200 == top)
            # must lose, never land in history as a valid bid.
            r = c.post(f"/api/auctions/{aid}/bid", json={"amount": 1200},
                       headers=h_app)
            check("auction stale-top bid rejected (race loser)",
                  r.status_code in (400, 409), f"{r.status_code} {r.text[:120]}")
            if h_eg:
                r = c.post(f"/api/auctions/{aid}/bid", json={"amount": 1300},
                           headers=h_eg)
                check("isolation: EG user cannot bid on SA auction",
                      r.status_code in (400, 403, 404, 409),
                      f"{r.status_code} {r.text[:120]}")
            r = c.get(f"/api/auctions/{aid}/state",
                      params={"country_code": "SA"})
            st = r.json() if r.status_code == 200 else {}
            check("auction state current bid/count/reserve unmet",
                  st.get("current_bid") == 1200 and st.get("bid_count") == 2
                  and st.get("reserve_met") is False
                  and st.get("buy_now_price") == 98765
                  and st.get("ended") is False,
                  f"{r.status_code} {st}")
            r = c.get(f"/api/auctions/{aid}/bids",
                      params={"country_code": "SA"})
            check("auction bid list masked (no bidder ids)",
                  r.status_code == 200 and "user_id" not in r.text
                  and len(r.json()) == 2,
                  f"{r.status_code} {r.text[:200]}")
            r = c.post(f"/api/auctions/{aid}/buy-now", headers=h_bidder)
            check("auction buy-now ends auction",
                  r.status_code == 200 and r.json().get("status") == "ended",
                  f"{r.status_code} {r.text[:160]}")
            r2 = c.post(f"/api/auctions/{aid}/buy-now", headers=h_app)
            r3 = c.post(f"/api/auctions/{aid}/bid", json={"amount": 9900},
                        headers=h_app)
            # Ended auctions leave the public filter, so 404 is the
            # rejection shape here (400/409 also acceptable).
            check("auction post-end buy-now/bid rejected",
                  r2.status_code in (400, 404, 409)
                  and r3.status_code in (400, 404, 409),
                  f"buy-now={r2.status_code} bid={r3.status_code}")

        # ============================================================
        # Draft resume: create, autosave versions, publish idempotent
        # ============================================================
        draft_token = f"DR{suffix[:6]}"
        r = c.post("/api/users/me/listing-drafts", json={
            "kind": "create",
            "client_draft_id": f"smoke-draft-{suffix}",
            "payload": {"title": f"SMOKE مسودة {draft_token}",
                        "category": "cars", "step": "details"},
        }, headers=h_sa)
        check("draft create v1",
              r.status_code == 200 and r.json().get("version") == 1,
              f"{r.status_code} {r.text[:200]}")
        if r.status_code == 200:
            draft_id = r.json()["id"]
            r_retry = c.post("/api/users/me/listing-drafts", json={
                "kind": "create",
                "client_draft_id": f"smoke-draft-{suffix}",
                "payload": {"title": "عنوان آخر يجب ألا يستبدل المسودة"},
            }, headers=h_sa)
            check("draft client_draft_id retry idempotent",
                  r_retry.status_code == 200
                  and r_retry.json().get("id") == draft_id,
                  f"{r_retry.status_code} {r_retry.text[:160]}")
            full = car_payload(f"SMOKE مسودة {draft_token} هيونداي", 66000)
            full["step"] = "review"
            r = c.put(f"/api/users/me/listing-drafts/{draft_id}", json={
                "payload": full, "base_version": 1,
            }, headers=h_sa)
            check("draft autosave bumps version",
                  r.status_code == 200 and r.json().get("version") == 2
                  and draft_token in (r.json().get("title") or ""),
                  f"{r.status_code} {r.text[:200]}")
            r = c.put(f"/api/users/me/listing-drafts/{draft_id}", json={
                "payload": {**full, "title": "SMOKE كتابة قديمة"},
                "base_version": 1,
            }, headers=h_sa)
            check("draft stale autosave 409 with server copy",
                  r.status_code == 409 and draft_token in r.text,
                  f"{r.status_code} {r.text[:200]}")
            r_get = c.get(f"/api/users/me/listing-drafts/{draft_id}",
                          headers=h_sa)
            r_list = c.get("/api/users/me/listing-drafts", headers=h_sa)
            check("draft resume get + list",
                  r_get.status_code == 200
                  and r_get.json().get("version") == 2
                  and draft_token in (r_get.json().get("title") or "")
                  and any(d.get("id") == draft_id
                          for d in r_list.json().get("drafts", [])),
                  f"get={r_get.status_code} list={r_list.status_code}")
            r = c.get(f"/api/users/me/listing-drafts/{draft_id}",
                      headers=h_app)
            check("draft owner-only read", r.status_code == 404,
                  f"{r.status_code} {r.text[:120]}")
            pub_key = f"smoke-publish-{suffix}"
            r = c.post(f"/api/users/me/listing-drafts/{draft_id}/publish",
                       json={"idempotency_key": pub_key}, headers=h_sa)
            check("draft publish",
                  r.status_code == 200 and bool(r.json().get("listing_id"))
                  and r.json().get("already_published") is False,
                  f"{r.status_code} {r.text[:200]}")
            if r.status_code == 200:
                pub_lid = r.json()["listing_id"]
                r2 = c.post(f"/api/users/me/listing-drafts/{draft_id}/publish",
                            json={"idempotency_key": pub_key}, headers=h_sa)
                r3 = c.post(f"/api/users/me/listing-drafts/{draft_id}/publish",
                            json={"idempotency_key": f"other-{suffix}"},
                            headers=h_sa)
                check("draft publish idempotent (same key / other key 409)",
                      r2.status_code == 200
                      and r2.json().get("already_published") is True
                      and r2.json().get("listing_id") == pub_lid
                      and r3.status_code == 409,
                      f"retry={r2.status_code} {r2.text[:120]} other={r3.status_code}")
                r = c.get("/api/listings", params={
                    "category": "cars", "country_code": "SA", "q": draft_token})
                hits = [i for i in r.json().get("items", [])
                        if i.get("id") == pub_lid] if r.status_code == 200 else []
                check("draft publish created exactly one listing",
                      r.status_code == 200 and len(hits) == 1
                      and r.json().get("total") == 1,
                      f"{r.status_code} total={r.json().get('total') if r.status_code == 200 else '?'}")

        # ============================================================
        # Admin site controls (toggle enforcement via admin API)
        # ============================================================
        h_admin = {}
        r = c.post("/api/auth/login", json={
            "email": os.environ["ADMIN_EMAIL"],
            "password": os.environ["ADMIN_PASSWORD"],
        })
        check("admin login", r.status_code == 200
              and bool(r.json().get("access_token")),
              f"{r.status_code} {r.text[:160]}")
        if r.status_code == 200:
            h_admin = {"Authorization": f"Bearer {r.json()['access_token']}"}

            def put_control(key, value, headers=h_admin):
                return c.put(f"/api/admin/controls/{key}",
                             json={"value": value}, headers=headers)

            r_non = put_control("banner", {"enabled": False}, headers=h_sa)
            r_unk = put_control("no-such-control", {})
            check("admin controls: non-admin 403, unknown key 404",
                  r_non.status_code == 403 and r_unk.status_code == 404,
                  f"non-admin={r_non.status_code} unknown={r_unk.status_code}")

            # Catalog override: disable jobs + add a custom category.
            r = put_control("catalog", {
                "disabled": ["jobs"],
                "custom": [{"key": "smoke_custom", "name_ar": "فئة دخان",
                            "name_en": "Smoke Custom", "icon": "Tag"}],
            })
            r_cats = c.get("/api/meta/categories",
                           params={"country_code": "SA"})
            keys = [x.get("key") for x in r_cats.json()] \
                if r_cats.status_code == 200 else []
            check("catalog override: jobs hidden, custom shown",
                  r.status_code == 200 and "jobs" not in keys
                  and "smoke_custom" in keys and "cars" in keys,
                  f"put={r.status_code} keys={keys[:8]}...")
            job_body = {
                "title": "SMOKE وظيفة أثناء تعطيل الفئة",
                "description": "وظيفة للفحص أثناء تعطيل فئة الوظائف إداريًا",
                "price": 5000, "category": "jobs",
                "subcategory": "sales_retail",
                "custom_fields": {
                    "post_type": "offer", "job_title": "مندوب",
                    "experience": "1_2", "employment_type": "full_time",
                    "workplace_type": "on_site", "vacancies": 1,
                    "salary_mode": "disclosed", "salary_min": 5000,
                    "cv_required": False,
                },
                "city": "الرياض", "show_phone": False,
            }
            r = c.post("/api/listings", json=job_body, headers=h_sa)
            check("catalog override: posting in disabled category 422",
                  r.status_code == 422, f"{r.status_code} {r.text[:160]}")
            put_control("catalog", {})
            r_cats = c.get("/api/meta/categories",
                           params={"country_code": "SA"})
            keys = [x.get("key") for x in r_cats.json()] \
                if r_cats.status_code == 200 else []
            check("catalog override restored (jobs back)",
                  "jobs" in keys and "smoke_custom" not in keys,
                  f"keys={keys[:8]}...")

            # Moderation hold: new-seller review toggle.
            put_control("moderation", {"require_review_new_sellers": True})
            hold_token = f"HD{suffix[:6]}"
            r = c.post("/api/listings",
                       json=car_payload(f"SMOKE محتجزة {hold_token}", 55000),
                       headers=h_sa)
            held_id = r.json().get("id") if r.status_code == 200 else None
            r_search = c.get("/api/listings", params={
                "category": "cars", "country_code": "SA", "q": hold_token})
            leaked = [i for i in r_search.json().get("items", [])
                      if i.get("id") == held_id] \
                if r_search.status_code == 200 else [1]
            check("moderation hold: new seller pending + hidden from search",
                  r.status_code == 200
                  and r.json().get("moderation") == "pending" and not leaked,
                  f"{r.status_code} moderation={r.json().get('moderation') if r.status_code == 200 else '?'}")
            put_control("moderation", {})
            r = c.post("/api/listings",
                       json=car_payload(f"SMOKE بعد رفع الاحتجاز {hold_token}",
                                        56000),
                       headers=h_sa)
            check("moderation hold off: listing approved again",
                  r.status_code == 200
                  and r.json().get("moderation") == "approved",
                  f"{r.status_code} {r.text[:160]}")

            # Country pause: EG posting blocked, SA unaffected, then lift.
            put_control("countries", {"disabled": ["EG"]})
            eg_body = car_payload("SMOKE سيارة مصرية أثناء الإيقاف", 900000,
                                  city="القاهرة")
            r_eg_post = c.post("/api/listings", json=eg_body, headers=h_eg) \
                if h_eg else None
            check("country pause: EG posting 403",
                  r_eg_post is not None and r_eg_post.status_code == 403,
                  f"{r_eg_post.status_code if r_eg_post else 'no-eg-user'} "
                  f"{r_eg_post.text[:120] if r_eg_post else ''}")
            put_control("countries", {})
            r_eg_post = c.post("/api/listings", json=eg_body, headers=h_eg) \
                if h_eg else None
            check("country pause lifted: EG posting succeeds",
                  r_eg_post is not None and r_eg_post.status_code == 200
                  and r_eg_post.json().get("country_code") == "EG",
                  f"{r_eg_post.status_code if r_eg_post else 'no-eg-user'} "
                  f"{r_eg_post.text[:160] if r_eg_post else ''}")

            # Banner toggle on the public endpoint.
            put_control("banner", {"enabled": True,
                                   "text_ar": "تنبيه دخان", "text_en": "Smoke",
                                   "url": "", "level": "info"})
            r_on = c.get("/api/site/banner")
            put_control("banner", {"enabled": False})
            r_off = c.get("/api/site/banner")
            check("banner toggle: public on/off",
                  r_on.json().get("text_ar") == "تنبيه دخان"
                  and r_off.json() == {},
                  f"on={r_on.text[:80]} off={r_off.text[:40]}")

        # ============================================================
        # Round 3.1: notification language (ar -> en -> ur switch)
        # Real flow: moderation hold -> admin approve (awaited
        # templated notification) -> GET /api/notifications. The
        # in-app record carries the same title/body handed to push.
        # ============================================================
        import time as _time
        from datetime import datetime as _dt2, timedelta as _td2
        from datetime import timezone as _tz2

        def register2(name, local, phone, country):
            r = c.post("/api/auth/register", json={
                "name": name,
                "email": f"{local}_{suffix}@example.com",
                "password": "StrongPass@123",
                "phone": phone, "country_code": country,
            })
            headers = ({"Authorization": f"Bearer {r.json()['access_token']}"}
                       if r.status_code == 200 else {})
            return r, headers

        def notifs(headers):
            r = c.get("/api/notifications", params={"limit": 100},
                      headers=headers)
            return r.json() if r.status_code == 200 and \
                isinstance(r.json(), list) else []

        def wait_notifs(headers, pred, tries=60):
            items = []
            for _ in range(tries):
                items = notifs(headers)
                if pred(items):
                    break
                _time.sleep(0.1)
            return items

        def put_control2(key, value):
            return c.put(f"/api/admin/controls/{key}",
                         json={"value": value}, headers=h_admin)

        def held_then_approved(headers, title):
            put_control2("moderation",
                         {"require_review_new_sellers": True})
            r = c.post("/api/listings", json=car_payload(title, 61000),
                       headers=headers)
            put_control2("moderation", {})
            lid = r.json().get("id") if r.status_code == 200 else None
            held = bool(lid) and r.json().get("moderation") == "pending"
            ra = c.post(f"/api/admin/listings/{lid}/approve",
                        headers=h_admin) if lid else None
            return lid, held, ra

        def approved_notif(headers, lid):
            return [n for n in notifs(headers)
                    if n.get("type") == "listing_approved"
                    and n.get("entity_id") == lid]

        _, h_lang = register2("Smoke Lang", "smoke_lang",
                              f"55{suffix[:7]}", "SA")
        if h_lang and h_admin:
            lid_ar, held_ar, ra_ar = held_then_approved(
                h_lang, "SMOKE لغة عربية افتراضية")
            got = approved_notif(h_lang, lid_ar)
            check("notif language: default ar approval notification",
                  held_ar and ra_ar is not None
                  and ra_ar.status_code == 200 and len(got) == 1
                  and got[0].get("language") == "ar"
                  and "تمت الموافقة" in (got[0].get("title") or ""),
                  f"held={held_ar} got={[(n.get('language'), n.get('title')) for n in got]}")
            r_en = c.put("/api/users/me", json={"language": "en"},
                         headers=h_lang)
            r_bad = c.put("/api/users/me", json={"language": "xx"},
                          headers=h_lang)
            check("notif language: switch to en accepted, xx rejected",
                  r_en.status_code == 200
                  and r_en.json().get("language") == "en"
                  and r_bad.status_code == 422,
                  f"en={r_en.status_code} bad={r_bad.status_code}")
            lid_en, _, _ = held_then_approved(
                h_lang, "SMOKE language switch english")
            got = approved_notif(h_lang, lid_en)
            check("notif language: en after switch",
                  len(got) == 1 and got[0].get("language") == "en"
                  and "Your listing was approved"
                  in (got[0].get("title") or ""),
                  f"got={[(n.get('language'), n.get('title')) for n in got]}")
            c.put("/api/users/me", json={"language": "ur"}, headers=h_lang)
            lid_ur, _, _ = held_then_approved(
                h_lang, "SMOKE language switch urdu")
            got = approved_notif(h_lang, lid_ur)
            check("notif language: ur after second switch",
                  len(got) == 1 and got[0].get("language") == "ur"
                  and "منظور" in (got[0].get("title") or ""),
                  f"got={[(n.get('language'), n.get('title')) for n in got]}")

        # ============================================================
        # Round 3.2: saved-search alerts (publish hook + dispatch)
        # ============================================================
        _, h_saver = register2("Smoke Saver", "smoke_saver",
                               f"54{suffix[:7]}", "SA")
        _, h_noalert = register2("Smoke NoAlert", "smoke_noalert",
                                 f"53{suffix[:7]}", "SA")
        ss_token = "ZQ" + suffix[:6].upper()

        def save_search(headers, alerts=True):
            return c.post("/api/search/save", json={
                "q": ss_token, "category": "cars",
                "alerts_enabled": alerts}, headers=headers)

        def ss_alerts(headers, lid):
            return [n for n in notifs(headers)
                    if n.get("type") == "saved_search_match"
                    and n.get("entity_id") == lid]

        if h_saver and h_noalert and h_eg:
            saves = [save_search(h_saver), save_search(h_eg),
                     save_search(h_noalert, alerts=False),
                     save_search(h_sa)]
            check("saved-search: save SA/EG/alerts-off/own",
                  all(r.status_code == 200 for r in saves),
                  f"{[r.status_code for r in saves]}")
            r = c.post("/api/listings",
                       json=car_payload(f"SMOKE {ss_token} كورولا", 48000),
                       headers=h_sa)
            ss_lid = r.json().get("id") if r.status_code == 200 else None
            wait_notifs(h_saver, lambda items: bool(ss_alerts(h_saver, ss_lid))
                        if ss_lid else False)
            got = ss_alerts(h_saver, ss_lid)
            check("saved-search: matching publish alerts saver once",
                  r.status_code == 200 and len(got) == 1
                  and ss_token in (got[0].get("title") or ""),
                  f"publish={r.status_code} alerts={len(got)} "
                  f"title={got[0].get('title') if got else ''}")
            _time.sleep(0.3)  # fan-out is sequential; saver was first
            check("saved-search isolation: EG saver gets no SA alert",
                  ss_alerts(h_eg, ss_lid) == [],
                  f"eg_alerts={len(ss_alerts(h_eg, ss_lid))}")
            check("saved-search: alerts-off + own listing get no alert",
                  ss_alerts(h_noalert, ss_lid) == []
                  and ss_alerts(h_sa, ss_lid) == [],
                  f"off={len(ss_alerts(h_noalert, ss_lid))} "
                  f"own={len(ss_alerts(h_sa, ss_lid))}")

            async def _redispatch(lid):
                doc = await server.db.listings.find_one({"id": lid})
                return await server._alerts.dispatch_saved_search_alerts(
                    server.db, doc, server._send_user_notification)

            r_re = c.post(f"/api/admin/listings/{ss_lid}/approve",
                          headers=h_admin)
            counts = asyncio.run(_redispatch(ss_lid))
            check("saved-search: re-approve + re-dispatch no double alert",
                  r_re.status_code == 200
                  and r_re.json().get("updated") == 0
                  and counts.get("sent") == 0
                  and counts.get("duplicates", 0) >= 1
                  and len(ss_alerts(h_saver, ss_lid)) == 1,
                  f"reapprove={r_re.text[:60]} counts={counts} "
                  f"alerts={len(ss_alerts(h_saver, ss_lid))}")
            r = c.post("/api/listings",
                       json=car_payload("SMOKE سيارة لا تطابق البحث", 47000),
                       headers=h_sa)
            nm_lid = r.json().get("id") if r.status_code == 200 else None
            counts = asyncio.run(_redispatch(nm_lid)) if nm_lid else {}
            check("saved-search: non-matching publish alerts nobody",
                  r.status_code == 200 and counts.get("matched") == 0
                  and counts.get("sent") == 0
                  and ss_alerts(h_saver, nm_lid) == [],
                  f"publish={r.status_code} counts={counts}")

        # ============================================================
        # Round 3.3: car file (ملف سيارتي)
        # ============================================================
        _today = _dt2.now(_tz2.utc).date()
        plate = "SMKPLATE" + suffix[:4].upper()
        vin = "SMKVIN" + suffix[:8].upper() + "123"
        r = c.post("/api/users/me/cars", json={"payload": {
            "brand": "تويوتا", "model": "لاندكروزر", "year": 2022,
            "plate": plate, "vin": vin, "mileage_km": 80000,
            "transmission": "automatic", "fuel_type": "petrol",
            "documents": {
                "registration": {
                    "expiry": (_today + _td2(days=10)).isoformat()},
                "insurance": {
                    "expiry": (_today - _td2(days=5)).isoformat()},
                "inspection": {
                    "expiry": (_today + _td2(days=200)).isoformat()},
            },
            "next_service_date": (_today + _td2(days=5)).isoformat(),
        }}, headers=h_sa)
        car = r.json() if r.status_code == 200 else {}
        car_id = car.get("id")
        _rems = {(x.get("type"), x.get("document"), x.get("status"))
                 for x in car.get("reminders", [])}
        check("car file: create + owner plate/VIN + expiry reminders",
              r.status_code == 200 and bool(car_id)
              and car.get("plate") == plate and car.get("vin") == vin
              and ("document", "registration", "expiring") in _rems
              and ("document", "insurance", "expired") in _rems
              and car.get("documents_status", {}).get(
                  "inspection", {}).get("status") == "valid",
              f"{r.status_code} reminders={sorted(str(x) for x in _rems)}")
        if car_id:
            r = c.post(f"/api/users/me/cars/{car_id}/records",
                       json={"payload": {
                           "kind": "service", "title": "تغيير زيت وفلاتر",
                           "mileage_km": 81000, "cost": 654321,
                           "currency": "SAR",
                           "receipt_url":
                               "https://example.com/receipt-secret-xyz.pdf",
                       }}, headers=h_sa)
            r2 = c.post(f"/api/users/me/cars/{car_id}/records",
                        json={"payload": {
                            "kind": "accident", "title": "حادث بسيط",
                            "severity": "minor", "mileage_km": 80500,
                        }}, headers=h_sa)
            car2 = r2.json() if r2.status_code == 200 else {}
            check("car file: records + summary + odometer advances",
                  r.status_code == 200 and r2.status_code == 200
                  and car2.get("summary", {}).get("records_count") == 2
                  and car2.get("summary", {}).get(
                      "service_records_count") == 1
                  and car2.get("summary", {}).get("accidents_count") == 1
                  and car2.get("mileage_km") == 81000,
                  f"{r.status_code}/{r2.status_code} "
                  f"summary={car2.get('summary')} km={car2.get('mileage_km')}")

            async def _car_sweep():
                return await server._alerts.sweep_car_document_reminders(
                    server.db, server._send_user_notification)

            counts = asyncio.run(_car_sweep())
            doc_notifs = [n for n in notifs(h_sa)
                          if n.get("type") == "car_document_expiry"]
            _doc_text = " ".join((n.get("title") or "") + (n.get("body") or "")
                                 for n in doc_notifs)
            check("car file: expiry sweep notifies (استمارة+تأمين, ar)",
                  counts.get("sent") == 2 and len(doc_notifs) == 2
                  and "استمارة" in _doc_text and "تأمين" in _doc_text,
                  f"counts={counts} notifs={len(doc_notifs)}")
            counts2 = asyncio.run(_car_sweep())
            doc_notifs2 = [n for n in notifs(h_sa)
                           if n.get("type") == "car_document_expiry"]
            check("car file: second expiry sweep sends nothing twice",
                  counts2.get("sent") == 0 and len(doc_notifs2) == 2,
                  f"counts={counts2} notifs={len(doc_notifs2)}")

            r = c.put(f"/api/users/me/cars/{car_id}/share",
                      json={"enabled": True}, headers=h_sa)
            share_token = (r.json().get("share") or {}).get("token") \
                if r.status_code == 200 else None
            r_rep = c.get(f"/api/cars/{car_id}/report",
                          params={"token": share_token or ""})
            check("car file: share report strips plate/VIN/cost/receipt",
                  r.status_code == 200 and bool(share_token)
                  and r_rep.status_code == 200
                  and plate not in r_rep.text and vin not in r_rep.text
                  and "654321" not in r_rep.text
                  and "receipt-secret" not in r_rep.text
                  and "تغيير زيت" in r_rep.text
                  and r_rep.json().get("owner_reported") is True,
                  f"share={r.status_code} report={r_rep.status_code}")
            r_wrong = c.get(f"/api/cars/{car_id}/report",
                            params={"token": "wrong-token"})
            c.put(f"/api/users/me/cars/{car_id}/share",
                  json={"enabled": False}, headers=h_sa)
            r_revoked = c.get(f"/api/cars/{car_id}/report",
                              params={"token": share_token or ""})
            check("car file: wrong token 404, revoke kills report",
                  r_wrong.status_code == 404
                  and r_revoked.status_code == 404,
                  f"wrong={r_wrong.status_code} revoked={r_revoked.status_code}")

            r = c.post(f"/api/users/me/cars/{car_id}/sell-draft",
                       json={"payload": {}}, headers=h_sa)
            payload = r.json().get("payload") or {} \
                if r.status_code == 200 else {}
            draft_id2 = (r.json().get("draft") or {}).get("id") \
                if r.status_code == 200 else None
            r_draft = c.get(f"/api/users/me/listing-drafts/{draft_id2}",
                            headers=h_sa) if draft_id2 else None
            check("car file: sell-in-one-tap prefilled draft, no plate/VIN",
                  r.status_code == 200 and bool(draft_id2)
                  and "لاندكروزر" in (payload.get("title") or "")
                  and payload.get("custom_fields", {}).get(
                      "car_file_id") == car_id
                  and plate not in r.text and vin not in r.text
                  and r_draft is not None and r_draft.status_code == 200
                  and "لاندكروزر" in r_draft.text,
                  f"{r.status_code} payload_title={payload.get('title')} "
                  f"draft={r_draft.status_code if r_draft else '-'}")

            r_eg_get = c.get(f"/api/users/me/cars/{car_id}", headers=h_eg) \
                if h_eg else None
            c.put("/api/users/me", json={"country_code": "EG"},
                  headers=h_sa)
            r_owner_eg = c.get(f"/api/users/me/cars/{car_id}", headers=h_sa)
            c.put("/api/users/me", json={"country_code": "SA"},
                  headers=h_sa)
            r_owner_sa = c.get(f"/api/users/me/cars/{car_id}", headers=h_sa)
            check("car file isolation: EG user + owner-in-EG 404, back in SA 200",
                  r_eg_get is not None and r_eg_get.status_code == 404
                  and r_owner_eg.status_code == 404
                  and r_owner_sa.status_code == 200,
                  f"eg={r_eg_get.status_code if r_eg_get else '-'} "
                  f"owner_eg={r_owner_eg.status_code} "
                  f"owner_sa={r_owner_sa.status_code}")

        # ============================================================
        # Round 3.4: daily digest claim (cron + scheduler)
        # Mail transport is stubbed to capture payloads only; claim,
        # seller selection, localization and send loop are real.
        # ============================================================
        r_none = c.post("/api/cron/daily-digest")
        r_wrong = c.post("/api/cron/daily-digest",
                         headers={"X-Cron-Secret": "wrong-secret"})
        r_query = c.post("/api/cron/daily-digest",
                         params={"secret": os.environ["CRON_SECRET"]})
        check("digest: missing/wrong/query-param secret all 403",
              r_none.status_code == 403 and r_wrong.status_code == 403
              and r_query.status_code == 403,
              f"none={r_none.status_code} wrong={r_wrong.status_code} "
              f"query={r_query.status_code}")
        async def _verify_sellers3():
            _ids = [d["_id"] async for d in server.db.listings.aggregate(
                [{"$match": {"status": "active"}},
                 {"$group": {"_id": "$user_id"}}])]
            await server.db.users.update_many(
                {"id": {"$in": _ids}},
                {"$set": {"email_verified": True}})
        asyncio.run(_verify_sellers3())
        _captured = []
        _orig_send = server.resend.Emails.__dict__.get("send")
        _orig_key = server.RESEND_API_KEY
        server.RESEND_API_KEY = "smoke-fake-key"
        server.resend.Emails.send = staticmethod(
            lambda params: _captured.append(params) or {"id": "smoke"})
        try:
            r_run = c.post("/api/cron/daily-digest", headers={
                "X-Cron-Secret": os.environ["CRON_SECRET"]})
            _sent_first = len(_captured)
            r_again = c.post("/api/cron/daily-digest", headers={
                "X-Cron-Secret": os.environ["CRON_SECRET"]})
        finally:
            server.RESEND_API_KEY = _orig_key
            if _orig_send is None:
                del server.resend.Emails.send
            else:
                server.resend.Emails.send = _orig_send
        _run = r_run.json() if r_run.status_code == 200 else {}
        _subjects = " | ".join(str(p.get("subject") or "")
                               for p in _captured)
        check("digest: claimed run sends once per seller, localized",
              r_run.status_code == 200 and _run.get("total_sellers", 0) > 0
              and _run.get("sent") == _run.get("total_sellers", 0)
              - _run.get("skipped", 0)
              and _run.get("failed") == 0
              and _sent_first == _run.get("sent")
              and "ملخصك اليومي" in _subjects
              and "روزانہ" in _subjects,
              f"{r_run.status_code} {_run} captured={_sent_first} "
              f"subjects={_subjects[:160]}")
        check("digest: second cron run already-sent, no double-send",
              r_again.status_code == 200
              and r_again.json().get("already_sent_today") is True
              and r_again.json().get("sent") == 0
              and len(_captured) == _sent_first,
              f"{r_again.status_code} {r_again.text[:120]} "
              f"captured={len(_captured)}")

        async def _scheduler_probe():
            runs = []

            async def runner(day):
                runs.append(day)
                return {}

            due = _dt2(2099, 1, 2, 18, 0, tzinfo=_tz2.utc)
            await server._daily_digest_scheduler(
                server.db, runner, hour_utc=17, interval_s=0,
                now_fn=lambda: due, max_iterations=3)
            second_claim = await server._claim_daily_digest(
                server.db, "2099-01-02")
            # Round16-D fencing: completed claim cannot be released
            # (no token / not running), so no reclaim same day.
            released = await server._release_daily_digest(
                server.db, "2099-01-02")
            reclaim = await server._claim_daily_digest(
                server.db, "2099-01-02")
            runs2 = []

            async def runner2(day):
                runs2.append(day)
                return {}

            early = _dt2(2099, 1, 3, 10, 0, tzinfo=_tz2.utc)
            await server._daily_digest_scheduler(
                server.db, runner2, hour_utc=17, interval_s=0,
                now_fn=lambda: early, max_iterations=2)
            # True proves the not-due scheduler never claimed that day.
            unclaimed = await server._claim_daily_digest(
                server.db, "2099-01-03")
            await server._release_daily_digest(
                server.db, "2099-01-03", unclaimed)
            return runs, second_claim, released, reclaim, runs2, unclaimed

        (_runs, _second, _released, _reclaim,
         _runs2, _unclaimed) = asyncio.run(_scheduler_probe())
        check("digest scheduler: due day claimed+run once in 3 ticks",
              _runs == ["2099-01-02"] and _second is False
              and _released is False and _reclaim is False,
              f"runs={_runs} second_claim={_second} "
              f"released={_released} reclaim={_reclaim}")
        check("digest scheduler: before hour no run, no claim",
              _runs2 == [] and isinstance(_unclaimed, str),
              f"runs={_runs2} unclaimed={_unclaimed}")

        # ============================================================
        # Round 4.1: points wallet / payments (points only, no cash,
        # no escrow, no seeker fees). There is no buy-points flow in
        # the product: points are earned (welcome/referral/share) or
        # admin-granted, and spent on boost/renew. Assert that shape
        # honestly instead of inventing a provider boundary.
        # ============================================================
        def me_id(headers):
            r = c.get("/api/auth/me", headers=headers)
            return r.json().get("id") if r.status_code == 200 else None

        def balance(headers):
            r = c.get("/api/coins/me", headers=headers)
            return r.json().get("balance") if r.status_code == 200 else None

        _, h_pts = register2("Smoke Points", "smoke_points",
                             f"51{suffix[:7]}", "SA")
        pts_id = me_id(h_pts) if h_pts else None
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE نقاط PT{suffix[:6]}", 52000),
                   headers=h_pts) if h_pts else None
        pts_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        if pts_id and pts_lid and h_admin:
            r_cfg = c.get("/api/economy/config")
            cfg = r_cfg.json() if r_cfg.status_code == 200 else {}
            check("points: economy config feature ladder 15/25/100, no purchase",
                  r_cfg.status_code == 200
                  and [(p.get("id"), p.get("cost"))
                       for p in cfg.get("boost_products", [])] == [
                      ("feature_1h", 15), ("feature_2h", 25),
                      ("feature_24h", 100)]
                  and cfg.get("concurrent_featured_limit") == 1
                  and cfg.get("inventory_cap_pct") == 20
                  and cfg.get("scarcity_markup_pct") == 50
                  and cfg.get("coins_expiry_days") == 180
                  and cfg.get("monthly_earn_cap") == 600
                  and not any(k in cfg for k in
                              ("currency", "packages", "prices",
                               "payment_provider")),
                  f"{r_cfg.status_code} keys={sorted(cfg)}")
            r_welcome = c.post("/api/coins/claim-welcome-bonus",
                               headers=h_pts)
            check("points: start at 0, welcome bonus needs verification",
                  balance(h_pts) == 0 and r_welcome.status_code == 403,
                  f"balance={balance(h_pts)} welcome={r_welcome.status_code}")
            r_boost0 = c.post(f"/api/listings/{pts_lid}/boost",
                              json={"product_id": "feature_24h",
                                    "idempotency_key":
                                        f"smoke-boost0-{suffix}"},
                              headers=h_pts)
            r_det = c.get(f"/api/listings/{pts_lid}")
            check("points: new account spend locked until verified+approved",
                  r_boost0.status_code == 403
                  and "coins_spend_locked" in r_boost0.text
                  and not r_det.json().get("is_boosted")
                  and balance(h_pts) == 0,
                  f"boost={r_boost0.status_code} "
                  f"is_boosted={r_det.json().get('is_boosted')}")
            # Verify email (welcome 30 auto-awards) + admin-approve
            # the listing (publish earn 5 pending 48h) to unlock spend.
            async def _pts_verify():
                tok_doc = await server.db.email_verify_tokens.find_one(
                    {"user_id": pts_id}, {"_id": 0, "token": 1})
                return (tok_doc or {}).get("token")
            _pts_tok = asyncio.run(_pts_verify())
            if _pts_tok:
                c.get("/api/auth/verify-email",
                      params={"token": _pts_tok})
            c.post(f"/api/admin/listings/{pts_lid}/approve",
                   headers=h_admin)
            r_me_pts = c.get("/api/coins/me", headers=h_pts)
            check("points: welcome 30 on verification, publish 5 pending",
                  balance(h_pts) == 30
                  and r_me_pts.json().get("pending_coins", 0) >= 5
                  and r_me_pts.json().get("spend_gate", {}).get(
                      "allowed") is True,
                  f"balance={balance(h_pts)} me={r_me_pts.text[:160]}")
            grant_body = {"user_id": pts_id, "amount": 300,
                          "purpose": "smoke_grant",
                          "idempotency_key": f"smoke-grant-{suffix}"}
            r_g1 = c.post("/api/admin/coins/grant", json=grant_body,
                          headers=h_admin)
            r_g2 = c.post("/api/admin/coins/grant", json=grant_body,
                          headers=h_admin)
            r_g3 = c.post("/api/admin/coins/grant", json=grant_body,
                          headers=h_pts)
            r_led = c.get("/api/coins/ledger", headers=h_pts)
            grants = [x for x in r_led.json()
                      if x.get("purpose") == "smoke_grant"] \
                if r_led.status_code == 200 else []
            check("points: admin grant once (idempotent), non-admin 403",
                  r_g1.status_code == 200 and r_g2.status_code == 200
                  and r_g2.json().get("duplicate") is True
                  and r_g3.status_code == 403
                  and balance(h_pts) == 330 and len(grants) == 1,
                  f"g1={r_g1.status_code} g2={r_g2.text[:80]} "
                  f"g3={r_g3.status_code} balance={balance(h_pts)} "
                  f"grants={len(grants)}")
            boost_key = f"smoke-boost-{suffix}"
            r_quote = c.get(f"/api/listings/{pts_lid}/boost/quote",
                            params={"product_id": "feature_24h"},
                            headers=h_pts)
            quote = r_quote.json().get("quote", {}) \
                if r_quote.status_code == 200 else {}
            check("points: feature quote discloses final price pre-charge",
                  r_quote.status_code == 200
                  and quote.get("base_cost") == 100
                  and quote.get("final_cost", 0) >= 100
                  and quote.get("concurrent_limit") == 1,
                  f"{r_quote.status_code} quote={quote}")
            r_b1 = c.post(f"/api/listings/{pts_lid}/boost",
                          json={"product_id": "feature_24h",
                                "idempotency_key": boost_key,
                                "expected_cost": quote.get("final_cost")},
                          headers=h_pts)
            r_det = c.get(f"/api/listings/{pts_lid}")
            check("points: feature charges quoted price, listing featured",
                  r_b1.status_code == 200
                  and r_b1.json().get("charged_coins")
                  == quote.get("final_cost")
                  and r_det.json().get("is_boosted") is True
                  and balance(h_pts) == 330 - quote.get("final_cost", 0),
                  f"{r_b1.status_code} {r_b1.text[:140]} "
                  f"balance={balance(h_pts)}")
            r_b2 = c.post(f"/api/listings/{pts_lid}/boost",
                          json={"product_id": "feature_24h",
                                "idempotency_key":
                                    f"smoke-boost-again-{suffix}"},
                          headers=h_pts)
            check("points: no re-feature before expiry (409, no charge)",
                  r_b2.status_code == 409
                  and balance(h_pts) == 330 - quote.get("final_cost", 0),
                  f"{r_b2.status_code} {r_b2.text[:120]}")
            c.delete(f"/api/listings/{pts_lid}/boost", headers=h_pts)
            r_b3 = c.post(f"/api/listings/{pts_lid}/boost",
                          json={"product_id": "feature_24h",
                                "idempotency_key": boost_key},
                          headers=h_pts)
            r_led = c.get("/api/coins/ledger", headers=h_pts)
            boost_rows = [x for x in r_led.json()
                          if x.get("purpose") == "listing_boost"] \
                if r_led.status_code == 200 else []
            check("points: replayed boost idempotency key never re-charges",
                  balance(h_pts) == 330 - quote.get("final_cost", 0)
                  and len(boost_rows) == 1
                  and r_b3.json().get("charged_coins", 0) == 0,
                  f"replay={r_b3.status_code} {r_b3.text[:120]} "
                  f"balance={balance(h_pts)} rows={len(boost_rows)}")
            spend_body = {"amount": 30, "purpose": "smoke_spend",
                          "idempotency_key": f"smoke-spend-{suffix}"}
            r_s1 = c.post("/api/coins/spend", json=spend_body,
                          headers=h_pts)
            r_s2 = c.post("/api/coins/spend", json=spend_body,
                          headers=h_pts)
            r_s3 = c.post("/api/coins/spend",
                          json={"amount": 99999, "purpose": "smoke_spend",
                                "idempotency_key":
                                    f"smoke-spend-big-{suffix}"},
                          headers=h_pts)
            r_s4 = c.post("/api/coins/spend",
                          json={"amount": 0, "purpose": "smoke_spend"},
                          headers=h_pts)
            check("points: spend idempotent, over-spend 402, zero 422",
                  r_s1.status_code == 200 and r_s2.status_code == 200
                  and r_s2.json().get("duplicate") is True
                  and r_s3.status_code == 402
                  and r_s4.status_code == 422
                  and balance(h_pts) == 300 - quote.get("final_cost", 0),
                  f"s1={r_s1.status_code} s2={r_s2.text[:80]} "
                  f"s3={r_s3.status_code} s4={r_s4.status_code} "
                  f"balance={balance(h_pts)}")
            # Renew: ALWAYS free (owner model), even if a legacy
            # lifecycle config still carries a renew_coins charge.
            put_control2("lifecycle", {"renew_coins": 20})

            async def _expire(lid):
                await server.db.listings.update_one(
                    {"id": lid},
                    {"$set": {"status": "expired",
                              "expires_at": "2020-01-01T00:00:00+00:00"}})

            asyncio.run(_expire(pts_lid))
            r_rn = c.post(f"/api/listings/{pts_lid}/renew", json={},
                          headers=h_pts)
            r_rn2 = c.post(f"/api/listings/{pts_lid}/renew", json={},
                           headers=h_pts)
            check("points: renew expired is free despite legacy config",
                  r_rn.status_code == 200
                  and r_rn.json().get("charged_coins") == 0
                  and r_rn.json().get("status") == "active"
                  and r_rn2.json().get("charged_coins") == 0
                  and r_rn2.json().get("already_renewed") is True
                  and balance(h_pts) == 300 - quote.get("final_cost", 0),
                  f"rn={r_rn.status_code} {r_rn.text[:120]} "
                  f"rn2={r_rn2.text[:100]} balance={balance(h_pts)}")
            put_control2("lifecycle", {"renew_coins": 99999})
            asyncio.run(_expire(pts_lid))
            r_rn3 = c.post(f"/api/listings/{pts_lid}/renew",
                           json={"idempotency_key":
                                 f"smoke-renew-big-{suffix}"},
                           headers=h_pts)
            r_det = c.get(f"/api/listings/{pts_lid}",
                          params={"country_code": "SA"})
            put_control2("lifecycle", {})
            check("points: renew free even at legacy renew_coins=99999",
                  r_rn3.status_code == 200
                  and r_rn3.json().get("charged_coins") == 0
                  and r_rn3.json().get("status") == "active"
                  and balance(h_pts) == 300 - quote.get("final_cost", 0)
                  and r_det.status_code in (200, 404),
                  f"rn={r_rn3.status_code} balance={balance(h_pts)}")
            cash = [
                c.get("/api/wallet/me", headers=h_pts),
                c.get("/api/wallet/transactions", headers=h_pts),
                c.post("/api/wallet/topup",
                       json={"amount": 100,
                             "idempotency_key": f"smoke-topup-{suffix}"},
                       headers=h_admin),
                c.post("/api/wallet/claim-welcome-bonus", headers=h_pts),
                c.post("/api/wallet/spend",
                       json={"amount": 10, "purpose": "boost",
                             "idempotency_key": f"smoke-wspend-{suffix}"},
                       headers=h_pts),
            ]
            check("points: every cash-wallet endpoint retired 410",
                  all(x.status_code == 410 for x in cash)
                  and balance(h_pts) == 300 - quote.get("final_cost", 0),
                  f"codes={[x.status_code for x in cash]}")
            buy = [c.post("/api/coins/purchase", json={"amount": 100},
                          headers=h_pts),
                   c.post("/api/coins/buy", json={"amount": 100},
                          headers=h_pts),
                   c.post("/api/payments/checkout", json={"amount": 100},
                          headers=h_pts)]
            check("points: no buy-points/checkout route exists (no provider)",
                  all(x.status_code in (404, 405) for x in buy),
                  f"codes={[x.status_code for x in buy]}")
            check("points: seeker paid nothing (job apply earlier, 0 ledger)",
                  balance(h_app) == 0
                  and c.get("/api/coins/ledger",
                            headers=h_app).json() == [],
                  f"applicant balance={balance(h_app)}")

        # ============================================================
        # Round 4.2: reports (listing/user, duplicate, admin queue +
        # actions, reporter privacy, trust interaction)
        # ============================================================
        _, h_rep_seller = register2("Smoke Reported", "smoke_reported",
                                    f"52{suffix[:7]}", "SA")
        rs_id = me_id(h_rep_seller) if h_rep_seller else None
        rep_token = f"RP{suffix[:6]}"
        r = c.post("/api/listings",
                   json={**car_payload(f"SMOKE بلاغ {rep_token}", 44000),
                         "show_phone": True,
                         "contact_phone_source": "custom",
                         "contact_phone": "+966500011223"},
                   headers=h_rep_seller) if h_rep_seller else None
        rs_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("reports: setup seller+listing", bool(rs_id and rs_lid),
              f"rs_id={rs_id} rs_lid={rs_lid} reg={bool(h_rep_seller)}")
        if rs_id and rs_lid and h_admin:
            def report(headers, ttype, tid, reason="محتوى مخالف للفحص"):
                return c.post("/api/reports", json={
                    "target_type": ttype, "target_id": tid,
                    "reason": reason}, headers=headers)

            def trust_of(uid):
                tmap = asyncio.run(server._seller_trust_map([uid]))
                return tmap.get(uid) or {}

            trust_before = trust_of(rs_id)
            r_rep = report(h_app, "listing", rs_lid)
            rep_id = r_rep.json().get("id") \
                if r_rep.status_code == 200 else None
            r_queue = c.get("/api/admin/reports", headers=h_admin)
            queue = r_queue.json() if r_queue.status_code == 200 else []
            mine = [x for x in queue if x.get("id") == rep_id]
            check("reports: listing report lands in admin queue w/ country",
                  r_rep.status_code == 200 and len(mine) == 1
                  and mine[0].get("target_type") == "listing"
                  and mine[0].get("target_id") == rs_lid
                  and mine[0].get("status") == "open"
                  and mine[0].get("country_code") == "SA"
                  and mine[0].get("reported_user_id") == rs_id,
                  f"{r_rep.status_code} mine={mine}")
            r_dup = report(h_app, "listing", rs_lid)
            r_queue = c.get("/api/admin/reports", headers=h_admin)
            same = [x for x in r_queue.json()
                    if x.get("target_id") == rs_lid
                    and x.get("reporter_id") == me_id(h_app)]
            check("reports: duplicate open report is idempotent, one row",
                  r_dup.status_code == 200
                  and r_dup.json().get("duplicate") is True
                  and r_dup.json().get("id") == rep_id
                  and len(same) == 1,
                  f"dup={r_dup.status_code} {r_dup.text[:100]} rows={len(same)}")
            trust_mid = trust_of(rs_id)
            check("reports: open report penalizes seller trust exactly once",
                  trust_mid.get("signals", {}).get("open_reports") == 1
                  and trust_mid.get("score", 0)
                  <= trust_before.get("score", 0),
                  f"before={trust_before.get('score')} "
                  f"mid={trust_mid.get('score')} "
                  f"open={trust_mid.get('signals', {}).get('open_reports')}")
            r_user_rep = report(h_saver, "user", rs_id,
                                "حساب مخالف للفحص")
            user_rep_id = r_user_rep.json().get("id") \
                if r_user_rep.status_code == 200 else None
            check("reports: user report accepted, trust counts it too",
                  r_user_rep.status_code == 200
                  and trust_of(rs_id).get("signals", {})
                  .get("open_reports") == 2,
                  f"{r_user_rep.status_code} {r_user_rep.text[:100]} "
                  f"open={trust_of(rs_id).get('signals', {}).get('open_reports')}")
            bad = [report(h_rep_seller, "user", rs_id),
                   report(h_rep_seller, "listing", rs_lid),
                   report(h_app, "listing", "no-such-listing"),
                   report(h_app, "user", "no-such-user"),
                   report(h_app, "banana", rs_lid),
                   report(h_app, "listing", rs_lid, reason=""),
                   report(h_eg, "listing", rs_lid),
                   report(h_eg, "user", rs_id)]
            check("reports: self/nonexistent/bogus/empty/cross-country refused",
                  [x.status_code for x in bad]
                  == [400, 400, 404, 404, 422, 422, 404, 404],
                  f"codes={[x.status_code for x in bad]}")
            reporter_id = me_id(h_app)
            r_det = c.get(f"/api/listings/{rs_lid}", headers=h_rep_seller)
            r_notif = c.get("/api/notifications", headers=h_rep_seller)
            r_queue_user = c.get("/api/admin/reports",
                                 headers=h_rep_seller)
            check("reports: reporter identity private, queue admin-only",
                  reporter_id not in r_det.text
                  and reporter_id not in r_notif.text
                  and "Smoke Applicant" not in r_notif.text
                  and r_queue_user.status_code == 403,
                  f"queue_as_seller={r_queue_user.status_code}")
            r_over = c.get("/api/admin/overview", headers=h_admin)
            over_rows = (r_over.json().get("queues", {})
                         .get("open_reports", [])) \
                if r_over.status_code == 200 else []
            r_center = c.get("/api/admin/reports/center",
                             params={"country_code": "SA"},
                             headers=h_admin)
            center = r_center.json() if r_center.status_code == 200 else {}
            check("reports: overview queue + centre expose actionable rows",
                  any(x.get("id") in (rep_id, user_rep_id)
                      and x.get("target_type") in ("listing", "user")
                      and x.get("target_id") for x in over_rows)
                  and center.get("country_code") == "SA"
                  and center.get("reports", {}).get("open", 0) >= 2,
                  f"overview={over_rows[:2]} center={r_center.status_code} "
                  f"{r_center.text[:200]}")
            r_close = c.post(f"/api/admin/reports/{rep_id}/close",
                             headers=h_admin)
            r_close2 = c.post(f"/api/admin/reports/{rep_id}/close",
                              headers=h_admin)
            r_close_bad = c.post("/api/admin/reports/no-such-id/close",
                                 headers=h_admin)
            r_close_user = c.post(
                f"/api/admin/reports/{user_rep_id}/close",
                headers=h_rep_seller)
            check("reports: admin close once, re-close 0, unknown 404",
                  r_close.status_code == 200
                  and r_close.json().get("updated") == 1
                  and r_close2.json().get("updated") == 0
                  and r_close_bad.status_code == 404
                  and r_close_user.status_code == 403,
                  f"close={r_close.text[:60]} re={r_close2.text[:60]} "
                  f"bad={r_close_bad.status_code} "
                  f"user={r_close_user.status_code}")
            c.post(f"/api/admin/reports/{user_rep_id}/close",
                   headers=h_admin)
            trust_after = trust_of(rs_id)
            r_rep2 = report(h_app, "listing", rs_lid)
            check("reports: closing restores trust; re-report after close ok",
                  trust_after.get("signals", {}).get("open_reports") == 0
                  and trust_after.get("score") == trust_before.get("score")
                  and r_rep2.status_code == 200
                  and r_rep2.json().get("id") != rep_id,
                  f"after_open={trust_after.get('signals', {}).get('open_reports')} "
                  f"re={r_rep2.status_code}")
            if r_rep2.status_code == 200:
                c.post(f"/api/admin/reports/{r_rep2.json()['id']}/close",
                       headers=h_admin)

        # ============================================================
        # Round 4.3: blocks (chat/contact/listing visibility both
        # ways, unblock, country isolation of block effects)
        # ============================================================
        _, h_blocker = register2("Smoke Blocker", "smoke_blocker",
                                 f"50{suffix[:7]}", "SA")
        _, h_blocked = register2("Smoke Blocked", "smoke_blocked",
                                 f"56{suffix[:7]}", "SA")
        blocker_id = me_id(h_blocker) if h_blocker else None
        blocked_id = me_id(h_blocked) if h_blocked else None
        blk_token = f"BK{suffix[:6]}"
        r = c.post("/api/listings",
                   json={**car_payload(f"SMOKE محظور {blk_token}", 43000),
                         "show_phone": True,
                         "contact_phone_source": "custom",
                         "contact_phone": "+966500044556"},
                   headers=h_blocked) if h_blocked else None
        blk_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        bb_token = f"BB{suffix[:6]}"
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE حاظر {bb_token}", 42000),
                   headers=h_blocker) if h_blocker else None
        bb_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("blocks: setup users+listings",
              bool(blocker_id and blocked_id and blk_lid and bb_lid),
              f"blocker={blocker_id} blocked={blocked_id} "
              f"blk_lid={blk_lid} bb_lid={bb_lid}")
        if blocker_id and blocked_id and blk_lid and bb_lid:
            def chat(headers, to, text="مرحبًا للفحص"):
                return c.post("/api/chat/send", json={
                    "receiver_id": to, "text": text}, headers=headers)

            def search_ids(headers, token):
                kw = {"headers": headers} if headers else {}
                r = c.get("/api/listings", params={
                    "category": "cars", "country_code": "SA", "q": token},
                    **kw)
                return [i.get("id") for i in r.json().get("items", [])] \
                    if r.status_code == 200 else ["<err>"]

            r_chat0 = chat(h_blocker, blocked_id)
            check("blocks: chat works before block (and is free)",
                  r_chat0.status_code == 200
                  and balance(h_blocker) == 0,
                  f"{r_chat0.status_code} {r_chat0.text[:100]}")
            r_self = c.post(f"/api/blocks/{blocker_id}", headers=h_blocker)
            r_unk = c.post("/api/blocks/no-such-user", headers=h_blocker)
            r_blk = c.post(f"/api/blocks/{blocked_id}", headers=h_blocker)
            r_blk2 = c.post(f"/api/blocks/{blocked_id}", headers=h_blocker)
            r_st = c.get(f"/api/blocks/{blocked_id}/status",
                         headers=h_blocker)
            r_st_rev = c.get(f"/api/blocks/{blocker_id}/status",
                             headers=h_blocked)
            check("blocks: block ok+idempotent, self 400, unknown 404, "
                  "reverse status private",
                  r_self.status_code == 400 and r_unk.status_code == 404
                  and r_blk.status_code == 200
                  and r_blk2.status_code == 200
                  and r_st.json().get("blocked_by_me") is True
                  and r_st_rev.json().get("blocked_by_me") is False,
                  f"self={r_self.status_code} unk={r_unk.status_code} "
                  f"st={r_st.text[:80]} rev={r_st_rev.text[:80]}")
            r_c1 = chat(h_blocker, blocked_id)
            r_c2 = chat(h_blocked, blocker_id)
            r_comment = c.post(f"/api/listings/{blk_lid}/comments",
                               json={"text": "تعليق للفحص"},
                               headers=h_blocker)
            check("blocks: chat both ways + comment contact refused 403",
                  r_c1.status_code == 403 and r_c2.status_code == 403
                  and r_comment.status_code == 403,
                  f"c1={r_c1.status_code} c2={r_c2.status_code} "
                  f"comment={r_comment.status_code}")
            check("blocks: listings hidden both ways in authed search, "
                  "anonymous unaffected",
                  blk_lid not in search_ids(h_blocker, blk_token)
                  and bb_lid not in search_ids(h_blocked, bb_token)
                  and blk_lid in search_ids(None, blk_token)
                  and bb_lid in search_ids(None, bb_token),
                  f"blocker_sees={search_ids(h_blocker, blk_token)} "
                  f"blocked_sees={search_ids(h_blocked, bb_token)} "
                  f"anon={search_ids(None, blk_token)}")
            r_d1 = c.get(f"/api/listings/{blk_lid}", headers=h_blocker)
            r_d2 = c.get(f"/api/listings/{bb_lid}", headers=h_blocked)
            r_d3 = c.get(f"/api/listings/{blk_lid}")
            check("blocks: detail (incl. phone) hidden both ways, anon 200",
                  r_d1.status_code == 404 and r_d2.status_code == 404
                  and r_d3.status_code == 200
                  and "+966500044556" in r_d3.text
                  and "+966500044556" not in r_d1.text,
                  f"d1={r_d1.status_code} d2={r_d2.status_code} "
                  f"d3={r_d3.status_code}")
            # Country isolation: the SA block must not touch the EG
            # market, and cross-country chat stays refused by country
            # rules regardless of blocks.
            eg_token = f"EG{suffix[:6]}"
            r = c.post("/api/listings",
                       json=car_payload(f"SMOKE مصر {eg_token}", 800000,
                                         city="القاهرة"),
                       headers=h_eg) if h_eg else None
            eg_lid = r.json().get("id") if r is not None and \
                r.status_code == 200 else None
            r_eg_search = c.get("/api/listings", params={
                "category": "cars", "country_code": "EG", "q": eg_token},
                headers=h_blocker)
            r_eg_chat = chat(h_eg, blocked_id) if h_eg else None
            check("blocks: EG market/chat unaffected by SA block pair",
                  eg_lid is not None
                  and eg_lid in [i.get("id") for i in
                                 r_eg_search.json().get("items", [])]
                  and r_eg_chat is not None
                  and r_eg_chat.status_code in (400, 403, 404, 409),
                  f"eg_lid={eg_lid} search={r_eg_search.status_code} "
                  f"chat={r_eg_chat.status_code if r_eg_chat else '-'}")
            r_un = c.delete(f"/api/blocks/{blocked_id}",
                            headers=h_blocker)
            r_un2 = c.delete(f"/api/blocks/{blocked_id}",
                             headers=h_blocker)
            r_st = c.get(f"/api/blocks/{blocked_id}/status",
                         headers=h_blocker)
            r_c3 = chat(h_blocked, blocker_id)
            check("blocks: unblock restores chat + visibility, idempotent",
                  r_un.status_code == 200 and r_un2.status_code == 200
                  and r_st.json().get("blocked_by_me") is False
                  and r_c3.status_code == 200
                  and blk_lid in search_ids(h_blocker, blk_token)
                  and c.get(f"/api/listings/{blk_lid}",
                            headers=h_blocker).status_code == 200,
                  f"un={r_un.status_code} chat={r_c3.status_code} "
                  f"search={search_ids(h_blocker, blk_token)}")

        # ============================================================
        # Round 5.1: points earn/grant flows (referral, share-open,
        # grant/spend idempotency-key mismatch). Welcome-bonus earn
        # lives with verification tiers in 5.5 (identity gate).
        # ============================================================
        def phone5():
            return "5" + str(uuid.uuid4().int)[:8]

        def email_token(uid):
            async def _tok():
                doc = await server.db.email_verify_tokens.find_one(
                    {"user_id": uid}, {"_id": 0, "token": 1})
                return (doc or {}).get("token")
            return asyncio.run(_tok())

        _, h_inviter = register2("Smoke Inviter", "smoke_inviter",
                                 phone5(), "SA")
        inviter_id = me_id(h_inviter) if h_inviter else None
        r_ref = c.get("/api/referral/me", headers=h_inviter) if h_inviter else None
        ref_code = r_ref.json().get("code") if r_ref is not None and \
            r_ref.status_code == 200 else None
        check("earn: referral code issued, zero invited/points",
              bool(ref_code) and r_ref.json().get("invited_count") == 0
              and balance(h_inviter) == 0,
              f"code={ref_code} {r_ref.text[:100] if r_ref else ''}")
        if inviter_id and ref_code:
            r_inv = c.post("/api/auth/register", json={
                "name": "Smoke Invitee",
                "email": f"smoke_invitee_{suffix}@example.com",
                "password": "StrongPass@123", "phone": phone5(),
                "country_code": "SA", "referral_code": ref_code.lower(),
            })
            invitee_id = me_id({"Authorization":
                                f"Bearer {r_inv.json()['access_token']}"}) \
                if r_inv.status_code == 200 else None
            r_me = c.get("/api/referral/me", headers=h_inviter)
            check("earn: referral pending until invitee verifies email",
                  r_inv.status_code == 200 and bool(invitee_id)
                  and balance(h_inviter) == 0
                  and r_me.json().get("invited_count") == 0
                  and r_me.json().get("qualified_count") == 0,
                  f"reg={r_inv.status_code} balance={balance(h_inviter)} "
                  f"me={r_me.text[:120]}")
            tok = email_token(invitee_id) if invitee_id else None
            r_ver = c.get("/api/auth/verify-email", params={"token": tok}) \
                if tok else None
            r_ver2 = c.get("/api/auth/verify-email", params={"token": tok}) \
                if tok else None
            r_me = c.get("/api/referral/me", headers=h_inviter)
            check("earn: email alone does not qualify invite, replay 400",
                  r_ver is not None and r_ver.status_code == 200
                  and r_ver2.status_code == 400
                  and balance(h_inviter) == 0
                  and r_me.json().get("qualified_count") == 0
                  and r_me.json().get("reward_points") == 0,
                  f"ver={r_ver.status_code if r_ver else '-'} "
                  f"replay={r_ver2.status_code if r_ver2 else '-'} "
                  f"balance={balance(h_inviter)}")
            # Qualify: 7-day-old account + approved listing pays
            # inviter 20 + invitee 20 (invitee already has welcome 30).
            async def _age_invitee():
                from datetime import datetime as _dt, timedelta as _td, timezone as _tz
                await server.db.users.update_one(
                    {"id": invitee_id},
                    {"$set": {"created_at": (
                        _dt.now(_tz.utc) - _td(days=8)).isoformat()}})
            asyncio.run(_age_invitee())
            h_invitee = {"Authorization":
                         f"Bearer {r_inv.json()['access_token']}"}
            r_inv_ad = c.post(
                "/api/listings",
                json=car_payload(f"SMOKE مدعو {suffix[:6]}", 33000),
                headers=h_invitee)
            inv_ad_id = r_inv_ad.json().get("id") \
                if r_inv_ad.status_code == 200 else None
            if inv_ad_id and h_admin:
                c.post(f"/api/admin/listings/{inv_ad_id}/approve",
                       headers=h_admin)
            r_me = c.get("/api/referral/me", headers=h_inviter)
            check("earn: qualified invite pays 20/20 once",
                  balance(h_inviter) == 20
                  and balance(h_invitee) == 50
                  and r_me.json().get("qualified_count") == 1
                  and r_me.json().get("reward_points") == 20,
                  f"inviter={balance(h_inviter)} "
                  f"invitee={balance(h_invitee)} me={r_me.text[:120]}")
            # Bogus code: registers fine, attributes nobody.
            r_bogus = c.post("/api/auth/register", json={
                "name": "Smoke Bogus Ref",
                "email": f"smoke_bogusref_{suffix}@example.com",
                "password": "StrongPass@123", "phone": phone5(),
                "country_code": "SA", "referral_code": "NOPE1234",
            })
            # Cross-country: an EG signup must not earn for an SA
            # inviter (total country isolation; leaderboard already
            # refuses to mix markets).
            r_x = c.post("/api/auth/register", json={
                "name": "Smoke EG Invitee",
                "email": f"smoke_eginvitee_{suffix}@example.com",
                "password": "StrongPass@123",
                "phone": "10" + str(uuid.uuid4().int)[:8],
                "country_code": "EG", "referral_code": ref_code,
            })
            x_id = me_id({"Authorization":
                          f"Bearer {r_x.json()['access_token']}"}) \
                if r_x.status_code == 200 else None
            x_tok = email_token(x_id) if x_id else None
            if x_tok:
                c.get("/api/auth/verify-email", params={"token": x_tok})
            r_me = c.get("/api/referral/me", headers=h_inviter)
            check("earn: bogus + cross-country referral earn nothing",
                  r_bogus.status_code == 200 and r_x.status_code == 200
                  and balance(h_inviter) == 20
                  and r_me.json().get("invited_count") == 1,
                  f"bogus={r_bogus.status_code} x={r_x.status_code} "
                  f"balance={balance(h_inviter)} "
                  f"invited={r_me.json().get('invited_count')}")
            r_open = c.post("/api/referral/open", json={
                "code": ref_code, "visitor_id": f"visitor-{suffix}",
                "session_id": f"session-{suffix}", "platform": "web"})
            r_open_bad = c.post("/api/referral/open", json={
                "code": "NOPE1234", "visitor_id": f"visitor-{suffix}",
                "session_id": f"session-{suffix}", "platform": "web"})
            check("earn: referral link open tracked, bogus code 404, no pay",
                  r_open.status_code == 200
                  and r_open_bad.status_code == 404
                  and balance(h_inviter) == 20,
                  f"open={r_open.status_code} bad={r_open_bad.status_code}")

        # Share-open earn: sharer shares a seller listing; qualified
        # anonymous opens pay 2, duplicates/self pay 0, and rotating
        # visitor_ids (client-chosen, unauthenticated) must hit a
        # daily cap instead of minting without bound.
        _, h_sharer = register2("Smoke Sharer", "smoke_sharer",
                                phone5(), "SA")
        share_token5 = f"SH{suffix[:6]}"
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE مشاركة {share_token5}", 41000),
                   headers=h_sa)
        share_lid = r.json().get("id") if r.status_code == 200 else None
        if h_sharer and share_lid:
            share_body = {"client_share_id": f"smoke-share-{suffix}",
                          "channel": "whatsapp"}
            r_sh1 = c.post(f"/api/listings/{share_lid}/shares",
                           json=share_body, headers=h_sharer)
            r_sh2 = c.post(f"/api/listings/{share_lid}/shares",
                           json=share_body, headers=h_sharer)
            share_id = (r_sh1.json().get("share") or {}).get("id") \
                if r_sh1.status_code == 200 else None
            r_sh_eg = c.post(f"/api/listings/{share_lid}/shares",
                             json={"client_share_id":
                                   f"smoke-share-eg-{suffix}"},
                             headers=h_eg) if h_eg else None
            check("earn: share create idempotent, EG user cannot share SA ad",
                  bool(share_id) and r_sh2.json().get("duplicate") is True
                  and (r_sh2.json().get("share") or {}).get("id") == share_id
                  and r_sh_eg is not None and r_sh_eg.status_code == 404,
                  f"share={share_id} dup={r_sh2.text[:80]} "
                  f"eg={r_sh_eg.status_code if r_sh_eg else '-'}")
            if share_id:
                def share_open(visitor, headers=None):
                    kw = {"headers": headers} if headers else {}
                    return c.post(f"/api/shares/{share_id}/open", json={
                        "visitor_id": visitor,
                        "session_id": f"session-{visitor}",
                        "platform": "web"}, **kw)

                r_o1 = share_open(f"visitor-a-{suffix}")
                r_o2 = share_open(f"visitor-a-{suffix}")
                r_self = share_open(f"visitor-self-{suffix}",
                                    headers=h_sharer)
                check("earn: share open pays 1 once; duplicate/self pay 0",
                      r_o1.json().get("qualified") is True
                      and r_o1.json().get("reward") == 1
                      and r_o2.json().get("qualified") is False
                      and r_self.json().get("reason") == "self_open"
                      and balance(h_sharer) == 1,
                      f"o1={r_o1.text[:100]} o2={r_o2.text[:80]} "
                      f"self={r_self.text[:80]} balance={balance(h_sharer)}")
                last = None
                for i in range(30):
                    last = share_open(f"visitor-rot-{i}-{suffix}")
                check("earn: visitor-id rotation hits daily share cap 10",
                      balance(h_sharer) == 10
                      and last is not None
                      and last.json().get("qualified") is False
                      and last.json().get("reason") == "daily_cap",
                      f"balance={balance(h_sharer)} "
                      f"last={last.text[:100] if last else ''}")

        # Grant/spend: an idempotency key replayed with a DIFFERENT
        # amount must conflict, never silently report the old grant.
        _, h_grant = register2("Smoke Grant", "smoke_grant", phone5(), "SA")
        grant_id = me_id(h_grant) if h_grant else None
        if grant_id and h_admin:
            # Slice B spend gate: verify (welcome 30) + approved ad.
            _gtok = email_token(grant_id)
            if _gtok:
                c.get("/api/auth/verify-email", params={"token": _gtok})
            r_gad = c.post("/api/listings", json=car_payload(
                f"SMOKE منح {suffix[:6]}", 21000), headers=h_grant)
            if r_gad.status_code == 200:
                c.post("/api/admin/listings/"
                       f"{r_gad.json().get('id')}/approve",
                       headers=h_admin)
            g_body = {"user_id": grant_id, "amount": 50,
                      "purpose": "smoke_grant5",
                      "idempotency_key": f"smoke-grant5-{suffix}"}
            r_g = c.post("/api/admin/coins/grant", json=g_body,
                         headers=h_admin)
            r_g_dup = c.post("/api/admin/coins/grant", json=g_body,
                             headers=h_admin)
            r_g_mis = c.post("/api/admin/coins/grant",
                             json={**g_body, "amount": 5000},
                             headers=h_admin)
            r_g_404 = c.post("/api/admin/coins/grant",
                             json={"user_id": "no-such-user", "amount": 10,
                                   "purpose": "smoke_grant5",
                                   "idempotency_key": f"smoke-grant5-404-{suffix}"},
                             headers=h_admin)
            r_g_neg = c.post("/api/admin/coins/grant",
                             json={"user_id": grant_id, "amount": -10,
                                   "purpose": "smoke_grant5",
                                   "idempotency_key": f"smoke-grant5-neg-{suffix}"},
                             headers=h_admin)
            check("grant: once, same-key mismatch 409, unknown 404, neg 422",
                  r_g.status_code == 200
                  and r_g_dup.json().get("duplicate") is True
                  and r_g_mis.status_code == 409
                  and r_g_404.status_code == 404
                  and r_g_neg.status_code == 422
                  and balance(h_grant) == 80,
                  f"g={r_g.status_code} mis={r_g_mis.status_code} "
                  f"404={r_g_404.status_code} neg={r_g_neg.status_code} "
                  f"balance={balance(h_grant)}")
            s_body = {"amount": 10, "purpose": "smoke_spend5",
                      "idempotency_key": f"smoke-spend5-{suffix}"}
            r_s = c.post("/api/coins/spend", json=s_body, headers=h_grant)
            r_s_mis = c.post("/api/coins/spend",
                             json={**s_body, "amount": 40},
                             headers=h_grant)
            check("grant: spend key mismatch 409, balance untouched",
                  r_s.status_code == 200 and r_s_mis.status_code == 409
                  and balance(h_grant) == 70,
                  f"s={r_s.status_code} mis={r_s_mis.status_code} "
                  f"balance={balance(h_grant)}")

        # ============================================================
        # Round 5.2: offers (create/revise/counter/accept/reject/
        # expiry, privacy, country + block isolation)
        # ============================================================
        _, h_oseller = register2("Smoke Offer Seller", "smoke_oseller",
                                 phone5(), "SA")
        _, h_obuyer = register2("Smoke Offer Buyer", "smoke_obuyer",
                                phone5(), "SA")
        _, h_obuyer2 = register2("Smoke Offer Buyer2", "smoke_obuyer2",
                                 phone5(), "SA")
        oseller_id = me_id(h_oseller) if h_oseller else None
        offer_token = f"OF{suffix[:6]}"
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE عرض {offer_token}", 60000),
                   headers=h_oseller) if h_oseller else None
        offer_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("offers: setup seller+listing", bool(oseller_id and offer_lid),
              f"seller={oseller_id} lid={offer_lid}")
        if oseller_id and offer_lid and h_obuyer and h_obuyer2:
            def offer(headers, amount, cid=None, lid=None):
                body = {"amount": amount, "message": "عرض للفحص"}
                if cid:
                    body["client_offer_id"] = cid
                return c.post(f"/api/listings/{lid or offer_lid}/offers",
                              json=body, headers=headers)

            ocid = f"smoke-offer-{suffix}"
            r_o = offer(h_obuyer, 50000, ocid)
            offer_id = r_o.json().get("id") if r_o.status_code == 200 else None
            r_o_replay = offer(h_obuyer, 50000, ocid)
            r_o_mis = offer(h_obuyer, 51000, ocid)
            r_seller_list = c.get(f"/api/listings/{offer_lid}/offers",
                                  headers=h_oseller)
            r_buyer_list = c.get(f"/api/listings/{offer_lid}/offers",
                                 headers=h_obuyer)
            r_mine_b = c.get("/api/offers/mine", params={"role": "buyer"},
                             headers=h_obuyer)
            r_mine_s = c.get("/api/offers/mine", params={"role": "seller"},
                             headers=h_oseller)
            r_mine_3 = c.get("/api/offers/mine", headers=h_obuyer2)
            check("offers: create pending, replay same, mismatch 409, "
                  "seller-only list, mine by role",
                  r_o.status_code == 200
                  and r_o.json().get("status") == "pending"
                  and r_o_replay.json().get("idempotent_replay") is True
                  and r_o_replay.json().get("id") == offer_id
                  and r_o_mis.status_code == 409
                  and [x.get("id") for x in r_seller_list.json()] == [offer_id]
                  and r_buyer_list.status_code == 403
                  and any(x.get("id") == offer_id for x in r_mine_b.json())
                  and any(x.get("id") == offer_id and x.get("is_seller")
                          for x in r_mine_s.json())
                  and r_mine_3.json() == [],
                  f"o={r_o.status_code} mis={r_o_mis.status_code} "
                  f"seller_list={r_seller_list.status_code} "
                  f"buyer_list={r_buyer_list.status_code}")
            r_revise = offer(h_obuyer, 52000)
            bad_offers = [offer(h_oseller, 50000), offer(h_obuyer, 0),
                          offer(h_obuyer, -5),
                          offer(h_obuyer, 50000, lid="no-such-listing"),
                          offer(h_eg, 50000) if h_eg else None]
            check("offers: revise pending in place; self/zero/neg/"
                  "nonexistent/cross-country refused",
                  r_revise.status_code == 200
                  and r_revise.json().get("id") == offer_id
                  and r_revise.json().get("amount") == 52000
                  and [x.status_code if x else None for x in bad_offers]
                  == [400, 422, 422, 404, 404],
                  f"revise={r_revise.text[:100]} "
                  f"bad={[x.status_code if x else None for x in bad_offers]}")

            def decide(headers, action, oid=None, **kw):
                return c.patch(f"/api/listing-offers/{oid or offer_id}",
                               json={"action": action, **kw},
                               headers=headers)

            r_buyer_decide = decide(h_obuyer, "accept")
            r_counter = decide(h_oseller, "counter", counter_amount=56000)
            r_new_while_countered = offer(h_obuyer, 54000)
            r_seller_decide_counter = decide(h_oseller, "accept")
            act_id = f"smoke-offer-act-{suffix}"
            r_accept = decide(h_obuyer, "accept", client_action_id=act_id)
            r_accept_replay = decide(h_obuyer, "accept",
                                     client_action_id=act_id)
            r_closed = decide(h_oseller, "reject")
            check("offers: counter flow, role gates, accept counter, "
                  "closed immutable, action replay idempotent",
                  r_buyer_decide.status_code == 403
                  and r_counter.status_code == 200
                  and r_counter.json().get("status") == "countered"
                  and r_new_while_countered.status_code == 409
                  and r_seller_decide_counter.status_code == 403
                  and r_accept.status_code == 200
                  and r_accept.json().get("status") == "accepted"
                  and r_accept.json().get("accepted_amount") == 56000
                  and r_accept_replay.json().get("idempotent_replay") is True
                  and r_closed.status_code == 409,
                  f"bd={r_buyer_decide.status_code} "
                  f"counter={r_counter.status_code} "
                  f"new={r_new_while_countered.status_code} "
                  f"accept={r_accept.text[:100]} "
                  f"closed={r_closed.status_code}")
            # Reject + expiry paths with the second buyer.
            r_o2 = offer(h_obuyer2, 45000)
            offer2_id = r_o2.json().get("id") if r_o2.status_code == 200 \
                else None
            r_reject = decide(h_oseller, "reject", oid=offer2_id)
            r_o3 = offer(h_obuyer2, 46000)
            offer3_id = r_o3.json().get("id") if r_o3.status_code == 200 \
                else None
            if offer3_id:
                async def _expire_offer():
                    await server.db.listing_offers.update_one(
                        {"id": offer3_id},
                        {"$set": {"expires_at":
                                  "2020-01-01T00:00:00+00:00"}})
                asyncio.run(_expire_offer())
            r_exp_decide = decide(h_oseller, "accept", oid=offer3_id)
            r_mine_exp = c.get("/api/offers/mine", params={"role": "buyer"},
                               headers=h_obuyer2)
            exp_row = [x for x in r_mine_exp.json()
                       if x.get("id") == offer3_id]
            check("offers: reject closes; expired decide 409 + shown expired",
                  r_reject.status_code == 200
                  and r_reject.json().get("status") == "rejected"
                  and bool(offer3_id) and offer3_id != offer2_id
                  and r_exp_decide.status_code == 409
                  and exp_row and exp_row[0].get("status") == "expired",
                  f"reject={r_reject.status_code} "
                  f"exp_decide={r_exp_decide.status_code} row={exp_row}")
            # Blocks: a blocked buyer cannot open a negotiation, and
            # blocking mid-negotiation freezes decisions both ways.
            _, h_obuyer3 = register2("Smoke Offer Buyer3", "smoke_obuyer3",
                                     phone5(), "SA")
            obuyer3_id = me_id(h_obuyer3) if h_obuyer3 else None
            r_o4 = offer(h_obuyer3, 47000) if h_obuyer3 else None
            offer4_id = r_o4.json().get("id") if r_o4 is not None and \
                r_o4.status_code == 200 else None
            if obuyer3_id:
                c.post(f"/api/blocks/{obuyer3_id}", headers=h_oseller)
            r_blocked_decide = decide(h_oseller, "accept", oid=offer4_id)
            r_blocked_new = offer(h_obuyer3, 48000) if h_obuyer3 else None
            if obuyer3_id:
                c.delete(f"/api/blocks/{obuyer3_id}", headers=h_oseller)
            r_after_unblock = decide(h_oseller, "reject", oid=offer4_id)
            check("offers: block freezes create+decide, unblock restores",
                  bool(offer4_id)
                  and r_blocked_decide.status_code == 403
                  and r_blocked_new is not None
                  and r_blocked_new.status_code == 403
                  and r_after_unblock.status_code == 200,
                  f"decide={r_blocked_decide.status_code} "
                  f"new={r_blocked_new.status_code if r_blocked_new else '-'} "
                  f"unblock={r_after_unblock.status_code}")

        # ============================================================
        # Round 5.3: chat/messages (idempotent send, unread/read,
        # reactions, delete scopes, message report, phone privacy)
        # ============================================================
        _, h_chata = register2("Smoke Chat A", "smoke_chata", phone5(), "SA")
        chatb_phone = phone5()
        _, h_chatb = register2("Smoke Chat B", "smoke_chatb",
                               chatb_phone, "SA")
        _, h_chatc = register2("Smoke Chat C", "smoke_chatc", phone5(), "SA")
        chata_id = me_id(h_chata) if h_chata else None
        chatb_id = me_id(h_chatb) if h_chatb else None
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE محادثة CH{suffix[:6]}", 39000),
                   headers=h_chatb) if h_chatb else None
        chat_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("chat: setup users+listing",
              bool(chata_id and chatb_id and chat_lid),
              f"a={chata_id} b={chatb_id} lid={chat_lid}")
        if chata_id and chatb_id and chat_lid and h_chatc:
            cmid = f"smoke-msg-{suffix}-1"
            msg_body = {"receiver_id": chatb_id, "listing_id": chat_lid,
                        "text": "هل السيارة متاحة للفحص؟",
                        "client_message_id": cmid}
            r_m1 = c.post("/api/chat/send", json=msg_body, headers=h_chata)
            r_m1_replay = c.post("/api/chat/send", json=msg_body,
                                 headers=h_chata)
            r_m1_mis = c.post("/api/chat/send",
                              json={**msg_body, "text": "رسالة مختلفة"},
                              headers=h_chata)
            convo_id = r_m1.json().get("convo_id") \
                if r_m1.status_code == 200 else None
            msg1_id = r_m1.json().get("id") if r_m1.status_code == 200 \
                else None
            r_convos_b = c.get("/api/chat/conversations", headers=h_chatb)
            convo_b = [x for x in r_convos_b.json()
                       if x.get("id") == convo_id]
            check("chat: send+replay one message, key mismatch 409, "
                  "unread=1, no phone leak in conversation list",
                  r_m1.status_code == 200
                  and r_m1_replay.json().get("id") == msg1_id
                  and r_m1_mis.status_code == 409
                  and convo_b and convo_b[0].get("unread") == 1
                  and chatb_phone not in r_convos_b.text
                  and "phone_full" not in r_convos_b.text,
                  f"m1={r_m1.status_code} mis={r_m1_mis.status_code} "
                  f"convo={convo_b}")
            bad_chat = [
                c.post("/api/chat/send", json={"receiver_id": chata_id,
                                               "text": "x"},
                       headers=h_chata),
                c.post("/api/chat/send", json={"receiver_id": chatb_id,
                                               "text": "  "},
                       headers=h_chata),
                c.post("/api/chat/send", json={"receiver_id": chatb_id,
                                               "text": "x" * 4001},
                       headers=h_chata),
                c.post("/api/chat/send", json={"receiver_id": "no-such-user",
                                               "text": "x"},
                       headers=h_chata),
                c.post("/api/chat/send",
                       json={"receiver_id": chatb_id, "text": "x",
                             "listing_id": "no-such-listing"},
                       headers=h_chata),
                c.post("/api/chat/send",
                       json={"receiver_id": chatb_id, "text": "x"},
                       headers=h_eg) if h_eg else None,
            ]
            check("chat: self/empty/too-long/unknown/bad-listing/"
                  "cross-country refused",
                  [x.status_code if x else None for x in bad_chat]
                  == [400, 400, 413, 404, 404, 409],
                  f"codes={[x.status_code if x else None for x in bad_chat]}")
            r_msgs_b = c.get(f"/api/chat/messages/{convo_id}",
                             headers=h_chatb)
            r_msgs_c = c.get(f"/api/chat/messages/{convo_id}",
                             headers=h_chatc)
            r_convos_b2 = c.get("/api/chat/conversations", headers=h_chatb)
            convo_b2 = [x for x in r_convos_b2.json()
                        if x.get("id") == convo_id]
            check("chat: receiver read marks read+unread 0, third party 403",
                  r_msgs_b.status_code == 200
                  and len(r_msgs_b.json()) == 1
                  and r_msgs_b.json()[0].get("read") is True
                  and r_msgs_c.status_code == 403
                  and convo_b2 and convo_b2[0].get("unread") == 0,
                  f"b={r_msgs_b.status_code} c={r_msgs_c.status_code} "
                  f"unread={convo_b2[0].get('unread') if convo_b2 else '-'}")
            r_reply = c.post("/api/chat/send", json={
                "receiver_id": chata_id, "text": "متاحة، تفضل",
                "reply_to": {"id": msg1_id},
                "client_message_id": f"smoke-msg-{suffix}-2"},
                headers=h_chatb)
            msg2_id = r_reply.json().get("id") \
                if r_reply.status_code == 200 else None
            r_reply_bad = c.post("/api/chat/send", json={
                "receiver_id": chata_id, "text": "رد على رسالة غريبة",
                "reply_to": {"id": "no-such-message"}},
                headers=h_chatb)
            check("chat: reply snapshots original, foreign reply 404",
                  r_reply.status_code == 200
                  and (r_reply.json().get("reply_to") or {}).get("id")
                  == msg1_id
                  and r_reply_bad.status_code == 404,
                  f"reply={r_reply.status_code} bad={r_reply_bad.status_code}")
            r_react1 = c.post(f"/api/chat/messages/{msg1_id}/react",
                              json={"emoji": "👍"}, headers=h_chatb)
            r_react2 = c.post(f"/api/chat/messages/{msg1_id}/react",
                              json={"emoji": "❤️"}, headers=h_chatb)
            r_react3 = c.post(f"/api/chat/messages/{msg1_id}/react",
                              json={"emoji": "❤️"}, headers=h_chatb)
            r_react_c = c.post(f"/api/chat/messages/{msg1_id}/react",
                               json={"emoji": "👍"}, headers=h_chatc)
            check("chat: reaction replace + toggle-off, third party 403",
                  r_react1.json().get("reactions") == {"👍": [chatb_id]}
                  and r_react2.json().get("reactions") == {"❤️": [chatb_id]}
                  and r_react3.json().get("reactions") == {}
                  and r_react_c.status_code == 403,
                  f"r1={r_react1.text[:80]} r2={r_react2.text[:80]} "
                  f"r3={r_react3.text[:80]} c={r_react_c.status_code}")
            # Mobile sends ONLY {reason} here — that shape must work,
            # dedupe, and refuse self/empty reports (trust inflation).
            r_rep_m = c.post(f"/api/chat/messages/{msg2_id}/report",
                             json={"reason": "inappropriate_content"},
                             headers=h_chata)
            r_rep_dup = c.post(f"/api/chat/messages/{msg2_id}/report",
                               json={"reason": "inappropriate_content"},
                               headers=h_chata)
            r_rep_self = c.post(f"/api/chat/messages/{msg2_id}/report",
                                json={"reason": "بلاغ ذاتي"},
                                headers=h_chatb)
            r_rep_empty = c.post(f"/api/chat/messages/{msg2_id}/report",
                                 json={"reason": ""}, headers=h_chata)
            r_rep_c = c.post(f"/api/chat/messages/{msg2_id}/report",
                             json={"reason": "غريب"}, headers=h_chatc)
            check("chat: message report {reason} works, deduped, "
                  "self/empty/third-party refused",
                  r_rep_m.status_code == 200
                  and r_rep_dup.status_code == 200
                  and r_rep_dup.json().get("id") == r_rep_m.json().get("id")
                  and r_rep_dup.json().get("duplicate") is True
                  and r_rep_self.status_code == 400
                  and r_rep_empty.status_code == 422
                  and r_rep_c.status_code == 403,
                  f"rep={r_rep_m.status_code} {r_rep_m.text[:80]} "
                  f"dup={r_rep_dup.text[:80]} self={r_rep_self.status_code} "
                  f"empty={r_rep_empty.status_code} c={r_rep_c.status_code}")
            if r_rep_m.status_code == 200 and h_admin:
                c.post(f"/api/admin/reports/{r_rep_m.json()['id']}/close",
                       headers=h_admin)
            r_del_me = c.post(f"/api/chat/messages/{msg2_id}/delete-for-me",
                              headers=h_chata)
            r_msgs_a = c.get(f"/api/chat/messages/{convo_id}",
                             headers=h_chata)
            r_msgs_b2 = c.get(f"/api/chat/messages/{convo_id}",
                              headers=h_chatb)
            r_del_other = c.delete(f"/api/chat/messages/{msg1_id}",
                                   headers=h_chatb)
            r_del_own = c.delete(f"/api/chat/messages/{msg1_id}",
                                 headers=h_chata)
            r_msgs_b3 = c.get(f"/api/chat/messages/{convo_id}",
                              headers=h_chatb)
            tomb = [m for m in r_msgs_b3.json() if m.get("id") == msg1_id]
            check("chat: delete-for-me self-only; delete-own tombstones",
                  r_del_me.status_code == 200
                  and msg2_id not in [m.get("id") for m in r_msgs_a.json()]
                  and msg2_id in [m.get("id") for m in r_msgs_b2.json()]
                  and r_del_other.status_code == 403
                  and r_del_own.status_code == 200
                  and tomb and tomb[0].get("deleted") is True
                  and tomb[0].get("text") is None,
                  f"del_me={r_del_me.status_code} "
                  f"other={r_del_other.status_code} "
                  f"own={r_del_own.status_code} tomb={tomb}")

        # ============================================================
        # Round 5.4: stories + reels (story feed vs video listings)
        # Reels page reads GET /listings and keeps video rows; the
        # home story rail reads GET /listings/stories. Both must be
        # country-isolated and block-aware for signed-in viewers.
        # ============================================================
        _, h_story = register2("Smoke Story", "smoke_story", phone5(), "SA")
        story_id5 = me_id(h_story) if h_story else None
        vid = "https://example.com/smoke-reel.mp4"
        story_token = f"ST{suffix[:6]}"
        r = c.post("/api/listings", json={
            **car_payload(f"SMOKE ستوري {story_token}", 38000),
            "listing_format": "story", "videos": [vid],
        }, headers=h_story) if h_story else None
        story_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("stories: create story-format listing with video",
              r is not None and r.status_code == 200
              and r.json().get("listing_format") == "story"
              and bool(story_lid),
              f"{r.status_code if r else '-'} {r.text[:140] if r else ''}")
        if story_lid and h_story:
            def story_feed(cc, headers=None):
                kw = {"headers": headers} if headers else {}
                rr = c.get("/api/listings/stories",
                           params={"country_code": cc, "limit": 20}, **kw)
                return rr, [i.get("id") for i in rr.json().get("items", [])] \
                    if rr.status_code == 200 else []

            r_feed, feed_sa = story_feed("SA")
            _, feed_eg = story_feed("EG")
            _, feed_cars = story_feed("SA")
            r_feed_jobs = c.get("/api/listings/stories", params={
                "country_code": "SA", "category": "jobs"})
            check("stories: feed SA-only, category filter, format normalized",
                  story_lid in feed_sa and story_lid not in feed_eg
                  and story_lid not in [i.get("id") for i in
                                        r_feed_jobs.json().get("items", [])]
                  and all(i.get("listing_format") == "story"
                          for i in r_feed.json().get("items", [])),
                  f"sa={story_lid in feed_sa} eg={story_lid in feed_eg} "
                  f"jobs={r_feed_jobs.status_code}")
            r_novid = c.post("/api/listings", json={
                **car_payload(f"SMOKE ستوري بلا فيديو {story_token}", 37000),
                "listing_format": "story",
            }, headers=h_story)
            r_general = c.post("/api/listings", json={
                "title": f"SMOKE ستوري عام {story_token}",
                "description": "ستوري بفئة عامة يجب أن يرفض",
                "price": 100, "category": "general",
                "listing_format": "story", "videos": [vid],
                "city": "الرياض", "show_phone": False,
            }, headers=h_story)
            check("stories: no-video and general-category stories refused",
                  r_novid.status_code == 422
                  and r_general.status_code in (400, 422),
                  f"novid={r_novid.status_code} {r_novid.text[:100]} "
                  f"general={r_general.status_code} {r_general.text[:100]}")
            # Reel = standard listing with a video: in the reels
            # source (/listings, videos kept), never in story feed.
            reel_token = f"RL{suffix[:6]}"
            r_reel = c.post("/api/listings", json={
                **car_payload(f"SMOKE ريل {reel_token}", 36000),
                "videos": [vid],
            }, headers=h_story)
            reel_lid = r_reel.json().get("id") \
                if r_reel.status_code == 200 else None
            r_reels_src = c.get("/api/listings", params={
                "country_code": "SA", "q": reel_token, "limit": 30})
            reel_rows = [i for i in r_reels_src.json().get("items", [])
                         if i.get("id") == reel_lid] \
                if r_reels_src.status_code == 200 else []
            _, feed_after = story_feed("SA")
            r_reels_eg = c.get("/api/listings", params={
                "country_code": "EG", "q": reel_token, "limit": 30})
            check("reels: video listing in SA reels source w/ videos, "
                  "not in stories, not in EG",
                  bool(reel_lid) and reel_rows
                  and reel_rows[0].get("videos") == [vid]
                  and reel_lid not in feed_after
                  and reel_lid not in [i.get("id") for i in
                                       r_reels_eg.json().get("items", [])],
                  f"reel={reel_lid} rows={reel_rows} "
                  f"in_stories={reel_lid in feed_after}")
            # Explicit standard + legacy is_story must not resurrect.
            r_std = c.post("/api/listings", json={
                **car_payload(f"SMOKE قياسي {story_token}", 35000),
                "listing_format": "standard", "videos": [vid],
                "custom_fields": {"make": "تويوتا", "model": "كامري",
                                  "year": 2021, "transmission": "automatic",
                                  "fuel_type": "petrol",
                                  "condition": "excellent",
                                  "seller_type": "individual",
                                  "is_story": True},
            }, headers=h_story)
            std_lid = r_std.json().get("id") \
                if r_std.status_code == 200 else None
            _, feed_std = story_feed("SA")
            check("stories: explicit standard + is_story stays standard",
                  r_std.status_code == 200
                  and r_std.json().get("listing_format") == "standard"
                  and std_lid not in feed_std,
                  f"{r_std.status_code} fmt={r_std.json().get('listing_format') if r_std.status_code == 200 else '?'}")
            # Blocked seller: hidden from the signed-in story feed
            # (like search/detail), anonymous feed unaffected.
            _, h_story_viewer = register2("Smoke Story Viewer",
                                          "smoke_story_viewer",
                                          phone5(), "SA")
            if h_story_viewer and story_id5:
                c.post(f"/api/blocks/{story_id5}", headers=h_story_viewer)
            _, feed_blocked = story_feed("SA", headers=h_story_viewer)
            _, feed_anon = story_feed("SA")
            if h_story_viewer and story_id5:
                c.delete(f"/api/blocks/{story_id5}",
                         headers=h_story_viewer)
            check("stories: blocked seller hidden authed, anon unaffected",
                  story_lid not in feed_blocked
                  and story_lid in feed_anon,
                  f"blocked_has={story_lid in feed_blocked} "
                  f"anon_has={story_lid in feed_anon}")

        # ============================================================
        # Round 5.5: verification tiers (none -> contact -> identity,
        # expiry/revoke drop, welcome earn gate, public surfaces)
        # ============================================================
        ver_phone = phone5()
        _, h_ver = register2("Smoke Verified", "smoke_verified",
                             ver_phone, "SA")
        ver_id = me_id(h_ver) if h_ver else None
        if ver_id and h_admin:
            r_v0 = c.get("/api/users/me/verification", headers=h_ver)
            r_t0 = c.get(f"/api/sellers/{ver_id}/trust")
            r_p0 = c.get("/api/verify/phone",
                         params={"phone": f"+966{ver_phone}",
                                 "country_code": "SA"})
            check("verify: fresh account tier none, trust new/no badge, "
                  "phone lookup coarse (no identity leak)",
                  r_v0.json().get("tier") == "none"
                  and r_t0.json().get("tier") == "new"
                  and r_t0.json().get("badge") is False
                  and r_p0.json().get("found") is True
                  and r_p0.json().get("phone_verified") is False
                  and r_p0.json().get("identity_verified") is False
                  and ver_id not in r_p0.text
                  and "smoke_verified" not in r_p0.text,
                  f"v={r_v0.text[:100]} trust={r_t0.text[:100]} "
                  f"phone={r_p0.text[:120]}")
            _orig_twilio = server._twilio_verify_request

            async def _fake_twilio(phone_full, *, code=None):
                if code is None:
                    return {"status": "pending"}
                return {"status": "approved" if code == "123456"
                        else "pending"}

            server._twilio_verify_request = _fake_twilio
            try:
                r_start_x = c.post("/api/auth/phone-verification/start",
                                   json={"phone": ver_phone,
                                         "country_code": "EG"},
                                   headers=h_ver)
                r_start = c.post("/api/auth/phone-verification/start",
                                 json={"phone": ver_phone}, headers=h_ver)
                r_wrong = c.post("/api/auth/phone-verification/confirm",
                                 json={"phone": ver_phone, "code": "000000"},
                                 headers=h_ver)
                r_v_mid = c.get("/api/users/me/verification", headers=h_ver)
                r_confirm = c.post("/api/auth/phone-verification/confirm",
                                   json={"phone": ver_phone,
                                         "code": "123456"},
                                   headers=h_ver)
            finally:
                server._twilio_verify_request = _orig_twilio
            r_v1 = c.get("/api/users/me/verification", headers=h_ver)
            r_p1 = c.get("/api/verify/phone",
                         params={"phone": f"+966{ver_phone}",
                                 "country_code": "SA"})
            check("verify: phone code wrong 400, correct -> contact tier; "
                  "cross-country start 409",
                  r_start_x.status_code == 409
                  and r_start.status_code == 200
                  and r_wrong.status_code == 400
                  and r_v_mid.json().get("tier") == "none"
                  and r_confirm.status_code == 200
                  and r_v1.json().get("tier") == "contact"
                  and r_v1.json().get("phone_verified") is True
                  and r_p1.json().get("phone_verified") is True,
                  f"start_x={r_start_x.status_code} "
                  f"start={r_start.status_code} wrong={r_wrong.status_code} "
                  f"confirm={r_confirm.status_code} v={r_v1.text[:100]}")
            r_id_nonadmin = c.put(
                f"/api/admin/users/{ver_id}/identity-verification",
                json={"verified": True, "expires_days": 365},
                headers=h_ver)
            r_id = c.put(f"/api/admin/users/{ver_id}/identity-verification",
                         json={"verified": True, "expires_days": 365,
                               "method": "admin_review"},
                         headers=h_admin)
            r_v2 = c.get("/api/users/me/verification", headers=h_ver)
            r_t2 = c.get(f"/api/sellers/{ver_id}/trust")
            r_welcome = c.post("/api/coins/claim-welcome-bonus",
                               headers=h_ver)
            r_welcome2 = c.post("/api/coins/claim-welcome-bonus",
                                headers=h_ver)
            check("verify: admin identity -> identity tier, trust earned, "
                  "welcome 30 once on phone verification (non-admin 403)",
                  r_id_nonadmin.status_code == 403
                  and r_id.status_code == 200
                  and r_v2.json().get("tier") == "identity"
                  and r_v2.json().get("identity_verified") is True
                  and "identity_verified" in r_t2.json().get("earned", [])
                  and "phone_verified" in r_t2.json().get("earned", [])
                  and r_welcome.status_code == 409
                  and r_welcome2.status_code == 409
                  and balance(h_ver) == 30,
                  f"id={r_id.status_code} v={r_v2.text[:120]} "
                  f"trust={r_t2.text[:140]} welcome={r_welcome.status_code}")
            # Expiry: identity lapses -> tier drops to contact on
            # every surface, no cron involved.
            async def _expire_identity():
                await server.db.users.update_one(
                    {"id": ver_id},
                    {"$set": {"identity_expires_at":
                              "2020-01-01T00:00:00+00:00"}})
            asyncio.run(_expire_identity())
            r_v3 = c.get("/api/users/me/verification", headers=h_ver)
            r_p3 = c.get("/api/verify/phone",
                         params={"phone": f"+966{ver_phone}",
                                 "country_code": "SA"})
            r_t3 = c.get(f"/api/sellers/{ver_id}/trust")
            check("verify: expired identity drops to contact everywhere",
                  r_v3.json().get("tier") == "contact"
                  and r_v3.json().get("identity_expired") is True
                  and r_v3.json().get("identity_verified") is False
                  and r_p3.json().get("identity_verified") is False
                  and "identity_verified" not in r_t3.json().get("earned", []),
                  f"v={r_v3.text[:140]} phone={r_p3.text[:100]} "
                  f"trust={r_t3.text[:120]}")
            r_revoke = c.put(
                f"/api/admin/users/{ver_id}/identity-verification",
                json={"verified": False}, headers=h_admin)
            r_v4 = c.get("/api/users/me/verification", headers=h_ver)
            r_id_404 = c.put(
                "/api/admin/users/no-such-user/identity-verification",
                json={"verified": True}, headers=h_admin)
            check("verify: revoke clears identity, unknown user 404",
                  r_revoke.status_code == 200
                  and r_v4.json().get("tier") == "contact"
                  and r_v4.json().get("identity_verified") is False
                  and r_v4.json().get("identity_method") is None
                  and r_id_404.status_code == 404,
                  f"revoke={r_revoke.status_code} v={r_v4.text[:120]} "
                  f"404={r_id_404.status_code}")

        # ============================================================
        # Round 6: search filters, favorites, saved searches CRUD,
        # price alerts, leaderboard, storefronts, AI auth, media.
        # ============================================================
        def phone6():
            return "5" + str(uuid.uuid4().int)[:8]

        _, h6_seller = register2("Smoke R6 Seller", "smoke_r6_seller",
                                 phone6(), "SA")
        _, h6_buyer = register2("Smoke R6 Buyer", "smoke_r6_buyer",
                                phone6(), "SA")
        _, h6_eg = register2("Smoke R6 EG", "smoke_r6_eg",
                             "10" + str(uuid.uuid4().int)[:8], "EG")
        seller6 = me_id(h6_seller) if h6_seller else None
        buyer6 = me_id(h6_buyer) if h6_buyer else None
        tok6 = uuid.uuid4().hex[:8]
        r = c.post("/api/listings", json={
            **car_payload(f"SMOKE R6 {tok6} كامري", 60000),
            "show_phone": False}, headers=h6_seller) if h6_seller else None
        lid6 = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("r6: setup seller/buyer/listing (phone hidden)",
              bool(seller6 and buyer6 and lid6),
              f"seller={seller6} lid={lid6}")
        if seller6 and buyer6 and lid6:
            # Search filters: price band + category + country isolation.
            def ids6(params, headers=None):
                kw = {"headers": headers} if headers else {}
                rr = c.get("/api/listings", params=params, **kw)
                return rr, [i.get("id") for i in rr.json().get("items", [])] \
                    if rr.status_code == 200 else []
            _, in_band = ids6({"category": "cars", "country_code": "SA",
                               "q": tok6, "min_price": 50000,
                               "max_price": 70000})
            _, out_band = ids6({"category": "cars", "country_code": "SA",
                                "q": tok6, "min_price": 70001})
            _, eg_ids = ids6({"category": "cars", "country_code": "EG",
                              "q": tok6})
            r_bad = c.get("/api/listings", params={
                "country_code": "SA", "min_price": 90000,
                "max_price": 1000})
            check("r6 search: price band in/out, EG isolation, "
                  "inverted band rejected or empty",
                  lid6 in in_band and lid6 not in out_band
                  and lid6 not in eg_ids
                  and r_bad.status_code in (200, 400, 422),
                  f"in={lid6 in in_band} out={lid6 in out_band} "
                  f"bad={r_bad.status_code}")
            # POST90: legacy GET /api/search retired; full-text is
            # /api/listings?q= (same engine + country isolation).
            r_ft = c.get("/api/listings", params={"q": tok6,
                                                  "country_code": "SA"})
            r_ft_eg = c.get("/api/listings", params={"q": tok6,
                                                     "country_code": "EG"})
            r_ft_retired = c.get("/api/search", params={"q": tok6,
                                                        "country_code": "SA"})
            check("r6 search: full-text SA finds, EG excludes, "
                  "legacy /search 404",
                  lid6 in [i.get("id") for i in r_ft.json().get("items", [])]
                  and lid6 not in [i.get("id")
                                   for i in r_ft_eg.json().get("items", [])]
                  and r_ft_retired.status_code == 404,
                  f"sa={r_ft.status_code} eg={r_ft_eg.status_code} "
                  f"retired={r_ft_retired.status_code}")
            # Favorites toggle/check/list + no hidden-phone leak.
            r_f1 = c.post(f"/api/favorites/{lid6}", headers=h6_buyer)
            r_fc = c.get(f"/api/favorites/{lid6}/check", headers=h6_buyer)
            r_fl = c.get("/api/favorites", headers=h6_buyer)
            r_f_eg = c.post(f"/api/favorites/{lid6}", headers=h6_eg)
            check("r6 favorites: toggle on, check, list card-only "
                  "(no contact_phone), EG buyer 404",
                  r_f1.json().get("favorited") is True
                  and r_fc.json().get("favorited") is True
                  and lid6 in [i.get("id") for i in r_fl.json()]
                  and "contact_phone" not in r_fl.text
                  and r_f_eg.status_code in (404, 409),
                  f"f={r_f1.status_code} eg={r_f_eg.status_code} "
                  f"leak={'contact_phone' in r_fl.text}")
            r_f2 = c.delete(f"/api/favorites/{lid6}", headers=h6_buyer)
            r_f3 = c.delete(f"/api/favorites/{lid6}", headers=h6_buyer)
            check("r6 favorites: delete idempotent",
                  r_f2.json().get("favorited") is False
                  and r_f3.json().get("favorited") is False,
                  f"{r_f2.status_code}/{r_f3.status_code}")
            # Saved searches CRUD + run card-only + ownership.
            r_ss = c.post("/api/search/save", json={
                "q": tok6, "category": "cars", "country_code": "SA",
                "min_price": 1, "max_price": 999999}, headers=h6_buyer)
            sid6 = r_ss.json().get("id") if r_ss.status_code == 200 else None
            r_ss2 = c.post("/api/search/save", json={
                "q": tok6, "category": "cars", "country_code": "SA",
                "min_price": 1, "max_price": 999999}, headers=h6_buyer)
            r_list = c.get("/api/search/saved", headers=h6_buyer)
            r_run = c.get(f"/api/search/saved/{sid6}/run",
                          headers=h6_buyer) if sid6 else None
            r_run_other = c.get(f"/api/search/saved/{sid6}/run",
                                headers=h6_seller) if sid6 else None
            check("r6 saved: create+dedupe same id, list, run finds "
                  "card-only, other user 404",
                  bool(sid6) and r_ss2.json().get("id") == sid6
                  and sid6 in [x.get("id") for x in r_list.json()]
                  and r_run is not None
                  and lid6 in [i.get("id")
                               for i in r_run.json().get("items", [])]
                  and "contact_phone" not in r_run.text
                  and r_run_other is not None
                  and r_run_other.status_code == 404,
                  f"sid={sid6} run={r_run.status_code if r_run else '-'}")
            r_ss_bad = c.post("/api/search/save", json={
                "q": tok6, "country_code": "EG"}, headers=h6_buyer)
            r_del = c.delete(f"/api/search/saved/{sid6}",
                             headers=h6_buyer) if sid6 else None
            r_del2 = c.delete(f"/api/search/saved/{sid6}",
                              headers=h6_buyer) if sid6 else None
            check("r6 saved: cross-country save 409, delete then 404",
                  r_ss_bad.status_code == 409
                  and r_del is not None and r_del.status_code == 200
                  and r_del2 is not None and r_del2.status_code == 404,
                  f"bad={r_ss_bad.status_code}")
            # Price alerts: create/list/delete, own/invalid/cross-country.
            r_pa = c.post(f"/api/price-alerts/{lid6}",
                          json={"target_price": 50000}, headers=h6_buyer)
            r_pa_list = c.get("/api/price-alerts", headers=h6_buyer)
            r_pa_own = c.post(f"/api/price-alerts/{lid6}",
                              json={"target_price": 50000},
                              headers=h6_seller)
            r_pa_bad = c.post(f"/api/price-alerts/{lid6}",
                              json={"target_price": -5}, headers=h6_buyer)
            r_pa_eg = c.post(f"/api/price-alerts/{lid6}",
                             json={"target_price": 50000}, headers=h6_eg)
            check("r6 price-alerts: stored+listed, own 400, "
                  "invalid 422, EG 404/409",
                  r_pa.status_code == 200
                  and r_pa.json().get("stored") is True
                  and lid6 in [x.get("listing_id")
                               for x in r_pa_list.json()]
                  and r_pa_own.status_code == 400
                  and r_pa_bad.status_code == 422
                  and r_pa_eg.status_code in (404, 409),
                  f"pa={r_pa.status_code} own={r_pa_own.status_code} "
                  f"bad={r_pa_bad.status_code} eg={r_pa_eg.status_code}")
            r_pa_del = c.delete(f"/api/price-alerts/{lid6}",
                                headers=h6_buyer)
            r_pa_del2 = c.delete(f"/api/price-alerts/{lid6}",
                                 headers=h6_buyer)
            check("r6 price-alerts: delete idempotent",
                  r_pa_del.json().get("deleted") is True
                  and r_pa_del2.json().get("deleted") is False,
                  f"{r_pa_del.text[:60]}")
            # Leaderboard: unverified invitee must not count.
            r_ref6 = c.get("/api/referral/me", headers=h6_seller)
            code6 = r_ref6.json().get("code")
            c.post("/api/auth/register", json={
                "name": "Smoke R6 Sybil",
                "email": f"smoke_r6_sybil_{suffix}@example.com",
                "password": "StrongPass@123", "phone": phone6(),
                "country_code": "SA", "referral_code": code6})
            r_ref6b = c.get("/api/referral/me", headers=h6_seller)
            r_board = c.get("/api/referral/leaderboard",
                            params={"country_code": "SA", "limit": 50})
            check("r6 leaderboard: unverified sybil earns no count, "
                  "no invitee_id leak, board country-scoped",
                  r_ref6b.json().get("invited_count") == 0
                  and "invitee_id" not in r_ref6b.text
                  and r_board.status_code == 200
                  and all(x.get("country_code") == "SA"
                          for x in r_board.json()),
                  f"invited={r_ref6b.json().get('invited_count')} "
                  f"board={r_board.status_code}")
            # Storefront: partial update, https-only, contact filter.
            r_store = c.put("/api/users/me/storefront", json={
                "store_name": f"متجر الفحص {tok6}",
                "store_description": "سيارات مضمونة"},
                headers=h6_seller)
            r_store_bad = c.put("/api/users/me/storefront", json={
                "store_description": "اتصل 0501234567 الآن"},
                headers=h6_seller)
            r_store_http = c.put("/api/users/me/storefront", json={
                "store_logo": "http://example.com/x.png"},
                headers=h6_seller)
            r_prof = c.get(f"/api/sellers/{seller6}")
            check("r6 storefront: update+public profile, phone in "
                  "description 422, http logo 422",
                  r_store.status_code == 200
                  and r_prof.json().get("store_name", "").endswith(tok6)
                  and r_store_bad.status_code == 422
                  and r_store_http.status_code == 422,
                  f"store={r_store.status_code} "
                  f"bad={r_store_bad.status_code} "
                  f"http={r_store_http.status_code}")
            # Ratings: no chat yet 403; after chat ok; raw author_id out.
            r_rate0 = c.post(f"/api/sellers/{seller6}/ratings",
                             json={"stars": 5, "comment": "ممتاز"},
                             headers=h6_buyer)
            c.post("/api/chat/send", json={
                "receiver_id": seller6, "text": "هل السيارة متاحة؟"},
                headers=h6_buyer)
            r_rate = c.post(f"/api/sellers/{seller6}/ratings",
                            json={"stars": 5, "comment": "تعامل راقٍ"},
                            headers=h6_buyer)
            r_rates = c.get(f"/api/sellers/{seller6}/ratings")
            r_rate_eg = c.post(f"/api/sellers/{seller6}/ratings",
                               json={"stars": 1, "comment": "x"},
                               headers=h6_eg)
            check("r6 ratings: chat-gated, then ok, author_id hidden, "
                  "EG rater 404",
                  r_rate0.status_code == 403
                  and r_rate.status_code == 200
                  and "author_id" not in r_rates.text
                  and r_rate_eg.status_code == 404,
                  f"r0={r_rate0.status_code} r={r_rate.status_code} "
                  f"eg={r_rate_eg.status_code}")
            # AI auth: admin surfaces closed, authed surfaces need token.
            r_ai_admin = c.get("/api/ai/providers/status",
                               headers=h6_buyer)
            r_ai_anon = c.post("/api/ai/suggest-category",
                               json={"title": "كامري"})
            # POST90: duplicate /api/ai/price-suggest retired;
            # /api/listings/suggest-price is the surviving surface.
            r_ai_price = c.post("/api/listings/suggest-price", json={
                "category": "cars", "country_code": "SA"})
            check("r6 AI: provider status admin-only, suggest-category "
                  "needs auth, suggest-price answers or 4xx (no 500)",
                  r_ai_admin.status_code in (401, 403)
                  and r_ai_anon.status_code in (401, 403)
                  and r_ai_price.status_code < 500,
                  f"admin={r_ai_admin.status_code} "
                  f"anon={r_ai_anon.status_code} "
                  f"price={r_ai_price.status_code}")
            # Media: signature folder exact-match only.
            os.environ.setdefault("CLOUDINARY_API_SECRET", "smoke-secret")
            os.environ.setdefault("CLOUDINARY_CLOUD_NAME", "smokecloud")
            os.environ.setdefault("CLOUDINARY_API_KEY", "smokekey")
            r_sig_ok = c.get("/api/cloudinary/signature",
                             params={"folder": "listings"},
                             headers=h6_seller)
            r_sig_evil = c.get("/api/cloudinary/signature",
                               params={"folder": "listings_evil"},
                               headers=h6_seller)
            r_sig_trav = c.get("/api/cloudinary/signature",
                               params={"folder": "listings/../../ads"},
                               headers=h6_seller)
            r_sig_anon = c.get("/api/cloudinary/signature",
                               params={"folder": "listings"})
            check("r6 media: signature own folder only, prefix/traversal "
                  "400, anon 401",
                  r_sig_ok.status_code == 200
                  and r_sig_ok.json().get("folder")
                  == f"listings/{seller6}"
                  and r_sig_evil.status_code == 400
                  and r_sig_trav.status_code == 400
                  and r_sig_anon.status_code in (401, 403),
                  f"ok={r_sig_ok.status_code} "
                  f"evil={r_sig_evil.status_code} "
                  f"trav={r_sig_trav.status_code} "
                  f"anon={r_sig_anon.status_code}")
            # Banned seller disappears from public surfaces.
            async def _ban6():
                await server.db.users.update_one(
                    {"id": seller6}, {"$set": {"banned": True}})
            asyncio.run(_ban6())
            r_ban_prof = c.get(f"/api/sellers/{seller6}")
            r_ban_trust = c.get(f"/api/sellers/{seller6}/trust")
            r_ban_rates = c.get(f"/api/sellers/{seller6}/ratings")
            check("r6 banned seller: profile/trust/ratings 404",
                  r_ban_prof.status_code == 404
                  and r_ban_trust.status_code == 404
                  and r_ban_rates.status_code == 404,
                  f"{r_ban_prof.status_code}/{r_ban_trust.status_code}/"
                  f"{r_ban_rates.status_code}")

        # ============================================================
        # Round 7: documented leftovers — composite cursor, per-user
        # row caps, trending poisoning, media refcount, referral
        # unique index, reputation country snapshot.
        # ============================================================
        _, h7 = register2("Smoke R7", "smoke_r7",
                          "5" + str(uuid.uuid4().int)[:8], "SA")
        uid7 = me_id(h7) if h7 else None
        check("r7: setup user", bool(uid7), f"uid={uid7}")
        if uid7:
            from datetime import datetime as _dt7, timedelta as _td7, \
                timezone as _tz7
            _now7 = _dt7.now(_tz7.utc)
            async def _seed7():
                docs = [{
                    "id": f"smoke-r7-{i:02d}", "user_id": uid7,
                    "title": f"SMOKE R7 {i}", "description": "cursor",
                    "price": 777000 + i, "currency_code": "SAR",
                    "category": "cars", "subcategory": "cars_used",
                    "country_code": "SA", "status": "active",
                    "moderation": "approved", "slug": f"smoke-r7-{i}",
                    "images": [], "views": 0, "favorites": 0,
                    "is_boosted": i < 3,
                    "created_at": _now7.isoformat(),
                    "updated_at": _now7.isoformat(),
                    "expires_at": (_now7 + _td7(days=30)).isoformat(),
                } for i in range(25)]
                await server.db.listings.insert_many(docs)
                await server.db.saved_searches.insert_many([{
                    "id": f"r7-ss-{i}", "user_id": uid7,
                    "country_code": "SA", "q": f"r7q{i}",
                    "q_lower": f"r7q{i}", "category": None, "city": None,
                    "min_price": None, "max_price": None,
                    "created_at": _now7.isoformat(),
                    "updated_at": _now7.isoformat(),
                } for i in range(50)])
                await server.db.users.insert_many([
                    {"id": "r7-a1", "name": "R7 A1",
                     "email": "r7a1@example.com", "country_code": "SA"},
                    {"id": "r7-a2", "name": "R7 A2",
                     "email": "r7a2@example.com", "country_code": "EG"}])
                await server.db.ratings.insert_many([
                    {"id": "r7-rate-sa", "author_id": "r7-a1",
                     "seller_id": uid7, "stars": 5, "comment": "sa",
                     "country_code": "SA",
                     "created_at": _now7.isoformat()},
                    {"id": "r7-rate-eg", "author_id": "r7-a2",
                     "seller_id": uid7, "stars": 1, "comment": "eg",
                     "country_code": "EG",
                     "created_at": _now7.isoformat()}])
            asyncio.run(_seed7())
            _band = {"country_code": "SA", "min_price": 777000,
                     "max_price": 777999, "limit": 20}
            r_p1 = c.get("/api/listings", params=_band)
            _p1 = [i["id"] for i in r_p1.json().get("items", [])]
            _cur = r_p1.json().get("next_cursor")
            r_p2 = c.get("/api/listings",
                         params={**_band, "cursor": _cur}) if _cur else None
            _p2 = [i["id"] for i in r_p2.json().get("items", [])] \
                if r_p2 is not None else []
            check("r7 cursor: composite pages disjoint+complete under "
                  "identical created_at + boosted head",
                  len(_p1) == 20 and bool(_cur) and len(_p2) == 5
                  and not set(_p1) & set(_p2)
                  and len(set(_p1 + _p2)) == 25,
                  f"p1={len(_p1)} p2={len(_p2)} cur={bool(_cur)}")
            r_cap = c.post("/api/search/save", json={
                "q": "r7-new-term", "country_code": "SA"}, headers=h7)
            r_cap_upd = c.post("/api/search/save", json={
                "q": "r7q0", "country_code": "SA"}, headers=h7)
            check("r7 row cap: 51st saved search 409, existing update ok",
                  r_cap.status_code == 409
                  and r_cap_upd.status_code == 200,
                  f"new={r_cap.status_code} upd={r_cap_upd.status_code}")
            _term7 = "r7trend" + uuid.uuid4().hex[:6]
            for _ in range(5):
                c.post("/api/search/log", json={
                    "query": _term7, "country_code": "SA"},
                    headers={"User-Agent": "r7-bot"})
            c.post("/api/search/log", json={
                "query": _term7, "country_code": "SA"},
                headers={"User-Agent": "r7-other"})
            r_tr = c.get("/api/search/trending",
                         params={"country_code": "SA", "limit": 30})
            _counts = {x["query"]: x["count"] for x in r_tr.json()}
            check("r7 trending: 5 same-identity logs count once, "
                  "second identity counts",
                  _counts.get(_term7) == 2,
                  f"count={_counts.get(_term7)}")
            async def _media7():
                url = ("https://res.cloudinary.com/demo/image/upload/"
                       "v1/listings/r7shared.jpg")
                await server.db.listings.insert_many([
                    {"id": "r7-media-a", "user_id": uid7,
                     "images": [url], "country_code": "SA",
                     "status": "active"},
                    {"id": "r7-media-b", "user_id": uid7,
                     "images": [url], "country_code": "SA",
                     "status": "active"}])
                destroyed = []
                _orig = server.cloudinary.uploader.destroy
                server.cloudinary.uploader.destroy = \
                    lambda pid, **kw: destroyed.append(pid) or \
                    {"result": "ok"}
                try:
                    s1 = await server._cleanup_listing_media(
                        "r7-media-a", {"images": [url]})
                    await server.db.listings.delete_one(
                        {"id": "r7-media-b"})
                    s2 = await server._cleanup_listing_media(
                        "r7-media-a", {"images": [url]})
                finally:
                    server.cloudinary.uploader.destroy = _orig
                return s1, s2, destroyed
            _s1, _s2, _destroyed = asyncio.run(_media7())
            check("r7 media refcount: shared asset kept, destroyed "
                  "only after last reference gone",
                  _s1.get("skipped_referenced") == 1
                  and _s2.get("images_deleted") == 1
                  and len(_destroyed) == 1,
                  f"s1={_s1} s2={_s2} destroyed={_destroyed}")
            async def _ref7():
                names = [ix.get("name") async for ix in
                         server.db.users.list_indexes()]
                dup = False
                try:
                    await server.db.users.insert_one({
                        "id": "r7-dup", "email": "r7dup@example.com",
                        "referral_code": "R7DUPCODE1"})
                    await server.db.users.insert_one({
                        "id": "r7-dup2", "email": "r7dup2@example.com",
                        "referral_code": "R7DUPCODE1"})
                except Exception:
                    dup = True
                return names, dup
            _ix_names, _dup = asyncio.run(_ref7())
            check("r7 referral: partial unique index exists, duplicate "
                  "code rejected",
                  "referral_code_unique" in _ix_names and _dup,
                  f"indexes={_ix_names} dup_rejected={_dup}")
            r_prof7 = c.get(f"/api/sellers/{uid7}")
            r_rates7 = c.get(f"/api/sellers/{uid7}/ratings")
            check("r7 reputation snapshot: EG rating does not count "
                  "on SA profile/list",
                  r_prof7.json().get("rating_count") == 1
                  and r_prof7.json().get("rating_avg") == 5
                  and len(r_rates7.json()) == 1,
                  f"prof={r_prof7.json().get('rating_avg')}/"
                  f"{r_prof7.json().get('rating_count')} "
                  f"list={len(r_rates7.json())}")

        # ============================================================
        # City landing quality gates (SEO S3 thresholds)
        # city >=10 listings + >=3 sellers; city-category >=8 + >=3.
        # Gate fixtures are seeded directly (read-path gate); the
        # listings above already proved the create path. A local stub
        # serves the SPA shell so human-vs-bot parity is offline.
        # ============================================================
        import threading
        from datetime import datetime as _dt, timedelta as _td, timezone as _tz
        from http.server import BaseHTTPRequestHandler, HTTPServer

        class _Shell(BaseHTTPRequestHandler):
            def do_GET(self):
                body = (b'<html><head><title>shell</title></head><body>'
                        b'<div id="root">SMOKE-SHELL</div></body></html>')
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        _shell_srv = HTTPServer(("127.0.0.1", 0), _Shell)
        threading.Thread(target=_shell_srv.serve_forever, daemon=True).start()
        os.environ["SEO_FRONTEND_SHELL_URL"] = (
            f"http://127.0.0.1:{_shell_srv.server_address[1]}/index.html")
        _saved_no_proxy = {k: os.environ.get(k)
                           for k in ("NO_PROXY", "no_proxy")}
        os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
        try:
            _now = _dt.now(_tz.utc)

            def _gate_docs(city_id, city_name, parent, n, sellers):
                return [{
                    "id": f"smoke-gate-{city_id}-{i}",
                    "user_id": f"smoke-gate-seller-{i % sellers}",
                    "title": f"SMOKE بوابة {city_name} {i}",
                    "description": "إعلان بوابة جودة لصفحة مدينة",
                    "price": 40000 + i * 1000, "currency": "ر.س",
                    "currency_code": "SAR", "category": "cars",
                    "subcategory": "cars_used",
                    "custom_fields": {"make": "تويوتا", "model": "كامري"},
                    "country_code": "SA", "city": city_name,
                    "city_id": city_id, "region_id": parent,
                    "location_path_ids": [parent, city_id],
                    "status": "active", "moderation": "approved",
                    "slug": f"smoke-gate-{city_id}-{i}",
                    "images": [], "views": 0, "favorites": 0,
                    "created_at": _now.isoformat(),
                    "updated_at": _now.isoformat(),
                    "expires_at": (_now + _td(days=30)).isoformat(),
                } for i in range(n)]

            async def _seed_gate():
                docs = (
                    _gate_docs("sa-bur", "بريدة", "sa-central", 3, 3)
                    + _gate_docs("sa-onz", "عنيزة", "sa-central", 10, 1)
                    + _gate_docs("sa-jed", "جدة", "sa-western", 10, 3))
                await server.db.listings.insert_many(docs)
                return len(docs)

            _seeded_gate = asyncio.run(_seed_gate())
            bot = {"User-Agent": "Googlebot/2.1"}
            human = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)"}

            # Empty city (الخرج: real adm2 node, zero listings).
            r = c.get("/city/sa-khj", headers=bot)
            check("city gate empty: bot 404 + noindex",
                  r.status_code == 404
                  and "noindex" in r.headers.get("x-robots-tag", ""),
                  f"{r.status_code} x-robots={r.headers.get('x-robots-tag')}")
            r = c.get("/city/sa-khj", headers=human)
            check("city gate empty: human SPA shell 200",
                  r.status_code == 200 and "SMOKE-SHELL" in r.text,
                  f"{r.status_code} len={len(r.text)}")
            # Thin city (3 listings < 10).
            r = c.get("/city/sa-bur", headers=bot)
            check("city gate thin: bot 200 noindex (meta + header)",
                  r.status_code == 200
                  and 'content="noindex, follow"' in r.text
                  and "noindex" in r.headers.get("x-robots-tag", ""),
                  f"{r.status_code} x-robots={r.headers.get('x-robots-tag')} "
                  f"seeded={_seeded_gate}")
            r = c.get("/city/sa-bur", headers=human)
            check("city gate thin: human SPA shell 200",
                  r.status_code == 200 and "SMOKE-SHELL" in r.text,
                  f"{r.status_code} len={len(r.text)}")
            # Seller gate: 10 listings but a single seller is a
            # storefront doorway, not a market page.
            r = c.get("/city/sa-onz", headers=bot)
            check("city gate seller threshold: 10 listings/1 seller noindex",
                  r.status_code == 200
                  and 'content="noindex, follow"' in r.text,
                  f"{r.status_code} x-robots={r.headers.get('x-robots-tag')}")
            # Indexable city (10 listings, 3 sellers, priced capsule).
            r = c.get("/city/sa-jed", headers=bot)
            check("city gate indexable: bot 200 index, no noindex header",
                  r.status_code == 200
                  and 'content="index, follow' in r.text
                  and "noindex" not in r.headers.get("x-robots-tag", ""),
                  f"{r.status_code} x-robots={r.headers.get('x-robots-tag')}")
            r = c.get("/city/sa-jed", headers=human)
            check("city gate indexable: human SPA shell 200",
                  r.status_code == 200 and "SMOKE-SHELL" in r.text,
                  f"{r.status_code} len={len(r.text)}")
            # City-category: cars clears >=8; jobs is empty there.
            r = c.get("/city/sa-jed/cars", headers=bot)
            check("city-category gate indexable (10 cars >= 8)",
                  r.status_code == 200
                  and 'content="index, follow' in r.text,
                  f"{r.status_code} x-robots={r.headers.get('x-robots-tag')}")
            r = c.get("/city/sa-jed/jobs", headers=bot)
            check("city-category gate empty: bot 404 + noindex",
                  r.status_code == 404
                  and "noindex" in r.headers.get("x-robots-tag", ""),
                  f"{r.status_code} x-robots={r.headers.get('x-robots-tag')}")
            r_city = c.get("/city/sa-nope99", headers=bot)
            r_cat = c.get("/city/sa-jed/no-such-category", headers=bot)
            check("city gate unknown city/category 404",
                  r_city.status_code == 404 and r_cat.status_code == 404,
                  f"city={r_city.status_code} category={r_cat.status_code}")
        finally:
            _shell_srv.shutdown()
            os.environ.pop("SEO_FRONTEND_SHELL_URL", None)
            for _k, _v in _saved_no_proxy.items():
                if _v is None:
                    os.environ.pop(_k, None)
                else:
                    os.environ[_k] = _v
        # ============================================================
        # Round 8: uncovered-surface root-cause fixes (auth/OAuth/CORS,
        # listing lifecycle + raw-doc leaks, country/block isolation,
        # push SSRF, chat WS). Self-contained users/listings.
        # ============================================================
        import hashlib as _hl8
        import time as _time8
        from datetime import datetime as _dt8, timezone as _tz8, timedelta as _td8

        def _reg8(tag, country="SA"):
            _digits8 = "".join(str(int(ch, 16) % 10)
                               for ch in uuid.uuid4().hex[:8])
            r = c.post("/api/auth/register", json={
                "name": f"Smoke8 {tag}",
                "email": f"smoke8_{tag}_{suffix}@example.com",
                "password": "StrongPass@123",
                "phone": (f"10{_digits8}" if country == "EG"
                          else f"5{_digits8}"),
                "country_code": country,
            })
            c.cookies.clear()
            if r.status_code != 200:
                print(f"r8 register {tag} failed: {r.status_code} {r.text[:200]}")
            return r

        def _hdr8(r):
            return {"Authorization": f"Bearer {r.json()['access_token']}"}

        _now8 = _dt8.now(_tz8.utc)
        _r8a = _reg8("a")          # main actor SA
        _r8b = _reg8("b")          # blocked seller SA
        _r8eg = _reg8("eg", "EG")
        _h8a, _h8b = _hdr8(_r8a), _hdr8(_r8b)
        _uid8a = _r8a.json()["user"]["id"]
        _uid8b = _r8b.json()["user"]["id"]
        _email8a = f"smoke8_a_{suffix}@example.com"

        def _listing8(lid, uid, **kw):
            doc = {
                "id": lid, "user_id": uid,
                "title": f"SMOKE8 سيارة {lid}",
                "description": "وصف إعلان جولة ثمانية للفحص",
                "price": 50000, "currency": "ر.س", "currency_code": "SAR",
                "category": "cars", "subcategory": "cars_used",
                "custom_fields": {"make": "تويوتا", "model": "كامري"},
                "country_code": "SA", "city": "الرياض",
                "status": "active", "moderation": "approved",
                "slug": lid, "images": [], "views": 999, "favorites": 0,
                "created_at": _now8.isoformat(),
                "updated_at": _now8.isoformat(),
                "expires_at": (_now8 + _td8(days=30)).isoformat(),
            }
            doc.update(kw)
            return doc

        async def _seed8(docs):
            if docs:
                await server.db.listings.insert_many(docs)

        # Block A<->B for the feed checks below.
        async def _block8():
            await server.db.blocks.insert_one({
                "id": f"smoke8-block-{suffix}", "blocker_id": _uid8a,
                "blocked_id": _uid8b,
                "created_at": _now8.isoformat()})
        asyncio.run(_block8())

        # --- 1. forgot-password: constant shape, no token leak ---
        _rf = c.post("/api/auth/forgot-password", json={"email": _email8a})
        _rf_body = _rf.json() if _rf.status_code == 200 else {}
        check("r8 forgot known email: no dev link/token/email_sent",
              _rf.status_code == 200
              and set(_rf_body) == {"message"}
              and "token" not in _rf.text,
              f"{_rf.status_code} keys={sorted(_rf_body)}")
        _rf2 = c.post("/api/auth/forgot-password",
                      json={"email": f"nobody_{suffix}@example.com"})
        check("r8 forgot unknown email: identical response (no enumeration)",
              _rf2.status_code == 200 and _rf2.json() == _rf_body,
              f"{_rf2.status_code} {_rf2.text[:100]}")

        async def _reset_row8():
            return await server.db.password_reset_tokens.find_one(
                {"user_id": _uid8a}, {"_id": 0})
        _row8 = asyncio.run(_reset_row8()) or {}
        check("r8 reset token stored hashed only",
              bool(_row8.get("token_hash")) and "token" not in _row8,
              f"keys={sorted(_row8)}")

        # --- reset: atomic claim + session revocation ---
        _raw8 = "smoke8-reset-token-" + suffix
        async def _plant_reset8():
            await server.db.password_reset_tokens.insert_one({
                "token_hash": _hl8.sha256(_raw8.encode()).hexdigest(),
                "user_id": _uid8a,
                "expires_at": _now8 + _td8(hours=1),
                "used": False, "created_at": _now8})
        asyncio.run(_plant_reset8())
        _rr = c.post("/api/auth/reset-password", json={
            "token": _raw8, "new_password": "NewStrong@123"})
        check("r8 reset with hashed token works", _rr.status_code == 200,
              f"{_rr.status_code} {_rr.text[:100]}")
        _rr2 = c.post("/api/auth/reset-password", json={
            "token": _raw8, "new_password": "NewStrong@123"})
        check("r8 reset token reuse rejected", _rr2.status_code == 400,
              f"{_rr2.status_code}")
        _rme = c.get("/api/auth/me", headers=_h8a)
        check("r8 reset revokes existing sessions", _rme.status_code == 401,
              f"{_rme.status_code}")
        _rl = c.post("/api/auth/login", json={
            "email": _email8a, "password": "NewStrong@123"})
        c.cookies.clear()
        _h8a = _hdr8(_rl)
        _refresh8a = _rl.json()["refresh_token"]
        check("r8 login with new password", _rl.status_code == 200,
              f"{_rl.status_code}")

        # --- 2. CORS: evil vercel origin not reflected, own is ---
        _rc = c.options("/api/auth/me", headers={
            "Origin": "https://evil.vercel.app",
            "Access-Control-Request-Method": "GET"})
        check("r8 CORS evil *.vercel.app not reflected with credentials",
              _rc.headers.get("access-control-allow-origin")
              != "https://evil.vercel.app",
              f"acao={_rc.headers.get('access-control-allow-origin')}")
        _rc2 = c.options("/api/auth/me", headers={
            "Origin": "https://haraj-plus-git-main-team.vercel.app",
            "Access-Control-Request-Method": "GET"})
        check("r8 CORS own vercel preview reflected",
              _rc2.headers.get("access-control-allow-origin")
              == "https://haraj-plus-git-main-team.vercel.app",
              f"acao={_rc2.headers.get('access-control-allow-origin')}")

        # --- 3. OAuth mobile_redirect allowlist ---
        _saved_gid = (server.GOOGLE_CLIENT_ID, server.GOOGLE_CLIENT_SECRET,
                      server.GOOGLE_REDIRECT_URI)
        server.GOOGLE_CLIENT_ID = "smoke8-client"
        server.GOOGLE_CLIENT_SECRET = "smoke8-secret"
        server.GOOGLE_REDIRECT_URI = (
            "https://backend.example/api/auth/google/callback")
        try:
            _ro = c.get("/api/auth/google/start", params={
                "mobile_redirect": "https://evil.example/c"})
            check("r8 OAuth start evil mobile_redirect 422",
                  _ro.status_code == 422, f"{_ro.status_code}")
            _ro2 = c.get("/api/auth/google/start", params={
                "mobile_redirect": "harajplus://auth/callback"})
            check("r8 OAuth start app deep-link allowed",
                  _ro2.status_code == 200
                  and "auth_url" in _ro2.json(), f"{_ro2.status_code}")
        finally:
            (server.GOOGLE_CLIENT_ID, server.GOOGLE_CLIENT_SECRET,
             server.GOOGLE_REDIRECT_URI) = _saved_gid

        # --- 4. OAuth minting: MFA gate + revocable session ---
        class _Req8:
            headers = {}
            cookies = {}
            client = None
        async def _oauth_mfa8():
            await server.db.users.update_one(
                {"id": _uid8b}, {"$set": {"mfa_enabled": True}})
            user = await server.db.users.find_one({"id": _uid8b}, {"_id": 0})
            return await server._oauth_issue_tokens(user, _Req8())
        _issued8 = asyncio.run(_oauth_mfa8())
        check("r8 OAuth MFA user gets challenge, no tokens",
              _issued8.get("mfa_required") is True
              and "access_token" not in _issued8, str(sorted(_issued8)))
        async def _oauth_plain8():
            await server.db.users.update_one(
                {"id": _uid8b}, {"$set": {"mfa_enabled": False}})
            user = await server.db.users.find_one({"id": _uid8b}, {"_id": 0})
            return await server._oauth_issue_tokens(user, _Req8())
        _issued8b = asyncio.run(_oauth_plain8())
        _ho8 = {"Authorization": f"Bearer {_issued8b['access_token']}"}
        _rme = c.get("/api/auth/me", headers=_ho8)
        _rlo = c.post("/api/auth/sessions/logout-all", headers=_ho8)
        c.cookies.clear()
        _rme2 = c.get("/api/auth/me", headers=_ho8)
        check("r8 OAuth session is revocable (logout-all kills it)",
              _rme.status_code == 200 and _rlo.status_code == 200
              and _rme2.status_code == 401,
              f"me={_rme.status_code} logout-all={_rlo.status_code} "
              f"after={_rme2.status_code}")

        # sid-less legacy token rejected
        _legacy8 = server.create_access_token(_uid8a, _email8a, "user")
        _rleg = c.get("/api/auth/me",
                      headers={"Authorization": f"Bearer {_legacy8}"})
        check("r8 session-less access token rejected",
              _rleg.status_code == 401, f"{_rleg.status_code}")

        # --- 5. refresh must not upgrade mfa claim ---
        async def _enable_mfa_db8():
            await server.db.users.update_one(
                {"id": _uid8a}, {"$set": {"mfa_enabled": True}})
        asyncio.run(_enable_mfa_db8())
        _rref = c.post("/api/auth/refresh",
                       json={"refresh_token": _refresh8a})
        c.cookies.clear()
        _mfa_claim8 = None
        if _rref.status_code == 200:
            import jwt as _jwt8
            _mfa_claim8 = _jwt8.decode(
                _rref.json()["access_token"],
                options={"verify_signature": False}).get("mfa")
            _h8a = _hdr8(_rref)
            _refresh8a = _rref.json()["refresh_token"]
        check("r8 refresh of pre-enrollment session keeps mfa=false",
              _rref.status_code == 200 and _mfa_claim8 is False,
              f"{_rref.status_code} mfa={_mfa_claim8}")
        async def _disable_mfa_db8():
            await server.db.users.update_one(
                {"id": _uid8a}, {"$set": {"mfa_enabled": False}})
        asyncio.run(_disable_mfa_db8())

        # MFA enroll verify revokes other sessions
        _r8c = _reg8("c")
        _h8c = _hdr8(_r8c)
        _rl2 = c.post("/api/auth/login", json={
            "email": f"smoke8_c_{suffix}@example.com",
            "password": "StrongPass@123"})
        c.cookies.clear()
        _h8c2 = _hdr8(_rl2)
        _ren = c.post("/api/auth/mfa/enroll", headers=_h8c)
        _secret8 = _ren.json().get("secret", "") if _ren.status_code == 200 else ""
        _code8 = server._totp_code(_secret8, int(_time8.time()) // 30) \
            if _secret8 else "000000"
        _rev = c.post("/api/auth/mfa/enroll/verify",
                      json={"code": _code8}, headers=_h8c)
        _rother = c.get("/api/auth/me", headers=_h8c2)
        check("r8 MFA enroll revokes other sessions",
              _rev.status_code == 200 and _rother.status_code == 401,
              f"enroll={_ren.status_code} verify={_rev.status_code} "
              f"other={_rother.status_code}")

        # --- 6/7. edit auto-approve + lifecycle state machine ---
        asyncio.run(_seed8([
            _listing8(f"smoke8-rejected-{suffix}", _uid8a,
                      moderation="rejected",
                      moderation_flags=["site_control_review"]),
            _listing8(f"smoke8-approved-{suffix}", _uid8a,
                      images=[f"https://res.cloudinary.com/smokecloud"
                              f"/image/upload/v1/listings/{_uid8a}/a.jpg"]),
            _listing8(f"smoke8-sold-{suffix}", _uid8a, status="sold"),
            _listing8(f"smoke8-expired-{suffix}", _uid8a,
                      expires_at=(_now8 - _td8(days=1)).isoformat(),
                      created_at=(_now8 - _td8(days=40)).isoformat()),
            _listing8(f"smoke8-auction-{suffix}", _uid8a,
                      listing_format="auction",
                      auction_end_at=(_now8 + _td8(days=2)).isoformat()),
        ]))
        async def _bid8():
            await server.db.bids.insert_one({
                "id": f"smoke8-bid-{suffix}",
                "listing_id": f"smoke8-auction-{suffix}",
                "user_id": _uid8b, "amount": 60000,
                "created_at": _now8.isoformat()})
        asyncio.run(_bid8())
        _redit = c.put(f"/api/listings/smoke8-rejected-{suffix}",
                       json={"title": "SMOKE8 عنوان معدّل نظيف"},
                       headers=_h8a)
        _redit_body = _redit.json() if _redit.status_code == 200 else {}
        _rdet = c.get(f"/api/listings/smoke8-rejected-{suffix}",
                      params={"country_code": "SA"})
        check("r8 edit of rejected listing stays pending + non-public",
              _redit.status_code == 200
              and _redit_body.get("moderation") == "pending"
              and _rdet.status_code == 404,
              f"edit={_redit.status_code} "
              f"mod={_redit_body.get('moderation')} detail={_rdet.status_code}")
        _redit2 = c.put(f"/api/listings/smoke8-approved-{suffix}",
                        json={"images": [f"https://res.cloudinary.com/"
                                         f"smokecloud/image/upload/v1/"
                                         f"listings/{_uid8a}/b.jpg"]},
                        headers=_h8a)
        check("r8 media swap on approved listing re-enters review",
              _redit2.status_code == 200
              and _redit2.json().get("moderation") == "pending",
              f"{_redit2.status_code} "
              f"{_redit2.json().get('moderation') if _redit2.status_code == 200 else _redit2.text[:80]}")
        _rrep = c.post(f"/api/listings/smoke8-sold-{suffix}/republish",
                       headers=_h8a)
        check("r8 republish sold listing 409", _rrep.status_code == 409,
              f"{_rrep.status_code}")
        _rrep2 = c.post(f"/api/listings/smoke8-expired-{suffix}/republish",
                        headers=_h8a)
        check("r8 republish expired listing 409 (renew is the path)",
              _rrep2.status_code == 409, f"{_rrep2.status_code}")
        _rms = c.post(f"/api/listings/smoke8-auction-{suffix}/mark-sold",
                      headers=_h8a)
        check("r8 mark-sold live auction with bids 409",
              _rms.status_code == 409, f"{_rms.status_code}")
        _rpau = c.post(f"/api/listings/smoke8-sold-{suffix}/pause",
                       headers=_h8a)
        check("r8 pause sold listing 409", _rpau.status_code == 409,
              f"{_rpau.status_code}")

        # --- 8/9. deals + fields=full + similar + map leaks/blocks ---
        _deal_docs8 = [
            _listing8(f"smoke8-deal-{suffix}", _uid8a, price=10000,
                      contact_phone="+966500000000", show_phone=False,
                      search_blob="reserve 9000",
                      lat=24.713612, lng=46.675312,
                      custom_fields={"make": "تويوتا", "model": "كامري",
                                     "reserve_price": 9000,
                                     "contact_whatsapp": "+966500000000"}),
            _listing8(f"smoke8-deal2-{suffix}", _uid8a, price=50000),
            _listing8(f"smoke8-deal3-{suffix}", _uid8a, price=52000),
            _listing8(f"smoke8-deal4-{suffix}", _uid8a, price=54000),
            _listing8(f"smoke8-blocked-{suffix}", _uid8b, price=11000,
                      lat=24.713612, lng=46.675312),
        ]
        asyncio.run(_seed8(_deal_docs8))
        _rdeals = c.get("/api/deals/today",
                        params={"country_code": "SA", "limit": -1},
                        headers=_h8a)
        _deals8 = _rdeals.json() if _rdeals.status_code == 200 else []
        _deal_ids8 = [d.get("id") for d in _deals8 if isinstance(d, dict)]
        _deal_blob8 = _rdeals.text
        check("r8 deals: clamped, card-only, no phone/reserve/blob",
              _rdeals.status_code == 200 and len(_deals8) <= 50
              and f"smoke8-deal-{suffix}" in _deal_ids8
              and "contact_phone" not in _deal_blob8
              and "reserve_price" not in _deal_blob8
              and "search_blob" not in _deal_blob8
              and "24.713612" not in _deal_blob8,
              f"{_rdeals.status_code} n={len(_deals8)} ids={_deal_ids8[:5]}")
        check("r8 deals: blocked seller absent",
              f"smoke8-blocked-{suffix}" not in _deal_ids8,
              f"ids={_deal_ids8[:5]}")
        _rfull = c.get("/api/listings", params={
            "country_code": "SA", "fields": "full", "q": "SMOKE8"},
            headers=_h8a)
        check("r8 fields=full: no phone/reserve/blob/exact coords",
              _rfull.status_code == 200
              and "contact_phone" not in _rfull.text
              and "reserve_price" not in _rfull.text
              and "search_blob" not in _rfull.text
              and "24.713612" not in _rfull.text,
              f"{_rfull.status_code}")
        _rsim = c.get(f"/api/listings/smoke8-deal-{suffix}/similar",
                      params={"country_code": "SA", "limit": -1},
                      headers=_h8a)
        _sim8 = _rsim.json() if _rsim.status_code == 200 else []
        _sim_ids8 = [d.get("id") for d in _sim8 if isinstance(d, dict)]
        check("r8 similar: clamped, no secrets, blocked absent",
              _rsim.status_code == 200 and len(_sim8) <= 20
              and f"smoke8-blocked-{suffix}" not in _sim_ids8
              and "contact_phone" not in _rsim.text
              and "reserve_price" not in _rsim.text,
              f"{_rsim.status_code} n={len(_sim8)}")
        _rmap = c.get("/api/listings/map/nearby",
                      params={"country_code": "SA"}, headers=_h8a)
        _map8 = _rmap.json() if _rmap.status_code == 200 else []
        _map_ids8 = [d.get("id") for d in _map8 if isinstance(d, dict)]
        _map_deal8 = next((d for d in _map8
                           if d.get("id") == f"smoke8-deal-{suffix}"), {})
        check("r8 map: rounded coords, blocked absent",
              _rmap.status_code == 200
              and f"smoke8-blocked-{suffix}" not in _map_ids8
              and _map_deal8.get("lat") == 24.71,
              f"{_rmap.status_code} lat={_map_deal8.get('lat')}")
        _rrec = c.get("/api/listings/recommended",
                      params={"country_code": "SA", "limit": 20},
                      headers=_h8a)
        _rtrend = c.get("/api/listings/trending",
                        params={"country_code": "SA", "limit": 20},
                        headers=_h8a)
        check("r8 recommended+trending: blocked seller absent",
              f"smoke8-blocked-{suffix}" not in _rrec.text
              and f"smoke8-blocked-{suffix}" not in _rtrend.text,
              f"rec={_rrec.status_code} trend={_rtrend.status_code}")
        _rprof = c.get(f"/api/sellers/{_uid8b}", headers=_h8a)
        check("r8 seller profile blocked viewer 404",
              _rprof.status_code == 404, f"{_rprof.status_code}")
        _rbadge = c.get(f"/api/ai/price-badge/smoke8-rejected-{suffix}")
        check("r8 price-badge non-public listing is null",
              _rbadge.status_code == 200
              and _rbadge.json().get("badge") is None,
              f"{_rbadge.status_code} {_rbadge.text[:80]}")

        # comments: blocked author hidden, client id stripped
        async def _comment8():
            await server.db.listing_comments.insert_many([
                {"id": f"smoke8-cm1-{suffix}",
                 "listing_id": f"smoke8-deal-{suffix}",
                 "user_id": _uid8b, "text": "تعليق محظور",
                 "client_comment_id": "secret-client-id",
                 "deleted": False, "created_at": _now8.isoformat()},
                {"id": f"smoke8-cm2-{suffix}",
                 "listing_id": f"smoke8-deal-{suffix}",
                 "user_id": _uid8a, "text": "تعليق ظاهر",
                 "client_comment_id": "secret-client-id-2",
                 "deleted": False, "created_at": _now8.isoformat()},
            ])
        asyncio.run(_comment8())
        _rcm = c.get(f"/api/listings/smoke8-deal-{suffix}/comments",
                     params={"country_code": "SA"}, headers=_h8a)
        check("r8 comments: blocked author hidden, client id stripped",
              _rcm.status_code == 200
              and "تعليق محظور" not in _rcm.text
              and "client_comment_id" not in _rcm.text,
              f"{_rcm.status_code}")

        # --- 10. body country_code isolation ---
        _rjob = c.post(f"/api/listings/smoke8-deal-{suffix}/applications",
                       json={"country_code": "SA", "cover_note": "x"},
                       headers=_hdr8(_r8eg))
        check("r8 job apply foreign body country 409",
              _rjob.status_code == 409, f"{_rjob.status_code}")
        _rbuy = c.post("/api/buy-requests", json={
            "title": "أبحث عن سيارة", "category": "cars",
            "country_code": "SA"}, headers=_hdr8(_r8eg))
        check("r8 buy-request foreign body country 409",
              _rbuy.status_code == 409, f"{_rbuy.status_code}")
        async def _buy_req8():
            await server.db.buy_requests.insert_one({
                "id": f"smoke8-buy-{suffix}", "user_id": _uid8b,
                "title": "طلب شراء", "category": "cars",
                "country_code": "SA", "status": "open",
                "expires_at": (_now8 + _td8(days=7)).isoformat(),
                "created_at": _now8.isoformat()})
        asyncio.run(_buy_req8())
        _rresp = c.post(f"/api/buy-requests/smoke8-buy-{suffix}/respond",
                        json={"message": "عندي عرض"}, headers=_h8a)
        check("r8 buy-request respond while blocked 403",
              _rresp.status_code == 403, f"{_rresp.status_code}")

        # --- 11. OAuth email linking verified checks ---
        async def _link8():
            results = {}
            try:
                await server._upsert_google_user(
                    _email8a, "A", None, email_verified=True)
                results["google_unverified_existing"] = "linked"
            except Exception as exc:
                results["google_unverified_existing"] = getattr(
                    exc, "status_code", str(exc))
            try:
                await server._upsert_apple_user(
                    f"apple8-{suffix}", _email8a, "A",
                    email_verified=True)
                results["apple_unverified_existing"] = "linked"
            except Exception as exc:
                results["apple_unverified_existing"] = getattr(
                    exc, "status_code", str(exc))
            return results
        _link_res8 = asyncio.run(_link8())
        check("r8 Google/Apple link to unverified existing account refused",
              _link_res8.get("google_unverified_existing") == 409
              and _link_res8.get("apple_unverified_existing") == 409,
              str(_link_res8))

        # --- 12. mfa_secret never in profile responses ---
        async def _plant_mfa8():
            await server.db.users.update_one(
                {"id": _uid8a},
                {"$set": {"mfa_secret": "enc-secret",
                          "mfa_recovery_hashes": ["hash1"]}})
        asyncio.run(_plant_mfa8())
        _rme3 = c.put("/api/auth/me", json={"name": "Smoke8 A2"},
                      headers=_h8a)
        check("r8 update_me contains no mfa_secret/recovery hashes",
              _rme3.status_code == 200
              and "mfa_secret" not in _rme3.text
              and "mfa_recovery_hashes" not in _rme3.text,
              f"{_rme3.status_code}")

        # B's sessions were all revoked by the logout-all check.
        _rlb = c.post("/api/auth/login", json={
            "email": f"smoke8_b_{suffix}@example.com",
            "password": "StrongPass@123"})
        c.cookies.clear()
        _h8b = _hdr8(_rlb)

        # --- 13. web-push SSRF + token hijack ---
        _rpush = c.post("/api/push/web/subscribe", json={
            "endpoint": "https://169.254.169.254/latest/meta-data",
            "keys": {"p256dh": "x" * 40, "auth": "y" * 20}},
            headers=_h8a)
        check("r8 web-push SSRF endpoint 422",
              _rpush.status_code == 422, f"{_rpush.status_code}")
        _endpoint8 = f"https://fcm.googleapis.com/fcm/send/smoke8-{suffix}"
        _rpush2 = c.post("/api/push/web/subscribe", json={
            "endpoint": _endpoint8,
            "keys": {"p256dh": "x" * 40, "auth": "y" * 20}},
            headers=_h8a)
        _rpush3 = c.post("/api/push/web/subscribe", json={
            "endpoint": _endpoint8,
            "keys": {"p256dh": "x" * 40, "auth": "y" * 20}},
            headers=_h8b)
        check("r8 web-push valid endpoint ok, steal by other user 409",
              _rpush2.status_code == 200 and _rpush3.status_code == 409,
              f"own={_rpush2.status_code} steal={_rpush3.status_code}")
        _expo8 = f"ExponentPushToken[smoke8{suffix}]"
        _rexpo = c.post("/api/push/register",
                        json={"expo_token": _expo8}, headers=_h8a)
        _rexpo2 = c.post("/api/push/register",
                         json={"expo_token": _expo8}, headers=_h8b)
        _rexpo3 = c.post("/api/push/register",
                         json={"expo_token": "not-a-token"}, headers=_h8a)
        check("r8 expo token: register ok, steal 409, garbage 422",
              _rexpo.status_code == 200 and _rexpo2.status_code == 409
              and _rexpo3.status_code == 422,
              f"{_rexpo.status_code}/{_rexpo2.status_code}/"
              f"{_rexpo3.status_code}")

        # --- 15. chat WS token type + typing authorization ---
        _ws_refresh_rejected8 = False
        try:
            with c.websocket_connect(
                    f"/api/ws/chat?token={_refresh8a}") as _ws:
                _ws.send_text('{"type":"ping"}')
                _ws.receive_text()
        except Exception:
            _ws_refresh_rejected8 = True
        check("r8 chat WS rejects refresh token",
              _ws_refresh_rejected8, "")
        _access8a = _h8a["Authorization"][7:]
        _access8b = _h8b["Authorization"][7:]
        _typing_blocked8 = None
        _typing_ok8 = None
        try:
            with c.websocket_connect(
                    f"/api/ws/chat?token={_access8a}") as _wsa, \
                 c.websocket_connect(
                    f"/api/ws/chat?token={_access8b}") as _wsb:
                # No conversation + blocked pair: typing must drop,
                # so A's next frame is the pong, B gets nothing first.
                _wsa.send_text(
                    '{"type":"typing","to":"%s","convo_id":"nope",'
                    '"is_typing":true}' % _uid8b)
                _wsa.send_text('{"type":"ping"}')
                _frames8 = []
                for _ in range(6):
                    _frame8 = _wsa.receive_text()
                    _frames8.append(_frame8)
                    if "pong" in _frame8:
                        break
                _typing_blocked8 = " | ".join(_frames8)
                # Real conversation, unblocked pair A<->C.
                _uid8c = _r8c.json()["user"]["id"]
                _convo8 = "_".join(sorted([_uid8a, _uid8c]))
                async def _convo_seed8():
                    await server.db.conversations.update_one(
                        {"id": _convo8},
                        {"$set": {"id": _convo8,
                                  "participants": sorted([_uid8a, _uid8c]),
                                  "country_code": "SA"}},
                        upsert=True)
                asyncio.run(_convo_seed8())
                _access8c = _h8c["Authorization"][7:]
                with c.websocket_connect(
                        f"/api/ws/chat?token={_access8c}") as _wsc:
                    _wsa.send_text(
                        '{"type":"typing","to":"%s","convo_id":"%s",'
                        '"is_typing":true}' % (_uid8c, _convo8))
                    for _ in range(6):
                        _typing_ok8 = _wsc.receive_text()
                        if "typing" in _typing_ok8:
                            break
        except Exception as _exc8:
            _typing_ok8 = f"error: {_exc8}"
        check("r8 chat WS typing to blocked/non-convo dropped",
              bool(_typing_blocked8) and "pong" in str(_typing_blocked8)
              and '"typing"' not in str(_typing_blocked8),
              str(_typing_blocked8)[:80])
        check("r8 chat WS typing inside conversation delivered",
              bool(_typing_ok8) and "typing" in str(_typing_ok8),
              str(_typing_ok8)[:80])

        # --- misc clamps ---
        _rnotif = c.get("/api/notifications", params={"limit": -1},
                        headers=_h8a)
        check("r8 notifications negative limit clamped, never 500",
              _rnotif.status_code == 200, f"{_rnotif.status_code}")

        # ============================================================
        # Round 9: admin defects (P0/P1/P2) + deferred mediums.
        # ============================================================
        def _reg9(tag, country="SA"):
            _d9 = "".join(str(int(ch, 16) % 10)
                          for ch in uuid.uuid4().hex[:8])
            r = c.post("/api/auth/register", json={
                "name": f"Smoke9 {tag}",
                "email": f"smoke9_{tag}_{suffix}@example.com",
                "password": "StrongPass@123",
                "phone": (f"10{_d9}" if country == "EG" else f"5{_d9}"),
                "country_code": country})
            c.cookies.clear()
            return r

        def _hdr9(r):
            return {"Authorization": f"Bearer {r.json()['access_token']}"}

        _r9sa, _r9eg = _reg9("sa"), _reg9("eg", "EG")
        _h9sa, _h9eg = _hdr9(_r9sa), _hdr9(_r9eg)
        _uid9sa = _r9sa.json()["user"]["id"]
        _uid9eg = _r9eg.json()["user"]["id"]
        _phone9sa = _r9sa.json()["user"].get("phone_full") or ""
        # Fresh admin login (also captures the auth cookie for CSRF).
        _r9admin = c.post("/api/auth/login", json={
            "email": "smoke-admin@example.com",
            "password": "SmokeAdmin@123"})
        _h9admin = _hdr9(_r9admin)
        _admin9_id = _r9admin.json()["user"]["id"]
        _cookie9 = c.cookies.get("access_token")
        c.cookies.clear()

        async def _db9(fn):
            return await fn()
        def _run9(coro):
            return asyncio.run(coro)

        # --- admin auth matrix sample + user allowlist (P0-1) ---
        async def _seed_mfa9():
            await server.db.users.update_one(
                {"id": _uid9sa},
                {"$set": {"mfa_secret": "SMOKE9SECRET",
                          "mfa_recovery_hashes": ["deadbeef"],
                          "password_hash": "SMOKE9HASH"}})
        _run9(_seed_mfa9())
        _r = c.get("/api/admin/users")
        check("r9 admin matrix: anon users 401", _r.status_code == 401,
              f"{_r.status_code}")
        _r = c.get("/api/admin/users", headers=_h9sa)
        check("r9 admin matrix: non-admin users 403",
              _r.status_code == 403, f"{_r.status_code}")
        _r = c.get("/api/admin/users", headers=_h9admin)
        check("r9 admin users: no mfa/password fields",
              _r.status_code == 200 and "mfa_secret" not in _r.text
              and "mfa_recovery_hashes" not in _r.text
              and "SMOKE9SECRET" not in _r.text
              and "password_hash" not in _r.text, f"{_r.status_code}")
        _r = c.get(f"/api/admin/users/{_uid9sa}", headers=_h9admin)
        check("r9 admin user detail: allowlist, no secrets",
              _r.status_code == 200 and "SMOKE9SECRET" not in _r.text
              and "mfa_recovery_hashes" not in _r.text
              and _r.json()["user"]["id"] == _uid9sa, f"{_r.status_code}")

        # --- CSRF origin guard (P0-2) ---
        _ck9 = {"Cookie": f"access_token={_cookie9}"}
        _r = c.post("/api/admin/notifications/test",
                    headers={**_ck9, "Origin": "https://evil.example.com"})
        check("r9 CSRF: cookie POST evil origin 403",
              _r.status_code == 403, f"{_r.status_code}")
        _r = c.post("/api/admin/notifications/test", headers=_ck9)
        check("r9 CSRF: cookie POST no origin 403",
              _r.status_code == 403, f"{_r.status_code}")
        _r = c.post("/api/admin/notifications/test",
                    headers={**_ck9, "Origin": "https://alhraj.online"})
        check("r9 CSRF: cookie POST allowed origin 200",
              _r.status_code == 200, f"{_r.status_code} {_r.text[:80]}")
        _r = c.post("/api/admin/notifications/test",
                    headers={**_h9admin,
                             "Origin": "https://evil.example.com"})
        check("r9 CSRF: bearer POST exempt from origin check",
              _r.status_code == 200, f"{_r.status_code}")

        # --- broadcast fail-closed (P0-3) ---
        async def _notif_count9(uid=None):
            q = {"user_id": uid} if uid else {}
            return await server.db.notifications.count_documents(q)
        _before9 = _run9(_notif_count9())
        _r = c.post("/api/admin/notifications/broadcast", headers=_h9admin,
                    json={"title": "تنبيه", "body": "نص التنبيه",
                          "target": "country"})
        check("r9 broadcast country w/o value 422, sends 0",
              _r.status_code == 422
              and _run9(_notif_count9()) == _before9,
              f"{_r.status_code}")
        _r = c.post("/api/admin/notifications/broadcast", headers=_h9admin,
                    json={"title": "تنبيه", "body": "نص التنبيه",
                          "target": "category", "country_code": "SA"})
        check("r9 broadcast category w/o category 422, sends 0",
              _r.status_code == 422
              and _run9(_notif_count9()) == _before9, f"{_r.status_code}")
        _r = c.post("/api/admin/notifications/broadcast", headers=_h9admin,
                    json={"title": "تنبيه", "body": "نص التنبيه",
                          "target": "category", "category": "cars"})
        check("r9 broadcast category w/o country 422 (isolation)",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.post("/api/admin/notifications/broadcast", headers=_h9admin,
                    json={"title": "تنبيه", "body": "نص التنبيه",
                          "target": "all", "url": "javascript:alert(1)"})
        _r2 = c.post("/api/admin/notifications/broadcast", headers=_h9admin,
                     json={"title": "تنبيه", "body": "نص التنبيه",
                           "target": "all",
                           "image": "http://evil.example.com/x.png"})
        check("r9 broadcast javascript url + http image 422",
              _r.status_code == 422 and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        _sa_before9 = _run9(_notif_count9(_uid9sa))
        _eg_before9 = _run9(_notif_count9(_uid9eg))
        _bcast9 = {"title": "تنبيه سعودي", "body": "نص التنبيه",
                   "target": "country", "country_code": "sa",
                   "idempotency_key": f"smoke9-bcast-{suffix}"}
        _r = c.post("/api/admin/notifications/broadcast",
                    headers=_h9admin, json=_bcast9)
        check("r9 broadcast country normalized, SA only",
              _r.status_code == 200 and _r.json().get("sent", 0) > 0
              and _run9(_notif_count9(_uid9sa)) == _sa_before9 + 1
              and _run9(_notif_count9(_uid9eg)) == _eg_before9,
              f"{_r.status_code} {_r.text[:100]}")
        _r = c.post("/api/admin/notifications/broadcast",
                    headers=_h9admin, json=_bcast9)
        check("r9 broadcast idempotency replay sends 0",
              _r.status_code == 200 and _r.json().get("duplicate") is True
              and _run9(_notif_count9(_uid9sa)) == _sa_before9 + 1,
              f"{_r.status_code} {_r.text[:100]}")
        async def _last_log9():
            return await server.db.admin_logs.find_one(
                {"action": "broadcast_send"}, {"_id": 0},
                sort=[("ts", -1)])
        _log9 = _run9(_last_log9()) or {}
        check("r9 broadcast audit log with IP",
              bool(_log9.get("ip")) and _log9.get("admin_id") == _admin9_id,
              str(_log9)[:120])

        # --- scheduled broadcast validation + worker fail-closed ---
        _future9 = (_dt8.now(_tz8.utc) + _td8(hours=2)).isoformat()
        _r = c.post("/api/admin/notifications/schedule", headers=_h9admin,
                    json={"title": "مجدول", "body": "نص مجدول",
                          "send_at": _future9, "target": "category",
                          "category": "cars"})
        check("r9 schedule category w/o country 422",
              _r.status_code == 422, f"{_r.status_code}")
        async def _seed_sched9():
            await server.db.scheduled_broadcasts.insert_one({
                "id": f"smoke9-sched-{suffix}", "title": "قديم",
                "body": "نص قديم", "target": "country",
                "country_code": None, "category": None,
                "url": "/", "status": "pending",
                "send_at": _dt8.now(_tz8.utc).isoformat()})
            return await server._process_due_schedules(
                _dt8.now(_tz8.utc).isoformat())
        _before9 = _run9(_notif_count9())
        _sent9 = _run9(_seed_sched9())
        async def _sched_row9():
            return await server.db.scheduled_broadcasts.find_one(
                {"id": f"smoke9-sched-{suffix}"}, {"_id": 0})
        _srow9 = _run9(_sched_row9()) or {}
        check("r9 scheduled worker invalid spec fails closed, 0 sent",
              _srow9.get("status") == "failed"
              and _run9(_notif_count9()) == _before9,
              f"status={_srow9.get('status')} sent={_sent9}")

        # --- media cleanup (P1-4) ---
        _story_pid9 = f"stories/{_uid9sa}/smoke9story{suffix}"
        _orphan_pid9 = f"listings/{_uid9sa}/smoke9orphan{suffix}"
        async def _seed_media9():
            await server.db.listings.insert_one({
                "id": f"smoke9-story-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 قصة", "category": "cars",
                "listing_format": "story", "country_code": "SA",
                "status": "active", "moderation": "approved",
                "images": [f"https://res.cloudinary.com/demo/image/upload/v1/{_story_pid9}.jpg"],
                "videos": [], "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_media9())
        _orig_res9 = server.cloudinary.api.resources
        _orig_destroy9 = server.cloudinary.uploader.destroy
        _story_orphan9 = f"stories/{_uid9sa}/smoke9orphan{suffix}"
        server.cloudinary.api.resources = lambda **kw: {"resources": [
            {"public_id": _story_pid9, "resource_type": "image"},
            {"public_id": _story_orphan9, "resource_type": "image"},
            {"public_id": _orphan_pid9, "resource_type": "image"}]}
        server.cloudinary.uploader.destroy = (
            lambda pid, **kw: {"result": "ok"})
        try:
            _r = c.post("/api/admin/media-cleanup/scan?folder=stories",
                        headers=_h9admin)
            _orphans9 = [o["public_id"] for o in _r.json().get("orphans", [])] \
                if _r.status_code == 200 else []
            check("r9 media scan: referenced story not orphan",
                  _r.status_code == 200 and _story_pid9 not in _orphans9
                  and _story_orphan9 in _orphans9
                  and _orphan_pid9 not in _orphans9,
                  f"{_r.status_code} {_orphans9}")
            _r = c.post("/api/admin/media-cleanup/delete", headers=_h9admin,
                        json={"confirm": "DELETE_MEDIA", "items": [
                            {"public_id": f"avatars/{_uid9sa}/x",
                             "resource_type": "image"},
                            {"public_id": _story_pid9,
                             "resource_type": "image"},
                            {"public_id": _orphan_pid9,
                             "resource_type": "image"},
                            {"public_id": f"evil/{_uid9sa}/x",
                             "resource_type": "image"}]})
            _det9 = {d["public_id"]: d.get("status")
                     for d in _r.json().get("details", [])}
            # POST90 widening: avatar-folder orphans are deletable
            # under the same admin auth (in-use recheck still
            # protects live assets); unknown folders still refused.
            check("r9 media delete: avatar orphan deleted, in-use kept, "
                  "unknown folder refused",
                  _r.status_code == 200 and _r.json().get("deleted") == 2
                  and _det9.get(f"avatars/{_uid9sa}/x") == "ok"
                  and _det9.get(_story_pid9) == "in_use"
                  and _det9.get(f"evil/{_uid9sa}/x") == "folder_not_allowed",
                  f"{_r.status_code} {_det9}")
        finally:
            server.cloudinary.api.resources = _orig_res9
            server.cloudinary.uploader.destroy = _orig_destroy9

        # --- bulk / demo delete (P1-5) ---
        async def _seed_bulk9():
            docs = [{"id": f"smoke9-bulk-{i}-{suffix}", "user_id": _uid9sa,
                     "title": f"SMOKE9 bulk {i}", "category": "cars",
                     "country_code": "SA", "status": "active",
                     "moderation": "approved", "images": [], "videos": [],
                     "created_at": _dt8.now(_tz8.utc).isoformat()}
                    for i in range(2)]
            docs.append({"id": f"smoke9-demo-{suffix}", "user_id": _uid9sa,
                         "title": "SMOKE9 demo", "category": "cars",
                         "country_code": "SA", "status": "active",
                         "moderation": "approved", "is_demo": True,
                         "images": [], "videos": [],
                         "created_at": _dt8.now(_tz8.utc).isoformat()})
            await server.db.listings.insert_many(docs)
            await server.db.favorites.insert_one({
                "id": f"smoke9-fav-{suffix}", "user_id": _uid9eg,
                "listing_id": f"smoke9-demo-{suffix}"})
        _run9(_seed_bulk9())
        _bulk_ids9 = [f"smoke9-bulk-{i}-{suffix}" for i in range(2)]
        _r = c.post("/api/admin/listings/bulk-delete", headers=_h9admin,
                    json={"ids": _bulk_ids9})
        async def _bulk_left9():
            return await server.db.listings.count_documents(
                {"id": {"$in": _bulk_ids9}})
        check("r9 bulk-delete dry_run default true, nothing deleted",
              _r.status_code == 200 and _r.json().get("dry_run") is True
              and _r.json().get("matched") == 2
              and _run9(_bulk_left9()) == 2, f"{_r.text[:120]}")
        _r = c.post("/api/admin/listings/bulk-delete", headers=_h9admin,
                    json={"ids": _bulk_ids9, "dry_run": False})
        _r2 = c.post("/api/admin/listings/bulk-delete", headers=_h9admin,
                     json={"ids": "not-a-list", "dry_run": True})
        check("r9 bulk-delete real needs confirm; string ids 422",
              _r.status_code == 400 and _r2.status_code == 422
              and _run9(_bulk_left9()) == 2,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/admin/listings/bulk-delete", headers=_h9admin,
                    json={"ids": _bulk_ids9, "dry_run": False,
                          "confirm": "DELETE_LISTINGS"})
        check("r9 bulk-delete confirmed deletes, matched true",
              _r.status_code == 200 and _r.json().get("deleted") == 2
              and _r.json().get("matched") == 2
              and _run9(_bulk_left9()) == 0, f"{_r.text[:120]}")
        _r = c.delete("/api/admin/demo-listings", headers=_h9admin)
        check("r9 demo-delete without confirm 400",
              _r.status_code == 400, f"{_r.status_code}")
        _r = c.delete("/api/admin/demo-listings?confirm=DELETE_DEMO",
                      headers=_h9admin)
        async def _demo_left9():
            a = await server.db.listings.count_documents(
                {"id": f"smoke9-demo-{suffix}"})
            b = await server.db.favorites.count_documents(
                {"id": f"smoke9-fav-{suffix}"})
            return a, b
        _dl9 = _run9(_demo_left9())
        check("r9 demo-delete confirmed + related cleanup",
              _r.status_code == 200 and _dl9 == (0, 0),
              f"{_r.status_code} left={_dl9}")

        # --- locations import / nodes (P1-6, P2) ---
        _r = c.post("/api/locations/admin/import?country=US",
                    headers=_h9admin,
                    files={"file": ("US.txt", b"1\tX\tX\n", "text/plain")})
        check("r9 locations import US rejected 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.post("/api/locations/admin/import-seed?country=..%2F..%2Fetc",
                    headers=_h9admin)
        _r2 = c.post("/api/locations/admin/import-seed?country=US",
                     headers=_h9admin)
        check("r9 import-seed traversal + US rejected 422",
              _r.status_code == 422 and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.get("/api/locations/admin/nodes",
                   params={"country": "EG", "parent_id": "sa-ruh"},
                   headers=_h9admin)
        _items9 = _r.json().get("items", []) if _r.status_code == 200 else []
        check("r9 locations nodes parent country-filtered",
              _r.status_code == 200
              and all(i.get("country") == "EG" for i in _items9),
              f"{_r.status_code} n={len(_items9)}")
        _r = c.post("/api/locations/admin/nodes", headers=_h9admin, json={
            "country": "SA", "level": "adm2", "name_ar": "مدينة فحص",
            "lat": 999})
        check("r9 location node lat bound 422",
              _r.status_code == 422, f"{_r.status_code}")

        # --- reports pagination + admin listing strip (P1-7) ---
        _r = c.get("/api/admin/reports?limit=2&skip=0", headers=_h9admin)
        _r2 = c.get("/api/admin/reports?status=bogus", headers=_h9admin)
        check("r9 admin reports paginate + bad status 422",
              _r.status_code == 200 and len(_r.json()) <= 2
              and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        async def _seed_strip9():
            await server.db.listings.insert_one({
                "id": f"smoke9-strip-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 strip", "category": "cars",
                "country_code": "SA", "status": "active",
                "moderation": "pending", "show_phone": False,
                "contact_phone": "+966500000001",
                "custom_fields": {"reserve_price": 424242},
                "images": [], "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_strip9())
        _r = c.get("/api/admin/listings/pending", headers=_h9admin)
        check("r9 admin pending strips reserve + hidden contact",
              _r.status_code == 200 and "424242" not in _r.text
              and "+966500000001" not in _r.text, f"{_r.status_code}")

        # --- ban / approve guards (P2) ---
        _r = c.post(f"/api/admin/users/{_admin9_id}/ban", headers=_h9admin)
        _r2 = c.post("/api/admin/users/no-such-user-9/ban", headers=_h9admin)
        check("r9 ban self/admin 400, unknown 404",
              _r.status_code == 400 and _r2.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}")
        async def _seed_rejected9():
            await server.db.listings.insert_one({
                "id": f"smoke9-rej-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 rejected", "category": "cars",
                "country_code": "SA", "status": "rejected",
                "moderation": "rejected", "images": [], "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_rejected9())
        _r = c.post(f"/api/admin/listings/smoke9-rej-{suffix}/approve",
                    headers=_h9admin)
        _r2 = c.post("/api/admin/listings/no-such-9/approve",
                     headers=_h9admin)
        check("r9 approve rejected 409, unknown 404",
              _r.status_code == 409 and _r2.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}")

        # --- ads / banner / controls (P2) ---
        _r = c.post("/api/admin/ads", headers=_h9admin, json={
            "title": "ad9", "placement": "home_top", "ad_type": "iframe",
            "iframe_url": "http://evil.example.com/ad"})
        _r2 = c.post("/api/admin/ads", headers=_h9admin, json={
            "title": "ad9", "placement": "home_top", "ad_type": "iframe",
            "iframe_url": "https://ads.example.com/ad",
            "iframe_width": 99999})
        check("r9 ads iframe http 422, width bound 422",
              _r.status_code == 422 and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.delete("/api/admin/ads/no-such-ad-9", headers=_h9admin)
        check("r9 ad delete unknown 404", _r.status_code == 404,
              f"{_r.status_code}")
        _r = c.put("/api/admin/controls/banner", headers=_h9admin, json={
            "value": {"enabled": True, "text_ar": "تنبيه",
                      "url": "javascript:alert(1)"}})
        check("r9 banner control javascript url 422",
              _r.status_code == 422, f"{_r.status_code}")
        async def _seed_banner9():
            await server.db.settings.update_one(
                {"_key": "site_controls_banner"},
                {"$set": {"value": {"enabled": True, "text_ar": "تنبيه",
                                    "url": "javascript:alert(1)"}}},
                upsert=True)
        _run9(_seed_banner9())
        _r = c.get("/api/site/banner")
        check("r9 public banner drops unsafe stored url",
              _r.status_code == 200
              and "javascript:" not in _r.text, f"{_r.text[:100]}")
        async def _clear_banner9():
            await server.db.settings.update_one(
                {"_key": "site_controls_banner"},
                {"$set": {"value": {"enabled": False}}}, upsert=True)
        _run9(_clear_banner9())

        # --- partial-merge configs (P2) ---
        c.post("/api/admin/seo", headers=_h9admin,
               json={"site_title": "عنوان تسعة"})
        c.post("/api/admin/seo", headers=_h9admin,
               json={"site_description": "وصف تسعة"})
        _r = c.get("/api/admin/seo", headers=_h9admin)
        check("r9 SEO partial save keeps other fields",
              _r.json().get("site_title") == "عنوان تسعة"
              and _r.json().get("site_description") == "وصف تسعة",
              f"{_r.text[:120]}")
        c.put("/api/admin/ai/config", headers=_h9admin,
              json={"mode": "manual", "rotation_enabled": False})
        c.put("/api/admin/ai/config", headers=_h9admin,
              json={"quota_threshold_pct": 55})
        _r = c.get("/api/admin/ai/config", headers=_h9admin)
        check("r9 AI config partial save keeps mode/rotation",
              _r.json().get("mode") == "manual"
              and _r.json().get("rotation_enabled") is False
              and _r.json().get("quota_threshold_pct") == 55,
              f"{_r.text[:160]}")
        c.put("/api/admin/economy/config", headers=_h9admin,
              json={"welcome_coins": 77})
        c.put("/api/admin/economy/config", headers=_h9admin,
              json={"referral_coins": 33})
        _r = c.get("/api/economy/config")
        check("r9 economy partial save keeps welcome_coins",
              _r.json().get("welcome_coins") == 77
              and _r.json().get("referral_coins") == 33,
              f"{_r.text[:160]}")
        c.put("/api/admin/economy/config", headers=_h9admin, json={
            "welcome_coins": 30, "referral_coins": 20,
            "share_open_coins": 1})
        _r = c.post("/api/admin/coins/grant", headers=_h9admin, json={
            "user_id": _uid9sa, "amount": 5, "purpose": "smoke9"})
        check("r9 coins grant without idempotency_key 422",
              _r.status_code == 422, f"{_r.status_code}")

        # --- repair preimage + rollback once (P2) ---
        async def _seed_repair9():
            await server.db.listings.insert_one({
                "id": f"smoke9-repair-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 repair", "category": "cars",
                "country_code": "SA", "city": "الرياض",
                "currency": "ج.م", "currency_code": "EGP",
                "status": "active", "moderation": "approved",
                "images": [], "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_repair9())
        _r = c.post("/api/admin/data-integrity/repair", headers=_h9admin,
                    json={"apply": True,
                          "confirm": "REPAIR_COUNTRY_INTEGRITY"})
        _batch9 = _r.json().get("batch_id") if _r.status_code == 200 else None
        _r2 = c.post("/api/admin/data-integrity/rollback",
                     headers=_h9admin, json={"batch_id": _batch9})
        _r3 = c.post("/api/admin/data-integrity/rollback",
                     headers=_h9admin, json={"batch_id": _batch9})
        check("r9 repair applies, rollback once then 409",
              bool(_batch9) and _r2.status_code == 200
              and _r3.status_code == 409,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")

        # --- anon AI gates + assistant sid/banned (deferred #16/#24) ---
        _r = c.post("/api/ai/translate",
                    json={"text": "hello", "target_lang": "ar"})
        check("r9 anon translate 401", _r.status_code == 401,
              f"{_r.status_code}")
        _r = c.post("/api/ai/transcribe",
                    files={"audio": ("a.m4a", b"1234", "audio/mp4")})
        check("r9 anon transcribe 401", _r.status_code == 401,
              f"{_r.status_code}")
        _orig_text9 = server.ai_orchestrator.text
        async def _fake_text9(*a, **kw):
            return {"text": "رد المساعد"}
        server.ai_orchestrator.text = _fake_text9
        try:
            _r = c.post("/api/ai/assistant", json={
                "message": "مرحبا", "session_id": "client-chosen-9"})
            _sid9 = _r.json().get("session_id", "") \
                if _r.status_code == 200 else ""
            check("r9 assistant server-issued sid replaces client-chosen",
                  _r.status_code == 200 and _sid9.startswith("srv-"),
                  f"{_r.status_code} sid={_sid9}")
            _r2 = c.post("/api/ai/assistant", json={
                "message": "أكمل", "session_id": _sid9})
            check("r9 assistant issued sid continues session",
                  _r2.status_code == 200
                  and _r2.json().get("session_id") == _sid9,
                  f"{_r2.status_code}")
        finally:
            server.ai_orchestrator.text = _orig_text9
        async def _ban9():
            await server.db.users.update_one(
                {"id": _uid9eg}, {"$set": {"banned": True}})
        _run9(_ban9())
        _r = c.post("/api/ai/assistant", headers=_h9eg,
                    json={"message": "مرحبا"})
        check("r9 assistant banned bearer 403, not downgraded to anon",
              _r.status_code == 403, f"{_r.status_code}")
        async def _unban9():
            await server.db.users.update_one(
                {"id": _uid9eg}, {"$set": {"banned": False}})
        _run9(_unban9())
        async def _ai_indexes9():
            return await server.db.ai_chats.index_information()
        _ix9 = _run9(_ai_indexes9())
        check("r9 ai_chats session + TTL indexes exist",
              any("expires_at" in str(v.get("key")) for v in _ix9.values())
              and any("session_id" in str(v.get("key"))
                      for v in _ix9.values()), str(list(_ix9))[:120])

        # --- XFF trusted hop + rate kinds (deferred) ---
        class _Req9:
            def __init__(self, xff):
                self.headers = {"x-forwarded-for": xff}
                self.client = type("C", (), {"host": "10.0.0.9"})()
        check("r9 XFF rightmost trusted hop wins over spoofed left",
              server._client_ip(_Req9("1.2.3.4, 5.6.7.8")) == "5.6.7.8"
              and server._client_ip(_Req9("")) == "10.0.0.9", "")
        check("r9 rate kinds cover contact/analytics/support/watches/geo/admin/verify",
              server._rl_kind("/api/contact", "POST") == "contact"
              and server._rl_kind("/api/analytics/events", "POST") == "analytics"
              and server._rl_kind("/api/support/tickets", "POST") == "support"
              and server._rl_kind("/api/watches", "POST") == "watches"
              and server._rl_kind("/api/geo/reverse", "GET") == "geo"
              and server._rl_kind("/api/admin/users", "GET") == "admin"
              and server._rl_kind("/api/verify/phone", "GET") == "verify", "")
        _orig_verify_limit9 = server._RL_LIMITS["verify"]
        server._RL_LIMITS["verify"] = 2
        try:
            _codes9 = [c.get("/api/verify/phone",
                             params={"phone": _phone9sa,
                                     "country_code": "SA"},
                             headers={"X-Forwarded-For": "9.9.9.9"}
                             ).status_code for _ in range(3)]
        finally:
            server._RL_LIMITS["verify"] = _orig_verify_limit9
        check("r9 verify/phone rate limited 429",
              _codes9[-1] == 429 and _codes9[0] == 200, str(_codes9))

        # --- verify scope (deferred #25) ---
        _r = c.get("/api/verify/phone",
                   params={"phone": _phone9sa, "country_code": "EG"})
        _r2 = c.get("/api/verify/phone", params={"phone": _phone9sa})
        check("r9 verify cross-country not found, no country 422",
              (_r.status_code == 200
               and _r.json().get("found") is False)
              or _r.status_code == 422,
              f"{_r.status_code} {_r.text[:80]}")
        check("r9 verify missing country_code 422",
              _r2.status_code == 422, f"{_r2.status_code}")
        _r = c.get("/api/verify/phone",
                   params={"phone": _phone9sa, "country_code": "SA"})
        check("r9 verify minimal fields only",
              _r.status_code == 200 and _r.json().get("found") is True
              and "seller_trust" not in _r.json()
              and "active_listings" not in _r.json(), f"{_r.text[:120]}")

        # --- analytics forgery drop + caps (deferred #23) ---
        async def _analytics_count9(event):
            return await server.db.analytics_events.count_documents(
                {"event": event, "visitor_id": f"smoke9-{suffix}"})
        _r = c.post("/api/analytics/events", json={
            "event": "coins_earned", "visitor_id": f"smoke9-{suffix}"})
        check("r9 analytics server-event forgery dropped",
              _r.status_code == 200 and _r.json().get("dropped") is True
              and _run9(_analytics_count9("coins_earned")) == 0,
              f"{_r.text[:80]}")
        async def _seed_watches9():
            await server.db.watches.insert_many([{
                "id": f"smoke9-watch-{i}-{suffix}", "user_id": _uid9sa,
                "listing_id": f"smoke9-other-{i}", "country_code": "SA",
                "created_at": _dt8.now(_tz8.utc).isoformat()}
                for i in range(200)])
            await server.db.listings.insert_one({
                "id": f"smoke9-watchable-{suffix}", "user_id": _uid9eg,
                "title": "SMOKE9 watchable", "category": "cars",
                "country_code": "SA", "city": "الرياض", "price": 1000,
                "status": "active", "moderation": "approved",
                "images": [], "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat(),
                "expires_at": (_dt8.now(_tz8.utc) + _td8(days=30)).isoformat()})
        _run9(_seed_watches9())
        _r = c.post("/api/watches", headers=_h9sa,
                    json={"listing_id": f"smoke9-watchable-{suffix}"})
        check("r9 watches cap 200 enforced",
              _r.status_code == 422, f"{_r.status_code} {_r.text[:80]}")
        async def _seed_support9():
            await server.db.support_tickets.insert_many([{
                "id": f"smoke9-ticket-{i}-{suffix}", "user_id": _uid9sa,
                "status": "open", "subject": "s", "messages": [],
                "created_at": _dt8.now(_tz8.utc).isoformat(),
                "updated_at": _dt8.now(_tz8.utc).isoformat()}
                for i in range(10)])
        _run9(_seed_support9())
        _r = c.post("/api/support/tickets", headers=_h9sa, json={
            "subject": "موضوع دعم", "message": "رسالة دعم طويلة"})
        check("r9 support open-ticket cap enforced",
              _r.status_code == 422, f"{_r.status_code}")

        # --- boost sold 409 (deferred #26) ---
        async def _seed_sold9():
            await server.db.users.update_one(
                {"id": _uid9sa}, {"$set": {"coins_balance": 500}})
            await server.db.listings.insert_one({
                "id": f"smoke9-sold-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 sold", "category": "cars",
                "country_code": "SA", "status": "sold",
                "moderation": "approved", "images": [], "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_sold9())
        _r = c.post(f"/api/listings/smoke9-sold-{suffix}/boost",
                    headers=_h9sa, json={"product_id": "boost_24h"})
        async def _balance9():
            u = await server.db.users.find_one(
                {"id": _uid9sa}, {"_id": 0, "coins_balance": 1})
            return (u or {}).get("coins_balance")
        check("r9 boost sold listing 409, no charge",
              _r.status_code == 409 and _run9(_balance9()) == 500,
              f"{_r.status_code} bal={_run9(_balance9())}")

        # --- location share block scrub / receiver stop (#27) ---
        _r = c.post("/api/chat/location-share", headers=_h9sa, json={
            "receiver_id": _uid9eg, "lat": 24.7, "lng": 46.7,
            "duration_minutes": 15})
        # SA->EG share is country-blocked; use a second SA user.
        _r9sa2 = _reg9("sa2")
        _h9sa2 = _hdr9(_r9sa2)
        _uid9sa2 = _r9sa2.json()["user"]["id"]
        _r = c.post("/api/chat/location-share", headers=_h9sa, json={
            "receiver_id": _uid9sa2, "lat": 24.7, "lng": 46.7,
            "duration_minutes": 15})
        _share9 = _r.json().get("id") if _r.status_code == 200 else None
        _rb = c.post(f"/api/blocks/{_uid9sa}", headers=_h9sa2)
        async def _share_row9():
            return await server.db.location_shares.find_one(
                {"id": _share9}, {"_id": 0})
        _srow9 = _run9(_share_row9()) or {}
        check("r9 block scrubs active location share",
              bool(_share9) and _rb.status_code == 200
              and _srow9.get("active") is False
              and _srow9.get("lat") is None,
              f"share={_r.status_code} block={_rb.status_code} {_srow9}")
        _r = c.patch(f"/api/chat/location-share/{_share9}",
                     headers=_h9sa, json={"lat": 1.0, "lng": 1.0})
        check("r9 PATCH stopped share 409 (conditional)",
              _r.status_code == 409, f"{_r.status_code}")
        c.delete(f"/api/blocks/{_uid9sa}", headers=_h9sa2)
        _r = c.post("/api/chat/location-share", headers=_h9sa, json={
            "receiver_id": _uid9sa2, "lat": 24.7, "lng": 46.7,
            "duration_minutes": 15})
        _share9b = _r.json().get("id") if _r.status_code == 200 else None
        _r2 = c.post(f"/api/chat/location-share/{_share9b}/stop",
                     headers=_h9sa2)
        check("r9 receiver can stop location share",
              bool(_share9b) and _r2.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}")

        # --- category notification isolation + dedupe (#21) ---
        async def _seed_cat9():
            await server.db.category_follows.insert_many([
                {"user_id": _uid9sa, "category": "cars",
                 "country_code": "SA",
                 "ts": _dt8.now(_tz8.utc).isoformat()},
                {"user_id": _uid9eg, "category": "cars",
                 "country_code": "EG",
                 "ts": _dt8.now(_tz8.utc).isoformat()}])
            listing = {"id": f"smoke9-cat-{suffix}", "user_id": _uid9sa2,
                       "title": "SMOKE9 سيارة تصنيف", "category": "cars",
                       "country_code": "SA", "price": 1000}
            await server._notify_category_watchers(listing)
            await asyncio.sleep(0.6)
            await server._notify_category_watchers(listing)
            await asyncio.sleep(0.6)
        _sa_before9 = _run9(_notif_count9(_uid9sa))
        _eg_before9 = _run9(_notif_count9(_uid9eg))
        _run9(_seed_cat9())
        check("r9 category notif SA follower only, deduped on re-dispatch",
              _run9(_notif_count9(_uid9sa)) == _sa_before9 + 1
              and _run9(_notif_count9(_uid9eg)) == _eg_before9,
              f"sa={_run9(_notif_count9(_uid9sa)) - _sa_before9} "
              f"eg={_run9(_notif_count9(_uid9eg)) - _eg_before9}")

        # ============================================================
        # Round 9 independent re-review (r9r): bypasses in the fixes.
        # ============================================================
        # CSRF: cookie + any Bearer / cron-secret header, evil origin.
        _r = c.post("/api/admin/notifications/test",
                    headers={**_ck9, "Authorization": "Bearer garbage",
                             "Origin": "https://evil.example.com"})
        _r2 = c.post("/api/admin/notifications/test",
                     headers={**_ck9, "X-Cron-Secret": "anything",
                              "Origin": "https://evil.example.com"})
        check("r9r CSRF cookie+bearer/cron header still origin-checked",
              _r.status_code == 403 and _r2.status_code == 403,
              f"{_r.status_code}/{_r2.status_code}")

        # Broadcast verified+country must stay in that country;
        # category with target=all is underspecified.
        async def _seed_verified9():
            await server.db.users.update_many(
                {"id": {"$in": [_uid9sa, _uid9eg]}},
                {"$set": {"verified": True}})
        _run9(_seed_verified9())
        _sa_before9 = _run9(_notif_count9(_uid9sa))
        _eg_before9 = _run9(_notif_count9(_uid9eg))
        _r = c.post("/api/admin/notifications/broadcast",
                    headers=_h9admin,
                    json={"title": "موثقون", "body": "نص",
                          "target": "verified", "country_code": "SA",
                          "idempotency_key": f"smoke9r-ver-{suffix}"})
        check("r9r broadcast verified+SA country-scoped",
              _r.status_code == 200
              and _run9(_notif_count9(_uid9sa)) == _sa_before9 + 1
              and _run9(_notif_count9(_uid9eg)) == _eg_before9,
              f"{_r.status_code} {_r.text[:80]}")
        _r = c.post("/api/admin/notifications/broadcast",
                    headers=_h9admin,
                    json={"title": "تصنيف", "body": "نص", "target": "all",
                          "category": "cars"})
        check("r9r broadcast category+target all 422",
              _r.status_code == 422, f"{_r.status_code}")

        # Media: no-version Cloudinary URL is referenced; traversal
        # public_id refused before Cloudinary.
        _nov_pid9 = f"listings/{_uid9sa}/smoke9noversion{suffix}"
        async def _seed_nov9():
            await server.db.listings.insert_one({
                "id": f"smoke9-nov-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 no-version", "category": "cars",
                "country_code": "SA", "status": "active",
                "moderation": "approved",
                "images": [f"https://res.cloudinary.com/demo/image/upload/{_nov_pid9}.jpg"],
                "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_nov9())
        server.cloudinary.uploader.destroy = (
            lambda pid, **kw: {"result": "ok"})
        try:
            _r = c.post("/api/admin/media-cleanup/delete",
                        headers=_h9admin,
                        json={"confirm": "DELETE_MEDIA", "items": [
                            {"public_id": _nov_pid9,
                             "resource_type": "image"},
                            {"public_id": "listings/../avatars/x",
                             "resource_type": "image"}]})
            _det9 = {d["public_id"]: d.get("status")
                     for d in _r.json().get("details", [])}
            check("r9r media no-version in-use, traversal refused",
                  _r.status_code == 200
                  and _r.json().get("deleted") == 0
                  and _det9.get(_nov_pid9) == "in_use"
                  and _det9.get("listings/../avatars/x")
                  == "invalid_public_id",
                  f"{_r.status_code} {_det9}")
        finally:
            server.cloudinary.uploader.destroy = _orig_destroy9

        # Geo: CGNAT XFF is not a global client IP.
        _r = c.get("/api/geo/detect-country",
                   headers={"X-Forwarded-For": "100.64.1.1"})
        check("r9r geo CGNAT XFF not treated as global",
              _r.status_code == 200
              and _r.json().get("detected") is False,
              f"{_r.status_code} {_r.text[:80]}")

        # AI config explicit zero survives a partial save.
        _r = c.put("/api/admin/ai/config", headers=_h9admin,
                   json={"cooldown_seconds": 0})
        _cool9 = _r.json().get("cooldown_seconds") \
            if _r.status_code == 200 else None
        c.put("/api/admin/ai/config", headers=_h9admin,
              json={"cooldown_seconds": 60})
        check("r9r ai config cooldown 0 preserved",
              _cool9 == 0, f"{_r.status_code} cooldown={_cool9}")

        # Assistant legacy mixed session: bound owner hidden behind
        # >50 anon rows must still 403 an anonymous caller.
        async def _seed_legacy9():
            docs = [{"id": f"smoke9r-ai-{i}-{suffix}",
                     "session_id": f"legacy9-{suffix}",
                     "user_id": None, "role": "user", "text": "x",
                     "created_at": _dt8.now(_tz8.utc).isoformat()}
                    for i in range(55)]
            docs.append({"id": f"smoke9r-ai-bound-{suffix}",
                         "session_id": f"legacy9-{suffix}",
                         "user_id": _uid9sa, "role": "user", "text": "y",
                         "created_at": _dt8.now(_tz8.utc).isoformat()})
            await server.db.ai_chats.insert_many(docs)
        _run9(_seed_legacy9())
        _r = c.post("/api/ai/assistant",
                    json={"message": "hi",
                          "session_id": f"legacy9-{suffix}"})
        check("r9r assistant legacy bound owner behind anon rows 403",
              _r.status_code == 403, f"{_r.status_code}")

        # Boost: is_boosted with no boost_until is reclaimable.
        async def _seed_stuck9():
            await server.db.users.update_one(
                {"id": _uid9sa}, {"$set": {"coins_balance": 500,
                                           "email_verified": True}})
            await server.db.listings.insert_one({
                "id": f"smoke9-stuck-{suffix}", "user_id": _uid9sa,
                "title": "SMOKE9 stuck boost", "category": "cars",
                "country_code": "SA", "status": "active",
                "moderation": "approved", "is_boosted": True,
                "images": [], "videos": [],
                "created_at": _dt8.now(_tz8.utc).isoformat()})
        _run9(_seed_stuck9())
        _r = c.post(f"/api/listings/smoke9-stuck-{suffix}/boost",
                    headers=_h9sa, json={"product_id": "boost_24h"})
        check("r9r boost stuck is_boosted/no-until reclaimable",
              _r.status_code == 200
              and _r.json().get("charged_coins", 0) > 0
              and bool(_r.json().get("boost_until")),
              f"{_r.status_code} {_r.text[:100]}")

        # Block scrubs inactive share + chat copy; PATCH same coords.
        _r = c.post("/api/chat/location-share", headers=_h9sa, json={
            "receiver_id": _uid9sa2, "lat": 24.7, "lng": 46.7,
            "duration_minutes": 15})
        _share9c = _r.json().get("id") if _r.status_code == 200 else None
        _rp = c.patch(f"/api/chat/location-share/{_share9c}",
                      headers=_h9sa, json={"lat": 24.7, "lng": 46.7})
        check("r9r PATCH share same coords 200 (matched)",
              bool(_share9c) and _rp.status_code == 200,
              f"{_rp.status_code}")
        async def _deactivate9():
            await server.db.location_shares.update_one(
                {"id": _share9c}, {"$set": {"active": False}})
        _run9(_deactivate9())
        _rb = c.post(f"/api/blocks/{_uid9sa}", headers=_h9sa2)
        async def _scrubbed9():
            share = await server.db.location_shares.find_one(
                {"id": _share9c}, {"_id": 0}) or {}
            msg = await server.db.messages.find_one(
                {"location.live_share_id": _share9c}, {"_id": 0}) or {}
            return share, msg
        _share_row9, _msg_row9 = _run9(_scrubbed9())
        check("r9r block scrubs inactive share + chat copy",
              _rb.status_code == 200
              and _share_row9.get("lat") is None
              and (_msg_row9.get("location") or {}).get("lat") is None,
              f"block={_rb.status_code} share={_share_row9} "
              f"msg={_msg_row9.get('location')}")
        c.delete(f"/api/blocks/{_uid9sa}", headers=_h9sa2)

        # ---- Round 10: SEO landings / auction WS / locations-admin ----
        import json as _json10
        _bot10 = {"User-Agent": "Googlebot/2.1"}
        _vc = _json10.load(open(os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "..",
            "vercel.json")))
        _src10 = [r.get("source", "") for r in _vc.get("rewrites", [])]
        check("r10 vercel rewrites cover landing families",
              all(any(s.startswith(p) for s in _src10) for p in
                  ("/model/", "/jobs/", "/answer/", "/market/",
                   "/guides", "/compare", "/llms-full.txt",
                   "/agent/home.md")), f"{_src10}")
        for _path10 in ("/model/cars/toyota/camry?country_code=SA",
                        "/jobs/engineering?country_code=SA",
                        "/guides", "/compare",
                        "/market/cars/toyota/camry?country_code=SA"):
            _r = c.get(_path10, headers=_bot10)
            check(f"r10 landing bot {_path10.split('?')[0]}",
                  _r.status_code in (200, 404), f"{_r.status_code}")
        _r = c.get("/category/cars", headers=_bot10)
        check("r10 unpinned landing cache private",
              "private" in _r.headers.get("cache-control", ""),
              _r.headers.get("cache-control", ""))
        _r = c.get("/category/cars?country_code=SA", headers=_bot10)
        check("r10 pinned landing cache public",
              "public" in _r.headers.get("cache-control", ""),
              _r.headers.get("cache-control", ""))
        _r = c.get("/api/seo/landing?type=answer-cheapest")
        check("r10 seo landing answer type 404 not 500",
              _r.status_code == 404, f"{_r.status_code}")
        _r = c.get("/sitemaps/listings/999.xml")
        check("r10 listing sitemap beyond end 404",
              _r.status_code == 404, f"{_r.status_code}")
        _r = c.get("/sitemap.xml")
        check("r10 sitemap index 200", _r.status_code == 200,
              f"{_r.status_code}")
        # Banned seller + legacy contact strip on bot listing.
        async def _seed10():
            base = {"user_id": _uid9sa, "category": "cars",
                    "country_code": "SA", "status": "active",
                    "moderation": "approved", "price": 1000,
                    "images": [], "videos": [],
                    "created_at": _dt8.now(_tz8.utc).isoformat()}
            await server.db.listings.insert_many([
                {**base, "id": f"smoke10-banned-{suffix}",
                 "title": f"SMOKE10 banned {suffix}",
                 "seller_banned": True},
                {**base, "id": f"smoke10-legacy-{suffix}",
                 "title": f"SMOKE10 legacy {suffix}",
                 "custom_fields": {
                     "contact_phone": f"LEGACYPHONE{suffix}",
                     "whatsapp": f"LEGACYWA{suffix}",
                     "reserve_price": 999}}])
        _run9(_seed10())
        _r = c.get(f"/listing/smoke10-banned-{suffix}", headers=_bot10)
        check("r10 banned seller listing bot not indexable",
              _r.status_code in (404, 410)
              or "noindex" in _r.text.lower(), f"{_r.status_code}")
        _r = c.get(f"/listing/smoke10-legacy-{suffix}", headers=_bot10)
        check("r10 legacy cf contact stripped bot",
              f"LEGACYPHONE{suffix}" not in _r.text
              and f"LEGACYWA{suffix}" not in _r.text,
              f"{_r.status_code}")
        # Auction WS: EG snapshot, wrong-country 1008, terminal snapshot.
        async def _seed_auc10():
            base = {"user_id": _uid9sa, "category": "cars",
                    "country_code": "EG", "moderation": "approved",
                    "price": 1000, "images": [], "videos": [],
                    "listing_format": "auction",
                    "custom_fields": {"min_increment": 10},
                    "created_at": _dt8.now(_tz8.utc).isoformat()}
            await server.db.listings.insert_many([
                {**base, "id": f"smoke10-auc-{suffix}",
                 "title": "SMOKE10 auc", "status": "active"},
                {**base, "id": f"smoke10-aucend-{suffix}",
                 "title": "SMOKE10 auc end", "status": "ended"}])
        _run9(_seed_auc10())
        from starlette.websockets import WebSocketDisconnect as _WSD10
        try:
            with c.websocket_connect(
                    f"/api/ws/auctions/smoke10-auc-{suffix}"
                    "?country_code=EG") as _ws:
                _snap = _ws.receive_json()
            check("r10 auction WS EG snapshot",
                  _snap.get("type") == "snapshot"
                  and "reserve_price" not in str(_snap),
                  f"{_snap}")
        except Exception as _e:  # noqa: BLE001
            check("r10 auction WS EG snapshot", False, repr(_e))
        try:
            with c.websocket_connect(
                    f"/api/ws/auctions/smoke10-auc-{suffix}"
                    "?country_code=SA") as _ws:
                _ws.receive_json()
            check("r10 auction WS wrong country 1008", False, "opened")
        except _WSD10 as _e:
            check("r10 auction WS wrong country 1008",
                  _e.code == 1008, f"{_e.code}")
        try:
            with c.websocket_connect(
                    f"/api/ws/auctions/smoke10-aucend-{suffix}"
                    "?country_code=EG") as _ws:
                _snap = _ws.receive_json()
            check("r10 auction WS terminal snapshot",
                  _snap.get("ended") is True, f"{_snap}")
        except Exception as _e:  # noqa: BLE001
            check("r10 auction WS terminal snapshot", False, repr(_e))
        try:
            server.BidIn(amount=float("inf"))
            check("r10 BidIn inf rejected", False, "accepted")
        except Exception:  # noqa: BLE001
            check("r10 BidIn inf rejected", True)
        # Locations-admin.
        _r = c.get("/api/locations/admin/overview", headers=_h9admin)
        check("r10 locations admin overview",
              _r.status_code == 200 and "SA" in _r.text,
              f"{_r.status_code}")
        _r = c.get("/api/locations/admin/nodes?country=US",
                   headers=_h9admin)
        check("r10 locations admin country US 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/locations/admin/nodes?country=SA&limit=-1",
                   headers=_h9admin)
        check("r10 locations admin limit -1 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/locations/cache/stats", headers=_h9admin)
        check("r10 locations cache stats admin",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.post("/api/locations/admin/nodes", headers=_h9admin,
                    json={"country": "BH", "level": "adm1",
                          "name_ar": f"منطقة دخان {suffix}",
                          "name_en": f"Smoke10 Region {suffix}"})
        _adm1_10 = _r.json().get("id") if _r.status_code == 200 else None
        check("r10 locations create adm1", bool(_adm1_10),
              f"{_r.status_code} {_r.text[:100]}")
        _r = c.post("/api/locations/admin/nodes", headers=_h9admin,
                    json={"country": "BH", "level": "adm2",
                          "parent_id": _adm1_10,
                          "name_ar": f"مدينة دخان {suffix}",
                          "name_en": f"Smoke10 City {suffix}"})
        _adm2_10 = _r.json().get("id") if _r.status_code == 200 else None
        check("r10 locations create adm2 child", bool(_adm2_10),
              f"{_r.status_code} {_r.text[:100]}")
        _r = c.delete(f"/api/locations/admin/nodes/{_adm1_10}",
                       headers=_h9admin)
        check("r10 locations delete parent with children 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.post("/api/locations/admin/nodes", headers=_h9admin,
                    json={"country": "SA", "level": "city",
                          "name_ar": "مدينة", "name_en": "City"})
        check("r10 locations SA city level 422",
              _r.status_code == 422, f"{_r.status_code}")


        # ---- Round 11 (slice B): listing Q&A + comments moderation ----
        # Append-only section. Family was 0/11 routes in the coverage
        # map (listing-questions x6, admin listing-questions x3,
        # listing-comments x2) plus the listings/{id}/questions and
        # /comments read/write pair.
        _r11seller = _reg9("r11seller"); _h11seller = _hdr9(_r11seller)
        _uid11seller = _r11seller.json()["user"]["id"]
        _r11asker = _reg9("r11asker"); _h11asker = _hdr9(_r11asker)
        _uid11asker = _r11asker.json()["user"]["id"]
        _r11third = _reg9("r11third"); _h11third = _hdr9(_r11third)
        _uid11third = _r11third.json()["user"]["id"]
        _r11eg = _reg9("r11eg", "EG"); _h11eg = _hdr9(_r11eg)
        _uid11eg = _r11eg.json()["user"]["id"]
        _r11eg2 = _reg9("r11eg2", "EG"); _h11eg2 = _hdr9(_r11eg2)
        _lid11 = f"smoke11-listing-{suffix}"
        _lid11eg = f"smoke11-listing-eg-{suffix}"
        async def _seed11():
            base = {"category": "cars", "status": "active",
                    "moderation": "approved", "price": 1000,
                    "images": [], "videos": [],
                    "created_at": _dt8.now(_tz8.utc).isoformat()}
            await server.db.listings.insert_many([
                {**base, "id": _lid11, "user_id": _uid11seller,
                 "country_code": "SA", "title": f"SMOKE11 {suffix}"},
                {**base, "id": _lid11eg, "user_id": _uid11eg,
                 "country_code": "EG", "title": f"SMOKE11 EG {suffix}"}])
        _run9(_seed11())
        # Q&A happy path + idempotent ask.
        _qbody11 = {"text": "هل السيارة متاحة للفحص؟",
                    "client_question_id": f"smoke11-q1-{suffix}"}
        _r = c.post(f"/api/listings/{_lid11}/questions",
                    headers=_h11asker, json=_qbody11)
        _q1 = _r.json().get("id") if _r.status_code == 200 else None
        check("r11 question clean approved",
              bool(_q1) and _r.json().get("status") == "approved",
              f"{_r.status_code} {_r.text[:100]}")
        _r = c.post(f"/api/listings/{_lid11}/questions",
                    headers=_h11asker, json=_qbody11)
        check("r11 question idempotent retry same id",
              _r.status_code == 200 and _r.json().get("id") == _q1,
              f"{_r.status_code}")
        _r = c.get(f"/api/listings/{_lid11}/questions?country_code=SA")
        check("r11 questions anon list, no flags leak",
              _r.status_code == 200 and _q1 in _r.text
              and "moderation_flags" not in _r.text,
              f"{_r.status_code}")
        _r = c.post(f"/api/listings/{_lid11}/questions",
                    headers=_h11seller, json={"text": "سؤال على إعلاني؟"})
        check("r11 seller cannot ask own listing 400",
              _r.status_code == 400, f"{_r.status_code}")
        _r = c.post(f"/api/listings/{_lid11}/questions",
                    headers=_h11eg, json={"text": "سؤال من دولة أخرى؟"})
        check("r11 EG user ask on SA listing 404",
              _r.status_code == 404, f"{_r.status_code}")
        # Answer: non-seller refused, seller pending (phone) -> admin
        # reject -> clean approved.
        _r = c.post(f"/api/listing-questions/{_q1}/answer",
                    headers=_h11third, json={"text": "أنا لست البائع"})
        check("r11 non-seller answer 403", _r.status_code == 403,
              f"{_r.status_code}")
        _r = c.post(f"/api/listing-questions/{_q1}/answer",
                    headers=_h11seller,
                    json={"text": "اتصل 0551234567 للتفاصيل"})
        check("r11 answer phone masked + pending",
              _r.status_code == 200 and "0551234567" not in _r.text,
              f"{_r.status_code} {_r.text[:120]}")
        _r = c.get(f"/api/listings/{_lid11}/questions?country_code=SA")
        check("r11 pending answer hidden from anon",
              "0551234567" not in _r.text
              and "للتفاصيل" not in _r.text, f"{_r.status_code}")
        _r = c.get("/api/admin/listing-questions/pending?country_code=SA",
                   headers=_h11third)
        check("r11 admin pending non-admin 403",
              _r.status_code == 403, f"{_r.status_code}")
        _r = c.get("/api/admin/listing-questions/pending?country_code=US",
                   headers=_h9admin)
        check("r11 admin pending unsupported country 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/admin/listing-questions/pending?country_code=SA",
                   headers=_h9admin)
        _pend11 = [i for i in _r.json().get("items", [])
                   if i.get("id") == _q1] if _r.status_code == 200 else []
        check("r11 admin pending has pending answer",
              bool(_pend11)
              and _pend11[0].get("pending_target") == "answer",
              f"{_r.status_code}")
        _r = c.post(f"/api/admin/listing-questions/{_q1}/reject",
                    headers=_h9admin, json={"target": "answer"})
        check("r11 admin reject pending answer",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.post(f"/api/listing-questions/{_q1}/answer",
                    headers=_h11seller, json={"text": "نعم متاحة للفحص"})
        check("r11 clean answer approved",
              _r.status_code == 200
              and (_r.json().get("answer") or {}).get("status")
              == "approved", f"{_r.status_code} {_r.text[:100]}")
        # Flagged question: pending, masked, visibility matrix.
        _r = c.post(f"/api/listings/{_lid11}/questions",
                    headers=_h11asker,
                    json={"text": "راسلني واتساب 0559876543"})
        _q2 = _r.json().get("id") if _r.status_code == 200 else None
        check("r11 flagged question pending + masked",
              bool(_q2) and _r.json().get("status") == "pending"
              and "0559876543" not in _r.text,
              f"{_r.status_code} {_r.text[:120]}")
        _r = c.get(f"/api/listings/{_lid11}/questions?country_code=SA")
        _anon11 = _r.text
        _r = c.get(f"/api/listings/{_lid11}/questions?country_code=SA",
                   headers=_h11asker)
        _asker11 = _r.text
        _r = c.get(f"/api/listings/{_lid11}/questions?country_code=SA",
                   headers=_h11seller)
        check("r11 pending q: anon/seller hidden, asker sees",
              _q2 not in _anon11 and _q2 in _asker11
              and _q2 not in _r.text, f"{_r.status_code}")
        _r = c.post(f"/api/admin/listing-questions/{_q2}/approve",
                    headers=_h9admin, json={"target": "question"})
        _r2 = c.get(f"/api/listings/{_lid11}/questions?country_code=SA")
        check("r11 admin approve question -> public",
              _r.status_code == 200 and _q2 in _r2.text,
              f"{_r.status_code}/{_r2.status_code}")
        # Hide/unhide + report + deletes.
        _r = c.post(f"/api/listing-questions/{_q1}/hide",
                    headers=_h11third)
        check("r11 third hide 403", _r.status_code == 403,
              f"{_r.status_code}")
        _r = c.post(f"/api/listing-questions/{_q1}/hide",
                    headers=_h11seller)
        _r2 = c.get(f"/api/listings/{_lid11}/questions?country_code=SA")
        check("r11 seller hide -> anon absent",
              _r.status_code == 200 and _q1 not in _r2.text,
              f"{_r.status_code}")
        _r = c.post(f"/api/listing-questions/{_q1}/unhide",
                    headers=_h11seller)
        check("r11 seller unhide approved",
              _r.status_code == 200
              and _r.json().get("status") == "approved",
              f"{_r.status_code}")
        _r = c.post(f"/api/listing-questions/{_q1}/report",
                    headers=_h11third, json={"reason": "محتوى مخالف"})
        _rep11 = _r.json().get("id") if _r.status_code == 200 else None
        _r2 = c.post(f"/api/listing-questions/{_q1}/report",
                     headers=_h11third, json={"reason": "محتوى مخالف"})
        check("r11 question report + duplicate dedupe",
              bool(_rep11) and _r2.json().get("duplicate") is True
              and _r2.json().get("id") == _rep11,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post(f"/api/listing-questions/{_q1}/report",
                    headers=_h11asker, json={"reason": "  "})
        check("r11 question report empty reason 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.delete(f"/api/listing-questions/{_q1}/answer",
                       headers=_h11asker)
        check("r11 asker delete answer 403", _r.status_code == 403,
              f"{_r.status_code}")
        _r = c.delete(f"/api/listing-questions/{_q1}/answer",
                       headers=_h11seller)
        _r2 = c.get(f"/api/listings/{_lid11}/questions?country_code=SA")
        check("r11 seller delete answer -> anon none",
              _r.status_code == 200 and "نعم متاحة للفحص" not in _r2.text,
              f"{_r.status_code}")
        _r = c.delete(f"/api/listing-questions/{_q2}",
                       headers=_h11third)
        check("r11 third delete question 403", _r.status_code == 403,
              f"{_r.status_code}")
        _r = c.delete(f"/api/listing-questions/{_q2}",
                       headers=_h11asker)
        _r2 = c.post(f"/api/admin/listing-questions/{_q2}/approve",
                     headers=_h9admin, json={"target": "question"})
        check("r11 asker delete q; admin approve deleted 404",
              _r.status_code == 200 and _r2.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}")
        # Comments: clean, contact masking, empty/bank rejection.
        _cbody11 = {"text": "تعليق نظيف على الإعلان",
                    "client_comment_id": f"smoke11-c1-{suffix}"}
        _r = c.post(f"/api/listings/{_lid11}/comments",
                    headers=_h11third, json=_cbody11)
        _cm1 = _r.json().get("id") if _r.status_code == 200 else None
        check("r11 comment clean created", bool(_cm1),
              f"{_r.status_code} {_r.text[:100]}")
        _r = c.post(f"/api/listings/{_lid11}/comments",
                    headers=_h11third,
                    json={"text": "للتواصل 0551112223 أو example.com"})
        _cm2 = _r.json().get("id") if _r.status_code == 200 else None
        check("r11 comment phone/link masked, no flags leak",
              bool(_cm2) and "0551112223" not in _r.text
              and "example.com" not in _r.text
              and "moderation_flags" not in _r.text,
              f"{_r.status_code} {_r.text[:140]}")
        _r = c.get(f"/api/listings/{_lid11}/comments?country_code=SA")
        check("r11 comments anon list masked",
              _r.status_code == 200 and bool(_cm1) and _cm1 in _r.text
              and "0551112223" not in _r.text
              and "moderation_flags" not in _r.text,
              f"{_r.status_code}")
        _r = c.post(f"/api/listings/{_lid11}/comments",
                    headers=_h11third, json={"text": "   "})
        check("r11 whitespace comment 422", _r.status_code == 422,
              f"{_r.status_code}")
        _r = c.post(f"/api/listings/{_lid11}/comments",
                    headers=_h11third,
                    json={"text": "حوّل على iban الخاص بي"})
        check("r11 bank-request comment 422", _r.status_code == 422,
              f"{_r.status_code}")
        # Idempotent retry at the rate cap returns its row, not 429.
        async def _seed_cap11():
            now = _dt8.now(_tz8.utc).isoformat()
            await server.db.listing_comments.insert_many([
                {"id": f"smoke11-cap-{suffix}-{i}", "listing_id": _lid11,
                 "country_code": "SA", "user_id": _uid11asker,
                 "text": "seed", "parent_id": None,
                 "client_comment_id": f"smoke11-cap-{suffix}-{i}",
                 "created_at": now, "updated_at": now, "deleted": False}
                for i in range(10)])
        _run9(_seed_cap11())
        _r = c.post(f"/api/listings/{_lid11}/comments",
                    headers=_h11asker,
                    json={"text": "seed",
                          "client_comment_id": f"smoke11-cap-{suffix}-0"})
        _r2 = c.post(f"/api/listings/{_lid11}/comments",
                     headers=_h11asker, json={"text": "تعليق جديد"})
        check("r11 comment retry at cap 200, new 429",
              _r.status_code == 200
              and _r.json().get("id") == f"smoke11-cap-{suffix}-0"
              and _r2.status_code == 429,
              f"{_r.status_code}/{_r2.status_code}")
        # Block bypass: replying to a third party on a blocked
        # seller's listing is still refused.
        async def _block11(a, b, on=True):
            if on:
                await server.db.blocks.insert_one(
                    {"blocker_id": a, "blocked_id": b})
            else:
                await server.db.blocks.delete_many(
                    {"$or": [{"blocker_id": a, "blocked_id": b},
                             {"blocker_id": b, "blocked_id": a}]})
        _run9(_block11(_uid11seller, _uid11third))
        _r = c.post(f"/api/listings/{_lid11}/comments",
                    headers=_h11third,
                    json={"text": "رد على تعليق",
                          "parent_id": f"smoke11-cap-{suffix}-1"})
        check("r11 reply bypass of seller block 403",
              _r.status_code == 403, f"{_r.status_code}")
        _run9(_block11(_uid11seller, _uid11third, on=False))
        # Comment report: dedupe, self, empty, country stored.
        _r = c.post(f"/api/listing-comments/{_cm1}/report",
                    headers=_h11asker, json={"reason": "إساءة"})
        _crep11 = _r.json().get("id") if _r.status_code == 200 else None
        _r2 = c.post(f"/api/listing-comments/{_cm1}/report",
                     headers=_h11asker, json={"reason": "إساءة"})
        async def _crep_row11():
            return await server.db.reports.find_one(
                {"id": _crep11}, {"_id": 0})
        _crow11 = _run9(_crep_row11()) or {}
        check("r11 comment report dedupe + country stored",
              bool(_crep11) and _r2.json().get("duplicate") is True
              and _crow11.get("country_code") == "SA",
              f"{_r.status_code}/{_r2.status_code} {_crow11}")
        _r = c.post(f"/api/listing-comments/{_cm1}/report",
                    headers=_h11third, json={"reason": "بلاغ ذاتي"})
        check("r11 comment self-report 400", _r.status_code == 400,
              f"{_r.status_code}")
        _r = c.post(f"/api/listing-comments/{_cm2}/report",
                    headers=_h11asker, json={"reason": "  "})
        check("r11 comment report empty reason 422",
              _r.status_code == 422, f"{_r.status_code}")
        # Legacy EG comment (no country_code): EG reporter allowed.
        async def _seed_legacy11():
            now = _dt8.now(_tz8.utc).isoformat()
            await server.db.listing_comments.insert_one(
                {"id": f"smoke11-legacy-{suffix}",
                 "listing_id": _lid11eg, "user_id": _uid11eg,
                 "text": "تعليق قديم", "parent_id": None,
                 "created_at": now, "updated_at": now,
                 "deleted": False})
        _run9(_seed_legacy11())
        _r = c.post(f"/api/listing-comments/smoke11-legacy-{suffix}/report",
                    headers=_h11eg2, json={"reason": "مراجعة"})
        check("r11 legacy EG comment report not 409",
              _r.status_code == 200, f"{_r.status_code} {_r.text[:80]}")
        # Deletes: non-owner, cross-country owner, owner, admin+audit.
        _r = c.delete(f"/api/listing-comments/{_cm1}",
                       headers=_h11asker)
        check("r11 non-owner comment delete 403",
              _r.status_code == 403, f"{_r.status_code}")
        async def _seed_xcc11():
            now = _dt8.now(_tz8.utc).isoformat()
            await server.db.listing_comments.insert_one(
                {"id": f"smoke11-xcc-{suffix}", "listing_id": _lid11eg,
                 "country_code": "EG", "user_id": _uid11asker,
                 "text": "x", "parent_id": None, "created_at": now,
                 "updated_at": now, "deleted": False})
        _run9(_seed_xcc11())
        _r = c.delete(f"/api/listing-comments/smoke11-xcc-{suffix}",
                       headers=_h11asker)
        check("r11 cross-country owner comment delete 409",
              _r.status_code == 409, f"{_r.status_code}")
        _r = c.delete(f"/api/listing-comments/{_cm2}",
                       headers=_h9admin)
        async def _alog11():
            return await server.db.admin_logs.find_one(
                {"action": "listing_comment_delete", "target_id": _cm2},
                {"_id": 0})
        check("r11 admin comment delete + audit log",
              _r.status_code == 200 and bool(_run9(_alog11())),
              f"{_r.status_code}")
        _r = c.delete(f"/api/listing-comments/{_cm1}",
                       headers=_h11third)
        _r2 = c.get(f"/api/listings/{_lid11}/comments?country_code=SA")
        check("r11 owner comment delete -> list absent",
              _r.status_code == 200 and bool(_cm1) and _cm1 not in _r2.text,
              f"{_r.status_code}")
        # Blocked author excluded from items AND total.
        _run9(_block11(_uid11asker, _uid11third))
        _r = c.get(f"/api/listings/{_lid11}/comments?country_code=SA",
                   headers=_h11third)
        _items11 = _r.json().get("items", []) if _r.status_code == 200 else []
        check("r11 blocked author comments+total excluded",
              _r.status_code == 200
              and all(i.get("user_id") != _uid11asker for i in _items11)
              and _r.json().get("total") == len(_items11),
              f"{_r.status_code} total={_r.json().get('total') if _r.status_code == 200 else '?'} items={len(_items11)}")
        _run9(_block11(_uid11asker, _uid11third, on=False))

        # ============================================================
        # Round 12: OAuth/auth, admin families, public/internal.
        # ============================================================
        _r12u = _reg9("r12user")
        _h12u = _hdr9(_r12u)
        _uid12 = _r12u.json()["user"]["id"]
        _email12 = _r12u.json()["user"]["email"]
        _past12 = (_dt8.now(_tz8.utc) - _td8(hours=2)).isoformat()

        # --- A: expired OAuth state on every callback family ---
        async def _seed_states12():
            for _coll in ("google_oauth_states", "apple_oauth_states",
                          "x_oauth_states", "snap_oauth_states"):
                await getattr(server.db, _coll).insert_one(
                    {"state": f"s12-{suffix}", "code_verifier": "v",
                     "expires_at": _past12,
                     "mobile_redirect": "harajplus://auth/callback"})
        _run9(_seed_states12())
        _r = c.get(f"/api/auth/google/callback?code=x&state=s12-{suffix}",
                   follow_redirects=False)
        check("r12 google expired state invalid, no token",
              "error=invalid_state" in _r.headers.get("location", "")
              and "access_token" not in _r.headers.get("location", ""),
              f"{_r.status_code}")
        _r = c.get(f"/api/auth/x/callback-redirect?code=x&state=s12-{suffix}",
                   follow_redirects=False)
        check("r12 x-mobile expired state invalid",
              _r.headers.get("location", "").endswith("error=invalid_state"),
              f"{_r.status_code} {_r.headers.get('location','')[:80]}")
        _r = c.get(f"/api/auth/snapchat/callback?code=x&state=s12-{suffix}",
                   follow_redirects=False)
        check("r12 snap expired state invalid, no token",
              "error=invalid_state" in _r.headers.get("location", "")
              and "access_token" not in _r.headers.get("location", ""),
              f"{_r.status_code}")
        _r = c.post("/api/auth/apple/callback",
                    data={"code": "x", "state": f"s12-{suffix}"},
                    follow_redirects=False)
        check("r12 apple expired state invalid",
              "error=invalid_state" in _r.headers.get("location", ""),
              f"{_r.status_code}")
        # Error-reflection injection + state consumed.
        async def _seed_fresh12():
            await server.db.google_oauth_states.insert_one(
                {"state": f"s12f-{suffix}", "code_verifier": "v",
                 "expires_at": (_dt8.now(_tz8.utc)
                                + _td8(hours=1)).isoformat()})
        _run9(_seed_fresh12())
        _r = c.get(f"/api/auth/google/callback?state=s12f-{suffix}"
                   "&error=x%23access_token%3Dstolen",
                   follow_redirects=False)
        _loc12 = _r.headers.get("location", "")
        # Smoke16-A: unbound state is not even reflected as the
        # provider error — invalid_state, nothing attacker-chosen.
        check("r12 oauth error injection sanitized",
              "error=invalid_state" in _loc12 and "stolen" not in _loc12,
              _loc12[:100])
        # Providers truthfulness + start endpoints reachable.
        _r = c.get("/api/auth/providers")
        check("r12 providers shape, no secrets",
              _r.status_code == 200 and "secret" not in _r.text.lower(),
              f"{_r.status_code} {_r.text[:80]}")
        for _p12 in ("google", "x", "snapchat", "apple"):
            _r = c.get(f"/api/auth/{_p12}/start", follow_redirects=False)
            check(f"r12 {_p12} start no 500/token leak",
                  _r.status_code in (200, 302, 303, 307, 400, 404, 501, 503)
                  and "access_token" not in _r.headers.get("location", ""),
                  f"{_r.status_code}")
        # Logout revokes refresh even with expired access cookie.
        _r12login = c.post("/api/auth/login", json={
            "email": _email12, "password": "StrongPass@123"})
        _refresh12 = _r12login.json().get("refresh_token") or ""
        _access12 = _r12login.json().get("access_token") or ""
        c.cookies.clear()
        _r = c.post("/api/auth/logout",
                    headers={"Cookie": f"refresh_token={_refresh12}",
                             "Origin": "https://alhraj.online"})
        _r2 = c.post("/api/auth/refresh",
                     json={"refresh_token": _refresh12})
        check("r12 logout refresh-cookie-only revokes session",
              _r.status_code == 200 and _r2.status_code == 401,
              f"{_r.status_code}/{_r2.status_code}")
        # Resend verification: placeholder + normal shape.
        _r = c.post("/api/auth/resend-verification", headers=_h12u)
        check("r12 resend-verification no 500",
              _r.status_code in (200, 400, 409, 429), f"{_r.status_code}")
        # Account deletion stamps country + duplicate idempotent.
        _r12eg = _reg9("r12eg", "EG")
        _h12eg = _hdr9(_r12eg)
        _r = c.post("/api/auth/request-account-deletion", headers=_h12eg)
        _r2 = c.post("/api/auth/request-account-deletion", headers=_h12eg)
        async def _del12():
            return await server.db.account_deletion_requests.find(
                {"user_id": _r12eg.json()["user"]["id"]},
                {"_id": 0}).to_list(length=5)
        _dels12 = _run9(_del12())
        check("r12 deletion country stamped + duplicate once",
              _r.status_code == 200 and len(_dels12) == 1
              and _dels12[0].get("country_code") == "EG",
              f"{_r.status_code}/{_r2.status_code} {_dels12}")

        # --- B: admin families ---
        _r = c.get("/api/admin/team", headers=_h12u)
        check("r12 admin team non-admin 403", _r.status_code == 403,
              f"{_r.status_code}")
        _r = c.get("/api/admin/team", headers=_h9admin)
        check("r12 admin team real count",
              _r.status_code == 200
              and _r.json().get("count", 0) >= 1, f"{_r.status_code}")
        _r = c.post(f"/api/admin/team/{_admin9_id}/role",
                    headers=_h9admin, json={"role": "user"})
        check("r12 canonical/self revoke refused 400",
              _r.status_code == 400, f"{_r.status_code}")
        _r = c.post("/api/admin/team/grant-by-email", headers=_h9admin,
                    json={"email": _email12})
        check("r12 grant-by-email unverified refused",
              _r.status_code == 400, f"{_r.status_code} {_r.text[:80]}")
        async def _verify12():
            await server.db.users.update_one(
                {"id": _uid12}, {"$set": {"email_verified": True}})
        _run9(_verify12())
        _r = c.post("/api/admin/team/grant-by-email", headers=_h9admin,
                    json={"email": _email12})
        _r2 = c.post("/api/admin/team/grant-by-email", headers=_h9admin,
                     json={"email": _email12})
        check("r12 grant verified once, replay changed:false",
              _r.status_code == 200 and _r.json().get("changed") is True
              and _r2.json().get("changed") is False,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post(f"/api/admin/team/{_uid12}/role", headers=_h9admin,
                    json={"role": "user"})
        _r2 = c.get("/api/admin/stats", headers=_h12u)
        check("r12 revoke kills demoted session",
              _r.status_code == 200 and _r2.status_code in (401, 403),
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.put("/api/admin/referrals/config", headers=_h9admin,
                   json={"enabled": "false"})
        check("r12 referrals bool-string refused 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.put("/api/admin/referrals/config", headers=_h9admin,
                   json={"reward_points": 100001})
        check("r12 referrals out-of-range refused 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/admin/referrals?status=bogus", headers=_h9admin)
        check("r12 referrals bogus status 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/admin/referrals/config", headers=_h9admin)
        check("r12 referrals config no updated_by",
              _r.status_code == 200 and "updated_by" not in _r.text,
              f"{_r.status_code}")
        _r = c.get("/api/admin/referrals", headers=_h9admin)
        check("r12 referrals list no reward_transaction_id",
              _r.status_code == 200
              and "reward_transaction_id" not in _r.text,
              f"{_r.status_code}")
        _r = c.put("/api/admin/feature-flags", headers=_h9admin,
                   json={"flags": {}})
        check("r12 feature-flags empty 422", _r.status_code == 422,
              f"{_r.status_code}")
        _r = c.get("/api/admin/feature-flags", headers=_h9admin)
        check("r12 feature-flags admin read ok",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.post("/api/admin/banned-words", headers=_h9admin,
                    json={"word": 123})
        check("r12 banned-word non-string not 500",
              _r.status_code in (400, 422), f"{_r.status_code}")
        _r = c.post("/api/admin/banned-words", headers=_h9admin,
                    json={"word": "a"})
        check("r12 banned-word 1-char refused",
              _r.status_code in (400, 422), f"{_r.status_code}")
        _bw12 = f"smoke12word{suffix}"
        _r = c.post("/api/admin/banned-words", headers=_h9admin,
                    json={"word": _bw12})
        _r2 = c.post("/api/admin/banned-words", headers=_h9admin,
                     json={"word": _bw12.upper()})
        check("r12 banned-word add + case dup idempotent",
              _r.status_code == 200
              and _r2.json().get("changed") is False,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.delete(f"/api/admin/banned-words/nope{suffix}",
                       headers=_h9admin)
        check("r12 banned-word delete unknown 404",
              _r.status_code == 404, f"{_r.status_code}")
        _r = c.delete(f"/api/admin/banned-words/{_bw12}",
                       headers=_h9admin)
        _r2 = c.get("/api/admin/banned-words", headers=_h9admin)
        check("r12 banned-word delete + list",
              _r.status_code == 200 and _r2.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/admin/theme", headers=_h9admin,
                    json={"primary_color": "url(x)"})
        check("r12 admin theme bad color 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/admin/logs?action=bad%20action",
                   headers=_h9admin)
        check("r12 admin logs bad filter 422",
              _r.status_code == 422, f"{_r.status_code}")
        _r = c.get("/api/admin/logs", headers=_h9admin)
        check("r12 admin logs no secret keys",
              _r.status_code == 200 and "api_token" not in _r.text,
              f"{_r.status_code}")
        _r = c.get("/api/admin/analytics/overview", headers=_h9admin)
        _r2 = c.get("/api/admin/analytics/visitors", headers=_h9admin)
        _r3 = c.get("/api/admin/analytics/breakdown?dimension=path",
                    headers=_h9admin)
        check("r12 analytics family ok, no token in paths",
              _r.status_code == 200 and _r2.status_code == 200
              and _r3.status_code == 200
              and "token=" not in (_r2.text + _r3.text),
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        _r = c.get("/api/admin/stats", headers=_h9admin)
        _r2 = c.get("/api/admin/country-overview?country_code=XX",
                    headers=_h9admin)
        _r3 = c.get("/api/admin/finance/summary", headers=_h9admin)
        check("r12 stats/finance ok, bad country 422, no money holding",
              _r.status_code == 200 and _r2.status_code == 422
              and _r3.status_code == 200
              and _r3.json().get("money_holding") is False,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        # Contact: submit stamps country, admin queue projection.
        _r = c.post("/api/contact", headers=_h12eg, json={
            "subject": "استفسار", "message": "رسالة اختبار طويلة بما يكفي"})
        _cid12 = _r.json().get("id") if _r.status_code == 200 else None
        _r2 = c.get("/api/admin/contact-messages", headers=_h9admin)
        check("r12 contact submit + admin queue",
              bool(_cid12) and _r2.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}")
        if _cid12:
            _r = c.patch(f"/api/admin/contact-messages/{_cid12}",
                         headers=_h9admin, json={"status": "open"})
            check("r12 contact same-status idempotent",
                  _r.status_code == 200
                  and _r.json().get("changed") is False,
                  f"{_r.status_code} {_r.text[:80]}")
        _r = c.get("/api/admin/monitoring", headers=_h9admin)
        check("r12 monitoring latest ok/no-store-ish",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.post("/api/admin/digest/test", headers=_h9admin)
        _r2 = c.post("/api/admin/digest/test", headers=_h9admin)
        check("r12 digest test cooldown second 429",
              _r.status_code in (200, 429) and _r2.status_code == 429,
              f"{_r.status_code}/{_r2.status_code}")

        # --- C: public/internal ---
        _r12c = _reg9("r12cuser")
        _h12u = _hdr9(_r12c)
        _r = c.get("/api/ads?country_code=XX")
        check("r12 ads unsupported country 400",
              _r.status_code == 400, f"{_r.status_code}")
        _r = c.get("/api/ads")
        check("r12 ads default market, counters hidden",
              _r.status_code == 200 and "clicks" not in _r.text
              and "impressions" not in _r.text, f"{_r.status_code}")
        _r = c.post(f"/api/ads/nope{suffix}/click")
        check("r12 ad click nonexistent counted:false 200",
              _r.status_code == 200
              and _r.json().get("counted") is False,
              f"{_r.status_code} {_r.text[:80]}")
        _r = c.post(f"/api/ads/nope{suffix}/impression")
        check("r12 ad impression nonexistent counted:false",
              _r.status_code == 200
              and _r.json().get("counted") is False,
              f"{_r.status_code}")
        for _u12 in ("/api/discovery/listings?country_code=XX",
                     "/api/discovery/listings?lang=xx",
                     "/api/discovery/listings?category=nope12",
                     "/api/meta/categories?country_code=XX",
                     "/api/meta/catalog/cars?country_code=XX",
                     "/api/meta/lifecycle?country_code=XX"):
            _r = c.get(_u12)
            check(f"r12 {_u12.split('?')[0]} bad param 400",
                  _r.status_code == 400, f"{_r.status_code}")
        _r = c.get("/api/meta/theme")
        _r2 = c.get("/api/meta/countries")
        # POST90: meta/car-brands + phone-brands retired;
        # catalog/cars + catalog/phones are the successors.
        _r3 = c.get("/api/meta/catalog/cars")
        _r4 = c.get("/api/meta/catalog/phones")
        _r5 = c.get("/api/meta/client-contract")
        _r6 = c.get("/api/meta/feature-flags")
        _r7 = c.get("/api/meta/taxonomy-legacy-map")
        check("r12 meta family ok",
              all(x.status_code == 200
                  for x in (_r, _r2, _r3, _r4, _r5, _r6, _r7)),
              "/".join(str(x.status_code)
                       for x in (_r, _r2, _r3, _r4, _r5, _r6, _r7)))
        _r = c.get("/api/meta/car-models?brand=" + "x" * 81)
        check("r12 meta brand echo bounded 422",
              _r.status_code == 422, f"{_r.status_code}")
        for _u12 in ("/api/health", "/health", "/api/health/ready"):
            _r = c.get(_u12)
            check(f"r12 {_u12} no-store",
                  "no-store" in _r.headers.get("cache-control", ""),
                  f"{_r.status_code} {_r.headers.get('cache-control')}")
        _r = c.get("/api/debug/listings-raw", headers=_h9admin)
        check("r12 debug raw redacted + no-store",
              _r.status_code == 200
              and "no-store" in _r.headers.get("cache-control", "")
              and "password_hash" not in _r.text.replace(
                  '"password_hash": "[redacted]"', ""),
              f"{_r.status_code}")
        _r = c.get("/api/debug/db-check", headers=_h9admin)
        _r2 = c.get("/api/_metrics", headers=_h9admin)
        check("r12 db-check + metrics no-store",
              _r.status_code == 200 and _r2.status_code == 200
              and "no-store" in _r2.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.get("/api/agent/search?country_code=SA&q=كامري")
        check("r12 agent search ok isolation shape",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.post("/api/mcp", json={
            "jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        check("r12 mcp tools/list no-store",
              _r.status_code == 200
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}")
        _r = c.post("/api/mcp", json={
            "id": {"x": 1}, "method": "tools/list"})
        check("r12 mcp malformed rejected 400",
              _r.status_code == 400, f"{_r.status_code}")
        for _u12 in ("/.well-known/api-catalog",
                     "/.well-known/oauth-authorization-server",
                     "/agent/home.md", "/auth.md"):
            _r = c.get(_u12)
            check(f"r12 {_u12} ok no secret",
                  _r.status_code == 200 and "secret" not in _r.text.lower(),
                  f"{_r.status_code}")
        _r = c.get("/api/push/preferences", headers=_h12u)
        check("r12 push preferences private no-store",
              _r.status_code == 200
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}")
        _r = c.post("/api/push/test", headers=_h12u)
        _r2 = c.post("/api/push/test", headers=_h12u)
        check("r12 push test cooldown second 429",
              _r2.status_code == 429,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/push/unregister", headers=_h12u,
                    json={"expo_token": f"ExponentPushToken[nope{suffix}]"})
        check("r12 push unregister own-scope ok",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.get("/api/voice/ice-servers", headers=_h12u)
        check("r12 voice ICE private no-store, schemes only",
              _r.status_code == 200
              and "no-store" in _r.headers.get("cache-control", "")
              and "javascript:" not in _r.text, f"{_r.status_code}")
        _r = c.get("/api/voice/calls/bad%20id!/signals", headers=_h12u)
        check("r12 voice bad call_id 404",
              _r.status_code == 404, f"{_r.status_code}")
        _r = c.get("/api/voice/calls", headers=_h12u)
        check("r12 voice history ok private",
              _r.status_code == 200, f"{_r.status_code}")
        _r = c.post("/api/cron/monitoring",
                    headers={"X-Cron-Secret": b"wrong-s\xc3\xa9cret"})
        check("r12 cron monitoring non-ascii secret 403 not 500",
              _r.status_code == 403, f"{_r.status_code}")
        _r = c.post("/api/cron/daily-digest",
                    headers={"X-Cron-Secret": b"wrong-s\xc3\xa9cret"})
        check("r12 cron digest non-ascii secret 403 not 500",
              _r.status_code == 403, f"{_r.status_code}")
        _r = c.get("/api/seo/indexnow/key", headers=_h9admin)
        check("r12 indexnow key private no-store",
              _r.status_code in (200, 404)
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}")
        # Analytics ingest strips token query at storage.
        _r = c.post("/api/analytics/events", json={
            "event": "page_view", "visitor_id": f"v12{suffix}",
            "path": "/verify-email?token=SECRET12", "country_code": "SA"})
        async def _ana12():
            return await server.db.analytics_events.find_one(
                {"visitor_id": f"v12{suffix}"}, {"_id": 0, "path": 1})
        _ana = _run9(_ana12()) or {}
        check("r12 analytics path query stripped at ingest",
              _r.status_code == 200
              and "SECRET12" not in str(_ana.get("path")),
              f"{_r.status_code} {_ana}")

        # ============================================================
        # Round 13: OAuth browser binding, user/follow/search/
        # employers, admin listings/reports/notifications, geo/seo.
        # ============================================================
        _r13u = _reg9("r13user")
        _h13u = _hdr9(_r13u)
        _uid13 = _r13u.json()["user"]["id"]
        # A: unbound/legacy web state fails closed, row not consumed.
        async def _seed13():
            await server.db.google_oauth_states.insert_one(
                {"state": f"s13-{suffix}", "code_verifier": "v",
                 "expires_at": (_dt8.now(_tz8.utc)
                                + _td8(hours=1)).isoformat()})
        _run9(_seed13())
        c.cookies.clear()
        _r = c.get(f"/api/auth/google/callback?code=x&state=s13-{suffix}",
                   follow_redirects=False)
        async def _state13():
            return await server.db.google_oauth_states.find_one(
                {"state": f"s13-{suffix}"}, {"_id": 0, "state": 1})
        check("r13 oauth unbound state rejected, row kept",
              "access_token" not in _r.headers.get("location", "")
              and _run9(_state13()) is not None,
              f"{_r.status_code} {_r.headers.get('location','')[:80]}")
        # B: category follow lifecycle + isolation.
        _r = c.post("/api/follow/category/cars?country_code=SA",
                    headers=_h13u)
        _r2 = c.post("/api/follow/category/cars?country_code=EG",
                     headers=_h13u)
        check("r13 category follow ok, foreign cc 409",
              _r.status_code == 200 and _r2.status_code == 409,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.get("/api/following", headers=_h13u)
        check("r13 following lists category",
              _r.status_code == 200 and "cars" in _r.text,
              f"{_r.status_code}")
        _r = c.delete("/api/follow/category/cars"
                       "?country_code=SA", headers=_h13u)
        _r2 = c.delete("/api/follow/category/cars"
                        "?country_code=SA", headers=_h13u)
        check("r13 category unfollow idempotent",
              _r.status_code == 200 and _r2.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}")
        # B: search log isolation + history scope/delete.
        _q13 = f"s13q{suffix}"
        _r = c.post("/api/search/log", headers=_h13u,
                    json={"query": _q13, "country_code": "EG"})
        _r2 = c.get("/api/search/history?country_code=EG",
                    headers=_h13u)
        check("r13 foreign search log noop, history 409",
              _r.status_code == 200 and _r2.status_code == 409,
              f"{_r.status_code}/{_r2.status_code}")
        c.post("/api/search/log", headers=_h13u,
               json={"query": _q13, "country_code": "SA"})
        _r = c.get("/api/search/history", headers=_h13u)
        check("r13 own-market history contains query",
              _r.status_code == 200 and _q13 in _r.text,
              f"{_r.status_code}")
        _r = c.delete("/api/search/history", headers=_h13u,
                       json={"query": f"  {_q13} "})
        _r2 = c.delete("/api/search/history", headers=_h13u,
                        json={"query": "   "})
        check("r13 history delete padded ok, blank 422",
              _r.status_code == 200 and _r.json().get("deleted") == 1
              and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code} {_r.text[:80]}")
        # B: resume userinfo phishing refused, valid saved.
        _r = c.put("/api/users/me/resume", headers=_h13u, json={
            "resume_url": "https://trusted.example@evil.example/cv.pdf"})
        _r2 = c.put("/api/users/me/resume", headers=_h13u, json={
            "resume_url": "https://example.com/cv.pdf"})
        check("r13 resume userinfo 400, valid 200",
              _r.status_code == 400 and _r2.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}")
        # B: employer profile banned/foreign hidden.
        _r = c.get(f"/api/employers/{_uid13}?country_code=EG")
        check("r13 employer foreign cc 404", _r.status_code == 404,
              f"{_r.status_code}")
        # C: admin listings validation + delete unknown.
        for _u13 in ("/api/admin/listings?status=bogus",
                     "/api/admin/listings?country_code=XX",
                     "/api/admin/reports/center?country_code=XX",
                     "/api/admin/reports?country_code=XX"):
            _r = c.get(_u13, headers=_h9admin)
            check(f"r13 admin {_u13.split('?')[0]} bogus param 422",
                  _r.status_code == 422, f"{_r.status_code}")
        _r = c.delete("/api/admin/listings/no-such-id13",
                       headers=_h9admin)
        check("r13 admin delete unknown 404", _r.status_code == 404,
              f"{_r.status_code}")
        _r = c.get("/api/admin/listings/pending?country_code=EG",
                   headers=_h9admin)
        check("r13 admin pending EG no reserve/search_blob",
              _r.status_code == 200 and "reserve_price" not in _r.text
              and "search_blob" not in _r.text, f"{_r.status_code}")
        # C: broadcast blank + bad url refused.
        _r = c.post("/api/admin/notifications/broadcast",
                    headers=_h9admin,
                    json={"title": "  ", "body": "x", "target": "all"})
        _r2 = c.post("/api/admin/notifications/broadcast",
                     headers=_h9admin,
                     json={"title": "t", "body": "b", "target": "all",
                           "url": "/\\evil.example"})
        check("r13 broadcast blank/bad-url 422",
              _r.status_code == 422 and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        # C: geo/seo/static guards. POST90: legacy geo/search
        # retired (locations/children?q= is the successor, covered
        # by the locations checks) — it must answer 404, not data.
        _r = c.get("/api/geo/search?q=%20%20&country=EG")
        _r2 = c.get("/api/geo/search?q=Cairo&lang=xx")
        check("r13 geo/search retired 404",
              _r.status_code == 404 and _r2.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.get("/api/seo/listing/no-such-id13")
        check("r13 seo listing 404 no-store noindex",
              _r.status_code == 404
              and "no-store" in _r.headers.get("cache-control", "")
              and "noindex" in _r.headers.get("x-robots-tag", ""),
              f"{_r.status_code} {_r.headers.get('cache-control')}")
        _r = c.get("/api/static-pages/terms?lang=enx")
        _r2 = c.get("/api/static-pages/terms?lang=en-US")
        check("r13 static lang strict + cache",
              _r.status_code == 200 and _r.json().get("lang") == "ar"
              and _r2.json().get("lang") == "en"
              and "max-age=3600" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/admin/seo", headers=_h9admin,
                    json={"site_title": "  "})
        check("r13 admin seo blank title 422", _r.status_code == 422,
              f"{_r.status_code}")

        # ============================================================
        # Round 14-A: user delete families.
        # ============================================================
        # Auction with bids cannot be deleted by its seller.
        _auc14 = f"auc14{suffix}"
        async def _seed14():
            await server.db.listings.insert_one({
                "id": _auc14, "user_id": _uid13, "title": "مزاد",
                "listing_format": "auction", "country_code": "SA",
                "status": "active", "moderation": "approved",
                "images": [], "videos": []})
            await server.db.bids.insert_one({
                "id": f"bid14{suffix}", "listing_id": _auc14,
                "user_id": _uid9sa, "amount": 10})
        _run9(_seed14())
        _r = c.delete(f"/api/listings/{_auc14}",
                       headers=_h13u)
        check("r14 auction-with-bids delete 409",
              _r.status_code == 409, f"{_r.status_code} {_r.text[:80]}")
        async def _clean14():
            await server.db.listings.delete_one({"id": _auc14})
            await server.db.bids.delete_many({"listing_id": _auc14})
        _run9(_clean14())
        # Buy-request delete: foreign 404, own 200, repeat 404.
        _r = c.post("/api/buy-requests", headers=_h13u, json={
            "title": "أبحث عن سيارة", "category": "cars",
            "description": "وصف كافٍ لطلب الشراء", "country_code": "SA"})
        _br14 = (_r.json() or {}).get("id") if _r.status_code == 200 else None
        _r2 = c.delete(f"/api/buy-requests/{_br14}",
                        headers=_h9sa) if _br14 else _r
        _r3 = c.delete(f"/api/buy-requests/{_br14}",
                        headers=_h13u) if _br14 else _r
        _r4 = c.delete(f"/api/buy-requests/{_br14}",
                        headers=_h13u) if _br14 else _r
        check("r14 buy-request delete foreign/repeat 404",
              bool(_br14) and _r2.status_code == 404
              and _r3.status_code == 200 and _r4.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}/"
              f"{_r3.status_code}/{_r4.status_code}")
        # Favorite/alert/watch deletes idempotent + rate bucket header.
        _r = c.delete("/api/favorites/no-such14",
                       headers=_h13u)
        _r2 = c.delete("/api/price-alerts/no-such14",
                        headers=_h13u)
        check("r14 favorite/alert delete idempotent + rl header",
              _r.status_code == 200 and _r2.status_code == 200
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.status_code}/{_r2.status_code}")
        # Chat delete-for-everyone scrubs reply snapshot; repeat ok.
        _r = c.post("/api/chat/send", headers=_h13u, json={
            "receiver_id": _uid9sa, "text": f"سر14{suffix}"})
        _msg14 = (_r.json() or {}).get("id") if _r.status_code == 200 else None
        _r2 = c.post("/api/chat/send", headers=_h9sa, json={
            "receiver_id": _uid13, "text": "رد",
            "reply_to": {"id": _msg14}}) if _msg14 else _r
        _r3 = c.delete(f"/api/chat/messages/{_msg14}",
                        headers=_h13u) if _msg14 else _r
        _r4 = c.delete(f"/api/chat/messages/{_msg14}",
                        headers=_h13u) if _msg14 else _r
        async def _reply14():
            _m = await server.db.messages.find_one(
                {"reply_to.id": _msg14}, {"_id": 0, "reply_to": 1})
            return (_m or {}).get("reply_to") or {}
        _rep14 = _run9(_reply14()) if _msg14 else {}
        check("r14 chat delete scrubs reply, repeat idempotent",
              bool(_msg14) and _r3.status_code == 200
              and _r4.status_code == 200
              and _r4.json().get("already_deleted") is True
              and _rep14.get("text") is None,
              f"{_r.status_code}/{_r2.status_code}/"
              f"{_r3.status_code}/{_r4.status_code} {_rep14}")
        # Draft discard: own ok, repeat 404.
        _r = c.post("/api/users/me/listing-drafts", headers=_h13u,
                    json={"kind": "create",
                          "payload": {"title": "مسودة حذف"}})
        _dr14 = (_r.json() or {}).get("id") if _r.status_code == 200 else None
        _r2 = c.delete(f"/api/users/me/listing-drafts/{_dr14}",
            headers=_h9sa) if _dr14 else _r
        _r3 = c.delete(f"/api/users/me/listing-drafts/{_dr14}",
            headers=_h13u) if _dr14 else _r
        _r4 = c.delete(f"/api/users/me/listing-drafts/{_dr14}",
            headers=_h13u) if _dr14 else _r
        check("r14 draft discard foreign/repeat 404",
              bool(_dr14) and _r2.status_code == 404
              and _r3.status_code == 200 and _r4.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}/"
              f"{_r3.status_code}/{_r4.status_code} {_r.text[:80]}")

        # ============================================================
        # Round 14-B: geo bbox isolation + cache/validation.
        # ============================================================
        _r = c.get("/api/listings/map/nearby?country_code=SA&min_lat=24")
        _r2 = c.get("/api/listings/map/nearby?country_code=SA"
                    "&min_lat=25&max_lat=24&min_lng=44&max_lng=46")
        _r3 = c.get("/api/listings/map/nearby?country_code=JO")
        check("r14 map bbox half/swapped/unsupported 422",
              _r.status_code == 422 and _r2.status_code == 422
              and _r3.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        _r = c.get("/api/listings/map/nearby?country_code=SA"
                   "&min_lat=20&max_lat=32&min_lng=30&max_lng=48")
        _body = _r.json() if _r.status_code == 200 else []
        _pins = _body if isinstance(_body, list) else \
            (_body.get("pins") or _body.get("items") or [])
        check("r14 map border bbox SA-only + private cache",
              _r.status_code == 200
              and all(p.get("country_code") in (None, "SA")
                      for p in _pins if isinstance(p, dict))
              and "private" in _r.headers.get("cache-control", ""),
              f"{_r.status_code} {len(_pins)} "
              f"{_r.headers.get('cache-control')}")
        _r = c.get("/api/geo/detect-country")
        _r2 = c.get("/api/locations/detect-country")
        check("r14 detect-country private no-store",
              "no-store" in _r.headers.get("cache-control", "")
              and "no-store" in _r2.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code} "
              f"{_r.headers.get('cache-control')}/"
              f"{_r2.headers.get('cache-control')}")
        _r = c.get("/api/locations/locate?lat=33.31&lng=44.36&country=SA")
        _r2 = c.get("/api/locations/locate?lat=24.7&lng=46.7&country=JO")
        check("r14 locate cross-border 404, unsupported 422",
              _r.status_code == 404 and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.get("/api/geo/reverse?lat=0&lng=0")
        check("r14 reverse sea fails closed out_of_area",
              _r.status_code == 200
              and not (_r.json() or {}).get("city")
              and not (_r.json() or {}).get("district"),
              f"{_r.status_code} {_r.text[:80]}")

        # ============================================================
        # Round 15-A: MFA lockout/replay, X/push/prefs/cache/OAuth.
        # ============================================================
        _r15 = _reg9("r15user")
        _h15 = _hdr9(_r15)
        _uid15 = _r15.json()["user"]["id"]
        _r = c.get("/api/auth/mfa/status", headers=_h15)
        check("r15 mfa status ok private no-store",
              _r.status_code == 200 and _r.json().get("enabled") is False
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code} {_r.headers.get('cache-control')}")
        _r = c.get("/api/auth/sessions", headers=_h15)
        _sess15 = (_r.json() or {}).get("sessions") or []
        check("r15 sessions current marked + no-store",
              _r.status_code == 200 and len(_sess15) == 1
              and _sess15[0].get("current") is True
              and "refresh_jti" not in _r.text
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code} {_sess15}")
        _r = c.get("/api/auth/me", headers=_h15)
        _r2 = c.get("/api/auth/me/stats", headers=_h15)
        check("r15 auth me/stats private no-store",
              _r.status_code == 200 and _r2.status_code == 200
              and "no-store" in _r.headers.get("cache-control", "")
              and "no-store" in _r2.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code}")
        # Canonical prefs: both endpoints, same keys, cross-visible.
        _r = c.get("/api/push/preferences", headers=_h15)
        _r2 = c.get("/api/users/me/notifications/settings", headers=_h15)
        _canon15 = {"messages", "listing_status", "deals", "watchlist",
                    "broadcasts", "comments", "listing_questions",
                    "price_alerts", "category_alerts", "jobs"}
        check("r15 prefs canonical keys both endpoints + no-store",
              _r.status_code == 200 and _r2.status_code == 200
              and set(_r.json()) == _canon15 == set(_r2.json())
              and "no-store" in _r2.headers.get("cache-control", ""),
              f"{sorted(_r.json())} vs {sorted(_r2.json())}")
        _r = c.put("/api/users/me/notifications/settings", headers=_h15,
                   json={"jobs": False, "price_alerts": False})
        _r2 = c.get("/api/push/preferences", headers=_h15)
        check("r15 settings PUT visible in push prefs + rl bucket",
              _r.status_code == 200 and _r2.json().get("jobs") is False
              and _r2.json().get("price_alerts") is False
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.status_code} {_r2.text[:100]}")
        _r = c.put("/api/push/preferences", headers=_h15,
                   json={"category_alerts": False, "deals": False,
                         "jobs": True, "price_alerts": True})
        _r2 = c.get("/api/users/me/notifications/settings", headers=_h15)
        check("r15 push prefs PUT visible in settings",
              _r.status_code == 200
              and _r2.json().get("category_alerts") is False
              and _r2.json().get("deals") is False
              and _r2.json().get("jobs") is True,
              f"{_r.status_code} {_r2.text[:100]}")
        # Push register claim: owner ok, other account 409, rl header.
        _tok15 = f"ExponentPushToken[r15{suffix}token]"
        _r = c.post("/api/push/register", headers=_h15,
                    json={"expo_token": _tok15, "platform": "ios"})
        _r2 = c.post("/api/push/register", headers=_h13u,
                     json={"expo_token": _tok15, "platform": "android"})
        check("r15 push register claim + foreign 409 + rl bucket",
              _r.status_code == 200 and _r2.status_code == 409
              and "x-ratelimit-limit" in _r.headers
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/push/web/subscribe", headers=_h15, json={
            "endpoint": f"https://fcm.googleapis.com/fcm/send/r15{suffix}",
            "keys": {"p256dh": "p" * 20, "auth": "a" * 20}})
        _r2 = c.post("/api/push/web/unsubscribe", headers=_h15, json={
            "endpoint": f"https://fcm.googleapis.com/fcm/send/r15{suffix}",
            "keys": {"p256dh": "p" * 20, "auth": "a" * 20}})
        check("r15 web push subscribe/unsubscribe + rl bucket",
              _r.status_code == 200 and _r2.status_code == 200
              and _r2.json().get("deleted") is True
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.status_code}/{_r2.status_code} {_r2.text[:80]}")
        _r = c.post("/api/push/unregister", headers=_h15,
                    json={"expo_token": _tok15})
        check("r15 push unregister deleted",
              _r.status_code == 200 and _r.json().get("deleted") is True,
              f"{_r.status_code} {_r.text[:80]}")
        # OAuth starts: configured ids -> auth_url+state, no-store.
        _saved15 = (server.X_CLIENT_ID, server.SNAPCHAT_CLIENT_ID,
                    server.GOOGLE_CLIENT_ID, server.APPLE_CLIENT_ID,
                    server.X_CLIENT_SECRET, server.SNAPCHAT_CLIENT_SECRET,
                    server.GOOGLE_CLIENT_SECRET, server.GOOGLE_REDIRECT_URI,
                    server.APPLE_TEAM_ID, server.APPLE_KEY_ID,
                    server.APPLE_PRIVATE_KEY, server.APPLE_REDIRECT_URI)
        try:
            server.X_CLIENT_ID = server.SNAPCHAT_CLIENT_ID = "smoke15-cid"
            server.GOOGLE_CLIENT_ID = server.APPLE_CLIENT_ID = "smoke15-cid"
            server.X_CLIENT_SECRET = server.SNAPCHAT_CLIENT_SECRET = "s"
            server.GOOGLE_CLIENT_SECRET = "s"
            server.GOOGLE_REDIRECT_URI = (
                "https://backend.example/api/auth/google/callback")
            server.APPLE_TEAM_ID = server.APPLE_KEY_ID = "s"
            server.APPLE_PRIVATE_KEY = "pem"
            server.APPLE_REDIRECT_URI = (
                "https://backend.example/api/auth/apple/callback")
            _r = c.get("/api/auth/x/start")
            check("r15 x oauth start auth_url+state no-store",
                  _r.status_code == 200
                  and bool((_r.json() or {}).get("auth_url"))
                  and bool((_r.json() or {}).get("state"))
                  and "no-store" in _r.headers.get("cache-control", ""),
                  f"{_r.status_code} {_r.text[:80]}")
            c.cookies.clear()
            _r = c.get("/api/auth/snapchat/start")
            check("r15 snapchat oauth start auth_url+state no-store",
                  _r.status_code == 200
                  and bool((_r.json() or {}).get("auth_url"))
                  and bool((_r.json() or {}).get("state"))
                  and "no-store" in _r.headers.get("cache-control", ""),
                  f"{_r.status_code} {_r.text[:80]}")
            c.cookies.clear()
            _r = c.get("/api/auth/google/start")
            check("r15 google oauth start auth_url+state no-store",
                  _r.status_code == 200
                  and bool((_r.json() or {}).get("auth_url"))
                  and bool((_r.json() or {}).get("state"))
                  and "no-store" in _r.headers.get("cache-control", ""),
                  f"{_r.status_code} {_r.text[:80]}")
            c.cookies.clear()
            _r = c.get("/api/auth/apple/start")
            check("r15 apple oauth start auth_url+state no-store",
                  _r.status_code == 200
                  and bool((_r.json() or {}).get("auth_url"))
                  and bool((_r.json() or {}).get("state"))
                  and "no-store" in _r.headers.get("cache-control", ""),
                  f"{_r.status_code} {_r.text[:80]}")
            c.cookies.clear()
        finally:
            (server.X_CLIENT_ID, server.SNAPCHAT_CLIENT_ID,
             server.GOOGLE_CLIENT_ID, server.APPLE_CLIENT_ID,
             server.X_CLIENT_SECRET, server.SNAPCHAT_CLIENT_SECRET,
             server.GOOGLE_CLIENT_SECRET, server.GOOGLE_REDIRECT_URI,
             server.APPLE_TEAM_ID, server.APPLE_KEY_ID,
             server.APPLE_PRIVATE_KEY, server.APPLE_REDIRECT_URI) = _saved15
        _r = c.get("/api/auth/providers")
        check("r15 auth providers no-store",
              _r.status_code == 200
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}")
        # MFA enroll -> enrollment code cannot replay as login code;
        # recovery code logs in once.
        import time as _time15
        _r = c.post("/api/auth/mfa/enroll", headers=_h15)
        _secret15 = (_r.json() or {}).get("secret") or ""
        _code15 = server._totp_code(_secret15, int(_time15.time() // 30)) \
            if _secret15 else ""
        _r2 = c.post("/api/auth/mfa/enroll/verify", headers=_h15,
                     json={"code": _code15})
        _rec15 = ((_r2.json() or {}).get("recovery_codes") or [None])[0]
        _r3 = c.get("/api/auth/mfa/status", headers=_h15)
        check("r15 mfa enroll verify + status enabled",
              _r.status_code == 200 and _r2.status_code == 200
              and bool(_rec15) and _r3.json().get("enabled") is True
              and _r3.json().get("recovery_codes_remaining") == 8,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        _r = c.post("/api/auth/login", json={
            "email": f"smoke9_r15user_{suffix}@example.com",
            "password": "StrongPass@123"})
        _chal15 = (_r.json() or {}).get("challenge_id")
        c.cookies.clear()
        _r2 = c.post("/api/auth/mfa/login/verify", json={
            "challenge_id": _chal15, "code": _code15}) if _chal15 else _r
        check("r15 mfa enrollment code replay rejected",
              bool(_chal15) and _r2.status_code == 401,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/auth/login", json={
            "email": f"smoke9_r15user_{suffix}@example.com",
            "password": "StrongPass@123"})
        _chal15 = (_r.json() or {}).get("challenge_id")
        c.cookies.clear()
        _r2 = c.post("/api/auth/mfa/login/verify", json={
            "challenge_id": _chal15, "code": _rec15}) if _chal15 else _r
        check("r15 mfa recovery login ok, remaining 7",
              _r2.status_code == 200
              and _r2.json().get("recovery_codes_remaining") == 7,
              f"{_r.status_code}/{_r2.status_code} {_r2.text[:80]}")
        c.cookies.clear()

        # ============================================================
        # Round 15-B: price stats, click/view, location-share,
        # detail scrub, notifications, masked, discovery, mine/
        # support, resume/confirm, buy-requests, jobs, watches/
        # follow, cars, AI image.
        # ============================================================
        _r15b = _reg9("r15b")
        _h15b = _hdr9(_r15b)
        _uid15b = _r15b.json()["user"]["id"]
        _r15c = _reg9("r15c")
        _h15c = _hdr9(_r15c)
        _uid15c = _r15c.json()["user"]["id"]
        c.cookies.clear()
        _lid15 = f"smoke15b-{suffix}"
        async def _seed15b():
            from datetime import datetime as _dt15, timezone as _tz15, timedelta as _td15
            await server.db.listings.insert_one({
                "id": _lid15, "slug": _lid15, "title": "كامري للفحص",
                "description": "وصف كافٍ", "category": "cars",
                "subcategory": "cars_used", "price": 50000,
                "currency": "ر.س", "currency_code": "SAR",
                "city": "الرياض", "country_code": "SA",
                "status": "active", "moderation": "approved",
                "images": ["https://img.example/1.jpg"],
                "custom_fields": {"brand": "Toyota",
                                  "mobile": "0511111111"},
                "ai_moderation_score": 0.9,
                "ai_moderation_reason": "secret15",
                "created_at": "2026-12-01T00:00:00+00:00",
                "expires_at": (_dt15.now(_tz15.utc)
                               + _td15(days=30)).isoformat(),
                "views": 5, "clicks": 0, "user_id": _uid15b,
                "show_phone": True, "contact_phone": "0500000000"})
            await server.db.notifications.insert_many([
                {"id": f"n15-{suffix}-a", "user_id": _uid15b,
                 "country_code": "SA", "read": False,
                 "ts": "2026-12-01", "title": "أ", "body": "ب"},
                {"id": f"n15-{suffix}-legacy", "user_id": _uid15b,
                 "ts": "2026-12-01", "title": "قديم", "body": "ب"},
                {"id": f"n15-{suffix}-eg", "user_id": _uid15b,
                 "country_code": "EG", "read": False,
                 "ts": "2026-12-01", "title": "مصر", "body": "ب"}])
        asyncio.run(_seed15b())
        # Price stats: unknown category 422 + RL bucket header.
        _r = c.post("/api/listings/suggest-price",
                    json={"category": "nope15", "country_code": "SA"})
        _r2 = c.post("/api/listings/suggest-price",
                     json={"category": "cars", "country_code": "SA"})
        check("r15b price stats category 422 + rl + currency",
              _r.status_code == 422 and _r2.status_code == 200
              and _r2.json().get("currency_code") == "SAR"
              and "x-ratelimit-limit" in _r2.headers,
              f"{_r.status_code}/{_r2.status_code} {_r2.text[:100]}")
        # Click dedupe + bot.
        _r = c.post(f"/api/listings/{_lid15}/click",
                    params={"country_code": "SA"})
        _r2 = c.post(f"/api/listings/{_lid15}/click",
                     params={"country_code": "SA"})
        _r3 = c.post(f"/api/listings/{_lid15}/click",
                     params={"country_code": "SA"},
                     headers={"User-Agent": "Googlebot/2.1"})
        check("r15b click dedupe + bot + rl",
              _r.json().get("tracked") is True
              and _r2.json().get("tracked") is False
              and _r3.json().get("tracked") is False
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.text[:60]} {_r2.text[:60]}")
        # Detail scrub + view dedupe.
        _r = c.get(f"/api/listings/{_lid15}",
                   params={"country_code": "SA"})
        _r2 = c.get(f"/api/listings/by-slug/{_lid15}",
                    params={"country_code": "SA"})
        check("r15b detail/by-slug scrub ai_moderation + custom contact",
              _r.status_code == 200 and _r2.status_code == 200
              and "ai_moderation" not in _r.text
              and "secret15" not in _r.text
              and "0511111111" not in _r.text
              and "0511111111" not in _r2.text,
              f"{_r.status_code}/{_r2.status_code}")
        # Discovery empty q + composite cursor.
        _r = c.get("/api/discovery/listings",
                   params={"country_code": "SA", "q": "!!!"})
        _r2 = c.get("/api/discovery/listings",
                    params={"country_code": "SA", "limit": 1})
        _cur15 = (_r2.json() or {}).get("next_cursor")
        _r3 = c.get("/api/discovery/listings",
                    params={"country_code": "SA", "limit": 1,
                            "cursor": _cur15}) if _cur15 else _r2
        check("r15b discovery empty q 400 + composite cursor pages",
              _r.status_code == 400 and _r2.status_code == 200
              and _r3.status_code == 200
              and (not _cur15 or _r2.json()["items"][0]["id"]
                   != _r3.json()["items"][0]["id"]),
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        # Notifications read-all legacy + country + matched.
        _r = c.get("/api/notifications/unread-count", headers=_h15b)
        _before15 = (_r.json() or {}).get("count")
        _r = c.post("/api/notifications/read-all", headers=_h15b)
        _r2 = c.get("/api/notifications/unread-count", headers=_h15b)
        check("r15b notifications read-all legacy/country/matched",
              _before15 == 2 and _r.json().get("matched") == 2
              and _r2.json().get("count") == 0,
              f"before={_before15} {_r.text[:80]} {_r2.text[:40]}")
        c.cookies.clear()
        # Masked-call gates: own 400, other reaches honest 503.
        _r = c.post(f"/api/listings/{_lid15}/masked-call", headers=_h15b)
        _r2 = c.post(f"/api/listings/{_lid15}/masked-call", headers=_h15c)
        check("r15b masked-call own 400, other 503 + rl",
              _r.status_code == 400 and _r2.status_code == 503
              and "x-ratelimit-limit" in _r2.headers,
              f"{_r.status_code}/{_r2.status_code}")
        c.cookies.clear()
        # Mine country + pagination; support country.
        _r = c.get("/api/listings/me/mine", headers=_h15b,
                   params={"limit": 1, "offset": 0})
        _r2 = c.get("/api/listings/me/mine", headers=_h15b,
                    params={"country_code": "EG"})
        check("r15b mine paginated SA, EG 409",
              _r.status_code == 200 and len(_r.json()) == 1
              and _r2.status_code == 409,
              f"{_r.status_code}/{_r2.status_code}")
        _r = c.post("/api/support/tickets", headers=_h15b, json={
            "subject": "مشكلة فحص", "message": "رسالة دعم للفحص"})
        _r2 = c.get("/api/support/tickets", headers=_h15b,
                    params={"limit": 1, "offset": 0})
        check("r15b support create + paginated list",
              _r.status_code == 200 and _r2.status_code == 200
              and len(_r2.json()) == 1
              and _r2.json()[0].get("country_code") == "SA",
              f"{_r.status_code}/{_r2.status_code}")
        c.cookies.clear()
        # Resume/confirm conditional gates.
        _r = c.post(f"/api/listings/{_lid15}/pause", headers=_h15b)
        _r2 = c.post(f"/api/listings/{_lid15}/resume", headers=_h15b)
        _r3 = c.post(f"/api/listings/{_lid15}/confirm-availability",
                     headers=_h15b)
        check("r15b pause/resume/confirm ok",
              _r.status_code == 200 and _r2.json().get("status") == "active"
              and _r3.json().get("ok") is True,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        c.cookies.clear()
        # Buy request category/expiry/respond duplicate.
        _r = c.post("/api/buy-requests", headers=_h15b, json={
            "title": "أبحث عن كامري", "category": "nope15",
            "country_code": "SA"})
        _r2 = c.post("/api/buy-requests", headers=_h15b, json={
            "title": "أبحث عن كامري", "category": "cars",
            "country_code": "SA"})
        _brid15 = (_r2.json() or {}).get("id")
        _r3 = c.post(f"/api/buy-requests/{_brid15}/respond",
                     headers=_h15c, json={"message": "عندي واحدة"})
        _r4 = c.post(f"/api/buy-requests/{_brid15}/respond",
                     headers=_h15c, json={"message": "مرة أخرى"})
        _r5 = c.get("/api/buy-requests/mine", headers=_h15b,
                    params={"limit": 1, "offset": 0})
        check("r15b buy-request category/respond dup/mine page",
              _r.status_code == 422 and _r2.status_code == 200
              and _r3.status_code == 200 and _r4.status_code == 409
              and len(_r5.json()) == 1,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}")
        c.cookies.clear()
        # Location share Date TTL + convo + PATCH sync.
        _r = c.post("/api/chat/location-share", headers=_h15b, json={
            "receiver_id": _uid15c, "lat": 24.7, "lng": 46.7,
            "duration_minutes": 15})
        _share15 = (_r.json() or {}).get("id")
        _r2 = c.patch(f"/api/chat/location-share/{_share15}",
                      headers=_h15b, json={"lat": 25.0, "lng": 47.0})
        async def _loc15():
            from datetime import datetime as _dt15
            doc = await server.db.location_shares.find_one(
                {"id": _share15})
            convo = await server.db.conversations.find_one(
                {"id": "_".join(sorted([_uid15b, _uid15c]))})
            msg = await server.db.messages.find_one(
                {"location.live_share_id": _share15})
            return doc, convo, msg, _dt15
        _doc15, _convo15, _msg15, _dt15 = asyncio.run(_loc15())
        check("r15b location-share Date TTL + convo + PATCH sync + rl",
              _r.status_code == 200 and _r2.status_code == 200
              and isinstance(_doc15.get("expires_at"), _dt15)
              and bool(_convo15)
              and (_msg15 or {}).get("location", {}).get("lat") == 25.0
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.status_code}/{_r2.status_code} "
              f"{type(_doc15.get('expires_at'))}")
        c.cookies.clear()
        # Watches bounds + follow idempotent.
        _r = c.post("/api/watches", headers=_h15c, json={
            "listing_id": _lid15, "target_price": -5})
        _r2 = c.post(f"/api/sellers/{_uid15b}/follow", headers=_h15c,
                     params={"following": "true"})
        _r3 = c.post(f"/api/sellers/{_uid15b}/follow", headers=_h15c,
                     params={"following": "true"})
        _r4 = c.delete(f"/api/sellers/{_uid15b}/follow", headers=_h15c)
        check("r15b watch bound 422 + follow idempotent",
              _r.status_code == 422
              and _r2.json().get("following") is True
              and _r3.json().get("following") is True
              and _r4.json().get("following") is False,
              f"{_r.status_code}/{_r2.text[:40]}/{_r3.text[:40]}")
        c.cookies.clear()
        # Cars URL scheme.
        _r = c.post("/api/users/me/cars", headers=_h15b, json={
            "country_code": "SA",
            "payload": {"brand": "Toyota", "model": "Camry",
                        "year": 2020,
                        "photo_url": "javascript:alert(1)"}})
        check("r15b car javascript photo_url 422",
              _r.status_code == 422, f"{_r.status_code} {_r.text[:80]}")
        c.cookies.clear()
        # AI image validation (junk never reaches provider).
        _r = c.post("/api/ai/image-search", headers=_h15b, json={
            "image_base64": "data:text/html;base64," + "A" * 200})
        check("r15b ai image non-image 400",
              _r.status_code == 400, f"{_r.status_code} {_r.text[:80]}")
        c.cookies.clear()
        # Jobs PATCH country gate.
        async def _job15():
            await server.db.job_applications.insert_one({
                "id": f"app15-{suffix}", "listing_id": "job15",
                "applicant_id": _uid15c, "owner_id": _uid15b,
                "country_code": "EG", "status": "submitted",
                "status_history": [],
                "resume_url": "javascript:alert(1)"})
        asyncio.run(_job15())
        _r = c.patch(f"/api/job-applications/app15-{suffix}",
                     headers=_h15b, params={"status": "viewed"})
        check("r15b jobs PATCH cross-country 404",
              _r.status_code == 404, f"{_r.status_code} {_r.text[:80]}")
        c.cookies.clear()

        # ============================================================
        # Round 15-C: media/data-integrity/controls/ads/locations/
        # schedule/sitemap/robots/digest/admin-delete/banned/
        # reports/reject/geo/answer/market/health/OG/well-known/
        # assistant/meta-countries/monitoring.
        # ============================================================
        _ha15 = _h9admin
        # Media log pagination + scan type + delete confirm/recheck.
        _r = c.get("/api/admin/media-cleanup/log", headers=_ha15,
                   params={"limit": 2, "offset": 0})
        _r2 = c.post("/api/admin/media-cleanup/scan", headers=_ha15,
                     params={"resource_type": "bogus"})
        check("r15c media log paginated + scan type 422",
              _r.status_code == 200 and "total" in _r.json()
              and "has_more" in _r.json() and _r2.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}")
        async def _seed15c_media():
            await server.db.user_cars.insert_one({
                "id": f"car15c-{suffix}", "user_id": _uid15b,
                "photo_url": "https://res.cloudinary.com/demo/image/"
                             f"upload/v1/listings/keep15c{suffix}.jpg"})
        asyncio.run(_seed15c_media())
        _orig_destroy15 = server.cloudinary.uploader.destroy
        server.cloudinary.uploader.destroy = (
            lambda pid, **kw: {"result": "ok"})
        try:
            _pid15 = f"listings/keep15c{suffix}"
            _r = c.post("/api/admin/media-cleanup/delete",
                        headers=_ha15, json={"items": [
                            {"public_id": _pid15,
                             "resource_type": "image"}]})
            _r2 = c.post("/api/admin/media-cleanup/delete",
                         headers=_ha15, json={
                             "confirm": "DELETE_MEDIA", "items": [
                                 {"public_id": _pid15,
                                  "resource_type": "image"}]})
            check("r15c media delete confirm + user_cars recheck",
                  _r.status_code == 400 and _r2.status_code == 200
                  and _r2.json().get("deleted") == 0
                  and _r2.json()["details"][0]["status"] == "in_use",
                  f"{_r.status_code}/{_r2.status_code} {_r2.text[:80]}")
        finally:
            server.cloudinary.uploader.destroy = _orig_destroy15
        c.cookies.clear()
        # Data-integrity body validation + dry-run.
        _r = c.get("/api/admin/data-integrity", headers=_ha15,
                   params={"limit": 10})
        _r2 = c.post("/api/admin/data-integrity/repair", headers=_ha15,
                     json={"apply": "false"})
        _r3 = c.post("/api/admin/data-integrity/repair", headers=_ha15,
                     json={})
        _r4 = c.post("/api/admin/data-integrity/rollback",
                     headers=_ha15, json={"batch_id": 42})
        check("r15c data-integrity get/dry-run/body 422",
              _r.status_code == 200 and _r2.status_code == 422
              and _r3.status_code == 200
              and _r3.json().get("dry_run") is True
              and _r4.status_code == 422,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}")
        c.cookies.clear()
        # Site-controls schema + meta/countries disabled.
        _r = c.put("/api/admin/controls/countries", headers=_ha15,
                   json={"value": {"disabled": ["QA"]}})
        _r2 = c.get("/api/meta/countries")
        _codes15 = [x.get("code") for x in _r2.json()] \
            if _r2.status_code == 200 else []
        _r3 = c.put("/api/admin/controls/banner", headers=_ha15,
                    json={"value": {"enabled": True, "level": "critical"}})
        _r4 = c.get("/api/admin/controls/countries", headers=_ha15)
        c.put("/api/admin/controls/countries", headers=_ha15,
              json={"value": {"disabled": []}})
        check("r15c controls schema + meta countries disabled",
              _r.status_code == 200 and "QA" not in _codes15
              and "SA" in _codes15 and _r3.status_code == 422
              and _r4.json().get("value", {}).get("disabled") == ["QA"],
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code} "
              f"{_codes15}")
        c.cookies.clear()
        # Ad PUT partial merge.
        _r = c.post("/api/admin/ads", headers=_ha15, json={
            "title": "Ad15c", "image_url": "https://x.example/a.png",
            "link_url": "/listing/1", "placement": "home",
            "active": False, "country_code": "SA"})
        _aid15 = (_r.json() or {}).get("id")
        _r2 = c.put(f"/api/admin/ads/{_aid15}", headers=_ha15,
                    json={"active": True})
        _r3 = c.get("/api/admin/ads", headers=_ha15)
        _ad15 = next((a for a in _r3.json() if a.get("id") == _aid15), {})
        _r4 = c.delete(f"/api/admin/ads/{_aid15}", headers=_ha15)
        check("r15c ad PUT partial merge preserves creative",
              _r.status_code == 200 and _r2.status_code == 200
              and _ad15.get("active") is True
              and _ad15.get("image_url") == "https://x.example/a.png"
              and _r4.status_code == 200,
              f"{_r.status_code}/{_r2.status_code} {_ad15}")
        c.cookies.clear()
        # Locations get/path country scope + inactive/unsupported.
        _r = c.get("/api/locations/children", params={"country": "SA"})
        _kids15 = _r.json() if _r.status_code == 200 else []
        _loc15 = (_kids15[0].get("id") or _kids15[0].get("_id")) \
            if _kids15 else None
        _r2 = c.get(f"/api/locations/get/{_loc15}",
                    params={"country": "SA"}) if _loc15 else _r
        _r3 = c.get(f"/api/locations/get/{_loc15}",
                    params={"country": "EG"}) if _loc15 else _r
        _r4 = c.get(f"/api/locations/path/{_loc15}",
                    params={"country": "SA"}) if _loc15 else _r
        _r5 = c.get(f"/api/locations/get/{_loc15}",
                    params={"country": "US"}) if _loc15 else _r
        check("r15c locations get/path scope + unsupported 422",
              bool(_loc15) and _r2.status_code == 200
              and _r3.status_code == 404 and _r4.status_code == 200
              and _r5.status_code == 422,
              f"{_loc15} {_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}/{_r5.status_code}")
        # Scheduled broadcast idempotency + cancel semantics.
        from datetime import datetime as _dt15c, timezone as _tz15c, \
            timedelta as _td15c
        _sched15 = {
            "title": "تنبيه فحص", "body": "نص فحص مجدول",
            "send_at": (_dt15c.now(_tz15c.utc)
                        + _td15c(hours=3)).isoformat(),
            "target": "all", "idempotency_key": f"r15c-{suffix}"}
        _r = c.post("/api/admin/notifications/schedule",
                    headers=_ha15, json=_sched15)
        _sid15 = (_r.json() or {}).get("id")
        _r2 = c.post("/api/admin/notifications/schedule",
                     headers=_ha15, json=_sched15)
        _r3 = c.get("/api/admin/notifications/schedule",
                    headers=_ha15, params={"status": "pending"})
        _r4 = c.delete(f"/api/admin/notifications/schedule/{_sid15}",
                       headers=_ha15)
        _r5 = c.delete(f"/api/admin/notifications/schedule/{_sid15}",
                       headers=_ha15)
        check("r15c schedule idempotent + cancel 409 repeat",
              _r.status_code == 200 and _r2.json().get("id") == _sid15
              and _r2.json().get("duplicate") is True
              and _r3.status_code == 200 and _r4.status_code == 200
              and _r5.status_code == 409,
              f"{_r.status_code}/{_r2.status_code}/{_r4.status_code}/"
              f"{_r5.status_code}")
        c.cookies.clear()
        # Sitemap + robots fallback on malformed stored value.
        _r = c.get("/sitemap.xml")
        _r2 = c.get("/sitemaps/static.xml")
        _r3 = c.get("/sitemaps/listings/1.xml")
        async def _seo15c(malformed):
            if malformed:
                await server.db.settings.update_one(
                    {"_key": "seo"}, {"$set": {"value": "junk"}},
                    upsert=True)
            else:
                await server.db.settings.delete_one({"_key": "seo"})
        asyncio.run(_seo15c(True))
        _r4 = c.get("/robots.txt")
        asyncio.run(_seo15c(False))
        check("r15c sitemap docs + robots malformed fallback",
              _r.status_code == 200 and "<sitemapindex" in _r.text
              and _r2.status_code == 200 and _r3.status_code == 200
              and _r4.status_code == 200
              and "Disallow: /admin" in _r4.text,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}")
        # Digest test endpoint (no provider configured -> sent False).
        _r = c.post("/api/admin/digest/test", headers=_ha15)
        check("r15c digest test honest sent flag",
              _r.status_code in (200, 429)
              and (_r.status_code == 429
                   or isinstance(_r.json().get("sent"), bool)),
              f"{_r.status_code} {_r.text[:80]}")
        c.cookies.clear()
        # Admin delete malformed + reject conditional + bulk dry-run.
        async def _seed15c_admin():
            await server.db.listings.insert_many([
                {"id": f"del15c-{suffix}", "slug": f"del15c-{suffix}",
                 "title": "حذف", "category": "cars",
                 "country_code": "SA", "status": "active",
                 "moderation": "approved",
                 "images": "https://img.example/x.jpg",
                 "custom_fields": "junk", "user_id": _uid15b,
                 "created_at": "2026-12-01T00:00:00+00:00"},
                {"id": f"rej15c-{suffix}", "slug": f"rej15c-{suffix}",
                 "title": "رفض", "category": "cars",
                 "country_code": "SA", "status": "sold",
                 "moderation": "pending", "images": [],
                 "user_id": _uid15b,
                 "created_at": "2026-12-01T00:00:00+00:00"}])
        asyncio.run(_seed15c_admin())
        _r = c.delete(f"/api/admin/listings/del15c-{suffix}",
                      headers=_ha15)
        _r2 = c.post(f"/api/admin/listings/rej15c-{suffix}/reject",
                     headers=_ha15)
        _r3 = c.post("/api/admin/listings/bulk-delete", headers=_ha15,
                     json={"ids": [f"rej15c-{suffix}"]})
        check("r15c admin delete malformed + reject sold 409 + bulk dry",
              _r.status_code == 200 and _r.json().get("deleted") == 1
              and _r2.status_code == 409
              and _r3.json().get("dry_run") is True,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        c.cookies.clear()
        # Banned-words slash delete + normalized duplicate.
        _bw15 = f"bad/word{suffix}"
        _r = c.post("/api/admin/banned-words", headers=_ha15,
                    json={"word": _bw15})
        _r2 = c.delete("/api/admin/banned-words",
                        headers=_ha15, json={"word": _bw15})
        _r3 = c.get("/api/admin/banned-words", headers=_ha15)
        check("r15c banned slash add/delete-by-body + list",
              _r.status_code == 200 and _r2.status_code == 200
              and _r2.json().get("removed") == 1
              and _r3.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        c.cookies.clear()
        # Reports sample labels.
        _r = c.get("/api/admin/reports/search", headers=_ha15,
                   params={"country_code": "SA"})
        _r2 = c.get("/api/admin/reports/listing-quality",
                    headers=_ha15, params={"country_code": "SA"})
        _r3 = c.get("/api/admin/reports/keyword-evidence",
                    headers=_ha15, params={"country_code": "SA"})
        _r4 = c.get("/api/admin/reports", headers=_ha15,
                    params={"status": "open", "limit": 5})
        check("r15c reports sample labels",
              _r.status_code == 200
              and _r.json().get("zero_terms_scope")
              == "top_500_by_count_sample"
              and _r2.json().get("avg_images_scope")
              == "newest_1000_sample"
              and _r3.json().get("distinct_terms_scope")
              == "returned_page" and _r4.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}")
        c.cookies.clear()
        # POST90: legacy geo/cities + geo/districts retired
        # (locations/children cascade is the successor, covered
        # above) — both must answer 404 for any country.
        _r = c.get("/api/geo/cities", params={"country": "US"})
        _r2 = c.get("/api/geo/districts",
                    params={"city": "Riyadh", "country": "US"})
        check("r15c geo cities/districts retired 404",
              _r.status_code == 404 and _r2.status_code == 404,
              f"{_r.status_code}/{_r2.status_code}")
        # Answer/market cc mismatch (real SA city from meta).
        _r = c.get("/api/meta/countries")
        _sa15 = next((x for x in _r.json() if x.get("code") == "SA"),
                     {}) if _r.status_code == 200 else {}
        _city15 = ((_sa15.get("cities") or [{}])[0].get("id"))
        _r2 = c.get("/api/seo/answer", params={
            "kind": "cheapest", "city_id": _city15, "category": "cars",
            "country_code": "EG"}) if _city15 else _r
        _r3 = c.get("/api/seo/market-report", params={
            "type": "city-category", "city_id": _city15,
            "category": "cars", "country_code": "EG"}) \
            if _city15 else _r
        _r4 = c.get(f"/answer/cheapest/{_city15}/cars",
                    params={"country_code": "EG"}) if _city15 else _r
        _r5 = c.get(f"/market/city/{_city15}/cars",
                    params={"country_code": "EG"}) if _city15 else _r
        check("r15c answer/market cc mismatch 404",
              bool(_city15) and _r2.status_code == 404
              and _r3.status_code == 404 and _r4.status_code == 404
              and _r5.status_code == 404,
              f"{_city15} {_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}/{_r5.status_code}")
        # Health/readiness + OG malformed.
        _r = c.get("/api/health")
        _r2 = c.get("/api/health/ready")
        async def _seed15c_og():
            await server.db.listings.insert_one({
                "id": f"og15c-{suffix}", "slug": f"og15c-{suffix}",
                "title": {"x": 1}, "description": ["a"],
                "category": "cars", "country_code": "SA",
                "city": {"y": 2}, "status": "active",
                "moderation": "approved",
                "images": "https://img.example/one.jpg",
                "custom_fields": "junk", "price": 1000,
                "currency_code": "SAR", "user_id": _uid15b,
                "created_at": "2026-12-01T00:00:00+00:00",
                "expires_at": (_dt15c.now(_tz15c.utc)
                               + _td15c(days=30)).isoformat()})
        asyncio.run(_seed15c_og())
        _r3 = c.get(f"/api/og/listing/og15c-{suffix}")
        check("r15c health/ready + OG malformed shapes",
              _r.status_code == 200 and _r2.status_code in (200, 503)
              and "no-store" in _r2.headers.get("cache-control", "")
              and _r3.status_code == 200
              and "{'x'" not in _r3.text and "one.jpg" in _r3.text,
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}")
        # Well-known honest metadata.
        _r = c.get("/.well-known/did.json")
        _r2 = c.get("/.well-known/openid-configuration")
        _r3 = c.get("/.well-known/mcp/server-card.json")
        _r4 = c.get("/.well-known/oauth-authorization-server")
        check("r15c well-known did/openid-404/mcp-card/oauth",
              _r.status_code == 200
              and str(_r.json().get("id", "")).startswith("did:web:")
              and _r2.status_code == 404
              and _r3.json().get("protocolVersion") == "2025-06-18"
              and bool(_r3.json().get("tools"))
              and _r4.json().get("grant_types_supported") == [],
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code}/"
              f"{_r4.status_code}")
        # Assistant history order + ownership scope.
        async def _seed15c_ai():
            _ts = _dt15c.now(_tz15c.utc).isoformat()
            await server.db.ai_chats.insert_many([
                {"id": f"ai2-{suffix}", "session_id": f"s15c-{suffix}",
                 "user_id": _uid15b, "role": "assistant",
                 "text": "reply15c", "created_at": _ts, "seq": 2},
                {"id": f"ai1-{suffix}", "session_id": f"s15c-{suffix}",
                 "user_id": _uid15b, "role": "user",
                 "text": "hi15c", "created_at": _ts, "seq": 1},
                {"id": f"ai3-{suffix}", "session_id": f"s15c-{suffix}",
                 "user_id": "someone-else", "role": "user",
                 "text": "secret15c", "created_at": _ts, "seq": 3}])
        asyncio.run(_seed15c_ai())
        _r = c.get("/api/ai/assistant/history", headers=_h15b,
                   params={"session_id": f"s15c-{suffix}"})
        _texts15 = [m.get("text") for m in _r.json()] \
            if _r.status_code == 200 else []
        _r2 = c.delete("/api/ai/assistant/history", headers=_h15b,
                       params={"session_id": f"s15c-{suffix}"})
        check("r15c assistant history order + owner scope delete",
              _texts15 == ["hi15c", "reply15c"]
              and _r2.json().get("deleted") == 2,
              f"{_r.status_code} {_texts15} {_r2.text[:60]}")
        c.cookies.clear()
        # Monitoring cron lock: held lock -> 409, no stacked run.
        async def _lock15c():
            await server._MONITORING_RUN_LOCK.acquire()
        asyncio.run(_lock15c())
        try:
            _r = c.post("/api/cron/monitoring", headers={
                "X-Cron-Secret": os.environ["CRON_SECRET"]})
        finally:
            server._MONITORING_RUN_LOCK.release()
        check("r15c monitoring cron lock 409 while running",
              _r.status_code == 409
              and _r.json().get("status") == "already_running",
              f"{_r.status_code} {_r.text[:80]}")
        c.cookies.clear()

        # ============================================================
        # Round 16-A: Apple native/JWKS, OAuth channel+binder+error
        # routing, placeholder emails, token-response cache, MFA/
        # session push hygiene, digest lease/markers/eligibility,
        # start full-config, VAPID/push/session/root edges.
        # ============================================================
        _r16 = _reg9("r16user")
        _h16 = _hdr9(_r16)
        _uid16 = _r16.json()["user"]["id"]
        c.cookies.clear()
        _r = c.get("/api/")
        check("r16 root /api/ no-store + rl bucket",
              _r.status_code == 200
              and "no-store" in _r.headers.get("cache-control", "")
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.status_code} {_r.headers.get('cache-control')}")
        _saved_vapid16 = server.VAPID_PUBLIC_KEY
        try:
            server.VAPID_PUBLIC_KEY = ""
            _r = c.get("/api/push/web/vapid-public-key")
        finally:
            server.VAPID_PUBLIC_KEY = _saved_vapid16
        check("r16 vapid empty 503 no-store + rl bucket",
              _r.status_code == 503
              and "no-store" in _r.headers.get("cache-control", "")
              and "x-ratelimit-limit" in _r.headers,
              f"{_r.status_code} {_r.text[:60]}")
        _r = c.post("/api/auth/register", json={
            "name": "Smoke16 Local", "email": f"x_{suffix}@x.local",
            "password": "StrongPass@123", "phone": "512345678",
            "country_code": "SA"})
        c.cookies.clear()
        check("r16 register placeholder .local 422 no-store",
              _r.status_code == 422
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code} {_r.text[:80]}")
        _r = c.put("/api/auth/me", headers=_h16,
                   json={"email": f"snap_{suffix}@snapchat.local"})
        _r2 = c.put("/api/auth/me", headers=_h16,
                    json={"email": f"r16new_{suffix}@example.com",
                          "current_password": "StrongPass@123"})
        check("r16 email-change placeholder 422, real change unverified",
              _r.status_code == 422 and _r2.status_code == 200
              and _r2.json().get("email") == f"r16new_{suffix}@example.com"
              and _r2.json().get("email_verified") is False,
              f"{_r.status_code}/{_r2.status_code} {_r2.text[:80]}")
        _r = c.post("/api/auth/google", json={})
        check("r16 legacy google 410 no-store",
              _r.status_code == 410
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}")
        # Start endpoints validate FULL config (id alone is not enough).
        _cfg16 = (server.X_CLIENT_ID, server.X_CLIENT_SECRET,
                  server.SNAPCHAT_CLIENT_ID, server.SNAPCHAT_CLIENT_SECRET,
                  server.GOOGLE_CLIENT_ID, server.GOOGLE_CLIENT_SECRET,
                  server.GOOGLE_REDIRECT_URI, server.APPLE_CLIENT_ID,
                  server.APPLE_TEAM_ID, server.APPLE_KEY_ID,
                  server.APPLE_PRIVATE_KEY, server.APPLE_REDIRECT_URI)
        try:
            server.X_CLIENT_ID = "cid"; server.X_CLIENT_SECRET = ""
            server.SNAPCHAT_CLIENT_ID = "cid"
            server.SNAPCHAT_CLIENT_SECRET = ""
            server.GOOGLE_CLIENT_ID = "cid"
            server.GOOGLE_CLIENT_SECRET = "sec"
            server.GOOGLE_REDIRECT_URI = ""
            server.APPLE_CLIENT_ID = "cid"; server.APPLE_TEAM_ID = ""
            server.APPLE_KEY_ID = ""; server.APPLE_PRIVATE_KEY = ""
            server.APPLE_REDIRECT_URI = ""
            _starts16 = [c.get(f"/api/auth/{_p}/start") for _p in
                         ("x", "snapchat", "google", "apple")]
            c.cookies.clear()
            _rprov16 = c.get("/api/auth/providers")
        finally:
            (server.X_CLIENT_ID, server.X_CLIENT_SECRET,
             server.SNAPCHAT_CLIENT_ID, server.SNAPCHAT_CLIENT_SECRET,
             server.GOOGLE_CLIENT_ID, server.GOOGLE_CLIENT_SECRET,
             server.GOOGLE_REDIRECT_URI, server.APPLE_CLIENT_ID,
             server.APPLE_TEAM_ID, server.APPLE_KEY_ID,
             server.APPLE_PRIVATE_KEY, server.APPLE_REDIRECT_URI) = _cfg16
        check("r16 starts partial config 503 + providers false",
              all(_x.status_code == 503 for _x in _starts16)
              and _rprov16.json() == {"google": False, "apple": False,
                                      "x": False, "snapchat": False},
              f"{[_x.status_code for _x in _starts16]} {_rprov16.text[:80]}")
        # OAuth channel discipline + error routing.
        async def _seed16_states():
            _exp16 = _dt8.now(_tz8.utc) + _td8(minutes=10)
            await server.db.x_oauth_states.insert_many([
                {"state": f"r16-x-mob-{suffix}", "code_verifier": "v",
                 "mobile_redirect": "harajplus://auth/callback",
                 "expires_at": _exp16},
                {"state": f"r16-x-web-{suffix}", "code_verifier": "v",
                 "browser_binding_hash":
                     server._oauth_binding_hash("binder16"),
                 "expires_at": _exp16},
                {"state": f"r16-x-moberr-{suffix}", "code_verifier": "v",
                 "mobile_redirect": "harajplus://auth/callback",
                 "expires_at": _exp16}])
            await server.db.google_oauth_states.insert_many([
                {"state": f"r16-g-web-{suffix}",
                 "browser_binding_hash":
                     server._oauth_binding_hash("binder16"),
                 "expires_at": _exp16},
                {"state": f"r16-g-mob-{suffix}",
                 "mobile_redirect": "harajplus://auth/callback",
                 "expires_at": _exp16}])
            await server.db.snap_oauth_states.insert_many([
                {"state": f"r16-s-web-{suffix}", "code_verifier": "v",
                 "browser_binding_hash":
                     server._oauth_binding_hash("binder16"),
                 "expires_at": _exp16},
                {"state": f"r16-s-mob-{suffix}", "code_verifier": "v",
                 "mobile_redirect": "harajplus://auth/callback",
                 "expires_at": _exp16}])
        _run9(_seed16_states())

        async def _state16(coll, state):
            return await getattr(server.db, coll).find_one(
                {"state": state}, {"_id": 0, "state": 1})
        _saved_x16 = (server.X_CLIENT_ID, server.X_CLIENT_SECRET)
        try:
            server.X_CLIENT_ID = "cid"; server.X_CLIENT_SECRET = "sec"
            _r = c.post("/api/auth/x/callback", json={
                "code": "c", "state": f"r16-x-mob-{suffix}",
                "browser_binder": "binder16"})
        finally:
            server.X_CLIENT_ID, server.X_CLIENT_SECRET = _saved_x16
        check("r16 mobile state on POST callback rejected, row kept",
              _r.status_code == 400
              and "no-store" in _r.headers.get("cache-control", "")
              and _run9(_state16("x_oauth_states",
                                 f"r16-x-mob-{suffix}")) is not None,
              f"{_r.status_code}")
        _r = c.get("/api/auth/x/callback-redirect",
                   params={"code": "c", "state": f"r16-x-web-{suffix}"},
                   follow_redirects=False)
        check("r16 web state on mobile redirect rejected, row kept",
              "error=invalid_state" in _r.headers.get("location", "")
              and "harajplus://" not in _r.headers.get("location", "")
              and _run9(_state16("x_oauth_states",
                                 f"r16-x-web-{suffix}")) is not None,
              f"{_r.status_code} {_r.headers.get('location')}")
        _r = c.get("/api/auth/x/callback-redirect",
                   params={"error": "access_denied",
                           "state": f"r16-x-moberr-{suffix}"},
                   follow_redirects=False)
        check("r16 x mobile error deep-link + state echo, consumed",
              _r.headers.get("location", "").startswith(
                  "harajplus://auth/callback?error=access_denied")
              and f"state=r16-x-moberr-{suffix}" in _r.headers["location"]
              and "no-store" in _r.headers.get("cache-control", "")
              and _run9(_state16("x_oauth_states",
                                 f"r16-x-moberr-{suffix}")) is None,
              f"{_r.headers.get('location')}")
        c.cookies.clear()
        _r = c.get("/api/auth/google/callback",
                   params={"error": "access_denied",
                           "state": f"r16-g-web-{suffix}"},
                   follow_redirects=False)
        check("r16 google web error without cookie binder, row kept",
              "error=invalid_state" in _r.headers.get("location", "")
              and _run9(_state16("google_oauth_states",
                                 f"r16-g-web-{suffix}")) is not None,
              f"{_r.headers.get('location')}")
        _r = c.get("/api/auth/google/callback",
                   params={"error": "access_denied",
                           "state": f"r16-g-mob-{suffix}"},
                   follow_redirects=False)
        check("r16 google mobile error deep-link + state echo",
              _r.headers.get("location", "").startswith(
                  "harajplus://auth/callback?error=access_denied")
              and f"state=r16-g-mob-{suffix}" in _r.headers["location"]
              and _run9(_state16("google_oauth_states",
                                 f"r16-g-mob-{suffix}")) is None,
              f"{_r.headers.get('location')}")
        _r = c.get("/api/auth/snapchat/callback-redirect",
                   params={"code": "c", "state": f"r16-s-web-{suffix}"},
                   follow_redirects=False)
        _r2 = c.get("/api/auth/snapchat/callback",
                    params={"error": "access_denied",
                            "state": f"r16-s-mob-{suffix}"},
                    follow_redirects=False)
        check("r16 snap web-on-alias rejected, mobile error echoed",
              "error=invalid_state" in _r.headers.get("location", "")
              and _run9(_state16("snap_oauth_states",
                                 f"r16-s-web-{suffix}")) is not None
              and _r2.headers.get("location", "").startswith(
                  "harajplus://auth/callback?error=access_denied")
              and f"state=r16-s-mob-{suffix}" in _r2.headers["location"],
              f"{_r.headers.get('location')} | {_r2.headers.get('location')}")
        # Presented binder: body tokens yes, auth cookies NO.
        class _FakeResp16:
            def __init__(self, payload):
                self.status_code = 200
                self._payload = payload
                self.text = ""
            def json(self):
                return self._payload

        class _FakeHttpx16:
            def __init__(self, *a, **kw):
                pass
            async def __aenter__(self):
                return self
            async def __aexit__(self, *a):
                return False
            async def post(self, url, **kw):
                return _FakeResp16({"access_token": "xtok16"})
            async def get(self, url, **kw):
                return _FakeResp16({"data": {
                    "id": f"r16x{suffix}", "username": "r16x",
                    "name": "R16 X"}})
        _saved_httpx16 = server.httpx.AsyncClient
        _saved_x16 = (server.X_CLIENT_ID, server.X_CLIENT_SECRET)
        try:
            server.httpx.AsyncClient = _FakeHttpx16
            server.X_CLIENT_ID = "cid"; server.X_CLIENT_SECRET = "sec"
            c.cookies.clear()
            _r = c.post("/api/auth/x/callback", json={
                "code": "c", "state": f"r16-x-web-{suffix}",
                "browser_binder": "binder16"})
            _presented_cookies16 = _r.headers.get("set-cookie", "")
            async def _seed16_xweb2():
                await server.db.x_oauth_states.insert_one({
                    "state": f"r16-x-web2-{suffix}", "code_verifier": "v",
                    "browser_binding_hash":
                        server._oauth_binding_hash("binder16"),
                    "expires_at": _dt8.now(_tz8.utc) + _td8(minutes=10)})
            _run9(_seed16_xweb2())
            c.cookies.clear()
            _r2 = c.post("/api/auth/x/callback",
                         headers={"Cookie": "oauth_state_x=binder16",
                                  "Origin": "https://alhraj.online"},
                         json={"code": "c",
                               "state": f"r16-x-web2-{suffix}",
                               "browser_binder": "binder16"})
            _cookie_cookies16 = _r2.headers.get("set-cookie", "")
            c.cookies.clear()
        finally:
            server.httpx.AsyncClient = _saved_httpx16
            server.X_CLIENT_ID, server.X_CLIENT_SECRET = _saved_x16
        check("r16 presented binder no auth cookie, cookie binder sets",
              _r.status_code == 200 and _r.json().get("access_token")
              and "access_token=" not in _presented_cookies16
              and _r2.status_code == 200
              and "access_token=" in _cookie_cookies16
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code} "
              f"presented={_presented_cookies16[:60]} "
              f"cookie={_cookie_cookies16[:60]}")
        # Apple native: real RSA verify (jose mismatch), nonce, replay.
        import json as _json16
        import time as _time16
        import jwt as _jwt16
        from cryptography.hazmat.primitives.asymmetric import rsa as _rsa16
        _akey16 = _rsa16.generate_private_key(
            public_exponent=65537, key_size=2048)
        _ajwk16 = _json16.loads(_jwt16.algorithms.RSAAlgorithm.to_jwk(
            _akey16.public_key()))
        _ajwk16["kid"] = "r16kid"
        _saved_apple16 = (server.APPLE_CLIENT_ID,
                          dict(server._apple_jwks_cache))
        server.APPLE_CLIENT_ID = "r16.apple.app"
        server._apple_jwks_cache.update({
            "keys": {"keys": [_ajwk16]}, "fetched_at": _time16.time(),
            "force_attempted_at": 0.0})

        def _apple_tok16(sub, email=None, verified=True, nonce=None):
            _claims16 = {"sub": sub, "aud": "r16.apple.app",
                         "iss": "https://appleid.apple.com",
                         "iat": int(_time16.time()),
                         "exp": int(_time16.time()) + 600}
            if email:
                _claims16["email"] = email
                _claims16["email_verified"] = verified
            if nonce:
                _claims16["nonce"] = nonce
            return _jwt16.encode(_claims16, _akey16, algorithm="RS256",
                                 headers={"kid": "r16kid"})
        try:
            _atok16 = _apple_tok16(
                f"r16sub.{suffix}", f"r16apple_{suffix}@example.com",
                nonce="nonce16")
            _r = c.post("/api/auth/apple/native", json={
                "identity_token": _atok16, "nonce": "nonce16"})
            c.cookies.clear()
            _r_replay16 = c.post("/api/auth/apple/native", json={
                "identity_token": _atok16, "nonce": "nonce16"})
            _r_nonce16 = c.post("/api/auth/apple/native", json={
                "identity_token": _apple_tok16(
                    f"r16sub2.{suffix}",
                    f"r16apple2_{suffix}@example.com", nonce="real16"),
                "nonce": "wrong16"})
            _r_unver16 = c.post("/api/auth/apple/native", json={
                "identity_token": _apple_tok16(
                    f"r16sub3.{suffix}",
                    f"r16victim_{suffix}@example.com", verified=False)})
            _r_noemail16 = c.post("/api/auth/apple/native", json={
                "identity_token": _apple_tok16(f"r16sub4.{suffix}")})
            c.cookies.clear()
            # JWKS force-refresh rate limit: cached keys, no fetch.
            _fetch16 = []
            class _BoomHttpx16:
                def __init__(self, *a, **kw):
                    _fetch16.append(1)
                    raise RuntimeError("must not fetch")
            server.httpx.AsyncClient = _BoomHttpx16
            try:
                _jwks16 = asyncio.run(server._apple_get_jwks(force=True))
            finally:
                server.httpx.AsyncClient = _saved_httpx16
        finally:
            server.APPLE_CLIENT_ID = _saved_apple16[0]
            server._apple_jwks_cache.update(_saved_apple16[1])
        check("r16 apple native RSA verify + nonce match ok no-store",
              _r.status_code == 200 and _r.json().get("access_token")
              and "no-store" in _r.headers.get("cache-control", ""),
              f"{_r.status_code} {_r.text[:80]}")
        check("r16 apple native replay + nonce mismatch rejected",
              _r_replay16.status_code == 401
              and _r_nonce16.status_code == 401,
              f"{_r_replay16.status_code}/{_r_nonce16.status_code}")
        check("r16 apple unverified email squat 403, placeholder ok",
              _r_unver16.status_code == 403
              and _r_noemail16.status_code == 200
              and (_r_noemail16.json().get("user", {}).get("email", "")
                   .endswith("@apple.local"))
              and _r_noemail16.json()["user"].get("email_verified")
              is False,
              f"{_r_unver16.status_code}/{_r_noemail16.status_code}")
        check("r16 JWKS force-refresh rate-limited to cache",
              _jwks16["keys"][0]["kid"] == "r16kid" and not _fetch16,
              f"fetch={_fetch16}")
        # MFA recovery rotation cache + disable deletes push tokens.
        _tok16 = f"ExponentPushToken[r16{suffix}token]"
        c.post("/api/push/register", headers=_h16,
               json={"expo_token": _tok16, "platform": "ios"})
        _r = c.post("/api/auth/mfa/enroll", headers=_h16)
        _secret16 = (_r.json() or {}).get("secret") or ""
        _code16 = server._totp_code(
            _secret16, int(_time16.time()) // 30) if _secret16 else ""
        _r2 = c.post("/api/auth/mfa/enroll/verify", headers=_h16,
                     json={"code": _code16})
        _rec16 = ((_r2.json() or {}).get("recovery_codes") or [None])[0]
        _r3 = c.post("/api/auth/mfa/recovery-codes", headers=_h16,
                     json={"code": _rec16})
        _rec16b = ((_r3.json() or {}).get("recovery_codes") or [None])[0]
        _r4 = c.post("/api/auth/mfa/disable", headers=_h16,
                     json={"code": _rec16b})
        c.cookies.clear()
        async def _push16(uid):
            return await server.db.push_tokens.count_documents(
                {"user_id": uid})
        check("r16 recovery rotate + MFA disable no-store, push deleted",
              _r2.status_code == 200 and _r3.status_code == 200
              and bool(_rec16b)
              and "no-store" in _r3.headers.get("cache-control", "")
              and _r4.status_code == 200
              and "no-store" in _r4.headers.get("cache-control", "")
              and _run9(_push16(_uid16)) == 0,
              f"{_r2.status_code}/{_r3.status_code}/{_r4.status_code} "
              f"push={_run9(_push16(_uid16))}")
        # Session revoke: idempotent + current deletes push.
        _r16b = _reg9("r16sess")
        _h16b = _hdr9(_r16b)
        _uid16b = _r16b.json()["user"]["id"]
        _rlogin16 = c.post("/api/auth/login", json={
            "email": f"smoke9_r16sess_{suffix}@example.com",
            "password": "StrongPass@123"})
        c.cookies.clear()
        _h16b2 = _hdr9(_rlogin16)
        _sess16 = (c.get("/api/auth/sessions", headers=_h16b2)
                   .json().get("sessions") or [])
        _other16 = [x["id"] for x in _sess16 if not x.get("current")]
        _cur16 = [x["id"] for x in _sess16 if x.get("current")]
        _rd1 = c.delete(f"/api/auth/sessions/{_other16[0]}",
                        headers=_h16b2) if _other16 else _rlogin16
        _rd2 = c.delete(f"/api/auth/sessions/{_other16[0]}",
                        headers=_h16b2) if _other16 else _rlogin16
        c.post("/api/push/register", headers=_h16b2,
               json={"expo_token": f"ExponentPushToken[r16b{suffix}]",
                     "platform": "android"})
        _rd3 = c.delete(f"/api/auth/sessions/{_cur16[0]}",
                        headers=_h16b2) if _cur16 else _rlogin16
        c.cookies.clear()
        check("r16 session delete idempotent + current push deleted",
              _rd1.status_code == 200 and _rd2.status_code == 200
              and _rd2.json().get("already_revoked") is True
              and "no-store" in _rd2.headers.get("cache-control", "")
              and _rd3.status_code == 200
              and _rd3.json().get("current") is True
              and _run9(_push16(_uid16b)) == 0,
              f"{_rd1.status_code}/{_rd2.status_code}/{_rd3.status_code}")
        # Push unregister strips padded tokens (POST + DELETE).
        _r16c = _reg9("r16push")
        _h16c = _hdr9(_r16c)
        _ptok16 = f"ExponentPushToken[r16c{suffix}token]"
        c.post("/api/push/register", headers=_h16c,
               json={"expo_token": _ptok16, "platform": "ios"})
        _r = c.post("/api/push/unregister", headers=_h16c,
                    json={"expo_token": f"  {_ptok16}  "})
        c.post("/api/push/register", headers=_h16c,
               json={"expo_token": _ptok16, "platform": "ios"})
        _r2 = c.delete("/api/push/unregister", headers=_h16c,
                       params={"expo_token": f" {_ptok16} "})
        check("r16 push unregister strips token POST+DELETE",
              _r.json().get("deleted") is True
              and _r2.json().get("deleted") is True
              and "no-store" in _r2.headers.get("cache-control", ""),
              f"{_r.text[:60]} {_r2.text[:60]}")
        # Slice B smoke verified extra sellers (points/grant/invitee)
        # with active listings after round 3; mark today's digest
        # sent for every verified active seller so the cron check
        # below measures markers/completion, not mail transport.
        async def _mark_digest_sent16():
            from datetime import datetime as _dt16, timezone as _tz16
            _day16 = _dt16.now(_tz16.utc).date().isoformat()
            _seller_ids = await server.db.listings.distinct(
                "user_id", {"status": "active"})
            async for _u in server.db.users.find(
                    {"id": {"$in": _seller_ids},
                     "email_verified": True},
                    {"_id": 0, "id": 1}):
                await server.db.daily_digest_sends.update_one(
                    {"day": _day16, "user_id": _u["id"]},
                    {"$set": {"status": "sent"}}, upsert=True)
        asyncio.run(_mark_digest_sent16())
        # Cron digest route cache (today already completed in round 3).
        # The round-3 scheduler probe overwrote/released today's
        # claim doc, so this run reclaims today: markers must stop
        # re-mailing round-3 recipients, then the day completes.
        _r = c.post("/api/cron/daily-digest",
                    headers={"X-Cron-Secret": os.environ["CRON_SECRET"]})
        _r2 = c.post("/api/cron/daily-digest",
                     headers={"X-Cron-Secret": os.environ["CRON_SECRET"]})
        check("r16 cron digest markers + completed no-store",
              _r.status_code == 200 and _r.json().get("sent") == 0
              and _r.json().get("already_sent", 0) >= 3
              and _r2.json().get("already_sent_today") is True
              and "no-store" in _r.headers.get("cache-control", "")
              and "no-store" in _r2.headers.get("cache-control", ""),
              f"{_r.status_code} {_r.text[:80]} | {_r2.text[:60]}")
        # Digest eligibility + markers + all-fail retry (direct run).
        async def _seed16_digest():
            _rows16 = [
                ("ok", f"r16digest_ok_{suffix}@example.com", True, False),
                ("unver", f"r16digest_unver_{suffix}@example.com",
                 False, False),
                ("local", f"x_r16digest{suffix}@x.local", True, False),
                ("banned", f"r16digest_ban_{suffix}@example.com",
                 True, True)]
            for _tag, _email, _ver, _ban in _rows16:
                _uid = f"r16digest-{_tag}-{suffix}"
                await server.db.users.insert_one({
                    "id": _uid, "name": "R16 Digest", "email": _email,
                    "email_verified": _ver, "banned": _ban,
                    "language": "ar", "country_code": "SA"})
                await server.db.listings.insert_one({
                    "id": f"r16digest-listing-{_tag}-{suffix}",
                    "user_id": _uid, "status": "active",
                    "title": "R16 digest listing", "views": 1,
                    "country_code": "SA"})
        _run9(_seed16_digest())
        _cap16 = []
        _orig_send16 = server.resend.Emails.__dict__.get("send")
        _orig_key16 = server.RESEND_API_KEY
        server.RESEND_API_KEY = "smoke16-key"
        server.resend.Emails.send = staticmethod(
            lambda params: _cap16.append(params) or {"id": "smoke16"})
        try:
            _run16a = asyncio.run(server._run_daily_digest("2099-02-01"))
            _cap_first16 = len(_cap16)
            _run16b = asyncio.run(server._run_daily_digest("2099-02-01"))
            def _boom16(params):
                raise RuntimeError("mail down")
            server.resend.Emails.send = staticmethod(_boom16)
            _run16c = asyncio.run(server._run_daily_digest("2099-02-02"))
            server.resend.Emails.send = staticmethod(
                lambda params: _cap16.append(params) or {"id": "smoke16"})
            _run16d = asyncio.run(server._run_daily_digest("2099-02-02"))
        finally:
            server.RESEND_API_KEY = _orig_key16
            if _orig_send16 is None:
                del server.resend.Emails.send
            else:
                server.resend.Emails.send = _orig_send16
        _to16 = [str(p.get("to")) for p in _cap16]
        check("r16 digest skips placeholder/banned/unverified",
              _run16a.get("skipped", 0) >= 3
              and sum(f"r16digest_ok_{suffix}" in t for t in _to16) == 2
              and not any("r16digest_unver" in t or "x_r16digest" in t
                          or "r16digest_ban" in t for t in _to16),
              f"{_run16a}")
        check("r16 digest per-user markers: rerun sends nobody twice",
              _run16b.get("sent") == 0
              and _run16b.get("already_sent", 0) >= 1,
              f"{_run16b} cap={_cap_first16}->{len(_cap16)}")
        check("r16 digest all-fail then retry sends",
              _run16c.get("sent") == 0 and _run16c.get("failed", 0) > 0
              and _run16d.get("sent", 0) > 0
              and _run16d.get("failed") == 0,
              f"{_run16c} -> {_run16d}")
        async def _lease16():
            _day = "2099-02-03"
            _first = await server._claim_daily_digest(server.db, _day)
            _second = await server._claim_daily_digest(server.db, _day)
            await server.db.settings.update_one(
                {"_key": "daily_digest_claim"},
                {"$set": {"value.lease_expires_at":
                          "2000-01-01T00:00:00+00:00"}})
            _reclaim = await server._claim_daily_digest(server.db, _day)
            _stale_complete = await server._complete_daily_digest(
                server.db, _day, _first)
            await server._complete_daily_digest(server.db, _day, _reclaim)
            await server.db.settings.update_one(
                {"_key": "daily_digest_claim"},
                {"$set": {"value.lease_expires_at":
                          "2000-01-01T00:00:00+00:00"}})
            _after_complete = await server._claim_daily_digest(
                server.db, _day)
            return _first, _second, _reclaim, _after_complete, _stale_complete
        _lease16_out = asyncio.run(_lease16())
        check("r16 digest lease reclaim after expiry, completed never",
              isinstance(_lease16_out[0], str)
              and _lease16_out[1] is False
              and isinstance(_lease16_out[2], str)
              and _lease16_out[2] != _lease16_out[0]
              and _lease16_out[3] is False
              and _lease16_out[4] is False,
              f"{_lease16_out}")
        c.cookies.clear()
        # ============================================================
        # Round 16-B: chat WS/presence/call, support/discovery admin,
        # buy masking, auction bounds, delete claim, jobs, location,
        # watermark, autofill, view/recent, private buckets/no-store.
        # ============================================================
        _rb = _reg9("r16b")
        _hb = _hdr9(_rb)
        _uidb = _rb.json()["user"]["id"]
        _rb2 = _reg9("r16b2")
        _hb2 = _hdr9(_rb2)
        _uidb2 = _rb2.json()["user"]["id"]
        _radminb = c.post("/api/auth/login", json={
            "email": "smoke-admin@example.com",
            "password": "SmokeAdmin@123"})
        _hadminb = _hdr9(_radminb)
        c.cookies.clear()
        # 13 private routes: rate bucket + private no-store.
        _priv16 = [
            f"/api/chat/presence/{_uidb}", "/api/chat/conversations",
            f"/api/chat/messages/{'_'.join(sorted([_uidb, _uidb2]))}",
            "/api/buy-requests", "/api/buy-requests/mine",
            "/api/support/tickets", "/api/support/tickets/nope16b",
            "/api/listings/nope16b/discovery-profile",
            "/api/chat/location-share",
            "/api/chat/location-share/nope16b",
            "/api/listings/recent", "/api/users/me/resume",
            "/api/users/me/job-applications"]
        _priv_res = [c.get(_p, headers=_hb) for _p in _priv16]
        check("r16b 13 private routes bucket + no-store",
              all("x-ratelimit-limit" in _x.headers
                  and "no-store" in _x.headers.get("cache-control", "")
                  for _x in _priv_res),
              f"{[(_x.status_code, _x.headers.get('cache-control')) for _x in _priv_res]}")
        # Chat WS cookie Origin (CSWSH) before accept.
        _tokb = _hb["Authorization"][7:]
        _ws_origin_code = None
        try:
            with c.websocket_connect(
                    "/api/ws/chat", headers={
                        "Origin": "https://evil.example",
                        "Cookie": f"access_token={_tokb}"}) as _ws:
                _ws.send_text('{"type":"ping"}')
                _ws.receive_text()
        except Exception as _e:
            _ws_origin_code = getattr(_e, "code", None)
        _ws_ok_frames = []
        try:
            with c.websocket_connect(
                    "/api/ws/chat", headers={
                        "Origin": "https://alhraj.online",
                        "Cookie": f"access_token={_tokb}"}) as _ws:
                _ws.send_text('[1,2,3]')
                _ws.send_text('{"type":"ping"}')
                for _ in range(6):
                    _f = _ws.receive_text()
                    _ws_ok_frames.append(_f)
                    if "pong" in _f:
                        break
        except Exception as _e:
            _ws_ok_frames.append(f"error {_e}")
        check("r16b chat WS cookie evil Origin 4403, good Origin pong",
              _ws_origin_code == 4403
              and any("pong" in _f for _f in _ws_ok_frames),
              f"code={_ws_origin_code} frames={_ws_ok_frames}")
        # Presence coarsen/banned.
        async def _seed16b_presence():
            await server.db.users.update_one(
                {"id": _uidb2},
                {"$set": {"last_seen": "2026-12-01T10:11:12+00:00"}})
            await server.db.users.insert_one({
                "id": f"banned16b-{suffix}", "country_code": "SA",
                "banned": True, "name": "Banned"})
        _run9(_seed16b_presence())
        _r = c.get(f"/api/chat/presence/{_uidb2}", headers=_hb)
        _r2 = c.get(f"/api/chat/presence/banned16b-{suffix}",
                    headers=_hb)
        check("r16b presence stranger coarsened, banned 404",
              _r.json().get("last_seen") in ("2026-12-01", None)
              and _r2.status_code == 404,
              f"{_r.text[:80]} {_r2.status_code}")
        # Support admin branch + audit + notification; discovery admin.
        _r = c.post("/api/support/tickets", headers=_hb, json={
            "subject": "help16b", "message": "please help",
            "category": "general"})
        _ticket16b = _r.json().get("id")
        _rlist = c.get("/api/support/tickets", headers=_hadminb)
        _rget = c.get(f"/api/support/tickets/{_ticket16b}",
                      headers=_hadminb)
        _rreply = c.post(f"/api/support/tickets/{_ticket16b}/replies",
                         headers=_hadminb, json={"message": "fixed"})
        _rnotif = c.get("/api/notifications", headers=_hb)
        check("r16b support admin list/get/reply + owner notified",
              _rlist.status_code == 200 and _rget.status_code == 200
              and _rreply.status_code == 200
              and "support_reply" in _rnotif.text,
              f"{_rlist.status_code}/{_rget.status_code}/"
              f"{_rreply.status_code}")
        async def _seed16b_listing():
            await server.db.listings.insert_one({
                "id": f"disc16b-{suffix}", "user_id": _uidb2,
                "title": "Discovery car", "category": "cars",
                "country_code": "SA", "status": "active",
                "moderation": "approved", "price": 1000,
                "images": [], "created_at": "2026-12-01T00:00:00+00:00"})
        _run9(_seed16b_listing())
        _r = c.get(f"/api/listings/disc16b-{suffix}/discovery-profile",
                   headers=_hb)
        _r2 = c.get(f"/api/listings/disc16b-{suffix}/discovery-profile",
                    headers=_hadminb)
        check("r16b discovery-profile foreign 403, admin 200",
              _r.status_code == 403 and _r2.status_code == 200,
              f"{_r.status_code}/{_r2.status_code}")
        # Buy-request masking + allowlist.
        _r = c.post("/api/buy-requests", headers=_hb, json={
            "title": "Wanted car 0551234567", "category": "cars",
            "description": "whatsapp 0551234567", "country_code": "SA"})
        _r2 = c.get("/api/buy-requests", headers=_hb2)
        check("r16b buy-request contact masked create+list",
              _r.status_code == 200
              and "0551234567" not in _r.text
              and "0551234567" not in _r2.text
              and "internal" not in _r.text,
              f"{_r.status_code} {_r.text[:100]}")
        # Expired live location scrubbed in chat read + watermark delete.
        _convo16b = "_".join(sorted([_uidb, _uidb2]))
        async def _seed16b_chat():
            _past = (_dt8.now(_tz8.utc) - _td8(hours=1)).isoformat()
            await server.db.conversations.update_one(
                {"id": _convo16b},
                {"$set": {"id": _convo16b,
                          "participants": sorted([_uidb, _uidb2]),
                          "country_code": "SA",
                          "last_ts": "2026-12-01T00:00:02+00:00",
                          "hidden_for": []},
                 "$unset": {f"deleted_before_{_uidb}": ""}},
                upsert=True)
            await server.db.location_shares.insert_one({
                "id": f"share16b-{suffix}", "sender_id": _uidb2,
                "receiver_id": _uidb, "lat": 24.7, "lng": 46.7,
                "active": True, "expires_at": _past,
                "created_at": _past})
            await server.db.messages.insert_many([
                {"id": f"m16b1-{suffix}", "convo_id": _convo16b,
                 "sender_id": _uidb2, "receiver_id": _uidb,
                 "ts": "2026-12-01T00:00:01+00:00", "read": True,
                 "location": {"lat": 24.7, "lng": 46.7,
                              "live_share_id": f"share16b-{suffix}",
                              "expires_at": _past}},
                {"id": f"m16b2-{suffix}", "convo_id": _convo16b,
                 "sender_id": _uidb2, "receiver_id": _uidb,
                 "ts": "2026-12-01T00:00:02+00:00", "read": True,
                 "text": "hi16b"}])
        _run9(_seed16b_chat())
        _r = c.get(f"/api/chat/messages/{_convo16b}", headers=_hb)
        _loc_ok = ("24.7" not in _r.text and "46.7" not in _r.text)
        _rd1 = c.delete(f"/api/chat/conversations/{_convo16b}",
                        headers=_hb)
        _rd2 = c.delete(f"/api/chat/conversations/{_convo16b}",
                        headers=_hb)
        _r2 = c.get(f"/api/chat/messages/{_convo16b}", headers=_hb)
        check("r16b expired location scrubbed + watermark delete repeat",
              _loc_ok and _rd1.status_code == 200
              and _rd2.json().get("already_deleted") is True
              and _r2.json() == [],
              f"loc={_loc_ok} {_rd1.text[:60]} {_rd2.text[:60]} "
              f"msgs={_r2.text[:60]}")
        # Call-signal transitions (direct authorize).
        async def _call16b():
            _inv = await server._authorize_call_signal(
                _uidb, _uidb2, _convo16b, f"call16b{suffix}",
                "call_invite")
            _ans = await server._authorize_call_signal(
                _uidb2, _uidb, _convo16b, f"call16b{suffix}",
                "call_answer")
            _late = await server._authorize_call_signal(
                _uidb, _uidb2, _convo16b, f"call16b{suffix}",
                "call_offer")
            return _inv, _ans, _late
        _inv, _ans, _late = _run9(_call16b())
        check("r16b call invite/answer, ICE-restart offer allowed",
              bool(_inv) and bool(_ans) and bool(_late),
              f"{_inv and _inv.get('status')} {_ans and _ans.get('status')}")
        # Auction WS banned/test terminal = 1008; seq bound.
        async def _seed16b_auc():
            _base = {"user_id": _uidb, "category": "cars",
                     "country_code": "SA", "moderation": "approved",
                     "price": 1000, "images": [],
                     "listing_format": "auction",
                     "custom_fields": {"min_increment": 10},
                     "status": "ended",
                     "created_at": "2026-12-01T00:00:00+00:00"}
            await server.db.listings.insert_many([
                {**_base, "id": f"aucban16b-{suffix}",
                 "title": "Banned auc", "seller_banned": True},
                {**_base, "id": f"auctest16b-{suffix}",
                 "title": "TEST auc"}])
        _run9(_seed16b_auc())
        _auc_codes = []
        for _lid in (f"aucban16b-{suffix}", f"auctest16b-{suffix}"):
            try:
                with c.websocket_connect(
                        f"/api/ws/auctions/{_lid}?country_code=SA") as _ws:
                    _ws.receive_json()
                _auc_codes.append(0)
            except Exception as _e:
                _auc_codes.append(getattr(_e, "code", None))
        check("r16b auction WS banned/test terminal 1008",
              _auc_codes == [1008, 1008], f"{_auc_codes}")
        # Listing DELETE malformed + bid-on auction rollback.
        async def _seed16b_del():
            await server.db.listings.insert_many([
                {"id": f"delbad16b-{suffix}", "user_id": _uidb,
                 "status": "active", "images": "https://i.example/x.jpg",
                 "custom_fields": "junk", "models": "m"},
                {"id": f"delauc16b-{suffix}", "user_id": _uidb,
                 "status": "active", "category": "cars",
                 "listing_format": "auction", "custom_fields": {},
                 "images": []}])
            await server.db.bids.insert_one({
                "id": f"bid16b-{suffix}",
                "listing_id": f"delauc16b-{suffix}", "amount": 10})
        _run9(_seed16b_del())
        _rdel = c.delete(f"/api/listings/delbad16b-{suffix}", headers=_hb)
        _rdel2 = c.delete(f"/api/listings/delauc16b-{suffix}",
                          headers=_hb)
        check("r16b listing delete malformed ok, bid auction 409",
              _rdel.status_code == 200 and _rdel2.status_code == 409,
              f"{_rdel.status_code}/{_rdel2.status_code}")
        # Location-share GET type guards.
        async def _seed16b_share():
            await server.db.location_shares.insert_one({
                "id": f"sharebad16b-{suffix}", "sender_id": _uidb,
                "receiver_id": _uidb2, "lat": None, "lng": None,
                "active": False, "expires_at": 12345,
                "created_at": "2026-12-01T00:00:00+00:00"})
        _run9(_seed16b_share())
        _r = c.get(f"/api/chat/location-share/sharebad16b-{suffix}",
                   headers=_hb)
        check("r16b location-share malformed expiry guarded",
              _r.status_code == 200
              and _r.json().get("expires_at") is None
              and _r.json().get("lat") is None,
              f"{_r.status_code} {_r.text[:80]}")
        # Jobs pagination + block resume + screening mask.
        async def _seed16b_jobs():
            await server.db.listings.insert_one({
                "id": f"job16b-{suffix}", "user_id": _uidb,
                "category": "jobs", "country_code": "SA",
                "status": "active", "moderation": "approved",
                "title": "Job16b", "custom_fields": {},
                "images": [], "price": 0,
                "created_at": "2026-12-01T00:00:00+00:00"})
            await server.db.job_applications.insert_many([
                {"id": f"ja16b{i}-{suffix}",
                 "listing_id": f"job16b-{suffix}",
                 "applicant_id": _uidb2 if i == 0 else f"app16b-{suffix}",
                 "owner_id": _uidb,
                 "country_code": "SA", "status": "submitted",
                 "resume_url": "https://example.com/cv.pdf",
                 "created_at": f"2026-12-0{i + 1}T00:00:00+00:00"}
                for i in range(2)])
            await server.db.blocks.insert_one({
                "blocker_id": _uidb, "blocked_id": _uidb2})
        _run9(_seed16b_jobs())
        _r = c.get("/api/users/me/job-applicants", headers=_hb,
                   params={"limit": 1, "offset": 1})
        _rows16b = _r.json() if _r.status_code == 200 else []
        async def _seed16b_scr():
            await server.db.listings.insert_one({
                "id": f"jobscr16b-{suffix}", "user_id": _uidb,
                "category": "jobs", "country_code": "SA",
                "status": "active", "title": "Scr16b",
                "custom_fields": {}, "images": [], "price": 0})
        _run9(_seed16b_scr())
        _rscr = c.put(f"/api/listings/jobscr16b-{suffix}/screening-questions",
                      headers=_hb,
                      json={"questions": ["call 0551234567?"]})
        check("r16b jobs pagination + blocked resume + screening mask",
              len(_rows16b) == 1
              and _rows16b[0].get("resume_url") is None
              and "0551234567" not in _rscr.text,
              f"{_r.status_code} n={len(_rows16b)} {_rscr.text[:80]}")
        async def _unblock16b():
            await server.db.blocks.delete_many(
                {"blocker_id": _uidb, "blocked_id": _uidb2})
        _run9(_unblock16b())
        # Autofill category fallback + mask + per-user cap.
        import base64 as _b64_16b
        _img16b = _b64_16b.b64encode(
            b"\x89PNG\r\n\x1a\n" + b"0" * 120).decode()
        _saved_orch = server.ai_orchestrator.text
        async def _fake_orch(feature, prompt, image_base64=None):
            return {"text": '{"title":"Car 0551234567",'
                            '"description":"call 0551234567",'
                            '"category_key":"cars",'
                            '"subcategory_key":"","confidence":0.9}'}
        server.ai_orchestrator.text = _fake_orch
        try:
            _r = c.post("/api/ai/listing-autofill", headers=_hb, json={
                "image_base64": _img16b, "category_key": "bogus16b"})
        finally:
            server.ai_orchestrator.text = _saved_orch
        check("r16b autofill invalid hint falls back, contact masked",
              _r.status_code == 200
              and _r.json().get("category_key") == "cars"
              and "0551234567" not in _r.text,
              f"{_r.status_code} {_r.text[:120]}")
        # View active-country + recent filter-then-limit.
        _reg16b = _reg9("r16beg", "EG")
        _heg16b = _hdr9(_reg16b)
        _uideg16b = _reg16b.json()["user"]["id"]
        async def _seed16b_view():
            _exp = (_dt8.now(_tz8.utc) + _td8(days=30)).isoformat()
            await server.db.listings.insert_many([
                {"id": f"viewsa16b-{suffix}", "user_id": _uidb,
                 "status": "active", "moderation": "approved",
                 "country_code": "SA", "category": "cars",
                 "title": "SA view", "price": 1, "images": [],
                 "expires_at": _exp,
                 "created_at": "2026-12-01T00:00:00+00:00"},
                {"id": f"vieweg16b-{suffix}", "user_id": _uidb,
                 "status": "active", "moderation": "approved",
                 "country_code": "EG", "category": "cars",
                 "title": "EG view", "price": 1, "images": [],
                 "expires_at": _exp,
                 "created_at": "2026-12-01T00:00:00+00:00"}])
            await server.db.recently_viewed.insert_one({
                "user_id": _uideg16b, "listing_id": "gone16b",
                "country_code": "EG",
                "ts": (_dt8.now(_tz8.utc) + _td8(hours=2)).isoformat()})
        _run9(_seed16b_view())
        _rcross = c.post(f"/api/listings/viewsa16b-{suffix}/view",
                         headers=_heg16b,
                         params={"country_code": "SA"})
        _rown = c.post(f"/api/listings/vieweg16b-{suffix}/view",
                       headers=_heg16b)
        _rrecent = c.get("/api/listings/recent", headers=_heg16b,
                         params={"limit": 1})
        check("r16b view active-country + recent filter-then-limit",
              _rcross.json().get("tracked") is False
              and _rown.json().get("tracked") is True
              and [i["id"] for i in _rrecent.json().get("items", [])]
              == [f"vieweg16b-{suffix}"],
              f"{_rcross.text[:60]} {_rown.text[:60]} "
              f"{_rrecent.text[:100]}")
        # Meta catalog scope + follow legacy delete.
        _r = c.get("/api/meta/catalog/electronics_brands")
        async def _seed16b_follow():
            await server.db.follows.insert_one({
                "follower_id": _uidb, "seller_id": _uidb2})
            await server.db.category_follows.insert_one({
                "user_id": _uidb, "category": "cars"})
        _run9(_seed16b_follow())
        _rf1 = c.delete(f"/api/sellers/{_uidb2}/follow", headers=_hb)
        _rf2 = c.delete("/api/follow/category/cars", headers=_hb)
        async def _follow_counts16b():
            return (await server.db.follows.count_documents(
                        {"follower_id": _uidb, "seller_id": _uidb2}),
                    await server.db.category_follows.count_documents(
                        {"user_id": _uidb, "category": "cars"}))
        _fc = _run9(_follow_counts16b())
        check("r16b meta catalog SA scope + follow legacy delete",
              _r.json().get("country_code") == "SA" and _fc == (0, 0),
              f"{_r.text[:60]} follows={_fc}")
        # ============================================================
        # Round 16-C: search-event/draft/cars/locations/IndexNow/
        # cache+rate buckets/verify-unban/ai-suggest/funnel-lifecycle/
        # banned>5000/notif-watches-follow-trust/seller-suggest/
        # search-history/draft-media/monitoring/SEO landings +
        # remaining-route coverage.
        # ============================================================
        _rc = _reg9("r16cuser")
        _hc = _hdr9(_rc)
        _uidc = _rc.json()["user"]["id"]
        _rc2 = _reg9("r16cseller")
        _hc2 = _hdr9(_rc2)
        _uidc2 = _rc2.json()["user"]["id"]

        # 1 search-event: active country, caps, bucket, material.
        _r = c.post("/api/users/me/search-event", headers=_hc, json={
            "query": "a&b#x", "category": "cars", "country_code": "EG"})
        _r2 = c.post("/api/users/me/search-event", headers=_hc, json={
            "query": "camry", "category": "cars", "country_code": "SA",
            "results_count": -1})
        _r3 = c.post("/api/users/me/search-event", headers=_hc, json={
            "query": "camry", "category": "cars", "results_count": 5})
        async def _se16c():
            return await server.db.search_events.find_one(
                {"user_id": _uidc}, {"_id": 0})
        _se = _run9(_se16c())
        check("r16c search-event foreign cc 409, caps 422, SA stamped",
              _r.status_code == 409 and _r2.status_code == 422
              and _r3.status_code == 200
              and _se.get("country_code") == "SA"
              and "x-ratelimit-limit" in _r3.headers
              and "no-store" in _r3.headers.get("cache-control", ""),
              f"{_r.status_code}/{_r2.status_code}/{_r3.status_code} {_se}")
        # 2 draft-listing retired (POST90): the alert-only snapshot
        # route is gone; listing-drafts (covered by the draft
        # checks) is the successor. POST + DELETE must 404 and
        # write no snapshot row.
        _r = c.post("/api/users/me/draft-listing", headers=_hc, json={
            "title": "Draft16c", "category": "cars", "city": "Riyadh",
            "price": 100, "images_count": 2})
        _r5 = c.delete("/api/users/me/draft-listing", headers=_hc)
        async def _dl16c():
            return await server.db.draft_listings.find_one(
                {"user_id": _uidc}, {"_id": 0})
        _dl_row = _run9(_dl16c())
        check("r16c draft-listing retired 404, no snapshot written",
              _r.status_code == 404 and _r5.status_code == 404
              and _dl_row is None,
              f"{_r.status_code}/{_r5.status_code} {_dl_row}")
        # 3 cars summary list/null required/documents merge/media.
        _r = c.post("/api/users/me/cars", headers=_hc, json={
            "payload": {"brand": "Toyota", "model": "Camry",
                        "year": 2022, "plate": "ABC123",
                        "vin": "VIN16CSECRET",
                        "photo_url": "https://example.com/car16c.jpg",
                        "documents": {"insurance": {
                            "expiry": "2099-01-01"}}}})
        _car16c = _r.json().get("id") if _r.status_code == 200 else None
        _rlist = c.get("/api/users/me/cars", headers=_hc)
        _rnull = c.put(f"/api/users/me/cars/{_car16c}", headers=_hc,
                       json={"payload": {"brand": None}})
        _rdoc = c.put(f"/api/users/me/cars/{_car16c}", headers=_hc,
                      json={"payload": {"documents": {
                          "registration": {"expiry": "2099-02-02"}}}})
        _rrec = c.post(f"/api/users/me/cars/{_car16c}/records",
                       headers=_hc, json={"payload": {
                           "kind": "service", "title": "Oil",
                           "receipt_url":
                               "https://example.com/receipt16c.jpg"}})
        _rec16c = ((_rrec.json().get("records") or [{}])[0].get("id")
                   if _rrec.status_code == 200 else None)
        _rdelrec = c.delete(
            f"/api/users/me/cars/{_car16c}/records/{_rec16c}",
            headers=_hc)
        _rdelcar = c.delete(f"/api/users/me/cars/{_car16c}",
                            headers=_hc)
        check("r16c cars summary/no-store/null-required/doc-merge/media",
              bool(_car16c) and _rlist.status_code == 200
              and "VIN16CSECRET" not in _rlist.text
              and "ABC123" not in _rlist.text
              and "records" not in (_rlist.json()["cars"][0])
              and "no-store" in _rlist.headers.get(
                  "cache-control", "")
              and _rnull.status_code == 422
              and _rdoc.json().get("documents", {}).get(
                  "insurance", {}).get("expiry") == "2099-01-01"
              and _rdelrec.status_code == 200
              and _rdelcar.json().get("media_queued", 0) >= 1,
              f"{_r.status_code} {_rlist.text[:100]} "
              f"{_rnull.status_code} {_rdoc.text[:100]} "
              f"{_rdelcar.text[:80]}")
        # 4 locations PATCH conditional/shape/audit/sitemap callback.
        _r = c.post("/api/locations/admin/nodes", headers=_h9admin,
                    json={"country": "EG", "level": "adm1",
                          "name_ar": f"محافظة دخان {suffix}",
                          "name_en": f"Smoke16c Gov {suffix}"})
        _loc16c = _r.json().get("id") if _r.status_code == 200 else None
        _gen16c = server._SITEMAP_GENERATION["n"]
        _rpatch = c.patch(f"/api/locations/admin/nodes/{_loc16c}",
                          headers=_h9admin,
                          json={"name_en": f"Smoke16c Gov2 {suffix}"})
        async def _locaudit16c():
            return await server.db.admin_logs.find_one(
                {"action": "location_update", "target_id": _loc16c},
                {"_id": 0}, sort=[("ts", -1)])
        _laudit = _run9(_locaudit16c()) or {}
        _rdelloc = c.delete(f"/api/locations/admin/nodes/{_loc16c}",
                            headers=_h9admin)
        _rdelloc2 = c.delete(f"/api/locations/admin/nodes/{_loc16c}",
                             headers=_h9admin)
        check("r16c locations PATCH audit old/new + sitemap invalidate",
              bool(_loc16c) and _rpatch.status_code == 200
              and (_laudit.get("meta") or {}).get("old", {}).get(
                  "name_en", "").startswith("Smoke16c Gov ")
              and (_laudit.get("meta") or {}).get("new", {}).get(
                  "name_en", "").startswith("Smoke16c Gov2")
              and server._SITEMAP_GENERATION["n"] > _gen16c
              and _rdelloc.status_code == 200
              and _rdelloc2.status_code == 409,
              f"{_r.status_code}/{_rpatch.status_code} {_laudit} "
              f"{_rdelloc.status_code}/{_rdelloc2.status_code}")
        # 5 IndexNow no write-on-guess + resubmit hourly cap.
        async def _idx16c():
            await server.db.system.delete_one({"_id": "indexnow_key"})
        _run9(_idx16c())
        _r = c.get("/abcdef0123456789abcdef01.txt")
        async def _idxdoc16c():
            return await server.db.system.find_one(
                {"_id": "indexnow_key"})
        _idxdoc = _run9(_idxdoc16c())
        async def _idxseed16c():
            await server.db.indexnow_outbox.insert_one({
                "id": f"idx16c-{suffix}", "trigger": "admin_resubmit",
                "created_at": _dt8.now(_tz8.utc).isoformat(),
                "status": "pending", "urls": [], "host": "x"})
        _run9(_idxseed16c())
        _r2 = c.post("/api/seo/indexnow/resubmit-all",
                     headers=_h9admin)
        check("r16c indexnow guess no-write 404 no-store, resubmit 429",
              _r.status_code == 404 and _idxdoc is None
              and "no-store" in _r.headers.get("cache-control", "")
              and _r2.status_code == 429,
              f"{_r.status_code} doc={bool(_idxdoc)} {_r2.status_code}")
        # 8 verify/unban conditional + audit.
        async def _ban16c():
            await server.db.users.update_one(
                {"id": _uidc2}, {"$set": {"banned": True}})
            await server.db.listings.insert_one({
                "id": f"ban16c-{suffix}", "user_id": _uidc2,
                "status": "active", "country_code": "SA",
                "title": "Ban16c", "seller_banned": True,
                "created_at": "2026-12-01T00:00:00+00:00"})
        _run9(_ban16c())
        _runban = c.post(f"/api/admin/users/{_uidc2}/unban",
                         headers=_h9admin)
        _runban2 = c.post(f"/api/admin/users/{_uidc2}/unban",
                          headers=_h9admin)
        _rverify = c.post(f"/api/admin/users/{_uidc2}/verify",
                          headers=_h9admin)
        _rverify2 = c.post(f"/api/admin/users/{_uidc2}/verify",
                           headers=_h9admin)
        check("r16c unban/verify conditional repeat already + no-store",
              _runban.json().get("updated") == 1
              and _runban2.json().get("already_unbanned") is True
              and _rverify.json().get("updated") == 1
              and _rverify2.json().get("already_verified") is True
              and "no-store" in _runban.headers.get(
                  "cache-control", ""),
              f"{_runban.text[:80]} {_runban2.text[:80]} "
              f"{_rverify.text[:60]} {_rverify2.text[:60]}")
        # 9/10/11 admin reports + ai-suggest honest flags.
        _rfunnel = c.get("/api/admin/reports/funnel",
                         headers=_h9admin,
                         params={"country_code": "SA", "days": 7})
        _rlife = c.get("/api/admin/listings/lifecycle",
                       headers=_h9admin,
                       params={"country_code": "SA", "limit": 5})
        _rlife_bad = c.get("/api/admin/listings/lifecycle",
                           headers=_h9admin,
                           params={"country_code": "XX"})
        _rai = c.get("/api/admin/notifications/ai-suggest",
                     headers=_h9admin)
        _rusage = c.get("/api/admin/ai/usage-report",
                        headers=_h9admin)
        _rfix = c.post("/api/admin/data-integrity/fix",
                       headers=_h9admin)
        check("r16c funnel/lifecycle cc + ai-suggest flags + usage/fix",
              _rfunnel.status_code == 200
              and _rfunnel.json().get("country_code") == "SA"
              and _rlife.status_code == 200
              and _rlife.json().get("country_code") == "SA"
              and _rlife_bad.status_code == 422
              and _rai.status_code == 200
              and "status" in _rai.json()
              and "configured" in _rai.json()
              and _rusage.status_code == 200
              and _rfix.status_code == 410,
              f"{_rfunnel.status_code}/{_rlife.status_code}/"
              f"{_rlife_bad.status_code}/{_rai.text[:80]}/"
              f"{_rusage.status_code}/{_rfix.status_code}")
        # 12 notif read/watches/follow-status/trust.
        async def _notif16c():
            await server.db.notifications.insert_one({
                "id": f"notif16c-{suffix}", "user_id": _uidc,
                "country_code": "SA", "title": "T16c", "body": "B",
                "data": "malformed", "read": False,
                "created_at": _dt8.now(_tz8.utc).isoformat()})
            await server.db.listings.insert_one({
                "id": f"watch16c-{suffix}", "user_id": _uidc2,
                "status": "active", "moderation": "approved",
                "country_code": "SA",
                "title": "Car 0551234567 sale", "price": 10,
                "currency": "SAR", "category": "cars",
                "city": "Riyadh",
                "images": ["https://example.com/a.jpg",
                           "https://example.com/b.jpg"],
                "expires_at": (_dt8.now(_tz8.utc)
                               + _td8(days=30)).isoformat(),
                "created_at": "2026-12-01T00:00:00+00:00"})
            await server.db.watches.insert_one({
                "id": f"w16c-{suffix}", "user_id": _uidc,
                "listing_id": f"watch16c-{suffix}",
                "country_code": "SA",
                "created_at": "2026-12-01T00:00:00+00:00"})
            await server.db.watches.insert_one({
                "id": f"wbad16c-{suffix}", "user_id": _uidc,
                "country_code": "SA"})
        _run9(_notif16c())
        _rread = c.post(f"/api/notifications/notif16c-{suffix}/read",
                        headers=_hc)
        _rread2 = c.post(f"/api/notifications/notif16c-{suffix}/read",
                         headers=_hc)
        _rwatches = c.get("/api/watches", headers=_hc)
        _rfollow = c.get(f"/api/sellers/{_uidc2}/follow-status",
                         headers=_hc)
        _rfollow_self = c.get(f"/api/sellers/{_uidc}/follow-status",
                              headers=_hc)
        _rtrust = c.get("/api/users/me/trust", headers=_hc)
        _rdelwatch = c.delete(f"/api/watches/watch16c-{suffix}",
                              headers=_hc)
        check("r16c notif read conditional/watches slice-mask/follow/trust",
              _rread.json().get("matched") == 1
              and _rread2.json().get("already_read") is True
              and _rwatches.status_code == 200
              and "0551234567" not in _rwatches.text
              and len((_rwatches.json()[0]["listing"]["images"]
                       if _rwatches.json() else [])) == 1
              and _rfollow.json().get("exists") is True
              and _rfollow_self.json().get("following") is False
              and _rtrust.json().get("signals_available") is True
              and _rdelwatch.json().get("deleted") == 1,
              f"{_rread.text[:60]} {_rread2.text[:60]} "
              f"{_rwatches.text[:120]} {_rfollow.text[:60]} "
              f"{_rtrust.text[:80]}")
        # 13/14 seller listings/suggest/search-history explicit all.
        _rseller = c.get(f"/api/sellers/{_uidc2}/listings",
                         params={"country_code": "SA"})
        _rseller_bad = c.get(f"/api/sellers/{_uidc2}/listings",
                             params={"country_code": "XX"})
        _rsuggest = c.get("/api/search/suggest",
                          params={"q": "Car", "country_code": "SA"})
        _rsuggest_bad = c.get("/api/search/suggest",
                              params={"q": "Car",
                                      "country_code": "XX"})
        _rsuggest_long = c.get("/api/search/suggest",
                               params={"q": "x" * 101})
        c.post("/api/search/log", headers=_hc,
               json={"query": f"hist16c{suffix}",
                     "country_code": "SA"})
        _rhist_noall = c.delete("/api/search/history", headers=_hc,
                                json={})
        _rhist_all = c.delete("/api/search/history", headers=_hc,
                              json={"all": True})
        check("r16c seller/suggest cc+q-cap+PII, history explicit all",
              _rseller.status_code == 200
              and "0551234567" not in _rseller.text
              and _rseller_bad.status_code == 422
              and _rsuggest.status_code == 200
              and "0551234567" not in _rsuggest.text
              and _rsuggest_bad.status_code == 422
              and _rsuggest_long.status_code == 422
              and _rhist_noall.status_code == 422
              and _rhist_all.json().get("cleared") == "all",
              f"{_rseller.status_code}/{_rseller_bad.status_code}/"
              f"{_rsuggest.status_code}/{_rsuggest_bad.status_code}/"
              f"{_rsuggest_long.status_code}/"
              f"{_rhist_noall.status_code}/{_rhist_all.text[:60]}")
        # Strong search: token/prefix autocomplete narrows, similar
        # rail widens model+year with nearest area first, EG isolated.
        async def _seed_strong_search():
            def _doc(lid, title, cc="SA", district="", city="الرياض",
                     region="الرياض", year=2020, model="camry"):
                doc = {
                    "id": lid, "title": title, "country_code": cc,
                    "status": "active", "moderation": "approved",
                    "category": "cars", "subcategory": "sedan",
                    "district": district, "city": city, "region": region,
                    "custom_fields": {"brand": "toyota", "model": model,
                                      "year": year},
                    "images": [], "views": 10,
                    "created_at": "2026-12-01T00:00:00+00:00",
                    "updated_at": "2026-12-01T00:00:00+00:00",
                }
                return server.apply_search_index(doc)
            await server.db.listings.insert_many([
                _doc(f"ss-base-{suffix}", f"زبرجد{suffix} كامري",
                     district="الملقا"),
                _doc(f"ss-near-{suffix}", f"زبرجد{suffix} كامري قريبة",
                     district="الملقا"),
                _doc(f"ss-far-{suffix}", f"زبرجد{suffix} كامري بعيدة",
                     city="جدة", region="مكة"),
                _doc(f"ss-plus1-{suffix}", f"زبرجد{suffix} كامري أحدث",
                     district="الملقا", year=2021),
                _doc(f"ss-eg-{suffix}", f"زبرجد{suffix} كامري مصرية",
                     cc="EG", city="القاهرة", region="القاهرة"),
            ])
        asyncio.run(_seed_strong_search())
        _ss_sugg = c.get("/api/search/suggest", params={
            "q": f"زبرجد{suffix} كامري قر", "country_code": "SA"})
        _ss_items = (_ss_sugg.json().get("items")
                     if _ss_sugg.status_code == 200 else [])
        _ss_sim = c.get(f"/api/listings/ss-base-{suffix}/similar",
                        params={"country_code": "SA", "limit": 12})
        _ss_ids = [d.get("id") for d in (_ss_sim.json()
                   if _ss_sim.status_code == 200 else [])
                   if isinstance(d, dict)]
        check("strong search: suggest narrows, similar tier+geo, EG isolated",
              _ss_sugg.status_code == 200
              and _ss_items == [f"زبرجد{suffix} كامري قريبة"]
              and _ss_ids[:3] == [f"ss-near-{suffix}",
                                  f"ss-far-{suffix}",
                                  f"ss-plus1-{suffix}"]
              and f"ss-eg-{suffix}" not in _ss_ids
              and "search_tokens" not in _ss_sim.text
              and "search_prefixes" not in _ss_sim.text,
              f"sugg={_ss_items} sim={_ss_ids[:4]}")
        # 15 listing-drafts DELETE malformed media shape-safe.
        async def _draft16c():
            await server.db.listing_drafts.insert_one({
                "id": f"draft16c-{suffix}", "user_id": _uidc,
                "country_code": "SA", "kind": "create",
                "status": "active", "version": 1,
                "images": "https://example.com/one16c.jpg",
                "videos": [123, None],
                "custom_fields": "malformed",
                "created_at": _dt8.now(_tz8.utc),
                "updated_at": _dt8.now(_tz8.utc),
                "expires_at": _dt8.now(_tz8.utc) + _td8(days=30)})
        _run9(_draft16c())
        _rdraft = c.delete(f"/api/users/me/listing-drafts/draft16c-{suffix}",
                           headers=_hc)
        check("r16c listing-draft delete malformed media shape-safe",
              _rdraft.status_code == 200,
              f"{_rdraft.status_code} {_rdraft.text[:80]}")
        # 16 monitoring cooldown + cron dedupe.
        async def _mon16c():
            # Round16-D separate keys: seed BOTH a manual row (admin
            # cooldown) and a cron row (cron dedupe).
            for _src in ("manual", "cron"):
                await server.db.monitoring_runs.insert_one({
                    "id": f"mon16c-{_src}-{suffix}", "source": _src,
                    "checked_at": _dt8.now(_tz8.utc).isoformat(),
                    "status": "ok", "failed_count": 0,
                    "warning_count": 0, "checks": []})
        _run9(_mon16c())
        _rmon = c.post("/api/admin/monitoring/run", headers=_h9admin)
        _rcronmon = c.get("/api/cron/monitoring", headers={
            "X-Cron-Secret": os.environ["CRON_SECRET"]})
        check("r16c monitoring cooldown 429 + cron dedupe",
              _rmon.status_code == 429
              and _rcronmon.status_code == 200
              and _rcronmon.json().get("deduped") is True,
              f"{_rmon.status_code} {_rcronmon.text[:80]}")
        # Remaining user routes.
        _rresume = c.get("/api/users/me/resume", headers=_hc)
        _rjobapps = c.get("/api/users/me/job-applications",
                          headers=_hc)
        _rapps = c.get(f"/api/listings/watch16c-{suffix}/applications",
                       headers=_hc2)
        _rlocshare = c.get("/api/chat/location-share", headers=_hc)
        _rpricepos = c.get(
            f"/api/listings/watch16c-{suffix}/price-position")
        _rneighbors = c.get(
            f"/api/listings/watch16c-{suffix}/neighbors")
        _rdisc = c.post("/api/listings/discovery-preview",
                        headers=_hc, json={
                            "title": "Preview16c", "category": "cars",
                            "country_code": "SA"})
        # POST90: /api/stories alias retired; listings/stories is it.
        _rstories = c.get("/api/listings/stories",
                          params={"country_code": "SA"})
        _rdeal = c.get(f"/api/admin/seo/deal-post/watch16c-{suffix}",
                       headers=_h9admin)
        check("r16c resume/jobs/apps/locshare/pricepos/neighbors/disc",
              _rresume.status_code in (200, 404)
              and _rjobapps.status_code == 200
              and _rapps.status_code in (200, 403, 404)
              and _rlocshare.status_code == 200
              and _rpricepos.status_code in (200, 404)
              and _rneighbors.status_code in (200, 404)
              and _rdisc.status_code in (200, 422)
              and _rstories.status_code == 200
              and _rdeal.status_code in (200, 404, 422),
              f"{_rresume.status_code}/{_rjobapps.status_code}/"
              f"{_rapps.status_code}/{_rlocshare.status_code}/"
              f"{_rpricepos.status_code}/{_rneighbors.status_code}/"
              f"{_rdisc.status_code}/{_rstories.status_code}/"
              f"{_rdeal.status_code}")
        # Cron digest GET (already claimed today -> no-op shape) +
        # snap callback POST error shape.
        _rdigest = c.get("/api/cron/daily-digest", headers={
            "X-Cron-Secret": os.environ["CRON_SECRET"]})
        _rsnap = c.post("/api/auth/snapchat/callback", json={
            "code": "bad16c", "state": f"nope16c-{suffix}"})
        check("r16c cron digest GET + snap callback POST shape",
              _rdigest.status_code in (200, 409)
              and _rsnap.status_code in (400, 401, 403, 404, 422, 503),
              f"{_rdigest.status_code} {_rsnap.status_code}")
        # Public/meta/SEO remaining routes + buckets/cache.
        _rroot = c.get("/")
        _rtrims = c.get("/api/meta/car-trims", params={
            "brand": "Toyota", "model": "Camry"})
        _rphones = c.get("/api/meta/phone-models",
                         params={"brand": "Apple"})
        _rvariants = c.get("/api/meta/phone-variants", params={
            "brand": "Apple", "model": "iPhone 15"})
        _rlifecycle_meta = c.get("/api/meta/lifecycle",
                                 params={"country_code": "SA"})
        _rrobots = c.get("/api/robots.txt")
        _rllms = c.get("/llms-full.txt")
        check("r16c root/meta/lifecycle/robots/llms-full buckets",
              _rroot.status_code == 200
              and _rtrims.status_code == 200
              and _rphones.status_code == 200
              and _rvariants.status_code == 200
              and _rlifecycle_meta.status_code == 200
              and _rrobots.status_code == 200
              and "Sitemap" in _rrobots.text
              and _rllms.status_code == 200
              and "x-ratelimit-limit" in _rllms.headers,
              f"{_rroot.status_code}/{_rtrims.status_code}/"
              f"{_rphones.status_code}/{_rvariants.status_code}/"
              f"{_rlifecycle_meta.status_code}/{_rrobots.status_code}/"
              f"{_rllms.status_code}")
        _wk_status = []
        for _wk_url in ("/openapi.json",
                   "/.well-known/public-openapi.json",
                   "/.well-known/ai-catalog.json",
                   "/.well-known/agent-skills/index.json",
                   "/.well-known/agent-skills/public-listing-search/SKILL.md",
                   "/.well-known/oauth-protected-resource",
                   "/docs/api", "/.well-known/assetlinks.json",
                   "/.well-known/apple-app-site-association"):
            _wk_status.append(c.get(_wk_url).status_code)
        _rdeep = c.get("/api/seo/deep-links")
        _rcompare = c.get("/api/seo/compare")
        check("r16c well-known/openapi/docs/deep-links/compare",
              all(_st in (200, 404) for _st in _wk_status)
              and _rdeep.status_code == 200
              and _rcompare.status_code == 200,
              f"{_wk_status} {_rdeep.status_code}/"
              f"{_rcompare.status_code}")
        _sm_status = []
        for _sm_url in ("/api/sitemap.xml", "/api/sitemaps/static.xml",
                   "/api/sitemaps/landings/1.xml",
                   "/sitemaps/landings/1.xml",
                   "/api/sitemaps/listings/1.xml",
                   "/sitemaps/listings/1.xml",
                   "/api/sitemaps/listings-index/1.xml",
                   "/sitemaps/listings-index/1.xml"):
            _sm_status.append(c.get(_sm_url).status_code)
        check("r16c sitemap family routes",
              all(_st in (200, 404) for _st in _sm_status),
              f"{_sm_status}")
        # 17 SEO landings cc mismatch/404 no-store/guide caps.
        _rguide = c.get("/guides/car-inspection",
                        headers={"User-Agent": "Googlebot"})
        _rguides = c.get("/api/seo/guides")
        _rguide_data = c.get("/api/seo/guide",
                             params={"slug": "car-inspection"})
        _rguide_long = c.get("/guides/" + "x" * 201,
                             headers={"User-Agent": "Googlebot"})
        _rcity_model = c.get(
            "/city/nope16c/model/cars/toyota/camry",
            headers={"User-Agent": "Googlebot"})
        _rcity_jobs = c.get("/city/nope16c/jobs/healthcare",
                            headers={"User-Agent": "Googlebot"})
        _rcity_market = c.get(
            "/city/nope16c/market/cars/toyota/camry",
            headers={"User-Agent": "Googlebot"})
        _rcat_badcc = c.get("/category/cars",
                            params={"country_code": "XX"},
                            headers={"User-Agent": "Googlebot"})
        check("r16c guides + landing 404 no-store + cc mismatch",
              _rguide.status_code == 200
              and _rguides.status_code == 200
              and _rguide_data.status_code == 200
              and _rguide_long.status_code == 404
              and _rcity_model.status_code == 404
              and _rcity_jobs.status_code == 404
              and _rcity_market.status_code == 404
              and "no-store" in _rcity_model.headers.get(
                  "cache-control", "")
              and _rcat_badcc.status_code == 404,
              f"{_rguide.status_code}/{_rguides.status_code}/"
              f"{_rguide_data.status_code}/{_rguide_long.status_code}/"
              f"{_rcity_model.status_code}/{_rcity_jobs.status_code}/"
              f"{_rcity_market.status_code}/{_rcat_badcc.status_code}")
        # ============================================================
        # Round 16-D re-review: email step-up, verify binding,
        # OPTIONS/health-HEAD exemption, monitoring source keys,
        # digest fencing, seller-banned guard, live scrub, bid/
        # delete race, cars detail-on-expand contract.
        # ============================================================
        _ropt = c.options("/api/auth/me", headers={
            "Origin": "https://alhraj.online",
            "Access-Control-Request-Method": "GET"})
        _rhead = c.head("/health")
        _rhead2 = c.head("/api/health")
        check("r16d OPTIONS + health HEAD rate-limit exempt",
              _ropt.status_code in (200, 204, 405)
              and "x-ratelimit-limit" not in _ropt.headers
              and _rhead.status_code == 200
              and "x-ratelimit-limit" not in _rhead.headers
              and _rhead2.status_code == 200
              and "x-ratelimit-limit" not in _rhead2.headers,
              f"{_ropt.status_code}/{_rhead.status_code}/{_rhead2.status_code}")
        _rd = _reg9("r16d")
        _hd = _hdr9(_rd)
        _uid_d = _rd.json()["user"]["id"]
        _email_d = _rd.json()["user"]["email"]
        _rlogin2 = c.post("/api/auth/login", json={
            "email": _email_d, "password": "StrongPass@123"})
        c.cookies.clear()
        _h_other = _hdr9(_rlogin2)
        _new_email = f"smoke16d_new_{suffix}@example.com"
        _r_no_step = c.put("/api/users/me", headers=_hd,
                           json={"email": _new_email})
        _r_bad_step = c.put("/api/users/me", headers=_hd, json={
            "email": _new_email, "current_password": "WrongPass@123"})
        check("r16d email change requires step-up",
              _r_no_step.status_code == 403
              and _r_bad_step.status_code == 403,
              f"{_r_no_step.status_code}/{_r_bad_step.status_code}")
        async def _seed_old_token():
            await server.db.email_verify_tokens.insert_one({
                "token": f"old16d-{suffix}", "user_id": _uid_d,
                "email": _email_d,
                "expires_at": _dt2.now(_tz2.utc) + _td2(hours=1),
                "created_at": _dt2.now(_tz2.utc)})
        asyncio.run(_seed_old_token())
        _r_step = c.put("/api/users/me", headers=_hd, json={
            "email": _new_email, "current_password": "StrongPass@123"})
        c.cookies.clear()
        _r_me_cur = c.get("/api/auth/me", headers=_hd)
        _r_me_other = c.get("/api/auth/me", headers=_h_other)
        check("r16d email change ok, other sessions revoked, current kept",
              _r_step.status_code == 200
              and _r_step.json().get("email") == _new_email
              and _r_step.json().get("email_verified") is False
              and _r_me_cur.status_code == 200
              and _r_me_other.status_code == 401,
              f"{_r_step.status_code} {_r_me_cur.status_code}/"
              f"{_r_me_other.status_code}")
        _r_old_tok = c.get("/api/auth/verify-email",
                           params={"token": f"old16d-{suffix}"})
        async def _seed_bound_token():
            await server.db.email_verify_tokens.insert_one({
                "token": f"new16d-{suffix}", "user_id": _uid_d,
                "email": _new_email,
                "expires_at": _dt2.now(_tz2.utc) + _td2(hours=1),
                "created_at": _dt2.now(_tz2.utc)})
        asyncio.run(_seed_bound_token())
        _r_new_tok = c.get("/api/auth/verify-email",
                           params={"token": f"new16d-{suffix}"})
        check("r16d verify token binds email (old link dead, bound ok)",
              _r_old_tok.status_code == 400
              and _r_new_tok.status_code == 200,
              f"{_r_old_tok.status_code}/{_r_new_tok.status_code}")
        async def _r16d_db():
            out = {}
            now = _dt2.now(_tz2.utc)
            # Monitoring source keys + future clamp.
            await server.db.monitoring_runs.delete_many(
                {"id": {"$in": [f"mon16d-manual-{suffix}",
                                f"mon16d-cron-{suffix}"]}})
            await server.db.monitoring_runs.insert_one({
                "id": f"mon16d-manual-{suffix}", "source": "manual",
                "checked_at": now.isoformat(), "status": "healthy"})
            _cron_before_age, _cron_before = \
                await server._monitoring_last_run_age_seconds("cron")
            out["manual_age"], _ = \
                await server._monitoring_last_run_age_seconds("manual")
            out["cron_age_after_manual"], _cron_after = \
                await server._monitoring_last_run_age_seconds("cron")
            out["cron_unchanged_by_manual"] = (
                (_cron_before or {}).get("id")
                == (_cron_after or {}).get("id"))
            await server.db.monitoring_runs.insert_one({
                "id": f"mon16d-cron-{suffix}", "source": "cron",
                "checked_at": (now + _td2(seconds=30)).isoformat(),
                "status": "healthy"})
            out["cron_age_future"], _ = \
                await server._monitoring_last_run_age_seconds("cron")
            await server.db.monitoring_runs.delete_many(
                {"id": {"$in": [f"mon16d-manual-{suffix}",
                                f"mon16d-cron-{suffix}"]}})
            # Digest fencing.
            tok = await server._claim_daily_digest(
                server.db, "2099-03-04")
            out["fence_wrong_complete"] = \
                await server._complete_daily_digest(
                    server.db, "2099-03-04", "wrong-token")
            out["fence_wrong_release"] = \
                await server._release_daily_digest(
                    server.db, "2099-03-04", "wrong-token")
            out["fence_release"] = await server._release_daily_digest(
                server.db, "2099-03-04", tok)
            # Seller-banned missing-id guard terminates + progresses.
            await server.db.listings.insert_one({
                "user_id": f"banned16d-{suffix}", "seller_banned": False,
                "title": "no id row", "created_at": now.isoformat()})
            out["banned_modified"] = await server._sync_seller_banned(
                f"banned16d-{suffix}", True)
            row = await server.db.listings.find_one(
                {"user_id": f"banned16d-{suffix}"})
            out["banned_row"] = bool(row and row.get("seller_banned"))
            await server.db.listings.delete_many(
                {"user_id": f"banned16d-{suffix}"})
            # Live-location scrub only when share not live.
            live_id, dead_id = f"live16d-{suffix}", f"dead16d-{suffix}"
            await server.db.location_shares.insert_many([
                {"id": live_id, "active": True,
                 "expires_at": now + _td2(minutes=10),
                 "lat": 1.0, "lng": 2.0},
                {"id": dead_id, "active": False,
                 "expires_at": now + _td2(minutes=10),
                 "lat": 3.0, "lng": 4.0}])
            msgs = [
                {"location": {"lat": 1.0, "lng": 2.0,
                              "live_share_id": live_id,
                              "expires_at": (now - _td2(minutes=1)).isoformat()}},
                {"location": {"lat": 3.0, "lng": 4.0,
                              "live_share_id": dead_id,
                              "expires_at": (now + _td2(minutes=10)).isoformat()}}]
            await server._scrub_expired_live_locations(msgs)
            out["live_kept"] = msgs[0]["location"]["lat"] == 1.0
            out["dead_scrubbed"] = msgs[1]["location"]["lat"] is None
            await server.db.location_shares.delete_many(
                {"id": {"$in": [live_id, dead_id]}})
            # Bid insert vs deleting listing.
            await server.db.listings.insert_many([
                {"id": f"bid16d-del-{suffix}", "status": "deleting",
                 "user_id": _uid_d},
                {"id": f"bid16d-live-{suffix}", "status": "active",
                 "user_id": _uid_d}])
            out["bid_deleting"] = \
                await server._insert_bid_if_listing_live(
                    {"id": f"b16d-1-{suffix}",
                     "listing_id": f"bid16d-del-{suffix}",
                     "user_id": _uid_d, "amount": 10},
                    expect_status="active")
            out["bid_live"] = await server._insert_bid_if_listing_live(
                {"id": f"b16d-2-{suffix}",
                 "listing_id": f"bid16d-live-{suffix}",
                 "user_id": _uid_d, "amount": 10},
                expect_status="active")
            out["bid_orphan"] = await server.db.bids.count_documents(
                {"id": f"b16d-1-{suffix}"})
            await server.db.bids.delete_many(
                {"listing_id": {"$in": [f"bid16d-del-{suffix}",
                                        f"bid16d-live-{suffix}"]}})
            await server.db.listings.delete_many(
                {"id": {"$in": [f"bid16d-del-{suffix}",
                                f"bid16d-live-{suffix}"]}})
            # Stale deleting claim reclaimable; fresh claim 409s.
            await server.db.listings.insert_many([
                {"id": f"del16d-stale-{suffix}", "status": "deleting",
                 "user_id": _uid_d, "title": "stale", "images": [],
                 "delete_claim": "old", "delete_prev_status": "active",
                 "delete_claim_at": now - _td2(minutes=30)},
                {"id": f"del16d-fresh-{suffix}", "status": "deleting",
                 "user_id": _uid_d, "title": "fresh", "images": [],
                 "delete_claim": "new", "delete_prev_status": "active",
                 "delete_claim_at": now}])
            return out
        _d = asyncio.run(_r16d_db())
        check("r16d monitoring manual/cron keys + future clamp",
              _d["manual_age"] is not None and _d["manual_age"] < 60
              and _d["cron_unchanged_by_manual"]
              and _d["cron_age_future"] == 0,
              f"{_d['manual_age']}/{_d['cron_age_after_manual']}/"
              f"{_d['cron_age_future']}")
        check("r16d digest fencing wrong-token complete/release refused",
              _d["fence_wrong_complete"] is False
              and _d["fence_wrong_release"] is False
              and _d["fence_release"] is True, f"{_d}")
        check("r16d seller-banned missing-id loop guard",
              _d["banned_modified"] >= 1 and _d["banned_row"], f"{_d}")
        check("r16d live-location scrub only when share not live",
              _d["live_kept"] and _d["dead_scrubbed"], f"{_d}")
        check("r16d bid insert conditional on listing live",
              _d["bid_deleting"] is False and _d["bid_live"] is True
              and _d["bid_orphan"] == 0, f"{_d}")
        _r_del_stale = c.delete(f"/api/listings/del16d-stale-{suffix}",
                                headers=_hd)
        _r_del_fresh = c.delete(f"/api/listings/del16d-fresh-{suffix}",
                                headers=_hd)
        check("r16d deleting claim expiry reclaim, fresh claim 409",
              _r_del_stale.status_code == 200
              and _r_del_fresh.status_code == 409,
              f"{_r_del_stale.status_code}/{_r_del_fresh.status_code}")
        async def _cleanup16d():
            await server.db.listings.delete_many(
                {"id": f"del16d-fresh-{suffix}"})
        asyncio.run(_cleanup16d())
        # Cars: summary list vs detail records/share token.
        _r_car = c.post("/api/users/me/cars", headers=_hd, json={
            "payload": {"brand": "Toyota", "model": "Camry",
                        "year": 2022}})
        _car_id = (_r_car.json() or {}).get("id", "")
        c.post(f"/api/users/me/cars/{_car_id}/records", headers=_hd,
               json={"payload": {"kind": "service",
                                 "title": "oil16d", "date": "2026-01-01"}})
        c.put(f"/api/users/me/cars/{_car_id}/share", headers=_hd,
              json={"enabled": True})
        _r_cars = c.get("/api/users/me/cars", headers=_hd)
        _summary = ((_r_cars.json() or {}).get("cars") or [{}])[0]
        _r_detail = c.get(f"/api/users/me/cars/{_car_id}", headers=_hd)
        _detail = _r_detail.json() or {}
        check("r16d cars summary stripped, detail has records+token",
              _r_car.status_code == 200 and bool(_car_id)
              and "records" not in _summary
              and not (_summary.get("share") or {}).get("token")
              and len(_detail.get("records") or []) == 1
              and bool((_detail.get("share") or {}).get("token")),
              f"{_r_car.status_code} summary={sorted(_summary)} "
              f"detail_records={len(_detail.get('records') or [])}")
        c.cookies.clear()


        # ============================================================
        # Slice A (competitor gap batch 1): not-interested/hide
        # listing + notification mutes (listing/seller/search).
        # ============================================================
        _, h_hider = register2("Smoke Hider", "smoke_hider",
                               f"50{suffix[1:8]}", "SA")
        _, h_hseller = register2("Smoke HideSeller", "smoke_hseller",
                                 f"51{suffix[1:8]}", "SA")
        _, h_hother = register2("Smoke HideOther", "smoke_hother",
                                f"55{suffix[1:8]}", "SA")
        hider_id = me_id(h_hider) if h_hider else None
        hseller_id = me_id(h_hseller) if h_hseller else None
        hm_token = f"HM{suffix[:6]}"
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE إخفاء {hm_token}", 44000),
                   headers=h_hseller) if h_hseller else None
        hm_lid = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        r = c.post("/api/listings",
                   json=car_payload(f"SMOKE إخفاء ذاتي {hm_token}", 45000),
                   headers=h_hider) if h_hider else None
        hm_own = r.json().get("id") if r is not None and \
            r.status_code == 200 else None
        check("sliceA hide/mute: setup users+listings",
              bool(hider_id and hseller_id and hm_lid and hm_own),
              f"hider={hider_id} seller={hseller_id} lid={hm_lid}")
        if hider_id and hseller_id and hm_lid and hm_own:
            def hm_search(headers):
                kw = {"headers": headers} if headers else {}
                r = c.get("/api/listings", params={
                    "category": "cars", "country_code": "SA",
                    "q": hm_token}, **kw)
                return [i.get("id") for i in r.json().get("items", [])] \
                    if r.status_code == 200 else ["<err>"]

            r_anon = c.post(f"/api/hidden-listings/{hm_lid}")
            c.cookies.clear()
            r_hide = c.post(f"/api/hidden-listings/{hm_lid}",
                            headers=h_hider)
            r_hide2 = c.post(f"/api/hidden-listings/{hm_lid}",
                             headers=h_hider)
            r_check = c.get(f"/api/hidden-listings/{hm_lid}/check",
                            headers=h_hider)
            r_list = c.get("/api/hidden-listings", headers=h_hider)
            check("sliceA hide: anon 401, hide+idempotent, check, list",
                  r_anon.status_code == 401
                  and r_hide.status_code == 200
                  and r_hide.json().get("hidden") is True
                  and r_hide2.status_code == 200
                  and r_check.json().get("hidden") is True
                  and hm_lid in [i.get("id") for i in
                                 r_list.json().get("items", [])]
                  and "contact_phone" not in r_list.text,
                  f"anon={r_anon.status_code} hide={r_hide.status_code}")
            r_rec = c.get("/api/listings/recommended", params={
                "country_code": "SA", "limit": 20}, headers=h_hider)
            r_disc = c.get("/api/discovery/listings", params={
                "country_code": "SA", "q": hm_token, "limit": 50},
                headers=h_hider)
            c.cookies.clear()
            r_disc_anon = c.get("/api/discovery/listings", params={
                "country_code": "SA", "q": hm_token, "limit": 50})
            r_detail = c.get(f"/api/listings/{hm_lid}",
                             headers=h_hider)
            check("sliceA hide: excluded search/recommended/discovery "
                  "for hider only, anon+other+detail unaffected",
                  hm_lid not in hm_search(h_hider)
                  and hm_own in hm_search(h_hider)
                  and hm_lid in hm_search(None)
                  and hm_lid in hm_search(h_hother)
                  and hm_lid not in [i.get("id") for i in
                                     r_rec.json().get("items", [])]
                  and hm_lid not in [i.get("id") for i in
                                     r_disc.json().get("items", [])]
                  and hm_lid in [i.get("id") for i in
                                 r_disc_anon.json().get("items", [])]
                  and r_detail.status_code == 200,
                  f"disc={r_disc.status_code} "
                  f"disc_anon={r_disc_anon.status_code} "
                  f"detail={r_detail.status_code}")
            r_own = c.post(f"/api/hidden-listings/{hm_own}",
                           headers=h_hider)
            r_unk = c.post("/api/hidden-listings/no-such-listing",
                           headers=h_hider)
            r_xc = c.post(f"/api/hidden-listings/{hm_lid}",
                          params={"country_code": "EG"},
                          headers=h_hider)
            check("sliceA hide: own 400, unknown 404, cross-country 409",
                  r_own.status_code == 400
                  and r_unk.status_code == 404
                  and r_xc.status_code == 409,
                  f"own={r_own.status_code} unk={r_unk.status_code} "
                  f"xc={r_xc.status_code}")

            # Mutes: listing + seller + saved search CRUD/validation.
            r_ss = c.post("/api/search/save", json={
                "q": hm_token, "category": "cars",
                "country_code": "SA"}, headers=h_hider)
            hm_sid = r_ss.json().get("id") \
                if r_ss.status_code == 200 else None
            mute_results = {}
            for scope, target in (("listing", hm_lid),
                                  ("seller", hseller_id),
                                  ("search", hm_sid)):
                if target:
                    mute_results[scope] = c.post(
                        "/api/notification-mutes", json={
                            "scope": scope, "target_id": target},
                        headers=h_hider)
            r_mutes = c.get("/api/notification-mutes",
                            headers=h_hider)
            r_mstatus = c.get(
                f"/api/notification-mutes/seller/{hseller_id}",
                headers=h_hider)
            check("sliceA mute: listing+seller+search create, "
                  "status, list",
                  bool(hm_sid)
                  and all(r.status_code == 200
                          and r.json().get("muted") is True
                          for r in mute_results.values())
                  and len(mute_results) == 3
                  and r_mutes.json().get("total") == 3
                  and r_mstatus.json().get("muted") is True,
                  f"sid={hm_sid} total="
                  f"{r_mutes.json().get('total')}")
            r_bad_scope = c.post("/api/notification-mutes", json={
                "scope": "bogus", "target_id": hm_lid},
                headers=h_hider)
            r_self_mute = c.post("/api/notification-mutes", json={
                "scope": "seller", "target_id": hider_id},
                headers=h_hider)
            r_foreign = c.post("/api/notification-mutes", json={
                "scope": "search", "target_id": hm_sid},
                headers=h_hother) if hm_sid else None
            r_anon_mute = c.post("/api/notification-mutes", json={
                "scope": "listing", "target_id": hm_lid})
            c.cookies.clear()
            check("sliceA mute: bad scope 422, self 400, foreign "
                  "search 404, anon 401",
                  r_bad_scope.status_code == 422
                  and r_self_mute.status_code == 400
                  and r_foreign is not None
                  and r_foreign.status_code == 404
                  and r_anon_mute.status_code == 401,
                  f"scope={r_bad_scope.status_code} "
                  f"self={r_self_mute.status_code} "
                  f"foreign={r_foreign.status_code if r_foreign else '-'}")

            # Mute honoured by senders: baseline comment from the
            # other user notifies the hider; a comment from the
            # muted seller on the hider's listing must not.
            base_text = f"تعليق أساسي {hm_token}"
            c.post(f"/api/listings/{hm_own}/comments",
                   json={"text": base_text}, headers=h_hother)
            items = wait_notifs(
                h_hider,
                lambda ns: any(base_text in (n.get("body") or "")
                               for n in ns))
            baseline_ok = any(base_text in (n.get("body") or "")
                              for n in items)
            muted_text = f"تعليق مكتوم {hm_token}"
            c.post(f"/api/listings/{hm_own}/comments",
                   json={"text": muted_text}, headers=h_hseller)
            items = wait_notifs(
                h_hider,
                lambda ns: any(muted_text in (n.get("body") or "")
                               for n in ns), tries=15)
            check("sliceA mute: sender honoured (baseline notifies, "
                  "muted seller silent)",
                  baseline_ok
                  and not any(muted_text in (n.get("body") or "")
                              for n in items),
                  f"baseline={baseline_ok} notifs={len(items)}")

            # Unmute + unhide restore, both idempotent.
            r_unmute = c.delete(
                f"/api/notification-mutes/seller/{hseller_id}",
                headers=h_hider)
            r_unmute2 = c.delete(
                f"/api/notification-mutes/seller/{hseller_id}",
                headers=h_hider)
            r_unhide = c.delete(f"/api/hidden-listings/{hm_lid}",
                                headers=h_hider)
            r_unhide2 = c.delete(f"/api/hidden-listings/{hm_lid}",
                                 headers=h_hider)
            check("sliceA unmute+unhide restore feed, idempotent",
                  r_unmute.status_code == 200
                  and r_unmute2.status_code == 200
                  and r_unhide.status_code == 200
                  and r_unhide.json().get("deleted") is True
                  and r_unhide2.json().get("deleted") is False
                  and hm_lid in hm_search(h_hider),
                  f"unmute={r_unmute.status_code} "
                  f"unhide={r_unhide.status_code}")
            c.cookies.clear()



        # ============================================================
        # Slice B (competitor gap batch 1): chat scam warnings +
        # safety centre.
        # ============================================================
        _, h_scammer = register2("Smoke Scammer", "smoke_scammer",
                                 f"52{suffix[1:8]}", "SA")
        _, h_victim = register2("Smoke Victim", "smoke_victim",
                                f"53{suffix[1:8]}", "SA")
        scammer_id = me_id(h_scammer) if h_scammer else None
        victim_id = me_id(h_victim) if h_victim else None
        check("sliceB safety: setup users",
              bool(scammer_id and victim_id),
              f"scammer={scammer_id} victim={victim_id}")
        if scammer_id and victim_id:
            r_scam = c.post("/api/chat/send", json={
                "receiver_id": victim_id,
                "text": "ادفع عربون من رابط الدفع "
                        "https://pay-x.com/checkout وارسل رمز التحقق "
                        "وامسح رمز QR"}, headers=h_scammer)
            check("sliceB chat: scam link+OTP send BLOCKED (owner law)",
                  r_scam.status_code == 422
                  and "chat_message_blocked" in r_scam.text,
                  f"status={r_scam.status_code} {r_scam.text[:160]}")
            r_scam = c.post("/api/chat/send", json={
                "receiver_id": victim_id,
                "text": "ادفع عربون مقدما وامسح رمز QR عند الاستلام"},
                headers=h_scammer)
            scam = r_scam.json() if r_scam.status_code == 200 else {}
            check("sliceB chat: warn-only QR+advance flagged, sent",
                  r_scam.status_code == 200
                  and set(scam.get("safety_warning_codes") or []) == {
                      "qr_code", "advance_payment"},
                  f"status={r_scam.status_code} "
                  f"codes={scam.get('safety_warning_codes')}")
            r_benign = c.post("/api/chat/send", json={
                "receiver_id": scammer_id,
                "text": "مرحبا، هل السلعة متاحة؟ كم السعر النهائي؟"},
                headers=h_victim)
            check("sliceB chat: benign message unflagged",
                  r_benign.status_code == 200
                  and r_benign.json().get("safety_warnings") == []
                  and r_benign.json().get(
                      "safety_warning_codes") == [],
                  f"status={r_benign.status_code}")
            convo_id = scam.get("convo_id")
            r_convos = c.get("/api/chat/conversations",
                             headers=h_victim)
            convo = next((x for x in r_convos.json()
                          if x.get("id") == convo_id), {}) \
                if r_convos.status_code == 200 else {}
            r_hist = c.get(f"/api/chat/messages/{convo_id}",
                           headers=h_victim)
            hist = r_hist.json() if r_hist.status_code == 200 else []
            if isinstance(hist, dict):
                hist = hist.get("messages") or []
            check("sliceB chat: flags on conversation + history",
                  set(convo.get("safety_warning_codes") or []) == {
                      "qr_code", "advance_payment"}
                  and convo.get("safety_warning_count") == 2
                  and any(m.get("id") == scam.get("id")
                          and m.get("safety_warning_codes")
                          for m in hist),
                  f"convo={convo.get('safety_warning_codes')}")
            # Banner report button path: receiver reports the
            # flagged message; duplicate report is idempotent.
            r_rep = c.post(
                f"/api/chat/messages/{scam.get('id')}/report",
                json={"reason": "scam_safety_warning:advance_payment"},
                headers=h_victim)
            r_rep2 = c.post(
                f"/api/chat/messages/{scam.get('id')}/report",
                json={"reason": "scam_safety_warning:advance_payment"},
                headers=h_victim)
            check("sliceB chat: flagged message report + dedupe",
                  r_rep.status_code == 200
                  and r_rep.json().get("success") is True
                  and r_rep2.status_code == 200
                  and r_rep2.json().get("duplicate") is True,
                  f"rep={r_rep.status_code}/{r_rep2.status_code}")
            c.cookies.clear()

        r_safety_ar = c.get("/api/static-pages/safety")
        r_safety_en = c.get("/api/static-pages/safety?lang=en")
        r_safety_404 = c.get("/api/static-pages/nope-safety")
        r_static_map = c.get("/sitemaps/static.xml")
        check("sliceB safety centre: static page ar+en, sitemap",
              r_safety_ar.status_code == 200
              and r_safety_ar.json().get("title") == "مركز السلامة"
              and "ملاحظات حسب الدولة" in (
                  r_safety_ar.json().get("body") or "")
              and r_safety_en.status_code == 200
              and r_safety_en.json().get("title") == "Safety Centre"
              and r_safety_404.status_code == 404
              and r_static_map.status_code == 200
              and "/safety" in r_static_map.text,
              f"ar={r_safety_ar.status_code} "
              f"en={r_safety_en.status_code} "
              f"map={r_static_map.status_code}")
        c.cookies.clear()

        # ============================================================
        # Slice C (competitor gap batch 1): trust filters +
        # individual/trader visible split.
        # ============================================================
        _, h_cind = register2("Smoke CInd", "smoke_cind",
                              f"54{suffix[1:8]}", "SA")
        _, h_cshop = register2("Smoke CShop", "smoke_cshop",
                               f"56{suffix[1:8]}", "SA")
        cind_id = me_id(h_cind) if h_cind else None
        cshop_id = me_id(h_cshop) if h_cshop else None
        ctok = f"slicec{suffix}"
        def c_img(uid):
            return (f"https://res.cloudinary.com/smokecloud/image/"
                    f"upload/v1/listings/{uid}/c.jpg")
        if cshop_id:
            c.put("/api/users/me/storefront", json={
                "store_name": f"معرض الثقة {ctok}",
                "store_description": "سيارات"},
                headers=h_cshop)
            # Identity-verify the shop (admin) + phone/email signals
            # so min_trust=contact_verified is reachable.
            c.put(f"/api/admin/users/{cshop_id}/identity-verification",
                  json={"verified": True, "expires_days": 365,
                        "method": "admin_review"}, headers=h_admin)
            async def _c_signals():
                await server.db.users.update_one(
                    {"id": cshop_id},
                    {"$set": {"phone_verified": True,
                              "email_verified": True}})
            asyncio.run(_c_signals())

        def c_post(headers, title, price, cf_extra=None, **extra):
            body = car_payload(title, price, **extra)
            if cf_extra:
                body["custom_fields"].update(cf_extra)
            r = c.post("/api/listings", json=body, headers=headers)
            return r.json().get("id") if r.status_code == 200 else None

        c_ind = c_post(h_cind, f"SMOKE {ctok} فرد", 44000,
                       images=[c_img(cind_id)]) if cind_id else None
        c_decl = c_post(h_cind, f"SMOKE {ctok} معرض", 45000,
                        cf_extra={"seller_type": "dealer"},
                        images=[c_img(cind_id)]) if cind_id else None
        c_shop = c_post(h_cshop, f"SMOKE {ctok} متجر", 46000,
                        images=[c_img(cshop_id)]) if cshop_id else None
        c_sym = c_post(h_cind, f"SMOKE {ctok} رمزي", 1) if cind_id \
            else None
        check("sliceC trust filters: setup users+listings",
              bool(cind_id and cshop_id and c_ind and c_decl
                   and c_shop and c_sym),
              f"ind={c_ind} decl={c_decl} shop={c_shop} sym={c_sym}")
        if c_ind and c_decl and c_shop and c_sym:
            def c_search(**params):
                r = c.get("/api/listings", params={
                    "country_code": "SA", "q": ctok, **params})
                items = r.json().get("items", []) \
                    if r.status_code == 200 else []
                return r, {i.get("id"): i for i in items}

            _, c_all = c_search()
            check("sliceC card seller_type: individual/declared/"
                  "storefront trader + basis",
                  c_all.get(c_ind, {}).get("seller_type")
                  == "individual"
                  and c_all.get(c_decl, {}).get("seller_type")
                  == "trader"
                  and c_all.get(c_decl, {}).get("seller_type_basis")
                  == ["declared"]
                  and c_all.get(c_shop, {}).get("seller_type")
                  == "trader"
                  and "storefront" in (
                      c_all.get(c_shop, {}).get(
                          "seller_type_basis") or []),
                  f"types={[(k, v.get('seller_type')) for k, v in c_all.items()]}")
            r_tr, c_tr = c_search(seller_type="trader")
            r_in, c_in = c_search(seller_type="individual")
            check("sliceC seller_type filter both ways + total",
                  set(c_tr) == {c_decl, c_shop}
                  and r_tr.json().get("total") == 2
                  and set(c_in) == {c_ind, c_sym}
                  and r_in.json().get("total") == 2,
                  f"trader={sorted(c_tr)} ind={sorted(c_in)}")
            _, c_ver = c_search(verified_only="true")
            _, c_mt = c_search(min_trust="contact_verified")
            check("sliceC verified_only + min_trust tier",
                  set(c_ver) == {c_shop}
                  and set(c_mt) == {c_shop},
                  f"verified={sorted(c_ver)} min_trust={sorted(c_mt)}")
            _, c_rp = c_search(has_real_price="true")
            _, c_ph = c_search(photo_only="true")
            check("sliceC has_real_price excludes symbolic, "
                  "photo_only excludes photoless",
                  c_sym not in c_rp and c_ind in c_rp
                  and c_sym not in c_ph and c_ind in c_ph,
                  f"real={sorted(c_rp)} photo={sorted(c_ph)}")
            r_bad1 = c.get("/api/listings", params={
                "country_code": "SA", "seller_type": "dealer"})
            # POST90: legacy /api/search retired; /api/listings
            # carries the same seller-filter validation + filters.
            r_bad2 = c.get("/api/listings", params={
                "q": ctok, "country_code": "SA",
                "min_trust": "gold"})
            r_s = c.get("/api/listings", params={
                "q": ctok, "country_code": "SA",
                "verified_only": "true"})
            c_s_ids = {i.get("id") for i in r_s.json().get(
                "items", [])} if r_s.status_code == 200 else set()
            check("sliceC bad enums 422, listings honours filters",
                  r_bad1.status_code == 422
                  and r_bad2.status_code == 422
                  and c_s_ids == {c_shop},
                  f"bad={r_bad1.status_code}/{r_bad2.status_code} "
                  f"search={sorted(c_s_ids)}")
            c.cookies.clear()

        # ============================================================
        # Batch2 slice A: decision numbers + declared condition +
        # valuation/days-to-sell + seller response time.
        # ============================================================
        from datetime import datetime as _dtb2, timedelta as _tdb2
        from datetime import timezone as _tzb2
        _nowb2 = _dtb2.now(_tzb2.utc)
        btok = f"decb2{suffix}"
        bcity = "عرعر"  # real SA city, unused elsewhere in smoke
        _, h_dec = register2("Smoke Decision", "smoke_decision",
                             f"57{suffix[1:8]}", "SA")
        dec_id = me_id(h_dec) if h_dec else None
        dec_body = car_payload(f"SMOKE {btok} فابريكا", 52000, city=bcity)
        dec_body["custom_fields"].update({
            "paint_status": "factory_paint",
            "accident_history": "none",
            "inspection_status": "recent",
            "down_payment": 10000, "monthly_installment": 2000,
            "installment_months": 24})
        r_dec = c.post("/api/listings", json=dec_body,
                       headers=h_dec) if h_dec else None
        dec_lid = r_dec.json().get("id") if r_dec is not None and \
            r_dec.status_code == 200 else None
        check("batch2 subject listing with decision fields accepted",
              bool(dec_id and dec_lid),
              f"{r_dec.status_code if r_dec else 'no-user'} "
              f"{r_dec.text[:160] if r_dec else ''}")
        if dec_id and dec_lid:
            async def _seed_b2():
                rows = []
                for i in range(8):
                    rows.append({
                        "id": f"{btok}-comp{i}",
                        "user_id": f"{btok}-comp-seller{i}",
                        "country_code": "SA",
                        "title": f"SMOKE {btok} comp{i}",
                        "description": "وصف", "price": 40000 + i * 2000,
                        "currency": "ر.س", "currency_code": "SAR",
                        "category": "cars", "subcategory": "cars_used",
                        "city": bcity, "images": [], "image_count": 0,
                        "status": "active", "moderation": "approved",
                        "created_at": _nowb2.isoformat(),
                        "expires_at": (_nowb2 + _tdb2(days=30)).isoformat(),
                        "custom_fields": {},
                        "search_blob": f"{btok} comp{i}"})
                    rows.append({
                        "id": f"{btok}-sold{i}",
                        "user_id": f"{btok}-sold-seller{i}",
                        "country_code": "SA",
                        "title": f"SMOKE {btok} sold{i}",
                        "description": "وصف", "price": 45000,
                        "currency": "ر.س", "currency_code": "SAR",
                        "category": "cars", "subcategory": "cars_used",
                        "city": bcity, "images": [], "image_count": 0,
                        "status": "sold", "moderation": "approved",
                        "created_at": (_nowb2 - _tdb2(days=20)).isoformat(),
                        "sold_at": (_nowb2 - _tdb2(days=10)).isoformat(),
                        # Expiry already past: sold rows must not age
                        # out of the days sample (re-review batch2).
                        "expires_at": (_nowb2 - _tdb2(days=1)).isoformat(),
                        "custom_fields": {},
                        "search_blob": f"{btok} sold{i}"})
                # Republished-then-sold "1 day" rows: renewal reset
                # created_at, so they must not move the median.
                for i in range(8):
                    rows.append({
                        "id": f"{btok}-repub{i}",
                        "user_id": f"{btok}-repub-seller{i}",
                        "country_code": "SA",
                        "title": f"SMOKE {btok} repub{i}",
                        "description": "وصف", "price": 45000,
                        "currency": "ر.س", "currency_code": "SAR",
                        "category": "cars", "subcategory": "cars_used",
                        "city": bcity, "images": [], "image_count": 0,
                        "status": "sold", "moderation": "approved",
                        "created_at": (_nowb2 - _tdb2(days=2)).isoformat(),
                        "sold_at": (_nowb2 - _tdb2(days=1)).isoformat(),
                        "republish_count": 5,
                        "last_republished_at": (
                            _nowb2 - _tdb2(days=2)).isoformat(),
                        "custom_fields": {},
                        "search_blob": f"{btok} repub{i}"})
                # Legacy Arabic declared values resolve to fabrika.
                rows.append({
                    "id": f"{btok}-legacy", "user_id": dec_id,
                    "country_code": "SA",
                    "title": f"SMOKE {btok} legacy",
                    "description": "وصف", "price": 50000,
                    "currency": "ر.س", "currency_code": "SAR",
                    "category": "cars", "subcategory": "cars_used",
                    "city": bcity, "images": [], "image_count": 0,
                    "status": "active", "moderation": "approved",
                    "created_at": _nowb2.isoformat(),
                    "expires_at": (_nowb2 + _tdb2(days=30)).isoformat(),
                    "custom_fields": {
                        "paint_status": "بدي وكالة",
                        "accident_history": "بدون حوادث",
                        "condition": "ممتازة"},
                    "search_blob": f"{btok} legacy"})
                await server.db.listings.insert_many(rows)
                convos, messages = [], []
                for i, reply_min in enumerate((30, 60, 90)):
                    convo = f"{btok}buyer{i}_{dec_id}"
                    convos.append({
                        "id": convo,
                        "participants": [f"{btok}buyer{i}", dec_id],
                        "country_code": "SA",
                        "last_ts": _nowb2.isoformat()})
                    messages += [
                        {"id": f"{btok}m{i}a", "convo_id": convo,
                         "sender_id": f"{btok}buyer{i}",
                         "receiver_id": dec_id, "country_code": "SA",
                         "ts": _nowb2.isoformat()},
                        {"id": f"{btok}m{i}b", "convo_id": convo,
                         "sender_id": dec_id,
                         "receiver_id": f"{btok}buyer{i}",
                         "country_code": "SA",
                         "ts": (_nowb2 + _tdb2(
                             minutes=reply_min)).isoformat()}]
                await server.db.conversations.insert_many(convos)
                await server.db.messages.insert_many(messages)
            asyncio.run(_seed_b2())

            r_det = c.get(f"/api/listings/{dec_lid}",
                          params={"country_code": "SA"})
            det = r_det.json() if r_det.status_code == 200 else {}
            check("batch2 detail condition_block + decision_numbers",
                  "fabrika" in (det.get("condition_block") or {}).get(
                      "badges", [])
                  and (det.get("condition_block") or {}).get(
                      "declared_not_verified") is True
                  and bool((det.get("condition_block") or {}).get("items"))
                  and (det.get("decision_numbers") or {}).get(
                      "total_cost") == 10000 + 2000 * 24
                  and (det.get("decision_numbers") or {}).get(
                      "remaining_after_down") == 42000,
                  f"{r_det.status_code} {str(det.get('condition_block'))[:160]}")
            r_card = c.get("/api/listings", params={
                "country_code": "SA", "q": btok})
            card = next((i for i in r_card.json().get("items", [])
                         if i.get("id") == dec_lid), {}) \
                if r_card.status_code == 200 else {}
            check("batch2 card lean badges+numbers, source keys pruned",
                  "fabrika" in (card.get("condition_block") or {}).get(
                      "badges", [])
                  and "items" not in (card.get("condition_block") or {})
                  and (card.get("decision_numbers") or {}).get(
                      "total_installments") == 48000
                  and "paint_status" not in (
                      card.get("custom_fields") or {})
                  and "down_payment" not in (
                      card.get("custom_fields") or {}),
                  f"{r_card.status_code} {str(card.get('condition_block'))[:120]}")
            r_val = c.get(f"/api/listings/{dec_lid}/valuation")
            val = r_val.json() if r_val.status_code == 200 else {}
            check("batch2 valuation estimate + days-to-sell",
                  (val.get("estimate") or {}).get("samples", 0) >= 8
                  and (val.get("estimate") or {}).get("scope")
                  == "city_subcategory"
                  and (val.get("expected_days_to_sell") or {}).get(
                      "median_days") == 10
                  and val.get("position") is not None,
                  f"{r_val.status_code} {str(val)[:200]}")
            r_post = c.post("/api/valuation", json={
                "category": "cars", "subcategory": "cars_used",
                "city": bcity, "country_code": "SA", "price": 50000})
            check("batch2 POST valuation estimate",
                  r_post.status_code == 200
                  and (r_post.json().get("estimate") or {}).get(
                      "samples", 0) >= 8,
                  f"{r_post.status_code} {r_post.text[:160]}")
            r_gate = c.post("/api/valuation", json={
                "category": "sports", "subcategory": "bicycles",
                "city": bcity, "country_code": "SA", "price": 1000})
            check("batch2 valuation honesty gate below 8 samples",
                  r_gate.status_code == 200
                  and r_gate.json().get("estimate") is None
                  and r_gate.json().get("reason")
                  == "insufficient_samples",
                  f"{r_gate.status_code} {r_gate.text[:160]}")
            r_rt = c.get(f"/api/sellers/{dec_id}/response-time")
            rt = r_rt.json() if r_rt.status_code == 200 else {}
            check("batch2 seller response time median+bucket",
                  rt.get("samples") == 3
                  and rt.get("median_minutes") == 60
                  and rt.get("bucket") == "within_hour",
                  f"{r_rt.status_code} {rt}")
            r_legacy = c.get(f"/api/listings/{btok}-legacy",
                             params={"country_code": "SA"})
            legacy = r_legacy.json() if r_legacy.status_code == 200 else {}
            check("batch2 legacy Arabic condition resolves to fabrika",
                  "fabrika" in (legacy.get("condition_block") or {}).get(
                      "badges", []),
                  f"{r_legacy.status_code} "
                  f"{str(legacy.get('condition_block'))[:160]}")
            r_bad_cc = c.post("/api/valuation", json={
                "category": "cars", "country_code": "XX"})
            r_bool_price = c.post("/api/valuation", json={
                "category": "cars", "country_code": "SA",
                "price": True})
            check("batch2 POST valuation 422 invalid country/bool price",
                  r_bad_cc.status_code == 422
                  and r_bool_price.status_code == 422,
                  f"cc={r_bad_cc.status_code} "
                  f"bool={r_bool_price.status_code}")
            r_cats_eg = c.get("/api/meta/categories",
                              params={"country_code": "EG"})
            _cats = {x.get("key"): x for x in r_cats_eg.json()} \
                if r_cats_eg.status_code == 200 else {}
            _car_f = {f.get("key"): f for f in
                      (_cats.get("cars") or {}).get("fields", [])}
            _re_f = {f.get("key"): f for f in
                     (_cats.get("realestate") or {}).get("fields", [])}
            check("batch2 taxonomy fields + EG dialect labels",
                  (_car_f.get("installment_months") or {}).get("label")
                  == "مدة التقسيط (شهر)"
                  and (_car_f.get("monthly_installment") or {}).get(
                      "label") == "القسط"
                  and (_re_f.get("over_amount") or {}).get("label")
                  == "أوفر"
                  and (_re_f.get("paid_amount") or {}).get("label")
                  == "المدفوع"
                  and (_re_f.get("over_amount") or {}).get(
                      "visible_when") == {"field": "deal_type",
                                          "in": ["takeover"]},
                  f"{r_cats_eg.status_code} "
                  f"{(_car_f.get('installment_months') or {}).get('label')}")
            c.cookies.clear()


        # ============================================================
        # Batch3 slice A: seller dashboard + quality score +
        # rejection/appeal + closed report loop + reconfirmation.
        # ============================================================
        _b3_phone = "".join(str(int(ch, 16) % 10) for ch in suffix)
        _r_b3reg, h_b3 = register2("Smoke Batch3", "smoke_batch3",
                                   f"55{_b3_phone[1:8]}", "SA")
        _, h_b3buyer = register2("Smoke Batch3 Buyer", "smoke_b3buyer",
                                 f"54{_b3_phone[1:8]}", "SA")
        b3_id = me_id(h_b3) if h_b3 else None
        check("batch3 setup users", bool(b3_id and h_b3buyer
                                         and h_admin),
              f"{_r_b3reg.status_code} {_r_b3reg.text[:120]}")
        b3tok = f"b3{suffix[:6]}"
        if b3_id and h_admin:
            r_q_weak = c.post("/api/listings/quality-score", json={
                "title": "سيارة", "description": "للبيع", "price": 1,
                "category": "cars", "subcategory": "cars_used"},
                headers=h_b3)
            r_q_strong = c.post("/api/listings/quality-score", json={
                "title": "تويوتا كامري 2021 فل كامل نظيفة",
                "description": "وصف تفصيلي كامل للحالة والصيانة " * 8,
                "price": 52000, "category": "cars",
                "subcategory": "cars_used",
                "images": [f"https://img.example/{i}.jpg"
                           for i in range(6)],
                "city": "الرياض", "district": "النرجس",
                "custom_fields": {
                    "brand": "toyota", "model": "camry", "year": 2021,
                    "transmission": "automatic", "fuel_type": "petrol",
                    "condition": "excellent",
                    "seller_type": "individual"}},
                headers=h_b3)
            q_weak = r_q_weak.json() if r_q_weak.status_code == 200 else {}
            q_strong = r_q_strong.json() \
                if r_q_strong.status_code == 200 else {}
            check("batch3 quality-score weak vs strong + tips",
                  q_weak.get("grade") == "weak"
                  and "add_first_photo" in (q_weak.get("tips") or [])
                  and q_strong.get("score", 0) > q_weak.get("score", 0) + 30
                  and len(q_strong.get("breakdown") or []) == 7,
                  f"weak={q_weak.get('score')} "
                  f"strong={q_strong.get('score')}")
            r_q_eg = c.post("/api/listings/quality-score", json={
                "category": "cars", "country_code": "EG"}, headers=h_b3)
            r_q_bool = c.post("/api/listings/quality-score", json={
                "category": "cars", "price": True}, headers=h_b3)
            check("batch3 quality-score country isolation + bool 422",
                  r_q_eg.status_code == 409
                  and r_q_bool.status_code == 422,
                  f"eg={r_q_eg.status_code} bool={r_q_bool.status_code}")

            r_b3 = c.post("/api/listings", json=car_payload(
                f"SMOKE {b3tok} كامري", 51000), headers=h_b3)
            b3_lid = r_b3.json().get("id") \
                if r_b3.status_code == 200 else None
            check("batch3 create stores quality snapshot",
                  bool(b3_lid)
                  and isinstance(r_b3.json().get("quality_score"), int)
                  and bool(r_b3.json().get("quality_grade")),
                  f"{r_b3.status_code} "
                  f"q={r_b3.json().get('quality_score')}")
            if b3_lid:
                r_det3 = c.get(f"/api/listings/{b3_lid}",
                               params={"country_code": "SA"})
                det3 = r_det3.json() if r_det3.status_code == 200 else {}
                check("batch3 detail confirmed_available_at, "
                      "quality/rejection scrubbed",
                      bool(det3.get("confirmed_available_at"))
                      and "quality_score" not in det3
                      and "rejection_reason_code" not in det3,
                      f"{r_det3.status_code} "
                      f"confirmed={det3.get('confirmed_available_at')}")
                r_mine3 = c.get("/api/listings/me/mine", headers=h_b3)
                mine3 = next((i for i in r_mine3.json()
                              if i.get("id") == b3_lid), {}) \
                    if r_mine3.status_code == 200 else {}
                check("batch3 owner card carries quality",
                      isinstance(mine3.get("quality_score"), int),
                      f"{r_mine3.status_code} {mine3.get('quality_score')}")

                r_dash = c.get("/api/seller/dashboard", headers=h_b3)
                dash = r_dash.json() if r_dash.status_code == 200 else {}
                check("batch3 seller dashboard aggregates + no-store",
                      (dash.get("listings") or {}).get("active", 0) >= 1
                      and (dash.get("listings") or {}).get(
                          "quality", {}).get("average") is not None
                      and "coins" in dash and "offers" in dash
                      and "chats" in dash
                      and r_dash.headers.get("cache-control")
                      == "private, no-store",
                      f"{r_dash.status_code} {str(dash)[:160]}")
                r_dash_eg = c.get("/api/seller/dashboard",
                                  params={"country_code": "EG"},
                                  headers=h_b3)
                check("batch3 dashboard country isolation",
                      r_dash_eg.status_code == 409,
                      f"{r_dash_eg.status_code}")

                # Closed report loop.
                r_rep = c.post("/api/reports", json={
                    "target_type": "listing", "target_id": b3_lid,
                    "reason": "يطلب تحويلًا قبل المعاينة",
                    "category": "fraud"}, headers=h_b3buyer)
                rep_id = r_rep.json().get("id") \
                    if r_rep.status_code == 200 else None
                r_rep_dup = c.post("/api/reports", json={
                    "target_type": "listing", "target_id": b3_lid,
                    "reason": "بلاغ مكرر عن نفس الإعلان"},
                    headers=h_b3buyer)
                check("batch3 report severity/SLA + dedupe",
                      bool(rep_id)
                      and r_rep.json().get("severity") == "high"
                      and r_rep.json().get("status") == "received"
                      and r_rep_dup.json().get("duplicate") is True,
                      f"{r_rep.status_code} {r_rep.text[:120]}")
                if rep_id:
                    c.post(f"/api/admin/reports/{rep_id}/status",
                           json={"status": "under_review"},
                           headers=h_admin)
                    r_close = c.post(
                        f"/api/admin/reports/{rep_id}/close",
                        json={"outcome": "action_taken",
                              "outcome_code": "seller_warned"},
                        headers=h_admin)
                    r_mine_rep = c.get("/api/reports/mine",
                                       headers=h_b3buyer)
                    my_rep = next(
                        (i for i in r_mine_rep.json().get("items", [])
                         if i.get("id") == rep_id), {}) \
                        if r_mine_rep.status_code == 200 else {}
                    check("batch3 reports/mine timeline + outcome, "
                          "no PII",
                          r_close.status_code == 200
                          and my_rep.get("status") == "action_taken"
                          and [e.get("status") for e in
                               my_rep.get("timeline") or []] == [
                                   "received", "under_review",
                                   "action_taken"]
                          and my_rep.get("sla_target_hours") == 24
                          and "reported_user_id" not in my_rep
                          and "closed_by" not in my_rep,
                          f"{r_mine_rep.status_code} {str(my_rep)[:200]}")

                # Rejection requires reason; appeal once; approve
                # returns to pending re-review, then admin approves.
                r_rej_bare = c.post(
                    f"/api/admin/listings/{b3_lid}/reject",
                    headers=h_admin)
                r_rej = c.post(f"/api/admin/listings/{b3_lid}/reject",
                               json={"reason_code": "misleading_info",
                                     "reason_note":
                                         "السعر لا يطابق الوصف"},
                               headers=h_admin)
                check("batch3 admin reject requires reason code+note",
                      r_rej_bare.status_code == 422
                      and r_rej.status_code == 200
                      and r_rej.json().get("rejection_reason_code")
                      == "misleading_info",
                      f"bare={r_rej_bare.status_code} "
                      f"rej={r_rej.status_code}")
                r_mine3 = c.get("/api/listings/me/mine", headers=h_b3)
                mine3 = next((i for i in r_mine3.json()
                              if i.get("id") == b3_lid), {}) \
                    if r_mine3.status_code == 200 else {}
                check("batch3 seller sees rejection reason",
                      mine3.get("rejection_reason_code")
                      == "misleading_info"
                      and bool(mine3.get("rejection_reason_note")),
                      f"{mine3.get('rejection_reason_code')}")
                r_appeal = c.post(f"/api/listings/{b3_lid}/appeal",
                                  json={"message":
                                        "السعر صحيح والوصف دقيق تمامًا"},
                                  headers=h_b3)
                appeal_id = r_appeal.json().get("appeal_id") \
                    if r_appeal.status_code == 200 else None
                r_appeal2 = c.post(f"/api/listings/{b3_lid}/appeal",
                                   json={"message":
                                         "استئناف ثانٍ على نفس الرفض"},
                                   headers=h_b3)
                check("batch3 appeal once per rejection",
                      bool(appeal_id) and r_appeal2.status_code == 409,
                      f"{r_appeal.status_code}/{r_appeal2.status_code}")
                if appeal_id:
                    r_queue = c.get("/api/admin/listings/appeals",
                                    headers=h_admin)
                    queue_ids = {i.get("id") for i in
                                 r_queue.json().get("items", [])} \
                        if r_queue.status_code == 200 else set()
                    r_decide = c.post(
                        f"/api/admin/listings/appeals/{appeal_id}/decide",
                        json={"decision": "approve"}, headers=h_admin)
                    r_approve = c.post(
                        f"/api/admin/listings/{b3_lid}/approve",
                        headers=h_admin)
                    r_det3 = c.get(f"/api/listings/{b3_lid}",
                                   params={"country_code": "SA"})
                    check("batch3 appeal queue -> approve -> "
                          "re-review -> publish",
                          appeal_id in queue_ids
                          and r_decide.json().get("listing_status")
                          == "pending_review"
                          and r_approve.status_code == 200
                          and r_det3.status_code == 200,
                          f"queue={r_queue.status_code} "
                          f"decide={r_decide.status_code} "
                          f"approve={r_approve.status_code} "
                          f"detail={r_det3.status_code}")

                # Reconfirmation: seed stale own listings, answer both.
                async def _seed_b3_stale():
                    from datetime import datetime as _dt3
                    from datetime import timedelta as _td3
                    from datetime import timezone as _tz3
                    now3 = _dt3.now(_tz3.utc)
                    await server.db.listings.insert_many([
                        {"id": f"{b3tok}-stale", "user_id": b3_id,
                         "country_code": "SA",
                         "title": f"SMOKE {b3tok} stale",
                         "description": "وصف", "price": 40000,
                         "currency_code": "SAR", "category": "cars",
                         "subcategory": "cars_used", "city": "الرياض",
                         "images": [], "status": "active",
                         "moderation": "approved",
                         "created_at": (now3 - _td3(days=40)).isoformat(),
                         "availability_confirmed_at":
                             (now3 - _td3(days=20)).isoformat(),
                         "expires_at": (now3 + _td3(days=20)).isoformat(),
                         "custom_fields": {},
                         "search_blob": f"{b3tok} stale"},
                        {"id": f"{b3tok}-sold", "user_id": b3_id,
                         "country_code": "SA",
                         "title": f"SMOKE {b3tok} sold",
                         "description": "وصف", "price": 41000,
                         "currency_code": "SAR", "category": "cars",
                         "subcategory": "cars_used", "city": "الرياض",
                         "images": [], "status": "active",
                         "moderation": "approved",
                         "created_at": (now3 - _td3(days=40)).isoformat(),
                         "availability_confirmed_at":
                             (now3 - _td3(days=20)).isoformat(),
                         "expires_at": (now3 + _td3(days=20)).isoformat(),
                         "custom_fields": {},
                         "search_blob": f"{b3tok} sold"},
                    ])
                asyncio.run(_seed_b3_stale())
                r_due = c.get("/api/listings/reconfirm-due", headers=h_b3)
                due_ids = {i.get("id") for i in
                           r_due.json().get("items", [])} \
                    if r_due.status_code == 200 else set()
                r_reconf = c.post(
                    f"/api/listings/{b3tok}-stale/reconfirm",
                    json={"action": "still_available"}, headers=h_b3)
                r_reconf_sold = c.post(
                    f"/api/listings/{b3tok}-sold/reconfirm",
                    json={"action": "sold"}, headers=h_b3)
                r_due2 = c.get("/api/listings/reconfirm-due",
                               headers=h_b3)
                due2_ids = {i.get("id") for i in
                            r_due2.json().get("items", [])} \
                    if r_due2.status_code == 200 else set()
                check("batch3 reconfirm due -> still_available/sold",
                      {f"{b3tok}-stale", f"{b3tok}-sold"} <= due_ids
                      and r_reconf.status_code == 200
                      and bool(r_reconf.json().get(
                          "confirmed_available_at"))
                      and r_reconf_sold.json().get("action") == "sold"
                      and f"{b3tok}-stale" not in due2_ids
                      and f"{b3tok}-sold" not in due2_ids,
                      f"due={sorted(due_ids)} "
                      f"reconf={r_reconf.status_code}/"
                      f"{r_reconf_sold.status_code}")
                # Re-review regressions: junk cannot game quality;
                # outcome cannot leak pre-decision; severity is
                # admin-correctable; bare close is terminal.
                r_junk = c.post("/api/listings/quality-score", json={
                    "title": "a" * 30, "description": "b" * 300,
                    "price": 2, "category": "cars",
                    "subcategory": "cars_used",
                    "images": ["same.jpg"] * 6,
                    "city": "x", "district": "y",
                    "custom_fields": {"brand": "x", "year": "x",
                                      "transmission": "x",
                                      "condition": "x"}},
                    headers=h_b3)
                check("batch3 quality junk capped",
                      r_junk.status_code == 200
                      and r_junk.json().get("score", 100) < 50,
                      f"{r_junk.status_code} "
                      f"score={r_junk.json().get('score')}")
                r_rep2 = c.post("/api/reports", json={
                    "target_type": "listing",
                    "target_id": f"{b3tok}-stale",
                    "reason": "بلاغ للتحقق من الإغلاق",
                    "category": "safety"}, headers=h_b3buyer)
                rep2_id = r_rep2.json().get("id") \
                    if r_rep2.status_code == 200 else None
                if rep2_id:
                    r_outcome = c.post(
                        f"/api/admin/reports/{rep2_id}/status",
                        json={"status": "under_review",
                              "outcome_code": "listing_removed"},
                        headers=h_admin)
                    r_sev = c.post(
                        f"/api/admin/reports/{rep2_id}/status",
                        json={"status": "under_review",
                              "severity": "low"},
                        headers=h_admin)
                    r_bare = c.post(
                        f"/api/admin/reports/{rep2_id}/close",
                        json={}, headers=h_admin)
                    r_mine2 = c.get("/api/reports/mine",
                                    headers=h_b3buyer)
                    my_rep2 = next(
                        (i for i in r_mine2.json().get("items", [])
                         if i.get("id") == rep2_id), {}) \
                        if r_mine2.status_code == 200 else {}
                    check("batch3 outcome guard + severity fix + "
                          "bare close terminal",
                          r_outcome.status_code == 422
                          and r_sev.status_code == 200
                          and r_bare.status_code == 200
                          and my_rep2.get("status") == "closed"
                          and my_rep2.get("severity") == "low"
                          and my_rep2.get("sla_target_hours") == 120
                          and (my_rep2.get("timeline") or [{}])[-1]
                          .get("status") == "closed"
                          and my_rep2.get("overdue") is False,
                          f"outcome={r_outcome.status_code} "
                          f"sev={r_sev.status_code} "
                          f"bare={r_bare.status_code} "
                          f"mine={str(my_rep2)[:160]}")
            c.cookies.clear()

        # ============================================================
        # Batch4 slice A: trust core — risk preview, mandatory
        # disclosure, masked identifiers, duplicate photo, price
        # percentile, safe-meeting viewings.
        # ============================================================
        _b4_phone = "".join(str(int(ch, 16) % 10) for ch in suffix)
        _r_b4reg, h_b4 = register2("Smoke Batch4", "smoke_batch4",
                                   f"53{_b4_phone[1:8]}", "SA")
        _, h_b4buyer = register2("Smoke Batch4 Buyer",
                                 "smoke_b4buyer",
                                 f"52{_b4_phone[1:8]}", "SA")
        b4_id = me_id(h_b4) if h_b4 else None
        check("batch4 setup users", bool(b4_id and h_b4buyer),
              f"{_r_b4reg.status_code} {_r_b4reg.text[:120]}")
        b4tok = f"b4{suffix[:6]}"
        if b4_id:
            # Disclosure is mandatory for a vehicle offer.
            _no_decl = car_payload(f"SMOKE {b4tok} بلا إفصاح", 51000)
            del _no_decl["defects_declaration"]
            r_nodecl = c.post("/api/listings", json=_no_decl,
                              headers=h_b4)
            check("batch4 vehicle without disclosure blocked 422",
                  r_nodecl.status_code == 422
                  and "defects_declaration" in r_nodecl.text,
                  f"{r_nodecl.status_code} {r_nodecl.text[:160]}")

            # Risk preview: missing disclosure + contact in text.
            r_risk = c.post("/api/listings/risk-preview", json={
                "title": "كامري للبيع", "price": 50000,
                "category": "cars", "subcategory": "cars_used",
                "city": "الرياض",
                "description": "وصف تفصيلي واتساب 0551234567"},
                headers=h_b4)
            risk = r_risk.json() if r_risk.status_code == 200 else {}
            _codes = [r.get("code") for r in risk.get("reasons", [])]
            check("batch4 risk-preview reasons + disclosure state",
                  r_risk.status_code == 200
                  and "missing_defect_disclosure" in _codes
                  and "contact_in_description" in _codes
                  and risk.get("disclosure", {}).get("required")
                  is True
                  and risk.get("disclosure", {}).get("answered")
                  is False
                  and r_risk.headers.get("cache-control")
                  == "private, no-store",
                  f"{r_risk.status_code} {_codes}")
            r_risk_eg = c.post("/api/listings/risk-preview", json={
                "category": "cars", "country_code": "EG"},
                headers=h_b4)
            check("batch4 risk-preview country isolation",
                  r_risk_eg.status_code == 409,
                  f"{r_risk_eg.status_code}")

            # Create with defects + VIN: masked everywhere public.
            _vin_payload = car_payload(
                f"SMOKE {b4tok} كامري موثقة", 52000,
                defects_declaration={
                    "status": "has_defects",
                    "items": [{"code": "body_damage",
                               "note": "خدش بسيط في الباب"}]},
                vin="1HGCM82633A004352")
            r_b4 = c.post("/api/listings", json=_vin_payload,
                          headers=h_b4)
            b4_lid = r_b4.json().get("id") \
                if r_b4.status_code == 200 else None
            check("batch4 create with disclosure + masked VIN",
                  bool(b4_lid)
                  and r_b4.json().get("risk_summary") is not None
                  and "1HGCM82633A004352" not in r_b4.text,
                  f"{r_b4.status_code} {r_b4.text[:160]}")
            if b4_lid:
                r_det4 = c.get(f"/api/listings/{b4_lid}",
                               params={"country_code": "SA"})
                det4 = r_det4.json() \
                    if r_det4.status_code == 200 else {}
                check("batch4 detail disclosure/identifiers/"
                      "percentile, risk scrubbed",
                      det4.get("disclosure", {}).get("status")
                      == "has_defects"
                      and det4.get("disclosure", {}).get("verified")
                      is False
                      and det4.get("identifiers", {}).get(
                          "vin", {}).get("masked", "").endswith("352")
                      and "risk_score" not in det4
                      and "media_hashes" not in det4
                      and "1HGCM82633A004352" not in r_det4.text
                      and "price_percentile" in det4,
                      f"{r_det4.status_code} "
                      f"{str(det4.get('disclosure'))[:120]}")
                r_mine4 = c.get("/api/listings/me/mine", headers=h_b4)
                mine4 = next((i for i in r_mine4.json()
                              if i.get("id") == b4_lid), {}) \
                    if r_mine4.status_code == 200 else {}
                check("batch4 owner card carries risk + disclosure",
                      mine4.get("risk_level") is not None
                      and mine4.get("disclosure_incomplete") is False,
                      f"{r_mine4.status_code} "
                      f"{mine4.get('risk_level')}")

                # Duplicate photo from another seller + admin risk.
                # Media-ownership validation (cloud configured) blocks
                # attaching another seller's exact URL, so seed the
                # victim row with the fingerprint of the copier's
                # own-folder URL (legacy/backfilled-row shape); the
                # perceptual path is unit-tested.
                _b4buyer_id = me_id(h_b4buyer)
                _photo = ("https://res.cloudinary.com/smokecloud/"
                          f"image/upload/listings/{_b4buyer_id}/"
                          f"{b4tok}.jpg")
                async def _seed_victim():
                    await server.db.listings.insert_one({
                        "id": f"{b4tok}-victim",
                        "user_id": "victim-seller",
                        "country_code": "SA",
                        "title": f"SMOKE {b4tok} ضحية",
                        "description": "وصف", "price": 53000,
                        "currency_code": "SAR", "category": "cars",
                        "subcategory": "cars_used", "city": "الرياض",
                        "images": [_photo], "status": "active",
                        "moderation": "approved",
                        "created_at": "2026-01-01T00:00:00+00:00",
                        "custom_fields": {},
                        "media_hashes": [{
                            "url_hash": server._trust_core
                            .url_fingerprint(_photo),
                            "dhash": None, "ahash": None,
                            "status": "url_only"}],
                    })
                asyncio.run(_seed_victim())
                r_dup = c.post("/api/listings", json=car_payload(
                    f"SMOKE {b4tok} صورة منسوخة", 53000,
                    images=[_photo]), headers=h_b4buyer)
                _dup_codes = [r.get("code") for r in
                              r_dup.json().get("risk_summary", {})
                              .get("reasons", [])] \
                    if r_dup.status_code == 200 else []
                check("batch4 duplicate photo other seller flagged",
                      "duplicate_photo_other_seller" in _dup_codes,
                      f"dup={r_dup.status_code} {_dup_codes}")
                if h_admin:
                    r_admin_risk = c.get(
                        "/api/admin/listings",
                        params={"flag_kind": "risk"}, headers=h_admin)
                    _admin_ids = {i.get("id") for i in
                                  r_admin_risk.json().get("items", [])} \
                        if r_admin_risk.status_code == 200 else set()
                    check("batch4 admin risk filter",
                          r_dup.json().get("id") in _admin_ids,
                          f"{r_admin_risk.status_code} "
                          f"{len(_admin_ids)}")

                # Safe-meeting viewing lifecycle.
                from datetime import datetime as _dt4
                from datetime import timedelta as _td4
                from datetime import timezone as _tz4
                _when = (_dt4.now(_tz4.utc)
                         + _td4(days=1)).isoformat()
                r_tips = c.get("/api/viewings/safety-tips",
                               headers=h_b4buyer)
                check("batch4 viewing safety tips",
                      r_tips.status_code == 200
                      and r_tips.json().get("safety_url") == "/safety"
                      and len(r_tips.json().get("tips", [])) >= 5,
                      f"{r_tips.status_code}")
                r_prop = c.post("/api/viewings", json={
                    "listing_id": b4_lid, "proposed_at": _when,
                    "place_name": "مواقف مول الرياض بارك"},
                    headers=h_b4buyer)
                view = r_prop.json() \
                    if r_prop.status_code == 200 else {}
                vid = view.get("id")
                check("batch4 viewing propose + no-store",
                      bool(vid) and view.get("status") == "proposed"
                      and r_prop.headers.get("cache-control")
                      == "private, no-store",
                      f"{r_prop.status_code} {r_prop.text[:160]}")
                if vid:
                    r_dup_view = c.post("/api/viewings", json={
                        "listing_id": b4_lid, "proposed_at": _when,
                        "place_name": "مكان عام آخر"},
                        headers=h_b4buyer)
                    r_accept = c.post(
                        f"/api/viewings/{vid}/respond",
                        json={"action": "accept"}, headers=h_b4)
                    r_get_view = c.get(f"/api/viewings/{vid}",
                                       headers=h_b4buyer)
                    r_mine_view = c.get("/api/viewings/mine",
                                        headers=h_b4buyer)
                    check("batch4 viewing accept + mine + get",
                          r_dup_view.status_code == 409
                          and r_accept.json().get("status")
                          == "accepted"
                          and r_get_view.json().get("status")
                          == "accepted"
                          and vid in {i.get("id") for i in
                                      r_mine_view.json().get(
                                          "items", [])},
                          f"dup={r_dup_view.status_code} "
                          f"accept={r_accept.status_code}")
                    r_noshow_early = c.post(
                        f"/api/viewings/{vid}/report-no-show",
                        json={}, headers=h_b4buyer)
                    check("batch4 no-show before time refused",
                          r_noshow_early.status_code == 409,
                          f"{r_noshow_early.status_code}")
                    r_cancel = c.post(
                        f"/api/viewings/{vid}/cancel",
                        headers=h_b4buyer)
                    check("batch4 viewing cancel",
                          r_cancel.json().get("status")
                          == "cancelled",
                          f"{r_cancel.status_code}")
                # Decline + complete paths on fresh proposals.
                r_prop2 = c.post("/api/viewings", json={
                    "listing_id": b4_lid, "proposed_at": _when,
                    "place_name": "مواقف الجامعة"},
                    headers=h_b4buyer)
                vid2 = r_prop2.json().get("id") \
                    if r_prop2.status_code == 200 else None
                if vid2:
                    r_decline = c.post(
                        f"/api/viewings/{vid2}/respond",
                        json={"action": "decline"}, headers=h_b4)
                    check("batch4 viewing decline",
                          r_decline.json().get("status") == "declined",
                          f"{r_decline.status_code}")
                r_prop3 = c.post("/api/viewings", json={
                    "listing_id": b4_lid, "proposed_at": _when,
                    "place_name": "مواقف الجامعة"},
                    headers=h_b4buyer)
                vid3 = r_prop3.json().get("id") \
                    if r_prop3.status_code == 200 else None
                if vid3:
                    c.post(f"/api/viewings/{vid3}/respond",
                           json={"action": "accept"}, headers=h_b4)
                    async def _past_viewing():
                        await server.db.viewing_appointments \
                            .update_one(
                                {"id": vid3},
                                {"$set": {"proposed_at": (
                                    _dt4.now(_tz4.utc)
                                    - _td4(hours=1)).isoformat()}})
                    asyncio.run(_past_viewing())
                    r_noshow = c.post(
                        f"/api/viewings/{vid3}/report-no-show",
                        json={"note": "لم يحضر البائع"},
                        headers=h_b4buyer)
                    check("batch4 no-show feeds report loop",
                          r_noshow.json().get("status")
                          == "no_show_reported"
                          and r_noshow.json().get("report", {})
                          .get("status") == "received",
                          f"{r_noshow.status_code} "
                          f"{r_noshow.text[:160]}")
                r_prop4 = c.post("/api/viewings", json={
                    "listing_id": b4_lid, "proposed_at": _when,
                    "place_name": "مواقف الجامعة"},
                    headers=h_b4buyer)
                vid4 = r_prop4.json().get("id") \
                    if r_prop4.status_code == 200 else None
                if vid4:
                    c.post(f"/api/viewings/{vid4}/respond",
                           json={"action": "accept"}, headers=h_b4)
                    async def _past_viewing4():
                        await server.db.viewing_appointments \
                            .update_one(
                                {"id": vid4},
                                {"$set": {"proposed_at": (
                                    _dt4.now(_tz4.utc)
                                    - _td4(hours=1)).isoformat()}})
                    asyncio.run(_past_viewing4())
                    r_complete = c.post(
                        f"/api/viewings/{vid4}/complete",
                        headers=h_b4)
                    check("batch4 viewing complete",
                          r_complete.json().get("status")
                          == "completed",
                          f"{r_complete.status_code}")
                    # Re-review: completing first must not block
                    # the other party's no-show report.
                    r_noshow2 = c.post(
                        f"/api/viewings/{vid4}/report-no-show",
                        json={}, headers=h_b4buyer)
                    check("batch4 no-show after complete still open",
                          r_noshow2.json().get("status")
                          == "no_show_reported",
                          f"{r_noshow2.status_code} "
                          f"{r_noshow2.text[:120]}")
                # Price-guide hub: gate facts + country isolation,
                # below-gate market returns honest empty lists.
                r_guides = c.get(
                    "/api/seo/price-guides?country_code=SA")
                g = r_guides.json() if r_guides.status_code == 200 \
                    else {}
                check("batch4 price-guides gate + isolation",
                      r_guides.status_code == 200
                      and g.get("country_code") == "SA"
                      and g.get("gate", {}).get("min_priced") == 20
                      and all(x.get("country_code") == "SA"
                              for x in g.get("car_price_guides", [])
                              + g.get("area_guides", [])),
                      f"{r_guides.status_code} {r_guides.text[:120]}")
                r_guides_bad = c.get(
                    "/api/seo/price-guides?country_code=XX")
                check("batch4 price-guides bad country 400",
                      r_guides_bad.status_code == 400,
                      f"{r_guides_bad.status_code}")

        # ============================================================
        # Final sweep A: adjacent features — bundle, reserve,
        # vacation, barter, rental, short-video + auction room,
        # both-confirmed sold-price history. No payments anywhere.
        # ============================================================
        # +3 shift: batch3/4 already own 52-55 + plain digits.
        _adj_phone = "".join(
            str((int(ch, 16) + 3) % 10) for ch in suffix)
        _r_adjreg, h_adj = register2("Smoke Adjacent", "smoke_adjacent",
                             f"54{_adj_phone[1:8]}", "SA")
        _, h_adjbuyer = register2("Smoke Adjacent Buyer",
                                  "smoke_adjbuyer",
                                  f"55{_adj_phone[1:8]}", "SA")
        _, h_adjother = register2("Smoke Adjacent Other",
                                  "smoke_adjother",
                                  f"56{_adj_phone[1:8]}", "SA")
        adj_id = me_id(h_adj) if h_adj else None
        adj_buyer_id = me_id(h_adjbuyer) if h_adjbuyer else None
        adj_other_id = me_id(h_adjother) if h_adjother else None
        adjtok = f"adj{suffix[:6]}"
        check("adjacent setup users",
              bool(adj_id and adj_buyer_id and adj_other_id),
              f"{_r_adjreg.status_code} {_r_adjreg.text[:120]}")

        def furniture_payload(title, price, **extra):
            body = {
                "title": title,
                "description": "وصف تفصيلي كافٍ لفحص الدخان المحلي "
                               "بحالة ممتازة ونظيفة",
                "price": price, "category": "furniture",
                "subcategory": "majlis_sofas",
                "custom_fields": {"furniture_type": "sofa",
                                  "condition": "excellent"},
                "city": "الرياض", "show_phone": False,
            }
            body.update(extra)
            return body

        def own_image(uid, name):
            return ("https://res.cloudinary.com/smokecloud/image/"
                    f"upload/listings/{uid}/{name}.jpg")

        if adj_id:
            r_a1 = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} كنب أول", 1000), headers=h_adj)
            r_a2 = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} كنب ثانٍ", 500), headers=h_adj)
            a1 = r_a1.json().get("id") if r_a1.status_code == 200 \
                else None
            a2 = r_a2.json().get("id") if r_a2.status_code == 200 \
                else None
            check("adjacent standard listings create",
                  bool(a1 and a2)
                  and r_a1.json().get("listing_mode") == "standard",
                  f"{r_a1.status_code} {r_a2.status_code}")

            # (1) Bundle: propose -> counter -> accept, totals exact.
            r_bundle = c.post("/api/bundle-offers", json={
                "listing_ids": [a1, a2], "discount_percent": 10,
                "message": "آخذ الاثنين معًا",
                "client_bundle_id": f"bundle-{adjtok}-1"},
                headers=h_adjbuyer)
            bundle = r_bundle.json() \
                if r_bundle.status_code == 200 else {}
            check("adjacent bundle propose totals + offline payment",
                  bundle.get("subtotal") == 1500
                  and bundle.get("total") == 1350
                  and bundle.get("payment")
                  == "offline_between_parties"
                  and r_bundle.headers.get("cache-control")
                  == "private, no-store",
                  f"{r_bundle.status_code} {r_bundle.text[:160]}")
            r_bundle_replay = c.post("/api/bundle-offers", json={
                "listing_ids": [a2, a1], "discount_percent": 10,
                "client_bundle_id": f"bundle-{adjtok}-1"},
                headers=h_adjbuyer)
            check("adjacent bundle idempotent replay",
                  r_bundle_replay.json().get("id") == bundle.get("id")
                  and r_bundle_replay.json().get(
                      "idempotent_replay") is True,
                  f"{r_bundle_replay.status_code}")
            if h_eg:
                r_bundle_eg = c.post("/api/bundle-offers", json={
                    "listing_ids": [a1, a2], "discount_percent": 10,
                    "country_code": "EG"}, headers=h_eg)
                check("adjacent bundle country isolation",
                      r_bundle_eg.status_code in (404, 409),
                      f"{r_bundle_eg.status_code}")
            bid = bundle.get("id")
            if bid:
                r_counter = c.post(
                    f"/api/bundle-offers/{bid}/respond", json={
                        "action": "counter",
                        "counter_discount_percent": 5},
                    headers=h_adj)
                r_accept = c.post(
                    f"/api/bundle-offers/{bid}/respond",
                    json={"action": "accept"}, headers=h_adjbuyer)
                r_mine_b = c.get("/api/bundle-offers/mine",
                                 headers=h_adj)
                check("adjacent bundle counter + accept + mine",
                      r_counter.json().get("total") == 1425
                      and r_accept.json().get("status") == "accepted"
                      and bid in {i.get("id") for i in
                                  r_mine_b.json().get("items", [])},
                      f"counter={r_counter.status_code} "
                      f"accept={r_accept.status_code}")

            # (2) Reserve/hold with expiry + offer freeze + release.
            r_a3 = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} كنب للحجز", 800), headers=h_adj)
            a3 = r_a3.json().get("id") if r_a3.status_code == 200 \
                else None
            r_res = c.post(f"/api/listings/{a3}/reserve-request",
                           json={"hold_hours": 24,
                                 "message": "أمرّ غدًا بإذن الله"},
                           headers=h_adjbuyer)
            res_id = r_res.json().get("id") \
                if r_res.status_code == 200 else None
            check("adjacent reserve request",
                  bool(res_id)
                  and r_res.json().get("status") == "requested",
                  f"{r_res.status_code} {r_res.text[:140]}")
            if res_id:
                r_res_accept = c.post(
                    f"/api/reservations/{res_id}/respond",
                    json={"action": "accept"}, headers=h_adj)
                r_det_res = c.get(f"/api/listings/{a3}",
                                  params={"country_code": "SA"})
                det_res = r_det_res.json() \
                    if r_det_res.status_code == 200 else {}
                check("adjacent reserve hold visible, buyer hidden",
                      r_res_accept.json().get("status") == "reserved"
                      and det_res.get("reservation", {}).get(
                          "status") == "reserved"
                      and adj_buyer_id not in str(
                          det_res.get("reservation")),
                      f"{r_res_accept.status_code} "
                      f"{det_res.get('reservation')}")
                r_offer_held = c.post(
                    f"/api/listings/{a3}/offers",
                    json={"amount": 700}, headers=h_adjother)
                check("adjacent held listing refuses other offers",
                      r_offer_held.status_code == 409,
                      f"{r_offer_held.status_code}")
                r_release = c.post(
                    f"/api/reservations/{res_id}/respond",
                    json={"action": "release"}, headers=h_adj)
                r_det_rel = c.get(f"/api/listings/{a3}",
                                  params={"country_code": "SA"})
                check("adjacent reserve release frees listing",
                      r_release.json().get("status") == "released"
                      and not r_det_rel.json().get("reservation"),
                      f"{r_release.status_code}")

            # (3) Vacation: pause listings + notifications, resume.
            from datetime import datetime as _dta
            from datetime import timedelta as _tda
            from datetime import timezone as _tza
            _vac_end = (_dta.now(_tza.utc)
                        + _tda(days=7)).isoformat()
            r_vac = c.put("/api/users/me/vacation", json={
                "ends_at": _vac_end,
                "message": "في إجازة — أرد عند العودة"},
                headers=h_adj)
            r_det_vac = c.get(f"/api/listings/{a1}",
                              params={"country_code": "SA"})
            check("adjacent vacation pauses listings + banner",
                  r_vac.json().get("active") is True
                  and r_vac.json().get("paused_listings", 0) >= 3
                  and r_det_vac.json().get("status") == "paused"
                  and r_det_vac.json().get(
                      "seller_vacation", {}).get("message"),
                  f"{r_vac.status_code} {r_vac.text[:140]} "
                  f"det={r_det_vac.json().get('status')}")
            async def _vac_notif():
                suppressed = await server._send_user_notification(
                    adj_id, ntype="listing_offer", url="/adjacent",
                    extra_data={"country_code": "SA",
                                "dedupe_key":
                                    f"vac-smoke-{adjtok}"},
                    template="bundle_offer",
                    params={"title": "x"})
                essential = await server._send_user_notification(
                    adj_id, ntype="security_alert", url="/settings",
                    extra_data={"country_code": "SA",
                                "dedupe_key":
                                    f"vac-sec-{adjtok}"},
                    template="bundle_offer", params={"title": "x"})
                return suppressed, essential
            _supp, _ess = asyncio.run(_vac_notif())
            check("adjacent vacation notification gate",
                  _supp == "vacation_paused" and _ess != "vacation_paused",
                  f"{_supp} {_ess}")
            r_vac_end = c.delete("/api/users/me/vacation",
                                  headers=h_adj)
            r_det_back = c.get(f"/api/listings/{a1}",
                               params={"country_code": "SA"})
            check("adjacent vacation end resumes listings",
                  r_vac_end.json().get("active") is False
                  and r_vac_end.json().get("resumed_listings", 0) >= 3
                  and r_det_back.json().get("status") == "active",
                  f"{r_vac_end.status_code} "
                  f"{r_det_back.json().get('status')}")

            # (4) Barter «عندي/أريد بدلًا» + matching browse.
            r_barter = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} كنب للمقايضة", 900,
                listing_mode="barter",
                barter={"want_category": "furniture",
                        "want_text": "طاولة طعام كبيرة",
                        "cash_difference": "either"}),
                headers=h_adj)
            barter_id = r_barter.json().get("id") \
                if r_barter.status_code == 200 else None
            r_barter2 = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} طاولة للمقايضة", 850,
                listing_mode="barter",
                barter={"want_category": "furniture",
                        "want_text": "كنب مجلس",
                        "cash_difference": "none"}),
                headers=h_adjother)
            barter2_id = r_barter2.json().get("id") \
                if r_barter2.status_code == 200 else None
            check("adjacent barter create both sides",
                  bool(barter_id and barter2_id)
                  and r_barter.json().get("barter", {}).get(
                      "want_text") == "طاولة طعام كبيرة",
                  f"{r_barter.status_code} {r_barter.text[:140]}")
            r_browse = c.get("/api/barter/listings", params={
                "country_code": "SA", "have_category": "furniture",
                "want_category": "furniture"})
            r_matches = c.get("/api/barter/matches", params={
                "listing_id": barter_id}, headers=h_adj)
            check("adjacent barter browse + swap matches",
                  barter_id in {i.get("id") for i in
                                r_browse.json().get("items", [])}
                  and barter2_id in {i.get("id") for i in
                                     r_matches.json().get(
                                         "items", [])},
                  f"browse={r_browse.status_code} "
                  f"match={r_matches.status_code}")
            r_barter_bad = c.post("/api/listings",
                                  json=furniture_payload(
                                      f"SMOKE {adjtok} مقايضة ناقصة",
                                      100, listing_mode="barter"),
                                  headers=h_adj)
            check("adjacent barter without want blocked 422",
                  r_barter_bad.status_code == 422,
                  f"{r_barter_bad.status_code}")

            # (5) Rental per day + photo verification both parties.
            r_rental = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} كنب للإيجار", 100,
                listing_mode="rental",
                images=[own_image(adj_id, f"{adjtok}-r{i}")
                        for i in range(3)],
                rental_terms={"min_days": 2, "max_days": 10,
                              "deposit_amount": 500,
                              "min_condition_photos": 2}),
                headers=h_adj)
            rental_id = r_rental.json().get("id") \
                if r_rental.status_code == 200 else None
            check("adjacent rental create terms + no platform deposit",
                  bool(rental_id)
                  and r_rental.json().get("rental_terms", {}).get(
                      "price_per_day") == 100
                  and r_rental.json().get("rental_terms", {}).get(
                      "deposit_held_by_platform") is False,
                  f"{r_rental.status_code} {r_rental.text[:160]}")
            _start = (_dta.now(_tza.utc) + _tda(days=3)) \
                .date().isoformat()
            _end = (_dta.now(_tza.utc) + _tda(days=5)) \
                .date().isoformat()
            r_rent_req = c.post(
                f"/api/listings/{rental_id}/rental-requests", json={
                    "start_date": _start, "end_date": _end,
                    "message": "لمناسبة عائلية"}, headers=h_adjbuyer)
            rent_req_id = r_rent_req.json().get("id") \
                if r_rent_req.status_code == 200 else None
            check("adjacent rental request quote",
                  bool(rent_req_id)
                  and r_rent_req.json().get("days") == 3
                  and r_rent_req.json().get("total_estimate") == 300,
                  f"{r_rent_req.status_code} "
                  f"{r_rent_req.text[:140]}")
            if rent_req_id:
                r_rent_accept = c.post(
                    f"/api/rental-requests/{rent_req_id}/respond",
                    json={"action": "accept"}, headers=h_adj)
                r_overlap = c.post(
                    f"/api/listings/{rental_id}/rental-requests",
                    json={"start_date": _start, "end_date": _end},
                    headers=h_adjother)
                check("adjacent rental accept + overlap refused",
                      r_rent_accept.json().get("status") == "accepted"
                      and r_overlap.status_code == 409,
                      f"accept={r_rent_accept.status_code} "
                      f"overlap={r_overlap.status_code}")
                _photos_b = [own_image(adj_buyer_id,
                                       f"{adjtok}-h{i}")
                             for i in range(2)]
                _photos_s = [own_image(adj_id, f"{adjtok}-s{i}")
                             for i in range(2)]
                r_hand_b = c.post(
                    f"/api/rental-requests/{rent_req_id}/handover",
                    json={"photo_urls": _photos_b},
                    headers=h_adjbuyer)
                r_hand_s = c.post(
                    f"/api/rental-requests/{rent_req_id}/handover",
                    json={"photo_urls": _photos_s}, headers=h_adj)
                check("adjacent rental handover both confirm",
                      r_hand_b.json().get("status")
                      == "handover_pending"
                      and r_hand_s.json().get("status") == "active"
                      and r_hand_s.json().get("handover", {}).get(
                          "other_photo_count") == 2
                      and _photos_b[0] not in r_hand_s.text,
                      f"{r_hand_b.status_code} {r_hand_s.status_code}")
                c.post(f"/api/rental-requests/{rent_req_id}/return",
                       json={"photo_urls": _photos_b},
                       headers=h_adjbuyer)
                r_return = c.post(
                    f"/api/rental-requests/{rent_req_id}/return",
                    json={"photo_urls": _photos_s}, headers=h_adj)
                check("adjacent rental return completes",
                      r_return.json().get("status") == "completed",
                      f"{r_return.status_code}")

            # (6) Short-video listing + feed; over-length refused.
            _video = ("https://res.cloudinary.com/smokecloud/video/"
                      f"upload/listings/{adj_id}/{adjtok}-v.mp4")
            r_sv = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} فيديو قصير", 700,
                videos=[_video],
                short_video={"enabled": True,
                             "duration_seconds": 30}),
                headers=h_adj)
            sv_id = r_sv.json().get("id") \
                if r_sv.status_code == 200 else None
            r_feed = c.get("/api/listings/short-videos",
                           params={"country_code": "SA"})
            r_sv_bad = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} فيديو طويل", 700, videos=[_video],
                short_video={"enabled": True,
                             "duration_seconds": 120}),
                headers=h_adj)
            r_sv_det = c.get(f"/api/listings/{sv_id}",
                             params={"country_code": "SA"})
            _sv_block = r_sv_det.json().get("short_video") or {}
            check("overnight short-video probe labelled honest",
                  _sv_block.get("duration_probe") in (
                      "measured", "unavailable", "not_probeable",
                      "disabled")
                  and (_sv_block.get("duration_declared") is True
                       or _sv_block.get("duration_probe")
                       == "measured"),
                  f"{_sv_block}")
            check("adjacent short-video create + feed + bound",
                  bool(sv_id)
                  and sv_id in {i.get("id") for i in
                                r_feed.json().get("items", [])}
                  and r_sv_bad.status_code == 422,
                  f"create={r_sv.status_code} "
                  f"feed={r_feed.status_code} "
                  f"bad={r_sv_bad.status_code}")

            # (6b) Live auction room over existing auction/WS.
            _auc = car_payload(f"SMOKE {adjtok} مزاد غرفة", 2000,
                               listing_format="auction")
            _auc["custom_fields"].update({
                "starting_bid": 2000, "min_increment": 100,
                "auction_duration": "3_days"})
            r_room_auc = c.post("/api/listings", json=_auc,
                                headers=h_adj)
            room_auc_id = r_room_auc.json().get("id") \
                if r_room_auc.status_code == 200 else None
            check("adjacent auction room listing create",
                  bool(room_auc_id), f"{r_room_auc.status_code} "
                  f"{r_room_auc.text[:140]}")
            if room_auc_id:
                r_live = c.post(
                    f"/api/auctions/{room_auc_id}/room/live",
                    json={"action": "start",
                          "title": "بث المزاد المباشر"},
                    headers=h_adj)
                r_presence = c.post(
                    f"/api/auctions/{room_auc_id}/room/presence",
                    headers=h_adjbuyer)
                r_msg = c.post(
                    f"/api/auctions/{room_auc_id}/room/messages",
                    json={"text": "مزايدة موفقة للجميع"},
                    headers=h_adjbuyer)
                c.post(f"/api/auctions/{room_auc_id}/room/live",
                       json={"action": "slow_mode",
                             "slow_mode_seconds": 60}, headers=h_adj)
                r_msg2 = c.post(
                    f"/api/auctions/{room_auc_id}/room/messages",
                    json={"text": "رسالة سريعة ثانية"},
                    headers=h_adjbuyer)
                c.post(f"/api/auctions/{room_auc_id}/room/live",
                       json={"action": "pin",
                             "pinned_message": "المعاينة قبل المزايدة"},
                       headers=h_adj)
                r_room = c.get(
                    f"/api/auctions/{room_auc_id}/room",
                    params={"country_code": "SA"})
                room = r_room.json().get("room", {}) \
                    if r_room.status_code == 200 else {}
                check("adjacent live room state/presence/chat/slow",
                      r_live.json().get("room", {}).get("status")
                      == "live"
                      and r_presence.json().get(
                          "presence_count", 0) >= 1
                      and r_msg.status_code == 200
                      and r_msg2.status_code == 429
                      and room.get("pinned_message")
                      == "المعاينة قبل المزايدة"
                      and room.get("streaming") == "not_configured"
                      and len(r_room.json().get("messages", [])) >= 1,
                      f"live={r_live.status_code} "
                      f"msg={r_msg.status_code}/{r_msg2.status_code} "
                      f"room={room}")
                r_live_end = c.post(
                    f"/api/auctions/{room_auc_id}/room/live",
                    json={"action": "end"}, headers=h_adj)
                check("adjacent live room end",
                      r_live_end.json().get("room", {}).get("status")
                      == "ended", f"{r_live_end.status_code}")

            # (7) Sold-price: both confirm same number; gate display.
            r_a4 = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} كنب للبيع المؤكد", 1000),
                headers=h_adj)
            a4 = r_a4.json().get("id") if r_a4.status_code == 200 \
                else None
            r_deal = c.post(f"/api/listings/{a4}/deal-confirmation",
                            json={"counterparty_id": adj_buyer_id,
                                  "final_price": 900,
                                  "consent_public": True},
                            headers=h_adj)
            deal_id = r_deal.json().get("id") \
                if r_deal.status_code == 200 else None
            check("adjacent deal confirmation propose",
                  bool(deal_id)
                  and r_deal.json().get("status") == "pending",
                  f"{r_deal.status_code} {r_deal.text[:140]}")
            if deal_id:
                r_deal_wrong = c.post(
                    f"/api/deal-confirmations/{deal_id}/respond",
                    json={"action": "confirm", "final_price": 850,
                          "consent_public": True},
                    headers=h_adjbuyer)
                r_deal_ok = c.post(
                    f"/api/deal-confirmations/{deal_id}/respond",
                    json={"action": "confirm", "final_price": 900,
                          "consent_public": True},
                    headers=h_adjbuyer)
                r_det_deal = c.get(f"/api/listings/{a4}",
                                   params={"country_code": "SA"})
                check("adjacent deal both-confirm marks sold + public",
                      r_deal_wrong.status_code == 422
                      and r_deal_ok.json().get("status") == "confirmed"
                      and r_det_deal.json().get("status") == "sold"
                      and r_det_deal.json().get(
                          "confirmed_sold_price", {}).get("price")
                      == 900,
                      f"wrong={r_deal_wrong.status_code} "
                      f"ok={r_deal_ok.status_code}")
            r_hist = c.get("/api/sold-prices/history", params={
                "category": "furniture", "country_code": "SA"})
            check("adjacent sold history below gate honest empty",
                  r_hist.status_code == 200
                  and r_hist.json().get("available") is False
                  and r_hist.json().get("aggregate") is None,
                  f"{r_hist.status_code} {r_hist.text[:140]}")
            async def _seed_deals():
                await server.db.deal_confirmations.insert_many([{
                    "id": f"{adjtok}-deal-{i}",
                    "country_code": "SA", "category": "games",
                    "subcategory": None, "city": "الرياض",
                    "listing_id": f"{adjtok}-sold-{i}",
                    "seller_id": f"{adjtok}-s{i % 3}",
                    "buyer_id": f"{adjtok}-b{i}",
                    "asking_price": 100 + i * 10,
                    "final_price": 100 + i * 10,
                    "status": "confirmed",
                    "confirmed_at": _dta.now(_tza.utc).isoformat(),
                } for i in range(5)])
            asyncio.run(_seed_deals())
            r_hist2 = c.get("/api/sold-prices/history", params={
                "category": "games", "country_code": "SA"})
            agg = r_hist2.json().get("aggregate") or {}
            check("adjacent sold history above gate median",
                  r_hist2.json().get("available") is True
                  and agg.get("median") == 120
                  and agg.get("samples") == 5
                  and agg.get("basis") == "both_parties_confirmed",
                  f"{r_hist2.status_code} {agg}")
            r_hist_bad = c.get("/api/sold-prices/history", params={
                "category": "games", "country_code": "XX"})
            check("adjacent sold history bad country 400",
                  r_hist_bad.status_code == 400,
                  f"{r_hist_bad.status_code}")
            # Mode filter on the main list.
            r_mode = c.get("/api/listings", params={
                "country_code": "SA", "listing_mode": "barter",
                "category": "furniture"})
            check("adjacent listings mode filter",
                  barter_id in {i.get("id") for i in
                                r_mode.json().get("items", [])}
                  and all(i.get("listing_mode") == "barter"
                          for i in r_mode.json().get("items", [])),
                  f"{r_mode.status_code}")
            # Mine lists + vacation read (route coverage).
            _mine_ok = True
            for _path in ("/api/reservations/mine",
                          "/api/rental-requests/mine",
                          "/api/deal-confirmations/mine",
                          "/api/users/me/vacation"):
                _r = c.get(_path, headers=h_adj)
                _mine_ok = _mine_ok and _r.status_code == 200
            check("adjacent mine lists + vacation read", _mine_ok)
            # ========================================================
            # Final sweep B: blind rating + delivery PIN, seriousness
            # + appeal, licence levels, possession challenge,
            # transparency, min-offer auto-reject, offer-to-
            # interested, favorite price-drop. No payments anywhere.
            # ========================================================
            if deal_id:
                r_pin = c.post(
                    f"/api/deal-confirmations/{deal_id}/delivery-pin",
                    json={}, headers=h_adj)
                pin = r_pin.json().get("pin") \
                    if r_pin.status_code == 200 else None
                r_pin_self = c.post(
                    f"/api/deal-confirmations/{deal_id}"
                    "/delivery-confirm",
                    json={"pin": pin or "000000"}, headers=h_adj)
                wrong_pin = "000000" if pin != "000000" else "111111"
                r_pin_wrong = c.post(
                    f"/api/deal-confirmations/{deal_id}"
                    "/delivery-confirm",
                    json={"pin": wrong_pin}, headers=h_adjbuyer)
                r_pin_ok = c.post(
                    f"/api/deal-confirmations/{deal_id}"
                    "/delivery-confirm",
                    json={"pin": pin or ""}, headers=h_adjbuyer)
                check("trustB delivery PIN mint/self/wrong/other",
                      bool(pin) and len(pin) == 6
                      and r_pin_self.status_code == 403
                      and r_pin_wrong.status_code == 422
                      and r_pin_ok.json().get("delivered") is True,
                      f"mint={r_pin.status_code} "
                      f"self={r_pin_self.status_code} "
                      f"wrong={r_pin_wrong.status_code} "
                      f"ok={r_pin_ok.status_code}")
                r_rate1 = c.post(
                    f"/api/deal-confirmations/{deal_id}/blind-rating",
                    json={"stars": 5, "comment": "تعامل راقٍ وسريع",
                          "would_deal_again": True},
                    headers=h_adjbuyer)
                r_mine_seller = c.get("/api/deal-ratings/mine",
                                      headers=h_adj)
                hidden = [i for i in
                          r_mine_seller.json().get("items", [])
                          if i.get("deal_id") == deal_id]
                check("trustB blind rating hidden from other side",
                      r_rate1.status_code == 200
                      and r_rate1.json().get("revealed_now") is False
                      and hidden
                      and "stars" not in hidden[0]
                      and hidden[0].get("status") == "hidden",
                      f"{r_rate1.status_code} {hidden}")
                r_rate_dup = c.post(
                    f"/api/deal-confirmations/{deal_id}/blind-rating",
                    json={"stars": 1}, headers=h_adjbuyer)
                r_rate2 = c.post(
                    f"/api/deal-confirmations/{deal_id}/blind-rating",
                    json={"stars": 4, "comment": "مشترٍ جاد"},
                    headers=h_adj)
                r_seller_ratings = c.get(
                    f"/api/sellers/{adj_id}/ratings")
                check("trustB blind reveal both + immutable + listed",
                      r_rate_dup.status_code == 409
                      and r_rate2.json().get("revealed_now") is True
                      and any(r.get("source") == "blind_deal"
                              and r.get("stars") == 5
                              for r in r_seller_ratings.json()
                              if isinstance(r, dict)),
                      f"dup={r_rate_dup.status_code} "
                      f"r2={r_rate2.status_code} "
                      f"{r_seller_ratings.text[:140]}")

            # Seriousness: seller has deal + bundle/reserve outcomes;
            # a fresh user is honestly insufficient. Appeal flow on
            # a seeded no-show event for the buyer.
            r_ser = c.get("/api/users/me/seriousness", headers=h_adj)
            r_ser_pub = c.get(f"/api/sellers/{adj_id}/seriousness",
                              params={"country_code": "SA"})
            r_ser_eg = c.get(f"/api/sellers/{adj_id}/seriousness",
                             params={"country_code": "EG"})
            check("trustB seriousness explained + country isolation",
                  r_ser.status_code == 200
                  and "events" in r_ser.json()
                  and r_ser.json().get("basis")
                  == "recorded_outcomes_only"
                  and "events" not in r_ser_pub.json()
                  and r_ser_eg.json().get("available") is False,
                  f"{r_ser.status_code} {r_ser.text[:140]}")
            async def _seed_noshow():
                await server.db.viewing_appointments.insert_one({
                    "id": f"{adjtok}-noshow", "country_code": "SA",
                    "listing_id": a1, "seller_id": adj_id,
                    "buyer_id": adj_buyer_id, "status": "no_show_reported",
                    "no_show_reported_by": [adj_id],
                    "proposed_at": _dta.now(_tza.utc).isoformat(),
                    "created_at": _dta.now(_tza.utc).isoformat(),
                    "updated_at": _dta.now(_tza.utc).isoformat(),
                    "history": [{"action": "report_no_show",
                                 "by": adj_id,
                                 "at": _dta.now(_tza.utc)
                                 .isoformat()}]})
            asyncio.run(_seed_noshow())
            r_ser_b = c.get("/api/users/me/seriousness",
                            headers=h_adjbuyer)
            noshow = [e for e in r_ser_b.json().get("events", [])
                      if e.get("kind") == "viewing_no_show"]
            appeal_id = None
            if noshow:
                r_appeal = c.post(
                    "/api/users/me/seriousness/appeals", json={
                        "event_key": noshow[0]["key"],
                        "reason": "وصلت في الموعد والبائع لم يحضر أصلًا"},
                    headers=h_adjbuyer)
                appeal_id = r_appeal.json().get("id") \
                    if r_appeal.status_code == 200 else None
            check("trustB seriousness no-show event + appeal filed",
                  bool(noshow) and bool(appeal_id),
                  f"{r_ser_b.status_code} {noshow}")
            if appeal_id and h_admin:
                r_queue = c.get("/api/admin/seriousness-appeals",
                                headers=h_admin)
                r_decide = c.put(
                    f"/api/admin/seriousness-appeals/{appeal_id}",
                    json={"decision": "accepted",
                          "note": "ثبت حضور المشتري"},
                    headers=h_admin)
                r_ser_b2 = c.get("/api/users/me/seriousness",
                                 headers=h_adjbuyer)
                check("trustB appeal accepted excludes event",
                      r_queue.status_code == 200
                      and r_decide.status_code == 200
                      and any(e.get("excluded_by_appeal")
                              for e in r_ser_b2.json()
                              .get("events", [])),
                      f"q={r_queue.status_code} "
                      f"d={r_decide.status_code}")

            # Licence: declared stays declared until admin verifies;
            # number masked, hash never leaves.
            r_lic = c.post("/api/users/me/licence-declaration", json={
                "licence_type": "commercial",
                "licence_number": "1010-555-123"}, headers=h_adj)
            lic_levels = {l["key"]: l for l in
                          r_lic.json().get("levels", [])}
            check("trustB licence declared masked not verified",
                  r_lic.status_code == 200
                  and lic_levels.get("licence", {}).get("status")
                  == "declared"
                  and lic_levels.get("licence", {})
                  .get("number_masked", "").startswith("***")
                  and "number_hash" not in r_lic.text
                  and "1010-555-123" not in r_lic.text,
                  f"{r_lic.status_code} {r_lic.text[:160]}")
            if h_admin:
                r_lic_q = c.get(
                    "/api/admin/licence-verifications",
                    params={"status": "pending",
                            "country_code": "SA"},
                    headers=h_admin)
                _lic_items = r_lic_q.json().get("items", [])
                check("overnight licence queue pending masked",
                      r_lic_q.status_code == 200
                      and any(i.get("user_id") == adj_id
                              and str(i.get("number_masked") or "")
                              .startswith("***")
                              for i in _lic_items)
                      and "number_hash" not in r_lic_q.text
                      and "1010-555-123" not in r_lic_q.text,
                      f"{r_lic_q.status_code} "
                      f"{r_lic_q.text[:160]}")
                r_live = c.get("/api/admin/live-infra",
                               headers=h_admin)
                r_live_no = c.get("/api/admin/live-infra",
                                  headers=h_adj)
                check("overnight live-infra honest not_configured",
                      r_live.status_code == 200
                      and r_live.json().get("streaming")
                      == "not_configured"
                      and r_live.json().get("camera_live") is False
                      and r_live_no.status_code in (401, 403),
                      f"{r_live.status_code} {r_live.text[:140]}")
                r_lic_v = c.put(
                    f"/api/admin/users/{adj_id}/licence-verification",
                    json={"verified": True, "expires_days": 365},
                    headers=h_admin)
                r_ver = c.get("/users/me/verification"
                              .replace("/users", "/api/users"),
                              headers=h_adj)
                v_levels = {l["key"]: l for l in
                            r_ver.json().get("levels", [])}
                check("trustB licence admin-verified tier",
                      r_lic_v.status_code == 200
                      and v_levels.get("licence", {}).get("status")
                      == "verified"
                      and r_ver.json().get("tier") == "licence",
                      f"{r_lic_v.status_code} {r_ver.text[:140]}")
                r_lic_qa = c.get(
                    "/api/admin/licence-verifications",
                    params={"status": "approved"},
                    headers=h_admin)
                check("overnight licence queue approved",
                      any(i.get("user_id") == adj_id
                          for i in r_lic_qa.json().get("items", [])),
                      f"{r_lic_qa.status_code}")
                # Reject path: fresh declaration, admin rejects,
                # queue shows rejected and pending excludes it.
                c.delete("/api/users/me/licence-declaration",
                         headers=h_adj)
                c.post("/api/users/me/licence-declaration", json={
                    "licence_type": "dealer",
                    "licence_number": "2020-777-456"},
                    headers=h_adj)
                c.put(f"/api/admin/users/{adj_id}"
                      "/licence-verification",
                      json={"verified": False,
                            "note": "smoke reject"},
                      headers=h_admin)
                r_lic_qr = c.get(
                    "/api/admin/licence-verifications",
                    params={"status": "rejected"},
                    headers=h_admin)
                r_lic_qp = c.get(
                    "/api/admin/licence-verifications",
                    params={"status": "pending"},
                    headers=h_admin)
                check("overnight licence queue rejected!=pending",
                      any(i.get("user_id") == adj_id
                          for i in r_lic_qr.json().get("items", []))
                      and not any(
                          i.get("user_id") == adj_id
                          for i in r_lic_qp.json().get("items", []))
                      and "2020-777-456" not in r_lic_qr.text,
                      f"{r_lic_qr.status_code}")
                r_lic_del = c.delete(
                    "/api/users/me/licence-declaration",
                    headers=h_adj)
                check("trustB licence declaration delete",
                      r_lic_del.status_code == 200,
                      f"{r_lic_del.status_code}")

            # Possession challenge on a1: wrong code, right code,
            # fresh badge public, challenge never public.
            r_ch = c.post(f"/api/listings/{a1}/possession-challenge",
                          json={}, headers=h_adj)
            ch_code = r_ch.json().get("code") \
                if r_ch.status_code == 200 else None
            r_ch_wrong = c.post(
                f"/api/listings/{a1}/possession-challenge/complete",
                json={"code": "ZZZZZZ",
                      "photo_url": own_image(adj_id, "poss1")},
                headers=h_adj)
            r_ch_ok = c.post(
                f"/api/listings/{a1}/possession-challenge/complete",
                json={"code": ch_code or "",
                      "photo_url": own_image(adj_id, "poss1")},
                headers=h_adj)
            r_det_poss = c.get(f"/api/listings/{a1}",
                               params={"country_code": "SA"})
            check("trustB possession challenge + fresh badge honest",
                  bool(ch_code)
                  and r_ch_wrong.status_code == 422
                  and r_ch_ok.status_code == 200
                  and r_det_poss.json().get("possession", {})
                  .get("basis")
                  == "seller_photo_with_one_time_code"
                  and r_det_poss.json().get("possession", {})
                  .get("platform_ocr_verified") is False
                  and r_det_poss.json().get("possession", {})
                  .get("ocr_status") == "unavailable"
                  and "possession_challenge"
                  not in r_det_poss.json(),
                  f"ch={r_ch.status_code} "
                  f"wrong={r_ch_wrong.status_code} "
                  f"ok={r_ch_ok.status_code} "
                  f"{r_det_poss.text[:140]}")
            r_ch_del = c.delete(
                f"/api/listings/{a1}/possession-challenge",
                headers=h_adj)
            r_det_poss2 = c.get(f"/api/listings/{a1}",
                                params={"country_code": "SA"})
            check("trustB possession revoke removes badge",
                  r_ch_del.status_code == 200
                  and not r_det_poss2.json().get("possession"),
                  f"{r_ch_del.status_code}")

            # Minimum offer: public floor shown, hidden floor never
            # shown, below-floor auto-rejected + buyer notified.
            r_min_pub = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} حد أدنى ظاهر", 1000,
                min_offer_amount=700, min_offer_visibility="public"),
                headers=h_adj)
            min_pub_id = r_min_pub.json().get("id") \
                if r_min_pub.status_code == 200 else None
            r_min_hid = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} حد أدنى مخفي", 1000,
                min_offer_amount=700, min_offer_visibility="hidden"),
                headers=h_adj)
            min_hid_id = r_min_hid.json().get("id") \
                if r_min_hid.status_code == 200 else None
            r_det_pub = c.get(f"/api/listings/{min_pub_id}",
                              params={"country_code": "SA"})
            r_det_hid = c.get(f"/api/listings/{min_hid_id}",
                              params={"country_code": "SA"})
            r_det_own = c.get(f"/api/listings/{min_hid_id}",
                              params={"country_code": "SA"},
                              headers=h_adj)
            check("trustB min-offer public shown hidden secret owner",
                  r_det_pub.json().get("min_offer", {}).get("amount")
                  == 700
                  and not r_det_hid.json().get("min_offer")
                  and "min_offer_amount" not in r_det_hid.json()
                  and r_det_own.json().get("min_offer_amount") == 700,
                  f"pub={r_det_pub.status_code} "
                  f"hid={r_det_hid.status_code}")
            r_low = c.post(f"/api/listings/{min_hid_id}/offers", json={
                "amount": 500, "message": "عرض منخفض للفحص"},
                headers=h_adjbuyer)
            check("trustB below-floor offer auto-rejected no leak",
                  r_low.status_code == 200
                  and r_low.json().get("status") == "auto_rejected"
                  and "700" not in r_low.text,
                  f"{r_low.status_code} {r_low.text[:160]}")

            # Offer-to-interested: favorite buyer gets it, stranger
            # does not; accept folds to accepted listing offer.
            c.post(f"/api/favorites/{min_pub_id}",
                   headers=h_adjbuyer)
            r_oti = c.post(
                f"/api/listings/{min_pub_id}/offer-to-interested",
                json={"discount_percent": 10,
                      "message": "سعر خاص للمهتمين"},
                headers=h_adj)
            r_so_buyer = c.get("/api/seller-offers/mine",
                               headers=h_adjbuyer)
            r_so_other = c.get("/api/seller-offers/mine",
                               headers=h_adjother)
            so = [i for i in r_so_buyer.json().get("items", [])
                  if i.get("listing_id") == min_pub_id]
            check("trustB offer-to-interested interested only",
                  r_oti.status_code == 200
                  and r_oti.json().get("sent", 0) >= 1
                  and bool(so)
                  and not [i for i in
                           r_so_other.json().get("items", [])
                           if i.get("listing_id") == min_pub_id],
                  f"{r_oti.status_code} {r_oti.text[:140]}")
            if so:
                r_so_acc = c.post(
                    f"/api/seller-offers/{so[0]['id']}/respond",
                    json={"action": "accept"}, headers=h_adjbuyer)
                r_offers_mine = c.get("/api/offers/mine",
                                      params={"role": "buyer"},
                                      headers=h_adjbuyer)
                check("trustB seller offer accept folds offline",
                      r_so_acc.status_code == 200
                      and any(o.get("listing_id") == min_pub_id
                              and o.get("status") == "accepted"
                              for o in (r_offers_mine.json()
                                        if isinstance(
                                            r_offers_mine.json(),
                                            list) else
                                        r_offers_mine.json()
                                        .get("items", []))),
                      f"{r_so_acc.status_code} "
                      f"{r_offers_mine.text[:140]}")
            r_oti_cool = c.post(
                f"/api/listings/{min_pub_id}/offer-to-interested",
                json={"discount_percent": 15}, headers=h_adj)
            check("trustB offer-to-interested cooldown",
                  r_oti_cool.status_code == 429,
                  f"{r_oti_cool.status_code}")

            # Favorite price-drop: favorite (not watcher) notified.
            r_fav = c.post("/api/listings", json=furniture_payload(
                f"SMOKE {adjtok} مفضلة تنخفض", 1000), headers=h_adj)
            fav_id = r_fav.json().get("id") \
                if r_fav.status_code == 200 else None
            c.post(f"/api/favorites/{fav_id}", headers=h_adjother)
            r_drop = c.put(f"/api/listings/{fav_id}", json={
                "price": 800}, headers=h_adj)
            _drop_notifs = wait_notifs(
                h_adjother,
                lambda items: any(
                    n.get("type") == "price_drop" for n in items))
            check("trustB favorite price-drop alert",
                  r_drop.status_code == 200
                  and any(n.get("type") == "price_drop"
                          for n in _drop_notifs),
                  f"drop={r_drop.status_code} "
                  f"notifs={len(_drop_notifs)}")

            # Transparency: real counts, gated metrics withheld,
            # country isolation, bad country refused.
            r_tr = c.get("/api/trust/transparency",
                         params={"country_code": "SA"})
            metrics = {m["key"]: m for m in
                       r_tr.json().get("metrics", [])}
            r_tr_bad = c.get("/api/trust/transparency",
                             params={"country_code": "XX"})
            check("trustB transparency gated honest counts",
                  r_tr.status_code == 200
                  and r_tr.json().get("basis")
                  == "recorded_platform_outcomes_only"
                  and r_tr.json().get("payment_model")
                  == "offline_between_parties"
                  and r_tr.json().get("counts", {})
                  .get("confirmed_deals", 0) >= 1
                  and all(m.get("value") is not None
                          or m.get("available") is False
                          for m in metrics.values())
                  and r_tr_bad.status_code == 400,
                  f"{r_tr.status_code} {r_tr.text[:200]}")
            # Remaining-build: admin pagination totals, seller-type
            # materialization, dashboard banned counterparts, appeal
            # rate CAS.
            if h_admin:
                r_rep1 = c.get("/api/admin/reports", params={
                    "limit": 2, "skip": 0}, headers=h_admin)
                r_rep2 = c.get("/api/admin/reports", params={
                    "limit": 2, "skip": 2}, headers=h_admin)
                _rep_total = r_rep1.headers.get("x-total-count")
                check("remaining admin reports pagination total",
                      r_rep1.status_code == 200
                      and _rep_total is not None
                      and int(_rep_total) >= len(r_rep1.json())
                      and not ({r["id"] for r in r_rep1.json()}
                               & {r["id"] for r in r_rep2.json()}),
                      f"{r_rep1.status_code} total={_rep_total}")
                r_ser_q = c.get("/api/admin/seriousness-appeals",
                                params={"status": "all", "limit": 1,
                                        "offset": 0,
                                        "country_code": "SA"},
                                headers=h_admin)
                r_ser_bad = c.get("/api/admin/seriousness-appeals",
                                  params={"country_code": "XX"},
                                  headers=h_admin)
                check("remaining seriousness queue total+country",
                      r_ser_q.status_code == 200
                      and isinstance(r_ser_q.json().get("total"), int)
                      and len(r_ser_q.json().get("items", [])) <= 1
                      and r_ser_bad.status_code == 422,
                      f"{r_ser_q.status_code} {r_ser_q.text[:120]}")
            async def _seed_mat():
                _now = _dta.now(_tza.utc)
                base = {"country_code": "SA", "price": 5000,
                        "category": "cars", "status": "active",
                        "moderation": "approved",
                        "created_at": _now.isoformat(),
                        "expires_at": (_now + _tda(days=30)).isoformat(),
                        "images": ["https://img.example/x.jpg"],
                        "search_blob": "remainingmat"}
                await server.db.users.insert_one({
                    "id": f"{adjtok}-matdecl", "country_code": "SA",
                    "name": "Mat Decl",
                    "email": f"{adjtok}-matdecl@smoke.example"})
                await server.db.listings.insert_many([
                    {**base, "id": f"{adjtok}-matdecl1",
                     "user_id": f"{adjtok}-matdecl",
                     "title": "RemainingMat declared",
                     "custom_fields": {"seller_type": "dealer"},
                     "seller_type_declared_trader": True},
                    {**base, "id": f"{adjtok}-matind1",
                     "user_id": f"{adjtok}-matdecl",
                     "title": "RemainingMat plain",
                     "custom_fields": {"seller_type": "individual"},
                     "seller_type_declared_trader": False},
                ])
            asyncio.run(_seed_mat())
            r_trader = c.get("/api/listings", params={
                "country_code": "SA", "seller_type": "trader",
                "q": "RemainingMat", "limit": 20})
            r_ind = c.get("/api/listings", params={
                "country_code": "SA", "seller_type": "individual",
                "q": "RemainingMat", "limit": 20})
            _trader_ids = {i["id"] for i in
                           r_trader.json().get("items", [])}
            _ind_ids = {i["id"] for i in r_ind.json().get("items", [])}
            check("remaining seller_type materialized filter",
                  f"{adjtok}-matdecl1" in _trader_ids
                  and f"{adjtok}-matind1" not in _trader_ids
                  and f"{adjtok}-matind1" in _ind_ids
                  and f"{adjtok}-matdecl1" not in _ind_ids
                  and "seller_type_declared_trader"
                  not in r_trader.text,
                  f"trader={_trader_ids} ind={_ind_ids}")
            if h_adj and adj_id:
                r_dash0 = c.get("/api/seller/dashboard",
                                params={"country_code": "SA"},
                                headers=h_adj)
                async def _seed_banned_counterpart():
                    await server.db.users.insert_one({
                        "id": f"{adjtok}-bannedbuyer",
                        "country_code": "SA", "banned": True,
                        "email": f"{adjtok}-banned@smoke.example"})
                    await server.db.listing_offers.insert_one({
                        "id": f"{adjtok}-bannedoffer",
                        "seller_id": adj_id,
                        "buyer_id": f"{adjtok}-bannedbuyer",
                        "country_code": "SA", "status": "pending"})
                    await server.db.conversations.insert_one({
                        "id": f"{adjtok}-bannedchat",
                        "participants": [adj_id,
                                         f"{adjtok}-bannedbuyer"],
                        "country_code": "SA",
                        f"unread_{adj_id}": 7})
                asyncio.run(_seed_banned_counterpart())
                r_dash1 = c.get("/api/seller/dashboard",
                                params={"country_code": "SA"},
                                headers=h_adj)
                check("remaining dashboard banned counterpart excluded",
                      r_dash0.status_code == 200
                      and r_dash1.json().get("offers", {}).get("total")
                      == r_dash0.json().get("offers", {}).get("total")
                      and r_dash1.json().get("chats")
                      == r_dash0.json().get("chats"),
                      f"{r_dash1.status_code} "
                      f"{r_dash1.json().get('offers')} "
                      f"{r_dash1.json().get('chats')}")
            async def _appeal_cas():
                stamps = await asyncio.gather(*[
                    server._claim_appeal_rate_slot(
                        f"{adjtok}-rateuser",
                        f"2026-12-12T00:00:{i:02d}+00:00")
                    for i in range(9)])
                return [t for t in stamps if t]
            _claimed = asyncio.run(_appeal_cas())
            check("remaining appeal rate CAS cap",
                  len(_claimed) == 3, f"claimed={len(_claimed)}")
            c.cookies.clear()

            # Reaudit 2026-12-12 gaps: feed, indexing layers,
            # finance calc, trend, bulk import, multi-location,
            # bundle preset, share pack, trade-in, auto-reply,
            # collections, entity, analytics, showcase/schedule.
            r_feed = c.get("/feed.xml", params={"country_code": "SA"})
            r_atom = c.get("/api/feed.atom",
                           params={"country_code": "EG"})
            check("reaudit RSS+Atom feed country-isolated",
                  r_feed.status_code == 200
                  and "<rss" in r_feed.text
                  and r_atom.status_code == 200
                  and "<feed" in r_atom.text,
                  f"{r_feed.status_code} {r_atom.status_code}")
            r_layers = c.get("/api/seo/indexing-layers")
            _layers = r_layers.json().get("layers", {})
            check("reaudit indexing layers honest status",
                  r_layers.status_code == 200
                  and "bing_submit_url_batch" in _layers
                  and "google_indexing_jobs_only" in _layers
                  and _layers["google_indexing_jobs_only"].get(
                      "scope", "").startswith("JobPosting"),
                  f"{r_layers.status_code}")
            r_cron_no = c.post("/api/cron/indexing-layers")
            check("reaudit indexing cron secret-gated",
                  r_cron_no.status_code == 403,
                  f"{r_cron_no.status_code}")
            r_calc = c.post("/api/tools/finance-calculator", json={
                "price": 120000, "down_payment": 20000, "months": 12,
                "annual_rate_pct": 0})
            check("reaudit finance calculator illustrative",
                  r_calc.status_code == 200
                  and r_calc.json().get("illustrative") is True
                  and r_calc.json().get("monthly_payment")
                  == round(100000 / 12, 2),
                  f"{r_calc.status_code} {r_calc.text[:120]}")
            r_trend = c.get("/api/market/price-trend", params={
                "country_code": "SA", "category": "furniture",
                "months": 3})
            check("reaudit price trend gated series",
                  r_trend.status_code == 200
                  and len(r_trend.json().get("series", [])) == 3
                  and r_trend.json().get("basis") == "asking_prices",
                  f"{r_trend.status_code}")
            _csv = (
                "external_id,title,description,price,category,"
                "subcategory,city,cf_furniture_type,cf_condition\n"
                f"bulk1,SMOKE {adjtok} كنب مستورد,وصف تفصيلي كافٍ "
                "للاستيراد الجماعي,1500,furniture,majlis_sofas,الرياض,sofa,excellent\n"
                f"bulk2,SMOKE {adjtok} طاولة مستوردة,وصف تفصيلي كافٍ "
                "للاستيراد الجماعي,700,furniture,majlis_sofas,جدة,sofa,excellent\n")
            r_prev = c.post("/api/seller/bulk-import/preview",
                            json={"csv_text": _csv,
                                  "country_code": "SA"},
                            headers=h_adj)
            r_commit = c.post("/api/seller/bulk-import/commit",
                              json={"csv_text": _csv,
                                    "country_code": "SA"},
                              headers=h_adj)
            _bulk_ids = [r.get("listing_id") for r in
                         r_commit.json().get("results", [])]
            check("reaudit bulk import preview+commit",
                  r_prev.status_code == 200
                  and r_prev.json().get("valid") == 2
                  and r_commit.status_code == 200
                  and r_commit.json().get("created") == 2,
                  f"{r_prev.status_code} {r_commit.status_code} "
                  f"{r_commit.text[:160]}")
            _csv2 = _csv.replace(",1500,", ",1400,")
            r_commit2 = c.post("/api/seller/bulk-import/commit",
                               json={"csv_text": _csv2,
                                     "country_code": "SA"},
                               headers=h_adj)
            check("reaudit bulk import upsert updates not duplicates",
                  r_commit2.json().get("updated") == 2
                  and r_commit2.json().get("created") == 0,
                  f"{r_commit2.text[:160]}")
            r_multi = c.get("/api/search/multi-location", params={
                "locations": "الرياض,جدة", "country_code": "SA",
                "category": "furniture"})
            r_multi_eg = c.get("/api/search/multi-location", params={
                "locations": "الرياض,جدة", "country_code": "EG",
                "category": "furniture"})
            check("reaudit multi-location search isolation",
                  r_multi.status_code == 200
                  and r_multi.json().get("total", 0) >= 1
                  and all(i.get("country_code") == "SA"
                          for i in r_multi.json().get("items", []))
                  and all(i.get("country_code") == "EG"
                          for i in r_multi_eg.json().get("items", [])),
                  f"{r_multi.status_code} {r_multi_eg.status_code}")
            r_preset = c.put("/api/seller/bundle-preset", json={
                "tiers": {"2": 5, "3": 10, "5": 15},
                "country_code": "SA"}, headers=h_adj)
            r_preset_get = c.get(
                f"/api/sellers/{adj_id}/bundle-preset",
                params={"country_code": "SA", "items": 4})
            check("reaudit bundle preset tiers",
                  r_preset.status_code == 200
                  and r_preset_get.json().get(
                      "applicable_discount_pct") == 10,
                  f"{r_preset.status_code}")
            _bulk1 = _bulk_ids[0] if _bulk_ids else None
            r_share = c.get(f"/api/listings/{_bulk1}/share-pack",
                            params={"country_code": "SA"})
            r_share_eg = c.get(f"/api/listings/{_bulk1}/share-pack",
                               params={"country_code": "EG"})
            check("reaudit share pack QR+links isolation",
                  r_share.status_code == 200
                  and r_share.json().get("qr_payload")
                  and "whatsapp" in r_share.json().get("links", {})
                  and r_share_eg.status_code == 404,
                  f"{r_share.status_code} {r_share_eg.status_code}")
            r_trade = c.post(f"/api/listings/{_bulk1}/trade-in", json={
                "trade_in_value": 500,
                "trade_in_title": "كنب قديم للاستبدال",
                "country_code": "SA"}, headers=h_adjbuyer)
            r_trade_list = c.get("/api/seller/trade-ins",
                                 headers=h_adj)
            check("reaudit trade-in difference + seller list",
                  r_trade.status_code == 200
                  and r_trade.json().get("estimated_difference")
                  == 900
                  and any(t.get("id") == r_trade.json().get("id")
                          for t in r_trade_list.json().get(
                              "items", [])),
                  f"{r_trade.status_code} {r_trade.text[:140]}")
            r_ar = c.put("/api/seller/auto-reply", json={
                "enabled": True,
                "template": "نعم، {title} ما زال متاحًا بسعر {price}"},
                headers=h_adj)
            r_chat = c.post("/api/chat/send", json={
                "receiver_id": adj_id, "listing_id": _bulk1,
                "text": "لسه متاح؟"}, headers=h_adjbuyer)
            async def _auto_msgs():
                return await server.db.messages.find(
                    {"convo_id": "_".join(sorted(
                        [adj_id, adj_buyer_id])),
                     "auto_reply": True}, {"_id": 0}).to_list(
                         length=10)
            _autos = asyncio.run(_auto_msgs())
            check("reaudit auto-reply opt-in fires marked",
                  r_ar.status_code == 200
                  and r_chat.status_code == 200
                  and len(_autos) >= 1
                  and "متاحًا" in (_autos[-1].get("text") or ""),
                  f"{r_ar.status_code} {r_chat.status_code} "
                  f"autos={len(_autos)}")
            r_col = c.post("/api/collections", json={
                "title": "أثاث مشترك", "listing_ids": [_bulk1],
                "country_code": "SA"}, headers=h_adj)
            _col_id = r_col.json().get("id")
            r_join = c.post(f"/api/collections/{_col_id}/join",
                            json={}, headers=h_adjbuyer)
            check("reaudit shared collection join",
                  r_col.status_code == 200
                  and r_join.status_code == 200
                  and adj_buyer_id in r_join.json().get(
                      "member_ids", []),
                  f"{r_col.status_code} {r_join.status_code}")
            # Post-merge verification 2026-12-12: cover the 7 routes
            # route_coverage reported uncovered on merged main.
            r_feed_api = c.get("/api/feed.xml",
                               params={"country_code": "SA"})
            r_atom_root = c.get("/feed.atom",
                                params={"country_code": "EG"})
            check("postmerge feed api+xml and root atom",
                  r_feed_api.status_code == 200
                  and "<rss" in r_feed_api.text
                  and r_atom_root.status_code == 200
                  and "<feed" in r_atom_root.text,
                  f"{r_feed_api.status_code} "
                  f"{r_atom_root.status_code}")
            r_ar_get = c.get("/api/seller/auto-reply",
                             headers=h_adj)
            r_ar_prev = c.post(
                "/api/seller/auto-reply/preview",
                json={"enabled": True,
                      "template": "نعم، {title} متاح بسعر {price}"},
                headers=h_adj)
            check("postmerge auto-reply get+preview",
                  r_ar_get.status_code == 200
                  and r_ar_get.json().get("enabled") is True
                  and r_ar_prev.status_code == 200
                  and "50000" in r_ar_prev.json().get(
                      "preview", ""),
                  f"{r_ar_get.status_code} {r_ar_prev.status_code}")
            r_mine = c.get("/api/collections/mine", headers=h_adj)
            r_add_item = c.post(
                f"/api/collections/{_col_id}/items",
                json={"listing_id": _bulk_ids[1]},
                headers=h_adj)
            check("postmerge collections mine+add item",
                  r_mine.status_code == 200
                  and any(i.get("id") == _col_id
                          for i in r_mine.json().get("items", []))
                  and r_add_item.status_code == 200
                  and r_add_item.json().get("id") == _col_id,
                  f"{r_mine.status_code} {r_add_item.status_code}")
            r_cron_renews = c.post("/api/cron/scheduled-renews")
            check("postmerge scheduled-renews cron secret-gated",
                  r_cron_renews.status_code == 403,
                  f"{r_cron_renews.status_code}")
            async def _seed_entity():
                _now = _dta.now(_tza.utc)
                await server.db.listings.insert_many([{
                    "id": f"{adjtok}-ent{i}", "user_id": adj_id,
                    "country_code": "SA", "price": 500000 + i,
                    "category": "realestate", "status": "active",
                    "moderation": "approved",
                    "title": f"SMOKE {adjtok} شقة كمبوند {i}",
                    "city": "الرياض",
                    "custom_fields": {
                        "compound_name": "كمبوند الدخان"},
                    "created_at": _now.isoformat(),
                    "images": ["https://img.example/x.jpg"],
                    "search_blob": "smokeentity",
                } for i in range(3)])
            asyncio.run(_seed_entity())
            r_ent = c.get("/api/entities/compound/كمبوند-الدخان",
                          params={"country_code": "SA"})
            check("reaudit compound entity gated capsule",
                  r_ent.status_code == 200
                  and r_ent.json().get("capsule", {}).get(
                      "listing_count") == 3
                  and r_ent.json().get("indexable") is False,
                  f"{r_ent.status_code} {r_ent.text[:140]}")
            r_analytics = c.get("/api/seller/analytics",
                                params={"days": 7}, headers=h_adj)
            check("reaudit seller analytics series",
                  r_analytics.status_code == 200
                  and len(r_analytics.json().get("series", [])) == 7
                  and "impressions" in r_analytics.json().get(
                      "totals", {}),
                  f"{r_analytics.status_code}")
            r_sched = c.post("/api/seller/scheduled-renew", json={
                "listing_id": _bulk1,
                "run_at": "2027-01-01T00:00:00Z"}, headers=h_adj)
            check("reaudit scheduled renew free",
                  r_sched.status_code == 200
                  and r_sched.json().get("charged_coins") == 0,
                  f"{r_sched.status_code} {r_sched.text[:120]}")
            r_show_no = c.post("/api/seller/showcase", json={
                "listing_ids": [_bulk1],
                "idempotency_key": f"showcase-{adjtok}-1"},
                headers=h_adj)
            check("reaudit showcase coins-gated honest",
                  r_show_no.status_code in (200, 402, 403, 409),
                  f"{r_show_no.status_code} {r_show_no.text[:120]}")
            async def _seed_ur():
                _doc = await server.db.listings.find_one(
                    {"id": _bulk1}, {"_id": 0})
                _hash = server._listing_source_fingerprint(_doc)
                await server.db.listings.update_one(
                    {"id": _bulk1},
                    {"$set": {"seo_localizations.ur": {
                        "title": "اردو عنوان",
                        "description": "اردو تفصیل",
                        "source_hash": _hash}}})
            asyncio.run(_seed_ur())
            r_bot_ur = c.get(f"/api/seo/listing/{_bulk1}",
                             params={"lang": "ur"},
                             headers={"User-Agent": "Googlebot"})
            check("reaudit bot HTML ur localisation rendered",
                  r_bot_ur.status_code == 200
                  and 'lang="ur"' in r_bot_ur.text
                  and "اردو عنوان" in r_bot_ur.text,
                  f"{r_bot_ur.status_code}")


            # ========================================================
            # Novel features: coin-stake meetup, price-drop schedule,
            # wanted-ads matching. Burn goes to the community pool,
            # never to the counterparty.
            # ========================================================
            _nv_phone = "".join(
                str(int(ch, 16) % 10) for ch in suffix)
            _, h_nvbuyer = register2(
                "Smoke Novel Buyer", "smoke_novel_buyer",
                f"56{_nv_phone[1:8]}", "SA")
            nv_buyer_id = me_id(h_nvbuyer) if h_nvbuyer else None
            r_nv = c.post(
                "/api/listings",
                json=car_payload(f"SMOKE novel كامري {suffix[:6]}",
                                 10000),
                headers=h_adj)
            nv_lid = r_nv.json().get("id") \
                if r_nv.status_code == 200 else None
            check("novel setup listing+buyer",
                  bool(nv_lid and nv_buyer_id),
                  f"{r_nv.status_code} {r_nv.text[:120]}")
            if nv_lid and nv_buyer_id:
                async def _nv_seed_coins():
                    for _uid in (adj_id, nv_buyer_id):
                        await server.db.users.update_one(
                            {"id": _uid},
                            {"$set": {"coins_balance": 100,
                                      "email_verified": True}})
                asyncio.run(_nv_seed_coins())
                r_cfg_nv = c.get("/api/viewings/stake-config",
                                 headers=h_nvbuyer)
                check("novel stake-config tiers+pool",
                      r_cfg_nv.status_code == 200
                      and r_cfg_nv.json().get("tiers") == [5, 10, 20]
                      and r_cfg_nv.json().get("burn_destination")
                      == "community_pool"
                      and r_cfg_nv.json().get("balance") == 100,
                      f"{r_cfg_nv.status_code} {r_cfg_nv.text[:140]}")
                from datetime import datetime as _dtnv
                from datetime import timedelta as _tdnv
                from datetime import timezone as _tznv
                _when_nv = (_dtnv.now(_tznv.utc)
                            + _tdnv(days=1)).isoformat()
                r_prop_nv = c.post("/api/viewings", json={
                    "listing_id": nv_lid, "proposed_at": _when_nv,
                    "place_name": "مواقف مول الرياض بارك"},
                    headers=h_nvbuyer)
                nv_vid = r_prop_nv.json().get("id") \
                    if r_prop_nv.status_code == 200 else None
                c.post(f"/api/viewings/{nv_vid}/respond",
                       json={"action": "accept"}, headers=h_adj)
                r_stake_b = c.post(
                    f"/api/viewings/{nv_vid}/stake",
                    json={"tier": 10}, headers=h_nvbuyer)
                r_stake_mismatch = c.post(
                    f"/api/viewings/{nv_vid}/stake",
                    json={"tier": 20}, headers=h_adj)
                r_stake_s = c.post(
                    f"/api/viewings/{nv_vid}/stake",
                    json={"tier": 10}, headers=h_adj)
                r_code_nv = c.post(
                    f"/api/viewings/{nv_vid}/stake/code",
                    headers=h_adj)
                _seller_code = r_code_nv.json().get("my_checkin_code") \
                    if r_code_nv.status_code == 200 else None
                check("novel stake both parties + tier match law",
                      r_stake_b.status_code == 200
                      and r_stake_b.json().get("stake", {})
                      .get("balance") == 90
                      and r_stake_mismatch.status_code == 422
                      and r_stake_s.status_code == 200
                      and bool(_seller_code),
                      f"b={r_stake_b.status_code} "
                      f"mismatch={r_stake_mismatch.status_code} "
                      f"s={r_stake_s.status_code}")
                async def _nv_move_viewing(vid, when):
                    await server.db.viewing_appointments.update_one(
                        {"id": vid},
                        {"$set": {"proposed_at": when.isoformat()}})
                asyncio.run(_nv_move_viewing(
                    nv_vid, _dtnv.now(_tznv.utc)))
                r_bad_code = c.post(
                    f"/api/viewings/{nv_vid}/check-in",
                    json={"code": "000000"}, headers=h_nvbuyer)
                r_checkin = c.post(
                    f"/api/viewings/{nv_vid}/check-in",
                    json={"code": _seller_code}, headers=h_nvbuyer)
                r_cfg_after = c.get("/api/viewings/stake-config",
                                    headers=h_nvbuyer)
                check("novel mutual check-in refunds both",
                      r_bad_code.status_code == 422
                      and r_checkin.status_code == 200
                      and r_checkin.json().get("stake", {})
                      .get("status") == "settled"
                      and r_cfg_after.json().get("balance") == 100,
                      f"bad={r_bad_code.status_code} "
                      f"checkin={r_checkin.status_code} "
                      f"bal={r_cfg_after.json().get('balance')}")
                # No-show -> pending burn -> dispute -> admin refund.
                r_prop_nv2 = c.post("/api/viewings", json={
                    "listing_id": nv_lid, "proposed_at": _when_nv,
                    "place_name": "مواقف الجامعة"},
                    headers=h_nvbuyer)
                nv_vid2 = r_prop_nv2.json().get("id") \
                    if r_prop_nv2.status_code == 200 else None
                c.post(f"/api/viewings/{nv_vid2}/respond",
                       json={"action": "accept"}, headers=h_adj)
                c.post(f"/api/viewings/{nv_vid2}/stake",
                       json={"tier": 5}, headers=h_nvbuyer)
                c.post(f"/api/viewings/{nv_vid2}/stake",
                       json={"tier": 5}, headers=h_adj)
                asyncio.run(_nv_move_viewing(
                    nv_vid2,
                    _dtnv.now(_tznv.utc) - _tdnv(minutes=30)))
                c.post(f"/api/viewings/{nv_vid2}/check-in",
                       json={}, headers=h_nvbuyer)
                asyncio.run(server._process_stake_settlements(
                    _dtnv.now(_tznv.utc) + _tdnv(minutes=31)))
                r_dispute = c.post(
                    f"/api/viewings/{nv_vid2}/stake/dispute",
                    json={"reason": "حضرت لكن تأخرت عن الموعد"},
                    headers=h_adj)
                r_admin_disputes = c.get(
                    "/api/admin/meetup-stake-disputes",
                    headers=h_admin) if h_admin else None
                r_admin_decide = c.put(
                    f"/api/admin/meetup-stake-disputes/{nv_vid2}",
                    json={"decision": "refund"},
                    headers=h_admin) if h_admin else None
                r_cfg_seller = c.get("/api/viewings/stake-config",
                                     headers=h_adj)
                check("novel no-show dispute + admin refund",
                      r_dispute.status_code == 200
                      and r_admin_disputes is not None
                      and r_admin_disputes.status_code == 200
                      and r_admin_decide is not None
                      and r_admin_decide.status_code == 200
                      and r_cfg_seller.json().get("balance") == 100,
                      f"dispute={r_dispute.status_code} "
                      f"admin={getattr(r_admin_decide, 'status_code', None)} "
                      f"bal={r_cfg_seller.json().get('balance')}")
                # Price-drop schedule: label hides floor, sweep drops.
                r_drop_set = c.put(
                    f"/api/listings/{nv_lid}/price-drop-schedule",
                    json={"pct": 10, "interval_days": 7,
                          "floor_price": 9000},
                    headers=h_adj)
                r_drop_public = c.get(
                    f"/api/listings/{nv_lid}/price-drop-schedule",
                    headers=h_nvbuyer)
                r_drop_mine = c.get(
                    "/api/users/me/price-drop-schedules",
                    headers=h_adj)
                r_drop_pause = c.post(
                    f"/api/listings/{nv_lid}"
                    "/price-drop-schedule/pause", headers=h_adj)
                r_drop_resume = c.post(
                    f"/api/listings/{nv_lid}"
                    "/price-drop-schedule/resume", headers=h_adj)
                check("novel price-drop set/label/pause/resume",
                      r_drop_set.status_code == 200
                      and r_drop_set.json().get("floor_price") == 9000
                      and r_drop_public.json().get("schedule", {})
                      .get("pct") == 10
                      and "floor_price" not in
                      r_drop_public.json().get("schedule", {})
                      and len(r_drop_mine.json().get("items", [])) == 1
                      and r_drop_pause.json().get("status") == "paused"
                      and r_drop_resume.json().get("status") == "active",
                      f"set={r_drop_set.status_code} "
                      f"pub={r_drop_public.status_code} "
                      f"mine={r_drop_mine.status_code}")
                async def _nv_due_drop():
                    await server.db.price_drop_schedules.update_one(
                        {"listing_id": nv_lid},
                        {"$set": {"next_drop_at":
                                  _dtnv.now(_tznv.utc).isoformat()}})
                asyncio.run(_nv_due_drop())
                _drop_counts = asyncio.run(
                    server._process_price_drop_schedules(
                        _dtnv.now(_tznv.utc)))
                r_nv_detail = c.get(f"/api/listings/{nv_lid}",
                                    params={"country_code": "SA"})
                r_drop_delete = c.delete(
                    f"/api/listings/{nv_lid}/price-drop-schedule",
                    headers=h_adj)
                check("novel price-drop sweep to floor + delete",
                      _drop_counts.get("dropped") == 1
                      and r_nv_detail.json().get("price") == 9000
                      and r_drop_delete.status_code == 200,
                      f"counts={_drop_counts} "
                      f"price={r_nv_detail.json().get('price')}")
                # Wanted ads: structured post, backfill match, alerts
                # toggle, close.
                r_wanted = c.post("/api/buy-requests", json={
                    "title": "مطلوب كامري", "category": "cars",
                    "subcategory": "cars_used",
                    "keywords": ["كامري"], "budget_max": 20000,
                    "country_code": "SA", "description": "أبحث عن كامري"},
                    headers=h_nvbuyer)
                nv_wid = r_wanted.json().get("id") \
                    if r_wanted.status_code == 200 else None
                r_matches = c.get(
                    f"/api/buy-requests/{nv_wid}/matches",
                    headers=h_nvbuyer) if nv_wid else None
                r_alerts = c.put(
                    f"/api/buy-requests/{nv_wid}/alerts",
                    json={"alerts_enabled": False},
                    headers=h_nvbuyer) if nv_wid else None
                r_close = c.post(
                    f"/api/buy-requests/{nv_wid}/close",
                    headers=h_nvbuyer) if nv_wid else None
                check("novel wanted structured+matches+alerts+close",
                      bool(nv_wid)
                      and r_wanted.json().get("keywords") == ["كامري"]
                      and r_matches is not None
                      and nv_lid in {m.get("listing_id") for m in
                                     r_matches.json().get("items", [])}
                      and r_alerts is not None
                      and r_alerts.json().get("alerts_enabled") is False
                      and r_close is not None
                      and r_close.json().get("status") == "closed",
                      f"wanted={r_wanted.status_code} "
                      f"matches={getattr(r_matches, 'status_code', None)}")

                # Novel round 2: haggle, price vote, heat,
                # inspection, QR receipt (last: it sells nv_lid).
                r_haggle_set = c.put(
                    f"/api/listings/{nv_lid}/haggle-rule",
                    json={"max_discount_pct": 20,
                          "auto_counter": True}, headers=h_adj)
                r_haggle_buyer = c.get(
                    f"/api/listings/{nv_lid}/haggle-rule",
                    headers=h_nvbuyer)
                r_haggle_offer = c.post(
                    f"/api/listings/{nv_lid}/offers",
                    json={"amount": 6000}, headers=h_nvbuyer)
                _haggle_offer_id = r_haggle_offer.json().get("id") \
                    if r_haggle_offer.status_code == 200 else None
                if _haggle_offer_id:
                    c.patch(
                        f"/api/listing-offers/{_haggle_offer_id}",
                        json={"action": "reject"},
                        headers=h_nvbuyer)
                check("novel2 haggle floor hidden + auto-counter",
                      r_haggle_set.status_code == 200
                      and r_haggle_set.json().get("floor_price")
                      == 7200
                      and "floor_price" not in r_haggle_buyer.json()
                      and "max_discount_pct" not in
                      r_haggle_buyer.json()
                      and r_haggle_offer.json().get("status")
                      == "countered"
                      and r_haggle_offer.json().get(
                          "counter_amount") == 7500,
                      f"set={r_haggle_set.status_code} "
                      f"offer={r_haggle_offer.status_code} "
                      f"{r_haggle_offer.text[:140]}")
                r_vote = c.post(
                    f"/api/listings/{nv_lid}/price-vote",
                    json={"vote": "fair"}, headers=h_nvbuyer)
                r_vote_public = c.get(
                    f"/api/listings/{nv_lid}/price-vote",
                    params={"country_code": "SA"})
                r_vote_del = c.delete(
                    f"/api/listings/{nv_lid}/price-vote",
                    headers=h_nvbuyer)
                check("novel2 price vote gated aggregate",
                      r_vote.status_code == 200
                      and r_vote.json().get("my_vote") == "fair"
                      and r_vote.json().get("available") is False
                      and "fair_pct" not in r_vote_public.json()
                      and r_vote_del.json().get("my_vote") is None,
                      f"vote={r_vote.status_code} "
                      f"pub={r_vote_public.status_code}")
                async def _nv2_seed_heat():
                    for _i in range(12):
                        await server.db.saved_searches.insert_one({
                            "id": f"smoke-heat-{suffix}-{_i}",
                            "user_id": f"smoke-heat-user-{_i}",
                            "country_code": "SA",
                            "category": "cars", "city": "الرياض",
                            "q": "كامري",
                            "created_at": _dtnv.now(
                                _tznv.utc).isoformat(),
                            "updated_at": _dtnv.now(
                                _tznv.utc).isoformat()})
                asyncio.run(_nv2_seed_heat())
                r_heat = c.get("/api/market/heat", params={
                    "category": "cars", "city": "الرياض",
                    "country_code": "SA"})
                r_heat_top = c.get("/api/market/heat/top", params={
                    "city": "الرياض", "country_code": "SA"})
                r_heat_cold = c.get("/api/market/heat", params={
                    "category": "books", "city": "الرياض",
                    "country_code": "SA"})
                check("novel2 heat index gated + top",
                      r_heat.status_code == 200
                      and r_heat.json().get("available") is True
                      and r_heat.json().get("sample_band")
                      in ("10-24", "25-49", "50-99", "100+")
                      and "cars" in {i.get("category") for i in
                                     r_heat_top.json().get(
                                         "items", [])}
                      and r_heat_cold.json().get("available")
                      is False
                      and "heat_index" not in r_heat_cold.json(),
                      f"heat={r_heat.status_code} "
                      f"{r_heat.text[:140]}")
                r_tmpl = c.get(
                    f"/api/listings/{nv_lid}/inspection-template",
                    headers=h_nvbuyer)
                _answers = {i["key"]: "pass" for i in
                            r_tmpl.json().get("items", [])}
                r_insp = c.post(
                    f"/api/listings/{nv_lid}/inspections",
                    json={"counterparty_id": adj_id,
                          "answers": _answers, "notes": ""},
                    headers=h_nvbuyer)
                _insp = r_insp.json() \
                    if r_insp.status_code == 200 else {}
                r_insp_sign = c.post(
                    f"/api/inspections/{_insp.get('id')}/respond",
                    json={"action": "sign",
                          "version": _insp.get("version"),
                          "content_hash":
                              _insp.get("content_hash")},
                    headers=h_adj) if _insp.get("id") else None
                r_insp_mine = c.get("/api/inspections/mine",
                                    headers=h_adj)
                check("novel2 inspection joint sign",
                      r_tmpl.json().get("template") == "cars"
                      and r_insp.status_code == 200
                      and r_insp_sign is not None
                      and r_insp_sign.json().get("status")
                      == "completed"
                      and len(r_insp_mine.json().get(
                          "items", [])) >= 1,
                      f"tmpl={r_tmpl.status_code} "
                      f"insp={r_insp.status_code} "
                      f"sign={getattr(r_insp_sign, 'status_code', None)}")
                r_receipt = c.post(
                    f"/api/listings/{nv_lid}/deal-receipt",
                    json={"counterparty_id": nv_buyer_id,
                          "final_price": 8800, "condition": "good",
                          "consent_public": True}, headers=h_adj)
                _receipt = r_receipt.json() \
                    if r_receipt.status_code == 200 else {}
                r_receipt_bad = c.post(
                    f"/api/deal-receipts/{_receipt.get('id')}"
                    "/confirm",
                    json={"code": "WRONG123",
                          "final_price": 8800,
                          "condition": "good"},
                    headers=h_nvbuyer) if _receipt.get("id") \
                    else None
                r_receipt_buyer = c.post(
                    f"/api/deal-receipts/{_receipt.get('id')}"
                    "/confirm",
                    json={"code": _receipt.get("code"),
                          "final_price": 8800, "condition": "good",
                          "consent_public": True},
                    headers=h_nvbuyer) if _receipt.get("id") \
                    else None
                r_receipt_seller = c.post(
                    f"/api/deal-receipts/{_receipt.get('id')}"
                    "/confirm",
                    json={"final_price": 8800,
                          "condition": "good",
                          "consent_public": True},
                    headers=h_adj) if _receipt.get("id") else None
                r_receipt_mine = c.get("/api/deal-receipts/mine",
                                       headers=h_adj)
                check("novel2 QR receipt dual-confirm sells",
                      r_receipt.status_code == 200
                      and bool(_receipt.get("qr_payload"))
                      and r_receipt_bad is not None
                      and r_receipt_bad.status_code == 422
                      and r_receipt_buyer.json().get("status")
                      == "pending"
                      and r_receipt_seller.json().get("status")
                      == "confirmed"
                      and bool(r_receipt_seller.json().get(
                          "deal_confirmation_id"))
                      and r_receipt_seller.json().get(
                          "payment")
                      == "offline_between_parties"
                      and len(r_receipt_mine.json().get(
                          "items", [])) >= 1,
                      f"issue={r_receipt.status_code} "
                      f"buyer={getattr(r_receipt_buyer, 'status_code', None)} "
                      f"seller={getattr(r_receipt_seller, 'status_code', None)}")
                r_haggle_del = c.delete(
                    f"/api/listings/{nv_lid}/haggle-rule",
                    headers=h_adj)
                check("novel2 haggle rule delete",
                      r_haggle_del.status_code == 200
                      and r_haggle_del.json().get("enabled")
                      is False,
                      f"{r_haggle_del.status_code}")

            # Final sweep C: single domain plug-in — flipping SITE_URL
            # moves robots/sitemap/llms/canonical surfaces together.
            _prev_site = os.environ.get("SITE_URL")
            os.environ["SITE_URL"] = "https://www.souqtest.example"
            try:
                server._sitemap_cache_invalidate()
                _robots = c.get("/robots.txt").text
                _sitemap = c.get("/sitemap.xml").text
                _llms = c.get("/llms.txt").text
                check("domain plug-in robots+sitemap+llms follow SITE_URL",
                      "Sitemap: https://www.souqtest.example/sitemap.xml"
                      in _robots
                      and "https://www.souqtest.example/" in _sitemap
                      and "https://www.souqtest.example" in _llms
                      and "alhraj.online" not in _robots
                      and "alhraj.online" not in _llms,
                      f"robots_sitemap={'souqtest' in _robots}")
                check("domain plug-in canonical+indexnow host",
                      server._public_site_url()
                      == "https://www.souqtest.example"
                      and server._site_cfg.indexnow_host()
                      == "www.souqtest.example")
            finally:
                if _prev_site is None:
                    os.environ.pop("SITE_URL", None)
                else:
                    os.environ["SITE_URL"] = _prev_site
                server._sitemap_cache_invalidate()

    return finish()


def finish():
    failed = [n for n, ok, _ in RESULTS if not ok]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} passed"
          + (f"; FAILED: {failed}" if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
