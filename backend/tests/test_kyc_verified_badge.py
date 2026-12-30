"""Task D: KYC verified badge (gated OFF) + public-profile privacy.

Covers: flag-off refusal, consent gate, encrypted-at-rest documents,
masked number (full number never stored), admin queue/decision,
badge only after approval, expiry cap, revoke, consent withdrawal,
retention purge, audit rows, and the public seller profile never
leaking phone/email/contact info from bio/business_hours.
"""
import asyncio
import base64
import os
from datetime import datetime, timedelta, timezone

import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

import kyc_verification as kyc
import notification_i18n
import server


def run(coro):
    return asyncio.run(coro)


NOW = datetime.now(timezone.utc)
# Minimal valid-magic JPEG payload above the 1KB floor.
JPEG = b"\xff\xd8\xff" + b"\x00" * 2000
JPEG_B64 = base64.b64encode(JPEG).decode()

USERS = {
    "u1": {"id": "u1", "name": "Seller One", "country_code": "EG",
           "role": "user", "verified": False},
    "u2": {"id": "u2", "name": "Seller Two", "country_code": "EG",
           "role": "user", "verified": False},
    "admin": {"id": "admin", "name": "Admin", "country_code": "EG",
              "role": "admin", "verified": False},
    "admin2": {"id": "admin2", "name": "Admin Two",
               "country_code": "EG", "role": "admin",
               "verified": False},
}


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setenv("KYC_DOC_ENCRYPTION_KEY", Fernet.generate_key().decode())
    db = AsyncMongoMockClient()["kyc_test"]
    state = {"enabled": True, "notify": [], "admin_log": []}

    async def get_current_user(x_user: str = Header(default="u1")):
        row = await db.users.find_one({"id": x_user}, {"_id": 0})
        return row or dict(USERS[x_user])

    async def require_admin(x_user: str = Header(default="admin")):
        if x_user not in ("admin", "admin2"):
            raise HTTPException(403, "admin only")
        return dict(USERS[x_user])

    async def flag_enabled():
        return state["enabled"]

    async def notify(uid, **kw):
        state["notify"].append((uid, kw))

    async def admin_log(*args, **kw):
        state["admin_log"].append(args)

    app = FastAPI()
    app.include_router(kyc.build_kyc_router(
        db=db, get_current_user=get_current_user, require_admin=require_admin,
        admin_log=admin_log, notify=notify,
        flag_enabled=flag_enabled), prefix="/api")
    run(db.users.insert_many([dict(u) for u in USERS.values()]))
    return TestClient(app), db, state


def submit(client, uid="u1", **over):
    body = {
        "document_type": "national_id",
        "document_number": "29801011234567",
        "doc_expires_on": (NOW + timedelta(days=200)).date().isoformat(),
        "front_image_base64": JPEG_B64,
        "consent": True, "consent_version": kyc.CONSENT_VERSION,
    }
    body.update(over)
    return client.post("/api/users/me/kyc", json=body,
                       headers={"x-user": uid})


def approve(client, sid):
    """S09 two-person rule: first admin -> pending_second_review,
    a different second admin -> approved."""
    r1 = client.post(f"/api/admin/kyc/{sid}/decision",
                     json={"decision": "approve"},
                     headers={"x-user": "admin"})
    assert r1.status_code == 200, r1.text
    assert r1.json()["status"] == "pending_second_review"
    return client.post(f"/api/admin/kyc/{sid}/decision",
                       json={"decision": "approve"},
                       headers={"x-user": "admin2"})


# ------------------------------------------------------------- pure ---

def test_pure_helpers():
    assert kyc.document_types_for("SA") == ("national_id", "iqama", "passport")
    assert kyc.document_types_for("EG")[0] == "national_id"
    assert kyc.mask_document_number("29801011234567") == "•••67"
    # Badge capped at document expiry and at 365 days.
    soon = (NOW + timedelta(days=30)).isoformat()
    assert kyc.badge_expiry(soon, NOW) <= NOW + timedelta(days=31)
    far = (NOW + timedelta(days=3000)).isoformat()
    assert kyc.badge_expiry(far, NOW) == NOW + timedelta(days=365)
    with pytest.raises(ValueError):
        kyc.validate_document_image(base64.b64encode(b"not an image" * 200).decode())
    with pytest.raises(ValueError):
        kyc.normalize_document_number("12")


