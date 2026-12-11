"""Locations-admin hardening slice.

Locks: GeoNames canonical country-prefixed slugs + country-scoped
import (never overwrite foreign/admin-edited/merged), hierarchy
validation (level vs parent level + country scheme, active non-merged
parent, needs_parent on adm2+ roots), insert-only create with suffix
retry + seed-only parent materialization, request validation bounds,
reparent former-parent/grandparent + merged-resurrect/deactivate
guards + repeat-delete, empty-PATCH no-op, audit meta, import row cap.
"""
import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import locations
import locations_core as core


# --------------------------------------------------------------------------
# Fake DB (insert_one raises a DuplicateKeyError-named exception)
# --------------------------------------------------------------------------
class DuplicateKeyError(Exception):
    code = 11000


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def __aiter__(self):
        self._it = iter(self.rows)
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


class _Coll:
    def __init__(self):
        self.docs = {}

    def find(self, query=None, projection=None):
        rows = [dict(d) for d in self.docs.values()
                if not query or all(d.get(k) == v for k, v in query.items())]
        return _Cursor(rows)

    async def find_one(self, query, projection=None):
        doc = self.docs.get(query.get("_id"))
        return dict(doc) if doc else None

    async def insert_one(self, doc):
        if doc["_id"] in self.docs:
            raise DuplicateKeyError(doc["_id"])
        self.docs[doc["_id"]] = dict(doc)

        class R:
            inserted_id = doc["_id"]
        return R()

    async def update_one(self, query, update, upsert=False):
        doc = self.docs.get(query["_id"])
        if doc is None:
            if not upsert:
                class R:
                    matched_count = 0
                return R()
            doc = self.docs[query["_id"]] = {"_id": query["_id"]}
        doc.update(update.get("$set") or {})

        class R:
            matched_count = 1
        return R()

    async def replace_one(self, query, doc, upsert=False):
        self.docs[query["_id"]] = dict(doc)

        class R:
            matched_count = 1
        return R()

    async def bulk_write(self, ops, ordered=True):
        for op in ops:
            self.docs[op._filter["_id"]] = dict(op._doc)

        class R:
            matched_count = len(ops)
        return R()

    async def create_index(self, *args, **kwargs):
        return "idx"


class _FakeDB:
    def __init__(self):
        self.locations = _Coll()


@pytest.fixture()
def client():
    core.invalidate_index_cache()
    locations._cache_clear()
    db = _FakeDB()
    audit = []

    async def fake_admin():
        return {"id": "admin-1", "role": "admin"}

    async def fake_log(admin_id, action, target_id, meta):
        audit.append((admin_id, action, target_id, meta))

    app = FastAPI()
    app.include_router(locations.build_router(
        db, require_admin=fake_admin, admin_log=fake_log))
    return TestClient(app), db, audit


