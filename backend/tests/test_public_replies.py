"""Public Replies (moderated public Q&A): auth, country isolation,
moderation (new/low-trust + spam), masking, rate limits, seller
hide/delete/report, admin queue, notifications and honest SEO reuse.
Fake-db, no Mongo."""
import asyncio
import copy
import inspect
import re
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

import notification_i18n
import public_replies as qa
import server

NOW = datetime.now(timezone.utc)
OLD = (NOW - timedelta(days=400)).isoformat()


def _get(doc, key):
    cur = doc
    for part in key.split("."):
        if not isinstance(cur, dict):
            return None
        cur = cur.get(part)
    return cur


def _match(doc, flt):
    for k, v in (flt or {}).items():
        if k == "$and":
            if not all(_match(doc, sub) for sub in v):
                return False
        elif k == "$or":
            if not any(_match(doc, sub) for sub in v):
                return False
        elif isinstance(v, dict) and any(str(x).startswith("$") for x in v):
            val = _get(doc, k)
            for op, arg in v.items():
                if op == "$exists" and (val is not None) != arg:
                    return False
                if op == "$ne" and val == arg:
                    return False
                if op == "$in" and val not in arg:
                    return False
                if op == "$gte" and not (val is not None and str(val) >= str(arg)):
                    return False
                if op == "$gt" and not (val is not None and str(val) > str(arg)):
                    return False
                if op == "$lt" and not (val is not None and str(val) < str(arg)):
                    return False
                if op == "$not":
                    rx = arg.get("$regex") if isinstance(arg, dict) else None
                    if rx and val is not None and re.search(rx, str(val),
                                                            re.IGNORECASE):
                        return False
        elif _get(doc, k) != v:
            return False
    return True


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction=None):
        # Motor accepts sort("field", 1) and sort([("a", 1), ("b", 1)]);
        # apply keys last-to-first so earlier keys dominate (stable sort).
        pairs = key if isinstance(key, list) else [(key, direction)]
        rows = list(self.rows)
        for field, dirn in reversed(pairs):
            rows.sort(key=lambda r, f=field: str(_get(r, f) or ""),
                      reverse=(dirn == -1))
        return _Cursor(rows)

    def limit(self, n):
        return _Cursor(self.rows[:n])

    def skip(self, n):
        return _Cursor(self.rows[n:])

    async def to_list(self, length=None):
        return [copy.deepcopy(r) for r in self.rows[:length]]

    def __aiter__(self):
        self._it = iter([copy.deepcopy(r) for r in self.rows])
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


class _Result:
    def __init__(self, modified=1):
        self.modified_count = modified
        self.deleted_count = modified


class _Coll:
    def __init__(self, docs=None):
        self.docs = list(docs or [])

    def find(self, flt=None, proj=None):
        return _Cursor([d for d in self.docs if _match(d, flt or {})])

    async def find_one(self, flt=None, proj=None, sort=None):
        rows = [d for d in self.docs if _match(d, flt or {})]
        return copy.deepcopy(rows[0]) if rows else None

    async def insert_one(self, doc):
        self.docs.append(copy.deepcopy(doc))
        return _Result()

    async def update_one(self, flt, update, upsert=False):
        for doc in self.docs:
            if _match(doc, flt):
                for k, v in (update.get("$set") or {}).items():
                    parts = k.split(".")
                    cur = doc
                    for part in parts[:-1]:
                        cur = cur.setdefault(part, {})
                    cur[parts[-1]] = copy.deepcopy(v)
                return _Result(1)
        return _Result(0)

    async def count_documents(self, flt):
        return sum(1 for d in self.docs if _match(d, flt))

    def aggregate(self, pipeline):
        return _Cursor([])


