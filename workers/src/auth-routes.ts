// Phase 1 slice A: OTP request/verify route handlers.
//
// Honesty rules (plan gate): when D1, the channel provider, or the session
// signing key is unconfigured, these handlers answer 503
// provider_not_configured -- never a fake success, and the OTP code is
// NEVER returned in an API response or logged. The code leaves the Worker
// only inside the provider message (Resend email / Telegram sendMessage).
//
// Telegram flow is bot-first: the user opens the bot and presses Start, the
// bot learns the numeric chat id, and the client sends that chat id as the
// identifier. A phone number/@username cannot receive bot messages and is
// rejected at normalization (see auth.mjs normalizeTelegramChatId).
// EMAIL_API_KEY is accepted as an alias for the Resend key; the send always
// goes to the Resend API and requires EMAIL_OTP_FROM as the sender.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson } from './http.ts';
import { mfaGateResponse } from './mfa-gate.ts';
import {
  OTP_CHANNELS,
  OTP_TTL_MS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_MAX_PER_IDENTIFIER_PER_HOUR,
  OTP_MAX_PER_IP_PER_HOUR,
  SESSION_ACCESS_TTL_SECONDS,
  SESSION_REFRESH_TTL_SECONDS,
  normalizeIdentifier,
  maskDestination,
  parseSupportedCountry,
  createOtpChallenge,
  verifyOtpChallenge,
  otpRequestDecision,
  signSessionJwt,
  verifySessionJwt,
  bearerToken,
  sha256Hex,
  type OtpChannel,
  type SessionClaims,
} from './auth.mjs';

interface OtpBody {
  channel?: unknown;
  identifier?: unknown;
  code?: unknown;
  country?: unknown;
  country_code?: unknown;
  purpose?: unknown;
  platform?: unknown;
}

interface ChallengeDbRow {
  id: string;
  channel: string;
  destination: string;
  purpose: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
  expires_at: number;
  consumed_at: number | null;
}

interface UserDbRow {
  id: string;
  country_code: string;
  display_name: string;
  email: string | null;
  phone_e164: string | null;
  role: string;
  status: string;
}

function present(v: string | undefined): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

async function readBody(request: Request): Promise<OtpBody | null> {
  try {
    const text = await request.text();
    if (text.length > 65536) return null;
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as OtpBody;
    }
    return null;
  } catch {
    return null;
  }
}

function parseChannel(raw: unknown): OtpChannel | null {
  return typeof raw === 'string' && (OTP_CHANNELS as readonly string[]).includes(raw)
    ? (raw as OtpChannel)
    : null;
}

// Explicit country must be supported (400, never silent substitution);
// absent country falls back to the deployment default, then EG.
function resolveCountry(body: OtpBody, env: Env): string | null {
  const explicit = body.country ?? body.country_code;
  if (explicit !== undefined && explicit !== null) return parseSupportedCountry(explicit);
  return parseSupportedCountry(env.DEFAULT_COUNTRY) ?? 'EG';
}

async function ipHash(request: Request, env: Env): Promise<string | null> {
  // Only Cloudflare's own header is trustworthy; x-forwarded-for is
  // client-spoofable and would let an attacker rotate rate-limit buckets.
  const ip = request.headers.get('cf-connecting-ip') ?? undefined;
  if (!ip) return null;
  // Peppered with the signing key when present so the stored hash is not a
  // bare, dictionary-reversible hash of the raw IP.
  return sha256Hex('ip:' + (env.SESSION_SIGNING_KEY ?? '') + ':' + ip);
}

function providerConfigured(channel: OtpChannel, env: Env): boolean {
  if (channel === 'email') {
    return present(env.EMAIL_OTP_FROM) && (present(env.RESEND_API_KEY) || present(env.EMAIL_API_KEY));
  }
  return present(env.TELEGRAM_BOT_TOKEN);
}

function notConfigured(channel: OtpChannel): Response {
  return errorJson(503, 'provider_not_configured', 'provider_not_configured', { channel });
}