def _create(tc, **body):
    resp = tc.post("/api/locations/admin/nodes", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


def _geonames_row(gid, name, cc, fclass, fcode, a1="", a2="", a3="",
                  pop=0, lat=30.0, lng=31.0):
    cols = [str(gid), name, name, "", str(lat), str(lng), fclass, fcode,
            cc, "", a1, a2, a3, "", str(pop), "", "", "Africa/Cairo",
            "2026-01-01"]
    return "\t".join(cols)


# --------------------------------------------------------------------------
# (1) GeoNames slugs + country-scoped import
# --------------------------------------------------------------------------
def test_geonames_slugs_country_prefixed_canonical():
    eg = locations.parse_geonames_file("\n".join([
        _geonames_row(100, "Cairo Gov", "EG", "A", "ADM1", a1="01"),
        _geonames_row(101, "Cairo City", "EG", "A", "ADM2", a1="01", a2="02"),
        _geonames_row(102, "Orphan Village", "EG", "P", "PPL"),
    ]), "EG")
    sa = locations.parse_geonames_file(
        _geonames_row(200, "Riyadh Region", "SA", "A", "ADM1", a1="01"), "SA")
    locations.link_parents(eg)
    nodes = {n["_id"]: n for n in core.convert_legacy_records(eg + sa)}
    # Same bare admin code "01" in both countries: no slug collision,
    # no bare "01" slug, canonical <cc>-g<geonameid> everywhere.
    assert set(nodes) == {"eg-g100", "eg-g101", "eg-g102", "sa-g200"}
    assert nodes["eg-g101"]["parent_id"] == "eg-g100"
    assert nodes["eg-g100"]["source"] == "geonames"
    assert "needs_parent" not in nodes["eg-g100"]
    # Orphan below adm1 is flagged, not posing as a root.
    assert nodes["eg-g102"]["parent_id"] is None
    assert nodes["eg-g102"]["needs_parent"] is True


def test_import_never_overwrites_foreign_admin_or_merged():
    db = _FakeDB()
    db.locations.docs = {
        "x-foreign": {"_id": "x-foreign", "country": "EG",
                      "name_ar": "مصري", "active": True},
        "x-admin": {"_id": "x-admin", "country": "SA",
                    "name_ar": "معدّل", "admin_edited": True},
        "x-merged": {"_id": "x-merged", "country": "SA", "active": False,
                     "merged_into": "x-keeper", "name_ar": "مدمج"},
        "x-plain": {"_id": "x-plain", "country": "SA", "name_ar": "قديم"},
    }
    incoming = [
        {"_id": "x-foreign", "country": "SA", "name_ar": "غازي"},
        {"_id": "x-admin", "country": "SA", "name_ar": "جديد"},
        {"_id": "x-merged", "country": "SA", "name_ar": "جديد",
         "active": True},
        {"_id": "x-plain", "country": "SA", "name_ar": "محدّث"},
        {"_id": "x-new-merged", "country": "SA", "active": False,
         "merged_into": "x-keeper"},
        {"_id": "x-plain", "country": "SA", "name_ar": "مكرر"},
    ]
    counts = asyncio.run(core.import_nodes(db, incoming))
    assert counts["skipped_foreign"] == 1
    assert counts["skipped_admin_edited"] == 1
    assert counts["skipped_merged"] == 1
    assert counts["skipped_duplicate"] == 1
    assert counts["updated"] == 1 and counts["inserted"] == 1
    docs = db.locations.docs
    assert docs["x-foreign"]["country"] == "EG"
    assert docs["x-foreign"]["name_ar"] == "مصري"
    assert docs["x-admin"]["name_ar"] == "معدّل"
    assert docs["x-merged"]["active"] is False
    assert docs["x-merged"]["merged_into"] == "x-keeper"
    assert docs["x-plain"]["name_ar"] == "محدّث"
    # A merged loser arriving into an empty slot IS inserted (redirect).
    assert docs["x-new-merged"]["merged_into"] == "x-keeper"


# --------------------------------------------------------------------------
# (2) Hierarchy validation + needs_parent
# --------------------------------------------------------------------------
def test_hierarchy_level_scheme_and_parent_rules(client):
    tc, db, _ = client
    # "city" is only in the EG scheme.
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "SA", "level": "city", "name_ar": "قرية",
        "name_en": "Village"}).status_code == 422
    gov = _create(tc, country="BH", level="adm1", name_ar="محافظة أ",
                  name_en="Gov A")
    assert gov["needs_parent"] is False
    # adm3 directly under adm1 skips a level.
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm3", "parent_id": gov["id"],
        "name_ar": "حي", "name_en": "District"}).status_code == 422
    # adm1 cannot have a parent.
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm1", "parent_id": gov["id"],
        "name_ar": "محافظة ب", "name_en": "Gov B"}).status_code == 422
    # adm2 root is allowed but flagged needs_parent...
    city = _create(tc, country="BH", level="adm2", name_ar="مدينة يتيمة",
                   name_en="Orphan City")
    assert city["needs_parent"] is True
    assert db.locations.docs[city["id"]]["needs_parent"] is True
    # ...reparenting under an adm1 clears it, back to root re-sets it.
    moved = tc.patch(f"/api/locations/admin/nodes/{city['id']}",
                     json={"parent_id": gov["id"]})
    assert moved.status_code == 200, moved.text
    assert db.locations.docs[city["id"]]["needs_parent"] is False
    tc.patch(f"/api/locations/admin/nodes/{city['id']}",
             json={"parent_id": None})
    assert db.locations.docs[city["id"]]["needs_parent"] is True


