"""U-007: buy-now + auction notifications for BOTH parties.

Buy-now is accepting the announced price only: close/reserve the
auction and open the buyer<->seller conversation — no payment,
wallet, escrow, guarantee or shipping through the platform.
Covers: amount_minor+client_bid_id contract (web/mobile), bid
notices (seller + outbid), buy-now notices (winner/seller/every
loser), natural close (win / reserve-unmet / no bids), chat-hub WS
to the other party, idempotent replays, blocked pair.
"""
import asyncio
import copy
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import notification_engine as ne
import notification_i18n as ni
import server

NOW = datetime.now(timezone.utc)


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
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$exists" and (key in doc) != bool(arg):
                    return False
                elif op == "$lt" and not (val is not None and val < arg):
                    return False
                elif op == "$lte" and not (val is not None and val <= arg):
                    return False
                elif op == "$gt" and not (val is not None and val > arg):
                    return False
                elif op == "$in" and val not in arg:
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
    def __init__(self, matched=0, modified=0):
        self.matched_count = matched
        self.modified_count = modified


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
        if upsert:
            doc = {}
            for k, v in (filt or {}).items():
                if not k.startswith("$") and not isinstance(v, dict):
                    doc[k] = v
            self._apply(doc, update)
            self.docs.append(doc)
            return _Result(0, 1)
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
        for k, cond in (update.get("$pull") or {}).items():
            drop = (cond.get("$in") if isinstance(cond, dict)
                    else [cond]) or []
            doc[k] = [x for x in (doc.get(k) or []) if x not in drop]

    async def insert_one(self, doc):
        if any(d.get("id") == doc.get("id") for d in self.docs):
            raise server.DuplicateKeyError("dup id")
        self.docs.append(copy.deepcopy(doc))
        return _Result(1, 1)

    async def delete_one(self, filt):
        for i, doc in enumerate(self.docs):
            if _match(doc, filt):
                del self.docs[i]
                return _Result(1, 1)
        return _Result(0, 0)

    async def count_documents(self, filt=None):
        return sum(1 for d in self.docs if _match(d, filt))


class FakeDB:
    def __init__(self, listings, bids=(), blocks=()):
        self.listings = FakeColl(listings)
        self.bids = FakeColl(bids)
        self.blocks = FakeColl(blocks)
        self.conversations = FakeColl()
        self.messages = FakeColl()
        self.users = FakeColl()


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
    sent, ws = [], []

    async def _notify(user_id, **kw):
        sent.append({"user_id": user_id, **kw})

    async def _noop(*_a, **_k):
        return None

    class _Hub:
        async def send_to_user(self, uid, event):
            ws.append((uid, event))
            return 1

    monkeypatch.setattr(server, "_send_user_notification", _notify)
    monkeypatch.setattr(server, "_analytics_event", _noop)
    monkeypatch.setattr(server, "_broadcast_auction_event", _noop)
    monkeypatch.setattr(server, "_chat_hub", _Hub(), raising=False)
    return sent, ws


def _templates(sent):
    return {(n["user_id"], n.get("template")) for n in sent}


# ------------------------------------------------------------- bid path
def test_bid_amount_minor_notifies_seller_and_outbid(env):
    sent, ws = env
    db = FakeDB([_auction()], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "prev",
         "amount": 2000}])
    server.db = db

    async def run():
        out = await server.place_bid(
            "auc1",
            server.BidIn(amount_minor=250000, client_bid_id="c-1"),
            user={"id": "bidder1", "country_code": "SA"})
        await asyncio.sleep(0.05)  # bid notices are a background task
        return out

    out = asyncio.run(run())
    assert out["bid"]["amount"] == 2500  # 250000 minor / 100 (SA)
    assert out["bid"]["amount_minor"] == 250000
    assert out["auction_state"]["current_bid"] == 2500
    assert out["auction_state"]["buy_now_price_minor"] == 900000
    assert ("seller1", "auction_new_bid") in _templates(sent)
    assert ("prev", "auction_outbid") in _templates(sent)
    assert {u for u, e in ws if e["type"] == "auction_bid"} == {"seller1"}
    assert {u for u, e in ws if e["type"] == "auction_outbid"} == {"prev"}
    # Idempotent replay: same client_bid_id, no second bid/notice.
    sent.clear()
    again = asyncio.run(server.place_bid(
        "auc1", server.BidIn(amount_minor=250000, client_bid_id="c-1"),
        user={"id": "bidder1", "country_code": "SA"}))
    assert again["idempotent_replay"] is True
    assert len(db.bids.docs) == 2 and sent == []


