// MFA login gate: a first factor (OTP / social / native) must NEVER mint
// a full session for an MFA-enabled account. Instead the caller returns
// mfa_required + a short-lived single-use challenge token, and
// POST /api/auth/mfa/login/verify exchanges challenge + TOTP/recovery
// code for the session. Before this gate, enrollment existed but login
// ignored it entirely (complete MFA bypass).
//
// Malformed-input hardening (2026-12-22): every check here fails CLOSED.
// A malformed user/env/row/verdict must answer 503/401, never fall
// through to session issuance, never throw raw internals to the client,
// and never burn a recovery code / TOTP counter / challenge for an
// account that cannot receive a session anyway. Valid inputs keep the
// original behavior and response shapes.
import type { Env } from './env.ts';
import { jsonNoStore, errorJson } from './http.ts';
import { sha256Hex } from './auth.mjs';
import {
  createMfaChallengeToken,
  verifyMfaChallengeToken,
  verifyLoginMfa,
  isMfaEncryptionConfigured,
  MFA_CHALLENGE_TTL_SECONDS,
  type UserMfaRecord,
  type RecoveryCodeRecord,
} from './mfa.mjs';
import { createD1Store, issueSession } from './session-account.mjs';
import { isDbUnavailableError, serviceBusyResponse } from './service-busy.mjs';

const BAD_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const MAX_BODY_BYTES = 65536;

