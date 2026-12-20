"""location_path recompute script tests (fake db, no Mongo).

Covers the safety contract: dry-run writes nothing and reports
counts + sample diffs, --apply needs --confirm + explicit DB config
and batches bulk writes, a second run is a no-op (idempotent),
reparented districts get the new ancestry, merged losers follow
merged_into, and inactive / unresolvable listings are reported by
reason and never written or guessed.
"""
import asyncio
import copy

import pytest

import recompute_location_path as rc
from locations_core import LocationIndex, resolve_location


def node(_id, level, parent_id, name_ar, country="SA", active=True,
         merged_into=None, legacy_id=None):
    doc = {"_id": _id, "id": _id, "country": country, "level": level,
           "kind": level, "parent_id": parent_id, "name_ar": name_ar,
           "name_en": _id, "name_short_ar": name_ar, "active": active,
           "legacy_id": legacy_id, "sort": 0}
    if merged_into:
        doc["merged_into"] = merged_into
    return doc


def current_nodes():
    """Tree AFTER the reparent batch: sa-dist now sits under
    sa-new-city (region r2); it used to sit under sa-old-city (r1)."""
    return [
        node("sa-r1", "adm1", None, "المنطقة القديمة"),
        node("sa-r2", "adm1", None, "المنطقة الجديدة"),
        node("sa-old-city", "adm2", "sa-r1", "المدينة القديمة"),
        node("sa-new-city", "adm2", "sa-r2", "المدينة الجديدة"),
        node("sa-dist", "adm3", "sa-new-city", "حي النرجس",
             legacy_id=4242),
        node("sa-dist2", "adm3", "sa-new-city", "حي الياسمين"),
        node("sa-loser", "adm3", "sa-new-city", "حي النرجس المكرر",
             active=False, merged_into="sa-dist"),
        node("sa-dead", "adm3", "sa-new-city", "حي ملغي", active=False),
        node("sa-orphan", "adm3", "sa-missing", "حي يتيم"),
        node("sa-inactive-city", "adm2", "sa-r1", "مدينة معطلة",
             active=False),
        node("sa-under-inactive", "adm3", "sa-inactive-city", "حي تابع"),
        node("sa-merged-city", "adm2", "sa-r1", "مدينة مدموجة",
             active=False, merged_into="sa-new-city"),
        node("sa-under-merged", "adm3", "sa-merged-city", "حي مدموج"),
        node("sa-cyc-a", "adm2", "sa-cyc-b", "دورة أ"),
        node("sa-cyc-b", "adm2", "sa-cyc-a", "دورة ب"),
        node("kw-r", "adm1", None, "العاصمة", country="KW"),
        node("kw-city", "adm2", "kw-r", "مدينة الكويت", country="KW"),
    ]


def index():
    return LocationIndex(current_nodes())


def stale_listing(**overrides):
    """Snapshot as written BEFORE the reparent: old city + region."""
    old_nodes = current_nodes()
    for n in old_nodes:
        if n["_id"] == "sa-dist":
            n["parent_id"] = "sa-old-city"
    snap = resolve_location(LocationIndex(old_nodes), "SA",
                            location_id="sa-dist")
    listing = {"_id": 1, "id": "lst-1", "country_code": "SA", **snap}
    listing.update(overrides)
    return listing


def fresh_listing(_id=2, location_id="sa-dist2", country="SA"):
    snap = resolve_location(index(), country, location_id=location_id)
    return {"_id": _id, "id": f"lst-{_id}", "country_code": country,
            **snap}


# ---------------------------------------------------------------------------
# Pure planning
# ---------------------------------------------------------------------------

def test_plan_reparented_district_gets_new_ancestry():
    plan = rc.plan_listing(stale_listing(), index())
    assert plan["status"] == "stale"
    assert plan["merged_redirect"] is False
    changes = plan["changes"]
    assert changes["location_path_ids"] == {
        "from": ["sa-r1", "sa-old-city", "sa-dist"],
        "to": ["sa-r2", "sa-new-city", "sa-dist"]}
    assert changes["city_id"]["to"] == "sa-new-city"
    assert changes["city"]["to"] == "المدينة الجديدة"
    assert changes["region_id"]["to"] == "sa-r2"
    # The listing's own node and district name did not move.
    assert "location_id" not in changes
    assert "district" not in changes
    # Previous snapshot preserved for audit/rollback.
    legacy = plan["update"]["location_path_legacy"]
    assert legacy["city_id"] == "sa-old-city"
    assert legacy["location_path_ids"] == [
        "sa-r1", "sa-old-city", "sa-dist"]


