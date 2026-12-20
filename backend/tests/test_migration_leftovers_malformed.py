"""Malformed stored rows must fail closed in migration_leftovers.

Proven on main before the fix: gen_code crashed on a non-string stored
name (int/bytes/inf); a loser/rating without an id crashed with KeyError
or updated with filter {"id": None} (matching an id-less document); an
unhashable seller_id crashed the cache; seller_id=None matched an
id-less user and stamped that stranger's country; a malformed
country_code (list) was stamped verbatim; and when all 10 regenerated
referral candidates collided, the colliding code was written anyway.
"""
import asyncio
import os
import sys
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import migration_leftovers as ml  # noqa: E402


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *args):
        return self

    async def to_list(self, length=None):
        return self.rows[:length]


class _Coll:
    def __init__(self, db, name):
        self.db = db
        self.name = name

    def aggregate(self, pipeline):
        return _Cursor(self.db.dupes)

    def find(self, query, proj=None):
        return _Cursor(self.db.holders if self.name == "users"
                       else self.db.ratings_rows)

    async def find_one(self, query, proj=None):
        self.db.find_one_calls.append((self.name, query))
        if self.name == "users" and "referral_code" in query:
            return {"_id": 1} if self.db.codes_collide else None
        if self.name == "users":
            return self.db.seller
        return None

    async def update_one(self, query, update):
        self.db.updates.append((self.name, query, update))


class _DB:
    def __init__(self, dupes=(), holders=(), ratings_rows=(), seller=None,
                 codes_collide=False):
        self.dupes = list(dupes)
        self.holders = list(holders)
        self.ratings_rows = list(ratings_rows)
        self.seller = seller or {}
        self.codes_collide = codes_collide
        self.updates = []
        self.find_one_calls = []

    @property
    def users(self):
        return _Coll(self, "users")

    @property
    def ratings(self):
        return _Coll(self, "ratings")


def _run(db, apply=True):
    motor = types.ModuleType("motor")
    motor_asyncio = types.ModuleType("motor.motor_asyncio")
    motor_asyncio.AsyncIOMotorClient = lambda url: {"testdb": db}
    sys.modules["motor"] = motor
    sys.modules["motor.motor_asyncio"] = motor_asyncio
    os.environ["MONGO_URL"] = "mongodb://test"
    os.environ["DB_NAME"] = "testdb"
    return asyncio.run(ml.main(apply))


def test_gen_code_malformed_names_fall_back():
    for bad in (123, 10 ** 400, b"Ahmed", float("inf"), ["A"], {"x": 1},
                None, ""):
        code = ml.gen_code(bad)
        assert code.startswith("USER") and len(code) == 14
    assert ml.gen_code("Ahmed!").startswith("AHME")
    assert ml.gen_code("a b").startswith("AB")


def test_loser_without_id_and_colliding_code_never_written():
    db = _DB(dupes=[{"_id": "DUP1", "n": 3}],
             holders=[{"id": "keep", "name": "Keep"},
                      {"id": None, "name": "Loser"},
                      {"name": 123}])
    assert _run(db) == 0
    assert db.updates == []
    db = _DB(dupes=[{"_id": "DUP1", "n": 2}],
             holders=[{"id": "keep", "name": "Keep"},
                      {"id": "loser", "name": "Loser"}],
             codes_collide=True)
    assert _run(db) == 0
    assert db.updates == []  # colliding candidate is not written


def test_valid_regeneration_unchanged():
    db = _DB(dupes=[{"_id": "DUP1", "n": 2}],
             holders=[{"id": "keep", "name": "Keep"},
                      {"id": "loser", "name": "Loser"}])
    assert _run(db) == 0
    assert len(db.updates) == 1
    coll, query, update = db.updates[0]
    assert coll == "users" and query == {"id": "loser"}
    assert update["$set"]["referral_code"].startswith("LOSE")


def test_ratings_malformed_rows_skipped_valid_stamped():
    db = _DB(ratings_rows=[{"id": "r1", "seller_id": ["x"]},
                           {"seller_id": "s1"},
                           {"id": "r3", "seller_id": None},
                           {"id": "r4", "seller_id": "s1"}],
             seller={"country_code": "EG"})
    assert _run(db) == 0
    assert db.updates == [("ratings", {"id": "r4"},
                           {"$set": {"country_code": "EG"}})]
    # seller_id=None never reaches a lookup that could match id-less users.
    assert ("users", {"id": None}) not in db.find_one_calls


def test_malformed_country_code_not_stamped():
    for bad in (["EG"], 123, "EGY", "", None, "E1"):
        db = _DB(ratings_rows=[{"id": "r1", "seller_id": "s1"}],
                 seller={"country_code": bad})
        assert _run(db) == 0
        assert db.updates == []
    db = _DB(ratings_rows=[{"id": "r1", "seller_id": "s1"}],
             seller={"country_code": "eg"})
    assert _run(db) == 0
    assert db.updates[0][2] == {"$set": {"country_code": "EG"}}
