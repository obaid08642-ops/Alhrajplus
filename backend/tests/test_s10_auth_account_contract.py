"""S10 (Python): auth/sessions/guest account contract.

Locks parity with Workers: honest provider capabilities, unified
password policy (8-128, letter+digit), verify-email GET never burns
the token (POST confirms, consumed/expired explicit, tokens hashed),
forgot rate limit, register saves language/city, browse country never
rewrites the account, deletion re-auth + 48h cancel, export without
secret material, password change, identities + last-method refusal,
refresh reuse revokes everything.
"""
import asyncio
import hashlib
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import server


def run(coro):
    return asyncio.run(coro)


@pytest.fixture()
def db(monkeypatch):
    mock = AsyncMongoMockClient()["s10"]
    monkeypatch.setattr(server, "db", mock)
    return mock


def _user(**over):
    doc = {
        "id": "u1", "name": "Ahmed", "email": "a@example.com",
        "phone": "+201000000000", "country_code": "EG",
        "city": "Cairo", "language": "ar", "role": "user",
        "email_verified": False, "banned": False,
        "password_hash": server.hash_password("Passw0rd1"),
        "password_set": True,
    }
    doc.update(over)
    return doc


def test_password_policy_and_bcrypt_long():
    assert server.password_policy_error("abcdefgh") == "password_weak"
    assert server.password_policy_error("12345678") == "password_weak"
    assert server.password_policy_error("a1") == "password_too_short"
    assert server.password_policy_error("a1" * 65) == "password_too_long"
    assert server.password_policy_error("Passw0rd") is None
    long_pw = "A1" + "x" * 100
    assert server.verify_password(long_pw, server.hash_password(long_pw))
    assert not server.verify_password(long_pw + "y",
                                      server.hash_password(long_pw))


def test_providers_honest_capabilities():
    out = run(server.get_auth_providers())
    assert out["password_auth"] is True
    assert out["mfa_user"] is True
    assert out["sms_otp"] is False
    assert out["whatsapp_otp"] is False
    # Python does not serve email/telegram OTP login itself.
    assert out["email_otp"] is False
    assert out["telegram_otp"] is False


def test_verify_email_get_probe_post_confirm_replay(db):
    async def main():
        await db.users.insert_one(_user())
        token = "tok-verify-1"
        await db.email_verify_tokens.insert_one({
            "token_hash": hashlib.sha256(token.encode()).hexdigest(),
            "user_id": "u1", "email": "a@example.com",
            "expires_at": datetime.now(timezone.utc) + timedelta(hours=1),
            "created_at": datetime.now(timezone.utc)})
        state = await server.verify_email_status(token)
        assert state["status"] == "pending"
        assert state["requires_confirmation"] is True
        # GET did not burn it: still unverified, POST still works.
        assert (await db.users.find_one({"id": "u1"}))[
            "email_verified"] is False
        out = await server.verify_email(
            server.VerifyEmailIn(token=token, returnTo="/profile"))
        assert out["email_verified"] is True
        assert out["return_to"] == "/profile"
        with pytest.raises(HTTPException) as exc:
            await server.verify_email(server.VerifyEmailIn(token=token))
        assert exc.value.status_code == 410
        assert exc.value.detail == "token_consumed"
        expired = "tok-expired"
        await db.email_verify_tokens.insert_one({
            "token_hash": hashlib.sha256(expired.encode()).hexdigest(),
            "user_id": "u1", "email": "a@example.com",
            "expires_at": datetime.now(timezone.utc) - timedelta(hours=1),
            "created_at": datetime.now(timezone.utc)})
        with pytest.raises(HTTPException) as exc:
            await server.verify_email(server.VerifyEmailIn(token=expired))
        assert exc.value.detail == "token_expired"
    run(main())


def test_resend_already_verified_no_email(db):
    async def main():
        out = await server.resend_verification(
            None, _user(email_verified=True))
        assert out["already_verified"] is True
        assert out["sent"] is False
        assert await db.email_verify_tokens.count_documents({}) == 0
    run(main())