class _DB:
    def __init__(self, moderation_settings=None):
        self.listings = _Coll([
            {"id": "L1", "user_id": "seller", "title": "سيارة للبيع",
             "description": "وصف", "status": "active",
             "moderation": "approved", "country_code": "SA",
             "category": "cars", "city": "الرياض", "price": 50000,
             "currency": "ر.س", "images": [], "created_at": OLD},
            {"id": "L2", "user_id": "seller-eg", "title": "شقة",
             "description": "وصف", "status": "active",
             "moderation": "approved", "country_code": "EG",
             "category": "realestate", "city": "القاهرة", "price": 900000,
             "currency": "ج.م", "images": [], "created_at": OLD},
        ])
        self.users = _Coll([
            {"id": "seller", "name": "بائع", "country_code": "SA",
             "created_at": OLD, "phone_verified": True},
            {"id": "asker", "name": "سائل", "country_code": "SA",
             "created_at": OLD, "phone_verified": True},
            {"id": "asker-eg", "name": "سائل مصري", "country_code": "EG",
             "created_at": OLD, "phone_verified": True},
            {"id": "admin", "name": "مشرف", "country_code": "SA",
             "role": "admin", "created_at": OLD},
        ])
        self.listing_questions = _Coll()
        self.blocks = _Coll()
        self.reports = _Coll()
        self.admin_logs = _Coll()
        self.ratings = _Coll()
        self.settings = _Coll(
            [{"_key": "site_controls_moderation",
              "value": moderation_settings}] if moderation_settings else [])


SELLER = {"id": "seller", "name": "بائع", "country_code": "SA",
          "created_at": OLD, "phone_verified": True}
ASKER = {"id": "asker", "name": "سائل", "country_code": "SA",
         "created_at": OLD, "phone_verified": True}
ADMIN = {"id": "admin", "name": "مشرف", "country_code": "SA", "role": "admin"}


def _run(monkeypatch, coro_fn, db=None):
    db = db or _DB()
    notes = []

    async def fake_notify(user_id, **kwargs):
        notes.append({"user_id": user_id, **kwargs})

    monkeypatch.setattr(server, "db", db)
    monkeypatch.setattr(server, "_send_user_notification", fake_notify)

    async def main():
        result = await coro_fn(db)
        await asyncio.sleep(0.05)  # flush create_task notifications
        return result

    return asyncio.run(main()), db, notes


def _ask(db, text="هل السعر قابل للتفاوض؟", user=None, listing="L1", **kw):
    return server.create_listing_question(
        listing, server.ListingQuestionIn(text=text, **kw),
        user=user or ASKER)


# ------------------------------------------------------------------ pure
def test_masking_links_phones_emails_but_keeps_short_numbers():
    masked, flags = qa.mask_contact_info(
        "تواصل 0551234567 أو https://example.com/x أو a@b.com موديل 2022")
    assert "0551234567" not in masked
    assert "example.com" not in masked and "a@b.com" not in masked
    assert "2022" in masked
    assert "phone_spam" in flags and "external_link" in flags
    masked_ar, _ = qa.mask_contact_info("رقمي ٠٥٥١٢٣٤٥٦٧")
    assert "٠٥٥" not in masked_ar


def test_visibility_matrix():
    pending = {"status": "pending", "asker_id": "a"}
    assert qa.visible_to(pending, "a", "s")
    assert not qa.visible_to(pending, "s", "s")  # seller not bothered pre-moderation
    assert not qa.visible_to(pending, None, "s")
    hidden = {"status": "hidden", "asker_id": "a"}
    assert qa.visible_to(hidden, "s", "s") and qa.visible_to(hidden, "a", "s")
    assert not qa.visible_to(hidden, None, "s")
    assert qa.seo_qa_pairs([{"status": "approved", "text": "س",
                              "answer": {"status": "pending", "text": "ج"}}]) == []


def test_notification_templates_six_languages():
    for template in ("listing_question_new", "listing_question_answered"):
        entry = notification_i18n.TEMPLATES[template]
        assert set(entry) == {"ar", "en", "ur", "hi", "bn", "fr"}
        for lang in entry:
            title, body = notification_i18n.render(
                template, lang, name="ن", text="نص")
            assert title and "نص" in body