def test_plan_unchanged_when_snapshot_matches_tree():
    plan = rc.plan_listing(fresh_listing(), index())
    assert plan["status"] == "unchanged"
    assert plan["update"] == {} and plan["changes"] == {}


def test_plan_merged_loser_follows_merged_into():
    listing = fresh_listing(location_id="sa-dist")
    listing["location_id"] = "sa-loser"
    listing["district_id"] = "sa-loser"
    listing["district"] = "حي النرجس المكرر"
    listing["location_path_ids"] = ["sa-r2", "sa-new-city", "sa-loser"]
    plan = rc.plan_listing(listing, index())
    assert plan["status"] == "stale"
    assert plan["merged_redirect"] is True
    assert plan["changes"]["location_id"]["to"] == "sa-dist"
    assert plan["changes"]["district"]["to"] == "حي النرجس"


def test_plan_unresolvable_reasons_never_guess():
    cases = [
        ({"location_id": "sa-dead"}, "location_inactive"),
        ({"location_id": "sa-nope"}, "location_not_found"),
        ({"location_id": "sa-orphan"}, "broken_parent_chain"),
        ({"location_id": "sa-under-inactive"}, "ancestor_inactive"),
        ({"location_id": "sa-under-merged"}, "ancestor_merged"),
        ({"location_id": "sa-cyc-a"}, "parent_cycle"),
        ({"location_id": "sa-dist", "country_code": "KW"},
         "location_country_mismatch"),
        ({"location_id": "sa-dist", "country_code": "XX"},
         "unsupported_country"),
    ]
    for overrides, reason in cases:
        listing = {"_id": 9, "id": "lst-9", "country_code": "SA"}
        listing.update(overrides)
        plan = rc.plan_listing(listing, index())
        assert plan["status"] == "unresolvable", overrides
        assert plan["reason"] == reason, overrides
        assert plan["update"] == {}


def test_plan_no_location_id_is_legacy_skip():
    plan = rc.plan_listing(
        {"_id": 3, "country_code": "SA", "city": "الرياض"}, index())
    assert plan["status"] == "skipped_no_location"
    assert plan["update"] == {}


def test_plan_partial_snapshot_and_legacy_int_id():
    # Only city_id stored (older partial write): deepest id wins.
    listing = {"_id": 4, "country_code": "SA", "city_id": "sa-new-city",
               "city": "اسم قديم"}
    plan = rc.plan_listing(listing, index())
    assert plan["status"] == "stale"
    assert plan["changes"]["location_id"]["to"] == "sa-new-city"
    assert plan["changes"]["city"]["to"] == "المدينة الجديدة"
    # Legacy integer id from the old picker payload still resolves.
    listing = {"_id": 5, "country_code": "SA", "location_id": 4242}
    plan = rc.plan_listing(listing, index())
    assert plan["status"] == "stale"
    assert plan["changes"]["location_id"]["to"] == "sa-dist"


# ---------------------------------------------------------------------------
# Runner against a fake db
# ---------------------------------------------------------------------------

class FakeCursor:
    def __init__(self, docs):
        self._docs = docs
        self.sort_args = None

    def sort(self, key, direction):
        self.sort_args = (key, direction)
        self._docs = sorted(self._docs, key=lambda d: str(d.get(key)))
        return self

    def batch_size(self, size):
        return self

    def __aiter__(self):
        self._iter = iter(self._docs)
        return self

    async def __anext__(self):
        try:
            return next(self._iter)
        except StopIteration:
            raise StopAsyncIteration


class FakeResult:
    def __init__(self, matched, modified):
        self.matched_count = matched
        self.modified_count = modified


