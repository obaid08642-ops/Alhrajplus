"""Remaining-items A: saved-search alerts + car-document expiry sweep.

Fake-db tests (no Mongo, no server import for the logic) plus a wiring
guard that server.py actually calls the dispatch from the publish
paths and the worker — the original defect was a stored promise with
no sender, so the guard locks the sender's call sites.
"""
import asyncio
import copy
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import alert_dispatch as ad
import notification_i18n as notif


def run(coro):
    return asyncio.run(coro)


# ----------------------------------------------------------------------
# Minimal Mongo fake: equality, $ne/$in/$exists/$gte/$lte, $or, dotted
# keys, sort/limit/to_list, update_one $set.
# ----------------------------------------------------------------------
_MISSING = object()


def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return _MISSING
        cur = cur[part]
    return cur


def _match(doc, query):
    for key, cond in query.items():
        if key == "$or":
            if not any(_match(doc, sub) for sub in cond):
                return False
            continue
        value = _get(doc, key)
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$exists":
                    if (value is not _MISSING) != bool(arg):
                        return False
                elif op == "$ne":
                    if value is not _MISSING and value == arg:
                        return False
                elif op == "$in":
                    if value is _MISSING or value not in arg:
                        return False
                elif op == "$gte":
                    if value is _MISSING or value < arg:
                        return False
                elif op == "$lte":
                    if value is _MISSING or value > arg:
                        return False
                else:  # pragma: no cover - fake completeness guard
                    raise AssertionError(f"fake db: unsupported op {op}")
        elif value is _MISSING or value != cond:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction=1):
        self.rows.sort(key=lambda r: (r.get(key) is None, r.get(key) or ""),
                       reverse=direction < 0)
        return self

    def limit(self, n):
        self.rows = self.rows[:n]
        return self

    async def to_list(self, length=None):
        return copy.deepcopy(self.rows[:length])


class _Coll:
    def __init__(self, rows=()):
        self.rows = [copy.deepcopy(r) for r in rows]

    def find(self, query, projection=None):
        return _Cursor([r for r in self.rows if _match(r, query)])

    async def find_one(self, query, projection=None):
        for row in self.rows:
            if _match(row, query):
                return copy.deepcopy(row)
        return None

    async def update_one(self, query, update):
        for row in self.rows:
            if _match(row, query):
                for key, value in (update.get("$set") or {}).items():
                    parts = key.split(".")
                    cur = row
                    for part in parts[:-1]:
                        cur = cur.setdefault(part, {})
                    cur[parts[-1]] = copy.deepcopy(value)
                return type("R", (), {"modified_count": 1})()
        return type("R", (), {"modified_count": 0})()


class _DB:
    def __init__(self, **colls):
        for name in ("saved_searches", "listings", "users", "user_cars"):
            setattr(self, name, _Coll(colls.get(name, ())))


class _Notify:
    """Records notifications; dedupe_key collision returns False,
    mirroring _send_user_notification + the unique index."""

    def __init__(self):
        self.sent = []
        self._seen = set()

    async def __call__(self, user_id, **kwargs):
        dedupe = (kwargs.get("extra_data") or {}).get("dedupe_key")
        if dedupe and (user_id, dedupe) in self._seen:
            return False
        self._seen.add((user_id, dedupe))
        self.sent.append({"user_id": user_id, **kwargs})
        return True


