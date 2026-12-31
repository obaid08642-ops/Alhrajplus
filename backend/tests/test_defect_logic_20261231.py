"""Business-logic / contract defects hunted 2026-12-31.

1. Listing-offer decide had no CAS: concurrent accept+reject both
   succeeded (last write won, both parties notified contradictory
   outcomes), accept never re-verified the listing (a sold/paused
   listing gained a fresh accepted offer — bundle and seller-offer
   accepts both re-verify), and the idempotent-replay check ignored
   action/actor (reject with the accept's key reported success).
2. Offer-create replay compared the CURRENT amount, so a retry
   after a seller/haggle counter (amount rewritten) 409ed instead
   of returning the recorded offer.
3. Lifecycle writes (republish / renew / mark-sold) updated by id
   only: a republish/renew racing mark-sold resurrected the sold
   listing to active.
4. Chat history legacy path returned the OLDEST 500 messages, not
   the latest; the ts-only cursor dropped same-timestamp messages
   between pages.
5. Auction bid replay ignored amount/kind: reusing client_bid_id
   with a different amount (or a buy-now key) silently returned
   the old bid as success.
"""
import asyncio
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("APP_ENV", "test")

from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import server  # noqa: E402

SELLER = {"id": "seller", "country_code": "SA"}
BUYER = {"id": "buyer", "country_code": "SA"}
FUTURE = "2099-01-01T00:00:00+00:00"


@pytest.fixture()
def mock_db(monkeypatch):
    db = AsyncMongoMockClient()["defect_logic"]
    monkeypatch.setattr(server, "db", db)

    async def _notify(*_a, **_k):
        return None

    monkeypatch.setattr(server, "_send_user_notification", _notify)
    return db


async def _seed_offer(db, listing_status="active", **offer_over):
    await db.listings.insert_one({
        "id": "l1", "user_id": "seller", "country_code": "SA",
        "title": "سيارة", "price": 60000, "currency": "ر.س",
        "status": listing_status, "moderation": "approved"})
    offer = {
        "id": "o1", "listing_id": "l1", "seller_id": "seller",
        "buyer_id": "buyer", "amount": 50000,
        "original_amount": 50000, "status": "pending",
        "country_code": "SA", "expires_at": FUTURE,
        "action_history": []}
    offer.update(offer_over)
    await db.listing_offers.insert_one(offer)


# ---------------------------------------------------------- 1. offers
def test_offer_decide_concurrent_accept_reject_one_wins(mock_db,
                                                        monkeypatch):
    async def slow_block(*_a, **_k):
        await asyncio.sleep(0.05)
        return False

    monkeypatch.setattr(server, "_block_between", slow_block)

    async def run():
        await _seed_offer(mock_db)
        results = await asyncio.gather(
            server.decide_listing_offer(
                "o1", server.OfferDecisionIn(action="accept"),
                user=SELLER),
            server.decide_listing_offer(
                "o1", server.OfferDecisionIn(action="reject"),
                user=SELLER),
            return_exceptions=True)
        wins = [r for r in results if isinstance(r, dict)]
        losses = [r for r in results
                  if isinstance(r, HTTPException)]
        assert len(wins) == 1 and len(losses) == 1, results
        assert losses[0].status_code == 409
        row = await mock_db.listing_offers.find_one({"id": "o1"})
        assert row["status"] == wins[0]["status"]
        await asyncio.sleep(0.05)
    asyncio.run(run())


def test_offer_accept_on_sold_listing_conflicts(mock_db):
    async def run():
        await _seed_offer(mock_db, listing_status="sold")
        with pytest.raises(HTTPException) as exc:
            await server.decide_listing_offer(
                "o1", server.OfferDecisionIn(action="accept"),
                user=SELLER)
        assert exc.value.status_code == 409
        row = await mock_db.listing_offers.find_one({"id": "o1"})
        assert row["status"] == "pending"
        # Rejecting a stale offer on a sold listing still works.
        out = await server.decide_listing_offer(
            "o1", server.OfferDecisionIn(action="reject"), user=SELLER)
        assert out["status"] == "rejected"
        await asyncio.sleep(0.05)
    asyncio.run(run())