# ------------------------------------------------------------------ flow
def test_ask_answer_flow_notifies_both_sides(monkeypatch):
    async def flow(db):
        q = await _ask(db)
        assert q["status"] == "approved" and q["answer"] is None
        a = await server.answer_listing_question(
            q["id"], server.ListingAnswerIn(text="نعم، قابل للتفاوض البسيط"),
            user=SELLER)
        assert a["answer"]["status"] == "approved"
        return q
    q, db, notes = _run(monkeypatch, flow)
    assert [n["user_id"] for n in notes] == ["seller", "asker"]
    assert notes[0]["template"] == "listing_question_new"
    assert notes[1]["template"] == "listing_question_answered"
    assert "focus=questions" in notes[0]["url"]


def test_auth_required_on_mutations():
    for fn in (server.create_listing_question,
               server.answer_listing_question,
               server.hide_listing_question,
               server.delete_listing_question,
               server.report_listing_question):
        dep = inspect.signature(fn).parameters["user"].default
        assert dep.dependency is server.get_current_user


def test_country_isolation_ask_and_answer(monkeypatch):
    eg_asker = {"id": "asker-eg", "name": "س", "country_code": "EG",
                "created_at": OLD, "phone_verified": True}

    async def flow(db):
        # EG asker cannot ask on the SA listing, even naming SA.
        with pytest.raises(HTTPException) as e:
            await server.create_listing_question(
                "L1", server.ListingQuestionIn(text="سؤال؟"),
                country_code="SA", user=eg_asker)
        assert e.value.status_code == 409
        with pytest.raises(HTTPException) as e:
            await _ask(db, user=eg_asker)
        assert e.value.status_code == 404
        # Seller whose active country moved cannot answer until back.
        q = await _ask(db)
        moved = {**SELLER, "country_code": "EG"}
        with pytest.raises(HTTPException) as e:
            await server.answer_listing_question(
                q["id"], server.ListingAnswerIn(text="جواب"), user=moved)
        assert e.value.status_code == 409
    _run(monkeypatch, flow)


def test_seller_cannot_ask_own_or_answer_others(monkeypatch):
    async def flow(db):
        with pytest.raises(HTTPException) as e:
            await _ask(db, user=SELLER)
        assert e.value.status_code == 400
        q = await _ask(db)
        with pytest.raises(HTTPException) as e:
            await server.answer_listing_question(
                q["id"], server.ListingAnswerIn(text="جواب"), user=ASKER)
        assert e.value.status_code == 403
    _run(monkeypatch, flow)


def test_spam_question_pending_masked_and_not_notified(monkeypatch):
    async def flow(db):
        q = await _ask(db, text="كلمني واتساب 0551234567 أو زر https://spam.example.com")
        assert q["status"] == "pending"
        assert "0551234567" not in q["text"]
        assert "spam.example.com" not in q["text"]
        stored = db.listing_questions.docs[0]
        assert "0551234567" not in stored["text"]  # masked before storage
        # Public list hides it; asker sees own pending; seller does not.
        monkeypatch.setattr(server, "get_current_user",
                            _viewer(None))
        pub = await server.list_listing_questions("L1", None, "SA")
        assert pub["items"] == [] and pub["total"] == 0
        monkeypatch.setattr(server, "get_current_user", _viewer(ASKER))
        mine = await server.list_listing_questions("L1", None, "SA")
        assert [i["status"] for i in mine["items"]] == ["pending"]
        monkeypatch.setattr(server, "get_current_user", _viewer(SELLER))
        sellers = await server.list_listing_questions("L1", None, "SA")
        assert sellers["items"] == []
        return q
    _, _, notes = _run(monkeypatch, flow)
    assert notes == []  # pending never notifies


