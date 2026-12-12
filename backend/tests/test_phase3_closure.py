"""Phase 3 closure audit regression tests (D1-D19 + 3H funnel events).

Fake-db / pure-function tests, asyncio.run pattern. Each test names the
defect it locks.
"""
import asyncio
import base64
import json
import math
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import ai_suggestions as ai_sugg
import listing_drafts as drafts
import listing_format as lfmt
import server
import taxonomy_validation as tv


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
END = (NOW + timedelta(days=2)).isoformat()
USER = {"id": "u1", "country_code": "SA", "role": "user"}
ADMIN = {"id": "admin1", "country_code": "SA", "role": "admin"}
_REAL_MEDIA_VALIDATE = server._validate_listing_media_for_user
CAR_CF = {"brand": "Toyota", "model": "Camry", "year": 2020,
          "transmission": "automatic", "fuel_type": "petrol",
          "condition": "used", "seller_type": "individual"}


# --------------------------------------------------------------------------
# Fake Mongo (operators the closure code uses, dotted keys, list fields)
# --------------------------------------------------------------------------
def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


def _match(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_match(doc, sub) for sub in val):
                return False
            continue
        if key == "$and":
            if not all(_match(doc, sub) for sub in val):
                return False
            continue
        actual = _get(doc, key)
        if isinstance(val, dict) and any(k.startswith("$") for k in val):
            for op, operand in val.items():
                if op == "$in":
                    if isinstance(actual, list):
                        if not set(actual) & set(operand):
                            return False
                    elif actual not in operand:
                        return False
                elif op == "$nin":
                    if actual in operand:
                        return False
                elif op == "$ne" and actual == operand:
                    return False
                elif op == "$gt" and not (actual is not None and actual > operand):
                    return False
                elif op == "$gte" and not (actual is not None and actual >= operand):
                    return False
                elif op == "$lt" and not (actual is not None and actual < operand):
                    return False
                elif op == "$lte" and not (actual is not None and actual <= operand):
                    return False
                elif op == "$not":
                    if isinstance(operand, dict) and _match(
                            doc, {key: operand}):
                        return False
                elif op == "$exists":
                    if (actual is not None) != bool(operand):
                        return False
                elif op == "$type":
                    if operand == "string" and not isinstance(actual, str):
                        return False
                elif op not in ("$in", "$nin", "$ne", "$gt", "$gte",
                                "$lt", "$lte", "$type"):
                    raise AssertionError(f"unsupported op {op}")
        elif isinstance(actual, list):
            if val not in actual:
                return False
        elif actual != val:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows
        self.sorted_by = None

    def sort(self, key, direction=None):
        # Accept both sort("created_at", -1) and the compound
        # sort([("created_at", -1), ("id", -1)]) form.
        spec = key if isinstance(key, list) else [(key, direction)]
        self.sorted_by = spec
        for k, d in reversed(spec):
            self.rows.sort(
                key=lambda r, k=k: (r.get(k) is None, r.get(k)),
                reverse=(d or 1) < 0)
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Result:
    def __init__(self, matched=0, deleted=0):
        self.matched_count = matched
        self.deleted_count = deleted


class _Coll:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]
        self.queries = []
        self.delete_queries = []
        self.sorts = []

    async def find_one(self, query, projection=None, sort=None):
        self.queries.append(query)
        for row in self.rows:
            if _match(row, query):
                return dict(row)
        return None

    def find(self, query=None, projection=None):
        self.queries.append(query)
        cursor = _Cursor([dict(r) for r in self.rows if _match(r, query)])
        orig_sort = cursor.sort

        def sort(key, direction=None):
            self.sorts.append(
                key if isinstance(key, list) else [(key, direction)])
            return orig_sort(key, direction)
        cursor.sort = sort
        return cursor

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return _Result(1)

    async def update_one(self, query, update, upsert=False):
        for row in self.rows:
            if _match(row, query):
                row.update(update.get("$set") or {})
                for key, delta in (update.get("$inc") or {}).items():
                    row[key] = (row.get(key) or 0) + delta
                return _Result(1)
        if upsert:
            doc = {}
            doc.update(update.get("$setOnInsert") or {})
            doc.update(update.get("$set") or {})
            self.rows.append(doc)
            return _Result(1)
        return _Result(0)

    async def delete_one(self, query):
        self.delete_queries.append(query)
        for i, row in enumerate(self.rows):
            if _match(row, query):
                del self.rows[i]
                return _Result(1, deleted=1)
        return _Result(0)

    async def count_documents(self, query=None):
        return sum(1 for r in self.rows if _match(r, query))


class _DB:
    def __init__(self):
        self.listings = _Coll()
        self.listing_drafts = _Coll()
        self.draft_listings = _Coll()
        self.bids = _Coll()
        self.watches = _Coll()
        self.users = _Coll()
        self.notifications = _Coll()
        self.analytics_events = _Coll()


@pytest.fixture()
def db(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)
    monkeypatch.setattr(server, "_validate_listing_media_for_user",
                        lambda *a, **k: None)
    monkeypatch.setattr(server.asyncio, "ensure_future",
                        lambda coro: coro.close())
    monkeypatch.setattr(server.asyncio, "create_task",
                        lambda coro: coro.close())
    return fake