def test_notification_templates_all_languages():
    for tpl in ("kyc_approved", "kyc_rejected", "kyc_revoked"):
        for lang in notification_i18n.LANGUAGES:
            title, body = notification_i18n.render(tpl, lang)
            assert title and body and title != tpl


def test_flag_default_off_in_server():
    assert server.ROLLOUT_FEATURE_FLAG_DEFAULTS["kyc_identity_verification"] is False


# -------------------------------------------------------------- flow ---

def test_flag_off_refuses_submission_and_decision(env):
    client, db, state = env
    state["enabled"] = False
    r = submit(client)
    assert r.status_code == 403 and r.json()["detail"] == "kyc_feature_disabled"
    status = client.get("/api/users/me/kyc", headers={"x-user": "u1"}).json()
    assert status["enabled"] is False and status["badge_active"] is False
    assert run(db.kyc_submissions.count_documents({})) == 0


def test_consent_and_document_type_gates(env):
    client, db, _ = env
    assert submit(client, consent=False).status_code == 422
    assert submit(client, consent_version="old").status_code == 422
    # Iqama is not an Egyptian document type.
    assert submit(client, document_type="iqama").status_code == 422
    assert submit(client, document_number="123").status_code == 422
    assert run(db.kyc_submissions.count_documents({})) == 0


def test_missing_encryption_key_fails_closed(env, monkeypatch):
    client, db, _ = env
    monkeypatch.delenv("KYC_DOC_ENCRYPTION_KEY")
    r = submit(client)
    assert r.status_code == 503
    assert run(db.kyc_submissions.count_documents({})) == 0


def test_submit_approve_badge_only_after_approval(env):
    client, db, state = env
    r = submit(client)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["status"] == "pending" and body["badge_active"] is False
    assert body["document_number_masked"] == "•••67"
    assert "29801011234567" not in r.text

    row = run(db.kyc_submissions.find_one({"user_id": "u1"}))
    # Full number nowhere in storage; image encrypted, not plaintext.
    assert "29801011234567" not in str(row)
    assert row["front_cipher"] and JPEG_B64 not in row["front_cipher"]
    assert row["document_number_hash"] != "29801011234567"

    # Duplicate pending submission refused.
    assert submit(client).status_code == 409

    # Admin queue is masked; document view is admin-only + audited.
    queue = client.get("/api/admin/kyc/queue",
                       headers={"x-user": "admin"}).json()
    assert len(queue["items"]) == 1
    assert "front_cipher" not in str(queue)
    sid = queue["items"][0]["id"]
    assert client.get(f"/api/admin/kyc/{sid}/document/front",
                      headers={"x-user": "u1"}).status_code == 403
    doc = client.get(f"/api/admin/kyc/{sid}/document/front",
                     headers={"x-user": "admin"})
    assert doc.status_code == 200 and doc.content == JPEG
    assert "no-store" in doc.headers["cache-control"]

    # First approval alone grants nothing; same admin cannot be the
    # second reviewer; a different second admin approves -> badge on,
    # expiry = document expiry (< 365d cap here). No coins hook exists.
    r1 = client.post(f"/api/admin/kyc/{sid}/decision",
                     json={"decision": "approve"},
                     headers={"x-user": "admin"})
    assert r1.json()["status"] == "pending_second_review"
    assert run(db.users.find_one({"id": "u1"}))["verified"] is False
    assert client.post(f"/api/admin/kyc/{sid}/decision",
                       json={"decision": "approve"},
                       headers={"x-user": "admin"}).status_code == 409
    r = client.post(f"/api/admin/kyc/{sid}/decision",
                    json={"decision": "approve"},
                    headers={"x-user": "admin2"})
    assert r.status_code == 200 and r.json()["status"] == "approved"
    user = run(db.users.find_one({"id": "u1"}))
    assert user["verified"] is True
    assert user["identity_method"] == "kyc_document_review"
    expiry = datetime.fromisoformat(user["identity_expires_at"])
    assert NOW + timedelta(days=190) < expiry < NOW + timedelta(days=210)
    assert state["notify"][0][1]["template"] == "kyc_approved"
    # Second decision is a conflict, not a re-approval.
    assert client.post(f"/api/admin/kyc/{sid}/decision",
                       json={"decision": "approve"},
                       headers={"x-user": "admin2"}).status_code == 409
    actions = [a["action"] for a in run(
        db.kyc_audit.find({}).to_list(50))]
    assert "submitted" in actions and "document_viewed" in actions
    assert "decision_approved" in actions


