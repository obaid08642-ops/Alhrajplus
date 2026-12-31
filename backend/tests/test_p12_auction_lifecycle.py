"""P12 gaps: POST /auctions/{id}/cancel|relist|report (Python).

Web + mobile AuctionPanel called these with no Python server
behind them (404); Workers already had them. Covers the exact
client contracts (web: no-body cancel, {auction: terms, ...terms}
relist in minor units + epoch-ms ends_at, {reason, details}
report; mobile: {} cancel/relist), owner/state rules, country
isolation, notifications, no auto-ban/hide on report, and that a
relisted auction accepts fresh bids at the new terms.
"""
from conftest import all_routes
import asyncio
import copy
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import notification_i18n as ni
import server

NOW = datetime.now(timezone.utc)
SELLER = {"id": "seller1", "country_code": "SA"}
BUYER = {"id": "buyer1", "country_code": "SA"}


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
        val = doc.get(key)
        if isinstance(cond, dict) and any(
                k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$exists" and (key in doc) != bool(arg):
                    return False
                elif op == "$lt" and not (val is not None and val < arg):
                    return False
                elif op == "$lte" and not (
                        val is not None and val <= arg):
                    return False
                elif op == "$gt" and not (val is not None and val > arg):
                    return False
                elif op == "$gte" and not (
                        val is not None and val >= arg):
                    return False
                elif op == "$in" and val not in arg:
                    return False
                elif op == "$nin" and val in arg:
                    return False
                elif op == "$ne" and val == arg:
                    return False
        elif cond is None:
            if val is not None:
                return False
        elif val != cond:
            return False
    return True


class _Result:
    def __init__(self, matched=0, modified=0, deleted=0):
        self.matched_count = matched
        self.modified_count = modified
        self.deleted_count = deleted


class _Cursor:
    def __init__(self, docs):
        self.docs = docs

    def limit(self, _n):
        return self

    def sort(self, *_a):
        return self

    async def to_list(self, length=None):
        return self.docs


class FakeColl:
    def __init__(self, docs=()):
        self.docs = [copy.deepcopy(d) for d in docs]

    async def find_one(self, filt=None, proj=None, sort=None):
        rows = [d for d in self.docs if _match(d, filt)]
        if sort:
            for key, direction in reversed(sort):
                rows.sort(key=lambda d: d.get(key) or 0,
                          reverse=direction < 0)
        return copy.deepcopy(rows[0]) if rows else None

    def find(self, filt=None, proj=None):
        return _Cursor([copy.deepcopy(d) for d in self.docs
                        if _match(d, filt)])

    async def update_one(self, filt, update, upsert=False):
        for doc in self.docs:
            if _match(doc, filt):
                self._apply(doc, update)
                return _Result(1, 1)
        return _Result(0, 0)

    @staticmethod
    def _apply(doc, update):
        for k, v in (update.get("$set") or {}).items():
            parts = k.split(".")
            cur = doc
            for part in parts[:-1]:
                cur = cur.setdefault(part, {})
            cur[parts[-1]] = v
        for k in (update.get("$unset") or {}):
            doc.pop(k, None)
        for k, v in (update.get("$inc") or {}).items():
            doc[k] = (doc.get(k) or 0) + v

    async def insert_one(self, doc):
        if any(d.get("id") == doc.get("id") for d in self.docs):
            raise server.DuplicateKeyError("dup id")
        self.docs.append(copy.deepcopy(doc))
        return _Result(1, 1)

    async def delete_one(self, filt):
        for i, doc in enumerate(self.docs):
            if _match(doc, filt):
                del self.docs[i]
                return _Result(1, 1, 1)
        return _Result(0, 0, 0)

    async def delete_many(self, filt):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not _match(d, filt)]
        return _Result(0, 0, before - len(self.docs))

    async def count_documents(self, filt=None):
        return sum(1 for d in self.docs if _match(d, filt))


class FakeDB:
    def __init__(self, listings, bids=(), favorites=(), reports=()):
        self.listings = FakeColl(listings)
        self.bids = FakeColl(bids)
        self.bids_archive = FakeColl()
        self.blocks = FakeColl()
        self.conversations = FakeColl()
        self.messages = FakeColl()
        self.users = FakeColl()
        self.favorites = FakeColl(favorites)
        self.reports = FakeColl(reports)