async function sendOtpCode(
  channel: OtpChannel,
  destination: string,
  code: string,
  env: Env,
): Promise<boolean> {
  const minutes = Math.round(OTP_TTL_MS / 60000);
  const text =
    'Your Alhrajplus sign-in code is ' + code + '. It expires in ' + minutes +
    ' minutes. If you did not request it, ignore this message.';
  try {
    if (channel === 'email') {
      const key = present(env.RESEND_API_KEY) ? env.RESEND_API_KEY : env.EMAIL_API_KEY;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + key,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: env.EMAIL_OTP_FROM,
          to: [destination],
          subject: 'Your Alhrajplus sign-in code',
          text,
        }),
      });
      return res.ok;
    }
    const res = await fetch(
      'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: destination, text }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function handleOtpRequest(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const channel = parseChannel(body.channel);
  if (!channel) return errorJson(400, 'invalid_channel', 'invalid_channel');
  const destination = normalizeIdentifier(channel, body.identifier);
  if (!destination) return errorJson(400, 'invalid_identifier', 'invalid_identifier');
  if (resolveCountry(body, env) === null) {
    return errorJson(400, 'country_unsupported', 'country_unsupported');
  }
  const purpose = body.purpose === undefined ? 'login' : body.purpose;
  if (purpose !== 'login' && purpose !== 'register' && purpose !== 'verify_contact') {
    return errorJson(400, 'invalid_purpose', 'invalid_purpose');
  }
  if (!env.DB || !providerConfigured(channel, env) || !present(env.SESSION_SIGNING_KEY)) {
    return notConfigured(channel);
  }

  const nowMs = Date.now();
  const hourAgoMs = nowMs - 60 * 60 * 1000;
  const hashedIp = await ipHash(request, env);
  const last = await env.DB.prepare(
    'SELECT created_at FROM otp_challenges WHERE channel = ? AND destination = ? ORDER BY created_at DESC LIMIT 1',
  )
    .bind(channel, destination)
    .first<{ created_at: number }>();
  const byIdentifier = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM otp_challenges WHERE channel = ? AND destination = ? AND created_at > ?',
  )
    .bind(channel, destination, hourAgoMs)
    .first<{ n: number }>();
  const byIp = hashedIp
    ? await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM otp_challenges WHERE ip_hash = ? AND created_at > ?',
      )
        .bind(hashedIp, hourAgoMs)
        .first<{ n: number }>()
    : null;
  const decision = otpRequestDecision({
    nowMs,
    lastCreatedAtMs: last?.created_at ?? null,
    countLastHourForIdentifier: byIdentifier?.n ?? 0,
    countLastHourForIp: byIp?.n ?? 0,
  });
  if (!decision.allowed) {
    return json(
      {
        detail: 'rate_limited',
        code: 'rate_limited',
        reason: decision.reason,
        retry_after_seconds: decision.retryAfterSeconds,
      },
      429,
      { 'cache-control': 'no-store', 'retry-after': String(decision.retryAfterSeconds) },
    );
  }

  const challenge = await createOtpChallenge({ channel, destination, nowMs, purpose });
  // Atomic conditional insert: the rate/cooldown predicates are re-checked
  // inside the INSERT itself, so concurrent requests that both passed the
  // read-side decision above cannot both mint a code (race -> two valid
  // codes / limit bypass). Loser gets changes=0 and a 429.
  const inserted = await env.DB.prepare(
    `INSERT INTO otp_challenges
       (id, channel, destination, code_hash, purpose, attempts, max_attempts,
        expires_at, consumed_at, ip_hash, created_at)
     SELECT ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?, ?
      WHERE NOT EXISTS (
              SELECT 1 FROM otp_challenges
               WHERE channel = ? AND destination = ? AND created_at > ?)
        AND (SELECT COUNT(*) FROM otp_challenges
              WHERE channel = ? AND destination = ? AND created_at > ?) < ?
        AND (? IS NULL OR (SELECT COUNT(*) FROM otp_challenges
              WHERE ip_hash = ? AND created_at > ?) < ?)`,
  )
    .bind(
      challenge.id, channel, destination, challenge.codeHash, purpose,
      challenge.maxAttempts, challenge.expiresAtMs, hashedIp,
      challenge.createdAtMs,
      channel, destination, nowMs - OTP_RESEND_COOLDOWN_MS,
      channel, destination, hourAgoMs, OTP_MAX_PER_IDENTIFIER_PER_HOUR,
      hashedIp, hashedIp, hourAgoMs, OTP_MAX_PER_IP_PER_HOUR,
    )
    .run();
  if ((inserted.meta?.changes ?? 0) !== 1) {
    return json(
      { detail: 'rate_limited', code: 'rate_limited', reason: 'concurrent_request',
        retry_after_seconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000) },
      429,
      { 'cache-control': 'no-store',
        'retry-after': String(Math.round(OTP_RESEND_COOLDOWN_MS / 1000)) },
    );
  }
  // A fresh code supersedes every earlier unconsumed code for this
  // destination: otherwise consuming the newest resurrects an older
  // still-valid code as a second login (replay chain).
  await env.DB.prepare(
    'UPDATE otp_challenges SET consumed_at = ? WHERE channel = ? AND destination = ? AND consumed_at IS NULL AND id <> ?',
  ).bind(nowMs, channel, destination, challenge.id).run();

  const sent = await sendOtpCode(channel, destination, challenge.code, env);
  if (!sent) {
    // Invalidate the challenge so an undelivered code can never be used,
    // and say so honestly instead of reporting a success that did not happen.
    await env.DB.prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ?')
      .bind(Date.now(), challenge.id)
      .run();
    return errorJson(502, 'provider_send_failed', 'provider_send_failed', { channel });
  }

  // Same shape whether or not an account exists yet (no enumeration), and
  // the code itself is never in the response.
  return jsonNoStore({
    ok: true,
    channel,
    destination_masked: maskDestination(channel, destination),
    challenge_id: challenge.id,
    expires_in_seconds: Math.round(OTP_TTL_MS / 1000),
    resend_after_seconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
  });
}

