"""Smoke round 12 slice B: admin families hardening.

Families: team, analytics, referrals, banned-words, feature-flags,
contact-messages, monitoring, stats, country-overview, theme, logs,
finance, digest. Focus: privilege escalation, authz, audit logging,
raw-doc/secret leaks, destructive guards, idempotency.
"""
import asyncio
import re

import pytest
from fastapi import HTTPException

import server

ADMIN = {"id": "admin-1", "role": "admin", "email": "boss@example.com"}


# ---------------------------------------------------------------- fake db
def _matches(doc, query):
    for key, val in (query or {}).items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in val):
                return False
            continue
        if isinstance(val, dict):
            if "$regex" in val:
                flags = re.IGNORECASE if "i" in val.get("$options", "") else 0
                if not re.search(val["$regex"], str(doc.get(key) or ""), flags):
                    return False
                continue
            if "$nin" in val and doc.get(key) in val["$nin"]:
                return False
            if "$in" in val and doc.get(key) not in val["$in"]:
                return False
            if "$ne" in val and doc.get(key) == val["$ne"]:
                return False
            if "$gte" in val and not (str(doc.get(key) or "") >= str(val["$gte"])):
                return False
            if "$gt" in val and not (str(doc.get(key) or "") > str(val["$gt"])):
                return False
            continue
        if doc.get(key) != val:
            return False
    return True


def _project(doc, proj):
    if not proj:
        return dict(doc)
    included = [k for k, v in proj.items() if v == 1]
    if included:
        return {k: doc[k] for k in included if k in doc}
    return {k: v for k, v in doc.items() if proj.get(k) != 0}


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    def sort(self, key, direction=1):
        if isinstance(key, list):
            key, direction = key[0]
        return _Cursor(sorted(self.rows, key=lambda r: str(r.get(key) or ""),
                              reverse=(direction == -1)))

    def limit(self, n):
        return _Cursor(self.rows[:n])

    def skip(self, n):
        return _Cursor(self.rows[n:])

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Result:
    def __init__(self, matched=0, modified=0, deleted=0):
        self.matched_count = matched
        self.modified_count = modified
        self.deleted_count = deleted


class _Coll:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]
        self.agg_rows = []
        self.agg_pipelines = []

    def find(self, query=None, proj=None):
        return _Cursor([_project(r, proj) for r in self.rows
                        if _matches(r, query)])

    async def find_one(self, query=None, proj=None, sort=None):
        rows = [r for r in self.rows if _matches(r, query)]
        if sort:
            key, direction = sort[0]
            rows.sort(key=lambda r: str(r.get(key) or ""),
                      reverse=(direction == -1))
        return _project(rows[0], proj) if rows else None

    async def count_documents(self, query=None):
        return sum(1 for r in self.rows if _matches(r, query))

    async def update_one(self, query, update, upsert=False):
        for r in self.rows:
            if _matches(r, query):
                before = dict(r)
                r.update(update.get("$set", {}))
                return _Result(1, 0 if r == before else 1)
        if upsert:
            doc = {k: v for k, v in (query or {}).items()
                   if not isinstance(v, dict)}
            doc.update(update.get("$set", {}))
            self.rows.append(doc)
            return _Result(0, 0)
        return _Result(0, 0)

    async def update_many(self, query, update):
        n = 0
        for r in self.rows:
            if _matches(r, query):
                r.update(update.get("$set", {}))
                n += 1
        return _Result(n, n)

    async def insert_one(self, doc):
        self.rows.append(dict(doc))
        return _Result(1, 1)

    async def insert_many(self, docs):
        self.rows.extend(dict(d) for d in docs)
        return _Result(len(docs), len(docs))

    async def delete_one(self, query):
        for i, r in enumerate(self.rows):
            if _matches(r, query):
                del self.rows[i]
                return _Result(1, 1, 1)
        return _Result(0, 0, 0)

    def aggregate(self, pipeline):
        self.agg_pipelines.append(pipeline)
        return _Cursor(self.agg_rows)


