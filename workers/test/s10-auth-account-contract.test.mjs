// S10 contract: account journey (U-119/U-120/U-022/U-023).
// Resend-verification signed-in with no body, verify link that a
// preview GET cannot burn, honest provider capabilities, registration
// fields persisted (country/city/language/referral), password policy,
// browse country never rewriting the account, email/password change,
// identities, export, deletion re-auth + 48h cancel, MFA status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { sha256Hex, createOtpChallenge } from '../src/auth.mjs';
import { totp } from '../src/mfa.mjs';
import { providerFlags } from '../src/logic.mjs';

const KEY = 'test-session-signing-key-at-least-32-chars';
const MFA_KEY = Buffer.alloc(32, 7).toString('base64');
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const post = (path, body, headers = {}) => req(path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const auth = (token) => ({ authorization: `Bearer ${token}` });

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
        },
        async first() {
          const r = stmt.get(...values.map((v) => v ?? null));
          return r ? { ...r } : null;
        },
        async run() {
          const i = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(i.changes) } };
        },
      });
      return wrap([]);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  return db;
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
  PASSWORD_AUTH_MODE: 'local_pbkdf2', MFA_ENCRYPTION_KEY: MFA_KEY, ...extra,
});
async function register(env, over = {}) {
  const res = await handleRequest(post('/api/auth/register', {
    email: 's10@example.com', password: 'correct horse 9',
    country_code: 'EG', name: 'S10 User', ...over,
  }), env);
  return { res, body: await res.json() };
}

test('providers: capabilities are honest in every password mode', () => {
  const otpOnly = providerFlags({});
  assert.equal(otpOnly.password_auth, false);
  assert.equal(otpOnly.password, false);
  assert.equal(otpOnly.password_login, false);
  assert.equal(otpOnly.password_register, false);
  assert.equal(otpOnly.password_optional, false);
  assert.equal(otpOnly.password_reset, false);
  assert.equal(otpOnly.sms_otp, false);
  assert.equal(otpOnly.whatsapp_otp, false);
  const local = providerFlags({
    PASSWORD_AUTH_MODE: 'local_pbkdf2',
    EMAIL_OTP_FROM: 'a@b.c', RESEND_API_KEY: 'k',
    MFA_ENCRYPTION_KEY: MFA_KEY,
  });
  assert.equal(local.password_auth, true);
  assert.equal(local.password, true);
  assert.equal(local.password_login, true);
  assert.equal(local.password_register, true);
  assert.equal(local.password_reset, true);
  assert.equal(local.email_verification, true);
  assert.equal(local.mfa_user, true);
  const externalNoKey = providerFlags({
    PASSWORD_AUTH_MODE: 'external', PASSWORD_VERIFIER_URL: 'https://v.invalid',
  });
  assert.equal(externalNoKey.password_auth, false);
  // A non-official redirect URI is not a configured provider.
  assert.equal(providerFlags({
    GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y',
    GOOGLE_REDIRECT_URI: 'https://evil.invalid/cb',
  }).google, false);
  assert.equal(providerFlags({
    GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y',
    GOOGLE_REDIRECT_URI: 'https://app.invalid/api/auth/google/callback',
  }).google, true);
});