def _viewer(user):
    async def fake(request):
        if user is None:
            raise HTTPException(401, "Not authenticated")
        return user
    return fake


def test_new_low_trust_author_pending_under_site_policy(monkeypatch):
    settings = {"require_review_new_sellers": True,
                "require_phone_verified": True, "min_trust_score": 60}
    new_asker = {"id": "asker", "name": "جديد", "country_code": "SA",
                 "created_at": NOW.isoformat(), "phone_verified": False}

    async def flow(db):
        q = await _ask(db, user=new_asker)
        assert q["status"] == "pending"
        # Admin queue sees it; approving notifies the seller.
        queue = await server.admin_pending_questions()
        assert [i["id"] for i in queue["items"]] == [q["id"]]
        assert queue["items"][0]["pending_target"] == "question"
        await server.admin_approve_question(
            q["id"], server.QuestionModerationIn(target="question"),
            user=ADMIN)
        assert db.listing_questions.docs[0]["status"] == "approved"
    _, _, notes = _run(monkeypatch, flow, db=_DB(settings))
    assert [n["user_id"] for n in notes] == ["seller"]


def test_pending_answer_hidden_until_admin_approves(monkeypatch):
    async def flow(db):
        q = await _ask(db)
        a = await server.answer_listing_question(
            q["id"], server.ListingAnswerIn(
                text="راسلني على https://spam.example.com"), user=SELLER)
        assert a["answer"]["status"] == "pending"
        assert "spam.example.com" not in a["answer"]["text"]
        monkeypatch.setattr(server, "get_current_user", _viewer(None))
        pub = await server.list_listing_questions("L1", None, "SA")
        assert pub["items"][0]["answer"] is None  # asker/public: no answer yet
        queue = await server.admin_pending_questions()
        assert queue["items"][0]["pending_target"] == "answer"
        await server.admin_approve_question(
            q["id"], server.QuestionModerationIn(target="answer"), user=ADMIN)
        pub = await server.list_listing_questions("L1", None, "SA")
        assert pub["items"][0]["answer"]["status"] == "approved"
    _, _, notes = _run(monkeypatch, flow)
    # Seller notified for the question; asker only after answer approval.
    assert [n["user_id"] for n in notes] == ["seller", "asker"]


def test_admin_reject_question_and_answer(monkeypatch):
    async def flow(db):
        q = await _ask(db, text="اشترِ مخدرات من هنا الآن")
        assert q["status"] == "pending"  # banned word
        await server.admin_reject_question(
            q["id"], server.QuestionModerationIn(target="question"),
            user=ADMIN)
        assert db.listing_questions.docs[0]["status"] == "rejected"
        q2 = await _ask(db, text="هل التوصيل متاح؟")
        await server.answer_listing_question(
            q2["id"], server.ListingAnswerIn(text="https://spam.example.com"),
            user=SELLER)
        await server.admin_reject_question(
            q2["id"], server.QuestionModerationIn(target="answer"),
            user=ADMIN)
        assert db.listing_questions.docs[1]["answer"]["status"] == "rejected"
    _run(monkeypatch, flow)


def test_rate_limit_and_idempotent_retry(monkeypatch):
    async def flow(db):
        first = await _ask(db, client_question_id="client-key-1234")
        again = await _ask(db, client_question_id="client-key-1234")
        assert again["id"] == first["id"]
        assert len(db.listing_questions.docs) == 1
        for i in range(qa.QUESTION_RATE_LIMIT - 1):
            await _ask(db, text=f"سؤال إضافي رقم {i}؟")
        with pytest.raises(HTTPException) as e:
            await _ask(db, text="سؤال زائد عن الحد؟")
        assert e.value.status_code == 429
    _run(monkeypatch, flow)


