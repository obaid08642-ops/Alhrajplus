"""Phase 5 slice 5B: honest trust tiers, expiry lifecycle, map search,
masked-number stub. Pure logic + fake-db worker/renew/map."""
import asyncio
import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import masked_numbers
import notification_i18n
import server
import trust_lifecycle as tl
from search_engine import public_listing_filter

# Wall-clock anchored: fixtures feed public_listing_filter, which
# compares expires_at/auction_end_at against real now — a fixed
# calendar NOW turned these tests into time bombs (map + masked-call
# 404s once NOW+2d passed). All assertions are relative to NOW.
NOW = datetime.now(timezone.utc)


def run(coro):
    return asyncio.run(coro)


# ---------------------------------------------------------------- trust

def test_new_account_no_badge_no_free_points():
    t = tl.compute_trust({}, now=NOW)
    assert t["score"] == 0 and t["tier"] == "new" and t["badge"] is False
    assert "phone_verified" in t["next_steps"]


def test_phone_present_but_unverified_earns_nothing():
    # Only the verified flag counts; a stored number is not a signal.
    t = tl.compute_trust({"phone": "0500000000", "trust_score": 100}, now=NOW)
    assert t["score"] == 0 and t["badge"] is False


def test_contact_verified_tier():
    t = tl.compute_trust({"phone_verified": True,
                          "email_verified": True}, now=NOW)
    assert t["score"] == 30
    assert t["tier"] == "contact_verified" and t["badge"] is True


def test_trusted_requires_ratings_and_clean_reports():
    base = {"phone_verified": True, "email_verified": True,
            "identity_verified": True, "age_days": 400,
            "confirmed_deals_count": 10,
            "rating_avg": 5, "rating_count": 20}
    t = tl.compute_trust(base, now=NOW)
    assert t["score"] == 100 and t["tier"] == "trusted"
    assert tl.compute_trust({**base, "open_reports": 1},
                            now=NOW)["tier"] != "trusted"
    assert tl.compute_trust({**base, "rating_count": 2},
                            now=NOW)["tier"] == "established"


def test_open_reports_penalize_and_stay_private():
    t = tl.compute_trust({"phone_verified": True, "open_reports": 2}, now=NOW)
    assert t["score"] == 0  # 20 - 2*10
    pub = tl.public_trust(t)
    assert "open_reports" not in str(pub)
    assert pub["earned"] == ["phone_verified"]


def test_criteria_transparent_for_seller():
    t = tl.compute_trust({"phone_verified": True}, now=NOW)
    keys = {c["key"] for c in t["criteria"]}
    assert keys == {"phone_verified", "email_verified", "identity_verified",
                    "account_age", "completed_listings", "ratings"}
    assert all("max_points" in c for c in t["criteria"])


# -------------------------------------------------------------- lifecycle

def test_lifetimes_by_category_and_config_override():
    assert tl.lifetime_days("food") == 14
    assert tl.lifetime_days("realestate") == 90
    assert tl.lifetime_days("phones") == tl.DEFAULT_LIFETIME_DAYS
    cfg = tl.lifecycle_config({"lifetimes": {"phones": 10},
                               "renew_coins": 5, "reminder_days": 2})
    assert tl.lifetime_days("phones", cfg) == 10
    # Owner model: renew is always free; stored renew_coins ignored.
    assert cfg["renew_coins"] == 0 and cfg["reminder_days"] == 2
    bad = tl.lifecycle_config({"lifetimes": {"phones": 99999},
                               "renew_coins": -3})
    assert tl.lifetime_days("phones", bad) == tl.DEFAULT_LIFETIME_DAYS
    assert bad["renew_coins"] == 0


def test_legacy_backfill_grace_window():
    old = {"category": "phones",
           "created_at": (NOW - timedelta(days=400)).isoformat()}
    assert tl.legacy_expiry(old, NOW) == NOW + timedelta(days=7)
    fresh = {"category": "phones",
             "created_at": (NOW - timedelta(days=1)).isoformat()}
    assert tl.legacy_expiry(fresh, NOW) > NOW + timedelta(days=40)


def test_reminder_and_stale_nudge_rules():
    soon = {"status": "active",
            "expires_at": (NOW + timedelta(days=2)).isoformat()}
    assert tl.needs_expiry_reminder(soon, NOW)
    assert not tl.needs_expiry_reminder(
        {**soon, "expiry_reminded_for": soon["expires_at"]}, NOW)
    far = {"status": "active",
           "expires_at": (NOW + timedelta(days=20)).isoformat()}
    assert not tl.needs_expiry_reminder(far, NOW)
    stale = {"status": "active", "price": 100,
             "created_at": (NOW - timedelta(days=40)).isoformat()}
    assert tl.needs_stale_price_nudge(stale, NOW)
    assert not tl.needs_stale_price_nudge(
        {**stale, "stale_price_nudged_at": NOW.isoformat()}, NOW)
    assert not tl.needs_stale_price_nudge({**stale, "price": 0}, NOW)