test('register persists country/city/language/referral; resend+verify journey', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(`INSERT INTO users (id,country_code,display_name,email,locale,role,status,created_at,updated_at)
    VALUES ('referrer-1','EG','Ref','ref@example.com','ar','user','active',?,?)`)
    .run(now, now);
  db.prepare(`INSERT INTO referral_profiles (user_id,country_code,code,created_at)
    VALUES ('referrer-1','EG','INVITE42',?)`).run(now);
  db.prepare(`INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at)
    VALUES ('city-cairo','EG',NULL,'adm2','cairo','القاهرة','Cairo',?,?)`)
    .run(now, now);
  const env = envWith(db);
  const { res, body } = await register(env, {
    city_id: 'city-cairo', language: 'en', referral_code: 'invite42',
  });
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.user.country_code, 'EG');
  assert.equal(body.user.city, 'القاهرة');
  assert.equal(body.user.city_id, 'city-cairo');
  assert.equal(body.user.language, 'en');
  assert.equal(body.user.referred_by, 'INVITE42');
  assert.equal(body.referral_linked, true);
  const ev = db.prepare(
    'SELECT referrer_id, status FROM referral_events WHERE invitee_id = ?',
  ).get(body.user.id);
  assert.equal(ev.referrer_id, 'referrer-1');
  assert.equal(ev.status, 'pending');
  // No stored hashes in any auth response.
  assert.ok(!JSON.stringify(body).includes('token_hash'));
  assert.ok(!JSON.stringify(body).includes('password_hash'));

  const token = body.access_token;
  // Signed-in resend with NO body and NO email: the broken journey.
  const resend = await handleRequest(
    post('/api/auth/resend-verification', undefined, auth(token)), env);
  assert.equal(resend.status, 200);
  const resendBody = await resend.json();
  assert.equal(resendBody.already_verified, false);
  assert.equal(resendBody.sent, false); // no mail provider: honest

  // Verify link: browser GET redirects to the web page, API GET is a
  // non-consuming probe, POST confirms, replay is explicit 410.
  db.prepare(`UPDATE auth_tokens SET token_hash = ? WHERE id = (
      SELECT id FROM auth_tokens WHERE purpose = 'verify_email'
      AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1)`)
    .run(await sha256Hex('s10-verify-token-0123456789abcdef'));
  const nav = await handleRequest(req(
    '/api/auth/verify-email?token=s10-verify-token-0123456789abcdef&lang=en&returnTo=/profile',
    { headers: { accept: 'text/html' } }), env);
  assert.equal(nav.status, 302);
  const loc = new URL(nav.headers.get('location'));
  assert.equal(loc.pathname, '/verify-email');
  assert.equal(loc.searchParams.get('lang'), 'en');
  assert.equal(loc.searchParams.get('returnTo'), '/profile');
  const evil = await handleRequest(req(
    '/api/auth/verify-email?token=x&returnTo=//evil.invalid',
    { headers: { accept: 'text/html' } }), env);
  assert.equal(new URL(evil.headers.get('location'))
    .searchParams.get('returnTo'), null);
  const probe = await handleRequest(req(
    '/api/auth/verify-email?token=s10-verify-token-0123456789abcdef'), env);
  assert.equal(probe.status, 200);
  assert.equal((await probe.json()).status, 'pending');
  assert.equal(db.prepare('SELECT email_verified_at FROM users WHERE id = ?')
    .get(body.user.id).email_verified_at, null);
  const confirm = await handleRequest(post('/api/auth/verify-email',
    { token: 's10-verify-token-0123456789abcdef', returnTo: '/profile' }), env);
  assert.equal(confirm.status, 200);
  assert.equal((await confirm.json()).return_to, '/profile');
  const replay = await handleRequest(post('/api/auth/verify-email',
    { token: 's10-verify-token-0123456789abcdef' }), env);
  assert.equal(replay.status, 410);
  assert.equal((await replay.json()).code, 'token_consumed');

  // Already verified: clear answer, and NO new token is minted.
  const before = db.prepare(
    "SELECT COUNT(*) n FROM auth_tokens WHERE purpose = 'verify_email'",
  ).get().n;
  const again = await handleRequest(
    post('/api/auth/resend-verification', undefined, auth(token)), env);
  assert.equal(again.status, 200);
  const againBody = await again.json();
  assert.equal(againBody.already_verified, true);
  assert.equal(againBody.sent, false);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM auth_tokens WHERE purpose = 'verify_email'",
  ).get().n, before);
});

test('resend rate limit, expired token, forgot exit in otp_only, password policy', async () => {
  const db = makeDb();
  const env = envWith(db);
  const { body } = await register(env, { email: 'rl@example.com' });
  for (let i = 0; i < 3; i++) {
    const r = await handleRequest(post('/api/auth/resend-verification',
      undefined, auth(body.access_token)), env);
    assert.equal(r.status, 200, `resend ${i}`);
  }
  const limited = await handleRequest(post('/api/auth/resend-verification',
    undefined, auth(body.access_token)), env);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, 'rate_limited');

  db.prepare(`UPDATE auth_tokens SET token_hash = ?, expires_at = ? WHERE id = (
      SELECT id FROM auth_tokens WHERE purpose = 'verify_email'
      AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1)`)
    .run(await sha256Hex('s10-expired-token-0123456789abcde'), Date.now() - 1000);
  const expired = await handleRequest(post('/api/auth/verify-email',
    { token: 's10-expired-token-0123456789abcde' }), env);
  assert.equal(expired.status, 410);
  assert.equal((await expired.json()).code, 'token_expired');

  // Forgot in otp_only: generic answer with working exits, no token.
  const otpEnv = envWith(db, { PASSWORD_AUTH_MODE: 'otp_only' });
  const forgot = await handleRequest(post('/api/auth/forgot-password',
    { email: 'rl@example.com' }), otpEnv);
  assert.equal(forgot.status, 200);
  const forgotBody = await forgot.json();
  assert.equal(forgotBody.password_reset_available, false);
  assert.ok(forgotBody.alternatives.includes('email_otp'));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM auth_tokens WHERE purpose = 'reset_password'",
  ).get().n, 0);

  // Unified strength + 128 cap on register.
  for (const [pw, code] of [
    ['aaaaaaaa', 'password_weak'],
    ['12345678', 'password_weak'],
    ['a1'.repeat(65), 'password_too_long'],
    ['short1', 'password_too_short'],
  ]) {
    const r = await handleRequest(post('/api/auth/register', {
      email: `pw-${code}@example.com`, password: pw, country_code: 'SA',
    }), env);
    assert.equal(r.status, 400, code);
    const b = await r.json();
    assert.equal(b.code, code);
    assert.equal(b.password_policy.max_length, 128);
  }
});