def test_reject_requires_reason_and_grants_no_badge(env):
    client, db, state = env
    submit(client)
    sid = run(db.kyc_submissions.find_one({"user_id": "u1"}))["id"]
    assert client.post(f"/api/admin/kyc/{sid}/decision",
                       json={"decision": "reject"},
                       headers={"x-user": "admin"}).status_code == 422
    r = client.post(f"/api/admin/kyc/{sid}/decision",
                    json={"decision": "reject", "reason_code": "unreadable"},
                    headers={"x-user": "admin"})
    assert r.status_code == 200
    assert run(db.users.find_one({"id": "u1"}))["verified"] is False
    assert state["notify"][0][1]["template"] == "kyc_rejected"


def test_duplicate_document_flagged_not_revealed(env):
    client, db, _ = env
    submit(client, "u1")
    r = submit(client, "u2")  # same document number, different account
    assert r.status_code == 201
    assert "duplicate" not in r.text  # submitter learns nothing
    queue = client.get("/api/admin/kyc/queue",
                       headers={"x-user": "admin"}).json()
    flags = {i["user_id"]: i["duplicate_suspect"] for i in queue["items"]}
    assert flags == {"u1": False, "u2": True}


def test_revoke_and_consent_withdrawal(env):
    client, db, state = env
    submit(client)
    sid = run(db.kyc_submissions.find_one({"user_id": "u1"}))["id"]
    approve(client, sid)
    r = client.post("/api/admin/kyc/users/u1/revoke",
                    headers={"x-user": "admin"})
    assert r.status_code == 200 and r.json()["badge_active"] is False
    assert run(db.users.find_one({"id": "u1"}))["verified"] is False
    row = run(db.kyc_submissions.find_one({"id": sid}))
    assert row["status"] == "revoked" and row["front_cipher"] is None
    assert state["notify"][-1][1]["template"] == "kyc_revoked"

    # Withdrawal purges a pending submission's documents immediately.
    submit(client, "u2")
    r = client.delete("/api/users/me/kyc", headers={"x-user": "u2"})
    assert r.status_code == 200 and r.json()["status"] == "withdrawn"
    row2 = run(db.kyc_submissions.find_one({"user_id": "u2"}))
    assert row2["front_cipher"] is None and row2["docs_purged_at"]


def test_retention_purge_after_decision_window(env):
    client, db, _ = env
    submit(client)
    sid = run(db.kyc_submissions.find_one({"user_id": "u1"}))["id"]
    approve(client, sid)
    # Not yet due.
    r = client.post("/api/admin/kyc/purge-expired", headers={"x-user": "admin"})
    assert r.json()["purged"] == 0
    run(db.kyc_submissions.update_one(
        {"id": sid},
        {"$set": {"purge_after": (NOW - timedelta(days=1)).isoformat()}}))
    r = client.post("/api/admin/kyc/purge-expired", headers={"x-user": "admin"})
    assert r.json()["purged"] == 1
    row = run(db.kyc_submissions.find_one({"id": sid}))
    assert row["front_cipher"] is None and row["docs_purged_at"]
    # Badge itself survives document purge (decision record remains).
    assert run(db.users.find_one({"id": "u1"}))["verified"] is True
    assert client.get(f"/api/admin/kyc/{sid}/document/front",
                      headers={"x-user": "admin"}).status_code == 404


# --------------------------------------------------- public profile ---