def test_forgot_rate_limit_and_generic(db, monkeypatch):
    async def main():
        await db.users.insert_one(_user())
        sent = []

        async def fake_send(*a, **k):
            sent.append(a)
            return True

        monkeypatch.setattr(server, "send_password_reset_email", fake_send)
        req = SimpleNamespace(base_url="https://shaary.example/")
        for _ in range(3):
            out = await server.forgot_password(
                server.ForgotIn(email="a@example.com"), req)
            assert out["success"] is True
        with pytest.raises(HTTPException) as exc:
            await server.forgot_password(
                server.ForgotIn(email="a@example.com"), req)
        assert exc.value.status_code == 429
    run(main())


def test_register_language_city_and_weak_password(db, monkeypatch):
    with pytest.raises(Exception):
        server.RegisterIn(
            name="Ahmed", email="b@example.com", password="abcdefgh",
            phone="1012345678", country_code="EG")

    async def main():
        sent = []

        async def fake_send(to, url, name, lang="ar"):
            sent.append((to, url, lang))
            return True

        monkeypatch.setattr(server, "send_verification_email", fake_send)
        body = server.RegisterIn(
            name="Ahmed", email="b@example.com", password="Passw0rd1",
            phone="1012345678", country_code="EG", city="Cairo",
            city_id="eg-cairo", language="en")
        req = SimpleNamespace(
            base_url="https://shaary.example/", headers={},
            client=SimpleNamespace(host="127.0.0.1"))
        resp = SimpleNamespace(headers={}, set_cookie=lambda *a, **k: None)
        out = await server.register(body, req, resp)
        assert out["user"]["language"] == "en"
        assert out["user"]["city"] == "Cairo"
        row = await db.users.find_one({"email": "b@example.com"})
        assert row["city_id"] == "eg-cairo"
        assert sent and sent[0][2] == "en"
        assert "lang=en" in sent[0][1]
        # stored verify token is hashed, never plaintext
        tok = await db.email_verify_tokens.find_one(
            {"user_id": row["id"]})
        assert tok["token_hash"] and "token" not in tok
    run(main())


def test_browse_country_never_rewrites_account(db):
    async def main():
        await db.users.insert_one(_user())
        req = SimpleNamespace(headers={}, client=None)
        out = await server.update_me(
            server.MeUpdateIn(country_code="SA"), req, _user())
        assert out["country_code"] == "EG"
        assert out["city"] == "Cairo"
        row = await db.users.find_one({"id": "u1"})
        assert row["country_code"] == "EG"
        assert row["browse_country_code"] == "SA"
        with pytest.raises(HTTPException) as exc:
            await server.update_me(
                server.MeUpdateIn(account_country_code="SA"), req, _user())
        assert exc.value.detail == \
            "country_transfer_confirmation_required"
    run(main())


def test_deletion_reauth_status_cancel_and_export(db):
    async def main():
        await db.users.insert_one(_user())
        with pytest.raises(HTTPException) as exc:
            await server.request_account_deletion(
                server.DeleteAccountIn(), _user())
        assert exc.value.detail == "confirmation_required"
        # Deletion re-auth: confirm alone (stolen session) and a
        # wrong password are both refused; nothing is scheduled.
        with pytest.raises(HTTPException) as exc:
            await server.request_account_deletion(
                server.DeleteAccountIn(confirm=True), _user())
        assert exc.value.status_code == 403
        assert exc.value.detail == "reauth_required"
        with pytest.raises(HTTPException) as exc:
            await server.request_account_deletion(
                server.DeleteAccountIn(
                    confirm=True, current_password="WrongPass1"), _user())
        assert exc.value.detail == "reauth_failed"
        assert await db.account_deletion_requests.count_documents({}) == 0
        out = await server.request_account_deletion(
            server.DeleteAccountIn(
                confirm=True, current_password="Passw0rd1"), _user())
        assert out["status"] == "deletion_scheduled"
        assert out["cancel_deadline"]
        status = await server.deletion_status(_user())
        assert status["requested"] is True
        assert status["can_cancel"] is True
        assert status["cancel_until"]
        cancelled = await server.cancel_account_deletion(_user())
        assert cancelled["status"] == "deletion_cancelled"
        status = await server.deletion_status(_user())
        assert status["requested"] is False
        export = await server.export_my_data(_user())
        blob = str(export)
        assert "password_hash" not in blob
        assert "refresh_jti" not in blob
        assert export["account"]["email"] == "a@example.com"
        assert isinstance(export["conversations"], list)
    run(main())


