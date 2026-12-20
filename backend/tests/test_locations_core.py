"""Phase 2 slice 2A: canonical location IDs, alias resolution, descendant
filters, cascade API, admin CRUD, seed import + listing migration.

The regression this locks: picker cities were rejected by the hardcoded
seed_data.COUNTRIES gate (EG 3/262 accepted, AE/QA/OM 0, Riyadh districts
0/115). Every master node must now resolve by ID and by name.
"""
import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import locations_core as core
from locations_core import (
    LocationError, load_seed_nodes, location_filter_clause, resolve_location,
    seed_index,
)


# --------------------------------------------------------------------------
# Seed data integrity
# --------------------------------------------------------------------------
def test_seed_counts_and_unique_ids():
    expected_min = {"SA": 900, "AE": 70, "KW": 50, "QA": 30,
                    "BH": 30, "OM": 40, "EG": 3500}
    for cc, minimum in expected_min.items():
        nodes = load_seed_nodes(cc)
        assert len(nodes) >= minimum, cc
        ids = [n["_id"] for n in nodes]
        assert len(ids) == len(set(ids)), f"duplicate ids {cc}"
        assert all(n["country"] == cc for n in nodes)
        # Every non-root parent exists (orphans must be flagged needs_parent).
        idset = set(ids)
        for n in nodes:
            if n.get("parent_id"):
                assert n["parent_id"] in idset, (cc, n["_id"])
            elif n["level"] != "adm1":
                assert n.get("needs_parent"), (cc, n["_id"])


def test_every_picker_city_and_district_resolves_by_name():
    for cc in core.SUPPORTED_COUNTRIES:
        index = seed_index(cc)
        for node in index.nodes:
            if not node.get("active", True):
                continue  # picker offers active nodes only (2B deactivations)
            if node["level"] == "adm2":
                snap = resolve_location(index, cc, city=node["name_ar"])
                assert snap["city_id"], (cc, node["name_ar"])
            if node["level"] in ("adm3", "city"):
                city = next((a for a in index.ancestors(node)
                             if a["level"] == "adm2"), None)
                if city is None:
                    continue
                snap = resolve_location(index, cc, city=city["name_ar"],
                                        district=node["name_ar"])
                assert snap["district_id"], (cc, node["name_ar"])


# --------------------------------------------------------------------------
# Alias resolution
# --------------------------------------------------------------------------
def test_hay_prefix_alias():
    index = seed_index("SA")
    a = resolve_location(index, "SA", city="الرياض", district="حي الملقا")
    b = resolve_location(index, "SA", city="الرياض", district="الملقا")
    assert a["district_id"] == b["district_id"]
    assert a["region"] == "الوسطى" and a["district"] == "الملقا"


def test_madinat_prefix_and_nasr_city():
    index = seed_index("EG")
    snap = resolve_location(index, "EG", city="مدينة القاهرة", district="مدينة نصر")
    assert snap["city"] == "القاهرة"
    assert snap["district"] == "شرق مدينة نصر"  # 2B-EG split; alias resolves


def test_new_capital_is_its_own_city():
    snap = resolve_location(seed_index("EG"), "EG", city="العاصمة الإدارية")
    assert snap["city"] == "العاصمة الإدارية"


def test_english_names_resolve():
    snap = resolve_location(seed_index("AE"), "AE", city="Dubai")
    assert snap["city"] == "دبي"


# --------------------------------------------------------------------------
# ID validation accept / reject
# --------------------------------------------------------------------------
def test_resolve_by_ids():
    index = seed_index("SA")
    snap = resolve_location(index, "SA", city="الرياض", district="حي الملقا")
    again = resolve_location(index, "SA", region_id=snap["region_id"],
                             city_id=snap["city_id"],
                             district_id=snap["district_id"])
    assert again == snap
    by_location = resolve_location(index, "SA",
                                   location_id=snap["district_id"])
    assert by_location["city_id"] == snap["city_id"]


def test_reject_unknown_and_cross_country():
    index = seed_index("SA")
    with pytest.raises(LocationError, match="location_not_found"):
        resolve_location(index, "SA", city_id="sa-nope")
    eg_city = seed_index("EG").find_by_name("EG", "القاهرة", levels=("adm2",))[0]
    with pytest.raises(LocationError, match="location_country_mismatch"):
        resolve_location(index, "SA", city_id=eg_city["_id"])


def test_reject_parent_mismatch():
    index = seed_index("SA")
    riyadh = resolve_location(index, "SA", city="الرياض", district="حي الملقا")
    jeddah = resolve_location(index, "SA", city="جدة")
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(index, "SA", city_id=jeddah["city_id"],
                         district_id=riyadh["district_id"])