class FakeCollection:
    def __init__(self, docs):
        self.docs = docs
        self.bulk_calls = []
        self.last_filter = None
        self.last_projection = None
        self.last_cursor = None

    def find(self, filter_doc, projection=None):
        self.last_filter = filter_doc
        self.last_projection = projection
        docs = [copy.deepcopy(d) for d in self.docs
                if all(d.get(k) == v for k, v in filter_doc.items())]
        self.last_cursor = FakeCursor(docs)
        return self.last_cursor

    async def bulk_write(self, ops, ordered=True):
        self.bulk_calls.append(list(ops))
        matched = modified = 0
        for filter_doc, update_doc in ops:
            for doc in self.docs:
                if doc.get("_id") == filter_doc["_id"]:
                    matched += 1
                    changed = False
                    for field, value in update_doc["$set"].items():
                        if doc.get(field) != value:
                            doc[field] = copy.deepcopy(value)
                            changed = True
                    modified += 1 if changed else 0
        return FakeResult(matched, modified)


class FakeDb:
    def __init__(self, docs):
        self.listings = FakeCollection(docs)


def fake_update_one(filter_doc, update_doc):
    return (filter_doc, update_doc)


def make_loader(seed_fallback=False):
    calls = []

    async def loader(db, country):
        calls.append(country)
        idx = LocationIndex(
            [n for n in current_nodes() if n["country"] == country])
        idx.seed_fallback = seed_fallback
        return idx

    loader.calls = calls
    return loader


def run(db, **kwargs):
    kwargs.setdefault("update_one", fake_update_one)
    kwargs.setdefault("index_loader", make_loader())
    return asyncio.run(rc.recompute_listings(db, **kwargs))


def sample_docs():
    merged = fresh_listing(_id=6, location_id="sa-dist")
    merged.update({"location_id": "sa-loser",
                   "district_id": "sa-loser",
                   "location_path_ids": ["sa-r2", "sa-new-city",
                                         "sa-loser"]})
    return [
        stale_listing(),                       # reparented: stale
        fresh_listing(),                       # unchanged
        merged,                                # merged loser: stale
        {"_id": 7, "id": "lst-7", "country_code": "SA",
         "location_id": "sa-dead"},            # inactive: reported
        {"_id": 8, "id": "lst-8", "country_code": "SA",
         "city": "الرياض"},                   # legacy: skipped
        fresh_listing(_id=9, location_id="kw-city", country="KW"),
    ]


def test_dry_run_counts_samples_and_writes_nothing():
    docs = sample_docs()
    before = copy.deepcopy(docs)
    db = FakeDb(docs)
    report = run(db)  # dry-run is the default
    assert report["apply"] is False
    assert report["scanned"] == 6
    assert report["unchanged"] == 2
    assert report["would_update"] == 2
    assert report["merged_redirects"] == 1
    assert report["skipped_no_location"] == 1
    assert report["unresolvable"] == 1
    assert report["unresolvable_by_reason"] == {"location_inactive": 1}
    assert report["unresolvable_samples"][0]["id"] == "lst-7"
    assert report["updated"] == 0 and report["batches"] == 0
    assert db.listings.bulk_calls == []
    assert docs == before  # zero writes
    sample = report["samples"][0]
    assert sample["id"] == "lst-1"
    assert sample["changes"]["city_id"] == {
        "from": "sa-old-city", "to": "sa-new-city"}
    assert db.listings.last_cursor.sort_args == ("_id", 1)
    assert set(db.listings.last_projection) == set(rc.PROJECTION)


def test_apply_batches_and_is_idempotent():
    docs = sample_docs()
    db = FakeDb(docs)
    report = run(db, apply=True, batch_size=1)
    assert report["would_update"] == 2
    assert report["updated"] == 2 and report["matched"] == 2
    assert report["batches"] == 2  # batch_size=1 -> one op per flush
    moved = next(d for d in docs if d["_id"] == 1)
    assert moved["city_id"] == "sa-new-city"
    assert moved["location_path_ids"] == [
        "sa-r2", "sa-new-city", "sa-dist"]
    assert moved["location_path_legacy"]["city_id"] == "sa-old-city"
    keeper = next(d for d in docs if d["_id"] == 6)
    assert keeper["location_id"] == "sa-dist"
    # Inactive / legacy rows untouched.
    assert next(d for d in docs if d["_id"] == 7) == sample_docs()[3]
    # Second run: no stale listings left (no-op), reports stay honest.
    again = run(db, apply=True, batch_size=1)
    assert again["would_update"] == 0
    assert again["updated"] == 0 and again["batches"] == 0
    assert again["unchanged"] == 4
    assert again["unresolvable"] == 1
    assert again["skipped_no_location"] == 1