const USER_COLUMNS = 'id, country_code, display_name, email, phone_e164, role, status';

type IdentityLookup =
  | { kind: 'user'; user: UserDbRow }
  | { kind: 'blocked'; status: string }
  | { kind: 'unverified_email_conflict' }
  | { kind: 'none' };

async function findUserForIdentity(
  db: D1Database,
  channel: OtpChannel,
  destination: string,
): Promise<IdentityLookup> {
  const provider = channel === 'email' ? 'email_otp' : 'telegram_otp';
  const identity = await db
    .prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_subject = ?')
    .bind(provider, destination)
    .first<{ user_id: string }>();
  if (identity) {
    const user = await db
      .prepare(`SELECT ${USER_COLUMNS}, deleted_at FROM users WHERE id = ?`)
      .bind(identity.user_id)
      .first<UserDbRow & { deleted_at: number | null }>();
    // Retained identity of a deleted/banned account must never fork a
    // fresh account on every login, nor resurrect the old one.
    if (!user || user.deleted_at !== null || user.status !== 'active') {
      return { kind: 'blocked', status: user?.status ?? 'deleted' };
    }
    return { kind: 'user', user };
  }
  if (channel === 'email') {
    // Link OTP sign-in to an existing account only when that account's
    // email is already verified. An unverified email on an account
    // created through another identity is a pre-hijack vector: proving
    // mailbox ownership must not hand over (or be handed) that account.
    const user = await db
      .prepare(
        `SELECT ${USER_COLUMNS}, email_verified_at FROM users WHERE email = ? AND deleted_at IS NULL`,
      )
      .bind(destination)
      .first<UserDbRow & { email_verified_at: number | null }>();
    if (!user) return { kind: 'none' };
    if (user.status !== 'active') return { kind: 'blocked', status: user.status };
    if (user.email_verified_at === null) return { kind: 'unverified_email_conflict' };
    return { kind: 'user', user };
  }
  return { kind: 'none' };
}