def test_reject_unresolvable_names():
    with pytest.raises(LocationError, match="city_not_in_country"):
        resolve_location(seed_index("SA"), "SA", city="الإسكندرية")
    with pytest.raises(LocationError, match="district_not_in_city"):
        resolve_location(seed_index("EG"), "EG", city="القاهرة", district="العليا")
    with pytest.raises(LocationError, match="city_required"):
        resolve_location(seed_index("EG"), "EG", city="")


def test_inactive_node_rejected():
    index = seed_index("SA")
    node = dict(index.find_by_name("SA", "الرياض", levels=("adm2",))[0])
    node["active"] = False
    idx = core.LocationIndex([node])
    with pytest.raises(LocationError, match="location_inactive"):
        resolve_location(idx, "SA", city_id=node["_id"])


# --------------------------------------------------------------------------
# Descendant filter
# --------------------------------------------------------------------------
def test_descendant_filter_clause():
    index = seed_index("SA")
    riyadh = resolve_location(index, "SA", city="الرياض", district="حي الملقا")
    clause = location_filter_clause(index, "SA", city_id=riyadh["city_id"])
    ids = clause["$or"][0]["location_path_ids"]["$in"]
    assert riyadh["district_id"] in ids and riyadh["city_id"] in ids
    # Legacy listings (no location_path_ids) dual-read by name variants.
    legacy = clause["$or"][1]
    assert legacy["location_path_ids"] == {"$exists": False}
    assert "الرياض" in legacy["city"]["$in"]

    region_clause = location_filter_clause(index, "SA",
                                           region_id=riyadh["region_id"])
    region_ids = region_clause["$or"][0]["location_path_ids"]["$in"]
    assert riyadh["city_id"] in region_ids

    name_clause = location_filter_clause(index, "SA", city="الرياض",
                                         district="حي الملقا")
    assert name_clause["$or"][0]["location_path_ids"]["$in"] == [riyadh["district_id"]]

    unknown = location_filter_clause(index, "SA", city_id="sa-nope")
    assert unknown == {"location_id": "__no_such_location__"}


# --------------------------------------------------------------------------
# Fake DB + import idempotency + admin-edit preservation
# --------------------------------------------------------------------------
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


class _LocationsColl:
    def __init__(self):
        self.docs = {}

    def find(self, query=None, projection=None):
        rows = [dict(d) for d in self.docs.values()
                if not query or all(d.get(k) == v for k, v in query.items())]
        return _Cursor(rows)

    async def find_one(self, query, projection=None):
        doc = self.docs.get(query.get("_id"))
        return dict(doc) if doc else None

    async def update_one(self, query, update, upsert=False):
        doc = self.docs.get(query["_id"])
        if doc is None:
            if not upsert:
                class R: matched_count = 0
                return R()
            doc = self.docs[query["_id"]] = {"_id": query["_id"]}
        doc.update(update.get("$set") or {})
        class R: matched_count = 1
        return R()

    async def replace_one(self, query, doc, upsert=False):
        self.docs[query["_id"]] = dict(doc)
        class R: matched_count = 1
        return R()

    async def bulk_write(self, ops, ordered=True):
        for op in ops:  # pymongo ReplaceOne: _filter / _doc
            self.docs[op._filter["_id"]] = dict(op._doc)
        class R: matched_count = len(ops)
        return R()

    async def create_index(self, *args, **kwargs):
        return "idx"


class _FakeDB:
    def __init__(self):
        self.locations = _LocationsColl()


def test_import_idempotent_and_admin_edits_preserved():
    db = _FakeDB()
    first = asyncio.run(core.import_seed(db, "BH"))
    assert first["inserted"] == len(load_seed_nodes("BH"))
    second = asyncio.run(core.import_seed(db, "BH"))
    assert second["inserted"] == 0
    # Admin renames a node; re-import must not overwrite it.
    some_id = next(iter(db.locations.docs))
    db.locations.docs[some_id]["name_ar"] = "اسم الأدمن"
    db.locations.docs[some_id]["admin_edited"] = True
    third = asyncio.run(core.import_seed(db, "BH"))
    assert third["skipped_admin_edited"] == 1
    assert db.locations.docs[some_id]["name_ar"] == "اسم الأدمن"
    assert len(db.locations.docs) == len(load_seed_nodes("BH"))