def auction_listing(**overrides):
    doc = {
        "id": "L1", "user_id": "u1", "title": "تويوتا كامري مزاد",
        "description": "سيارة نظيفة بحالة ممتازة وصيانة دورية.",
        "price": 1000, "currency": "ر.س", "currency_code": "SAR",
        "category": "cars", "subcategory": "cars_used",
        "listing_format": "auction", "post_type": None,
        "custom_fields": {**CAR_CF, "starting_bid": 1000,
                          "min_increment": 10, "bid_increment": 10,
                          "reserve_price": 1500, "buy_now_price": 2000,
                          "auction_duration": "3_days", "end_date": END,
                          "end_time": END, "auction_end_at": END,
                          "is_auction": True},
        "auction_end_at": END, "images": [], "videos": [],
        "country_code": "SA", "city": "الرياض", "district": None,
        "status": "active", "moderation": "approved",
        "show_phone": False, "contact_phone": None,
        "contact_phone_source": None,
        "created_at": NOW.isoformat(), "updated_at": NOW.isoformat(),
    }
    doc.update(overrides)
    return doc


def update(db, body_kwargs, user=USER, listing_id="L1"):
    return run(server.update_listing(
        listing_id, server.ListingUpdateIn(**body_kwargs), user))


# --------------------------------------------------------------------------
# D1/D2 auction freeze + duration preservation
# --------------------------------------------------------------------------
def test_d1_cf_only_term_edit_frozen_after_bid(db):
    db.listings.rows.append(auction_listing())
    db.bids.rows.append({"listing_id": "L1", "amount": 1100})
    cf = {**auction_listing()["custom_fields"], "reserve_price": 900}
    with pytest.raises(HTTPException) as exc:
        update(db, {"custom_fields": cf})
    assert exc.value.status_code == 409
    assert "شروط المزاد" in str(exc.value.detail)


def test_d1_price_only_edit_frozen_after_bid_but_title_ok(db):
    db.listings.rows.append(auction_listing())
    db.bids.rows.append({"listing_id": "L1", "amount": 1100})
    with pytest.raises(HTTPException) as exc:
        update(db, {"price": 500})
    assert exc.value.status_code == 409
    out = update(db, {"title": "عنوان جديد للمزاد"})
    assert out["title"] == "عنوان جديد للمزاد"
    # Non-term custom-field edit also allowed with bids.
    cf = {**auction_listing()["custom_fields"], "color": "white"}
    out = update(db, {"custom_fields": cf})
    assert out["custom_fields"]["color"] == "white"
    assert out["custom_fields"]["reserve_price"] == 1500


def test_d1_price_only_edit_before_bids_moves_starting_bid(db):
    db.listings.rows.append(auction_listing())
    out = update(db, {"price": 1200})
    assert out["price"] == 1200
    assert out["custom_fields"]["starting_bid"] == 1200
    assert out["auction_end_at"] == END  # schedule untouched


def test_d1_ended_and_sold_auction_terms_frozen(db):
    for status in ("ended", "sold"):
        db.listings.rows[:] = [auction_listing(status=status)]
        with pytest.raises(HTTPException) as exc:
            update(db, {"price": 500})
        assert exc.value.status_code == 409, status
        out = update(db, {"title": "عنوان بعد الانتهاء"})
        assert out["title"] == "عنوان بعد الانتهاء"


def test_d1_edit_draft_publish_term_change_frozen(db):
    db.listings.rows.append(auction_listing())
    db.bids.rows.append({"listing_id": "L1", "amount": 1100})
    created = run(server.create_listing_draft(
        server.ListingDraftIn(kind="edit", listing_id="L1",
                              payload={"price": 500}), USER))
    with pytest.raises(HTTPException) as exc:
        run(server.publish_listing_draft(
            created["id"],
            server.ListingDraftPublishIn(idempotency_key="freeze-key-1"),
            USER))
    assert exc.value.status_code == 409
    # Draft survives as active after the failed publish.
    kept = run(server.get_listing_draft(created["id"], USER))
    assert kept["status"] == "active"


def test_d2_omitted_duration_preserves_end_explicit_rederives():
    stored = auction_listing()
    cf_in = {k: v for k, v in stored["custom_fields"].items()
             if k not in ("auction_duration", "end_date", "end_time",
                          "auction_end_at")}
    _, cf, _, end_iso, errors = lfmt.normalize_format(
        "auction", "cars", cf_in, 1000, [], now=NOW, stored=stored)
    assert errors == [] and end_iso == END
    assert cf["auction_duration"] == "3_days"
    # Explicit duration change re-derives from now.
    _, cf2, _, end2, errors2 = lfmt.normalize_format(
        "auction", "cars", {**cf_in, "auction_duration": "5_days"},
        1000, [], now=NOW, stored=stored)
    assert errors2 == []
    assert end2 == (NOW + timedelta(days=5)).isoformat()


# --------------------------------------------------------------------------
# D10/D11/D12 caps, relations, system keys, contradiction
# --------------------------------------------------------------------------
def test_d10_reserve_buy_now_relation_and_caps_and_nan():
    _, _, _, _, errors = lfmt.normalize_format(
        "auction", "cars",
        {"starting_bid": 1000, "reserve_price": 3000,
         "buy_now_price": 2000}, None, [], now=NOW)
    assert any("reserve_price" in e and "الشراء الفوري" in e for e in errors)
    for cf in ({"starting_bid": 10 ** 13},
               {"starting_bid": 1000, "reserve_price": 10 ** 13},
               {"starting_bid": 1000, "buy_now_price": 10 ** 13},
               {"starting_bid": 100, "min_increment": 101},
               {"starting_bid": float("nan")},
               {"starting_bid": 1000, "reserve_price": float("inf")},
               {"starting_bid": "nan"}):
        _, _, _, _, errors = lfmt.normalize_format(
            "auction", "cars", cf, None, [], now=NOW)
        assert errors, cf