test('browse country never rewrites account; profile fields persist', async () => {
  const db = makeDb();
  const env = envWith(db);
  const { body } = await register(env, {
    email: 'browse@example.com', country_code: 'SA', city: 'الرياض',
  });
  const token = body.access_token;
  const put = (path, payload) => handleRequest(req(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...auth(token) },
    body: JSON.stringify(payload),
  }), env);
  // Web CountryContext browse switch shape.
  const browse = await put('/api/users/me', { country_code: 'EG' });
  assert.equal(browse.status, 200);
  const browseBody = await browse.json();
  assert.equal(browseBody.country_code, 'SA');
  assert.equal(browseBody.browse_country_code, 'EG');
  assert.equal(browseBody.city, 'الرياض');
  // /auth/me show_phone (web profile toggle) + name/avatar.
  const prof = await put('/api/auth/me', {
    show_phone: false, display_name: 'New Name',
    avatar_url: 'https://example.com/a.png',
  });
  assert.equal(prof.status, 200);
  const profBody = await prof.json();
  assert.equal(profBody.show_phone, false);
  assert.equal(profBody.name, 'New Name');
  assert.equal(profBody.avatar_url, 'https://example.com/a.png');
  assert.equal(profBody.country_code, 'SA');
  // Account transfer needs explicit confirmation.
  const unconfirmed = await put('/api/users/me',
    { account_country_code: 'EG' });
  assert.equal(unconfirmed.status, 400);
  assert.equal((await unconfirmed.json()).code,
    'country_transfer_confirmation_required');
  const row = db.prepare('SELECT country_code FROM users WHERE id = ?')
    .get(body.user.id);
  assert.equal(row.country_code, 'SA');
});

test('sessions rotate, concurrent reuse 409s, aged reuse revokes all, list carries no hashes', async () => {
  const db = makeDb();
  const env = envWith(db);
  const { body } = await register(env, { email: 'sess@example.com' });
  const list = await handleRequest(req('/api/auth/sessions',
    { headers: auth(body.access_token) }), env);
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.equal(listBody.sessions.length, 1);
  assert.ok(!JSON.stringify(listBody).includes('hash'));
  const rotated = await handleRequest(post('/api/auth/refresh',
    { refresh_token: body.refresh_token }), env);
  assert.equal(rotated.status, 200);
  const rotatedBody = await rotated.json();
  assert.ok(rotatedBody.access_token);
  assert.notEqual(rotatedBody.refresh_token, body.refresh_token);
  // Immediate re-presentation is the concurrent-tab race loser:
  // 409, and the successor session stays alive.
  const loser = await handleRequest(post('/api/auth/refresh',
    { refresh_token: body.refresh_token }), env);
  assert.equal(loser.status, 409);
  const loserBody = await loser.json();
  assert.equal(loserBody.code, 'refresh_concurrent');
  assert.equal(loserBody.retry_after_seconds, 1);
  const alive = await handleRequest(req('/api/auth/sessions',
    { headers: auth(rotatedBody.access_token) }), env);
  assert.equal(alive.status, 200);
  // The same token replayed after the grace window is theft.
  db.prepare("UPDATE sessions SET revoked_at = revoked_at - 120000 WHERE token_hash LIKE '%:rot:%'")
    .run();
  const reuse = await handleRequest(post('/api/auth/refresh',
    { refresh_token: body.refresh_token }), env);
  assert.equal(reuse.status, 401);
  assert.equal((await reuse.json()).code, 'refresh_reuse_detected');
  const after = await handleRequest(req('/api/auth/sessions',
    { headers: auth(rotatedBody.access_token) }), env);
  assert.equal(after.status, 401); // theft response revoked everything
});