export async function handleOtpVerify(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const channel = parseChannel(body.channel);
  if (!channel) return errorJson(400, 'invalid_channel', 'invalid_channel');
  const destination = normalizeIdentifier(channel, body.identifier);
  if (!destination) return errorJson(400, 'invalid_identifier', 'invalid_identifier');
  const country = resolveCountry(body, env);
  if (country === null) return errorJson(400, 'country_unsupported', 'country_unsupported');
  if (!env.DB || !present(env.SESSION_SIGNING_KEY)) return notConfigured(channel);
  const db = env.DB;
  const signingKey = env.SESSION_SIGNING_KEY;
  const nowMs = Date.now();

  const row = await db
    .prepare(
      `SELECT id, channel, destination, purpose, code_hash, attempts, max_attempts,
              expires_at, consumed_at
         FROM otp_challenges
        WHERE channel = ? AND destination = ? AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(channel, destination)
    .first<ChallengeDbRow>();
  const verdict = await verifyOtpChallenge(
    row
      ? {
          channel: row.channel,
          destination: row.destination,
          codeHash: row.code_hash,
          attempts: row.attempts,
          maxAttempts: row.max_attempts,
          expiresAtMs: row.expires_at,
          consumedAtMs: row.consumed_at,
        }
      : null,
    body.code,
    nowMs,
  );
  const purposeMismatch =
    row !== null && body.purpose !== undefined && body.purpose !== row.purpose;
  if (!verdict.ok || !row || purposeMismatch) {
    if (row && !purposeMismatch && verdict.attempts > row.attempts) {
      // Atomic increment: concurrent guesses each count, so parallel
      // requests cannot race past max_attempts on a stale read.
      await db
        .prepare(
          'UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts',
        )
        .bind(row.id)
        .run();
    }
    // One generic error: expired vs locked vs wrong is not distinguishable.
    return errorJson(400, 'invalid_code', 'invalid_code', {
      attempts_remaining: verdict.attemptsRemaining,
    });
  }

  const lookup = await findUserForIdentity(db, channel, destination);
  if (lookup.kind === 'blocked') {
    return errorJson(403, 'account_not_active', 'account_not_active');
  }
  if (lookup.kind === 'unverified_email_conflict') {
    return errorJson(409, 'email_link_requires_signin', 'email_link_requires_signin');
  }
  let user: UserDbRow | null = lookup.kind === 'user' ? lookup.user : null;
  if (!user) {
    // users.country_code FKs into countries; if the country is not seeded
    // yet, say so (503) BEFORE consuming the code so it stays usable.
    const seeded = await db
      .prepare('SELECT code FROM countries WHERE code = ? AND is_active = 1')
      .bind(country)
      .first<{ code: string }>();
    if (!seeded) {
      return errorJson(503, 'country_not_configured', 'country_not_configured', { country });
    }
  }

  // Atomic single-use consume: a concurrent verify of the same code loses.
  const consumed = await db
    .prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
    .bind(nowMs, row.id)
    .run();
  if (consumed.meta.changes !== 1) return errorJson(400, 'invalid_code', 'invalid_code');

  if (!user) {
    const newUser: UserDbRow = {
      id: crypto.randomUUID(),
      country_code: country,
      display_name: '',
      email: channel === 'email' ? destination : null,
      phone_e164: null,
      role: 'user',
      status: 'active',
    };
    try {
      await db
        .prepare(
          `INSERT INTO users
             (id, country_code, display_name, email, phone_e164, locale, role,
              status, email_verified_at, phone_verified_at, last_seen_at,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 'ar', 'user', 'active', ?, NULL, ?, ?, ?)`,
        )
        .bind(
          newUser.id,
          newUser.country_code,
          newUser.display_name,
          newUser.email,
          channel === 'email' ? nowMs : null,
          nowMs,
          nowMs,
          nowMs,
        )
        .run();
      user = newUser;
    } catch {
      // Unique-email race: another request created/linked the account first.
      const raced = await findUserForIdentity(db, channel, destination);
      user = raced.kind === 'user' ? raced.user : null;
      if (!user) return errorJson(500, 'internal_error', 'internal_error');
    }
  }

  if (user.status !== 'active') {
    return errorJson(403, 'account_not_active', 'account_not_active');
  }

  const provider = channel === 'email' ? 'email_otp' : 'telegram_otp';
  const existingIdentity = await db
    .prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_subject = ?')
    .bind(provider, destination)
    .first<{ user_id: string }>();
  if (existingIdentity && existingIdentity.user_id !== user.id) {
    return errorJson(409, 'identity_already_linked', 'identity_already_linked');
  }
  if (!existingIdentity) {
    try {
      await db
        .prepare(
          `INSERT INTO identities
             (id, user_id, provider, provider_subject, email, phone_e164,
              linked_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          user.id,
          provider,
          destination,
          channel === 'email' ? destination : null,
          nowMs,
          nowMs,
        )
        .run();
    } catch {
      const raced = await db
        .prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_subject = ?')
        .bind(provider, destination)
        .first<{ user_id: string }>();
      if (!raced || raced.user_id !== user.id) {
        return errorJson(409, 'identity_already_linked', 'identity_already_linked');
      }
    }
  }
  await db
    .prepare(
      'UPDATE identities SET last_used_at = ? WHERE provider = ? AND provider_subject = ? AND user_id = ?',
    )
    .bind(nowMs, provider, destination, user.id)
    .run();
  await db
    .prepare(
      `UPDATE users
          SET last_seen_at = ?, updated_at = ?,
              email_verified_at = CASE WHEN ? = 'email'
                THEN COALESCE(email_verified_at, ?) ELSE email_verified_at END
        WHERE id = ?`,
    )
    .bind(nowMs, nowMs, channel, nowMs, user.id)
    .run();

  const mfaGate = await mfaGateResponse(env, db, user);
  if (mfaGate) return mfaGate;

  const sessionId = crypto.randomUUID();
  const accessToken = await signSessionJwt(
    { sub: user.id, country: user.country_code, role: user.role, sid: sessionId, type: 'access' },
    signingKey,
    { nowMs, ttlSeconds: SESSION_ACCESS_TTL_SECONDS },
  );
  const refreshToken = await signSessionJwt(
    { sub: user.id, country: user.country_code, role: user.role, sid: sessionId, type: 'refresh' },
    signingKey,
    { nowMs, ttlSeconds: SESSION_REFRESH_TTL_SECONDS },
  );
  const platform =
    body.platform === 'web' || body.platform === 'android' || body.platform === 'ios'
      ? body.platform
      : null;
  await db
    .prepare(
      `INSERT INTO sessions
         (id, user_id, token_hash, refresh_hash, device_label, platform,
          ip_hash, created_at, last_used_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL)`,
    )
    .bind(
      sessionId,
      user.id,
      await sha256Hex(accessToken),
      await sha256Hex(refreshToken),
      platform,
      await ipHash(request, env),
      nowMs,
      nowMs,
      nowMs + SESSION_REFRESH_TTL_SECONDS * 1000,
    )
    .run();

  // Legacy login/register shape: { user, access_token, refresh_token }.
  return jsonNoStore({
    user: {
      id: user.id,
      country_code: user.country_code,
      display_name: user.display_name,
      email: user.email,
      phone_e164: user.phone_e164,
      role: user.role,
      status: user.status,
    },
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expires_in: SESSION_ACCESS_TTL_SECONDS,
  });
}