def test_seller_hide_unhide_asker_delete_report(monkeypatch):
    async def flow(db):
        q = await _ask(db)
        await server.answer_listing_question(
            q["id"], server.ListingAnswerIn(text="نعم متاح"), user=SELLER)
        other = {"id": "other", "name": "آخر", "country_code": "SA",
                 "created_at": OLD, "phone_verified": True}
        r = await server.report_listing_question(
            q["id"], server.QuestionReportIn(reason="محتوى مخالف",
                                             target="answer"), user=other)
        dup = await server.report_listing_question(
            q["id"], server.QuestionReportIn(reason="محتوى مخالف",
                                             target="answer"), user=other)
        assert dup["id"] == r["id"] and dup["duplicate"] is True
        assert db.reports.docs[0]["target_type"] == "listing_question_answer"
        assert db.reports.docs[0]["country_code"] == "SA"
        with pytest.raises(HTTPException):
            await server.report_listing_question(
                q["id"], server.QuestionReportIn(reason="بلاغ ذاتي"),
                user=ASKER)
        await server.hide_listing_question(q["id"], user=SELLER)
        monkeypatch.setattr(server, "get_current_user", _viewer(None))
        pub = await server.list_listing_questions("L1", None, "SA")
        assert pub["items"] == [] and pub["total"] == 0
        await server.unhide_listing_question(q["id"], user=SELLER)
        pub = await server.list_listing_questions("L1", None, "SA")
        assert len(pub["items"]) == 1
        with pytest.raises(HTTPException) as e:
            await server.delete_listing_question(q["id"], user=SELLER)
        assert e.value.status_code == 403
        await server.delete_listing_question(q["id"], user=ASKER)
        pub = await server.list_listing_questions("L1", None, "SA")
        assert pub["items"] == []
    _run(monkeypatch, flow)


def test_blocked_relationship_cannot_ask(monkeypatch):
    db = _DB()
    db.blocks.docs.append({"blocker_id": "seller", "blocked_id": "asker"})

    async def flow(db):
        with pytest.raises(HTTPException) as e:
            await _ask(db)
        assert e.value.status_code == 403
    _run(monkeypatch, flow, db=db)


def test_seo_html_and_markdown_only_approved_answered(monkeypatch):
    async def flow(db):
        q = await _ask(db, text="هل يوجد ضمان؟")
        await server.answer_listing_question(
            q["id"], server.ListingAnswerIn(text="ضمان سنة كاملة"),
            user=SELLER)
        await _ask(db, text="سؤال بلا إجابة بعد؟")
        pending = await _ask(db, text="اتصل 0551234567 الآن")
        assert pending["status"] == "pending"
        listing = db.listings.docs[0]
        questions = await server._approved_listing_questions(listing)
        html = server._listing_seo_html(listing, "L1", "ar",
                                        questions=questions)
        assert "أسئلة وأجوبة" in html
        assert "هل يوجد ضمان؟" in html and "ضمان سنة كاملة" in html
        assert "سؤال بلا إجابة بعد؟" in html  # approved, visible
        assert "0551234567" not in html       # pending never renders
        assert '"@type": "FAQPage"' in html
        # FAQ schema carries only the answered pair.
        import json as _json
        ld = _json.loads(html.split(
            '<script type="application/ld+json">')[1].split("</script>")[0])
        faq = next(x for x in ld if x.get("@type") == "FAQPage")
        assert [e["name"] for e in faq["mainEntity"]] == ["هل يوجد ضمان؟"]
        md = server._listing_agent_markdown(listing, "L1", "ar",
                                            questions=questions)
        assert "## أسئلة وأجوبة" in md and "ضمان سنة كاملة" in md
        assert "0551234567" not in md
        # No Q&A at all -> no section, no schema (nothing fabricated).
        bare = server._listing_seo_html(listing, "L1", "ar", questions=[])
        assert "FAQPage" not in bare and 'id="questions"' not in bare
    _run(monkeypatch, flow)