class _DB:
    def __init__(self):
        self.users = _Coll()
        self.auth_sessions = _Coll()
        self.settings = _Coll()
        self.admin_logs = _Coll()
        self.referral_events = _Coll()
        self.referral_config = _Coll()
        self.banned_words = _Coll()
        self.contact_messages = _Coll()
        self.monitoring_runs = _Coll()
        self.listings = _Coll()
        self.analytics_events = _Coll()


@pytest.fixture()
def fake_db(monkeypatch):
    db = _DB()
    monkeypatch.setattr(server, "db", db)
    monkeypatch.setattr(server, "BANNED_WORDS", list(server.BANNED_WORDS_SEED))
    server._DIGEST_TEST_LAST.clear()
    return db


def run(coro):
    return asyncio.run(coro)


def raises(status, coro):
    with pytest.raises(HTTPException) as exc:
        run(coro)
    assert exc.value.status_code == status
    return exc.value


def user(uid, role="user", **kw):
    return {"id": uid, "role": role, "email": f"{uid}@example.com",
            "name": uid, "banned": False, "email_verified": True,
            "created_at": "2026-01-01T00:00:00", **kw}


# ------------------------------------------------------------------- team
def test_team_revoke_canonical_owner_blocked(fake_db):
    fake_db.users.rows = [user("admin-1", "admin"),
                          user("owner", "admin", admin_canonical=True)]
    raises(400, server.admin_set_role(
        "owner", server.TeamRoleIn(role="user"), ADMIN))
    assert fake_db.users.rows[1]["role"] == "admin"
    assert fake_db.admin_logs.rows == []


def test_team_grant_banned_blocked_and_noop_is_idempotent(fake_db):
    fake_db.users.rows = [user("admin-1", "admin"),
                          user("bad", banned=True),
                          user("peer", "admin")]
    raises(400, server.admin_set_role(
        "bad", server.TeamRoleIn(role="admin"), ADMIN))
    out = run(server.admin_set_role(
        "peer", server.TeamRoleIn(role="admin"), ADMIN))
    assert out["changed"] is False
    assert fake_db.admin_logs.rows == []  # no false audit rows


def test_team_revoke_kills_sessions_and_audits_previous_role(fake_db):
    fake_db.users.rows = [user("admin-1", "admin"), user("peer", "admin")]
    fake_db.auth_sessions.rows = [
        {"id": "s1", "user_id": "peer", "revoked_at": None},
        {"id": "s2", "user_id": "admin-1", "revoked_at": None}]
    out = run(server.admin_set_role(
        "peer", server.TeamRoleIn(role="user"), ADMIN))
    assert out["changed"] is True
    assert fake_db.auth_sessions.rows[0]["revoked_at"] is not None
    assert fake_db.auth_sessions.rows[1]["revoked_at"] is None
    log = fake_db.admin_logs.rows[0]
    assert log["action"] == "role_revoke"
    assert log["meta"]["previous_role"] == "admin"


def test_grant_by_email_requires_verified_unbanned_unique(fake_db):
    fake_db.users.rows = [
        user("squatter", email="colleague@example.com",
             email_verified=False),
        user("banned1", email="banned@example.com", banned=True),
        user("dup1", email="dup@example.com"),
        user("dup2", email="dup@example.com"),
        user("ok1", email="ok@example.com"),
    ]
    raises(400, server.admin_grant_by_email(
        {"email": "Colleague@Example.com"}, ADMIN))
    raises(400, server.admin_grant_by_email(
        {"email": "banned@example.com"}, ADMIN))
    raises(409, server.admin_grant_by_email(
        {"email": "dup@example.com"}, ADMIN))
    raises(422, server.admin_grant_by_email({"email": "not-an-email"}, ADMIN))
    out = run(server.admin_grant_by_email({"email": "ok@example.com"}, ADMIN))
    assert out["changed"] is True
    again = run(server.admin_grant_by_email({"email": "ok@example.com"}, ADMIN))
    assert again["changed"] is False
    assert len(fake_db.admin_logs.rows) == 1


def test_team_count_is_real_total(fake_db):
    fake_db.users.rows = [user(f"a{i}", "admin") for i in range(205)]
    out = run(server.admin_team())
    assert out["count"] == 205 and len(out["admins"]) == 200


