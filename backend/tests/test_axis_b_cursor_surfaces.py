"""Axis B: short-videos keyset cursor (Reels paging past page 1).

Fake Mongo only. The fake applies the (created_at, id) $or clause the
endpoint emits, so a clause that skipped/duplicated tied rows fails.
"""
import asyncio
import copy

import pytest
from fastapi import HTTPException

import server

run = asyncio.run


def _rows():
    # Tied created_at on r3/r2: id tiebreak must carry the chain.
    base = {"country_code": "SA", "status": "active",
            "short_video": {"enabled": True},
            "videos": ["https://cdn.example/v.mp4"],
            "title": "reel", "user_id": "u1"}
    return [{**base, "id": rid, "created_at": ts} for rid, ts in [
        ("r5", "2026-12-12T05:00:00+00:00"),
        ("r4", "2026-12-12T04:00:00+00:00"),
        ("r3", "2026-12-12T03:00:00+00:00"),
        ("r2", "2026-12-12T03:00:00+00:00"),
        ("r1", "2026-12-12T01:00:00+00:00"),
    ]]


def _clause_match(row, clause):
    if "$or" in clause:
        return any(_clause_match(row, c) for c in clause["$or"])
    if "$and" in clause:
        return all(_clause_match(row, c) for c in clause["$and"])
    for key, cond in clause.items():
        if key.startswith("$"):
            continue
        if isinstance(cond, dict) and "$lt" in cond:
            if not str(row.get(key) or "") < cond["$lt"]:
                return False
        elif row.get(key) != cond:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self._rows = rows

    def sort(self, pairs):
        for field, direction in reversed(pairs):
            self._rows.sort(key=lambda r: str(r.get(field) or ""),
                            reverse=direction < 0)
        return self

    def limit(self, n):
        self._rows = self._rows[:n]
        return self

    async def to_list(self, length=None):
        return copy.deepcopy(self._rows[:length])


class _Listings:
    def __init__(self, rows):
        self.rows = rows
        self.queries = []

    def find(self, query, projection=None):
        self.queries.append(query)
        # Only the cursor clause is applied; public-filter clauses are
        # covered by their own suites and every fixture row is public.
        extra = query["$and"][-1]
        rows = self.rows
        for clause in extra.get("$and") or []:
            rows = [r for r in rows if _clause_match(r, clause)]
        return _Cursor(list(rows))


class _Db:
    def __init__(self, rows):
        self.listings = _Listings(rows)


@pytest.fixture()
def fake_db(monkeypatch):
    db = _Db(_rows())
    monkeypatch.setattr(server, "db", db)

    async def no_user(request):
        return None

    async def noop(items, lang="ar"):
        return None

    monkeypatch.setattr(server, "_get_user_from_cookie", no_user)
    monkeypatch.setattr(server, "_attach_card_extras", noop)
    return db


def _feed(**kw):
    return run(server.short_video_feed(None, country_code="SA", **kw))


def test_short_videos_cursor_pages_without_skip_or_dup(fake_db):
    p1 = _feed(limit=2)
    assert [i["id"] for i in p1["items"]] == ["r5", "r4"]
    assert p1["next_cursor"] and p1["total"] is None
    p2 = _feed(limit=2, cursor=p1["next_cursor"])
    assert [i["id"] for i in p2["items"]] == ["r3", "r2"]  # tied ts
    assert p2["next_cursor"]
    p3 = _feed(limit=2, cursor=p2["next_cursor"])
    assert [i["id"] for i in p3["items"]] == ["r1"]
    assert p3["next_cursor"] is None and p3["total"] == 1


def test_short_videos_exact_page_has_no_next_cursor(fake_db):
    out = _feed(limit=5)
    assert len(out["items"]) == 5
    assert out["next_cursor"] is None and out["total"] == 5


def test_short_videos_garbage_cursor_is_400_not_restart(fake_db):
    with pytest.raises(HTTPException) as exc:
        _feed(limit=2, cursor="!!!not-a-cursor!!!")
    assert exc.value.status_code == 400
