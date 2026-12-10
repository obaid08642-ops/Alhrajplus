"""Phase 4 slices 4D-3/4D-4: card facts line + auction public state.

Card facts are server-computed (dialect + language) from a closed
custom_fields set; the slim projection fetches only those keys and
_attach_card_facts prunes them back out. Reserve price is secret:
only has_reserve/reserve_met booleans leave the server.
"""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import taxonomy as tx
import server


def test_card_facts_car_sa_and_en():
    listing = {"category": "cars", "country_code": "SA",
               "custom_fields": {"year": 2020, "kilometers": 120000,
                                 "transmission": "automatic",
                                 "fuel_type": "petrol"}}
    assert tx.card_facts(listing) == ["2020", "120 ألف كم", "أوتوماتيك", "بنزين"]
    assert tx.card_facts(listing, "en") == ["2020", "120k km", "Automatic", "Petrol"]


def test_card_facts_egypt_dialect_and_legacy_values():
    phone = {"category": "phones", "country_code": "EG",
             "custom_fields": {"storage": "128gb", "condition": "new_sealed"}}
    facts = tx.card_facts(phone)
    assert facts[0] == "128GB"
    assert "متبرشم" in facts[1]  # Egypt dialect, not Gulf بكرتونه
    car = {"category": "cars", "country_code": "EG",
           "custom_fields": {"year": 2019, "kilometers": 850,
                             "transmission": "يدوي"}}
    assert tx.card_facts(car) == ["2019", "850 كم", "يدوي"]


def test_card_facts_realestate_job_and_empty():
    flat = {"category": "realestate", "country_code": "EG",
            "custom_fields": {"rooms": 3, "bathrooms": 2, "area_m2": 120,
                              "furnished": "furnished"}}
    assert tx.card_facts(flat) == ["3 غرف", "2 حمام", "120 م²", "مفروش"]
    job = {"category": "jobs", "country_code": "SA",
           "custom_fields": {"employment_type": "full_time",
                             "experience": "3_5", "workplace_type": "remote"}}
    assert tx.card_facts(job) == ["دوام كامل", "3-5 سنوات", "عن بُعد"]
    assert tx.card_facts({"category": "cars", "custom_fields": {}}) == []
    assert tx.card_facts({"category": "nope", "custom_fields": {}}) == []


def test_every_main_category_has_fact_keys():
    for key in tx.CATEGORY_KEYS:
        assert tx.CARD_FACT_KEYS.get(key), key
        assert len(tx.CARD_FACT_KEYS[key]) <= 4
    # Projection fetches exactly the closed union + client keep-set.
    proj_cf = {k.split(".", 1)[1] for k in server.CARD_PROJECTION
               if k.startswith("custom_fields.")}
    assert set(tx.CARD_FACT_FIELD_KEYS) <= proj_cf
    assert "reserve_price" not in proj_cf


def test_attach_card_facts_prunes_source_keys():
    item = {"category": "cars", "country_code": "SA", "images": ["a.jpg"],
            "custom_fields": {"year": 2020, "kilometers": 5000,
                              "transmission": "manual", "post_type": "offer",
                              "price_mode": "fixed", "reserve_price": 1}}
    server._attach_card_facts([item], "ar")
    assert item["card_facts"][:2] == ["2020", "5 ألف كم"]
    assert item["custom_fields"] == {"post_type": "offer", "price_mode": "fixed"}
    assert item["image_count"] == 1


def _auction(**over):
    end = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    item = {"id": "auc1", "category": "cars", "listing_format": "auction",
            "status": "active", "price": 1000, "currency": "ر.س",
            "country_code": "SA", "user_id": "seller1",
            "auction_end_at": end,
            "custom_fields": {"starting_bid": 1000, "min_increment": 100,
                              "reserve_price": 5000, "buy_now_price": 9000}}
    item.update(over)
    return item


def test_auction_state_reserve_secret_and_met():
    item = _auction()
    state = server._auction_public_state(item, {"amount": 3000}, 4)
    assert state["has_reserve"] is True and state["reserve_met"] is False
    assert state["current_bid"] == 3000 and state["bid_count"] == 4
    assert state["buy_now_price"] == 9000 and state["ended"] is False
    assert "reserve_price" not in state
    state2 = server._auction_public_state(item, {"amount": 5000}, 5)
    assert state2["reserve_met"] is True
    server._strip_auction_secrets(item)
    assert "reserve_price" not in item["custom_fields"]
    # Non-auctions get no state.
    assert server._auction_public_state({"category": "cars"}) is None
    # Legacy auctions-category listings count too.
    legacy = _auction(category="auctions", listing_format=None)
    assert server._auction_public_state(legacy, None, 0)["current_bid"] is None


