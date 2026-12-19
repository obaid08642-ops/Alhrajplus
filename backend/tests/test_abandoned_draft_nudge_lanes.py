"""POST90 open flag + audit 2أ-6: abandoned-draft nudge source
and notification priority lanes.

The nudge read ``draft_listings`` after its only writer (the
legacy draft-listing route) retired, so it never fired. It now
reads real ``listing_drafts``. Lanes (critical/normal/bulk) did
not exist for notifications: every push left at Expo priority
"high" with a fixed web TTL.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from mongomock_motor import AsyncMongoMockClient

import listing_drafts as drafts
import notification_engine as engine
import push_service
import server


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["nudge_lanes"]
    monkeypatch.setattr(server, "db", mock)
    pushes = []

    async def fake_push(db_, user_ids, **kwargs):
        pushes.append({"user_ids": list(user_ids), **kwargs})
        return {"expo": 0, "web": 0, "lane": kwargs.get("lane")}

    monkeypatch.setattr(server, "_send_push", fake_push)
    mock.pushes = pushes
    return mock


def _draft(uid, *, minutes_idle=30, **over):
    now = datetime.now(timezone.utc)
    doc = {
        "id": over.pop("id", f"d-{uid}"), "user_id": uid,
        "country_code": "SA", "kind": "create", "listing_id": None,
        "client_draft_id": None, "status": "active", "version": 3,
        "title": "سيارة للبيع", "category": "cars",
        "abandoned_reminded_at": None,
        "created_at": now - timedelta(hours=2),
        "updated_at": now - timedelta(minutes=minutes_idle),
        "expires_at": now + timedelta(days=20),
    }
    doc.update(over)
    return doc


async def _sweep(db):
    now = datetime.now(timezone.utc)
    return await server._process_abandoned_drafts(
        now.isoformat(),
        (now - timedelta(minutes=10)).isoformat())


# ------------------------------------------------------------- lanes
def test_lane_classification_and_policy():
    assert engine.classify_lane("incoming_call") == "critical"
    assert engine.classify_lane("new_message") == "critical"
    assert engine.classify_lane("listing_rejected") == "critical"
    assert engine.classify_lane("abandoned_draft") == "bulk"
    assert engine.classify_lane("admin_broadcast") == "bulk"
    assert engine.classify_lane("price_drop") == "normal"
    assert engine.classify_lane("listing_offer") == "normal"
    # Unknown event types are never silently bulk or critical.
    assert engine.classify_lane("brand_new_event") == "normal"
    assert engine.classify_lane("") == "normal"
    assert engine.classify_lane("new_message", explicit="bulk") == "bulk"
    with pytest.raises(ValueError):
        engine.classify_lane("new_message", explicit="urgent")
    # Marketing is the capped subset of bulk; admin fan-out is
    # bulk delivery without the marketing cap.
    assert engine.MARKETING_TYPES < engine.BULK_TYPES
    assert "admin_broadcast" not in engine.MARKETING_TYPES
    crit = engine.lane_policy("critical")
    bulk = engine.lane_policy("bulk")
    assert crit["expo_priority"] == "high"
    assert crit["web_urgency"] == "high"
    assert bulk["expo_priority"] != "high"
    assert bulk["ttl_seconds"] < engine.lane_policy(
        "normal")["ttl_seconds"]


def test_collapse_key_scoped_and_hashed():
    a = engine.collapse_key("new_message", {"conversation_id": "c1"})
    b = engine.collapse_key("new_message", {"conversation_id": "c1"})
    c = engine.collapse_key("new_message", {"conversation_id": "c2"})
    assert a == b and a != c and len(a) <= 32 and "c1" not in a
    # Distinct events never collapse; no entity -> no key.
    assert engine.collapse_key(
        "listing_offer", {"entity_id": "o1"}) is None
    assert engine.collapse_key("new_message", {}) is None


def test_push_service_applies_lane(db, monkeypatch):
    async def scenario():
        await db.users.insert_one({"id": "u1", "country_code": "SA"})
        await db.push_tokens.insert_one(
            {"user_id": "u1", "kind": "expo", "expo_token": "tok"})
        seen = {}

        async def fake_expo(tokens, title, body, data, image=None,
                            lane="normal"):
            seen.update(lane=lane, data=data)
            return 1, []

        async def fake_web(subs, payload, on_gone=None,
                           lane="normal", collapse=None):
            seen.update(web_lane=lane, collapse=collapse)
            return 0

        monkeypatch.setattr(push_service, "_send_expo", fake_expo)
        monkeypatch.setattr(push_service, "_send_web", fake_web)
        out = await push_service.send_push_to_users(
            db, ["u1"], title="t", body="b",
            data={"type": "new_message", "conversation_id": "c9"})
        assert out["lane"] == "critical"
        assert seen["lane"] == seen["web_lane"] == "critical"
        assert seen["data"]["lane"] == "critical"
        assert seen["collapse"] == seen["data"]["collapse_key"]
        out = await push_service.send_push_to_users(
            db, ["u1"], title="t", body="b",
            data={"type": "abandoned_draft", "draft_id": "d1"})
        assert out["lane"] == "bulk"
        # Explicit lane wins over type classification.
        out = await push_service.send_push_to_users(
            db, ["u1"], title="t", body="b", lane="critical",
            data={"type": "abandoned_draft"})
        assert out["lane"] == "critical"

    run(scenario())


def test_expo_and_web_wire_format_per_lane(monkeypatch):
    sent = {}

    class FakeResp:
        status_code = 200

        def json(self):
            return {"data": [{"status": "ok"}]}

    class FakeClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json=None, headers=None):
            sent["messages"] = json
            return FakeResp()

    monkeypatch.setattr(push_service.httpx, "AsyncClient", FakeClient)
    n, dead = run(push_service._send_expo(
        ["tok"], "t", "b", {"type": "reengage"}, lane="bulk"))
    assert (n, dead) == (1, [])
    msg = sent["messages"][0]
    assert msg["priority"] == "normal"
    assert msg["ttl"] == engine.lane_policy("bulk")["ttl_seconds"]
    # Owner's MAX-importance channel is kept in every lane.
    assert msg["channelId"] == "default" and msg["sound"] == "default"

    web = {}
    monkeypatch.setattr(push_service, "VAPID_PRIVATE_KEY", "k")
    monkeypatch.setattr(
        push_service, "webpush",
        lambda **kw: web.update(kw) or True)
    ok = push_service._send_web_sync(
        {"endpoint": "https://fcm.googleapis.com/fcm/send/x",
         "keys": {"p256dh": "a", "auth": "b"}},
        {"title": "t"}, lane="critical", collapse="abc123")
    assert ok is True
    assert web["headers"] == {"Urgency": "high", "Topic": "abc123"}
    assert web["ttl"] == engine.lane_policy("critical")["ttl_seconds"]


def test_send_user_notification_stamps_lane(db):
    async def scenario():
        await db.users.insert_one(
            {"id": "u1", "country_code": "SA", "language": "ar"})
        await server._send_user_notification(
            "u1", ntype="new_message", url="/chat",
            template="new_message",
            params={"name": "x", "preview": "hi"},
            extra_data={"conversation_id": "c1",
                        "country_code": "SA"},
            pref_key="messages")
        row = await db.notifications.find_one({"user_id": "u1"})
        assert row["lane"] == "critical"
        assert row["data"]["lane"] == "critical"
        assert row["data"]["collapse_key"]
        assert db.pushes[-1]["lane"] == "critical"

    run(scenario())


# ------------------------------------------------- abandoned drafts
def test_nudge_reads_listing_drafts_not_legacy_table(db):
    async def scenario():
        await db.users.insert_many([
            {"id": u, "country_code": "SA", "language": "ar"}
            for u in ("u1", "u2", "u3", "u4", "u5", "u6", "u7")])
        now = datetime.now(timezone.utc)
        await db.listing_drafts.insert_many([
            _draft("u1"),                                   # eligible
            _draft("u2", kind="edit", listing_id="L1"),     # live ad
            _draft("u3", status="publishing"),
            _draft("u4", status="published"),
            _draft("u5", minutes_idle=2),                   # fresh
            _draft("u6", title="", category=None),          # empty
            _draft("u7", expires_at=now - timedelta(days=1)),
            _draft("u1", id="d-u1-reminded",
                   abandoned_reminded_at=now),
        ])
        # A legacy snapshot row alone must never nudge anyone.
        await db.draft_listings.insert_one({
            "user_id": "u2", "title": "legacy", "reminded": False,
            "updated_at": (now - timedelta(hours=1)).isoformat()})
        assert await _sweep(db) == 1
        rows = [r async for r in db.notifications.find({})]
        assert len(rows) == 1
        row = rows[0]
        assert row["user_id"] == "u1" and row["type"] == "abandoned_draft"
        assert row["lane"] == "bulk" and row["country_code"] == "SA"
        assert row["data"]["draft_id"] == "d-u1"
        assert row["dedupe_key"] == "abandoned_draft:u1:d-u1:v3"
        assert db.pushes[-1]["lane"] == "bulk"
        stamped = await db.listing_drafts.find_one({"id": "d-u1"})
        assert stamped["abandoned_reminded_at"] is not None
        # Once per idle spell: a second sweep sends nothing.
        assert await _sweep(db) == 0
        assert await db.notifications.count_documents({}) == 1

    run(scenario())


def test_autosave_rearms_nudge_for_next_idle_spell(db):
    async def scenario():
        await db.users.insert_one(
            {"id": "u1", "country_code": "SA", "language": "ar"})
        await db.listing_drafts.insert_one(_draft("u1"))
        assert await _sweep(db) == 1
        # User returns, edits (autosave re-arms), abandons again.
        await drafts.autosave_draft(
            db.listing_drafts, "u1", "d-u1", "SA",
            {"title": "سيارة للبيع — تعديل"})
        row = await db.listing_drafts.find_one({"id": "d-u1"})
        assert row["abandoned_reminded_at"] is None
        assert row["version"] == 4
        await db.listing_drafts.update_one(
            {"id": "d-u1"},
            {"$set": {"updated_at": datetime.now(timezone.utc)
                      - timedelta(minutes=30)}})
        assert await _sweep(db) == 1
        keys = sorted([r["dedupe_key"] async for r in
                       db.notifications.find({})])
        assert keys == ["abandoned_draft:u1:d-u1:v3",
                        "abandoned_draft:u1:d-u1:v4"]

    run(scenario())


def test_cap_suppression_rolls_back_claim(db):
    async def scenario():
        await db.users.insert_one(
            {"id": "u1", "country_code": "SA", "language": "ar"})
        await db.listing_drafts.insert_one(_draft("u1"))
        now = datetime.now(timezone.utc).isoformat()
        # Bulk-lane marketing quota already spent today.
        await db.notifications.insert_many([
            {"id": f"n{i}", "user_id": "u1", "type": "reengage",
             "ts": now} for i in range(engine.MAX_MARKETING_PER_DAY)])
        assert await _sweep(db) == 0
        row = await db.listing_drafts.find_one({"id": "d-u1"})
        # Claim rolled back: retry once the cap lifts.
        assert row["abandoned_reminded_at"] is None
        await db.notifications.delete_many({})
        assert await _sweep(db) == 1

    run(scenario())


def test_opted_out_user_not_nudged_or_retried(db):
    async def scenario():
        await db.users.insert_one({
            "id": "u1", "country_code": "SA", "language": "ar",
            "notification_prefs": {"broadcasts": False}})
        await db.listing_drafts.insert_one(_draft("u1"))
        assert await _sweep(db) == 0
        assert await db.notifications.count_documents({}) == 0
        row = await db.listing_drafts.find_one({"id": "d-u1"})
        # Opt-out is terminal for this spell, not a retry loop.
        assert row["abandoned_reminded_at"] is not None
        assert await _sweep(db) == 0

    run(scenario())


def test_meaningful_mirror_and_create_stamp():
    assert drafts.is_meaningful({"title": "x"})
    assert drafts.is_meaningful({"images": ["https://e/i.jpg"]})
    assert drafts.is_meaningful({"custom_fields": {"year": 2020}})
    assert not drafts.is_meaningful({})
    assert not drafts.is_meaningful(
        {"title": "  ", "category": None, "images": [],
         "custom_fields": {"year": ""}})

    async def scenario():
        mock = AsyncMongoMockClient()["drafts_stamp"]
        created = await drafts.create_draft(
            mock.listing_drafts, "u1", "SA", {"title": "مسودة"})
        assert created["abandoned_reminded_at"] is None

    run(scenario())


def test_web_push_endpoint_malformed_port_is_invalid_not_crash():
    # Legacy/hostile rows: .port raises ValueError for :abc/:99999 —
    # the guard must return False, never crash the send lane.
    for bad in ("https://fcm.googleapis.com:abc/x",
                "https://fcm.googleapis.com:99999/x",
                "https://fcm.googleapis.com:0/x",
                "https://[::1/x"):
        assert push_service._valid_web_push_endpoint(bad) is False
    assert push_service._valid_web_push_endpoint(
        "https://fcm.googleapis.com/fcm/send/x") is True
    assert push_service._valid_web_push_endpoint(
        "https://fcm.googleapis.com:443/fcm/send/x") is True