def test_import_survives_concurrent_worker_seed_race():
    """Load-verify 2026-12-12: two workers auto-seed at boot; the
    loser's bulk upsert hits DuplicateKey. That must retry/skip, not
    abort import_seed before ensure_location_indexes."""
    from pymongo.errors import BulkWriteError

    db = _FakeDB()
    real_bulk = db.locations.bulk_write
    calls = {"n": 0}

    async def racy_bulk(ops, ordered=True):
        calls["n"] += 1
        if calls["n"] == 1:
            # Other worker inserted everything first; our upserts dup.
            await real_bulk(ops, ordered=ordered)
            raise BulkWriteError({"writeErrors": [
                {"index": i, "code": 11000} for i in range(len(ops))]})
        return await real_bulk(ops, ordered=ordered)

    db.locations.bulk_write = racy_bulk
    counts = asyncio.run(core.import_seed(db, "BH"))
    assert len(db.locations.docs) == len(load_seed_nodes("BH"))
    assert counts["inserted"] == len(load_seed_nodes("BH"))

    # A foreign-country doc owning the _id dup-keys twice: skipped,
    # never overwritten, still no raise.
    db2 = _FakeDB()
    bh = load_seed_nodes("BH")
    db2.locations.docs[bh[0]["_id"]] = {
        "_id": bh[0]["_id"], "country": "SA", "name_ar": "أجنبي"}
    # Hide it from the existing-scan so the op is attempted (race).
    db2.locations.find = lambda *a, **k: _empty_cursor()

    async def dup_bulk(ops, ordered=True):
        raise BulkWriteError({"writeErrors": [
            {"index": i, "code": 11000} for i in range(len(ops))]})

    db2.locations.bulk_write = dup_bulk
    counts2 = asyncio.run(core.import_nodes(db2, bh[:3]))
    assert counts2["skipped_duplicate_race"] == 3
    assert db2.locations.docs[bh[0]["_id"]]["name_ar"] == "أجنبي"


def _empty_cursor():
    class _C:
        def __aiter__(self):
            return self

        async def __anext__(self):
            raise StopAsyncIteration
    return _C()


# --------------------------------------------------------------------------
# Cascade API + admin CRUD (TestClient, fake DB, seed fallback)
# --------------------------------------------------------------------------
@pytest.fixture()
def client():
    from locations import build_router
    db = _FakeDB()
    audit = []

    async def fake_admin():
        return {"id": "admin-1", "role": "admin"}

    async def fake_log(admin_id, action, target_id, meta):
        audit.append((admin_id, action, target_id))

    app = FastAPI()
    app.include_router(build_router(db, require_admin=fake_admin,
                                    admin_log=fake_log))
    return TestClient(app), db, audit


def test_cascade_children_and_search(client):
    tc, _, _ = client
    roots = tc.get("/api/locations/children",
                   params={"country": "SA", "level": "adm1", "lang": "ar"}).json()
    assert len(roots) == 5
    central = next(r for r in roots if r["name"] == "المنطقة الوسطى")
    cities = tc.get("/api/locations/children",
                    params={"parent_id": central["id"], "country": "SA",
                            "lang": "ar"}).json()
    riyadh = next(c for c in cities if c["name_short_ar"] == "الرياض")
    hits = tc.get("/api/locations/children",
                  params={"parent_id": riyadh["id"], "country": "SA",
                          "q": "ملقا", "lang": "ar"}).json()
    assert hits and hits[0]["name_short_ar"] == "الملقا"


def test_get_and_path(client):
    tc, _, _ = client
    snap = resolve_location(seed_index("SA"), "SA", city="الرياض",
                            district="حي الملقا")
    node = tc.get(f"/api/locations/get/{snap['district_id']}",
                  params={"country": "SA", "lang": "ar"})
    assert node.status_code == 200
    assert node.json()["name_short_ar"] == "الملقا"
    path = tc.get(f"/api/locations/path/{snap['district_id']}",
                  params={"country": "SA", "lang": "ar"}).json()
    assert [p["level"] for p in path] == ["adm1", "adm2", "adm3"]
    assert tc.get("/api/locations/get/nope",
                  params={"country": "SA"}).status_code == 404


