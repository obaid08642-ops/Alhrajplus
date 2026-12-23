"""Phase 3 slice 3C: full resumable listing drafts.

Locks the contract 3D/3E clients build on: autosave/resume across
devices, max 5 create drafts per user+country, edit draft separate,
version conflict surfaced (409 + server copy), country isolation,
publish idempotency (retry returns same listing, draft tombstoned),
publish failure keeps the draft, expiry sweep cleans orphan media only.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import listing_drafts as drafts
import server


def run(coro):
    return asyncio.run(coro)


# --------------------------------------------------------------------------
# Fake Mongo (only the operators listing_drafts uses)
# --------------------------------------------------------------------------
def _match(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_match(doc, sub) for sub in val):
                return False
            continue
        actual = doc.get(key)
        if isinstance(val, dict):
            for op, operand in val.items():
                if op == "$in":
                    if isinstance(actual, list):
                        if not set(actual) & set(operand):
                            return False
                    elif actual not in operand:
                        return False
                elif op == "$ne" and actual == operand:
                    return False
                elif op == "$gt" and not (actual is not None and actual > operand):
                    return False
                elif op == "$lte" and not (actual is not None and actual <= operand):
                    return False
                elif op not in ("$in", "$ne", "$gt", "$lte"):
                    raise AssertionError(f"unsupported op {op}")
        elif actual != val:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction):
        self.rows.sort(key=lambda r: r.get(key), reverse=direction < 0)
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Result:
    def __init__(self, matched=0):
        self.matched_count = matched


class _Coll:
    def __init__(self):
        self.rows = []

    async def find_one(self, query, projection=None):
        for row in self.rows:
            if _match(row, query):
                return dict(row)
        return None

    def find(self, query=None, projection=None):
        return _Cursor([dict(r) for r in self.rows if _match(r, query)])

    async def insert_one(self, doc):
        self.rows.append(dict(doc))

    async def update_one(self, query, update, upsert=False):
        for row in self.rows:
            if _match(row, query):
                row.update(update.get("$set") or {})
                for key, delta in (update.get("$inc") or {}).items():
                    row[key] = (row.get(key) or 0) + delta
                return _Result(1)
        return _Result(0)

    async def delete_one(self, query):
        for i, row in enumerate(self.rows):
            if _match(row, query):
                del self.rows[i]
                return _Result(1)
        return _Result(0)

    async def count_documents(self, query=None):
        return sum(1 for r in self.rows if _match(r, query))


class _DB:
    def __init__(self):
        self.listing_drafts = _Coll()
        self.draft_listings = _Coll()
        self.listings = _Coll()


@pytest.fixture()
def db(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    return fake


USER_SA = {"id": "u1", "country_code": "SA", "role": "user"}
USER_EG = {"id": "u1", "country_code": "EG", "role": "user"}
PAYLOAD = {"title": "تويوتا يارس 2022", "description": "حالة ممتازة، صيانة وكالة",
           "category": "cars",
           "subcategory": "used_cars", "price": 55000,
           "custom_fields": {"brand": "toyota"}, "city_id": "sa-ruh-001",
           "city": "الرياض", "step": "details",
           "images": ["https://res.cloudinary.com/x/image/upload/a.jpg"]}


# --------------------------------------------------------------------------
# Service: autosave / resume / caps / conflict / isolation / expiry
# --------------------------------------------------------------------------
def test_create_autosave_resume_roundtrip(db):
    async def go():
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", PAYLOAD,
            client_draft_id="client-draft-1")
        assert created["version"] == 1 and created["status"] == "active"
        assert created["expires_at"] > created["updated_at"]
        # Idempotent create retry returns the same draft, no duplicate.
        again = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", PAYLOAD,
            client_draft_id="client-draft-1")
        assert again["id"] == created["id"]
        saved = await drafts.autosave_draft(
            db.listing_drafts, "u1", created["id"], "SA",
            {**PAYLOAD, "description": "وصف كامل", "step": "media"},
            base_version=1)
        assert saved["version"] == 2 and saved["step"] == "media"
        resumed = await drafts.get_draft(
            db.listing_drafts, "u1", created["id"], "SA")
        assert resumed["description"] == "وصف كامل"
        assert resumed["custom_fields"] == {"brand": "toyota"}
        listed = await drafts.list_drafts(db.listing_drafts, "u1", "SA")
        assert [d["id"] for d in listed] == [created["id"]]
    run(go())


def test_max_five_create_drafts_per_country_edit_draft_separate(db):
    async def go():
        for i in range(drafts.MAX_CREATE_DRAFTS):
            await drafts.create_draft(db.listing_drafts, "u1", "SA",
                                      {"title": f"مسودة {i}"})
        with pytest.raises(drafts.DraftError) as exc:
            await drafts.create_draft(db.listing_drafts, "u1", "SA", {})
        assert exc.value.status == 409
        # Another country has its own budget; edit drafts don't count.
        await drafts.create_draft(db.listing_drafts, "u1", "EG", {})
        edit = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "تعديل"},
            kind="edit", listing_id="L1")
        edit2 = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", {"title": "تعديل آخر"},
            kind="edit", listing_id="L1")
        assert edit["id"] == edit2["id"]  # one edit draft per listing
    run(go())


def test_stale_base_version_conflicts_with_server_copy(db):
    async def go():
        created = await drafts.create_draft(db.listing_drafts, "u1", "SA",
                                            PAYLOAD)
        await drafts.autosave_draft(db.listing_drafts, "u1", created["id"],
                                    "SA", {**PAYLOAD, "title": "من الجوال"},
                                    base_version=1)
        with pytest.raises(drafts.DraftError) as exc:
            await drafts.autosave_draft(
                db.listing_drafts, "u1", created["id"], "SA",
                {**PAYLOAD, "title": "من الويب قديم"}, base_version=1)
        assert exc.value.status == 409
        assert exc.value.draft["title"] == "من الجوال"
        forced = await drafts.autosave_draft(
            db.listing_drafts, "u1", created["id"], "SA",
            {**PAYLOAD, "title": "من الويب"}, base_version=1, force=True)
        assert forced["title"] == "من الويب" and forced["version"] == 3
    run(go())


def test_country_isolation_hides_other_country_drafts(db):
    async def go():
        created = await drafts.create_draft(db.listing_drafts, "u1", "SA",
                                            PAYLOAD)
        assert await drafts.list_drafts(db.listing_drafts, "u1", "EG") == []
        for coro in (
                drafts.get_draft(db.listing_drafts, "u1", created["id"], "EG"),
                drafts.autosave_draft(db.listing_drafts, "u1",
                                      created["id"], "EG", PAYLOAD),
                drafts.discard_draft(db.listing_drafts, "u1",
                                     created["id"], "EG"),
                drafts.claim_for_publish(db.listing_drafts, "u1",
                                         created["id"], "EG", "key-123456")):
            with pytest.raises(drafts.DraftError) as exc:
                await coro
            assert exc.value.status == 404
        # Another user cannot read it either.
        with pytest.raises(drafts.DraftError):
            await drafts.get_draft(db.listing_drafts, "u2",
                                   created["id"], "SA")
    run(go())


def test_sanitize_drops_server_fields_and_caps(db):
    async def go():
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA",
            {**PAYLOAD, "status": "active", "moderation": "approved",
             "views": 999, "user_id": "victim"})
        assert created["status"] == "active"  # server-set, not payload
        assert "moderation" not in created and "views" not in created
        assert created["user_id"] == "u1"
        with pytest.raises(drafts.DraftError):
            await drafts.create_draft(
                db.listing_drafts, "u1", "SA",
                {"images": ["https://x/y.jpg"] * 31})
        with pytest.raises(drafts.DraftError):
            await drafts.create_draft(db.listing_drafts, "u1", "SA",
                                      {"price": -5})
    run(go())


def test_expired_draft_gone_and_sweep_cleans_only_orphan_media(db):
    async def go():
        keep_url = "https://res.cloudinary.com/x/image/upload/keep.jpg"
        orphan_url = "https://res.cloudinary.com/x/image/upload/orphan.jpg"
        db.listings.rows.append({"id": "L9", "images": [keep_url],
                                 "videos": []})
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA",
            {"title": "قديمة", "images": [keep_url, orphan_url]})
        row = db.listing_drafts.rows[0]
        row["expires_at"] = datetime.now(timezone.utc) - timedelta(days=1)
        with pytest.raises(drafts.DraftError) as exc:
            await drafts.get_draft(db.listing_drafts, "u1",
                                   created["id"], "SA")
        assert exc.value.status == 410
        cleaned = []

        async def cleanup(draft_id, media):
            cleaned.append((draft_id, media))

        swept = await drafts.sweep_expired_drafts(db, cleanup)
        assert swept == 1 and db.listing_drafts.rows == []
        assert cleaned == [(created["id"],
                            {"images": [orphan_url], "videos": [], "models": []})]
    run(go())


# --------------------------------------------------------------------------
# Routes: publish idempotency / failure keeps draft / edit publish
# --------------------------------------------------------------------------
def _create_via_route(db, user=USER_SA, payload=None, **kw):
    body = server.ListingDraftIn(payload=payload or PAYLOAD, **kw)
    return run(server.create_listing_draft(body, user))


def test_publish_success_tombstones_and_retry_same_key(db, monkeypatch):
    calls = []

    async def fake_create(body, user):
        calls.append(body)
        return {"id": "listing-1", "title": body.title}

    monkeypatch.setattr(server, "create_listing", fake_create)
    monkeypatch.setattr(server, "_validate_listing_media_for_user",
                        lambda *a, **k: None)
    created = _create_via_route(db)
    pub = server.ListingDraftPublishIn(idempotency_key="publish-key-1")
    first = run(server.publish_listing_draft(created["id"], pub, USER_SA))
    assert first["listing_id"] == "listing-1"
    assert first["already_published"] is False
    # Network retry, same key: same listing, create NOT called again.
    retry = run(server.publish_listing_draft(created["id"], pub, USER_SA))
    assert retry == {"ok": True, "already_published": True,
                     "listing_id": "listing-1"}
    assert len(calls) == 1
    # Different key after publish: explicit conflict, still no duplicate.
    with pytest.raises(HTTPException) as exc:
        run(server.publish_listing_draft(
            created["id"],
            server.ListingDraftPublishIn(idempotency_key="other-key-99"),
            USER_SA))
    assert exc.value.status_code == 409
    # Published tombstone is not listed as a resumable draft.
    listed = run(server.list_listing_drafts(USER_SA))
    assert listed["drafts"] == []


def test_publish_failure_keeps_draft_active_with_error(db, monkeypatch):
    async def failing_create(body, user):
        raise HTTPException(422, "فئة فرعية غير صالحة لهذه الفئة")

    monkeypatch.setattr(server, "create_listing", failing_create)
    monkeypatch.setattr(server, "_validate_listing_media_for_user",
                        lambda *a, **k: None)
    created = _create_via_route(db)
    with pytest.raises(HTTPException) as exc:
        run(server.publish_listing_draft(
            created["id"],
            server.ListingDraftPublishIn(idempotency_key="publish-key-2"),
            USER_SA))
    assert exc.value.status_code == 422
    kept = run(server.get_listing_draft(created["id"], USER_SA))
    assert kept["status"] == "active"
    assert "فئة فرعية" in kept["last_publish_error"]
    assert kept["images"] == PAYLOAD["images"]


def test_edit_draft_publish_updates_listing(db, monkeypatch):
    db.listings.rows.append({"id": "L1", "user_id": "u1",
                             "country_code": "SA", "images": [],
                             "videos": []})
    updates = []

    async def fake_update(listing_id, body, user):
        updates.append((listing_id, body))
        return {"id": listing_id, "title": body.title}

    monkeypatch.setattr(server, "update_listing", fake_update)
    monkeypatch.setattr(server, "_validate_listing_media_for_user",
                        lambda *a, **k: None)
    created = _create_via_route(
        db, payload={"title": "عنوان معدّل", "category": "cars"},
        kind="edit", listing_id="L1")
    result = run(server.publish_listing_draft(
        created["id"],
        server.ListingDraftPublishIn(idempotency_key="edit-key-123"),
        USER_SA))
    assert result["listing_id"] == "L1"
    assert updates[0][0] == "L1"
    assert updates[0][1].title == "عنوان معدّل"
    # 3G: category change IS part of the update contract now and flows
    # from the edit draft into ListingUpdateIn for revalidation.
    assert updates[0][1].category == "cars"


def test_route_country_echo_mismatch_and_edit_ownership(db, monkeypatch):
    monkeypatch.setattr(server, "_validate_listing_media_for_user",
                        lambda *a, **k: None)
    with pytest.raises(HTTPException) as exc:
        _create_via_route(db, country_code="EG")
    assert exc.value.status_code == 409
    # Edit draft for someone else's listing: 404.
    db.listings.rows.append({"id": "L2", "user_id": "other",
                             "country_code": "SA"})
    with pytest.raises(HTTPException) as exc:
        _create_via_route(db, kind="edit", listing_id="L2")
    assert exc.value.status_code == 404
    # Draft created in SA is invisible after switching account to EG.
    created = _create_via_route(db)
    assert run(server.list_listing_drafts(USER_EG))["drafts"] == []
    with pytest.raises(HTTPException) as exc:
        run(server.get_listing_draft(created["id"], USER_EG))
    assert exc.value.status_code == 404


def test_naive_storage_datetimes_do_not_crash_reads(db):
    """Motor (tz_aware=False) returns naive UTC datetimes from Mongo;
    the fake above preserves tzinfo, which masked a TypeError on every
    draft read after create (smoke_local, 2026-12-11). Simulate the
    storage round-trip by stripping tzinfo from the stored row."""
    async def go():
        created = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", PAYLOAD,
            client_draft_id="naive-roundtrip-1")
        for row in db.listing_drafts.rows:
            for field in ("created_at", "updated_at", "expires_at"):
                if isinstance(row.get(field), datetime):
                    row[field] = row[field].replace(tzinfo=None)
        # Idempotent retry, resume, list, autosave and publish claim
        # all compare stored expiries against aware now.
        retry = await drafts.create_draft(
            db.listing_drafts, "u1", "SA", PAYLOAD,
            client_draft_id="naive-roundtrip-1")
        assert retry["id"] == created["id"]
        got = await drafts.get_draft(
            db.listing_drafts, "u1", created["id"], "SA")
        assert got["expires_at"].endswith("+00:00")
        assert len(await drafts.list_drafts(
            db.listing_drafts, "u1", "SA")) == 1
        saved = await drafts.autosave_draft(
            db.listing_drafts, "u1", created["id"], "SA",
            {**PAYLOAD, "title": "عنوان بعد الحفظ"}, base_version=1)
        assert saved["version"] == 2
        # Claim with a naive stored expiry (autosave rewrote it aware;
        # strip again to mimic the next storage round-trip).
        for row in db.listing_drafts.rows:
            row["expires_at"] = row["expires_at"].replace(tzinfo=None)
        doc, already = await drafts.claim_for_publish(
            db.listing_drafts, "u1", created["id"], "SA", "naive-key-1")
        assert already is False and doc["status"] == "publishing"
    run(go())


def test_sanitize_huge_int_numeric_fields_are_422_not_crash():
    # math.isfinite(10**400) raises OverflowError; a huge JSON int in a
    # draft numeric field must surface the existing 422, never a 500.
    for payload in ({"price": 10**400},
                    {"min_offer_amount": -(10**400)},
                    {"lat": 10**400},
                    {"lng": -(10**400)}):
        with pytest.raises(drafts.DraftError) as exc:
            drafts.sanitize_payload(payload)
        assert exc.value.status == 422
    # NaN/Inf and normal values keep their previous behaviour.
    for payload in ({"price": float("nan")}, {"price": float("inf")},
                    {"lat": float("nan")}):
        with pytest.raises(drafts.DraftError) as exc:
            drafts.sanitize_payload(payload)
        assert exc.value.status == 422
    assert drafts.sanitize_payload({"price": 100, "lat": 24.7}) == {
        "price": 100.0, "lat": 24.7}