/** Own-property read that never throws and ignores inherited fields. */
function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  try {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined;
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function isValidId(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= 128
    && v.trim().length > 0 && !BAD_TEXT.test(v);
}

/**
 * Signing key strength is identical on the issue and verify paths: a
 * short, whitespace-padded, control-bearing or unbounded key is treated
 * as unconfigured (fail closed), never as a usable weak key. Padding is
 * rejected rather than trimmed so the key that signs is byte-identical
 * to the key that verifies.
 */
function signingKeyUsable(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 32 && v.length <= 4096
    && v.trim() === v && !BAD_TEXT.test(v);
}

function dbUsable(db: unknown): db is D1Database {
  return !!db && typeof db === 'object'
    && typeof (db as { prepare?: unknown }).prepare === 'function';
}

function mfaConfigured(env: Env): boolean {
  return signingKeyUsable(own(env, 'SESSION_SIGNING_KEY'))
    && isMfaEncryptionConfigured(own(env, 'MFA_ENCRYPTION_KEY') as string | undefined);
}

export async function mfaEnabledFor(db: D1Database, userId: string): Promise<boolean> {
  // Fail closed: anything we cannot prove is "no enrollment" counts as
  // MFA-enabled, so the gate blocks instead of minting a session. Only an
  // absent row or an explicit enabled_at NULL (pending) proves disabled;
  // a corrupt marker (0, 'yes', missing) still blocks, matching the
  // enrollment-replacement guard in mfa.mjs.
  if (!dbUsable(db) || !isValidId(userId)) return true;
  let row: unknown;
  try {
    row = await db
      .prepare('SELECT enabled_at FROM user_mfa WHERE user_id = ?')
      .bind(userId)
      .first<{ enabled_at: number | null }>();
  } catch (err) {
    // A D1 outage must surface as busy, not as a phantom MFA
    // enrollment that then fails as mfa_not_configured.
    if (isDbUnavailableError(err)) throw err;
    return true;
  }
  if (row === null) return false;
  if (!row || typeof row !== 'object') return true;
  return own(row, 'enabled_at') !== null;
}

/** Returns a challenge Response when MFA blocks session issuance, else null. */
export async function mfaGateResponse(
  env: Env,
  db: D1Database,
  user: { id: string },
): Promise<Response | null> {
  const userId = own(user, 'id');
  if (!isValidId(userId) || !dbUsable(db)) {
    return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
  }
  let mfaEnabled: boolean;
  try {
    mfaEnabled = await mfaEnabledFor(db, userId);
  } catch (err) {
    if (isDbUnavailableError(err)) return serviceBusyResponse();
    return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
  }
  if (!mfaEnabled) return null;
  if (!mfaConfigured(env)) {
    // MFA is on but cannot be verified: fail closed, never bypass.
    return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
  }
  const signingKey = own(env, 'SESSION_SIGNING_KEY') as string;
  const now = Date.now();
  try {
    const challenge = await createMfaChallengeToken({
      userId,
      intent: 'login',
      signingKey,
      nowMs: now,
    });
    const token = own(challenge, 'token');
    const claims = own(challenge, 'claims');
    const jti = own(claims, 'jti');
    const expiresAtMs = own(challenge, 'expiresAtMs');
    const ttlMs = (typeof MFA_CHALLENGE_TTL_SECONDS === 'number'
      && Number.isFinite(MFA_CHALLENGE_TTL_SECONDS)
      ? MFA_CHALLENGE_TTL_SECONDS
      : 300) * 1000;
    if (own(challenge, 'ok') !== true || !isValidId(token) && !(typeof token === 'string'
        && token.length >= 1 && token.length <= 4096 && !BAD_TEXT.test(token))
        || !isValidId(jti)
        || typeof expiresAtMs !== 'number' || !Number.isFinite(expiresAtMs)
        || expiresAtMs <= now || expiresAtMs > now + ttlMs + 60000) {
      return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
    }
    await db
      .prepare(
        'INSERT INTO mfa_challenges (jti_hash, user_id, expires_at, consumed_at, created_at) VALUES (?, ?, ?, NULL, ?)',
      )
      .bind(await sha256Hex(jti), userId, expiresAtMs, now)
      .run();
    return jsonNoStore({
      ok: false,
      mfa_required: true,
      code: 'mfa_required',
      challenge_token: token,
      expires_in: MFA_CHALLENGE_TTL_SECONDS,
    }, 401);
  } catch (err) {
    if (isDbUnavailableError(err)) return serviceBusyResponse();
    return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
  }
}

/** Challenge body for flows that embed the session in a larger payload. */
export async function mfaGateBody(
  env: Env,
  db: D1Database,
  user: { id: string },
): Promise<Record<string, unknown> | null> {
  const res = await mfaGateResponse(env, db, user);
  if (!res) return null;
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = {};
  }
  if (res.status === 401 && body.mfa_required === true) return body;
  // Embedding callers answer 200 with this body, so a 503 must be
  // unambiguous in-band: never look like a session or a challenge.
  return {
    ...body,
    ok: false,
    mfa_required: false,
    code: typeof body.code === 'string' ? body.code : 'mfa_not_configured',
    status: res.status,
  };
}

/** Bounded body read: reject past the cap without buffering the rest. */
async function readBoundedJson(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  let text: string;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* already closed */ }
        return null;
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { buf.set(chunk, offset); offset += chunk.byteLength; }
    text = new TextDecoder().decode(buf);
  } else {
    text = await request.text();
    if (text.length > MAX_BODY_BYTES) return null;
  }
  const parsed: unknown = JSON.parse(text);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return null;
}

