"""Auction WebSocket slice: terminal snapshots, caps, seq/buffering,
ping limits, fan-out timeout, BidIn bounds, winner_id leak, and the
frontend country_code / no-reconnect-on-1008 contract."""
import asyncio
import copy
import math
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import WebSocketDisconnect
from pydantic import ValidationError

import server

NOW = datetime.now(timezone.utc)
ROOT = Path(__file__).resolve().parents[2]


# --------------------------------------------------------------- fake mongo
def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None, False
        cur = cur[part]
    return cur, True


def _match(doc, filt):
    for key, cond in (filt or {}).items():
        if key == "$or":
            if not any(_match(doc, c) for c in cond):
                return False
            continue
        if key == "$and":
            if not all(_match(doc, c) for c in cond):
                return False
            continue
        val, exists = _get(doc, key)
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$exists" and exists != bool(arg):
                    return False
                elif op == "$lte" and not (exists and val is not None and val <= arg):
                    return False
                elif op == "$lt" and not (exists and val is not None and val < arg):
                    return False
                elif op == "$gt" and not (exists and val is not None and val > arg):
                    return False
                elif op == "$gte" and not (exists and val is not None and val >= arg):
                    return False
                elif op == "$in" and val not in arg:
                    return False
                elif op == "$nin" and val in arg:
                    return False
                elif op == "$ne" and val == arg:
                    return False
                elif op == "$not":
                    pattern = getattr(arg, "pattern", None)
                    if pattern and val and __import__("re").search(
                            pattern, str(val), __import__("re").I):
                        return False
        elif cond is None:
            if exists and val is not None:
                return False
        elif val != cond:
            return False
    return True


class _Result:
    def __init__(self, matched=0, modified=0):
        self.matched_count = matched
        self.modified_count = modified


class FakeColl:
    def __init__(self, docs=(), on_find_one=None):
        self.docs = [copy.deepcopy(d) for d in docs]
        self.on_find_one = on_find_one

    def find(self, filt=None, proj=None):
        rows = [copy.deepcopy(d) for d in self.docs if _match(d, filt)]
        if proj and any(v == 1 for v in proj.values()):
            keep = {k for k, v in proj.items() if v == 1}
            rows = [{k: v for k, v in r.items() if k in keep} for r in rows]
        coll = self

        class _Cursor:
            def limit(self, n):
                return self

            def sort(self, *a):
                return self

            async def to_list(self, length=None):
                return rows[:length] if length else rows
        return _Cursor()

    async def find_one(self, filt=None, proj=None, sort=None):
        if self.on_find_one:
            hook, self.on_find_one = self.on_find_one, None
            await hook()
        rows = [d for d in self.docs if _match(d, filt)]
        if sort:
            for key, direction in reversed(sort):
                rows.sort(key=lambda d: _get(d, key)[0] or 0,
                          reverse=direction < 0)
        return copy.deepcopy(rows[0]) if rows else None

    async def update_one(self, filt, update, upsert=False):
        for doc in self.docs:
            if _match(doc, filt):
                for k, v in (update.get("$set") or {}).items():
                    parts = k.split(".")
                    cur = doc
                    for part in parts[:-1]:
                        cur = cur.setdefault(part, {})
                    cur[parts[-1]] = v
                for k in (update.get("$unset") or {}):
                    doc.pop(k, None)
                return _Result(1, 1)
        return _Result(0, 0)

    async def insert_one(self, doc):
        self.docs.append(copy.deepcopy(doc))
        return _Result(1, 1)

    async def count_documents(self, filt=None):
        return sum(1 for d in self.docs if _match(d, filt))


class FakeDB:
    def __init__(self, listings, bids=()):
        self.listings = FakeColl(listings)
        self.bids = FakeColl(bids)
        self.users = FakeColl()


def _auction(**over):
    doc = {
        "id": "auc1", "user_id": "seller", "status": "active",
        "category": "cars", "listing_format": "auction",
        "country_code": "EG", "price": 9999, "currency": "ج.م",
        "title": "سيارة", "moderation": "approved",
        "custom_fields": {"starting_bid": 1000, "min_increment": 100,
                          "buy_now_price": 5000},
        "auction_end_at": (NOW + timedelta(days=2)).isoformat(),
        "expires_at": (NOW + timedelta(days=30)).isoformat(),
    }
    doc.update(over)
    return doc