test('email change via OTP link-contact; password change; unlink last refused', async () => {
  const db = makeDb();
  const env = envWith(db);
  const { body } = await register(env, { email: 'old@example.com' });
  const token = body.access_token;
  // Last identity cannot be unlinked.
  const ids = await handleRequest(req('/api/auth/me/identities',
    { headers: auth(token) }), env);
  const idsBody = await ids.json();
  assert.equal(idsBody.login_methods, 1);
  const unlink = await handleRequest(post('/api/auth/me/unlink-identity',
    { identity_id: idsBody.identities[0].id }, auth(token)), env);
  assert.equal(unlink.status, 409);
  assert.equal((await unlink.json()).code, 'last_login_method');

  // final-routes: legacy email-change token routes deleted; email
  // change is OTP to the NEW address + link-contact (web/mobile).
  const legacy = await handleRequest(post('/api/auth/me/email-change',
    { new_email: 'new@example.com' }, auth(token)), env);
  assert.ok([404, 501].includes(legacy.status), `status ${legacy.status}`);
  const noCode = await handleRequest(post('/api/auth/me/link-contact',
    { kind: 'email', email: 'new@example.com' }, auth(token)), env);
  assert.equal(noCode.status, 400); // code required, nothing applied
  assert.equal(db.prepare('SELECT email FROM users WHERE id = ?')
    .get(body.user.id).email, 'old@example.com');
  const nowMs = Date.now();
  const challenge = await createOtpChallenge({
    channel: 'email', destination: 'new@example.com',
    nowMs, purpose: 'verify_contact' });
  db.prepare(`INSERT INTO otp_challenges
      (id,channel,destination,code_hash,purpose,attempts,max_attempts,
       expires_at,consumed_at,created_at)
      VALUES (?,?,?,?,?,0,5,?,NULL,?)`)
    .run(challenge.id, 'email', 'new@example.com', challenge.codeHash,
      'verify_contact', challenge.expiresAtMs, nowMs);
  const confirm = await handleRequest(post('/api/auth/me/link-contact',
    { kind: 'email', email: 'new@example.com', code: challenge.code },
    auth(token)), env);
  assert.equal(confirm.status, 200,
    JSON.stringify(await confirm.clone().json()));
  const row = db.prepare(
    'SELECT email, email_verified_at FROM users WHERE id = ?',
  ).get(body.user.id);
  assert.equal(row.email, 'new@example.com');
  assert.ok(row.email_verified_at);

  // Password change with the new email identity anchor.
  const login = await handleRequest(post('/api/auth/login',
    { email: 'new@example.com', password: 'correct horse 9' }), env);
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  const pwChange = await handleRequest(post('/api/auth/me/password', {
    current_password: 'correct horse 9', new_password: 'new password 42',
  }, auth(loginBody.access_token)), env);
  assert.equal(pwChange.status, 200);
  const relogin = await handleRequest(post('/api/auth/login',
    { email: 'new@example.com', password: 'new password 42' }), env);
  assert.equal(relogin.status, 200);
});