export async function handleMfaLoginVerify(request: Request, env: Env): Promise<Response> {
  const db = own(env, 'DB');
  if (!dbUsable(db) || !mfaConfigured(env)) {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
  const signingKey = own(env, 'SESSION_SIGNING_KEY') as string;
  // Outage restore bookkeeping: a D1 failure after any single-use
  // burn (recovery code, challenge) restores it in the catch below
  // so the user can retry the same code once the service recovers.
  let restoreJtiHash: string | null = null;
  let restoreRecoveryId: string | number | null = null;
  let restoreUserId: string | null = null;
  try {
    let body: Record<string, unknown> | null = null;
    try {
      body = await readBoundedJson(request);
    } catch { body = null; }
    if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
    const now = Date.now();
    const verified = await verifyMfaChallengeToken(own(body, 'challenge_token') as string, signingKey, {
      nowMs: now,
      expectedIntent: 'login',
    });
    const claims = own(verified, 'claims');
    const sub = own(claims, 'sub');
    const jti = own(claims, 'jti');
    if (own(verified, 'ok') !== true || !isValidId(sub) || !isValidId(jti)) {
      return errorJson(401, 'invalid_challenge', 'invalid_challenge');
    }
    const jtiHash = await sha256Hex(jti);
    const challengeRow: unknown = await db
      .prepare(
        'SELECT user_id, expires_at, consumed_at FROM mfa_challenges WHERE jti_hash = ?',
      )
      .bind(jtiHash)
      .first<{ user_id: string; expires_at: number; consumed_at: number | null }>();
    const rowExpires = own(challengeRow, 'expires_at');
    if (!challengeRow || typeof challengeRow !== 'object'
        || own(challengeRow, 'user_id') !== sub
        || own(challengeRow, 'consumed_at') !== null
        || typeof rowExpires !== 'number' || !Number.isFinite(rowExpires)
        || rowExpires <= now) {
      return errorJson(401, 'invalid_challenge', 'invalid_challenge');
    }
    const userId = sub;
    const record: unknown = await db
      .prepare('SELECT * FROM user_mfa WHERE user_id = ?')
      .bind(userId)
      .first<UserMfaRecord>();
    const recoveryResult: unknown = await db
      .prepare(
        'SELECT id, user_id, code_hash, used_at, created_at FROM mfa_recovery_codes WHERE user_id = ?',
      )
      .bind(userId)
      .all<RecoveryCodeRecord>();
    const recovery = own(recoveryResult, 'results');
    if (!Array.isArray(recovery)) {
      return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    }
    const verdict = await verifyLoginMfa({
      record: record as UserMfaRecord | null,
      recoveryRecords: recovery as RecoveryCodeRecord[],
      code: own(body, 'code'),
      encryptionKey: own(env, 'MFA_ENCRYPTION_KEY') as string | undefined,
      nowMs: now,
    });
    if (own(verdict, 'ok') !== true) {
      const failed = own(verdict, 'record');
      if (failed && typeof failed === 'object') {
        // Persist the failure counter AND the lockout the state machine
        // computed; incrementing without locked_until never locks. Only
        // well-typed values are bound: a NaN/garbage field must not
        // corrupt the stored lockout state.
        const attempts = own(failed, 'failed_attempts');
        const lockedUntil = own(failed, 'locked_until');
        if (typeof attempts === 'number' && Number.isSafeInteger(attempts)
            && attempts >= 0
            && (lockedUntil === null
              || (typeof lockedUntil === 'number' && Number.isFinite(lockedUntil)))) {
          await db
            .prepare(
              'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ?',
            )
            .bind(attempts, lockedUntil, now, userId)
            .run();
        }
      }
      const reasonRaw = own(verdict, 'reason');
      const reason = typeof reasonRaw === 'string'
        && /^[A-Za-z0-9_.\-]{1,128}$/.test(reasonRaw)
        ? reasonRaw
        : 'invalid_code';
      return errorJson(own(verdict, 'status') === 423 ? 423 : 401, reason, reason);
    }
    // A success verdict must name exactly how it succeeded, with the
    // replay guard data present. An unknown method, a TOTP success
    // without a counter, or a recovery success without a record id
    // would otherwise mint a session with NO replay protection.
    const method = own(verdict, 'method');
    const counter = own(verdict, 'counter');
    const recoveryRecordId = own(verdict, 'recoveryRecordId');
    const totpOk = method === 'totp' && typeof counter === 'number'
      && Number.isSafeInteger(counter) && counter >= 0;
    const recoveryOk = method === 'recovery'
      && (isValidId(recoveryRecordId)
        || (typeof recoveryRecordId === 'number'
          && Number.isSafeInteger(recoveryRecordId) && recoveryRecordId >= 0));
    if (!totpOk && !recoveryOk) {
      return errorJson(401, 'invalid_code', 'invalid_code');
    }
    // Account check BEFORE burning the counter/recovery code/challenge:
    // an inactive account must not destroy the user's one-time codes.
    const store = createD1Store(db);
    const user: unknown = await store.getUserById(userId);
    if (!user || typeof user !== 'object' || own(user, 'status') !== 'active'
        || own(user, 'deleted_at') !== null || !isValidId(own(user, 'id'))) {
      return errorJson(403, 'account_not_active', 'account_not_active');
    }
    if (totpOk) {
      const adv = await db
        .prepare(
          'UPDATE user_mfa SET last_counter = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? ' +
            'WHERE user_id = ? AND (last_counter IS NULL OR last_counter < ?)',
        )
        .bind(counter as number, now, userId, counter as number)
        .run();
      if (own(own(adv, 'meta'), 'changes') !== 1) {
        return errorJson(401, 'code_replayed', 'code_replayed');
      }
    }
    if (recoveryOk) {
      const used = await db
        .prepare(
          'UPDATE mfa_recovery_codes SET used_at = ? WHERE id = ? AND user_id = ? AND used_at IS NULL',
        )
        .bind(now, recoveryRecordId as string, userId)
        .run();
      if (own(own(used, 'meta'), 'changes') !== 1) {
        return errorJson(401, 'code_replayed', 'code_replayed');
      }
      restoreRecoveryId = recoveryRecordId as string | number;
      restoreUserId = userId;
      await db
        .prepare(
          'UPDATE user_mfa SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE user_id = ?',
        )
        .bind(now, userId)
        .run();
    }
    // Single-use challenge: atomic consume before minting the session,
    // re-checked against a fresh clock so a challenge that expired
    // during verification cannot mint.
    if (rowExpires <= Date.now()) {
      return errorJson(401, 'invalid_challenge', 'invalid_challenge');
    }
    const consumed = await db
      .prepare(
        'UPDATE mfa_challenges SET consumed_at = ? WHERE jti_hash = ? AND consumed_at IS NULL',
      )
      .bind(now, jtiHash)
      .run();
    if (own(own(consumed, 'meta'), 'changes') !== 1) {
      return errorJson(401, 'invalid_challenge', 'invalid_challenge');
    }
    restoreJtiHash = jtiHash;
    const issued: unknown = await issueSession(
      { store, signingKey },
      { user: user as never, nowMs: now, mfaVerifiedAt: now },
    );
    const accessToken = own(issued, 'access_token');
    if (!issued || typeof issued !== 'object'
        || typeof accessToken !== 'string' || accessToken.length < 1
        || accessToken.length > 8192 || BAD_TEXT.test(accessToken)) {
      // Never answer a fake 200 session without a token.
      return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    }
    const u = user as Record<string, unknown>;
    return jsonNoStore({
      ...(issued as Record<string, unknown>),
      user: {
        id: u.id, country_code: u.country_code,
        display_name: u.display_name, email: u.email,
        phone_e164: u.phone_e164, role: u.role, status: u.status,
        mfa_enabled: true, mfa_session_verified: true,
      },
    });
  } catch (err) {
    if (isDbUnavailableError(err)) {
      // Restore single-use burns this attempt made; the TOTP
      // counter stays advanced (replay guard) -- the next window's
      // code works, and no session was minted on a sick DB.
      try {
        if (restoreJtiHash) {
          await db.prepare(
            'UPDATE mfa_challenges SET consumed_at = NULL WHERE jti_hash = ?',
          ).bind(restoreJtiHash).run();
        }
        if (restoreRecoveryId !== null && restoreUserId) {
          await db.prepare(
            'UPDATE mfa_recovery_codes SET used_at = NULL WHERE id = ? AND user_id = ?',
          ).bind(restoreRecoveryId, restoreUserId).run();
        }
      } catch { /* best effort on a sick DB */ }
      return serviceBusyResponse();
    }
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
}