def test_public_seller_profile_never_leaks_contact(monkeypatch):
    db = AsyncMongoMockClient()["profile_test"]
    monkeypatch.setattr(server, "db", db)
    seller = {
        "id": "s1", "name": "Shop", "country_code": "EG", "verified": True,
        "identity_expires_at": (NOW + timedelta(days=90)).isoformat(),
        "identity_method": "kyc_document_review",
        "phone": "01001234567", "phone_full": "+201001234567",
        "email": "secret@example.com",
        "bio": "كلمني واتساب 01001234567 أو secret@example.com",
        "store_description": "اتصل 0100 123 4567",
        "business_hours": {"sat": {"open": "09:00", "close": "22:00",
                                   "phone": "01001234567"},
                           "note": "call 01001234567"},
        "city": "Cairo", "created_at": NOW.isoformat(),
    }
    run(db.users.insert_one(dict(seller)))

    async def no_blocks(request):
        return set()

    async def signals(ids):
        return {}

    monkeypatch.setattr(server, "_viewer_blocked_ids", no_blocks)
    monkeypatch.setattr(server, "_seller_signals_map", signals)
    profile = run(server.get_seller_profile("s1"))
    blob = str(profile)
    assert "01001234567" not in blob and "secret@example.com" not in blob
    assert "phone" not in profile and "email" not in profile
    assert profile["verified"] is True
    # U-005: unified hours — day kept, note kept but contact-masked.
    assert profile["business_hours"] == {
        "sat": {"closed": False, "open": "09:00", "close": "22:00"},
        "note": "call •••"}


def test_retention_enforced_at_document_view_and_decision(env):
    client, db, state = env
    submit(client)
    sid = run(db.kyc_submissions.find_one({"user_id": "u1"}))["id"]
    # Retention date passed but the purge sweep never ran: the document
    # must still not be served, and viewing purges it.
    run(db.kyc_submissions.update_one(
        {"id": sid},
        {"$set": {"purge_after": (NOW - timedelta(days=1)).isoformat()}}))
    assert client.get(f"/api/admin/kyc/{sid}/document/front",
                      headers={"x-user": "admin"}).status_code == 404
    row = run(db.kyc_submissions.find_one({"id": sid}))
    assert row["front_cipher"] is None and row["docs_purged_at"]
    # A pending submission past its 90-day expiry cannot be decided.
    r = client.post(f"/api/admin/kyc/{sid}/decision",
                    json={"decision": "approve"}, headers={"x-user": "admin"})
    assert r.status_code == 409
    assert run(db.kyc_submissions.find_one({"id": sid}))["status"] == "expired"
    assert run(db.users.find_one({"id": "u1"}))["verified"] is False
    # A document that expired while pending cannot be approved (no badge,
    # no badge); it stays pending so it can be rejected with a reason.
    submit(client, "u2")
    sid2 = run(db.kyc_submissions.find_one({"user_id": "u2"}))["id"]
    run(db.kyc_submissions.update_one(
        {"id": sid2},
        {"$set": {"doc_expires_on": (NOW - timedelta(days=1)).isoformat()}}))
    r = client.post(f"/api/admin/kyc/{sid2}/decision",
                    json={"decision": "approve"}, headers={"x-user": "admin"})
    assert r.status_code == 422
    assert run(db.users.find_one({"id": "u2"}))["verified"] is False
    r = client.post(f"/api/admin/kyc/{sid2}/decision",
                    json={"decision": "reject",
                          "reason_code": "expired_document"},
                    headers={"x-user": "admin"})
    assert r.status_code == 200


def test_consent_withdrawal_erases_all_submissions(env):
    client, db, _ = env
    submit(client)
    sid1 = run(db.kyc_submissions.find_one({"user_id": "u1"}))["id"]
    client.post(f"/api/admin/kyc/{sid1}/decision",
                json={"decision": "reject", "reason_code": "unreadable"},
                headers={"x-user": "admin"})
    submit(client)  # second submission; the rejected one's docs remain
    r = client.delete("/api/users/me/kyc", headers={"x-user": "u1"})
    assert r.status_code == 200
    rows = run(db.kyc_submissions.find({"user_id": "u1"}).to_list(10))
    assert len(rows) == 2
    assert all(row["front_cipher"] is None and row["docs_purged_at"]
               for row in rows)