# -------------------------------------------------------------- analytics
def test_visitors_drop_identity_and_strip_path_query(fake_db):
    fake_db.analytics_events.agg_rows = [{
        "_id": "sess1", "last_seen": "2026-12-11T00:00:00",
        "first_seen": "2026-12-11T00:00:00",
        "last_path": "/verify-email?token=SECRET#x",
        "country_code": "SA", "device_type": "mobile", "os": "ios",
        "browser": "safari", "source": "direct", "event_count": 3,
        "duration_ms": 1000}]
    out = run(server.admin_analytics_visitors())
    row = out["sessions"][0]
    assert row["last_path"] == "/verify-email"
    assert "visitor_id" not in row and "user_id" not in row
    raises(422, server.admin_analytics_visitors(country_code="XX"))


def test_breakdown_path_strips_query_before_grouping(fake_db):
    fake_db.analytics_events.agg_rows = [
        {"key": "/listing/1", "events": 2, "sessions": 1, "visitors": 1}]
    run(server.admin_analytics_breakdown(dimension="path"))
    pipeline = str(fake_db.analytics_events.agg_pipelines[0])
    assert "$split" in pipeline and "?" in pipeline


# -------------------------------------------------------------- referrals
def test_referrals_invalid_status_and_projection(fake_db):
    fake_db.referral_events.rows = [{
        "id": "r1", "inviter_code": "ABC", "invitee_id": "u2",
        "status": "rewarded", "reward_points": 100, "reward_coins": 100,
        "country_code": "SA", "created_at": "2026-01-01",
        "reward_transaction_id": "tx-secret", "internal_note": "x"}]
    raises(422, server.admin_referrals(status="bogus"))
    rows = run(server.admin_referrals(status="rewarded"))
    assert "reward_transaction_id" not in rows[0]
    assert "internal_note" not in rows[0]


def test_referral_config_strict_types_and_audit(fake_db):
    fake_db.referral_config.rows = [{
        "id": "default", "reward_points": 100, "enabled": True,
        "updated_by": "someone", "updated_at": "2026-01-01"}]
    got = run(server.admin_referral_config())
    assert "updated_by" not in got
    raises(422, server.update_admin_referral_config(
        {"enabled": "false"}, ADMIN))          # bool("false") trap
    raises(422, server.update_admin_referral_config(
        {"reward_points": True}, ADMIN))
    raises(422, server.update_admin_referral_config(
        {"reward_points": 1.9}, ADMIN))
    raises(422, server.update_admin_referral_config(
        {"reward_points": 100001}, ADMIN))     # refuse, don't clamp
    raises(422, server.update_admin_referral_config({"bogus": 1}, ADMIN))
    raises(422, server.update_admin_referral_config({}, ADMIN))
    noop = run(server.update_admin_referral_config(
        {"reward_points": 100, "enabled": True}, ADMIN))
    assert noop["changed"] is False and fake_db.admin_logs.rows == []
    out = run(server.update_admin_referral_config(
        {"enabled": False}, ADMIN))
    assert out["changed"] is True and out["enabled"] is False
    meta = fake_db.admin_logs.rows[0]["meta"]
    assert meta["previous_enabled"] is True and meta["enabled"] is False


# ----------------------------------------------------------- feature flags
def test_feature_flags_admin_read_fails_closed(fake_db, monkeypatch):
    class _Boom(_Coll):
        async def find_one(self, *a, **kw):
            raise RuntimeError("db down")
    monkeypatch.setattr(fake_db, "settings", _Boom())
    raises(503, server.get_admin_feature_flags(ADMIN))


def test_feature_flags_empty_noop_and_prune_unknown(fake_db):
    fake_db.settings.rows = [{
        "_key": "feature_flags",
        "value": {"image_search": False, "legacy_flag": True},
        "updated_at": "2026-01-01"}]
    raises(422, server.update_admin_feature_flags({"flags": {}}, ADMIN))
    noop = run(server.update_admin_feature_flags(
        {"flags": {"image_search": False}}, ADMIN))
    assert noop["changed"] is False and fake_db.admin_logs.rows == []
    out = run(server.update_admin_feature_flags(
        {"flags": {"image_search": True}}, ADMIN))
    assert out["changed"] is True
    stored = fake_db.settings.rows[0]["value"]
    assert "legacy_flag" not in stored
    assert fake_db.admin_logs.rows[0]["meta"]["previous"] == {
        "image_search": False}