test('export, deletion re-auth required, status, 48h cancel restores, MFA honest', async () => {
  const db = makeDb();
  const env = envWith(db);
  const { body } = await register(env, { email: 'del@example.com' });
  const token = body.access_token;

  const mfa = await handleRequest(req('/api/auth/mfa/status',
    { headers: auth(token) }), env);
  assert.equal(mfa.status, 200);
  assert.equal((await mfa.json()).enabled, false);
  const enroll = await handleRequest(post('/api/auth/mfa/enroll',
    { current_password: 'correct horse 9' }, auth(token)), env);
  assert.equal(enroll.status, 200);
  const enrollBody = await enroll.json();
  assert.ok(enrollBody.secret);
  assert.ok(enrollBody.otpauth_uri.startsWith('otpauth://'));
  assert.equal(enrollBody.otpauth_url, enrollBody.otpauth_uri);

  const exp = await handleRequest(req('/api/auth/me/export',
    { headers: auth(token) }), env);
  assert.equal(exp.status, 200);
  const expBody = await exp.json();
  assert.equal(expBody.account.email, 'del@example.com');
  assert.ok(Array.isArray(expBody.identities));
  assert.ok(!JSON.stringify(expBody).includes('password_hash'));
  assert.ok(!JSON.stringify(expBody).includes('token_hash'));
  assert.ok(Array.isArray(expBody.conversations));

  const noConfirm = await handleRequest(
    post('/api/auth/request-account-deletion', {}, auth(token)), env);
  assert.equal(noConfirm.status, 400);
  // Deletion re-auth: confirm alone (stolen session) is refused,
  // a wrong password is refused, the account stays active.
  const noReauth = await handleRequest(
    post('/api/auth/request-account-deletion', { confirm: true },
      auth(token)), env);
  assert.equal(noReauth.status, 403);
  const noReauthBody = await noReauth.json();
  assert.equal(noReauthBody.code, 'reauth_required');
  assert.ok(noReauthBody.methods.includes('current_password'));
  const wrongReauth = await handleRequest(
    post('/api/auth/request-account-deletion',
      { confirm: true, current_password: 'wrong password 1' },
      auth(token)), env);
  assert.equal(wrongReauth.status, 403);
  assert.equal((await wrongReauth.json()).code, 'reauth_failed');
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get(body.user.id).status, 'active');
  const del = await handleRequest(
    post('/api/auth/request-account-deletion',
      { confirm: true, current_password: 'correct horse 9' },
      auth(token)), env);
  assert.equal(del.status, 200);
  const delBody = await del.json();
  assert.equal(delBody.status, 'deletion_scheduled');
  assert.ok(delBody.cancel_token);
  assert.ok(delBody.cancel_deadline);
  const meAfter = await handleRequest(req('/api/auth/me',
    { headers: auth(token) }), env);
  assert.equal(meAfter.status, 401); // sessions revoked
  const status = await handleRequest(req(
    `/api/auth/me/deletion-status?token=${
      encodeURIComponent(delBody.cancel_token)}`), env);
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.requested, true);
  assert.equal(statusBody.can_cancel, true);
  assert.ok(statusBody.cancel_until);
  const cancel = await handleRequest(post('/api/auth/me/cancel-deletion',
    { confirm: true, token: delBody.cancel_token }), env);
  assert.equal(cancel.status, 200);
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get(body.user.id).status, 'active');
  const relogin = await handleRequest(post('/api/auth/login',
    { email: 'del@example.com', password: 'correct horse 9' }), env);
  assert.equal(relogin.status, 200);
});