def test_parent_must_be_active_and_not_merged(client):
    tc, db, _ = client
    gov = _create(tc, country="BH", level="adm1", name_ar="محافظة خاملة",
                  name_en="Idle Gov")
    assert tc.delete(f"/api/locations/admin/nodes/{gov['id']}").status_code == 200
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "parent_id": gov["id"],
        "name_ar": "مدينة", "name_en": "City"}).status_code == 422

    gov2 = _create(tc, country="BH", level="adm1", name_ar="محافظة مدمجة",
                   name_en="Merged Gov")
    db.locations.docs[gov2["id"]].update(
        {"active": False, "merged_into": gov["id"]})
    core.invalidate_index_cache()
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "parent_id": gov2["id"],
        "name_ar": "مدينة", "name_en": "City"}).status_code == 422
    # Same guard on PATCH reparent.
    city = _create(tc, country="BH", level="adm2", name_ar="مدينة حرة",
                   name_en="Free City")
    assert tc.patch(f"/api/locations/admin/nodes/{city['id']}",
                    json={"parent_id": gov2["id"]}).status_code == 422
    assert tc.patch(f"/api/locations/admin/nodes/{city['id']}",
                    json={"parent_id": gov["id"]}).status_code == 422


# --------------------------------------------------------------------------
# (3) Insert-only create + seed-only parents
# --------------------------------------------------------------------------
def test_create_insert_only_suffix_retry_never_overwrites_foreign(client):
    tc, db, _ = client
    db.locations.docs["bh-clash-city"] = {
        "_id": "bh-clash-city", "country": "EG", "level": "adm2",
        "name_ar": "مصرية", "active": True}
    created = _create(tc, country="BH", level="adm2", name_ar="مدينة صدام",
                      name_en="Clash City")
    assert created["id"] == "bh-clash-city-2"
    assert db.locations.docs["bh-clash-city"]["country"] == "EG"
    assert db.locations.docs["bh-clash-city"]["name_ar"] == "مصرية"
    # A second identical create suffixes again instead of overwriting.
    again = _create(tc, country="BH", level="adm2", name_ar="مدينة صدام",
                    name_en="Clash City")
    assert again["id"] == "bh-clash-city-3"


def test_seed_only_parent_chain_materialized_on_create(client):
    tc, db, _ = client
    seed_city = next(n for n in core.load_seed_nodes("BH")
                     if n["level"] == "adm2")
    assert seed_city["_id"] not in db.locations.docs
    child = _create(tc, country="BH", level="adm3",
                    parent_id=seed_city["_id"], name_ar="حي جديد",
                    name_en="New District")
    assert child["parent_id"] == seed_city["_id"]
    # Parent AND grandparent now persist in Mongo (insert-only copies).
    assert db.locations.docs[seed_city["_id"]]["country"] == "BH"
    assert seed_city["parent_id"] in db.locations.docs
    assert db.locations.docs[seed_city["_id"]].get("admin_edited") in (
        False, None)


def test_seed_only_node_patch_and_delete_materialize(client):
    tc, db, audit = client
    seed_city = next(n for n in core.load_seed_nodes("BH")
                     if n["level"] == "adm2")
    renamed = tc.patch(f"/api/locations/admin/nodes/{seed_city['_id']}",
                       json={"name_ar": "اسم جديد"})
    assert renamed.status_code == 200, renamed.text
    assert db.locations.docs[seed_city["_id"]]["name_ar"] == "اسم جديد"
    assert db.locations.docs[seed_city["_id"]]["admin_edited"] is True

    seed_leaf = next(
        n for n in core.load_seed_nodes("BH") if n["level"] == "adm3"
        and n.get("active", True))
    deleted = tc.delete(f"/api/locations/admin/nodes/{seed_leaf['_id']}")
    assert deleted.status_code == 200, deleted.text
    assert db.locations.docs[seed_leaf["_id"]]["active"] is False
    # Repeat DELETE: 409, no second audit entry.
    before = len(audit)
    assert tc.delete(
        f"/api/locations/admin/nodes/{seed_leaf['_id']}").status_code == 409
    assert len(audit) == before