def test_admin_crud_and_audit(client):
    tc, db, audit = client
    created = tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "name_ar": "مدينة اختبار",
        "name_en": "Test City"})
    assert created.status_code == 200, created.text
    node_id = created.json()["id"]
    assert db.locations.docs[node_id]["admin_edited"] is True

    renamed = tc.patch(f"/api/locations/admin/nodes/{node_id}",
                       json={"name_ar": "مدينة معدّلة"})
    assert renamed.status_code == 200
    assert db.locations.docs[node_id]["name_ar"] == "مدينة معدّلة"

    child = tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm3", "parent_id": node_id,
        "name_ar": "حي الاختبار", "name_en": "Test District"}).json()
    cycle = tc.patch(f"/api/locations/admin/nodes/{node_id}",
                     json={"parent_id": child["id"]})
    assert cycle.status_code == 422

    # Round 10: parent with active children cannot be deactivated.
    blocked = tc.delete(f"/api/locations/admin/nodes/{node_id}")
    assert blocked.status_code == 422
    assert tc.delete(
        f"/api/locations/admin/nodes/{child['id']}").status_code == 200
    deleted = tc.delete(f"/api/locations/admin/nodes/{node_id}")
    assert deleted.status_code == 200
    assert db.locations.docs[node_id]["active"] is False  # soft delete
    assert [a[1] for a in audit] == [
        "location_create", "location_update", "location_create",
        "location_deactivate", "location_deactivate"]


def test_admin_api_unwired_is_503_not_open():
    from locations import build_router
    app = FastAPI()
    app.include_router(build_router(_FakeDB()))
    tc = TestClient(app, raise_server_exceptions=False)
    resp = tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "name_ar": "س", "name_en": "X"})
    assert resp.status_code == 503


# --------------------------------------------------------------------------
# Listing migration
# --------------------------------------------------------------------------
def test_migration_transform_idempotent_and_unmapped():
    from migrate_locations import transform_listing
    index = seed_index("SA")
    listing = {"id": "l1", "country_code": "SA",
               "city": "الرياض", "district": "حي الملقا"}
    update, status = transform_listing(listing, index)
    assert status == "mapped"
    assert update["city"] == "الرياض" and update["district"] == "الملقا"
    assert update["location_legacy"] == {"city": "الرياض",
                                         "district": "حي الملقا"}
    migrated = {**listing, **update}
    again, status2 = transform_listing(migrated, index)
    assert status2 == "already" and again == {}

    _, status3 = transform_listing(
        {"id": "l2", "country_code": "SA", "city": "الإسكندرية"}, index)
    assert status3.startswith("unmapped:")


def test_admin_overview_and_list_nodes(client):
    tc, db, _ = client
    overview = tc.get("/api/locations/admin/overview")
    assert overview.status_code == 200, overview.text
    data = overview.json()
    assert set(data) == {"SA", "AE", "KW", "QA", "BH", "OM", "EG"}
    assert data["SA"]["levels"]["adm1"] == 5
    assert data["EG"]["total"] > data["BH"]["total"] > 0
    assert "needs_parent" in data["SA"]

    roots = tc.get("/api/locations/admin/nodes",
                   params={"country": "SA"}).json()
    assert roots["total"] == 5
    assert all(i["level"] == "adm1" for i in roots["items"])
    assert all(i["children_count"] > 0 for i in roots["items"])

    hits = tc.get("/api/locations/admin/nodes",
                  params={"country": "SA", "q": "ملقا"}).json()
    assert hits["total"] >= 1
    assert hits["items"][0]["name_short_ar"] == "الملقا"
    assert hits["items"][0]["path_names_ar"][-1] == "الملقا"
    assert "needs_parent" in hits["items"][0]

    queue = tc.get("/api/locations/admin/nodes",
                   params={"country": "EG", "needs_parent": True,
                           "limit": 5}).json()
    assert all(i["needs_parent"] for i in queue["items"])


def test_admin_move_recomputes_descendant_paths(client):
    tc, db, _ = client
    parent = tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm1", "name_ar": "محافظة اختبار",
        "name_en": "Test Gov"}).json()
    city = tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm2", "parent_id": parent["id"],
        "name_ar": "مدينة نقل", "name_en": "Move City"}).json()
    district = tc.post("/api/locations/admin/nodes", json={
        "country": "BH", "level": "adm3", "parent_id": city["id"],
        "name_ar": "حي نقل", "name_en": "Move District"}).json()
    # Move city to root: its path and the district's path must follow.
    moved = tc.patch(f"/api/locations/admin/nodes/{city['id']}",
                     json={"parent_id": None})
    assert moved.status_code == 200, moved.text
    assert db.locations.docs[city["id"]]["path_ids"] == [city["id"]]
    assert db.locations.docs[district["id"]]["path_ids"] == [
        city["id"], district["id"]]


# --------------------------------------------------------------------------
# Phase 2 closure re-review regressions
# --------------------------------------------------------------------------
def test_every_active_node_resolves_by_id():
    """Picker contract: every active node in every country resolves by
    location_id alone and round-trips to itself. (EG village level
    previously 422'd location_parent_mismatch — 4,773 nodes.)"""
    for cc in core.SUPPORTED_COUNTRIES:
        index = seed_index(cc)
        for node in index.nodes:
            if not node.get("active", True):
                continue
            snap = resolve_location(index, cc, location_id=node["_id"])
            assert snap["location_id"] == node["_id"], (cc, node["_id"])