def _auction(**over):
    doc = {
        "id": "auc1", "user_id": "seller1", "status": "active",
        "category": "cars", "listing_format": "auction",
        "country_code": "SA", "price": 1000, "currency": "ر.س",
        "title": "سيارة",
        "custom_fields": {"starting_bid": 1000, "min_increment": 100,
                          "buy_now_price": 9000},
        "auction_end_at": (NOW + timedelta(days=2)).isoformat(),
    }
    doc.update(over)
    return doc


@pytest.fixture()
def env(monkeypatch):
    sent, terminal, events = [], [], []

    async def _notify(user_id, **kw):
        sent.append({"user_id": user_id, **kw})

    async def _noop(*_a, **_k):
        return None

    async def _terminal(listing_id, status, reason):
        terminal.append((listing_id, status, reason))

    async def _event(listing_id, event, **_k):
        events.append((listing_id, event))

    monkeypatch.setattr(server, "_send_user_notification", _notify)
    monkeypatch.setattr(server, "_analytics_event", _noop)
    monkeypatch.setattr(server, "_broadcast_auction_terminal",
                        _terminal)
    monkeypatch.setattr(server, "_broadcast_auction_event", _event)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *_a, **_k: None)
    return sent, terminal, events


def _templates(sent):
    return {(n["user_id"], n.get("template")) for n in sent}


def _status(exc):
    return exc.value.status_code


# ---------------------------------------------------------------- cancel
def test_cancel_owner_before_bids_notifies_favoriters(env):
    sent, terminal, _ = env
    db = FakeDB([_auction()], favorites=[
        {"user_id": "fan1", "listing_id": "auc1"},
        {"user_id": "seller1", "listing_id": "auc1"}])
    server.db = db
    out = asyncio.run(server.auction_cancel("auc1", user=SELLER))
    assert out["status"] == "cancelled" and out["ended"] is True
    assert out["auction_state"]["status"] == "cancelled"
    assert out["auction_state"]["ended"] is True
    stored = db.listings.docs[0]
    assert stored["status"] == "cancelled"
    assert stored["ended_reason"] == "cancelled"
    assert terminal == [("auc1", "cancelled", "cancelled")]
    assert _templates(sent) == {("fan1", "auction_cancelled")}
    # Idempotent replay: same state, no second notice round.
    sent.clear()
    again = asyncio.run(server.auction_cancel(
        "auc1", user=SELLER, body={}))
    assert again["idempotent_replay"] is True
    assert sent == [] and len(terminal) == 1


def test_cancel_guards(env):
    db = FakeDB([_auction()], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "buyer1",
         "amount": 2000}])
    server.db = db
    with pytest.raises(HTTPException) as exc:  # non-owner
        asyncio.run(server.auction_cancel("auc1", user=BUYER))
    assert _status(exc) == 403
    with pytest.raises(HTTPException) as exc:  # after first bid
        asyncio.run(server.auction_cancel("auc1", user=SELLER))
    assert _status(exc) == 409
    with pytest.raises(HTTPException) as exc:  # cross-country 404
        asyncio.run(server.auction_cancel(
            "auc1", user={"id": "seller1", "country_code": "EG"}))
    assert _status(exc) == 404
    with pytest.raises(HTTPException) as exc:  # missing
        asyncio.run(server.auction_cancel("nope", user=SELLER))
    assert _status(exc) == 404
    assert db.listings.docs[0]["status"] == "active"


def test_cancel_after_end_time_lazy_ends_instead(env):
    db = FakeDB([_auction(
        auction_end_at=(NOW - timedelta(minutes=5)).isoformat())])
    server.db = db
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_cancel("auc1", user=SELLER))
    assert _status(exc) == 409
    assert db.listings.docs[0]["status"] == "ended"