# ---------------------------------------------------------- closure fixes
def test_masking_cctld_subdomain_offsite_handle_and_obfuscation():
    cases = [
        "زر example.sa الآن", "زر example.com.eg", "زر sub.example.com/x",
        "example.com:8080/x", "site example.xyz", "linktr.ee/ahmed",
        "example dot com", "example . com", "ahmed at gmail dot com",
        "واتساب: ahmed_seller123", "whatsapp @ahmed123",
        "راسلني @ahmed_seller", "سناب ahmed123",
        "call 0\u200c551234567",
        "رقمي صفر خمسة خمسة واحد اثنين ثلاثة أربعة خمسة ستة",
    ]
    for text in cases:
        masked, flags = qa.mask_contact_info(text)
        assert flags, text
        for leak in ("example", "ahmed", "551234567", "linktr"):
            assert leak not in masked, (text, masked)
    # Prose and short numbers stay readable.
    masked, flags = qa.mask_contact_info("هل واتساب متاح؟ موديل 2022")
    assert "متاح" in masked and "2022" in masked


def test_masking_unicode_dot_links_and_emails():
    # IDNA label separators (U+3002/U+FF61/U+FF0E/U+2024) resolve
    # like "." in browsers; they must not smuggle a link/e-mail
    # past masking with no flag.
    cases = [
        "زور evil。com/pay", "زور evil｡com/pay", "زور evil．com/pay",
        "زور evil․com/pay", "راسلني ahmed@gmail。com",
        "t。me/scam", "evil。example。com", "زر example.com。sa الآن",
        "example 。 com", "ahmed at gmail 。 com",
    ]
    for text in cases:
        masked, flags = qa.mask_contact_info(text)
        assert "external_link" in flags, text
        for leak in ("evil", "ahmed", "gmail", "example"):
            assert leak not in masked, (text, masked)


def test_pagination_reaches_newer_questions(monkeypatch):
    async def flow(db):
        for i in range(7):
            db.listing_questions.docs.append({
                "id": f"q{i}", "listing_id": "L1", "country_code": "SA",
                "asker_id": "asker", "seller_id": "seller",
                "text": f"سؤال {i}", "status": "approved", "answer": None,
                "created_at": f"2026-01-0{i + 1}T00:00:00+00:00"})
        monkeypatch.setattr(server, "get_current_user", _viewer(None))
        page1 = await server.list_listing_questions("L1", None, "SA",
                                                    limit=3, offset=0)
        assert [i["id"] for i in page1["items"]] == ["q0", "q1", "q2"]
        assert page1["total"] == 7 and page1["has_more"] is True
        page3 = await server.list_listing_questions("L1", None, "SA",
                                                    limit=3, offset=6)
        assert [i["id"] for i in page3["items"]] == ["q6"]
        assert page3["has_more"] is False
    _run(monkeypatch, flow)


def test_answer_edit_cap_bounds_notification_spam(monkeypatch):
    async def flow(db):
        q = await _ask(db)
        for i in range(qa.ANSWER_EDIT_LIMIT):
            await server.answer_listing_question(
                q["id"], server.ListingAnswerIn(text=f"إجابة {i}"),
                user=SELLER)
        with pytest.raises(HTTPException) as e:
            await server.answer_listing_question(
                q["id"], server.ListingAnswerIn(text="إجابة زائدة"),
                user=SELLER)
        assert e.value.status_code == 429
    _, _, notes = _run(monkeypatch, flow)
    asker_notes = [n for n in notes if n["user_id"] == "asker"]
    assert len(asker_notes) == qa.ANSWER_EDIT_LIMIT


def test_hide_delete_country_isolation(monkeypatch):
    async def flow(db):
        q = await _ask(db)
        moved_seller = {**SELLER, "country_code": "EG"}
        moved_asker = {**ASKER, "country_code": "EG"}
        for coro in (
                server.hide_listing_question(q["id"], user=moved_seller),
                server.delete_listing_question(q["id"], user=moved_asker),
                server.delete_listing_answer(q["id"], user=moved_seller)):
            with pytest.raises(HTTPException) as e:
                await coro
            assert e.value.status_code == 409
        # Admin still acts across countries.
        await server.hide_listing_question(q["id"], user=ADMIN)
        await server.unhide_listing_question(q["id"], user=ADMIN)
    _run(monkeypatch, flow)