BID = {"id": "b1", "listing_id": "auc1", "user_id": "bidder-secret",
       "amount": 1500, "created_at": NOW.isoformat()}


class FakeWS:
    def __init__(self, country="EG", ip="1.2.3.4", messages=()):
        self.query_params = {"country_code": country} if country else {}
        self.client = SimpleNamespace(host=ip)
        self.headers = {}
        self.sent = []
        self.texts = []
        self.closed = None
        self.accepted = False
        self._messages = list(messages)

    async def accept(self):
        self.accepted = True

    async def send_json(self, event):
        self.sent.append(copy.deepcopy(event))

    async def send_text(self, text):
        self.texts.append(text)

    async def close(self, code=1000):
        self.closed = code

    async def receive_text(self):
        if self._messages:
            return self._messages.pop(0)
        raise WebSocketDisconnect(code=1000)


@pytest.fixture(autouse=True)
def clean_watchers(monkeypatch):
    server._AUCTION_WATCHERS.clear()
    server._AUCTION_WS_IP.clear()
    server._AUCTION_WS_PENDING.clear()
    server._AUCTION_WS_LOCKS.clear()
    server._AUCTION_SEQ.clear()
    yield
    server._AUCTION_WATCHERS.clear()
    server._AUCTION_WS_IP.clear()
    server._AUCTION_WS_PENDING.clear()
    server._AUCTION_WS_LOCKS.clear()
    server._AUCTION_SEQ.clear()


def _connect(monkeypatch, db, ws, listing_id="auc1"):
    monkeypatch.setattr(server, "db", db)
    asyncio.run(server.auctions_ws(ws, listing_id))


def _register(ws, listing_id="auc1", ip="9.9.9.9"):
    server._AUCTION_WATCHERS.setdefault(listing_id, set()).add(ws)
    server._AUCTION_WS_IP[ws] = ip
    server._AUCTION_WS_PENDING[ws] = None


# --------------------------------------------------------------- BidIn
def test_bidin_rejects_non_finite_and_over_ceiling():
    for bad in (math.inf, -math.inf, math.nan, 1e12 + 1, 0, -5):
        with pytest.raises(ValidationError):
            server.BidIn(amount=bad)
    assert server.BidIn(amount=1e12).amount == 1e12


# --------------------------------------------------------------- snapshot
def test_live_snapshot_fields_from_terms(monkeypatch):
    ws = FakeWS()
    _connect(monkeypatch, FakeDB([_auction()], bids=[BID]), ws)
    snap = ws.sent[0]
    assert snap["type"] == "snapshot" and snap["ended"] is False
    assert snap["status"] == "active"
    assert snap["starting_price"] == 1000  # terms, not listing price 9999
    assert snap["buy_now"] == 5000 and snap["min_increment"] == 100
    assert snap["currency"] == "ج.م"
    assert snap["top"]["amount"] == 1500
    assert "user_id" not in snap["top"]
    assert isinstance(snap["seq"], int)


@pytest.mark.parametrize("status", ["ended", "sold", "expired", "paused"])
def test_terminal_connect_final_snapshot_then_1000(monkeypatch, status):
    ws = FakeWS()
    db = FakeDB([_auction(status=status, winner_id="winner-secret")],
                bids=[BID])
    _connect(monkeypatch, db, ws)
    assert ws.accepted and ws.closed == 1000
    snap = ws.sent[0]
    assert snap["status"] == status and snap["ended"] is True
    assert snap["top"]["amount"] == 1500
    assert "winner-secret" not in str(snap)
    assert not server._AUCTION_WATCHERS.get("auc1")  # never registered


@pytest.mark.parametrize("listing,country", [
    (_auction(status="ended"), "SA"),          # wrong country
    (_auction(status="active"), "SA"),         # wrong country, live
    (_auction(status="ended", moderation="pending"), "EG"),
    (_auction(status="draft"), "EG"),
    (_auction(status="ended", listing_format="standard",
              category="cars"), "EG"),         # not an auction
])
def test_no_oracle_1008(monkeypatch, listing, country):
    ws = FakeWS(country=country)
    _connect(monkeypatch, FakeDB([listing], bids=[BID]), ws)
    assert ws.closed == 1008 and not ws.accepted and ws.sent == []


def test_nonexistent_1008(monkeypatch):
    ws = FakeWS()
    _connect(monkeypatch, FakeDB([]), ws, listing_id="nope")
    assert ws.closed == 1008 and not ws.accepted and ws.sent == []


