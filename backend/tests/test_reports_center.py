"""Reports center: every section computed from live collections."""
import asyncio

import pytest

import server


class _Cursor:
    def __init__(self, rows):
        self.rows = list(rows)

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows]


class _Collection:
    def __init__(self, rows=()):
        self.rows = [dict(r) for r in rows]

    def _match(self, doc, flt):
        def _get(d, key):
            cur = d
            for part in key.split("."):
                if not isinstance(cur, dict):
                    return None
                cur = cur.get(part)
            return cur
        for k, v in (flt or {}).items():
            if k == "$or":
                if not any(self._match(doc, sub) for sub in v):
                    return False
                continue
            if k == "$and":
                if not all(self._match(doc, sub) for sub in v):
                    return False
                continue
            if isinstance(v, dict) and "$in" in v:
                if _get(doc, k) not in v["$in"]:
                    return False
            elif isinstance(v, dict) and "$gte" in v:
                if not (str(_get(doc, k) or "") >= str(v["$gte"])):
                    return False
            elif _get(doc, k) != v:
                return False
        return True

    def aggregate(self, pipeline):
        rows = list(self.rows)
        group_field = None
        date_mode = False
        for stage in pipeline:
            if "$match" in stage:
                rows = [r for r in rows if self._match(r, stage["$match"])]
            if "$group" in stage:
                gid = stage["$group"]["_id"]
                if gid == "$date":
                    date_mode = True
                else:
                    group_field = gid.lstrip("$")
        if date_mode:
            out = {}
            for r in rows:
                d = str(r.get("created_at") or "")[:10]
                out[d] = out.get(d, 0) + 1
            return _Cursor([{"_id": k, "count": v} for k, v in sorted(out.items())])
        out = {}
        for r in rows:
            key = r.get(group_field)
            out[key] = out.get(key, 0) + 1
        return _Cursor([{"_id": k, "count": v} for k, v in out.items()])

    async def count_documents(self, flt):
        return len([r for r in self.rows if self._match(r, flt)])


class _DB:
    def __init__(self):
        recent = "2999-01-01T00:00:00+00:00"
        self.analytics_events = _Collection([
            {"event": "page_view", "created_at": recent},
            {"event": "page_view", "created_at": recent},
            {"event": "listing_view", "created_at": recent},
            {"event": "coins_spent", "created_at": recent},
        ])
        self.messages = _Collection([{"ts": recent}, {"ts": recent}, {"ts": "2000-01-01"}])
        self.conversations = _Collection([{"id": "c1"}, {"id": "c2"}])
        self.support_tickets = _Collection([{"status": "open"}, {"status": "open"}, {"status": "closed"}])
        self.buy_requests = _Collection([{"status": "open"}, {"status": "completed"}])
        self.listings = _Collection([{"moderation": "pending"}, {"moderation": "approved"}, {"moderation": "approved"}])
        self.notifications = _Collection([{"read": True}, {"read": True}, {"read": True}, {"read": False}])
        self.admin_logs = _Collection([
            {"action": "listing_approve", "ts": recent},
            {"action": "listing_approve", "ts": recent},
            {"action": "listing_reject", "ts": recent},
        ])
        self.listing_questions = _Collection([
            {"status": "pending", "country_code": "SA"},
            {"status": "approved", "country_code": "SA",
             "answer": {"status": "pending"}},
        ])
        self.reports = _Collection([
            {"target_type": "listing_question", "status": "open",
             "country_code": "SA"},
            {"target_type": "listing", "status": "open"},
        ])
        self.users = _Collection([{"created_at": recent, "verified": True}, {"created_at": recent, "verified": False}])


@pytest.fixture()
def db(monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    return fake


def test_reports_center_payload(db):
    out = asyncio.run(server.admin_reports_center(14))
    assert out["activity"]["by_event"] == {"page_view": 2, "listing_view": 1, "coins_spent": 1}
    assert out["activity"]["total_events"] == 4
    assert out["activity"]["daily"] == [{"date": "2999-01-01", "events": 4}]
    assert out["messaging"] == {"messages_total": 3, "messages_in_period": 2, "conversations_total": 2}
    assert out["support"] == {"by_status": {"open": 2, "closed": 1}, "total": 3}
    assert out["buy_requests"]["total"] == 2
    assert out["notifications"] == {"sent": 4, "read": 3, "read_rate": 75.0}
    assert out["moderation"]["by_status"]["pending"] == 1
    assert out["moderation"]["approvals_in_period"] == 2
    assert out["moderation"]["rejections_in_period"] == 1
    assert out["users"] == {"new_in_period": 2, "verified": 1}
    assert out["public_replies"] == {"pending_questions": 1,
                                      "pending_answers": 1,
                                      "open_reports": 1}