export type AuthState =
  | { state: 'none' }
  | { state: 'unverifiable' }
  | { state: 'invalid' }
  | { state: 'valid'; claims: SessionClaims };

// Session check for the guest-first gate. 'unverifiable' (bearer present but
// no signing key configured) is distinct from 'invalid' so the router can
// answer an honest 501 instead of pretending the token was checked.
export async function authenticateRequest(request: Request, env: Env): Promise<AuthState> {
  const token = bearerToken(request.headers.get('authorization'));
  if (!token) return { state: 'none' };
  if (!present(env.SESSION_SIGNING_KEY)) return { state: 'unverifiable' };
  const verdict = await verifySessionJwt(token, env.SESSION_SIGNING_KEY, {
    nowMs: Date.now(),
    expectedType: 'access',
  });
  if (!verdict.ok || !verdict.claims) return { state: 'invalid' };
  // A JWT alone is not a session: logout / revoke / logout-all / account
  // deletion must kill the access token immediately, on Phase 2 routes
  // exactly as on Phase 1 routes (session-account authenticate()).
  const claims = verdict.claims;
  if (typeof claims.sid !== 'string' || !claims.sid) return { state: 'invalid' };
  const country = parseSupportedCountry(
    typeof claims.country === 'string' ? claims.country : null,
  );
  const db =
    (country ? (env as unknown as Record<string, D1Database | undefined>)[`DB_${country}`] : undefined) ??
    env.DB;
  if (!db) return { state: 'unverifiable' };
  const session = await db
    .prepare(
      'SELECT user_id, token_hash, expires_at, revoked_at FROM sessions WHERE id = ?',
    )
    .bind(claims.sid)
    .first<{
      user_id: string; token_hash: string; expires_at: number; revoked_at: number | null;
    }>();
  if (
    !session ||
    session.user_id !== claims.sub ||
    session.revoked_at !== null ||
    session.expires_at <= Date.now() ||
    session.token_hash !== (await sha256Hex(token))
  ) {
    return { state: 'invalid' };
  }
  return { state: 'valid', claims };
}