class _Cursor:
    def __init__(self, docs):
        self.docs = docs

    def sort(self, *a):
        return self

    async def to_list(self, length=None):
        return self.docs


class _Coll:
    def __init__(self, docs=()):
        self.docs = list(docs)

    async def find_one(self, query, proj=None, sort=None):
        # Public-filter queries nest the id under $and/$or; match on the
        # id/listing_id found anywhere in the clause tree.
        wanted = []

        def walk(node):
            if isinstance(node, dict):
                for k, v in node.items():
                    if k in ("id", "listing_id") and isinstance(v, str):
                        wanted.append((k, v))
                    else:
                        walk(v)
            elif isinstance(node, list):
                for v in node:
                    walk(v)
        walk(query)
        for d in self.docs:
            if all(d.get(k) == v for k, v in wanted):
                return dict(d)
        return None

    def find(self, query, proj=None):
        return _Cursor([dict(d) for d in self.docs])

    async def count_documents(self, query):
        return sum(1 for d in self.docs
                   if all(d.get(k) == v for k, v in query.items()))

    async def insert_one(self, doc):
        self.docs.append(dict(doc))

    async def delete_one(self, query):
        self.docs = [d for d in self.docs
                     if not all(d.get(k) == v for k, v in query.items())]

    async def update_one(self, query, update):
        # Phase 7 closure: claim filters use $and/$or + operators.
        def match(doc, filt):
            for k, cond in (filt or {}).items():
                if k == "$and":
                    if not all(match(doc, c) for c in cond):
                        return False
                elif k == "$or":
                    if not any(match(doc, c) for c in cond):
                        return False
                elif isinstance(cond, dict) and any(
                        x.startswith("$") for x in cond):
                    val = doc.get(k)
                    for op, arg in cond.items():
                        if op == "$exists" and (k in doc) != bool(arg):
                            return False
                        elif op == "$lt" and not (val is not None and val < arg):
                            return False
                        elif op == "$lte" and not (val is not None and val <= arg):
                            return False
                        elif op == "$gt" and not (val is not None and val > arg):
                            return False
                elif cond is None:
                    if doc.get(k) is not None:
                        return False
                elif doc.get(k) != cond:
                    return False
            return True

        class R:
            matched_count = 0
            modified_count = 0
        for d in self.docs:
            if match(d, query):
                d.update(update.get("$set") or {})
                for k in (update.get("$unset") or {}):
                    d.pop(k, None)
                R.matched_count = 1
                R.modified_count = 1
        return R()


class _DB:
    def __init__(self, listing, bids=()):
        self.listings = _Coll([listing])
        self.bids = _Coll(bids)


def _buy_now(monkeypatch, listing, bids=(), user_id="buyer1"):
    fake = _DB(listing, bids)
    monkeypatch.setattr(server, "db", fake)
    user = {"id": user_id, "country_code": "SA"}
    return fake, asyncio.run(server.auction_buy_now("auc1", None, user))


def test_buy_now_ends_auction_and_records_bid(monkeypatch):
    fake, result = _buy_now(monkeypatch, _auction(),
                            bids=[{"id": "b1", "listing_id": "auc1",
                                   "user_id": "other", "amount": 3000}])
    assert result["success"] is True and result["status"] == "ended"
    assert result["bid"]["amount"] == 9000
    assert result["bid"]["kind"] == "buy_now"
    stored = fake.listings.docs[0]
    assert stored["status"] == "ended"
    assert stored["ended_reason"] == "buy_now"
    assert stored["winner_id"] == "buyer1"


def test_buy_now_rejects_owner_missing_and_outbid(monkeypatch):
    with pytest.raises(HTTPException) as e:
        _buy_now(monkeypatch, _auction(), user_id="seller1")
    assert e.value.status_code == 400
    no_bn = _auction()
    no_bn["custom_fields"] = {"starting_bid": 1000}
    with pytest.raises(HTTPException) as e:
        _buy_now(monkeypatch, no_bn)
    assert e.value.status_code == 400
    with pytest.raises(HTTPException) as e:
        _buy_now(monkeypatch, _auction(),
                 bids=[{"id": "b1", "listing_id": "auc1",
                        "user_id": "other", "amount": 9500}])
    assert e.value.status_code == 409
    ended = _auction(status="ended")
    with pytest.raises(HTTPException) as e:
        _buy_now(monkeypatch, ended)
    assert e.value.status_code == 409