def test_d10_system_keys_stripped_on_standard_story_and_conversion(db):
    stale = {"current_bid": 999, "starting_bid": 5, "reserve_price": 9,
             "end_time": END, "is_auction": True}
    _, cf, _, _, errors = lfmt.normalize_format(
        "standard", "cars", {**CAR_CF, **stale}, 100, [], now=NOW)
    assert errors == []
    assert not (set(cf) & lfmt.AUCTION_CUSTOM_FIELD_KEYS)
    _, cf, _, _, errors = lfmt.normalize_format(
        "story", "cars", {**CAR_CF, **stale}, 100,
        ["https://x/v.mp4"], now=NOW)
    assert errors == [] and cf["is_story"] is True
    assert not (set(cf) & lfmt.AUCTION_CUSTOM_FIELD_KEYS)
    # current_bid is server-owned even on auctions.
    stored = auction_listing()
    stored["custom_fields"]["current_bid"] = 1100
    _, cf, _, _, _ = lfmt.normalize_format(
        "auction", "cars",
        {**stored["custom_fields"], "current_bid": 1},
        1000, [], now=NOW, stored=stored)
    assert cf["current_bid"] == 1100
    # Auction -> standard conversion strips them in the stored doc.
    db.listings.rows.append(auction_listing())
    out = update(db, {"listing_format": "standard",
                      "custom_fields": dict(CAR_CF)})
    assert out["listing_format"] == "standard"
    assert out["auction_end_at"] is None
    assert not (set(out["custom_fields"]) & lfmt.AUCTION_CUSTOM_FIELD_KEYS)


def test_d12_auctions_category_standard_contradiction(db):
    assert lfmt.format_category_contradiction("standard", "auctions")
    assert not lfmt.format_category_contradiction("auction", "auctions")
    assert not lfmt.format_category_contradiction(None, "auctions")
    clause = str(lfmt.auction_match_clause())
    assert "$nin" in clause and "standard" in clause
    body = server.ListingIn(
        title="مزاد سيارة للبيع", description="وصف كامل للمزاد هنا",
        category="auctions", listing_format="standard", price=100,
        city="الرياض", show_phone=False, custom_fields={})
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(body, USER))
    assert exc.value.status_code == 422
    # Update: standard listing moved into auctions category, no format.
    doc = auction_listing(listing_format="standard",
                          custom_fields=dict(CAR_CF), auction_end_at=None)
    db.listings.rows.append(doc)
    with pytest.raises(HTTPException) as exc:
        update(db, {"category": "auctions"})
    assert exc.value.status_code == 422


# --------------------------------------------------------------------------
# D13 story / legacy general / format-change required
# --------------------------------------------------------------------------
def test_d13_story_create_enforces_host_required_fields(db):
    body = server.ListingIn(
        title="وظيفة شاغرة الآن", description="وصف الوظيفة الكامل هنا",
        category="jobs", subcategory="job_offer",
        listing_format="story", videos=["https://x/v.mp4"],
        city="الرياض", show_phone=False, custom_fields={})
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(body, USER))
    assert exc.value.status_code == 422
    body.custom_fields = {"post_type": "offer", "job_title": "محاسب",
                          "industry": "accounting_finance", "experience": "3_5",
                          "employment_type": "full_time", "workplace_type": "on_site",
                          "salary_min": 5000}
    created = run(server.create_listing(body, USER))
    assert created["listing_format"] == "story"
    assert created["custom_fields"]["is_story"] is True


def test_d13_legacy_general_story_editable_and_migratable(db):
    doc = auction_listing(
        category="general", subcategory=None, listing_format=None,
        custom_fields={"is_story": True, "note": "قديم"},
        auction_end_at=None, videos=["https://x/v.mp4"], price=100)
    db.listings.rows.append(doc)
    out = update(db, {"title": "ستوري قديم محدّث"})
    assert out["category"] == "general"
    assert out["listing_format"] == "story"
    # Migrating to a sent real category works too.
    out = update(db, {"category": "cars", "subcategory": "cars_used",
                      "custom_fields": dict(CAR_CF),
                      # Batch4: moving into a vehicle category must
                      # answer the defect question.
                      "defects_declaration": {
                          "status": "none_declared", "items": []}})
    assert out["category"] == "cars"
    assert out["listing_format"] == "story"
    # Story discovery dual-read helper excludes explicit conversions.
    assert "$nin" in str(lfmt.story_match_clause())


def test_d13_standard_to_auction_enforces_host_required(db):
    doc = auction_listing(listing_format="standard",
                          custom_fields={"brand": "Toyota"},
                          auction_end_at=None)
    db.listings.rows.append(doc)
    with pytest.raises(HTTPException) as exc:
        update(db, {"listing_format": "auction",
                    "custom_fields": {"brand": "Toyota",
                                      "starting_bid": 1000}})
    assert exc.value.status_code == 422