def test_discovery_filter_excludes_past_expiry():
    clauses = public_listing_filter()["$and"]
    expiry = [c for c in clauses if "expires_at" in str(c)]
    assert len(expiry) == 1
    # detail filter strips it so direct links still open
    detail = server._detail_listing_filter("SA", {"id": "x"})
    assert not [c for c in detail["$and"] if "expires_at" in str(c)]
    assert detail["$and"][0]["status"]["$in"] == [
        "active", "sold", "paused", "ended", "expired"]


def test_notification_templates_all_languages():
    for tid in ("listing_expiring", "listing_expired", "listing_stale_price"):
        for lang in notification_i18n.LANGUAGES:
            title, body = notification_i18n.render(
                tid, lang, title="X", days=2)
            assert title and body and "{title}" not in body


# ---------------------------------------------------------------- masked

def test_masked_numbers_off_by_default_and_never_fakes():
    cfg = tl.lifecycle_config(None)
    status = masked_numbers.masked_status(cfg, "SA")
    assert status["enabled"] is False and status["available"] is False
    with pytest.raises(masked_numbers.MaskedNumbersUnavailable):
        masked_numbers.masked_call(cfg, country_code="SA", listing_id="L1",
                                   seller_phone="0500")
    # Even flag-on + provider named: no integration ships in 5B.
    cfg2 = tl.lifecycle_config({"masked_numbers": {
        "enabled": True, "provider": "some-cpaas", "countries": ["SA"]}})
    assert masked_numbers.masked_status(cfg2, "SA")["available"] is False
    with pytest.raises(masked_numbers.MaskedNumbersUnavailable):
        masked_numbers.masked_call(cfg2, country_code="SA", listing_id="L1",
                                   seller_phone="0500")


# --------------------------------------------------------------- fake db

def _match(row, flt):
    for key, cond in (flt or {}).items():
        if key == "$or":
            if not any(_match(row, c) for c in cond):
                return False
            continue
        if key == "$and":
            if not all(_match(row, c) for c in cond):
                return False
            continue
        val = row.get(key)
        if isinstance(cond, dict):
            for op, target in cond.items():
                if op == "$exists" and (key in row) != bool(target):
                    return False
                elif op == "$ne" and val == target:
                    return False
                elif op == "$in" and val not in target and not (
                        isinstance(val, list)
                        and any(v in target for v in val)):
                    return False
                elif op == "$nin" and (val in target or (
                        isinstance(val, list)
                        and any(v in target for v in val))):
                    return False
                elif op == "$all" and not (
                        isinstance(val, list)
                        and all(t in val for t in target)):
                    # Unhandled $all previously matched every row, so
                    # map q=جديد leaked the legacy pin.
                    return False
                elif op == "$gt" and not (val is not None and val > target):
                    return False
                elif op == "$gte" and not (val is not None and val >= target):
                    return False
                elif op == "$lt" and not (val is not None and val < target):
                    return False
                elif op == "$lte" and not (val is not None and val <= target):
                    return False
                elif op == "$type" and target == "number" and not (
                        isinstance(val, (int, float))
                        and not isinstance(val, bool)):
                    return False
                elif op == "$not":
                    pattern = getattr(target, "pattern", None) or str(
                        target.get("$regex", "") if isinstance(
                            target, dict) else target)
                    if pattern and re.search(
                            pattern, str(val or ""), re.I):
                        return False
                elif op == "$regex" and target not in str(val or ""):
                    return False
        elif isinstance(val, list):
            if cond not in val:  # multikey equality (search_tokens)
                return False
        elif val != cond:
            return False
    return True