def test_offer_decide_replay_mismatch_conflicts(mock_db):
    async def run():
        await _seed_offer(mock_db)
        out = await server.decide_listing_offer(
            "o1", server.OfferDecisionIn(
                action="accept", client_action_id="act-key-0001"),
            user=SELLER)
        assert out["status"] == "accepted"
        # Same actor + same action + same key: honest replay.
        replay = await server.decide_listing_offer(
            "o1", server.OfferDecisionIn(
                action="accept", client_action_id="act-key-0001"),
            user=SELLER)
        assert replay["idempotent_replay"] is True
        # Same key, different action: not a replay.
        with pytest.raises(HTTPException) as exc:
            await server.decide_listing_offer(
                "o1", server.OfferDecisionIn(
                    action="reject", client_action_id="act-key-0001"),
                user=SELLER)
        assert exc.value.status_code == 409
        # Same key, other party: not their replay either.
        with pytest.raises(HTTPException) as exc:
            await server.decide_listing_offer(
                "o1", server.OfferDecisionIn(
                    action="accept", client_action_id="act-key-0001"),
                user=BUYER)
        assert exc.value.status_code == 409
        await asyncio.sleep(0.05)
    asyncio.run(run())


def test_offer_create_replay_after_counter_returns_offer(mock_db):
    async def run():
        await _seed_offer(mock_db, status="countered", amount=55000,
                          counter_amount=55000, countered_by="seller",
                          client_offer_id="offer-key-001",
                          message="")
        out = await server.create_listing_offer(
            "l1", server.OfferIn(amount=50000,
                                 client_offer_id="offer-key-001"),
            user=BUYER)
        assert out["idempotent_replay"] is True
        assert out["status"] == "countered"
        assert out["amount"] == 55000
        # A genuinely different amount under the same key conflicts.
        with pytest.raises(HTTPException) as exc:
            await server.create_listing_offer(
                "l1", server.OfferIn(amount=51000,
                                     client_offer_id="offer-key-001"),
                user=BUYER)
        assert exc.value.status_code == 409
        await asyncio.sleep(0.05)
    asyncio.run(run())


# ------------------------------------------------------- 3. lifecycle
async def _seed_listing(db, **over):
    now = datetime.now(timezone.utc)
    doc = {
        "id": "l1", "user_id": "seller", "country_code": "SA",
        "title": "سيارة", "price": 60000, "currency": "ر.س",
        "category": "cars", "status": "active",
        "moderation": "approved",
        "created_at": (now - timedelta(days=3)).isoformat(),
        "last_republished_at": (now - timedelta(days=3)).isoformat(),
        "expires_at": (now + timedelta(days=2)).isoformat()}
    doc.update(over)
    await db.listings.insert_one(doc)
    return doc


def test_republish_racing_mark_sold_does_not_resurrect(mock_db,
                                                       monkeypatch):
    real = server._site_control_value

    async def slow_control(key):
        await asyncio.sleep(0.05)
        return await real(key)

    monkeypatch.setattr(server, "_site_control_value", slow_control)

    async def run():
        await _seed_listing(mock_db)
        results = await asyncio.gather(
            server.republish_listing("l1", user=SELLER),
            server.mark_sold("l1", user=SELLER),
            return_exceptions=True)
        row = await mock_db.listings.find_one({"id": "l1"})
        assert row["status"] == "sold", results
    asyncio.run(run())


def test_renew_racing_mark_sold_does_not_resurrect(mock_db,
                                                   monkeypatch):
    real = server._site_control_value

    async def slow_control(key):
        await asyncio.sleep(0.05)
        return await real(key)

    monkeypatch.setattr(server, "_site_control_value", slow_control)

    async def run():
        now = datetime.now(timezone.utc)
        await _seed_listing(
            mock_db, status="expired",
            expires_at=(now - timedelta(days=1)).isoformat())
        # mark_sold refuses expired; use pause-like race instead:
        # renew (expired->active) vs a status flip to sold that
        # lands while renew is mid-flight.
        async def flip():
            await asyncio.sleep(0.01)
            await mock_db.listings.update_one(
                {"id": "l1"}, {"$set": {"status": "sold"}})

        results = await asyncio.gather(
            server.renew_listing("l1", user=SELLER), flip(),
            return_exceptions=True)
        row = await mock_db.listings.find_one({"id": "l1"})
        assert row["status"] == "sold", results
        assert isinstance(results[0], HTTPException)
    asyncio.run(run())