def test_bid_minor_exponent_kw_and_mismatch_rejected(env):
    kw = _auction(country_code="KW", currency="د.ك")
    db = FakeDB([kw])
    server.db = db
    out = asyncio.run(server.place_bid(
        "auc1", server.BidIn(amount_minor=1500000),
        user={"id": "bidder1", "country_code": "KW"}))
    assert out["bid"]["amount"] == 1500  # KWD minor = x1000
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.place_bid(
            "auc1", server.BidIn(amount=2000, amount_minor=999),
            user={"id": "bidder2", "country_code": "KW"}))
    assert exc.value.status_code == 400
    with pytest.raises(HTTPException):
        asyncio.run(server.place_bid(
            "auc1", server.BidIn(),
            user={"id": "bidder2", "country_code": "KW"}))


# ---------------------------------------------------------- buy-now path
def test_buy_now_notifies_all_parties_and_opens_conversation(env):
    sent, ws = env
    db = FakeDB([_auction()], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "loser1",
         "amount": 2000},
        {"id": "b2", "listing_id": "auc1", "user_id": "loser2",
         "amount": 3000},
        {"id": "b3", "listing_id": "auc1", "user_id": "loser1",
         "amount": 2500}])
    server.db = db
    out = asyncio.run(server.auction_buy_now(
        "auc1", body=server.BuyNowIn(client_bid_id="bn-1"),
        user={"id": "buyer1", "country_code": "SA"}))
    assert out["status"] == "ended" and out["ended_reason"] == "buy_now"
    assert out["conversation_opened"] is True
    assert out["conversation_id"] == "buyer1_seller1"
    got = _templates(sent)
    assert ("buyer1", "auction_buy_now_winner") in got
    assert ("seller1", "auction_buy_now_seller") in got
    assert ("loser1", "auction_buy_now_loser") in got
    assert ("loser2", "auction_buy_now_loser") in got
    # Winner/seller notices deep-link into the opened conversation.
    winner = [n for n in sent if n["user_id"] == "buyer1"][0]
    assert "convo=buyer1_seller1" in winner["url"]
    # Conversation + first message state the no-payment law.
    assert len(db.conversations.docs) == 1
    assert db.conversations.docs[0]["participants"] == [
        "buyer1", "seller1"]
    assert len(db.messages.docs) == 1
    text = db.messages.docs[0]["text"]
    assert "لا تستلم أو تضمن" in text and "9,000" in text
    assert db.messages.docs[0]["sender_id"] == "buyer1"
    # Chat-hub WS reaches both parties + losers live.
    assert {u for u, e in ws if e["type"] == "auction_won"} == {"buyer1"}
    assert {u for u, e in ws if e["type"] == "auction_ended"} == {
        "seller1", "loser1", "loser2"}
    # Replay: same outcome, no duplicate message/bid.
    again = asyncio.run(server.auction_buy_now(
        "auc1", body=server.BuyNowIn(client_bid_id="bn-1"),
        user={"id": "buyer1", "country_code": "SA"}))
    assert again["idempotent_replay"] is True
    assert again["conversation_id"] == "buyer1_seller1"
    assert len(db.messages.docs) == 1 and len(db.bids.docs) == 4