def test_report_rate_limit(monkeypatch):
    async def flow(db):
        other = {"id": "other", "name": "آخر", "country_code": "SA",
                 "created_at": OLD, "phone_verified": True}
        for i in range(qa.REPORT_RATE_LIMIT):
            db.listing_questions.docs.append({
                "id": f"rq{i}", "listing_id": "L1", "country_code": "SA",
                "asker_id": "asker", "seller_id": "seller", "text": "س",
                "status": "approved", "answer": None,
                "created_at": OLD})
            await server.report_listing_question(
                f"rq{i}", server.QuestionReportIn(reason="مخالف"),
                user=other)
        db.listing_questions.docs.append({
            "id": "rqx", "listing_id": "L1", "country_code": "SA",
            "asker_id": "asker", "seller_id": "seller", "text": "س",
            "status": "approved", "answer": None, "created_at": OLD})
        with pytest.raises(HTTPException) as e:
            await server.report_listing_question(
                "rqx", server.QuestionReportIn(reason="مخالف"), user=other)
        assert e.value.status_code == 429
    _run(monkeypatch, flow)


def test_admin_queue_actionable_only_and_true_total(monkeypatch):
    async def flow(db):
        # Pending answer on a deleted question: not actionable, must
        # not strand in the queue or inflate its depth.
        db.listing_questions.docs.extend([
            {"id": "d1", "listing_id": "L1", "country_code": "SA",
             "asker_id": "asker", "seller_id": "seller", "text": "س",
             "status": "deleted",
             "answer": {"status": "pending", "text": "ج"},
             "created_at": OLD},
            {"id": "h1", "listing_id": "L1", "country_code": "SA",
             "asker_id": "asker", "seller_id": "seller", "text": "س",
             "status": "hidden",
             "answer": {"status": "pending", "text": "ج"},
             "created_at": OLD},
            {"id": "p1", "listing_id": "L1", "country_code": "SA",
             "asker_id": "asker", "seller_id": "seller", "text": "س",
             "status": "pending", "answer": None, "created_at": OLD},
            {"id": "p2", "listing_id": "L1", "country_code": "SA",
             "asker_id": "asker", "seller_id": "seller", "text": "س",
             "status": "approved",
             "answer": {"status": "pending", "text": "ج"},
             "created_at": OLD},
        ])
        queue = await server.admin_pending_questions(limit=1)
        assert queue["total"] == 2  # true depth, not page size
        assert len(queue["items"]) == 1
        full = await server.admin_pending_questions()
        assert {i["id"] for i in full["items"]} == {"p1", "p2"}
    _run(monkeypatch, flow)