def test_natural_end_lazy_flip_on_connect_and_evicts_watchers(monkeypatch):
    db = FakeDB([_auction(
        auction_end_at=(NOW - timedelta(minutes=1)).isoformat())],
        bids=[BID])
    monkeypatch.setattr(server, "db", db)
    watcher = FakeWS(ip="5.5.5.5")
    _register(watcher)
    ws = FakeWS()
    asyncio.run(server.auctions_ws(ws, "auc1"))
    assert db.listings.docs[0]["status"] == "ended"
    assert ws.sent[0]["ended"] is True and ws.closed == 1000
    # Pre-existing watcher got the ended broadcast and was evicted+closed.
    assert watcher.sent[-1]["type"] == "ended"
    assert watcher.closed == 1000
    assert not server._AUCTION_WATCHERS.get("auc1")


# --------------------------------------------------------------- caps
def test_caps_per_ip_per_listing_global(monkeypatch):
    db = FakeDB([_auction()])
    monkeypatch.setattr(server, "db", db)
    # per-listing
    monkeypatch.setattr(server, "_AUCTION_WS_MAX_PER_LISTING", 1)
    _register(FakeWS(ip="8.8.8.8"))
    ws = FakeWS()
    asyncio.run(server.auctions_ws(ws, "auc1"))
    assert ws.closed == 1013 and ws.sent == []
    server._AUCTION_WATCHERS.clear(); server._AUCTION_WS_IP.clear()
    server._AUCTION_WS_PENDING.clear()
    monkeypatch.setattr(server, "_AUCTION_WS_MAX_PER_LISTING", 500)
    # per-IP (watcher on another listing, same IP as the new socket)
    monkeypatch.setattr(server, "_AUCTION_WS_MAX_PER_IP", 1)
    _register(FakeWS(), listing_id="other", ip="1.2.3.4")
    ws = FakeWS(ip="1.2.3.4")
    asyncio.run(server.auctions_ws(ws, "auc1"))
    assert ws.closed == 1013
    server._AUCTION_WATCHERS.clear(); server._AUCTION_WS_IP.clear()
    server._AUCTION_WS_PENDING.clear()
    monkeypatch.setattr(server, "_AUCTION_WS_MAX_PER_IP", 20)
    # global
    monkeypatch.setattr(server, "_AUCTION_WS_MAX_GLOBAL", 1)
    _register(FakeWS(ip="7.7.7.7"), listing_id="other")
    ws = FakeWS()
    asyncio.run(server.auctions_ws(ws, "auc1"))
    assert ws.closed == 1013


def test_ping_size_and_rate_caps(monkeypatch):
    ws = FakeWS(messages=["x" * (server._AUCTION_WS_MAX_MSG + 1)])
    _connect(monkeypatch, FakeDB([_auction()]), ws)
    assert ws.closed == 1009

    ws = FakeWS(messages=["ping"] * 30)
    _connect(monkeypatch, FakeDB([_auction()]), ws)
    assert ws.closed == 1008
    assert len(ws.texts) <= server._AUCTION_WS_MAX_MSGS_PER_WINDOW


# --------------------------------------------------------------- fan-out
def test_broadcast_parallel_timeout_seq_and_eviction(monkeypatch):
    monkeypatch.setattr(server, "_AUCTION_WS_SEND_TIMEOUT", 0.05)
    fast, slow = FakeWS(ip="1.1.1.1"), FakeWS(ip="2.2.2.2")

    async def _slow_send(event):
        await asyncio.sleep(2)
    slow.send_json = _slow_send
    _register(fast); _register(slow, ip="2.2.2.2")

    async def run():
        start = time.monotonic()
        await server._broadcast_auction_event("auc1", {"type": "bid"})
        elapsed = time.monotonic() - start
        await server._broadcast_auction_event("auc1", {"type": "bid"})
        return elapsed
    elapsed = asyncio.run(run())
    assert elapsed < 0.5  # slow watcher did not serialize the fan-out
    assert [e["seq"] for e in fast.sent] == [1, 2]
    assert slow not in server._AUCTION_WATCHERS["auc1"]  # timed out, evicted
    assert fast in server._AUCTION_WATCHERS["auc1"]