def test_eg_village_client_chain_resolves():
    """Exact client payload shape: full chain + district_id=village +
    location_id=village; and district_id=adm3 + location_id=village."""
    index = seed_index("EG")
    village = next(n for n in index.nodes
                   if n["level"] == "city" and n.get("active", True))
    chain = index.ancestors(village)
    snap = resolve_location(
        index, "EG", region_id=chain[0]["_id"], city_id=chain[1]["_id"],
        district_id=village["_id"], location_id=village["_id"])
    assert snap["location_id"] == village["_id"]
    assert snap["district_id"] == village["_id"]
    snap2 = resolve_location(index, "EG", district_id=chain[2]["_id"],
                             location_id=village["_id"])
    assert snap2["location_id"] == village["_id"]
    with pytest.raises(LocationError, match="location_parent_mismatch"):
        resolve_location(index, "EG", district_id=chain[2]["_id"],
                         location_id="eg-new-capital")


def test_hamza_final_spelling_resolves():
    assert resolve_location(seed_index("OM"), "OM",
                            city="بهلاء")["city_id"] == "om-da-02"
    assert resolve_location(seed_index("OM"), "OM",
                            city="بركاء")["city"] == "بركاء"


def test_seed_integrity_no_dups_no_orphans():
    from collections import Counter, defaultdict
    from search_engine import normalize_arabic
    nodes = core.load_seed_nodes()
    assert len({n["_id"] for n in nodes}) == len(nodes)
    by_id = {n["_id"]: n for n in nodes}
    groups = defaultdict(list)
    for n in nodes:
        assert not n.get("needs_parent"), n["_id"]
        if n.get("parent_id"):
            parent = by_id[n["parent_id"]]
            assert parent["country"] == n["country"]
            assert core.LEVEL_ORDER[parent["level"]] < core.LEVEL_ORDER[n["level"]]
        else:
            assert n["level"] == "adm1", n["_id"]
        if n.get("active", True):
            groups[(n["country"], n.get("parent_id"),
                    normalize_arabic(n.get("name_short_ar") or ""))].append(n["_id"])
    assert {k: v for k, v in groups.items() if len(v) > 1} == {}


def test_english_name_fields_are_english_everywhere_active():
    """Deferred item 4 (name_en transliteration review): name_en alone was
    checked before, so 74 active nodes shipped Arabic in names.en (30 also
    in name_short_en) and EG wiki villages shipped skeleton transliterations
    (Dmshqyn, Snwfr, 23 Ywlyw). All three English fields must be English,
    and the GeoNames-matched corrections must stay."""
    import re
    arabic = re.compile(r"[؀-ۿ]")
    for node in core.load_seed_nodes():
        if not node.get("active", True):
            continue
        for field in ("name_en", "name_short_en"):
            value = node.get(field) or ""
            assert value and not arabic.search(value), (node["_id"], field, value)
        en = (node.get("names") or {}).get("en") or ""
        assert en and not arabic.search(en), (node["_id"], "names.en", en)
    idx = seed_index("EG")
    assert idx.get("eg-p9-9578beb0dd")["name_en"] == "Dimishqin"
    assert idx.get("eg-p9-1e08c498f2")["name_en"] == "Sunufar"
    assert idx.get("eg-p9-f4aaa33cae")["name_en"] == "23 July"
    assert idx.get("eg-qly-006-villages")["name_en"] == "Kafr Shukr Villages"


def test_huge_int_coord_population_sort_are_malformed_not_crash():
    huge = 10 ** 400
    assert core._coord(huge, -90, 90) is None
    assert core._coord(-huge, -180, 180) is None
    assert core._coord(24.7, -90, 90) == 24.7
    nodes = core.convert_legacy_records([{
        "_id": "x", "country": "SA", "level": "adm2", "name": "Riyadh",
        "lat": huge, "lng": -huge, "population": huge}])
    assert nodes[0]["population"] is None
    healthy = core.convert_legacy_records([{
        "_id": "y", "country": "SA", "level": "adm2", "name": "Jeddah",
        "population": 4000000}])
    assert healthy[0]["population"] == 4000000
    merged = core.merge_seed_countries(
        [{"_id": "a", "country": "SA", "level": "adm1",
          "name_ar": "x", "name_en": "x", "sort": huge}], [])
    assert len(merged) == 1