# --------------------------------------------------------------------------
# (4) Request validation
# --------------------------------------------------------------------------
def test_validation_bounds(client):
    tc, db, _ = client
    assert tc.get("/api/locations/children",
                  params={"country": "SA", "limit": 0}).status_code == 422
    assert tc.get("/api/locations/admin/nodes",
                  params={"country": "SA", "limit": 0}).status_code == 422
    assert tc.get("/api/locations/admin/nodes",
                  params={"country": "US"}).status_code == 422
    assert tc.get("/api/locations/admin/nodes",
                  params={"country": "sa"}).status_code == 200
    # Whitespace-only name_ar, empty parent_id: 422 on create.
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "name_ar": "   ",
        "name_en": "X"}).status_code == 422
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "parent_id": "",
        "name_ar": "مدينة", "name_en": "X"}).status_code == 422
    # Alias length cap.
    assert tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "name_ar": "مدينة",
        "name_en": "Alias City",
        "aliases": ["x" * 121]}).status_code == 422
    # Aliases stripped / deduped / blanks dropped; blank name_en falls
    # back to name_ar on create.
    created = _create(tc, country="BH", level="adm2", name_ar=" مدينة نظيفة ",
                      name_en="  ",
                      aliases=["  لقب ", "لقب", "", "  ", "آخر"])
    doc = db.locations.docs[created["id"]]
    assert doc["name_ar"] == "مدينة نظيفة"
    assert doc["name_en"] == "مدينة نظيفة"
    assert doc["aliases"] == ["لقب", "آخر"]

    # PATCH: whitespace name_ar, blank name_en, empty parent_id, and
    # every explicit null except parent_id are 422.
    for payload in ({"name_ar": "  "}, {"name_en": " "},
                    {"parent_id": ""}, {"name_ar": None},
                    {"name_en": None}, {"aliases": None}, {"lat": None},
                    {"lng": None}, {"population": None}, {"sort": None},
                    {"active": None}):
        resp = tc.patch(f"/api/locations/admin/nodes/{created['id']}",
                        json=payload)
        assert resp.status_code == 422, (payload, resp.text)


# --------------------------------------------------------------------------
# (5) Reparent former links, merged resurrect, deactivate guards, no-op
# --------------------------------------------------------------------------
def test_reparent_sets_former_parent_and_grandparent(client):
    tc, db, audit = client
    gov_a = _create(tc, country="BH", level="adm1", name_ar="محافظة أولى",
                    name_en="Gov One")
    gov_b = _create(tc, country="BH", level="adm1", name_ar="محافظة ثانية",
                    name_en="Gov Two")
    city_a = _create(tc, country="BH", level="adm2", parent_id=gov_a["id"],
                     name_ar="مدينة أولى", name_en="City One")
    city_b = _create(tc, country="BH", level="adm2", parent_id=gov_b["id"],
                     name_ar="مدينة ثانية", name_en="City Two")
    district = _create(tc, country="BH", level="adm3",
                       parent_id=city_a["id"], name_ar="حي منتقل",
                       name_en="Moving District")
    resp = tc.patch(f"/api/locations/admin/nodes/{district['id']}",
                    json={"parent_id": city_b["id"]})
    assert resp.status_code == 200, resp.text
    doc = db.locations.docs[district["id"]]
    assert doc["former_parent_id"] == city_a["id"]
    assert doc["former_grandparent_id"] == gov_a["id"]
    assert doc["needs_parent"] is False
    meta = audit[-1][3]
    assert meta["old_parent_id"] == city_a["id"]
    assert meta["new_parent_id"] == city_b["id"]
    assert meta["old_active"] is True and meta["new_active"] is True
    # Move city_b to root: former parent remembered, grandparent cleared.
    tc.patch(f"/api/locations/admin/nodes/{city_b['id']}",
             json={"parent_id": None})
    doc = db.locations.docs[city_b["id"]]
    assert doc["former_parent_id"] == gov_b["id"]
    assert doc["former_grandparent_id"] is None
    assert doc["needs_parent"] is True