def test_admin_queue_offset_pagination_stable_order(monkeypatch):
    async def flow(db):
        # Seven actionable rows: five share one timestamp (id tiebreak
        # decides), two are older/newer; one EG row for the filter.
        base = {"listing_id": "L1", "country_code": "SA",
                "asker_id": "asker", "seller_id": "seller", "text": "س",
                "status": "pending", "answer": None}
        same_ts = "2026-01-02T00:00:00+00:00"
        db.listing_questions.docs.extend([
            {**base, "id": "q-new", "created_at": "2026-01-03T00:00:00+00:00"},
            {**base, "id": "q5", "created_at": same_ts},
            {**base, "id": "q3", "created_at": same_ts},
            {**base, "id": "q1", "created_at": same_ts},
            {**base, "id": "q4", "created_at": same_ts},
            {**base, "id": "q2", "created_at": same_ts},
            {**base, "id": "q-old", "created_at": "2026-01-01T00:00:00+00:00"},
            {**base, "id": "q-eg", "country_code": "EG",
             "listing_id": "L2", "created_at": same_ts},
        ])
        expected = ["q-old", "q-eg", "q1", "q2", "q3", "q4", "q5", "q-new"]
        pages, seen = [], []
        for offset in (0, 3, 6):
            page = await server.admin_pending_questions(limit=3, offset=offset)
            assert page["total"] == 8
            assert page["offset"] == offset and page["limit"] == 3
            pages.append([i["id"] for i in page["items"]])
            seen.extend(pages[-1])
        assert seen == expected  # disjoint, complete, stable order
        assert pages[2] == ["q5", "q-new"]
        first = await server.admin_pending_questions(limit=3, offset=0)
        assert first["has_more"] is True
        last = await server.admin_pending_questions(limit=3, offset=6)
        assert last["has_more"] is False
        # Past-the-end and negative offsets are safe, total stays true.
        past = await server.admin_pending_questions(limit=3, offset=100)
        assert past["items"] == [] and past["total"] == 8
        assert past["has_more"] is False
        neg = await server.admin_pending_questions(limit=3, offset=-5)
        assert [i["id"] for i in neg["items"]] == pages[0]
        assert neg["offset"] == 0
        # Country filter composes with pagination + total.
        eg = await server.admin_pending_questions(
            country_code="EG", limit=3, offset=0)
        assert [i["id"] for i in eg["items"]] == ["q-eg"]
        assert eg["total"] == 1
        sa2 = await server.admin_pending_questions(
            country_code="SA", limit=3, offset=3)
        assert [i["id"] for i in sa2["items"]] == ["q3", "q4", "q5"]
        assert sa2["total"] == 7
        # Limit clamping still applies alongside offset.
        clamped = await server.admin_pending_questions(limit=9999, offset=0)
        assert clamped["limit"] == 200 and len(clamped["items"]) == 8
    _run(monkeypatch, flow)


def test_idempotent_reask_after_delete_and_duplicate_race(monkeypatch):
    async def flow(db):
        q = await _ask(db, client_question_id="client-key-del1")
        await server.delete_listing_question(q["id"], user=ASKER)
        q2 = await _ask(db, client_question_id="client-key-del1")
        assert q2["id"] != q["id"] and q2["status"] == "approved"
        # Concurrent retry losing the unique index returns the winner.
        winner = {"id": "winner", "listing_id": "L1",
                  "country_code": "SA", "asker_id": "asker",
                  "seller_id": "seller", "text": "سؤال؟",
                  "status": "approved", "answer": None,
                  "client_question_id": "client-key-race",
                  "created_at": OLD, "updated_at": OLD}
        orig_insert = db.listing_questions.insert_one

        async def racing_insert(doc):
            db.listing_questions.docs.append(dict(winner))
            raise server.DuplicateKeyError("dup")

        db.listing_questions.insert_one = racing_insert
        try:
            got = await _ask(db, client_question_id="client-key-race")
        finally:
            db.listing_questions.insert_one = orig_insert
        assert got["id"] == "winner"
    _run(monkeypatch, flow)


def test_faq_schema_no_false_inlanguage(monkeypatch):
    async def flow(db):
        q = await _ask(db, text="هل يوجد ضمان؟")
        await server.answer_listing_question(
            q["id"], server.ListingAnswerIn(text="ضمان سنة"), user=SELLER)
        listing = db.listings.docs[0]
        questions = await server._approved_listing_questions(listing)
        html = server._listing_seo_html(listing, "L1", "en",
                                        questions=questions)
        import json as _json
        ld = _json.loads(html.split(
            '<script type="application/ld+json">')[1].split("</script>")[0])
        faq = next(x for x in ld if x.get("@type") == "FAQPage")
        assert "inLanguage" not in faq
    _run(monkeypatch, flow)
