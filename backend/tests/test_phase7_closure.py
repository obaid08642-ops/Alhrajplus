"""Phase 7 closure regression tests (independent-audit defects).

Covers: buy-now/bid atomic claim race + rollback restore + null top +
end-time in claim + conditional anti-snipe, verification-expiry helper
at all surfaces, backup script hardening, FAL gate evasion, index /
digest / worker degradation visibility, AI report partial pricing.
"""
from conftest import all_routes
import asyncio
import copy
import os
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import security_ops as ops
import server
import trust_lifecycle as trust
from ai_usage_report import aggregate_events, load_prices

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
        elif cond is None:
            if exists and val is not None:
                return False
        elif val != cond:
            return False
    return True


class _Result:
    def __init__(self, matched=0, modified=0, deleted=0):
        self.matched_count = matched
        self.modified_count = modified
        self.deleted_count = deleted


class FakeColl:
    def __init__(self, docs=(), fail_insert=False, on_insert=None):
        self.docs = [copy.deepcopy(d) for d in docs]
        self.fail_insert = fail_insert
        self.on_insert = on_insert

    async def find_one(self, filt=None, proj=None, sort=None):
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
                for k, v in (update.get("$inc") or {}).items():
                    doc[k] = (doc.get(k) or 0) + v
                return _Result(1, 1)
        return _Result(0, 0)

    async def insert_one(self, doc):
        if self.on_insert:
            self.on_insert()
        if self.fail_insert:
            raise RuntimeError("insert boom")
        self.docs.append(copy.deepcopy(doc))
        return _Result(1, 1)

    async def delete_one(self, filt):
        for i, doc in enumerate(self.docs):
            if _match(doc, filt):
                del self.docs[i]
                return _Result(1, 1, deleted=1)
        return _Result(0, 0)

    async def count_documents(self, filt=None):
        return sum(1 for d in self.docs if _match(d, filt))


class FakeDB:
    def __init__(self, listings, bids=(), users=(), fail_bid_insert=False,
                 on_bid_insert=None):
        self.listings = FakeColl(listings)
        self.bids = FakeColl(bids, fail_insert=fail_bid_insert,
                             on_insert=on_bid_insert)
        self.users = FakeColl(users)


def _auction(**over):
    doc = {
        "id": "auc1", "user_id": "seller", "status": "active",
        "category": "cars", "listing_format": "auction",
        "country_code": "SA", "price": 1000, "currency": "ر.س",
        "title": "سيارة",
        "custom_fields": {"min_increment": 100, "buy_now_price": 5000},
        "auction_end_at": (NOW + timedelta(days=2)).isoformat(),
    }
    doc.update(over)
    return doc


@pytest.fixture()
def env(monkeypatch):
    async def _noop(*a, **k):
        return None
    monkeypatch.setattr(server, "_analytics_event", _noop)
    monkeypatch.setattr(server, "_broadcast_auction_event", _noop)
    monkeypatch.setattr(server, "_send_user_notification", _noop)
    return monkeypatch


def _bid(db, amount, uid="bidder1"):
    server.db = db
    return asyncio.run(server.place_bid(
        "auc1", server.BidIn(amount=amount),
        user={"id": uid, "country_code": "SA"}))


def _buy_now(db, uid="buyer1"):
    server.db = db
    return asyncio.run(server.auction_buy_now(
        "auc1", user={"id": uid, "country_code": "SA"}))


# --------------------------------------------------------------- P1a auctions
def test_buy_now_claims_status_and_top_atomically(env):
    db = FakeDB([_auction(auction_top_amount=2000,
                          auction_top_bidder_id="b0",
                          auction_top_bid_id="bid0")],
                bids=[{"id": "bid0", "listing_id": "auc1",
                       "user_id": "b0", "amount": 2000}])
    out = _buy_now(db)
    assert out["status"] == "ended"
    stored = db.listings.docs[0]
    assert stored["status"] == "ended"
    assert stored["auction_top_amount"] == 5000
    assert stored["auction_top_bidder_id"] == "buyer1"
    assert stored["auction_top_bid_id"] == out["bid"]["id"]
    assert stored["winner_id"] == "buyer1"
    assert len(db.bids.docs) == 2