# ---------------------------------------------------------------- relist
def test_relist_cancelled_mobile_empty_body_then_bid(env):
    sent, _, events = env
    db = FakeDB([_auction(status="cancelled",
                          ended_reason="cancelled")],
                favorites=[{"user_id": "fan1", "listing_id": "auc1"}])
    server.db = db
    out = asyncio.run(server.auction_relist(
        "auc1", user=SELLER, body=server.AuctionRelistIn()))
    assert out["status"] == "active" and out["ended"] is False
    assert out["listing_id"] == "auc1"
    assert out["auction_state"]["starting_bid"] == 1000
    assert out["auction_state"]["bid_count"] == 0
    stored = db.listings.docs[0]
    assert stored["status"] == "active"
    assert "ended_reason" not in stored
    end = datetime.fromisoformat(stored["auction_end_at"])
    assert timedelta(days=6) < end - NOW <= timedelta(days=7, hours=1)
    assert ("fan1", "auction_relisted") in _templates(sent)
    assert events and events[0][1]["type"] == "relisted"
    # Fresh bids land at the stored terms again.
    bid = asyncio.run(server.place_bid(
        "auc1", server.BidIn(amount_minor=110000,
                             client_bid_id="c-new"),
        user=BUYER))
    assert bid["bid"]["amount"] == 1100


def test_relist_web_terms_minor_units(env):
    db = FakeDB([_auction(status="ended", ended_reason="time")])
    server.db = db
    ends_ms = int((NOW + timedelta(days=3)).timestamp() * 1000)
    terms = {"start_price_minor": 200000,
             "min_increment_minor": 5000,
             "buy_now_price_minor": 800000, "ends_at": ends_ms}
    out = asyncio.run(server.auction_relist(
        "auc1", user=SELLER,
        body=server.AuctionRelistIn(auction=terms, **terms)))
    assert out["auction_state"]["starting_bid"] == 2000
    assert out["auction_state"]["min_increment"] == 50
    assert out["auction_state"]["buy_now_price"] == 8000
    assert out["ends_at"] == ends_ms
    stored = db.listings.docs[0]
    assert stored["price"] == 2000
    assert stored["custom_fields"]["starting_bid"] == 2000


def test_relist_reserve_unmet_archives_bids_notifies_bidders(env):
    sent, _, _ = env
    listing = _auction(status="ended", ended_reason="time")
    listing["custom_fields"]["reserve_price"] = 5000
    db = FakeDB([listing], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "buyer1",
         "amount": 2000},
        {"id": "b2", "listing_id": "auc1", "user_id": "buyer2",
         "amount": 3000}])
    server.db = db
    out = asyncio.run(server.auction_relist("auc1", user=SELLER))
    assert out["archived_bid_count"] == 2
    assert db.bids.docs == []
    assert len(db.bids_archive.docs) == 2
    assert all(d["archive_reason"] == "relist"
               for d in db.bids_archive.docs)
    assert out["auction_state"]["current_bid"] is None
    got = _templates(sent)
    assert ("buyer1", "auction_relisted") in got
    assert ("buyer2", "auction_relisted") in got
    # New round starts from the start price, not the old top.
    bid = asyncio.run(server.place_bid(
        "auc1", server.BidIn(amount=1100), user=BUYER))
    assert bid["bid_count"] == 1


def test_relist_guards(env):
    # Live auction cannot relist.
    server.db = FakeDB([_auction()])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_relist("auc1", user=SELLER))
    assert _status(exc) == 409
    # Winner-owed auction is final (no resurrecting a sale).
    server.db = FakeDB([_auction(status="ended", winner_id="buyer1")],
                       bids=[{"id": "b1", "listing_id": "auc1",
                              "user_id": "buyer1", "amount": 3000}])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_relist("auc1", user=SELLER))
    assert _status(exc) == 409
    # Legacy winner without winner_id stamped: top >= no reserve.
    server.db = FakeDB([_auction(status="ended")], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "buyer1",
         "amount": 3000}])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_relist("auc1", user=SELLER))
    assert _status(exc) == 409
    # Non-owner / cross-country.
    server.db = FakeDB([_auction(status="cancelled")])
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_relist("auc1", user=BUYER))
    assert _status(exc) == 403
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_relist(
            "auc1", user={"id": "seller1", "country_code": "EG"}))
    assert _status(exc) == 404