# --------------------------------------------------------------------------
# D14 category-change remap
# --------------------------------------------------------------------------
def test_d14_remap_renamed_keys_and_subcategory_rules(db):
    kept, dropped = tv.remap_custom_fields(
        "cars", "cars_used", {"make": "Toyota", "rooms": 3,
                              "current_bid": 5},
        listing_format="standard")
    assert kept == {"brand": "Toyota"} and dropped == ["rooms"]
    # Server: category change keeps make->brand, drops rooms, clears
    # incompatible subcategory and reports both.
    doc = auction_listing(
        category="realestate", subcategory="apartment",
        listing_format="standard", auction_end_at=None,
        custom_fields={"deal_type": "sale", "area_m2": 90, "rooms": 3})
    db.listings.rows.append(doc)
    out = update(db, {"category": "cars",
                      # Moving into cars owes the batch4 defect
                      # declaration (subcategory cleared = unknown
                      # vehicle, fails closed).
                      "defects_declaration": {
                          "status": "none_declared", "items": []},
                      "custom_fields": {**CAR_CF, "make": "Toyota",
                                        "rooms": 3}})
    # CAR_CF already has brand; make is the duplicate legacy key.
    assert out["custom_fields"]["brand"] == "Toyota"
    assert "rooms" not in out["custom_fields"]
    assert out["subcategory"] is None
    report = out["category_change_report"]
    assert report["subcategory_cleared"] is True
    assert "rooms" in report["dropped_custom_fields"]


def test_d14_compatible_subcategory_preserved_on_category_change(db):
    doc = auction_listing(
        category="electronics", subcategory="tablets",
        listing_format="standard", auction_end_at=None,
        custom_fields={"brand": "Apple", "model": "iPad",
                       "condition": "used"})
    db.listings.rows.append(doc)
    out = update(db, {"category": "phones"})
    assert out["category"] == "phones"
    assert out["subcategory"] == "tablets"  # exists under phones too


# --------------------------------------------------------------------------
# D3-D9 drafts
# --------------------------------------------------------------------------
def _draft_row(**overrides):
    row = {"id": "d1", "user_id": "u1", "country_code": "SA",
           "kind": "create", "listing_id": None, "client_draft_id": None,
           "status": "active", "version": 1, "publish_key": None,
           "published_listing_id": None, "publishing_started_at": None,
           "title": "مسودة", "images": [], "videos": [],
           "created_at": NOW, "updated_at": NOW,
           "expires_at": NOW + timedelta(days=30)}
    row.update(overrides)
    return row


def test_d3_publish_lease_claim_sweep_recovery_and_complete(db):
    async def go():
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "مسودة نشر"})
        # Shrink expiry so the lease extension is observable.
        db.listing_drafts.rows[0]["expires_at"] = NOW + timedelta(minutes=5)
        doc, already = await drafts.claim_for_publish(
            db.listing_drafts, "u1", created["id"], "SA", "key-lease-1")
        assert not already
        assert doc["publishing_started_at"] is not None
        assert doc["expires_at"] >= NOW + timedelta(minutes=59)
        # Sweep inside the lease never deletes, even past old expiry.
        cleaned = []

        async def cleanup(draft_id, media):
            cleaned.append(draft_id)
        swept = await drafts.sweep_expired_drafts(
            db, cleanup, now=NOW + timedelta(minutes=30))
        assert swept == 0 and len(db.listing_drafts.rows) == 1
        assert db.listing_drafts.rows[0]["status"] == "publishing"
        # Past the lease with no published listing: recovered to active.
        swept = await drafts.sweep_expired_drafts(
            db, cleanup, now=NOW + timedelta(hours=2))
        assert swept == 0
        row = db.listing_drafts.rows[0]
        assert row["status"] == "active"
        assert row["publishing_started_at"] is None
        # complete_publish is conditional: active without the key fails,
        # active with the same publish key (recovered claim) succeeds.
        assert await drafts.complete_publish(
            db.listing_drafts, created["id"], "L9") is False
        assert await drafts.complete_publish(
            db.listing_drafts, created["id"], "L9",
            publish_key="key-lease-1") is True
        assert db.listing_drafts.rows[0]["status"] == "published"
    run(go())


def test_d4_conditional_deletes(db):
    async def go():
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "للحذف"})
        await drafts.discard_draft(db.listing_drafts, "u1",
                                   created["id"], "SA")
        query = db.listing_drafts.delete_queries[-1]
        assert query["status"] == "active" and query["version"] == 1
        # Sweep delete is conditioned on observed status/expires/version.
        db.listing_drafts.rows.append(_draft_row(
            id="d-exp", expires_at=NOW - timedelta(days=1), version=7))

        async def cleanup(draft_id, media):
            pass
        assert await drafts.sweep_expired_drafts(db, cleanup) == 1
        query = db.listing_drafts.delete_queries[-1]
        assert query["status"] == "active" and query["version"] == 7
        assert "expires_at" in query
    run(go())


def test_d5_unreferenced_media_beyond_100_rows(db):
    async def go():
        keep = "https://x/keep.jpg"
        orphan = "https://x/orphan.jpg"
        # The referencing listing sits beyond the old 100-row cap.
        for i in range(150):
            db.listings.rows.append(
                {"id": f"L{i}", "images": [f"https://x/{i}.jpg"],
                 "videos": []})
        db.listings.rows.append({"id": "Lkeep", "images": [keep],
                                 "videos": []})
        doc = _draft_row(images=[keep, orphan])
        result = await drafts.unreferenced_media(db, doc)
        assert result == {"images": [orphan], "videos": [], "models": []}
    run(go())


