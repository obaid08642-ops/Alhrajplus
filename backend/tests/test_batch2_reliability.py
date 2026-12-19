"""Batch-2 reliability fixes (audit P1s):

* Expo push counts must come from Expo tickets, never from chunk sizes, and
  DeviceNotRegistered tokens must be returned for pruning.
* The IndexNow outbox must reap stale "processing" claims left by dead workers.
* AI provider cooldowns must persist in Mongo, not only in process memory.
"""
import asyncio
import time
from types import SimpleNamespace

import push_service
import seo_submitter
from ai_orchestrator import AIOrchestrator


class _FakeResponse:
    status_code = 200

    def json(self):
        return {"data": [
            {"status": "ok"},
            {"status": "error", "message": "gone", "details": {"error": "DeviceNotRegistered"}},
            {"status": "error", "message": "bad creds", "details": {"error": "InvalidCredentials"}},
        ]}


class _FakeClient:
    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def post(self, *a, **k):
        return _FakeResponse()


def test_expo_counts_only_ok_tickets_and_collects_dead_tokens(monkeypatch):
    monkeypatch.setattr(push_service.httpx, "AsyncClient", _FakeClient)
    sent, dead = asyncio.run(push_service._send_expo(["t1", "t2", "t3"], "hi", "body", {}))
    assert sent == 1
    assert dead == ["t2"]


class _FakeOutbox:
    def __init__(self):
        self.reap_filter = None
        self.reap_update = None

    async def update_many(self, flt, upd):
        self.reap_filter, self.reap_update = flt, upd
        return SimpleNamespace(modified_count=2)

    async def find_one_and_update(self, *a, **k):
        return None


def test_flush_pending_reaps_stale_processing_first():
    outbox = _FakeOutbox()
    db = SimpleNamespace(indexnow_outbox=outbox)
    result = asyncio.run(seo_submitter.flush_pending(db, limit=1))
    assert result == {"delivered": 0, "failed": 0, "reaped": 2}
    assert outbox.reap_filter["status"] == "processing"
    assert outbox.reap_update["$set"]["status"] == "pending"


class _FakeState:
    def __init__(self):
        self.doc = {}
        self.calls = []

    async def find_one(self, flt, proj=None):
        return self.doc or None

    async def update_one(self, flt, upd, upsert=False):
        self.calls.append(upd)
        if "$set" in upd:
            for key, value in upd["$set"].items():
                _, _, field = key.partition(".")
                self.doc.setdefault("until", {})[field] = value
        if "$unset" in upd:
            for key in upd["$unset"]:
                _, _, field = key.partition(".")
                (self.doc.get("until") or {}).pop(field, None)
        return SimpleNamespace(modified_count=1)


def test_cooldowns_roundtrip_through_mongo():
    asyncio.run(_cooldowns_roundtrip())


async def _cooldowns_roundtrip():
    state = _FakeState()
    db = SimpleNamespace(ai_provider_state=state)
    orch = AIOrchestrator(db)
    until = time.time() + 300
    await orch._persist_cooldown("gemini", until)
    assert state.doc["until"]["gemini"] == until

    other = AIOrchestrator(db)  # a second instance shares the persisted state
    await other._load_persisted_cooldowns()
    assert other._cooldown_until["gemini"] == until

    await orch._persist_cooldown("gemini", None)
    assert "gemini" not in (state.doc.get("until") or {})


def test_normalise_urls_skips_malformed_host_and_port_not_crash():
    urls = [
        "https://[::1/listing/x",
        "https://example.com:abc/listing/x",
        "https://example.com:99999/listing/x",
        "https://example.com:0/listing/x",
        "https://user:pass@example.com/listing/x",
        "https://example.com/listing/ok",
        "https://example.com:8443/listing/ok-port",
    ]
    assert seo_submitter._normalise_urls(urls, "example.com") == [
        "https://example.com/listing/ok",
        "https://example.com:8443/listing/ok-port",
    ]