def test_country_scope_and_seed_fallback_reported():
    docs = sample_docs()
    db = FakeDb(docs)
    loader = make_loader(seed_fallback=True)
    report = run(db, country="sa", index_loader=loader)
    assert report["country"] == "SA"
    assert db.listings.last_filter == {"country_code": "SA"}
    assert report["scanned"] == 5  # KW listing out of scope
    assert loader.calls == ["SA"]  # one tree load, cached
    assert report["seed_fallback_countries"] == ["SA"]
    with pytest.raises(ValueError):
        run(FakeDb([]), country="XX")


def test_missing_country_code_uses_slug_prefix_only():
    no_country = stale_listing()
    del no_country["country_code"]
    legacy_int = {"_id": 11, "id": "lst-11", "location_id": 4242}
    db = FakeDb([no_country, legacy_int])
    report = run(db)
    assert report["would_update"] == 1  # sa- prefix names the tree
    assert report["unresolvable_by_reason"] == {
        "unsupported_country": 1}  # int id: no country, never guessed


def test_limit_and_invalid_args():
    db = FakeDb(sample_docs())
    report = run(db, apply=True, limit=1)
    assert report["scanned"] == 1 and report["updated"] == 1
    with pytest.raises(ValueError):
        run(FakeDb([]), batch_size=0)
    with pytest.raises(ValueError):
        run(FakeDb([]), limit=0)


def test_apply_requires_confirm_and_explicit_db_config(monkeypatch):
    with pytest.raises(ValueError):
        rc.resolve_config(True, {})
    with pytest.raises(ValueError):
        rc.resolve_config(True, {"MONGO_URL": "mongodb://x"})
    assert rc.resolve_config(
        True, {"MONGO_URL": "mongodb://x", "DB_NAME": "prod"}) == (
            "mongodb://x", "prod")
    assert rc.resolve_config(False, {}) == (
        "mongodb://localhost:27017", "haraj_plus_db")
    # CLI: --apply without --confirm refuses before connecting,
    # even with explicit DB config present.
    monkeypatch.setenv("MONGO_URL", "mongodb://x")
    monkeypatch.setenv("DB_NAME", "prod")
    with pytest.raises(SystemExit) as excinfo:
        rc.main(["--apply"])
    assert excinfo.value.code == 2
    # CLI: --apply --confirm without env config also refuses.
    monkeypatch.delenv("MONGO_URL")
    monkeypatch.delenv("DB_NAME")
    with pytest.raises(SystemExit) as excinfo:
        rc.main(["--apply", "--confirm"])
    assert excinfo.value.code == 2
    with pytest.raises(SystemExit):
        rc.main(["--country", "XX"])


def test_default_update_one_is_pymongo():
    from pymongo import UpdateOne
    op = rc._default_update_one({"_id": 1}, {"$set": {"city": "x"}})
    assert isinstance(op, UpdateOne)


def test_plan_malformed_parent_id_is_broken_chain_not_crash():
    # A stored node whose parent_id is a list/dict (hand-edited seed /
    # bad import) must be reported unresolvable/broken_parent_chain,
    # not crash the whole recompute pass on the unhashable by_id
    # lookup in _chain_problem.
    for bad_parent in (["sa-new-city"], {"id": "sa-new-city"}):
        nodes = current_nodes()
        for n in nodes:
            if n["_id"] == "sa-dist":
                n["parent_id"] = bad_parent
        plan = rc.plan_listing(stale_listing(), LocationIndex(nodes))
        assert plan["status"] == "unresolvable"
        assert plan["reason"] == "broken_parent_chain"
        assert plan["update"] == {}
    # Malformed parent on an ANCESTOR is reported the same way.
    nodes = current_nodes()
    for n in nodes:
        if n["_id"] == "sa-new-city":
            n["parent_id"] = ["sa-r2"]
    plan = rc.plan_listing(stale_listing(), LocationIndex(nodes))
    assert plan["status"] == "unresolvable"
    assert plan["reason"] == "broken_parent_chain"