def test_relist_invalid_terms(env):
    server.db = FakeDB([_auction(status="cancelled")])
    past = int((NOW - timedelta(days=1)).timestamp() * 1000)
    for body in (
            server.AuctionRelistIn(ends_at=past),
            server.AuctionRelistIn(
                start_price_minor=200000, buy_now_price_minor=100000),
            server.AuctionRelistIn(
                auction={"start_price_minor": 1},
                start_price_minor=200000),
            server.AuctionRelistIn(min_increment_minor=10 ** 9),
    ):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(server.auction_relist(
                "auc1", user=SELLER, body=body))
        assert _status(exc) == 422
    assert server.db.listings.docs[0]["status"] == "cancelled"


# ---------------------------------------------------------------- report
def test_report_lands_in_queue_receipt_no_auto_hide(env):
    sent, _, _ = env
    db = FakeDB([_auction()], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "buyer2",
         "amount": 2000}])
    server.db = db
    out = asyncio.run(server.auction_report(
        "auc1", server.AuctionReportIn(reason="scam",
                                       details="يطلب تحويلًا مقدمًا"),
        user=BUYER))
    assert out["reported"] is True and out["reason"] == "scam"
    assert out["status"] == "received"
    assert len(db.reports.docs) == 1
    row = db.reports.docs[0]
    assert row["status"] == "open"
    assert row["target_type"] == "listing"
    assert row["target_id"] == "auc1"
    assert row["reported_user_id"] == "seller1"
    assert row["country_code"] == "SA"
    assert row["category"] == "fraud"
    assert row["severity"] == "high"
    assert row["context_snapshot"]["kind"] == "auction"
    assert row["context_snapshot"]["current_bid"] == 2000
    assert row["context_snapshot"]["bid_count"] == 1
    # No auto-hide / auto-ban: listing untouched, seller not told.
    assert db.listings.docs[0]["status"] == "active"
    assert _templates(sent) == {("buyer1", "report_received")}
    # Duplicate open report: idempotent, no second row/notice.
    sent.clear()
    again = asyncio.run(server.auction_report(
        "auc1", server.AuctionReportIn(reason="scam"), user=BUYER))
    assert again["duplicate"] is True
    assert len(db.reports.docs) == 1 and sent == []


def test_report_guards_and_alias(env):
    server.db = FakeDB([_auction()])
    with pytest.raises(HTTPException) as exc:  # own auction
        asyncio.run(server.auction_report(
            "auc1", server.AuctionReportIn(reason="scam"), user=SELLER))
    assert _status(exc) == 400
    with pytest.raises(HTTPException) as exc:  # bogus reason
        asyncio.run(server.auction_report(
            "auc1", server.AuctionReportIn(reason="whatever"),
            user=BUYER))
    assert _status(exc) == 422
    with pytest.raises(HTTPException) as exc:  # cross-country
        asyncio.run(server.auction_report(
            "auc1", server.AuctionReportIn(reason="scam"),
            user={"id": "buyer1", "country_code": "EG"}))
    assert _status(exc) == 404
    out = asyncio.run(server.auction_report(
        "auc1", server.AuctionReportIn(reason="fraud"), user=BUYER))
    assert out["reason"] == "scam"  # alias canonicalized


def test_report_rate_limit(env):
    recent = (NOW - timedelta(minutes=1)).isoformat()
    reports = [{"id": f"r{i}", "reporter_id": "buyer1",
                "target_type": "listing", "target_id": f"x{i}",
                "status": "open", "created_at": recent}
               for i in range(10)]
    server.db = FakeDB([_auction()], reports=reports)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.auction_report(
            "auc1", server.AuctionReportIn(reason="spam"), user=BUYER))
    assert _status(exc) == 429


# ---------------------------------------------------------------- wiring
def test_routes_registered_and_templates_exist():
    paths = {(r.path, m) for r in all_routes(server.app)
             for m in (getattr(r, "methods", None) or ())}
    for action in ("cancel", "relist", "report"):
        assert (f"/api/auctions/{{listing_id}}/{action}",
                "POST") in paths
    for template in ("auction_cancelled", "auction_relisted",
                     "report_received"):
        langs = ni.TEMPLATES[template]
        assert set(langs) == {"ar", "en", "ur", "hi", "bn", "fr"}
