// MFA login gate: a first factor (OTP / social / native) must NEVER mint
// a full session for an MFA-enabled account. Instead the caller returns
// mfa_required + a short-lived single-use challenge token, and
// POST /api/auth/mfa/login/verify exchanges challenge + TOTP/recovery
// code for the session. Before this gate, enrollment existed but login
// ignored it entirely (complete MFA bypass).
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

const present = (v: string | undefined): v is string =>
  typeof v === 'string' && v.trim().length > 0;

export async function mfaEnabledFor(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT enabled_at FROM user_mfa WHERE user_id = ?')
    .bind(userId)
    .first<{ enabled_at: number | null }>();
  return row !== null && row.enabled_at !== null;
}

/** Returns a challenge Response when MFA blocks session issuance, else null. */
export async function mfaGateResponse(
  env: Env,
  db: D1Database,
  user: { id: string },
): Promise<Response | null> {
  if (!(await mfaEnabledFor(db, user.id))) return null;
  if (!present(env.SESSION_SIGNING_KEY) || env.SESSION_SIGNING_KEY.length < 32 ||
      !isMfaEncryptionConfigured(env.MFA_ENCRYPTION_KEY)) {
    // MFA is on but cannot be verified: fail closed, never bypass.
    return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
  }
  const now = Date.now();
  const challenge = await createMfaChallengeToken({
    userId: user.id,
    intent: 'login',
    signingKey: env.SESSION_SIGNING_KEY,
    nowMs: now,
  });
  if (!challenge.ok || !challenge.token || !challenge.claims) {
    return errorJson(503, 'mfa_not_configured', 'mfa_not_configured');
  }
  await db
    .prepare(
      'INSERT INTO mfa_challenges (jti_hash, user_id, expires_at, consumed_at, created_at) VALUES (?, ?, ?, NULL, ?)',
    )
    .bind(await sha256Hex(challenge.claims.jti), user.id, challenge.expiresAtMs!, now)
    .run();
  return jsonNoStore({
    ok: false,
    mfa_required: true,
    code: 'mfa_required',
    challenge_token: challenge.token,
    expires_in: MFA_CHALLENGE_TTL_SECONDS,
  }, 401);
}

/** Challenge body for flows that embed the session in a larger payload. */
export async function mfaGateBody(
  env: Env,
  db: D1Database,
  user: { id: string },
): Promise<Record<string, unknown> | null> {
  const res = await mfaGateResponse(env, db, user);
  if (!res) return null;
  return (await res.json()) as Record<string, unknown>;
}

export async function handleMfaLoginVerify(request: Request, env: Env): Promise<Response> {
  if (!env.DB || !present(env.SESSION_SIGNING_KEY) ||
      !isMfaEncryptionConfigured(env.MFA_ENCRYPTION_KEY)) {
    return errorJson(503, 'provider_not_configured', 'provider_not_configured');
  }
  const db = env.DB;
  let body: Record<string, unknown> | null = null;
  try {
    const text = await request.text();
    if (text.length <= 65536) {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    }
  } catch { body = null; }
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const now = Date.now();
  const verified = await verifyMfaChallengeToken(body.challenge_token, env.SESSION_SIGNING_KEY, {
    nowMs: now,
    expectedIntent: 'login',
  });
  if (!verified.ok || !verified.claims) {
    return errorJson(401, 'invalid_challenge', 'invalid_challenge');
  }
  const jtiHash = await sha256Hex(verified.claims.jti);
  const challengeRow = await db
    .prepare(
      'SELECT user_id, expires_at, consumed_at FROM mfa_challenges WHERE jti_hash = ?',
    )
    .bind(jtiHash)
    .first<{ user_id: string; expires_at: number; consumed_at: number | null }>();
  if (!challengeRow || challengeRow.user_id !== verified.claims.sub ||
      challengeRow.consumed_at !== null || challengeRow.expires_at <= now) {
    return errorJson(401, 'invalid_challenge', 'invalid_challenge');
  }
  const userId = verified.claims.sub;
  const record = await db
    .prepare('SELECT * FROM user_mfa WHERE user_id = ?')
    .bind(userId)
    .first<UserMfaRecord>();
  const recovery = (await db
    .prepare(
      'SELECT id, user_id, code_hash, used_at, created_at FROM mfa_recovery_codes WHERE user_id = ?',
    )
    .bind(userId)
    .all<RecoveryCodeRecord>()).results;
  const verdict = await verifyLoginMfa({
    record,
    recoveryRecords: recovery,
    code: body.code,
    encryptionKey: env.MFA_ENCRYPTION_KEY,
    nowMs: now,
  });
  if (!verdict.ok) {
    if (verdict.record) {
      // Persist the failure counter AND the lockout the state machine
      // computed; incrementing without locked_until never locks.
      await db
        .prepare(
          'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ?',
        )
        .bind(verdict.record.failed_attempts, verdict.record.locked_until, now, userId)
        .run();
    }
    return errorJson(verdict.status === 423 ? 423 : 401, verdict.reason, verdict.reason);
  }
  if (verdict.method === 'totp' && typeof verdict.counter === 'number') {
    const adv = await db
      .prepare(
        'UPDATE user_mfa SET last_counter = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? ' +
          'WHERE user_id = ? AND (last_counter IS NULL OR last_counter < ?)',
      )
      .bind(verdict.counter, now, userId, verdict.counter)
      .run();
    if (adv.meta.changes !== 1) return errorJson(401, 'code_replayed', 'code_replayed');
  }
  if (verdict.method === 'recovery' && verdict.recoveryRecordId) {
    const used = await db
      .prepare(
        'UPDATE mfa_recovery_codes SET used_at = ? WHERE id = ? AND user_id = ? AND used_at IS NULL',
      )
      .bind(now, verdict.recoveryRecordId, userId)
      .run();
    if (used.meta.changes !== 1) return errorJson(401, 'code_replayed', 'code_replayed');
    await db
      .prepare(
        'UPDATE user_mfa SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE user_id = ?',
      )
      .bind(now, userId)
      .run();
  }
  // Single-use challenge: atomic consume before minting the session.
  const consumed = await db
    .prepare(
      'UPDATE mfa_challenges SET consumed_at = ? WHERE jti_hash = ? AND consumed_at IS NULL',
    )
    .bind(now, jtiHash)
    .run();
  if (consumed.meta.changes !== 1) {
    return errorJson(401, 'invalid_challenge', 'invalid_challenge');
  }
  const store = createD1Store(db);
  const user = await store.getUserById(userId);
  if (!user || user.status !== 'active' || user.deleted_at !== null) {
    return errorJson(403, 'account_not_active', 'account_not_active');
  }
  const issued = await issueSession(
    { store, signingKey: env.SESSION_SIGNING_KEY },
    { user, nowMs: now },
  );
  return jsonNoStore({
    ...issued,
    user: {
      id: user.id, country_code: user.country_code,
      display_name: user.display_name, email: user.email,
      phone_e164: user.phone_e164, role: user.role, status: user.status,
    },
  });
}