class DuplicateKeyError(Exception):
    pass


def test_d6_duplicate_key_returns_existing_and_base_version_future(db):
    async def go():
        winner = _draft_row(id="winner", client_draft_id="client-race-1")
        coll = _Coll()
        calls = {"find": 0, "insert": 0}
        orig_find = coll.find_one
        orig_insert = coll.insert_one

        async def find_one(query, projection=None, sort=None):
            calls["find"] += 1
            if calls["find"] == 1:
                return None  # pre-check raced
            return await orig_find(query, projection)

        async def insert_one(doc):
            calls["insert"] += 1
            if calls["insert"] == 1:
                coll.rows.append(dict(winner))
                raise DuplicateKeyError("E11000")
            return await orig_insert(doc)
        coll.find_one = find_one
        coll.insert_one = insert_one
        created = await drafts.create_draft(
            coll, "u1", "SA", {"title": "سباق"},
            client_draft_id="client-race-1")
        assert created["id"] == "winner"
        # base_version from the future is a 409; None stays allowed.
        draft = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "نسخة"})
        with pytest.raises(drafts.DraftError) as exc:
            await drafts.autosave_draft(
                db.listing_drafts, "u1", draft["id"], "SA",
                {"title": "من المستقبل"}, base_version=99)
        assert exc.value.status == 409
        saved = await drafts.autosave_draft(
            db.listing_drafts, "u1", draft["id"], "SA",
            {"title": "بدون نسخة"}, base_version=None)
        assert saved["title"] == "بدون نسخة"
    run(go())


def test_d6_max_five_race_rolls_back_excess_newest(db):
    async def go():
        coll = _Coll([_draft_row(id=f"d{i}", created_at=NOW)
                      for i in range(drafts.MAX_CREATE_DRAFTS)])
        orig_count = coll.count_documents
        state = {"counted": False}

        async def count_documents(query=None):
            if not state["counted"]:
                state["counted"] = True
                return 0  # concurrent creates raced the pre-check
            return await orig_count(query)
        coll.count_documents = count_documents
        with pytest.raises(drafts.DraftError) as exc:
            await drafts.create_draft(coll, "u1", "SA", {"title": "زائدة"})
        assert exc.value.status == 409
        assert len(coll.rows) == drafts.MAX_CREATE_DRAFTS
    run(go())


def test_d7_expired_and_published_corpses_replaced(db):
    async def go():
        expired_edit = _draft_row(
            id="old-edit", kind="edit", listing_id="L1",
            expires_at=NOW - timedelta(days=1))
        published = _draft_row(
            id="old-pub", client_draft_id="client-corpse-1",
            status="published", published_listing_id="L2")
        db.listing_drafts.rows += [expired_edit, published]
        fresh_edit = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "تعديل جديد"},
            kind="edit", listing_id="L1")
        assert fresh_edit["id"] != "old-edit"
        fresh = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "جديدة"},
            client_draft_id="client-corpse-1")
        assert fresh["id"] != "old-pub"
        ids = {r["id"] for r in db.listing_drafts.rows}
        assert "old-edit" not in ids and "old-pub" not in ids
    run(go())


def test_d7_edit_publish_conflict_and_force(db, monkeypatch):
    doc = auction_listing(listing_format="standard",
                          custom_fields=dict(CAR_CF), auction_end_at=None)
    db.listings.rows.append(doc)
    created = run(server.create_listing_draft(
        server.ListingDraftIn(kind="edit", listing_id="L1",
                              payload={"title": "عنوان من المسودة"}), USER))
    assert created["base_listing_updated_at"] == doc["updated_at"]
    # Listing changes underneath the draft.
    db.listings.rows[0]["updated_at"] = (
        NOW + timedelta(hours=1)).isoformat()
    with pytest.raises(HTTPException) as exc:
        run(server.publish_listing_draft(
            created["id"],
            server.ListingDraftPublishIn(idempotency_key="conflict-1"),
            USER))
    assert exc.value.status_code == 409
    forced = run(server.publish_listing_draft(
        created["id"],
        server.ListingDraftPublishIn(idempotency_key="conflict-2",
                                     force=True), USER))
    assert forced["listing_id"] == "L1"
    assert db.listings.rows[0]["title"] == "عنوان من المسودة"


def test_d7_clearing_fields_explicit_nulls(db):
    doc = auction_listing(listing_format="standard",
                          custom_fields=dict(CAR_CF), auction_end_at=None,
                          contact_phone="+966500000000",
                          contact_phone_source="custom", show_phone=True)
    db.listings.rows.append(doc)
    out = update(db, {"price": None, "subcategory": None,
                      "contact_phone": None})
    assert out["price"] is None
    assert out["subcategory"] is None
    assert out["contact_phone"] is None
    assert out["show_phone"] is False


def test_d8_admin_foreign_country_draft_echo_rejected(db):
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing_draft(
            server.ListingDraftIn(country_code="EG",
                                  payload={"title": "مسودة"}), ADMIN))
    assert exc.value.status_code == 409
    with pytest.raises(HTTPException) as exc:
        run(server.list_listing_drafts(ADMIN, country_code="EG"))
    assert exc.value.status_code == 409