def test_resurrect_merged_loser_422(client):
    tc, db, _ = client
    node = _create(tc, country="BH", level="adm2", name_ar="مدينة مدمجة",
                   name_en="Merged City")
    keeper = _create(tc, country="BH", level="adm2", name_ar="مدينة باقية",
                     name_en="Keeper City")
    db.locations.docs[node["id"]].update(
        {"active": False, "merged_into": keeper["id"]})
    core.invalidate_index_cache()
    assert tc.patch(f"/api/locations/admin/nodes/{node['id']}",
                    json={"active": True}).status_code == 422
    # Seed-only merged loser too (resolved via seed, not a 404).
    loser = next(n for n in core.load_seed_nodes("SA")
                 if n.get("merged_into"))
    assert tc.patch(f"/api/locations/admin/nodes/{loser['_id']}",
                    json={"active": True}).status_code == 422


def test_deactivate_with_active_children_422_and_repeat_delete(client):
    tc, db, audit = client
    gov = _create(tc, country="BH", level="adm1", name_ar="محافظة أب",
                  name_en="Parent Gov")
    city = _create(tc, country="BH", level="adm2", parent_id=gov["id"],
                   name_ar="مدينة ابنة", name_en="Child City")
    assert tc.delete(
        f"/api/locations/admin/nodes/{gov['id']}").status_code == 422
    assert tc.patch(f"/api/locations/admin/nodes/{gov['id']}",
                    json={"active": False}).status_code == 422
    assert db.locations.docs[gov["id"]]["active"] is True
    # Leaf first, then the parent can go.
    assert tc.delete(
        f"/api/locations/admin/nodes/{city['id']}").status_code == 200
    assert tc.delete(
        f"/api/locations/admin/nodes/{gov['id']}").status_code == 200
    meta = audit[-1][3]
    assert meta["old_active"] is True and meta["new_active"] is False
    assert meta["old_parent_id"] is None and meta["new_parent_id"] is None
    before = len(audit)
    assert tc.delete(
        f"/api/locations/admin/nodes/{gov['id']}").status_code == 409
    assert len(audit) == before  # no re-audit on repeat
    assert tc.delete(
        "/api/locations/admin/nodes/bh-nope").status_code == 404


def test_empty_and_redundant_patch_is_noop(client):
    tc, db, audit = client
    node = _create(tc, country="BH", level="adm2", name_ar="مدينة ثابتة",
                   name_en="Steady City")
    # Simulate a seed-imported (not admin-edited) DB node.
    db.locations.docs[node["id"]]["admin_edited"] = False
    before = len(audit)
    resp = tc.patch(f"/api/locations/admin/nodes/{node['id']}", json={})
    assert resp.status_code == 200, resp.text
    assert db.locations.docs[node["id"]]["admin_edited"] is False
    resp = tc.patch(f"/api/locations/admin/nodes/{node['id']}",
                    json={"name_ar": "مدينة ثابتة", "active": True})
    assert resp.status_code == 200, resp.text
    assert db.locations.docs[node["id"]]["admin_edited"] is False
    assert len(audit) == before


# --------------------------------------------------------------------------
# (6) Import row cap + endpoint slugs
# --------------------------------------------------------------------------
def test_admin_import_row_cap_and_canonical_slugs(client, monkeypatch):
    tc, db, audit = client
    text = "\n".join([
        _geonames_row(100, "Cairo Gov", "EG", "A", "ADM1", a1="01"),
        _geonames_row(101, "Cairo City", "EG", "A", "ADM2", a1="01", a2="02"),
    ])
    monkeypatch.setattr(locations, "MAX_IMPORT_ROWS", 1)
    resp = tc.post("/api/locations/admin/import", params={"country": "EG"},
                   files={"file": ("EG.txt", text.encode(), "text/plain")})
    assert resp.status_code == 413, resp.text
    assert not db.locations.docs

    monkeypatch.setattr(locations, "MAX_IMPORT_ROWS", 200_000)
    resp = tc.post("/api/locations/admin/import", params={"country": "EG"},
                   files={"file": ("EG.txt", text.encode(), "text/plain")})
    assert resp.status_code == 200, resp.text
    assert set(db.locations.docs) == {"eg-g100", "eg-g101"}
    assert db.locations.docs["eg-g101"]["parent_id"] == "eg-g100"
    assert audit[-1][1] == "location_import_geonames"
    assert audit[-1][3]["rows"] == 2