def test_buy_now_loses_to_racing_top_at_or_above_price(env):
    # A racing bid already claimed top=6000 (>= buy-now 5000) but its
    # bid row is not the snapshot top the buy-now request read first.
    db = FakeDB([_auction(auction_top_amount=6000,
                          auction_top_bidder_id="racer",
                          auction_top_bid_id="bidR")],
                bids=[{"id": "bid0", "listing_id": "auc1",
                       "user_id": "b0", "amount": 2000}])
    with pytest.raises(HTTPException) as exc:
        _buy_now(db)
    assert exc.value.status_code == 409
    assert len(db.bids.docs) == 1  # no winning bid recorded
    assert db.listings.docs[0]["status"] == "active"


def test_buy_now_insert_failure_rolls_back_claim_and_restores_top(env):
    db = FakeDB([_auction(auction_top_amount=2000,
                          auction_top_bidder_id="b0",
                          auction_top_bid_id="bid0",
                          auction_top_bid_at="2026-12-10T00:00:00+00:00")],
                bids=[{"id": "bid0", "listing_id": "auc1",
                       "user_id": "b0", "amount": 2000}],
                fail_bid_insert=True)
    with pytest.raises(RuntimeError):
        _buy_now(db)
    stored = db.listings.docs[0]
    assert stored["status"] == "active"
    assert stored["auction_top_amount"] == 2000
    assert stored["auction_top_bidder_id"] == "b0"
    assert "winner_id" not in stored and "ended_reason" not in stored


def test_bid_with_null_legacy_top_claims(env):
    db = FakeDB([_auction(auction_top_amount=None,
                          auction_top_bidder_id=None)])
    out = _bid(db, 1100)
    assert out["success"] is True
    assert db.listings.docs[0]["auction_top_amount"] == 1100


def test_buy_now_with_null_legacy_top_claims(env):
    db = FakeDB([_auction(auction_top_amount=None)])
    out = _buy_now(db)
    assert out["status"] == "ended"
    assert db.listings.docs[0]["auction_top_amount"] == 5000


def test_bid_claim_filter_includes_end_time(env):
    # Snapshot end (cf) is future so the pre-check passes, but the
    # canonical end already passed: the atomic claim must miss.
    past = (NOW - timedelta(minutes=5)).isoformat()
    future = (NOW + timedelta(days=1)).isoformat()
    doc = _auction(auction_end_at=past)
    doc["custom_fields"] = {"min_increment": 100, "end_time": future}
    # _auction_end_datetime prefers canonical; emulate the race where
    # canonical moved past after the snapshot by making cf the source:
    doc["auction_end_at"] = future
    db = FakeDB([doc])

    real_update = db.listings.update_one
    calls = []

    async def spy(filt, update, upsert=False):
        calls.append(copy.deepcopy(filt))
        # Simulate time passing / end moving before the claim lands.
        if "auction_top_amount" in (update.get("$set") or {}):
            db.listings.docs[0]["auction_end_at"] = past
        return await real_update(filt, update, upsert=upsert)

    db.listings.update_one = spy
    with pytest.raises(HTTPException) as exc:
        _bid(db, 1100)
    assert exc.value.status_code == 409
    assert db.bids.docs == []
    assert any("auction_end_at" in str(c) for c in calls)


def test_bid_insert_failure_restores_previous_top(env):
    db = FakeDB([_auction(auction_top_amount=2000,
                          auction_top_bidder_id="b0",
                          auction_top_bid_id="bid0",
                          auction_top_bid_at="2026-12-10T00:00:00+00:00")],
                bids=[{"id": "bid0", "listing_id": "auc1",
                       "user_id": "b0", "amount": 2000}],
                fail_bid_insert=True)
    with pytest.raises(RuntimeError):
        _bid(db, 2100, uid="bidder2")
    stored = db.listings.docs[0]
    assert stored["auction_top_amount"] == 2000  # restored, not unset
    assert stored["auction_top_bidder_id"] == "b0"
    assert stored["auction_top_bid_id"] == "bid0"


def test_anti_snipe_does_not_extend_ended_auction(env):
    end = datetime.now(timezone.utc) + timedelta(seconds=30)  # Phase 9: not import-time NOW (suite-duration time bomb)
    doc = _auction(auction_end_at=end.isoformat())
    doc["custom_fields"] = {"min_increment": 100,
                            "end_time": end.isoformat()}
    db = FakeDB([doc])

    def end_it():
        db.listings.docs[0]["status"] = "ended"

    db.bids.on_insert = end_it
    out = _bid(db, 1100)
    assert out["success"] is True
    assert db.listings.docs[0]["auction_end_at"] == end.isoformat()