def test_d9_sanitize_hardening(db, monkeypatch):
    for payload in ({"price": float("nan")}, {"price": float("inf")},
                    {"lat": 91}, {"lng": -181}, {"lat": float("nan")}):
        with pytest.raises(drafts.DraftError):
            drafts.sanitize_payload(payload)
    out = drafts.sanitize_payload({
        "show_phone": "false", "title": "x" * 200,
        "description": "y" * 5000,
        "custom_fields": {"brand": "Toyota", "$where": "x",
                          "a.b": 1, "nested": {"$bad": 1, "ok": 2}}})
    assert out["show_phone"] is False
    assert len(out["title"]) == 120 and len(out["description"]) == 4000
    assert out["custom_fields"] == {"brand": "Toyota",
                                    "nested": {"ok": 2}}
    # model_3d_url ownership checked even without images/videos.
    monkeypatch.setattr(server, "_validate_listing_media_for_user",
                        _REAL_MEDIA_VALIDATE)
    monkeypatch.setenv("CLOUDINARY_CLOUD_NAME", "demo")
    payload = {"custom_fields": {
        "model_3d_url": "https://res.cloudinary.com/demo/raw/upload/"
                        "listings/other/model.glb"}}
    with pytest.raises(HTTPException) as exc:
        server._validate_draft_media(USER, payload)
    assert exc.value.status_code == 403
    payload["custom_fields"]["model_3d_url"] = (
        "https://res.cloudinary.com/demo/raw/upload/listings/u1/model.glb")
    server._validate_draft_media(USER, payload)  # own folder: ok


# --------------------------------------------------------------------------
# D15/D16 AI suggestions
# --------------------------------------------------------------------------
def test_d15_subcategory_applicability_cascade_and_multi_dedupe():
    # brand applies to cars_used, not spare_parts.
    sugg, dropped = ai_sugg.sanitize_suggestions(
        "cars", "spare_parts", [{"key": "brand", "value": "Toyota"}])
    assert sugg == [] and dropped == ["brand"]
    # Model from another brand dropped; consistent trim kept only with
    # its own brand+model.
    sugg, dropped = ai_sugg.sanitize_suggestions("cars", "cars_used", [
        {"key": "brand", "value": "Toyota"},
        {"key": "model", "value": "F-150"},
        {"key": "trim", "value": "LE"}])
    assert [s["key"] for s in sugg] == ["brand"]
    assert set(dropped) == {"model", "trim"}
    sugg, dropped = ai_sugg.sanitize_suggestions("cars", "cars_used", [
        {"key": "brand", "value": "Toyota"},
        {"key": "model", "value": "Camry"},
        {"key": "trim", "value": "NotATrim"}])
    assert [s["key"] for s in sugg] == ["brand", "model"]
    assert dropped == ["trim"]
    sugg, _ = ai_sugg.sanitize_suggestions("cars", "cars_used", [
        {"key": "features", "value": ["sunroof", "sunroof", "leather_seats"]}])
    assert sugg[0]["value"] == ["sunroof", "leather_seats"]


def test_d16_no_invented_condition_or_price():
    cond, pmin, pmax, cur = ai_sugg.sanitize_condition_and_price(
        {}, {"SAR", "ر.س"})
    assert cond is None and (pmin, pmax, cur) == (0, 0, None)
    for data in ({"condition": "bogus", "suggested_price_min": 100,
                  "suggested_price_max": 50, "currency": "SAR"},
                 {"suggested_price_min": -5, "suggested_price_max": 50,
                  "currency": "SAR"},
                 {"suggested_price_min": 10, "suggested_price_max": 10 ** 13,
                  "currency": "SAR"},
                 {"suggested_price_min": float("nan"),
                  "suggested_price_max": 50, "currency": "SAR"},
                 {"suggested_price_min": 10, "suggested_price_max": 50,
                  "currency": "EGP"}):
        cond, pmin, pmax, cur = ai_sugg.sanitize_condition_and_price(
            data, {"SAR", "ر.س"})
        assert cond is None and (pmin, pmax) == (0, 0), data
    cond, pmin, pmax, cur = ai_sugg.sanitize_condition_and_price(
        {"condition": "used", "suggested_price_min": 10,
         "suggested_price_max": 50, "currency": "SAR"}, {"SAR"})
    assert (cond, pmin, pmax, cur) == ("used", 10, 50, "SAR")


def test_d16_autofill_fallback_subcategory_and_omitted_condition(
        db, monkeypatch):
    calls = []

    async def fake_text(kind, prompt, image_base64=None):
        calls.append(kind)
        if kind == "listing_autofill":
            return {"text": json.dumps({
                "title": "تويوتا كامري", "description": "سيارة نظيفة",
                "category_key": "cars", "subcategory_key": "cars_used",
                "confidence": 0.9, "condition": "bogus",
                "suggested_price_min": 100, "suggested_price_max": 200,
                "currency": "EGP"})}
        return {"text": json.dumps({"fields": [
            {"key": "brand", "value": "Toyota", "confidence": 0.8}]})}
    monkeypatch.setattr(server.ai_orchestrator, "text", fake_text)
    # Image payload is magic-validated now; send a real PNG header.
    png = base64.b64encode(
        b"\x89PNG\r\n\x1a\n" + b"\x00" * 200).decode()
    out = run(server.ai_listing_autofill(
        server.AIListingFillIn(image_base64=png,
                               category_key="cars",
                               subcategory_key="not_a_sub"), USER))
    assert out["subcategory_key"] == "cars_used"  # model fallback
    assert "condition" not in out  # never invented
    assert out["suggested_price_min"] == 0  # foreign currency dropped
    assert out["currency"] == "SAR" and out["country_code"] == "SA"
    assert out["custom_fields"] == {"brand": "Toyota"}