# ------------------------------------------------------------ 4. chat
def test_chat_history_legacy_returns_latest_500(mock_db):
    async def run():
        base = datetime(2026, 1, 1, tzinfo=timezone.utc)
        await mock_db.messages.insert_many([{
            "id": f"m{i:04d}", "convo_id": "buyer_seller",
            "sender_id": "buyer", "receiver_id": "seller",
            "text": str(i),
            "ts": (base + timedelta(seconds=i)).isoformat()}
            for i in range(505)])
        msgs = await server.get_messages("buyer_seller", user=BUYER)
        assert len(msgs) == 500
        assert msgs[0]["id"] == "m0005"
        assert msgs[-1]["id"] == "m0504"
    asyncio.run(run())


def test_chat_cursor_same_timestamp_pages_without_hole(mock_db):
    async def run():
        ts = "2026-01-01T00:00:00+00:00"
        await mock_db.messages.insert_many([{
            "id": f"m{i}", "convo_id": "buyer_seller",
            "sender_id": "buyer", "receiver_id": "seller",
            "text": str(i), "ts": ts} for i in range(3)])
        page1 = await server.get_messages(
            "buyer_seller", before="2027-01-01T00:00:00+00:00",
            limit=2, user=BUYER)
        assert [m["id"] for m in page1["messages"]] == ["m1", "m2"]
        assert page1["has_more"] is True
        page2 = await server.get_messages(
            "buyer_seller", before=page1["next_before"], limit=2,
            user=BUYER)
        assert [m["id"] for m in page2["messages"]] == ["m0"]
        assert page2["has_more"] is False
    asyncio.run(run())


# --------------------------------------------------------- 5. auction
def test_bid_replay_amount_or_kind_mismatch_conflicts(mock_db):
    async def run():
        now = datetime.now(timezone.utc)
        await mock_db.listings.insert_one({
            "id": "auc1", "user_id": "seller", "status": "active",
            "category": "cars", "listing_format": "auction",
            "country_code": "SA", "price": 1000, "currency": "ر.س",
            "title": "سيارة", "moderation": "approved",
            "custom_fields": {"starting_bid": 1000,
                              "min_increment": 100,
                              "buy_now_price": 9000},
            "auction_end_at": (now + timedelta(days=2)).isoformat()})
        await mock_db.bids.insert_one({
            "id": "b1", "listing_id": "auc1", "user_id": "buyer",
            "amount": 2000, "client_bid_id": "bid-key-001",
            "ts": now.isoformat()})
        # Same key + same amount: honest replay.
        out = await server.place_bid(
            "auc1", server.BidIn(amount=2000,
                                 client_bid_id="bid-key-001"),
            user=BUYER)
        assert out["idempotent_replay"] is True
        # Same key, different amount: conflict, never silent success.
        with pytest.raises(HTTPException) as exc:
            await server.place_bid(
                "auc1", server.BidIn(amount=3000,
                                     client_bid_id="bid-key-001"),
                user=BUYER)
        assert exc.value.status_code == 409
        # A buy-now key replayed as a normal bid: conflict.
        await mock_db.bids.insert_one({
            "id": "b2", "listing_id": "auc1", "user_id": "buyer",
            "amount": 9000, "kind": "buy_now",
            "client_bid_id": "bid-key-002", "ts": now.isoformat()})
        with pytest.raises(HTTPException) as exc:
            await server.place_bid(
                "auc1", server.BidIn(amount=9000,
                                     client_bid_id="bid-key-002"),
                user=BUYER)
        assert exc.value.status_code == 409
        await asyncio.sleep(0.05)
    asyncio.run(run())