# ------------------------------------------------------------ banned words
def test_banned_words_type_and_substring_guards(fake_db):
    raises(400, server.admin_banned_words_add({"word": 123}, ADMIN))
    raises(400, server.admin_banned_words_add({"word": None}, ADMIN))
    raises(400, server.admin_banned_words_add({"word": "a"}, ADMIN))
    raises(400, server.admin_banned_words_add({"word": "ab\u200bc"}, ADMIN))


def test_banned_words_dedupe_delete_and_last_word_guard(fake_db):
    fake_db.banned_words.rows = [
        {"word": "Drugs", "source": "seed", "ts": "t"},
        {"word": "spamword", "source": "admin", "ts": "t"}]
    dup = run(server.admin_banned_words_add({"word": "drugs"}, ADMIN))
    assert dup["changed"] is False
    assert fake_db.banned_words.rows[0]["source"] == "seed"
    raises(404, server.admin_banned_words_remove("nosuchword", ADMIN))
    out = run(server.admin_banned_words_remove("SPAMWORD", ADMIN))
    assert out["removed"] == 1
    # Final word: deleting it would resurrect the whole seed list.
    raises(409, server.admin_banned_words_remove("drugs", ADMIN))
    actions = [r["action"] for r in fake_db.admin_logs.rows]
    assert actions == ["banned_word_remove"]


def test_banned_words_delete_unknown_does_not_seed(fake_db):
    raises(404, server.admin_banned_words_remove("nosuchword", ADMIN))
    assert fake_db.banned_words.rows == []
    assert fake_db.admin_logs.rows == []


# ------------------------------------------------------------------- theme
def test_theme_validation_and_whitelist_cleanup(fake_db):
    fake_db.settings.rows = [{
        "_key": "theme",
        "value": {**server.DEFAULT_THEME, "primary_color": "url(evil)",
                  "foreign_key": "x" * 5000}}]
    raises(422, server.admin_set_theme(
        server.ThemeIn(primary_color="red;}</style><script>"), ADMIN))
    raises(422, server.admin_set_theme(
        server.ThemeIn(site_name="x" * 500), ADMIN))
    raises(422, server.admin_set_theme(server.ThemeIn(), ADMIN))
    out = run(server.admin_set_theme(
        server.ThemeIn(primary_color="#112233"), ADMIN))
    assert out["primary_color"] == "#112233"
    assert "foreign_key" not in out
    stored = fake_db.settings.rows[0]["value"]
    assert "foreign_key" not in stored


# -------------------------------------------------------------------- logs
def test_admin_log_sanitizes_secrets_at_write_and_read(fake_db):
    run(server._admin_log("admin-1", "test_action", "t1", {
        "api_token": "SECRET", "nested": {"password": "x", "keep": 1},
        "note": "y" * 900}))
    stored = fake_db.admin_logs.rows[0]
    assert "api_token" not in stored["meta"]
    assert stored["meta"]["nested"] == {"keep": 1}
    assert len(stored["meta"]["note"]) == 500
    fake_db.admin_logs.rows.append({
        "id": "old", "admin_id": "a", "action": "legacy",
        "target_id": "t", "meta": {"refresh_token": "SECRET", "ok": 2},
        "ip": "1.2.3.4", "ts": "2026-01-02", "raw_extra": "leak"})
    rows = run(server.admin_list_logs())
    legacy = [r for r in rows if r["id"] == "old"][0]
    assert legacy["meta"] == {"ok": 2}
    assert "raw_extra" not in legacy
    raises(422, server.admin_list_logs(action="bad action!"))