test('deletion re-auth: MFA code, OTP code, social-only email link', async () => {
  const db = makeDb();
  const env = envWith(db);
  const now = Date.now();

  // MFA proof alone (no password) deletes a password+MFA account.
  const mfaUser = await register(env, { email: 'mfa-del@example.com' });
  const mfaToken = mfaUser.body.access_token;
  const enroll = await handleRequest(post('/api/auth/mfa/enroll',
    { current_password: 'correct horse 9' }, auth(mfaToken)), env);
  assert.equal(enroll.status, 200);
  const { secret } = await enroll.json();
  const verify = await handleRequest(post('/api/auth/mfa/enroll/verify',
    { code: await totp(secret, Date.now()) }, auth(mfaToken)), env);
  assert.equal(verify.status, 200, JSON.stringify(await verify.clone().json()));
  const { recovery_codes: recoveryCodes } = await verify.json();
  assert.ok(Array.isArray(recoveryCodes) && recoveryCodes.length > 0);
  const mfaNoProof = await handleRequest(
    post('/api/auth/request-account-deletion', { confirm: true },
      auth(mfaToken)), env);
  assert.equal(mfaNoProof.status, 403);
  assert.ok((await mfaNoProof.json()).methods.includes('mfa_code'));
  const mfaDel = await handleRequest(
    post('/api/auth/request-account-deletion',
      { confirm: true, mfa_code: recoveryCodes[0] }, auth(mfaToken)), env);
  assert.equal(mfaDel.status, 200, JSON.stringify(await mfaDel.clone().json()));
  assert.equal((await mfaDel.json()).status, 'deletion_scheduled');

  // OTP proof: email_otp identity + fresh verify_contact challenge.
  const otpUser = await register(env, { email: 'otp-del@example.com' });
  db.prepare(`INSERT INTO identities
      (id,user_id,provider,provider_subject,email,linked_at,last_used_at)
      VALUES ('id-otp-del',?,'email_otp','otp-del@example.com',
              'otp-del@example.com',?,?)`)
    .run(otpUser.body.user.id, now, now);
  const challenge = await createOtpChallenge({
    channel: 'email', destination: 'otp-del@example.com',
    nowMs: now, purpose: 'verify_contact' });
  db.prepare(`INSERT INTO otp_challenges
      (id,channel,destination,code_hash,purpose,attempts,max_attempts,
       expires_at,consumed_at,created_at)
      VALUES (?,?,?,?,?,0,5,?,NULL,?)`)
    .run(challenge.id, 'email', 'otp-del@example.com', challenge.codeHash,
      'verify_contact', challenge.expiresAtMs, now);
  const otpNoProof = await handleRequest(
    post('/api/auth/request-account-deletion', { confirm: true },
      auth(otpUser.body.access_token)), env);
  assert.equal(otpNoProof.status, 403);
  assert.ok((await otpNoProof.json()).methods.includes('otp_code'));
  const otpDel = await handleRequest(
    post('/api/auth/request-account-deletion',
      { confirm: true, code: challenge.code },
      auth(otpUser.body.access_token)), env);
  assert.equal(otpDel.status, 200, JSON.stringify(await otpDel.clone().json()));
  assert.equal((await otpDel.json()).status, 'deletion_scheduled');

  // Social-only: no password/OTP/MFA. Unverified email cannot be
  // used; a verified inbox gets the emailed confirmation (202),
  // confirming schedules deletion and the 48h cancel restores.
  const social = await register(env, { email: 'social-del@example.com' });
  db.prepare("DELETE FROM identities WHERE user_id = ? AND provider = 'password'")
    .run(social.body.user.id);
  const unverified = await handleRequest(
    post('/api/auth/request-account-deletion', { confirm: true },
      auth(social.body.access_token)), env);
  assert.equal(unverified.status, 403);
  assert.equal((await unverified.json()).code, 'reauth_no_method');
  db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ?')
    .run(now, social.body.user.id);
  const emailed = await handleRequest(
    post('/api/auth/request-account-deletion', { confirm: true },
      auth(social.body.access_token)), env);
  assert.equal(emailed.status, 202);
  const emailedBody = await emailed.json();
  assert.equal(emailedBody.status, 'confirmation_required');
  assert.equal(emailedBody.method, 'email_link');
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get(social.body.user.id).status, 'active'); // not deleted yet
  db.prepare(`UPDATE auth_tokens SET token_hash = ?
      WHERE purpose = 'delete_confirm' AND consumed_at IS NULL`)
    .run(await sha256Hex('s10-delete-confirm-0123456789abcdef'));
  const confirmed = await handleRequest(post('/api/auth/me/delete/confirm',
    { token: 's10-delete-confirm-0123456789abcdef' }), env);
  assert.equal(confirmed.status, 200);
  const confirmedBody = await confirmed.json();
  assert.equal(confirmedBody.status, 'deletion_scheduled');
  assert.ok(confirmedBody.cancel_token);
  const status = await handleRequest(req(
    `/api/auth/me/deletion-status?token=${
      encodeURIComponent(confirmedBody.cancel_token)}`), env);
  assert.equal((await status.json()).can_cancel, true);
  const cancel = await handleRequest(post('/api/auth/me/cancel-deletion',
    { confirm: true, token: confirmedBody.cancel_token }), env);
  assert.equal(cancel.status, 200);
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?')
    .get(social.body.user.id).status, 'active');
});

test('GET /blocks lists my blocked users (privacy panel contract)', async () => {
  const db = makeDb();
  const env = envWith(db);
  const a = await register(env, { email: 'blocker@example.com' });
  const b = await register(env, { email: 'blocked@example.com' });
  const empty = await handleRequest(req('/api/blocks',
    { headers: auth(a.body.access_token) }), env);
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).items, []);
  const block = await handleRequest(
    post(`/api/blocks/${b.body.user.id}`, {}, auth(a.body.access_token)),
    env);
  assert.equal(block.status, 200);
  const list = await handleRequest(req('/api/blocks',
    { headers: auth(a.body.access_token) }), env);
  assert.equal(list.status, 200);
  const items = (await list.json()).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].user_id, b.body.user.id);
  const guest = await handleRequest(req('/api/blocks'), env);
  assert.equal(guest.status, 401);
});