def _agg_expr(row, expr):
    """Evaluate the aggregation expressions _seller_trust_map uses:
    "$field" refs, compound _id documents ({"seller_id": "$seller_id",
    "country_code": "$country_code"} — smoke round 7 reputation
    snapshot), and {"$ifNull": [...]} (round 4 report counting).
    Anything else is a literal. Real Mongo accepts all of these; the
    fake previously assumed _id was always a plain "$field" string and
    crashed with 'dict' object has no attribute 'lstrip', which the
    best-effort trust code swallowed as "no badge"."""
    if isinstance(expr, str) and expr.startswith("$"):
        return row.get(expr[1:])
    if isinstance(expr, dict):
        if "$ifNull" in expr:
            for sub in expr["$ifNull"]:
                val = _agg_expr(row, sub)
                if val is not None:
                    return val
            return None
        return {k: _agg_expr(row, v) for k, v in expr.items()}
    return expr


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def sort(self, key, direction=1):
        if isinstance(key, list):
            key, direction = key[0]
        return _Cursor(sorted(self.rows, key=lambda r: r.get(key) or "",
                              reverse=(direction == -1)))

    def skip(self, n):
        return _Cursor(self.rows[n:])

    def limit(self, n):
        return _Cursor(self.rows[:n])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]

    def __aiter__(self):
        self._it = iter(self.rows)
        return self

    async def __anext__(self):
        try:
            return dict(next(self._it))
        except StopIteration:
            raise StopAsyncIteration


class _Collection:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]

    def find(self, flt=None, proj=None):
        return _Cursor([r for r in self.rows if _match(r, flt)])

    async def find_one(self, flt, proj=None, sort=None):
        rows = self.find(flt).rows
        return dict(rows[0]) if rows else None

    async def count_documents(self, flt):
        return len(self.find(flt).rows)

    async def update_one(self, flt, upd, upsert=False):
        for r in self.rows:
            if _match(r, flt):
                r.update(upd.get("$set", {}))
                for k, v in (upd.get("$inc") or {}).items():
                    r[k] = (r.get(k) or 0) + v
                return type("R", (), {"modified_count": 1})()
        if upsert:
            doc = dict(upd.get("$set", {}))
            doc.update({k: v for k, v in flt.items()
                        if not isinstance(v, dict)})
            self.rows.append(doc)
            return type("R", (), {"modified_count": 1})()
        return type("R", (), {"modified_count": 0})()

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return type("R", (), {"inserted_id": doc.get("id")})()

    def aggregate(self, pipeline):
        rows = self.rows
        for stage in pipeline:
            if "$match" in stage:
                rows = [r for r in rows if _match(r, stage["$match"])]
            elif "$group" in stage:
                spec = stage["$group"]
                groups = {}
                for r in rows:
                    gid = _agg_expr(r, spec["_id"])
                    # Compound _id documents are unhashable; key on items.
                    key = (tuple(sorted(gid.items()))
                           if isinstance(gid, dict) else gid)
                    groups.setdefault(key, (gid, []))[1].append(r)
                out = []
                for gid, members in groups.values():
                    row = {"_id": gid}
                    for field, agg in spec.items():
                        if field == "_id":
                            continue
                        if "$sum" in agg:
                            row[field] = sum(
                                v for v in (_agg_expr(m, agg["$sum"])
                                            for m in members)
                                if isinstance(v, (int, float)))
                        elif "$avg" in agg:
                            vals = [v for v in (_agg_expr(m, agg["$avg"])
                                                for m in members)
                                    if isinstance(v, (int, float))]
                            row[field] = sum(vals) / len(vals) if vals else None
                    out.append(row)
                rows = out
        return _Cursor(rows)


class _DB:
    def __init__(self):
        self.users = _Collection([
            {"id": "seller1", "name": "S", "phone_verified": True,
             "email_verified": True, "verified": False,
             "created_at": (NOW - timedelta(days=200)).isoformat(),
             "coins_balance": 50},
            {"id": "newbie", "name": "N", "phone": "0500",
             "trust_score": 60, "created_at": NOW.isoformat()},
        ])
        # S09: only blind deal-confirmed ratings count.
        self.ratings = _Collection([
            {"seller_id": "seller1", "stars": 5,
             "source": "blind_deal"},
            {"seller_id": "seller1", "stars": 4,
             "source": "blind_deal"},
            {"seller_id": "seller1", "stars": 1},  # legacy: excluded
        ])
        self.deal_confirmations = _Collection()
        self.reports = _Collection()
        self.blocks = _Collection()  # masked-call block gate
        self.settings = _Collection()
        self.coins_ledger = _Collection()
        self.listings = _Collection([
            {"id": "due", "user_id": "seller1", "title": "منتهي",
             "status": "active", "category": "phones", "country_code": "SA",
             "price": 10, "created_at": (NOW - timedelta(days=50)).isoformat(),
             "expires_at": (NOW - timedelta(hours=1)).isoformat(),
             "lat": 24.7, "lng": 46.6, "search_blob": "هاتف"},
            {"id": "soon", "user_id": "seller1", "title": "قريب",
             "status": "active", "category": "phones", "country_code": "SA",
             "price": 10, "created_at": (NOW - timedelta(days=40)).isoformat(),
             "expires_at": (NOW + timedelta(days=2)).isoformat(),
             "lat": 24.8, "lng": 46.7, "search_blob": "هاتف جديد",
             "search_tokens": ["هاتف", "جديد"],
             "search_prefixes": ["هات", "جدي"]},
            {"id": "legacy", "user_id": "seller1", "title": "قديم",
             "status": "active", "category": "phones", "country_code": "SA",
             "price": 10, "created_at": (NOW - timedelta(days=400)).isoformat(),
             "lat": 24.9, "lng": 46.8, "search_blob": "قديم",
             "search_tokens": ["قديم"], "search_prefixes": ["قدي"]},
            {"id": "eg", "user_id": "seller1", "title": "مصري",
             "status": "active", "category": "phones", "country_code": "EG",
             "price": 10, "created_at": NOW.isoformat(),
             "expires_at": (NOW + timedelta(days=30)).isoformat(),
             "lat": 30.0, "lng": 31.2, "search_blob": "هاتف"},
            {"id": "sold1", "user_id": "seller1", "title": "مباع",
             "status": "sold", "category": "phones", "country_code": "SA",
             "created_at": NOW.isoformat()},
        ])