# ---------------------------------------------------------- contact messages
def test_contact_messages_projection_noop_and_audit(fake_db):
    fake_db.contact_messages.rows = [{
        "id": "m1", "subject": "s", "message": "hello",
        "author_email": "a@example.com", "author_name": "A",
        "status": "open", "created_at": "2026-01-01",
        "internal_flag": "secret"}]
    out = run(server.admin_contact_messages())
    assert "internal_flag" not in out["items"][0]
    noop = run(server.admin_contact_message_status(
        "m1", server.ContactStatusIn(status="open"), ADMIN))
    assert noop["changed"] is False and fake_db.admin_logs.rows == []
    done = run(server.admin_contact_message_status(
        "m1", server.ContactStatusIn(status="closed"), ADMIN))
    assert done["changed"] is True
    meta = fake_db.admin_logs.rows[0]["meta"]
    assert meta == {"status": "closed", "previous_status": "open"}


# --------------------------------------------------------------- monitoring
def test_monitoring_projection_and_run_guard(fake_db, monkeypatch):
    fake_db.monitoring_runs.rows = [{
        "id": "m1", "checked_at": "2026-01-01", "status": "healthy",
        "failed_count": 0, "warning_count": 0, "alert_sent": False,
        "recovery_sent": False, "internal": "leak",
        "checks": [{"name": "mongo", "ok": True, "warning": False,
                    "status_code": None, "latency_ms": 1, "detail": "ok",
                    "secret": "x"}]}]

    async def _metrics():
        return {"errors_total": 0}

    async def _summary(db):
        return {"pending": 0, "failed": 0}

    monkeypatch.setattr(server, "_metrics_endpoint", _metrics)
    monkeypatch.setattr(server, "_indexnow_queue_summary", _summary)
    out = run(server.admin_monitoring_status())
    assert "internal" not in out["latest"]
    assert "secret" not in out["latest"]["checks"][0]
    assert "checks" not in out["history"][0]

    async def _run():
        return {"checked_at": "2026-01-02", "status": "degraded",
                "failed_count": 1, "warning_count": 0, "checks": []}

    async def _record(result, notify=True, source=None):
        return {**result, "id": "m2", "alert_sent": False,
                "recovery_sent": False, "internal": "leak"}

    monkeypatch.setattr(server, "_run_platform_monitoring", _run)
    monkeypatch.setattr(server, "_record_monitoring_result", _record)
    result = run(server.admin_run_monitoring(ADMIN))
    assert result["status"] == "degraded" and "internal" not in result
    assert fake_db.admin_logs.rows[0]["meta"]["status"] == "degraded"


# ------------------------------------------------------------------ finance
def test_finance_this_month_is_not_all_time(fake_db):
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    this_month = now.replace(day=1).isoformat()
    fake_db.listings.rows = [
        {"paid": True, "created_at": this_month},
        {"paid": True, "created_at": "2020-01-01T00:00:00+00:00"},
        {"paid": False, "created_at": this_month}]
    out = run(server.admin_finance_summary())
    assert out["this_month_count"] == 1
    assert out["paid_listings_total"] == 2
    assert out["money_holding"] is False


# ------------------------------------------------------------------- digest
def test_digest_test_cooldown(fake_db, monkeypatch):
    calls = []

    async def _send(uid, **kw):
        calls.append(uid)
        return True

    monkeypatch.setattr(server, "send_daily_digest_to", _send)
    assert run(server.admin_test_digest(ADMIN)) == {"sent": True}
    raises(429, server.admin_test_digest(ADMIN))
    assert calls == ["admin-1"]


# --------------------------------------------------------------------- authz
def test_admin_families_require_admin_dependency():
    families = ("team", "analytics", "referrals", "banned-words",
                "feature-flags", "contact-messages", "monitoring",
                "stats", "country-overview", "theme", "logs",
                "finance", "digest")
    seen = set()

    def deps(dependant):
        out = [dependant.call]
        for sub in dependant.dependencies:
            out.extend(deps(sub))
        return out

    for route in server.app.routes:
        path = getattr(route, "path", "")
        for family in families:
            if path.startswith(f"/api/admin/{family}"):
                seen.add(family)
                assert server.require_admin in deps(route.dependant), path
    assert seen == set(families)