def _listing(**over):
    base = {
        "id": "L1", "user_id": "seller", "title": "تويوتا كامري 2022",
        "description": "حالة ممتازة", "price": 80000, "currency": "ر.س",
        "category": "cars", "subcategory": "cars_used",
        "country_code": "SA", "city": "الرياض", "city_id": "riyadh",
        "location_id": "riyadh-north",
        "location_path_ids": ["sa-riyadh-region", "riyadh", "riyadh-north"],
        "custom_fields": {"brand": "toyota", "transmission": "أوتوماتيك",
                          "year": 2022},
        "status": "active", "moderation": "approved",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    base.update(over)
    return base


def _saved(**over):
    base = {
        "id": "S1", "user_id": "buyer", "q": "كامري", "category": "cars",
        "city": None, "city_id": None, "location_id": None,
        "region_id": None, "district_id": None, "country_code": "SA",
        "min_price": 50000, "max_price": 90000, "custom_fields": {},
        "alerts_enabled": True, "created_at": "2026-01-01T00:00:00+00:00",
    }
    base.update(over)
    return base


def _users(*specs):
    return [{"id": uid, "country_code": cc, "banned": banned}
            for uid, cc, banned in specs]


# ----------------------------------------------------------------------
# Pure matching
# ----------------------------------------------------------------------
def test_saved_search_matches_filters():
    listing = _listing()
    assert ad.saved_search_matches(_saved(), listing)
    # q phrase must appear in the normalized blob
    assert not ad.saved_search_matches(_saved(q="هيونداي"), listing)
    # Arabic spelling variants normalize (ة/ه, ى/ي)
    assert ad.saved_search_matches(_saved(q="كامري"), listing)
    # category / subcategory
    assert not ad.saved_search_matches(_saved(category="phones"), listing)
    assert not ad.saved_search_matches(
        _saved(subcategory="cars_new"), listing)
    # price bounds inclusive, outside fails
    assert ad.saved_search_matches(_saved(min_price=80000, max_price=80000),
                                   listing)
    assert not ad.saved_search_matches(_saved(max_price=79999), listing)
    assert not ad.saved_search_matches(_saved(), _listing(price=None))
    # location: city ancestor matches, other city does not; name fallback
    assert ad.saved_search_matches(_saved(city_id="riyadh"), listing)
    assert not ad.saved_search_matches(_saved(city_id="jeddah"), listing)
    assert ad.saved_search_matches(_saved(city="الرياض"), listing)
    assert not ad.saved_search_matches(_saved(city="جدة"), listing)
    # custom fields: legacy stored value, any-of list, numeric range
    assert ad.saved_search_matches(
        _saved(custom_fields={"transmission": "automatic"}), listing)
    assert ad.saved_search_matches(
        _saved(custom_fields={"brand": ["hyundai", "toyota"]}), listing)
    assert not ad.saved_search_matches(
        _saved(custom_fields={"brand": "hyundai"}), listing)
    assert ad.saved_search_matches(
        _saved(custom_fields={"year": {"min": 2020, "max": 2023}}), listing)
    assert not ad.saved_search_matches(
        _saved(custom_fields={"year": {"min": 2023}}), listing)


def test_listing_is_public_policy():
    assert ad.listing_is_public(_listing())
    assert ad.listing_is_public(_listing(moderation=None))  # legacy
    assert not ad.listing_is_public(_listing(moderation="pending"))
    assert not ad.listing_is_public(_listing(moderation="rejected"))
    assert not ad.listing_is_public(_listing(status="paused"))
    assert not ad.listing_is_public(_listing(status="expired"))
    assert not ad.listing_is_public(_listing(is_demo=True))
    past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    assert not ad.listing_is_public(_listing(expires_at=past))


# ----------------------------------------------------------------------
# Dispatch
# ----------------------------------------------------------------------
def _db_with(saved_rows, listing=None, users=None):
    return _DB(
        saved_searches=saved_rows,
        listings=[listing or _listing()],
        users=users if users is not None else _users(
            ("buyer", "SA", False), ("seller", "SA", False)))


def test_dispatch_notifies_matching_owner_once():
    notify = _Notify()
    db = _db_with([_saved()])
    counts = run(ad.dispatch_saved_search_alerts(
        db, _listing(), notify, price_text="80,000 ر.س"))
    assert counts == {"matched": 1, "sent": 1, "duplicates": 0, "skipped": 0}
    (note,) = notify.sent
    assert note["user_id"] == "buyer"
    assert note["template"] == "saved_search_match"
    assert note["url"] == "/listing/L1"
    assert note["extra_data"]["dedupe_key"] == "saved_search:S1:L1"
    assert note["extra_data"]["country_code"] == "SA"
    # stamp written for the sweep fallback
    assert db.listings.rows[0][ad.STAMP_FIELD]
    # Re-dispatch (hook + sweep overlap / retry): idempotent per pair.
    counts = run(ad.dispatch_saved_search_alerts(db, _listing(), notify))
    assert counts["sent"] == 0 and counts["duplicates"] == 1
    assert len(notify.sent) == 1


def test_dispatch_exclusions():
    notify = _Notify()
    db = _db_with([
        _saved(id="own", user_id="seller"),                # own listing
        _saved(id="off", user_id="buyer", alerts_enabled=False),
        _saved(id="eg", user_id="buyer2", country_code="EG"),  # other country
        _saved(id="nomatch", user_id="buyer3", q="هيونداي"),
        _saved(id="wrongcat", user_id="buyer4", category="phones"),
    ], users=_users(("buyer", "SA", False), ("buyer2", "EG", False),
                    ("buyer3", "SA", False), ("buyer4", "SA", False),
                    ("seller", "SA", False)))
    counts = run(ad.dispatch_saved_search_alerts(db, _listing(), notify))
    assert counts["sent"] == 0 and notify.sent == []


def test_dispatch_pending_listing_never_alerts():
    notify = _Notify()
    listing = _listing(moderation="pending")
    db = _db_with([_saved()], listing=listing)
    counts = run(ad.dispatch_saved_search_alerts(db, listing, notify))
    assert counts["sent"] == 0 and notify.sent == []
    # No stamp: approval later must still alert via hook/sweep.
    assert ad.STAMP_FIELD not in db.listings.rows[0]


def test_dispatch_country_isolation_and_banned():
    notify = _Notify()
    db = _db_with(
        [_saved(id="moved", user_id="moved"),
         _saved(id="banned", user_id="banned"),
         _saved(id="ok", user_id="buyer")],
        users=_users(("moved", "EG", False), ("banned", "SA", True),
                     ("buyer", "SA", False), ("seller", "SA", False)))
    counts = run(ad.dispatch_saved_search_alerts(db, _listing(), notify))
    assert counts["sent"] == 1
    assert [n["user_id"] for n in notify.sent] == ["buyer"]


def test_dispatch_cap_per_listing():
    notify = _Notify()
    saved = [_saved(id=f"S{i}", user_id=f"u{i}") for i in range(10)]
    users = _users(*[(f"u{i}", "SA", False) for i in range(10)],
                   ("seller", "SA", False))
    db = _db_with(saved, users=users)
    counts = run(ad.dispatch_saved_search_alerts(
        db, _listing(), notify, cap=3))
    assert counts["matched"] == 10 and counts["sent"] == 3
    assert len(notify.sent) == 3


def test_sweep_fallback_recent_unstamped_only():
    notify = _Notify()
    now = datetime.now(timezone.utc)
    recent = _listing(id="L-recent")
    old = _listing(id="L-old",
                   created_at=(now - timedelta(days=10)).isoformat())
    stamped = _listing(id="L-stamped",
                       **{ad.STAMP_FIELD: now.isoformat()})
    pending = _listing(id="L-pending", moderation="pending")
    db = _DB(saved_searches=[_saved()],
             listings=[recent, old, stamped, pending],
             users=_users(("buyer", "SA", False), ("seller", "SA", False)))
    totals = run(ad.sweep_saved_search_alerts(db, notify, now=now))
    assert totals["listings"] == 1  # pending/old/stamped excluded in query
    assert totals["sent"] == 1
    assert notify.sent[0]["extra_data"]["listing_id"] == "L-recent"
    # Second sweep: stamped now, nothing left to do.
    totals = run(ad.sweep_saved_search_alerts(db, notify, now=now))
    assert totals["sent"] == 0 and len(notify.sent) == 1


# ----------------------------------------------------------------------
# Car-document reminders
# ----------------------------------------------------------------------
TODAY = date(2026, 12, 10)


def _car(**over):
    base = {
        "id": "C1", "user_id": "owner", "country_code": "SA",
        "brand": "toyota", "model": "camry", "year": 2021,
        "documents": {
            "registration": {"expiry": "2027-06-01"},   # far future
            "inspection": {"expiry": "2026-12-25"},     # 15 days -> 30
            "insurance": {"expiry": "2026-12-15"},      # 5 days -> 7
        },
    }
    base.update(over)
    return base


def test_due_document_reminders_thresholds():
    due = {(k, t) for k, _e, t, _d in ad.due_document_reminders(_car(), TODAY)}
    assert due == {("inspection", "30"), ("insurance", "7")}
    # Expired within grace -> expired; long expired -> silent.
    car = _car(documents={"registration": {"expiry": "2026-12-01"},
                          "insurance": {"expiry": "2025-01-01"}})
    due = ad.due_document_reminders(car, TODAY)
    assert [(k, t) for k, _e, t, _d in due] == [("registration", "expired")]
    # Already sent for this expiry+threshold -> excluded; the next
    # threshold still fires when its window arrives.
    car = _car(document_reminders_sent={
        "inspection": {"expiry": "2026-12-25", "thresholds": ["30"]}})
    due = {(k, t) for k, _e, t, _d in ad.due_document_reminders(car, TODAY)}
    assert due == {("insurance", "7")}
    later = date(2026, 12, 20)  # inspection now 5 days out
    due = {(k, t) for k, _e, t, _d in ad.due_document_reminders(car, later)}
    assert ("inspection", "7") in due
    # Renewed expiry re-arms.
    car = _car(documents={"insurance": {"expiry": "2026-12-20"}},
               document_reminders_sent={
                   "insurance": {"expiry": "2025-12-20",
                                 "thresholds": ["30", "7", "expired"]}})
    assert [(k, t) for k, _e, t, _d in
            ad.due_document_reminders(car, TODAY)] == [("insurance", "30")]


def test_car_sweep_sends_once_and_stamps():
    notify = _Notify()
    db = _DB(user_cars=[_car()],
             users=_users(("owner", "SA", False)))
    counts = run(ad.sweep_car_document_reminders(db, notify, today=TODAY))
    assert counts == {"cars": 1, "sent": 2, "duplicates": 0, "skipped": 0}
    by_doc = {n["extra_data"]["document"]: n for n in notify.sent}
    assert by_doc["inspection"]["extra_data"]["dedupe_key"] == \
        "car_doc:C1:inspection:2026-12-25:30"
    assert by_doc["insurance"]["params"]["days"] == 5
    assert all(n["url"] == "/my-cars" for n in notify.sent)
    assert all(n["template"] == "car_document_expiring" for n in notify.sent)
    # Dedupe field stamped on the car.
    sent = db.user_cars.rows[0]["document_reminders_sent"]
    assert sent["inspection"] == {"expiry": "2026-12-25", "thresholds": ["30"]}
    assert sent["insurance"] == {"expiry": "2026-12-15", "thresholds": ["7"]}
    # Re-sweep same day: nothing re-sent.
    counts = run(ad.sweep_car_document_reminders(db, notify, today=TODAY))
    assert counts["sent"] == 0 and len(notify.sent) == 2
    # Later: inspection enters its 7-day window and insurance (expiry
    # 2026-12-15) is now expired — exactly those two, nothing repeated.
    counts = run(ad.sweep_car_document_reminders(
        db, notify, today=date(2026, 12, 20)))
    assert counts["sent"] == 2
    keys = {n["extra_data"]["dedupe_key"] for n in notify.sent}
    assert "car_doc:C1:inspection:2026-12-25:7" in keys
    assert "car_doc:C1:insurance:2026-12-15:expired" in keys


def test_car_sweep_expired_template_and_isolation():
    notify = _Notify()
    expired_car = _car(id="C-exp", documents={
        "registration": {"expiry": "2026-12-05"}})
    moved_car = _car(id="C-moved", user_id="moved")
    banned_car = _car(id="C-banned", user_id="banned")
    db = _DB(user_cars=[expired_car, moved_car, banned_car],
             users=_users(("owner", "SA", False), ("moved", "EG", False),
                          ("banned", "SA", True)))
    counts = run(ad.sweep_car_document_reminders(db, notify, today=TODAY))
    assert counts["sent"] == 1
    (note,) = notify.sent
    assert note["user_id"] == "owner"
    assert note["template"] == "car_document_expired"
    assert note["extra_data"]["threshold"] == "expired"


# ----------------------------------------------------------------------
# i18n + wiring guard
# ----------------------------------------------------------------------
def test_new_templates_all_six_languages():
    for template in ("saved_search_match", "car_document_expiring",
                     "car_document_expired"):
        assert sorted(notif.TEMPLATES[template]) == sorted(notif.LANGUAGES)
        for lang in notif.LANGUAGES:
            title, body = notif.render(
                template, lang, query="كامري", title="كامري 2022",
                price="80,000", car="toyota camry 2021",
                document=notif.CAR_DOCUMENT_LABELS["insurance"][lang],
                days=5, expiry="2026-12-15")
            assert title and body and "{" not in title + body
    for key in ad.DOCUMENT_KEYS:
        assert sorted(notif.CAR_DOCUMENT_LABELS[key]) == sorted(notif.LANGUAGES)


def test_server_wiring_guard():
    server = (Path(__file__).resolve().parent.parent / "server.py") \
        .read_text(encoding="utf-8")
    # Import + publish hooks (create-approved and admin-approve) +
    # worker sweeps + document-label localization must all stay wired.
    assert "import alert_dispatch as _alerts" in server
    assert server.count("_dispatch_saved_search_alerts_bg(doc)") == 1
    assert server.count("_dispatch_saved_search_alerts_bg(item)") == 1
    assert "_alerts.sweep_saved_search_alerts(" in server
    assert "_alerts.sweep_car_document_reminders(" in server
    assert "CAR_DOCUMENT_LABELS" in server
    # Dispatch goes through the existing notification+push path.
    assert "_alerts.dispatch_saved_search_alerts(\n            db, listing, _send_user_notification" in server


def test_date_range_and_malformed_bounds_do_not_break_matching():
    # Date fields save {min, max} ISO bounds (valid at save time and
    # matched as a date range by the run path); the alert matcher
    # must fire for an in-range listing, not silently never alert.
    listing = {"id": "L1", "status": "active", "price": 100,
               "custom_fields": {"event_date": "2026-12-25",
                                 "quantity": 3}}
    saved = {"q": "x", "custom_fields": {
        "event_date": {"min": "2026-12-01", "max": "2026-12-31"}}}
    assert ad.saved_search_matches(saved, listing, blob="x") is True
    saved["custom_fields"]["event_date"] = {"min": "2027-01-01"}
    assert ad.saved_search_matches(saved, listing, blob="x") is False
    # One malformed legacy row must not crash the fan-out for every
    # other recipient; it simply never matches.
    for bad in ({"q": "x", "min_price": "abc"},
                {"q": "x", "max_price": float("nan")},
                {"q": "x", "custom_fields": {"quantity": {"min": [1]}}},
                {"q": "x", "custom_fields": {
                    "event_date": {"max": "abc"}}}):
        assert ad.saved_search_matches(bad, listing, blob="x") is False
    # Numeric ranges keep working, string bounds included.
    ok = {"q": "x", "custom_fields": {"quantity": {"min": "1", "max": "5"}}}
    assert ad.saved_search_matches(ok, listing, blob="x") is True