@pytest.fixture()
def fake(monkeypatch):
    db = _DB()
    monkeypatch.setattr(server, "db", db)
    sent = []

    async def capture(user_id, **kw):
        sent.append((user_id, kw))
    monkeypatch.setattr(server, "_send_user_notification", capture)
    monkeypatch.setattr(server, "_cache_invalidate", lambda: None)
    monkeypatch.setattr(server, "_refresh_listing_discovery",
                        lambda *a, **k: None)
    return db, sent


def test_trust_map_badges_only_earned(fake):
    db, _ = fake
    # An open listing report exercises the $ifNull group key; the badge
    # survives one report (penalty applies, tier stays earned).
    db.reports.rows.append(
        {"id": "r1", "target_type": "listing", "target_id": "soon",
         "reported_user_id": "seller1", "status": "open"})
    items = [{"id": "a", "user_id": "seller1"},
             {"id": "b", "user_id": "newbie"}]
    run(server._attach_seller_trust(items))
    assert items[0]["seller_trust"]["tier"] in (
        "contact_verified", "established")
    # Compound (seller_id, country_code) ratings group really counted.
    assert items[0]["seller_trust"]["rating_count"] == 2
    assert "seller_trust" not in items[1]  # stored 60 + phone = no badge


def test_my_trust_next_steps(fake):
    out = run(server.my_trust(user={"id": "newbie"}))
    assert out["tier"] == "new" and out["badge"] is False
    assert "phone_verified" in out["next_steps"]


def test_lifecycle_worker_expires_reminds_backfills(fake):
    db, sent = fake
    counts = run(server._process_listing_lifecycle(NOW))
    assert counts["expired"] == 1
    assert counts["reminded"] == 1
    assert counts["backfilled"] == 1
    by_id = {r["id"]: r for r in db.listings.rows}
    assert by_id["due"]["status"] == "expired"
    assert by_id["legacy"]["expires_at"] == (
        NOW + timedelta(days=7)).isoformat()
    templates = [kw.get("template") for _, kw in sent]
    assert "listing_expired" in templates
    assert "listing_expiring" in templates
    # Idempotent second sweep: no re-expire, no re-remind.
    counts2 = run(server._process_listing_lifecycle(NOW))
    assert counts2["expired"] == 0 and counts2["reminded"] == 0


def test_renew_expired_free_by_default(fake):
    db, _ = fake
    run(server._process_listing_lifecycle(NOW))
    out = run(server.renew_listing("due", body={},
                                   user={"id": "seller1"}))
    assert out["ok"] and out["charged_coins"] == 0
    row = next(r for r in db.listings.rows if r["id"] == "due")
    assert row["status"] == "active" and row["renew_count"] == 1
    assert row["expires_at"] > NOW.isoformat()
    with pytest.raises(HTTPException) as exc:
        run(server.renew_listing("due", body={}, user={"id": "other"}))
    assert exc.value.status_code == 403


def test_renew_free_even_with_legacy_configured_coins(fake):
    db, _ = fake
    db.settings.rows.append({"_key": "site_controls_lifecycle",
                             "value": {"renew_coins": 20}})
    out = run(server.renew_listing(
        "soon", body={"idempotency_key": "k1"}, user={"id": "seller1"}))
    assert out["charged_coins"] == 0  # renew is always free (owner)
    out2 = run(server.renew_listing(
        "soon", body={"idempotency_key": "k1"}, user={"id": "seller1"}))
    assert out2["charged_coins"] == 0