def test_anti_snipe_extends_active_auction(env):
    end = datetime.now(timezone.utc) + timedelta(seconds=30)  # Phase 9: not import-time NOW (suite-duration time bomb)
    doc = _auction(auction_end_at=end.isoformat())
    doc["custom_fields"] = {"min_increment": 100,
                            "end_time": end.isoformat()}
    db = FakeDB([doc])
    _bid(db, 1100)
    assert db.listings.docs[0]["auction_end_at"] > end.isoformat()


def test_strip_auction_secrets_hides_top_bidder():
    item = {"auction_top_amount": 2000, "auction_top_bidder_id": "b0",
            "auction_top_bid_id": "bid0",
            "auction_top_bid_at": "2026-12-10T00:00:00+00:00",
            "custom_fields": {"reserve_price": 3000}}
    out = server._strip_auction_secrets(item)
    assert "auction_top_bidder_id" not in out
    assert "auction_top_bid_id" not in out
    assert "auction_top_bid_at" not in out
    assert "reserve_price" not in out["custom_fields"]


# --------------------------------------------------------------- P1b verified
def test_identity_verified_active_expiry_and_legacy():
    live = {"verified": True,
            "identity_expires_at": (NOW + timedelta(days=1)).isoformat()}
    dead = {"verified": True,
            "identity_expires_at": (NOW - timedelta(days=1)).isoformat()}
    legacy = {"verified": True}  # no expiry: keep counting (documented)
    assert server.identity_verified_active(live, NOW) is True
    assert server.identity_verified_active(dead, NOW) is False
    assert server.identity_verified_active(legacy, NOW) is True
    assert server.identity_verified_active({"verified": False}, NOW) is False
    assert server.identity_verified_active(None, NOW) is False
    q = trust.identity_verified_query(NOW)
    assert q["verified"] is True and "$or" in q
    uq = trust.identity_unverified_query(NOW)
    assert {"verified": {"$ne": True}} in uq["$or"]


def test_legacy_admin_verify_closed_no_evidence_no_second_review(env):
    # S09: one-click verify granted identity with no evidence and no
    # second reviewer — closed with 410, nothing written.
    db = FakeDB([], users=[{"id": "u1", "verified": False}])
    server.db = db
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.admin_verify(
            "u1", user={"id": "admin1", "role": "admin"}))
    assert exc.value.status_code == 410
    assert db.users.docs[0]["verified"] is False
    assert "identity_expires_at" not in db.users.docs[0]


# S06: economy surface removed — explicit 410, data frozen.
def test_welcome_coins_rejects_expired_identity(env):
    user = {"id": "u1", "verified": True,
            "identity_expires_at": (NOW - timedelta(days=1)).isoformat()}
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.coins_claim_welcome_bonus(user=user))
    assert exc.value.status_code == 410


def test_verified_surfaces_use_central_helper():
    src = Path(server.__file__).read_text(encoding="utf-8")
    # No raw-flag reads left outside the helper/seed/write paths.
    # Only _public_verified's post-normalization return may read it raw.
    assert src.count('bool(user.get("verified"))') == 1
    assert 'bool(other.get("verified"))' not in src
    assert 'q["verified"] = True' not in src
    assert src.count("identity_verified_active") >= 8
    assert src.count("identity_verified_query") >= 4


# --------------------------------------------------------------- P1c backup
def test_backup_script_hardening_static():
    src = (ROOT / "scripts/mongo_backup.sh").read_text(encoding="utf-8")
    assert "--uri" not in src  # URI never in argv
    assert "--config" in src
    assert "umask 077" in src
    assert "DB_NAME" in src and '--db "$DB_NAME"' in src
    assert src.count('--nsInclude "$DB_NAME.*"') == 2  # dump + restore
    assert "sha256" in src
    assert "-$$" in src  # unique stamp seconds+pid