# --------------------------------------------------------------------------
# D17/D18 price suggest + suggest-category cache
# --------------------------------------------------------------------------
def test_d17_market_price_suggest_moderation_city_currency(db):
    rows = []
    for i in range(6):
        rows.append({"id": f"ok{i}", "category": "cars",
                     "subcategory": "cars_used", "status": "active",
                     "moderation": "approved", "price": 100 + i * 10,
                     # Local currency: the stats currency guard now
                     # excludes foreign-currency rows from samples.
                     "currency": "ر.س", "country_code": "SA",
                     "city": "الرياض",
                     "created_at": f"2026-12-0{i + 1}"})
    rows.append({"id": "pending", "category": "cars",
                 "subcategory": "cars_used", "status": "active",
                 "moderation": "pending", "price": 999999,
                 "currency": "ج.م", "country_code": "SA", "city": "الرياض",
                 "created_at": "2026-12-09"})
    rows.append({"id": "jeddah", "category": "cars",
                 "subcategory": "cars_used", "status": "active",
                 "moderation": "approved", "price": 888888,
                 "currency": "ج.م", "country_code": "SA", "city": "جدة",
                 "created_at": "2026-12-09"})
    db.listings.rows += rows
    out = run(server.market_based_price_suggest(server.MarketPriceIn(
        category="cars", subcategory="cars_used", city="الرياض",
        country_code="SA")))
    # The sample query (not necessarily first) is moderation- and
    # city-scoped; sample_size below proves the exclusion itself.
    assert any("'moderation': 'approved'" in str(q)
               and "الرياض" in str(q)
               for q in db.listings.queries)
    assert db.listings.sorts[0][0] == ("created_at", -1)
    assert out["sample_size"] == 6  # pending + other city excluded
    assert out["currency"] == "SAR"  # from country, not the sample
    assert out["country_code"] == "SA"
    assert "الوسيط" in out["note"]  # median, not mean
    assert out["median"] == 125


def test_d17_market_loosening_drops_city_and_country_echo(db):
    for i in range(6):
        db.listings.rows.append({
            "id": f"ok{i}", "category": "cars", "status": "active",
            "moderation": "approved", "price": 100 + i,
            "country_code": "EG", "city": "القاهرة",
            "created_at": f"2026-12-0{i + 1}"})
    out = run(server.market_based_price_suggest(server.MarketPriceIn(
        category="cars", city="الإسكندرية", country_code="EG")))
    assert out["sample_size"] == 6  # city loosened away
    assert out["currency"] == "EGP" and out["country_code"] == "EG"
    # POST90: ai/price-suggest retired; country echo asserted on
    # the surviving suggest-price surface.
    out = run(server.market_based_price_suggest(server.MarketPriceIn(
        category="cars", country_code="EG")))
    assert out["country_code"] == "EG" and out["currency"] == "EGP"
    assert out["confidence"] in ("low", "medium", "high", "very_low")
    assert out["median"] is not None and "وسيط" in out["note"]
    assert "'moderation': 'approved'" in str(db.listings.queries[-1])


def test_d18_suggest_category_cache_key_country_and_bound(db, monkeypatch):
    server._CAT_SUGGEST_CACHE.clear()
    calls = []

    async def fake_text(kind, prompt, image_base64=None):
        calls.append(prompt)
        return {"text": json.dumps(
            {"category": "cars", "subcategory": "cars_used",
             "confidence": 0.7})}
    monkeypatch.setattr(server.ai_orchestrator, "text", fake_text)
    body = server.AISuggestCategoryIn(title="تويوتا كامري 2020")
    out_sa = run(server.ai_suggest_category(body, USER))
    out_sa2 = run(server.ai_suggest_category(body, USER))
    assert out_sa == out_sa2 and len(calls) == 1  # cached
    eg_user = {"id": "u2", "country_code": "EG", "role": "user"}
    run(server.ai_suggest_category(body, eg_user))
    assert len(calls) == 2  # different country: no cache hit
    assert any("|EG|" in k for k in server._CAT_SUGGEST_CACHE)
    # Bound: filling past the cap evicts oldest, never grows unbounded.
    for i in range(server._CAT_SUGGEST_CACHE_MAX + 5):
        server._CAT_SUGGEST_CACHE[f"CAT|SA|filler-{i}"] = (0, {})
    run(server.ai_suggest_category(
        server.AISuggestCategoryIn(title="هيونداي النترا"), USER))
    assert len(server._CAT_SUGGEST_CACHE) <= server._CAT_SUGGEST_CACHE_MAX
    server._CAT_SUGGEST_CACHE.clear()


# --------------------------------------------------------------------------
# D19 experience_level / price_mode / post_type
# --------------------------------------------------------------------------
def test_d19_experience_level_derived_only():
    out, errors = tv.validate_custom_fields(
        "jobs", "job_offer", {"experience_level": "lead"})
    assert errors == [] and "experience_level" not in out
    out, _ = tv.validate_custom_fields(
        "jobs", "job_offer",
        {"experience": "6_10", "experience_level": "entry"})
    assert out["experience_level"] == "senior"  # derived wins