def test_map_search_country_scoped_and_filtered(fake):
    items = run(server.listings_map(country_code="SA", category="phones"))
    ids = {i["id"] for i in items}
    assert ids == {"soon", "legacy"}  # due expired, eg other country
    items = run(server.listings_map(country_code="EG"))
    assert {i["id"] for i in items} == {"eg"}
    items = run(server.listings_map(country_code="SA", q="جديد"))
    assert {i["id"] for i in items} == {"soon"}
    items = run(server.listings_map(country_code="SA", min_lat=24.75,
                                    max_lat=24.85, min_lng=46.0, max_lng=47.0))
    assert {i["id"] for i in items} == {"soon"}


def test_masked_call_endpoint_honest_503(fake):
    with pytest.raises(HTTPException) as exc:
        run(server.masked_call("soon", user={"id": "buyer"}))
    assert exc.value.status_code == 503
    from fastapi import Response
    meta = run(server.lifecycle_meta(Response(), country_code="SA"))
    assert meta["renew_coins"] == 0
    assert meta["masked_numbers"]["available"] is False


# ------------------------------------------------------- closure fixes

def test_renew_never_stacks_and_stays_free(fake):
    db, _ = fake
    db.settings.rows.append({"_key": "site_controls_lifecycle",
                             "value": {"renew_coins": 20}})
    out = run(server.renew_listing("soon", body={}, user={"id": "seller1"}))
    assert out["charged_coins"] == 0  # free even with legacy config
    row = next(r for r in db.listings.rows if r["id"] == "soon")
    first_expiry, first_count = row["expires_at"], row["renew_count"]
    # Double tap / replay without a key: no stacking, still free.
    out2 = run(server.renew_listing("soon", body={}, user={"id": "seller1"}))
    assert out2["charged_coins"] == 0 and out2.get("already_renewed")
    row = next(r for r in db.listings.rows if r["id"] == "soon")
    assert row["expires_at"] == first_expiry
    assert row["renew_count"] == first_count


def test_renew_finished_auction_blocked(fake):
    db, _ = fake
    db.listings.rows.append({
        "id": "auc", "user_id": "seller1", "title": "مزاد", "status": "expired",
        "category": "cars", "country_code": "SA", "listing_format": "auction",
        "auction_end_at": (NOW - timedelta(days=1)).isoformat(),
        "expires_at": (NOW - timedelta(days=1)).isoformat()})
    with pytest.raises(HTTPException) as exc:
        run(server.renew_listing("auc", body={}, user={"id": "seller1"}))
    assert exc.value.status_code == 409


def test_expired_seo_page_honest_noindex(fake):
    db, _ = fake
    row = next(r for r in db.listings.rows if r["id"] == "due")
    row["status"] = "expired"
    found = run(server._find_active_listing_for_seo("due"))
    assert found and found["id"] == "due"  # direct link opens, not 404
    html = server._listing_seo_html(found, "due", "ar")
    assert "هذا الإعلان منتهٍ" in html
    assert 'content="noindex, follow"' in html



def test_huge_or_nonfinite_stored_signals_never_crash_trust():
    huge = 10 ** 400
    for signals in (
        {"rating_avg": huge, "rating_count": 1},
        {"rating_avg": float("inf"), "rating_count": 3},
        {"age_days": float("inf")},
        {"confirmed_deals_count": float("nan")},
        {"confirmed_deals_count": huge},
        {"sold_count": huge},  # S09: raw sold signal ignored
        {"open_reports": float("inf")},
        {"active_count": huge},
    ):
        out = tl.compute_trust(signals, now=NOW)
        assert 0 <= out["score"] <= 100
        assert out["signals"]["rating_avg"] <= 5.0
    # Malformed lifecycle config degrades to defaults, never crashes.
    cfg = tl.lifecycle_config({
        "lifetimes": {"cars": float("inf"), "food": huge},
        "default_lifetime_days": float("nan"),
        "reminder_days": huge,
    })
    assert cfg["lifetimes"]["cars"] == 60
    assert cfg["default_lifetime_days"] == tl.DEFAULT_LIFETIME_DAYS
    assert tl.lifetime_days("cars", {"lifetimes": {"cars": huge},
                                     "default_lifetime_days": 45}) == 365
    # Normal paths unchanged.
    ok = tl.compute_trust({"phone_verified": True, "age_days": 400,
                           "confirmed_deals_count": 10,
                           "rating_avg": 4.5,
                           "rating_count": 10}, now=NOW)
    assert ok["signals"]["rating_avg"] == 4.5
    assert ok["signals"]["sold_count"] == 10