def test_backup_script_functional_with_fake_mongodump(tmp_path):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    log = tmp_path / "argv.log"
    fake = bindir / "mongodump"
    fake.write_text(
        "#!/usr/bin/env bash\n"
        f'echo "$@" >> "{log}"\n'
        'for a in "$@"; do case "$a" in --archive=*) '
        'printf "fake-archive" > "${a#--archive=}";; esac; done\n')
    fake.chmod(0o755)
    outdir = tmp_path / "backups"
    env = {**os.environ,
           "PATH": f"{bindir}:{os.environ['PATH']}",
           "MONGO_URL": "mongodb+srv://user:SECRET@host/db",
           "DB_NAME": "haraj_plus_db",
           "BACKUP_DIR": str(outdir)}
    r = subprocess.run(["bash", str(ROOT / "scripts/mongo_backup.sh")],
                       env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    archives = list(outdir.glob("shaary-*.archive.gz"))
    assert len(archives) == 1
    assert (outdir / (archives[0].name + ".sha256")).exists()
    argv = log.read_text()
    assert "SECRET" not in argv and "mongodb" not in argv
    assert "--config" in argv and "--db haraj_plus_db" in argv
    assert "--nsInclude haraj_plus_db.*" in argv
    # DB_NAME is required.
    env2 = {k: v for k, v in env.items() if k != "DB_NAME"}
    r2 = subprocess.run(["bash", str(ROOT / "scripts/mongo_backup.sh")],
                        env=env2, capture_output=True, text=True)
    assert r2.returncode != 0


# --------------------------------------------------------------- P2 FAL
def test_fal_gate_normalizes_listed_by():
    for listed_by in ("Agent", " agent ", "DEVELOPER", "Developer "):
        with pytest.raises(HTTPException):
            server._validate_re_license(
                "realestate", "SA", {"listed_by": listed_by})
    cf = {"listed_by": " Agent ", "agent_license": "1234567890"}
    server._validate_re_license("realestate", "SA", cf)
    assert cf["listed_by"] == "agent"
    # Present-but-invalid FAL is rejected for anyone; owner empty is ok.
    with pytest.raises(HTTPException):
        server._validate_re_license(
            "realestate", "SA",
            {"listed_by": "owner", "agent_license": "abc"})
    server._validate_re_license(
        "realestate", "SA", {"listed_by": "owner", "agent_license": ""})


# --------------------------------------------------------------- P2 ops
def test_index_registry_closure_additions():
    reg = {(c, keys): kw for c, keys, kw in ops.INDEX_REGISTRY}
    assert ("ai_usage_events", (("created_at", -1),)) in reg
    assert not any(c == "ads" for c, _ in reg)  # U-013 removed
    assert ("buy_requests", (("expires_at", 1),)) in reg
    # draft_listings retired (no writer after the legacy route
    # went): the nudge index lives on listing_drafts instead.
    assert ("listing_drafts", (("status", 1), ("kind", 1),
            ("abandoned_reminded_at", 1), ("updated_at", 1))) in reg
    assert not any(c == "draft_listings" for c, _ in reg)
    for coll, keys in (("search_events", (("user_id", 1),)),
                       ("job_applications",
                        (("listing_id", 1), ("applicant_id", 1)))):
        kw = reg[(coll, keys)]
        assert kw["unique"] is True
        assert "partialFilterExpression" in kw


def test_index_failure_surfaces_in_status():
    class Coll:
        async def create_index(self, keys, **kw):
            raise RuntimeError("dup")
    db = SimpleNamespace(**{c: Coll() for c, _, _ in ops.INDEX_REGISTRY})
    # _collection uses db[name] first; SimpleNamespace is not subscriptable
    # in the same way, so give it __getitem__ via a dict-backed fake.
    class DB(dict):
        def __getitem__(self, name):
            return Coll()
    result = asyncio.run(ops.ensure_security_indexes(DB()))
    assert result["failed"] == result["attempted"]
    assert ops.last_index_status()["failed"] == result["attempted"]
    assert result["failures"]


def test_digest_release_only_matching_day():
    class Settings:
        def __init__(self):
            self.doc = {"_key": "daily_digest_claim",
                        "value": {"day": "2026-12-10"}}

        async def delete_one(self, filt):
            if self.doc and self.doc["value"]["day"] == filt["value.day"] \
                    and filt.get("value.fencing_token") == "tok" \
                    and filt.get("value.status") == "running":
                self.doc = None
                return SimpleNamespace(deleted_count=1)
            return SimpleNamespace(deleted_count=0)

    settings = Settings()
    db = SimpleNamespace(settings=settings)
    # Round16-D fencing: no/wrong token cannot release.
    assert asyncio.run(ops.release_daily_digest(db, "2026-12-10")) is False
    assert asyncio.run(ops.release_daily_digest(
        db, "2026-12-09", "tok")) is False
    assert settings.doc is not None
    assert asyncio.run(ops.release_daily_digest(
        db, "2026-12-10", "tok")) is True
    assert settings.doc is None


def test_worker_gate_fail_closed():
    assert ops.background_workers_enabled(
        {"WEB_CONCURRENCY": "junk"})[0] is False
    assert ops.background_workers_enabled(
        {"WEB_CONCURRENCY": "0"})[0] is False
    assert ops.background_workers_enabled({})[0] is True
    assert ops.background_workers_enabled(
        {"BACKGROUND_WORKER_MODE": "leader",
         "WEB_CONCURRENCY": "junk"})[0] is True


# --------------------------------------------------------------- P3
def test_ai_report_partial_pricing_and_malformed_tokens():
    events = [
        {"operation": "a", "provider": "grok", "model": "m1",
         "status": "success", "prompt_tokens": 1000,
         "completion_tokens": 500, "duration_ms": 10,
         "created_at": "2026-12-10T00:00:00+00:00"},
        {"operation": "b", "provider": "gemini", "model": "m2",
         "status": "success", "prompt_tokens": "bad",
         "completion_tokens": -5, "duration_ms": None,
         "created_at": "2026-12-10T00:00:00+00:00"},
    ]
    prices = load_prices('{"grok": {"input_per_1m": 1, "output_per_1m": 2}}')
    report = aggregate_events(events, days=30, prices=prices,
                              truncated=True)
    totals = report["totals"]
    assert totals["partial_pricing"] is True
    assert totals["pricing_coverage"] == 0.5
    assert totals["priced_requests"] == 1
    assert totals["unpriced_requests"] == 1
    assert totals["malformed_events"] == 1
    assert totals["total_tokens"] == 1500  # malformed clamped to 0
    assert report["truncated"] is True


def test_locations_cache_stats_requires_admin():
    routes = [r for r in all_routes(server.app)
              if getattr(r, "path", "") == "/api/locations/cache/stats"]
    assert len(routes) == 1
    deps = [d.call for d in routes[0].dependant.dependencies]
    assert server.require_admin in deps


def test_cron_secret_header_only(monkeypatch):
    monkeypatch.setenv("CRON_SECRET", "s3cret")
    req = SimpleNamespace(headers={},
                          query_params={"secret": "s3cret"})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(server.cron_daily_digest(req))
    assert exc.value.status_code == 403
    req2 = SimpleNamespace(headers={},
                           query_params={"secret": "s3cret"})
    with pytest.raises(HTTPException):
        asyncio.run(server.cron_platform_monitoring(req2))


def test_jwt_secret_min_length_in_prod(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setattr(server, "JWT_SECRET", "short-but-not-default")
    monkeypatch.setattr(server, "ADMIN_PASSWORD", "x" * 40)
    with pytest.raises(RuntimeError, match="min 32"):
        server._assert_no_known_secret_defaults()
    monkeypatch.setattr(server, "JWT_SECRET", "x" * 40)
    server._assert_no_known_secret_defaults()  # no raise


def test_global_exception_handler_wired():
    handler = server.app.exception_handlers.get(Exception)
    assert handler is server._global_exception_handler


def test_finance_panel_removed_no_stripe_copy_in_admin():
    # S06 no-payments contract: the finance panel is gone entirely,
    # and no admin surface may carry stale payment-provider copy.
    admin_dir = ROOT / "frontend/src/components/admin"
    assert not (admin_dir / "FinancePanel.js").exists()
    surfaces = [ROOT / "frontend/src/pages/AdminPage.js",
                *sorted(admin_dir.glob("*.js"))]
    for path in surfaces:
        src = path.read_text(encoding="utf-8")
        assert "FinancePanel" not in src, path.name
        assert "Stripe" not in src, path.name


def test_ai_panel_renders_truncation_and_partial():
    src = (ROOT / "frontend/src/components/admin/AIProvidersPanel.js") \
        .read_text(encoding="utf-8")
    assert "usage.truncated" in src
    assert "partial_pricing" in src