def test_buy_now_blocked_pair_closes_without_conversation(env):
    sent, _ws = env
    db = FakeDB([_auction()], blocks=[
        {"blocker_id": "seller1", "blocked_id": "buyer1"}])
    server.db = db
    out = asyncio.run(server.auction_buy_now(
        "auc1", user={"id": "buyer1", "country_code": "SA"}))
    assert out["status"] == "ended"
    assert out["conversation_id"] is None
    assert out["conversation_opened"] is False
    assert db.messages.docs == []
    assert ("seller1", "auction_buy_now_seller") in _templates(sent)


# --------------------------------------------------------- natural close
def _ended_auction(**over):
    return _auction(
        auction_end_at=(NOW - timedelta(minutes=5)).isoformat(), **over)


def test_natural_close_win_notifies_both_parties_and_losers(env):
    sent, ws = env
    listing = _ended_auction()
    db = FakeDB([listing], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "loser1",
         "amount": 2000},
        {"id": "b2", "listing_id": "auc1", "user_id": "winner1",
         "amount": 3000}])
    server.db = db
    assert asyncio.run(server._maybe_lazy_end_auction(listing)) is True
    stored = db.listings.docs[0]
    assert stored["status"] == "ended"
    assert stored["winner_id"] == "winner1"
    assert stored["ended_reason"] == "time"
    got = _templates(sent)
    assert ("winner1", "auction_won") in got
    assert ("seller1", "auction_ended_seller") in got
    assert ("loser1", "auction_lost") in got
    assert len(db.messages.docs) == 1
    assert "فزت بمزاد" in db.messages.docs[0]["text"]
    assert {u for u, e in ws if e["type"] == "auction_won"} == {"winner1"}
    # Second touch: already ended, no duplicate notices.
    sent.clear()
    assert asyncio.run(
        server._maybe_lazy_end_auction(dict(stored))) is False
    assert sent == []


def test_natural_close_reserve_unmet_no_winner(env):
    sent, _ws = env
    listing = _ended_auction(custom_fields={
        "starting_bid": 1000, "min_increment": 100,
        "reserve_price": 5000, "buy_now_price": 9000})
    db = FakeDB([listing], bids=[
        {"id": "b1", "listing_id": "auc1", "user_id": "bidder1",
         "amount": 3000}])
    server.db = db
    assert asyncio.run(server._maybe_lazy_end_auction(listing)) is True
    assert "winner_id" not in db.listings.docs[0]
    got = _templates(sent)
    assert ("seller1", "auction_ended_no_sale") in got
    assert ("bidder1", "auction_lost") in got
    assert db.messages.docs == [] and db.conversations.docs == []


def test_natural_close_no_bids_seller_only(env):
    sent, _ws = env
    listing = _ended_auction()
    db = FakeDB([listing])
    server.db = db
    assert asyncio.run(server._maybe_lazy_end_auction(listing)) is True
    assert _templates(sent) == {("seller1", "auction_ended_no_sale")}


# ------------------------------------------------------------- contract
def test_auction_templates_lanes_and_mute_exemption():
    for tpl in ("auction_new_bid", "auction_buy_now_winner",
                "auction_ended_seller", "auction_ended_no_sale",
                "auction_lost", "auction_won", "auction_outbid",
                "auction_buy_now_seller", "auction_buy_now_loser"):
        assert set(ni.TEMPLATES[tpl]) == set(ni.LANGUAGES), tpl
        title, body = ni.render(tpl, "ar", title="x", amount="1",
                                currency="ر.س")
        assert title and body and "{amount}" not in body
    for ntype in ("auction_bid", "auction_outbid", "auction_won",
                  "auction_ended", "auction_buy_now"):
        assert ntype in ne.CRITICAL_TYPES, ntype
    for ntype in ("auction_won", "auction_ended", "auction_buy_now"):
        assert ntype in server._MUTE_EXEMPT_TYPES, ntype


def test_public_bid_projection_kind_and_no_identity():
    out = server._public_bid({"id": "b1", "user_id": "secret",
                              "amount": 9000, "amount_minor": 900000,
                              "kind": "buy_now", "ts": "2026-12-30"})
    assert out["kind"] == "buy_now" and out["is_buy_now"] is True
    assert out["created_at"] == "2026-12-30"
    assert "user_id" not in out and "id" not in out