def _create_body(**overrides):
    data = {"title": "تويوتا كامري للبيع",
            "description": "سيارة نظيفة بحالة ممتازة وصيانة دورية.",
            "category": "cars", "subcategory": "cars_used",
            "city": "الرياض", "country_code": "SA", "show_phone": False,
            "price": 50000, "custom_fields": dict(CAR_CF),
            # Batch4: vehicle offers must answer the defect question.
            "defects_declaration": {"status": "none_declared",
                                    "items": []}}
    data.update(overrides)
    return server.ListingIn(**data)


def test_d19_price_mode_relation_on_create(db):
    created = run(server.create_listing(_create_body(
        custom_fields={**CAR_CF, "price_mode": "free"}), USER))
    assert created["price"] == 0
    created = run(server.create_listing(_create_body(
        custom_fields={**CAR_CF, "price_mode": "on_request"}), USER))
    assert created["price"] is None
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(_create_body(
            price=None,
            custom_fields={**CAR_CF, "price_mode": "fixed"}), USER))
    assert exc.value.status_code == 422
    # No price_mode: legacy optional price still works.
    created = run(server.create_listing(_create_body(price=None), USER))
    assert created["price"] is None


def test_d19_post_type_validated_and_synced(db):
    with pytest.raises(HTTPException) as exc:
        run(server.create_listing(_create_body(post_type="bogus"), USER))
    assert exc.value.status_code == 422
    # custom_fields wins; top level synced from it.
    created = run(server.create_listing(_create_body(
        category="jobs", subcategory="job_offer", price=None,
        post_type="offer",
        custom_fields={"post_type": "seeker", "job_title": "محاسب",
                       "industry": "accounting_finance",
                       "experience": "3_5",
                       "employment_type": "full_time", "workplace_type": "on_site"}), USER))
    assert created["post_type"] == "seeker"
    assert created["custom_fields"]["post_type"] == "seeker"
    # Top level only mirrors into custom_fields and satisfies required.
    created = run(server.create_listing(_create_body(
        category="services", subcategory="plumbing", price=None,
        post_type="request",
        custom_fields={"pricing_type": "hourly"}), USER))
    assert created["post_type"] == "request"
    assert created["custom_fields"]["post_type"] == "request"


# --------------------------------------------------------------------------
# 3H posting funnel analytics allowlist
# --------------------------------------------------------------------------
def test_3h_posting_funnel_events_allowlisted(db, monkeypatch):
    events = {"posting_started", "posting_category_selected",
              "posting_media_added", "posting_more_details_opened",
              "posting_validation_error", "posting_publish_attempt",
              "draft_resumed", "draft_saved"}
    assert events <= server._ANALYTICS_EVENTS

    async def no_user(request):
        return None
    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)
    for event in sorted(events):
        out = run(server.record_analytics_event(object(), {
            "event": event, "visitor_id": "v1", "category": "cars",
            "country_code": "SA", "path": "/post", "source": "web",
            # Content/precise location must never be stored.
            "title": "سرّي", "lat": 24.7, "lng": 46.6}))
        assert out["ok"] is True
    docs = db.analytics_events.rows
    assert {d["event"] for d in docs} == events
    for doc in docs:
        assert "title" not in doc and "lat" not in doc and "lng" not in doc
        assert doc["category"] == "cars" and doc["country_code"] == "SA"
    with pytest.raises(HTTPException) as exc:
        run(server.record_analytics_event(object(), {
            "event": "posting_hacked", "visitor_id": "v1"}))
    assert exc.value.status_code == 400


def test_d3_crashed_publish_recovers_despite_far_expiry(db):
    async def go():
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "نشر منقطع"})
        await drafts.claim_for_publish(
            db.listing_drafts, "u1", created["id"], "SA", "key-crash-1")
        assert db.listing_drafts.rows[0]["expires_at"] > NOW + timedelta(days=29)

        async def cleanup(draft_id, media):
            pass
        swept = await drafts.sweep_expired_drafts(
            db, cleanup, now=NOW + timedelta(hours=2))
        assert swept == 0
        assert db.listing_drafts.rows[0]["status"] == "active"
    run(go())


def test_d7_edit_draft_publish_clears_fields(db):
    doc = auction_listing(listing_format="standard",
                          custom_fields=dict(CAR_CF), auction_end_at=None)
    db.listings.rows.append(doc)
    created = run(server.create_listing_draft(
        server.ListingDraftIn(kind="edit", listing_id="L1",
                              payload={"price": None,
                                       "subcategory": None}), USER))
    out = run(server.publish_listing_draft(
        created["id"],
        server.ListingDraftPublishIn(idempotency_key="clear-key-1"), USER))
    assert out["listing"]["price"] is None
    assert out["listing"]["subcategory"] is None


def test_d19_price_mode_legacy_edit_exempt_mode_change_enforced(db):
    doc = auction_listing(
        listing_format="standard", auction_end_at=None, price=None,
        custom_fields={**CAR_CF, "price_mode": "fixed"})
    db.listings.rows.append(doc)
    # Untouched legacy relation: title edit passes.
    out = update(db, {"title": "عنوان محدّث للإعلان"})
    assert out["price"] is None
    # Changing the mode to negotiable without a price is enforced.
    with pytest.raises(HTTPException) as exc:
        update(db, {"custom_fields": {**CAR_CF,
                                      "price_mode": "negotiable"}})
    assert exc.value.status_code == 422
    # Free forces price 0 on edit too.
    db.listings.rows[0]["price"] = 500
    out = update(db, {"custom_fields": {**CAR_CF, "price_mode": "free"}})
    assert out["price"] == 0