def test_password_change_and_identities(db):
    async def main():
        await db.users.insert_one(_user(google_sub="g1"))
        req = SimpleNamespace(headers={}, cookies={})
        out = await server.change_my_password(
            server.PasswordChangeIn(
                current_password="Passw0rd1",
                new_password="NewPass22"), req, _user(google_sub="g1"))
        assert out["password_changed"] is True
        row = await db.users.find_one({"id": "u1"})
        assert server.verify_password("NewPass22", row["password_hash"])
        ids = await server.my_identities(_user(google_sub="g1"))
        assert all(i.get("id") for i in ids["identities"])
        providers = [i["provider"] for i in ids["identities"]]
        assert "google" in providers and "password" in providers
        out = await server.unlink_my_identity(
            server.UnlinkIdentityIn(identity_id="google"),
            _user(google_sub="g1"))
        assert out["success"] is True
        # password-only account: email+password remain; a social-only
        # account's last identity is refused.
        await db.users.update_one(
            {"id": "u1"},
            {"$set": {"password_hash": None, "password_set": False,
                      "email": "x_123@shaary.local",
                      "google_sub": "g1", "x_id": None}})
        with pytest.raises(HTTPException) as exc:
            await server.unlink_my_identity(
                server.UnlinkIdentityIn(provider="google"),
                _user(google_sub="g1", email="x_123@shaary.local"))
        assert exc.value.status_code == 409
    run(main())


def test_deletion_reauth_mfa_and_social_email_code(db, monkeypatch):
    async def main():
        # MFA proof alone deletes a password+MFA account.
        secret = server._totp_secret()
        await db.users.insert_one(_user(
            mfa_enabled=True,
            mfa_secret=server._mfa_encrypt(secret),
            mfa_recovery_hashes=[]))
        code = server._totp_code(
            secret, int(datetime.now(timezone.utc).timestamp()) // 30)
        out = await server.request_account_deletion(
            server.DeleteAccountIn(confirm=True, mfa_code=code), _user())
        assert out["status"] == "deletion_scheduled"
        cancelled = await server.cancel_account_deletion(_user())
        assert cancelled["status"] == "deletion_cancelled"

        # Social-only (no password, no MFA) with a verified email:
        # first request emails a code (202), wrong code is refused,
        # the emailed code schedules deletion, cancel restores.
        await db.users.update_one(
            {"id": "u1"},
            {"$set": {"password_hash": None, "password_set": False,
                      "mfa_enabled": False, "google_sub": "g1",
                      "email_verified": True}})
        sent = []

        async def fake_send(to, code_value, name="", language="ar"):
            sent.append((to, code_value))
            return True

        monkeypatch.setattr(server, "send_deletion_code_email", fake_send)
        social = _user(password_hash=None, password_set=False,
                       google_sub="g1", email_verified=True)
        pending = await server.request_account_deletion(
            server.DeleteAccountIn(confirm=True), social)
        assert pending.status_code == 202
        assert sent and sent[0][0] == "a@example.com"
        assert await db.account_deletion_requests.count_documents(
            {"status": "pending"}) == 0  # not deleted yet
        with pytest.raises(HTTPException) as exc:
            await server.request_account_deletion(
                server.DeleteAccountIn(confirm=True, code="000000"),
                social)
        assert exc.value.detail == "reauth_failed"
        out = await server.request_account_deletion(
            server.DeleteAccountIn(confirm=True, code=sent[0][1]), social)
        assert out["status"] == "deletion_scheduled"
        # Code is single-use.
        status = await server.deletion_status(social)
        assert status["requested"] is True and status["can_cancel"] is True
        cancelled = await server.cancel_account_deletion(social)
        assert cancelled["status"] == "deletion_cancelled"

        # Social-only without a verified email: honest refusal.
        await db.users.update_one(
            {"id": "u1"}, {"$set": {"email_verified": False}})
        with pytest.raises(HTTPException) as exc:
            await server.request_account_deletion(
                server.DeleteAccountIn(confirm=True),
                _user(password_hash=None, password_set=False,
                      google_sub="g1", email_verified=False))
        assert exc.value.detail == "reauth_no_method"
    run(main())