def test_buffered_event_flushes_after_snapshot_no_regression(monkeypatch):
    db = FakeDB([_auction()], bids=[BID])
    monkeypatch.setattr(server, "db", db)

    async def during_snapshot():
        # A bid lands while the snapshot is loading: it must be buffered
        # and delivered AFTER the snapshot, with a higher seq.
        await server._broadcast_auction_event(
            "auc1", {"type": "bid", "bid": {"amount": 2000},
                     "bid_count": 2})
    db.bids.on_find_one = during_snapshot
    ws = FakeWS()
    asyncio.run(server.auctions_ws(ws, "auc1"))
    assert [e["type"] for e in ws.sent] == ["snapshot", "bid"]
    assert ws.sent[1]["seq"] > ws.sent[0]["seq"]
    assert ws.sent[1]["bid"]["amount"] == 2000


def test_ended_broadcast_evicts_and_closes(monkeypatch):
    ws = FakeWS()
    _register(ws)
    asyncio.run(server._broadcast_auction_event(
        "auc1", {"type": "ended", "status": "ended", "ended": True}))
    assert ws.sent[0]["type"] == "ended" and ws.closed == 1000
    assert not server._AUCTION_WATCHERS.get("auc1")
    assert ws not in server._AUCTION_WS_IP


# ------------------------------------------------- terminal transitions
def _noop_sync(*a, **k):
    return None


def test_pause_and_mark_sold_broadcast_ended_and_evict(monkeypatch):
    monkeypatch.setattr(server, "_refresh_listing_discovery", _noop_sync)
    # mark-sold refuses a live auction with bids by design, hence no
    # bids in that leg; the watcher must still be evicted.
    for fn, status, bids in ((server.pause_listing, "paused", [BID]),
                             (server.mark_sold, "sold", [])):
        db = FakeDB([_auction()], bids=bids)
        monkeypatch.setattr(server, "db", db)
        watcher = FakeWS()
        _register(watcher)
        asyncio.run(fn("auc1", user={"id": "seller"}))
        assert db.listings.docs[0]["status"] == status
        assert watcher.sent[-1]["type"] == "ended"
        assert watcher.sent[-1]["status"] == status
        assert watcher.sent[-1]["ended"] is True
        assert watcher.closed == 1000
        assert not server._AUCTION_WATCHERS.get("auc1")


def test_expiry_sweep_broadcasts_ended_and_evicts(monkeypatch):
    async def _noop_async(*a, **k):
        return None
    monkeypatch.setattr(server, "_refresh_listings_discovery", _noop_sync)
    monkeypatch.setattr(server, "_cache_invalidate", _noop_sync)
    monkeypatch.setattr(server, "_send_user_notification", _noop_async)

    async def _control(_key):
        return None
    monkeypatch.setattr(server, "_site_control_value", _control)
    db = FakeDB([_auction(
        expires_at=(NOW - timedelta(hours=1)).isoformat())], bids=[BID])
    monkeypatch.setattr(server, "db", db)
    watcher = FakeWS()
    _register(watcher)
    counts = asyncio.run(server._process_listing_lifecycle(NOW))
    assert counts["expired"] == 1
    assert watcher.sent[-1]["type"] == "ended"
    assert watcher.sent[-1]["status"] == "expired"
    assert watcher.closed == 1000
    assert not server._AUCTION_WATCHERS.get("auc1")


# --------------------------------------------------------------- /state
def test_state_has_no_winner_id(monkeypatch):
    db = FakeDB([_auction(status="ended", winner_id="winner-secret",
                          auction_top_bidder_id="winner-secret")],
                bids=[BID])
    monkeypatch.setattr(server, "db", db)
    state = asyncio.run(server.auction_state("auc1", country_code="EG"))
    assert "winner_id" not in state
    assert "winner-secret" not in str(state)
    assert state["ended"] is True
    public = server._auction_public_state(db.listings.docs[0], BID, 1)
    assert "winner_id" not in public


# --------------------------------------------------------------- frontend
def test_frontend_sends_country_and_stops_on_1008():
    hook = (ROOT / "frontend/src/hooks/useAuctionLive.js").read_text()
    assert "country_code=${encodeURIComponent(countryCode)}" in hook
    assert "event.code === 1008" in hook
    assert "event.code === 1000" in hook
    for rel in ("frontend/src/components/listings/AuctionPanel.js",
                "frontend/src/pages/AuctionsPage.js"):
        assert "useAuctionLive(listing.id, listing.country_code)" in \
            (ROOT / rel).read_text(), rel
