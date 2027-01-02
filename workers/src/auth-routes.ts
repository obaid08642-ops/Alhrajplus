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
import { resolveTelegramBotIdentity, normalizeTelegramBotUsername } from './telegram-username.mjs';
import { cookieValue, sameSiteHosts } from './auth-cookies.mjs';
import { isDbUnavailableError, serviceBusyResponse } from './service-busy.mjs';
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
  nonce?: unknown;
  poll_token?: unknown;
  email?: unknown;
  secret?: unknown;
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

// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// DB rows, write results and env bindings are untrusted shapes at runtime:
// a garbage row must fail closed, never mint a session, fake a success, or
// throw out of the handler (leaking internals / breaking JSON encoding).
const MAX_BODY_BYTES = 65536;
const CONTROL_OR_BIDI_RE = /[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ROLES = ['user', 'moderator', 'admin'];
const PURPOSES = ['login', 'register', 'verify_contact'];
const ACCOUNT_LANGUAGES = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'];
// Registration language (S10): absent = default 'ar' at creation;
// present-but-unsupported = loud 400 before any code is consumed.
function cleanLanguage(body: Record<string, unknown>): string | null | undefined {
  const raw = body.language ?? body.locale;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  const lang = raw.trim().toLowerCase().split('-')[0] ?? '';
  return ACCOUNT_LANGUAGES.includes(lang) ? lang : undefined;
}

function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
// Strict D1 write result: meta.changes must be a real non-negative integer.
// String/BigInt/NaN/missing changes are malformed, never a fake success.
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
function dbOk(db: unknown): db is D1Database {
  return !!db && typeof (db as D1Database).prepare === 'function';
}
// A short/control-laden signing key is not a configured key (MFA gate
// already requires >= 32 chars); never sign or verify with a weak key.
function signingKeyOk(v: string | undefined): v is string {
  return present(v) && v.length >= 32 && !/[\u0000-\u001f\u007f]/.test(v);
}
function internalError(): Response {
  return errorJson(500, 'internal_error', 'internal_error');
}
// D1 capacity/availability failure (daily rows-read limit, lock,
// throttle) is a temporary busy state, never a credential verdict
// and never a raw 500: 503 + Retry-After + localized message, no
// internal detail (service-busy.mjs is the shared classifier).
function busyOrInternal(err: unknown): Response {
  return isDbUnavailableError(err) ? serviceBusyResponse() : internalError();
}

// Duplicate top-level JSON keys: JSON.parse silently keeps the last value,
// so {"channel":"email","channel":"telegram"} would smuggle a second,
// conflicting instruction past validation. Reject any repeated key.
function hasDuplicateTopLevelKeys(text: string): boolean {
  const seen = new Set<string>();
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < text.length && ' \t\n\r'.includes(text[k] ?? '')) k++;
        if (text[k] === ':') {
          let key: unknown;
          try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
          if (typeof key !== 'string' || seen.has(key)) return true;
          seen.add(key);
        }
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return false;
}

async function readBody(request: Request): Promise<OtpBody | null> {
  try {
    // Stream with a hard byte cap: text.length counts UTF-16 code units,
    // so a multibyte body could exceed 65,536 bytes while passing a
    // character check, and an unbounded read buffers the whole upload.
    let text: string;
    const stream = request.body;
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return null;
    }
    if (hasDuplicateTopLevelKeys(text)) return null;
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as OtpBody;
    }
    return null;
  } catch {
    return null;
  }
}

// normalizeIdentifier trims/lowercases but its email pattern admits
// control, bidi-override and zero-width characters inside the address;
// those must never be stored as an identity or sent to a provider.
function cleanDestination(channel: OtpChannel, raw: unknown): string | null {
  const destination = normalizeIdentifier(channel, raw);
  if (!destination || CONTROL_OR_BIDI_RE.test(destination)) return null;
  return destination;
}

function parseChannel(raw: unknown): OtpChannel | null {
  return typeof raw === 'string' && (OTP_CHANNELS as readonly string[]).includes(raw)
    ? (raw as OtpChannel)
    : null;
}

// Explicit country must be supported (400, never silent substitution);
// absent country falls back to the deployment default, then EG. Every
// explicit spelling (body country / country_code, query country /
// country_code / cc) must agree: a conflicting or unsupported alias is
// rejected, never silently ignored in favour of another value, and an
// explicit null is malformed rather than a silent default.
function resolveCountry(body: OtpBody, env: Env, request?: Request): string | null {
  const explicit: unknown[] = [];
  if (body.country !== undefined) explicit.push(body.country);
  if (body.country_code !== undefined) explicit.push(body.country_code);
  if (request) {
    let params: URLSearchParams;
    try { params = new URL(request.url).searchParams; } catch { return null; }
    for (const name of ['country', 'country_code', 'cc']) {
      const values = params.getAll(name);
      if (values.length > 1) return null;
      if (values.length === 1) explicit.push(values[0]);
    }
  }
  if (explicit.length === 0) return parseSupportedCountry(env.DEFAULT_COUNTRY) ?? 'EG';
  const parsed = explicit.map((v) => parseSupportedCountry(v));
  if (parsed.some((v) => v === null)) return null;
  return new Set(parsed).size === 1 ? (parsed[0] ?? null) : null;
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

// Telegram start rate-limiting buckets by network prefix, not the exact
// address (carrier CGNAT pools and IPv6 temporary addresses rotate the
// host part). The prefix is ONLY an abuse bucket: it must never bind the
// nonce. Prefix binding (the #655 fix for exact-IP binding) still failed
// live 2026-12-29 from a rotating-egress network whose successive
// requests left from different prefixes entirely (start 200, immediate
// status 400 invalid_nonce 6/6), while a stable-IP user was unaffected.
// Nonce claim binding is the poll token below, not the network.
// OTP/session ip_hash stays exact-address above.
function ipPrefix(ip: string): string {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4 && v4.slice(1).every((o) => Number(o) <= 255)) {
    return `v4:${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  }
  if (ip.includes(':')) {
    const [head, tail] = ip.toLowerCase().split('::');
    const headParts = head ? head.split(':') : [];
    const tailParts = tail ? tail.split(':') : [];
    if (headParts.length + tailParts.length <= 8 &&
        [...headParts, ...tailParts].every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
      const groups = [...headParts,
        ...Array(8 - headParts.length - tailParts.length).fill('0'),
        ...tailParts].map((g) => parseInt(g, 16).toString(16));
      return `v6:${groups.slice(0, 4).join(':')}::/64`;
    }
  }
  return `raw:${ip}`;
}

async function telegramIpHash(
  request: Request, env: Env,
): Promise<string | null> {
  const ip = request.headers.get('cf-connecting-ip') ?? undefined;
  if (!ip) return null;
  return sha256Hex(
    'tg-ip:' + (env.SESSION_SIGNING_KEY ?? '') + ':' + ipPrefix(ip));
}

function providerConfigured(channel: OtpChannel, env: Env): boolean {
  // Config values are interpolated into an Authorization header / a URL
  // path; whitespace, control characters or path/query separators in them
  // are a malformed deployment, answered honestly as not configured.
  const cleanSecret = (v: string | undefined): v is string =>
    present(v) && !/[\s\u0000-\u001f\u007f]/.test(v);
  if (channel === 'email') {
    return present(env.EMAIL_OTP_FROM) &&
      !/[\u0000-\u001f\u007f]/.test(env.EMAIL_OTP_FROM) &&
      (cleanSecret(env.RESEND_API_KEY) || cleanSecret(env.EMAIL_API_KEY));
  }
  return cleanSecret(env.TELEGRAM_BOT_TOKEN) && !/[/?#\\]/.test(env.TELEGRAM_BOT_TOKEN);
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
    'Your Shaary sign-in code is ' + code + '. It expires in ' + minutes +
    ' minutes. If you did not request it, ignore this message.';
  // Bounded provider wait: a hung Resend/Telegram fetch must fail
  // the request honestly instead of hanging past the client timeout
  // with the challenge already minted and the cooldown running.
  const timeoutInit = (): { signal?: AbortSignal } => {
    try { return { signal: AbortSignal.timeout(10000) }; }
    catch { return {}; }
  };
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
          subject: 'Your Shaary sign-in code',
          text,
        }),
        ...timeoutInit(),
      });
      return res.ok;
    }
    const res = await fetch(
      'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: destination, text }),
        ...timeoutInit(),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function handleOtpRequest(request: Request, env: Env): Promise<Response> {
  try {
    return await handleOtpRequestInner(request, env);
  } catch (err) {
    return busyOrInternal(err);
  }
}

async function handleOtpRequestInner(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const channel = parseChannel(body.channel);
  if (!channel) return errorJson(400, 'invalid_channel', 'invalid_channel');
  const destination = cleanDestination(channel, body.identifier);
  if (!destination) return errorJson(400, 'invalid_identifier', 'invalid_identifier');
  if (resolveCountry(body, env, request) === null) {
    return errorJson(400, 'country_unsupported', 'country_unsupported');
  }
  const purpose = body.purpose === undefined ? 'login' : body.purpose;
  if (purpose !== 'login' && purpose !== 'register' && purpose !== 'verify_contact') {
    return errorJson(400, 'invalid_purpose', 'invalid_purpose');
  }
  if (!dbOk(env.DB) || !providerConfigured(channel, env) || !signingKeyOk(env.SESSION_SIGNING_KEY)) {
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
  // Rate-limit rows are trusted for a security decision, so their shape
  // is validated strictly: a garbage count/timestamp must not coerce to
  // NaN and silently bypass the cooldown or hourly ceilings.
  const lastOk = last === null || last === undefined ||
    (isRow(last) && cleanInt(last.created_at, 0, nowMs + 5 * 60 * 1000));
  const countOk = (row: unknown): row is { n: number } =>
    isRow(row) && cleanInt(row.n, 0, 1000000);
  if (!lastOk || !countOk(byIdentifier) || (hashedIp !== null && !countOk(byIp))) {
    return internalError();
  }
  const decision = otpRequestDecision({
    nowMs,
    lastCreatedAtMs: last?.created_at ?? null,
    countLastHourForIdentifier: byIdentifier.n,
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
  const insertedChanges = metaChanges(inserted);
  if (insertedChanges === null) return internalError();
  if (insertedChanges !== 1) {
    return json(
      { detail: 'rate_limited', code: 'rate_limited', reason: 'concurrent_request',
        retry_after_seconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000) },
      429,
      { 'cache-control': 'no-store',
        'retry-after': String(Math.round(OTP_RESEND_COOLDOWN_MS / 1000)) },
    );
  }
  // A fresh code supersedes every earlier unconsumed code for this
  // destination AND purpose (S10: a verify_contact code for deletion
  // re-auth must not kill a pending login code, or vice versa):
  // otherwise consuming the newest resurrects an older
  // still-valid code as a second login (replay chain). If superseding
  // cannot be proven, do not send: invalidate the fresh challenge
  // (best effort) and fail closed instead of leaving two live codes.
  let superseded: number | null = null;
  let supersedeErr: unknown = null;
  try {
    superseded = metaChanges(await env.DB.prepare(
      'UPDATE otp_challenges SET consumed_at = ? WHERE channel = ? AND destination = ? AND purpose = ? AND consumed_at IS NULL AND id <> ?',
    ).bind(nowMs, channel, destination, purpose, challenge.id).run());
  } catch (err) { superseded = null; supersedeErr = err; }
  if (superseded === null) {
    // The fresh code was never sent. On a D1 outage, DELETE its row
    // so the unsent challenge does not burn the resend cooldown /
    // hourly slot either; other failures keep the consumed row as
    // the abuse record.
    try {
      if (isDbUnavailableError(supersedeErr)) {
        await env.DB.prepare('DELETE FROM otp_challenges WHERE id = ?')
          .bind(challenge.id).run();
      } else {
        await env.DB.prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ?')
          .bind(Date.now(), challenge.id).run();
      }
    } catch { /* best effort; the code was never sent */ }
    return busyOrInternal(supersedeErr);
  }

  const sent = await sendOtpCode(channel, destination, challenge.code, env);
  if (!sent) {
    // Invalidate the challenge so an undelivered code can never be used,
    // and say so honestly instead of reporting a success that did not happen.
    let invalidated: number | null = null;
    try {
      invalidated = metaChanges(await env.DB.prepare(
        'UPDATE otp_challenges SET consumed_at = ? WHERE id = ?',
      ).bind(Date.now(), challenge.id).run());
    } catch { invalidated = null; }
    if (invalidated !== 1) return internalError();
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
  | { kind: 'blocked'; status: string; userId?: string; country?: string }
  | { kind: 'unverified_email_conflict' }
  | { kind: 'malformed' }
  | { kind: 'none' };

// A user row that will be signed into a session JWT and echoed as JSON
// must have exactly the stored shapes: supported country, known role,
// plain string/null contact fields. Garbage (BigInt/object/unsupported
// country/invented role) fails closed instead of being minted or
// crashing JSON encoding after the session row was already written.
function cleanUserRow(v: unknown): UserDbRow | null {
  if (!isRow(v) || !cleanId(v.id)) return null;
  if (typeof v.country_code !== 'string' ||
      parseSupportedCountry(v.country_code) !== v.country_code) return null;
  if (typeof v.display_name !== 'string' || v.display_name.length > 500 ||
      CONTROL_OR_BIDI_RE.test(v.display_name.replace(/ /g, ''))) return null;
  if (!(v.email === null || (typeof v.email === 'string' && v.email.length <= 254 &&
      !CONTROL_OR_BIDI_RE.test(v.email)))) return null;
  if (!(v.phone_e164 === null || (typeof v.phone_e164 === 'string' &&
      /^\+[1-9]\d{6,14}$/.test(v.phone_e164)))) return null;
  if (typeof v.role !== 'string' || !ROLES.includes(v.role)) return null;
  if (v.status !== 'active') return null;
  return {
    id: v.id, country_code: v.country_code, display_name: v.display_name,
    email: v.email as string | null, phone_e164: v.phone_e164 as string | null,
    role: v.role, status: v.status,
  };
}
function cleanIdentityRow(v: unknown): { user_id: string } | null | 'malformed' {
  if (v === null || v === undefined) return null;
  if (!isRow(v) || !cleanId(v.user_id)) return 'malformed';
  return { user_id: v.user_id };
}

async function findUserForIdentity(
  db: D1Database,
  channel: OtpChannel,
  destination: string,
): Promise<IdentityLookup> {
  const provider = channel === 'email' ? 'email_otp' : 'telegram_otp';
  const identity = cleanIdentityRow(await db
    .prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_subject = ?')
    .bind(provider, destination)
    .first<{ user_id: string }>());
  if (identity === 'malformed') return { kind: 'malformed' };
  if (identity) {
    const rawUser: unknown = await db
      .prepare(`SELECT ${USER_COLUMNS}, deleted_at FROM users WHERE id = ?`)
      .bind(identity.user_id)
      .first<UserDbRow & { deleted_at: number | null }>();
    // Retained identity of a deleted/banned account must never fork a
    // fresh account on every login, nor resurrect the old one.
    if (!isRow(rawUser) || rawUser.deleted_at !== null || rawUser.status !== 'active') {
      return { kind: 'blocked',
        status: isRow(rawUser) && typeof rawUser.status === 'string' ? rawUser.status : 'deleted',
        ...(isRow(rawUser) && rawUser.deleted_at === null &&
            cleanId(rawUser.id) && typeof rawUser.country_code === 'string'
          ? { userId: rawUser.id as string,
              country: rawUser.country_code as string } : {}) };
    }
    const user = cleanUserRow(rawUser);
    // The row must be the identity's own user, never a different account.
    if (!user || user.id !== identity.user_id) return { kind: 'malformed' };
    return { kind: 'user', user };
  }
  if (channel === 'email') {
    // Link OTP sign-in to an existing account only when that account's
    // email is already verified. An unverified email on an account
    // created through another identity is a pre-hijack vector: proving
    // mailbox ownership must not hand over (or be handed) that account.
    const rawUser: unknown = await db
      .prepare(
        `SELECT ${USER_COLUMNS}, email_verified_at FROM users WHERE email = ? AND deleted_at IS NULL`,
      )
      .bind(destination)
      .first<UserDbRow & { email_verified_at: number | null }>();
    if (rawUser === null || rawUser === undefined) return { kind: 'none' };
    if (!isRow(rawUser)) return { kind: 'malformed' };
    if (rawUser.status !== 'active') {
      return { kind: 'blocked',
        status: typeof rawUser.status === 'string' ? rawUser.status : 'deleted',
        ...(cleanId(rawUser.id) && typeof rawUser.country_code === 'string'
          ? { userId: rawUser.id as string,
              country: rawUser.country_code as string } : {}) };
    }
    // Only a real verification timestamp counts as verified; garbage in
    // that column is unverified, never a pre-hijack link.
    if (!cleanInt(rawUser.email_verified_at, 1, 253402300799999)) {
      return { kind: 'unverified_email_conflict' };
    }
    const user = cleanUserRow(rawUser);
    if (!user || user.email !== destination) return { kind: 'malformed' };
    return { kind: 'user', user };
  }
  return { kind: 'none' };
}

export async function handleOtpVerify(request: Request, env: Env): Promise<Response> {
  try {
    return await handleOtpVerifyInner(request, env);
  } catch (err) {
    // A D1 outage here burned nothing: the challenge read/attempt
    // increment either never landed, or completeIdentityLogin
    // restored the consumed challenge before rethrowing.
    return busyOrInternal(err);
  }
}

async function handleOtpVerifyInner(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const channel = parseChannel(body.channel);
  if (!channel) return errorJson(400, 'invalid_channel', 'invalid_channel');
  const destination = cleanDestination(channel, body.identifier);
  if (!destination) return errorJson(400, 'invalid_identifier', 'invalid_identifier');
  const country = resolveCountry(body, env, request);
  if (country === null) return errorJson(400, 'country_unsupported', 'country_unsupported');
  if (body.platform !== undefined && body.platform !== 'web' &&
      body.platform !== 'android' && body.platform !== 'ios') {
    return errorJson(400, 'invalid_platform', 'invalid_platform');
  }
  const language = cleanLanguage(body as Record<string, unknown>);
  if (language === undefined) {
    return errorJson(400, 'unsupported_language', 'unsupported_language');
  }
  if (!dbOk(env.DB) || !signingKeyOk(env.SESSION_SIGNING_KEY)) return notConfigured(channel);
  const db = env.DB;
  const nowMs = Date.now();

  const rawRow: unknown = await db
    .prepare(
      `SELECT id, channel, destination, purpose, code_hash, attempts, max_attempts,
              expires_at, consumed_at
         FROM otp_challenges
        WHERE channel = ? AND destination = ? AND consumed_at IS NULL
          AND purpose IN ('login', 'register')
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(channel, destination)
    .first<ChallengeDbRow>();
  // The stored row decides lockout/expiry, so validate it strictly and
  // bind it to THIS channel+destination: a mismatched or garbage row
  // (string/negative attempts, huge max_attempts, Infinity expiry,
  // object id) is one generic invalid_code, never a session and never
  // an attempt increment against a garbage id.
  const row: ChallengeDbRow | null =
    rawRow === null || rawRow === undefined ? null
    : isRow(rawRow) && cleanId(rawRow.id) &&
        rawRow.channel === channel && rawRow.destination === destination &&
        typeof rawRow.purpose === 'string' && PURPOSES.includes(rawRow.purpose) &&
        typeof rawRow.code_hash === 'string' && rawRow.code_hash.length >= 1 &&
        rawRow.code_hash.length <= 512 && !CONTROL_OR_BIDI_RE.test(rawRow.code_hash) &&
        cleanInt(rawRow.max_attempts, 1, 20) &&
        cleanInt(rawRow.attempts, 0, rawRow.max_attempts) &&
        cleanInt(rawRow.expires_at, 1, nowMs + 24 * 60 * 60 * 1000) &&
        rawRow.consumed_at === null
      ? (rawRow as unknown as ChallengeDbRow)
      : null;
  if (rawRow !== null && rawRow !== undefined && row === null) {
    return errorJson(400, 'invalid_code', 'invalid_code', { attempts_remaining: 0 });
  }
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
      const incremented = metaChanges(await db
        .prepare(
          'UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts',
        )
        .bind(row.id)
        .run());
      // An uncounted guess is a brute-force hole: if the increment did
      // not provably land, fail closed instead of reporting a remaining
      // count that was never persisted.
      if (incremented !== 1) return internalError();
    }
    // One generic error: expired vs locked vs wrong is not distinguishable.
    return errorJson(400, 'invalid_code', 'invalid_code', {
      attempts_remaining: verdict.attemptsRemaining,
    });
  }

  return await completeIdentityLogin({
    request, env, channel, destination, country, language,
    platform: body.platform === 'web' || body.platform === 'android' ||
        body.platform === 'ios' ? body.platform : null,
    consume: async () => {
      const consumed = await db
        .prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
        .bind(nowMs, row.id)
        .run();
      const changes = metaChanges(consumed);
      return changes === null ? 'error' : changes === 1 ? 'ok' : 'lost';
    },
    // D1 outage after the consume must not burn the code: put the
    // exact challenge back (only the row this request consumed).
    restore: async () => {
      await db
        .prepare('UPDATE otp_challenges SET consumed_at = NULL WHERE id = ? AND consumed_at = ?')
        .bind(row.id, nowMs)
        .run();
    },
  });
}

// Shared identity-login completion (OTP verify + Telegram one-tap):
// lookup/blocked/unverified guards, country seed check BEFORE the
// single-use consume, account creation, identity link, MFA gate and
// session issuance. Extracted verbatim from OTP verify (Lane A audit
// 2026-12-29) so both flows enforce identical invariants.
type CompleteIdentityLoginArgs = {
  request: Request; env: Env; channel: OtpChannel; destination: string;
  country: string; platform: string | null; language?: string | null;
  consume: () => Promise<'ok' | 'lost' | 'error'>;
  restore?: () => Promise<void>;
};

// Outage wrapper: if D1 fails AFTER the single-use consume landed
// (identity/session writes), restore the OTP challenge / Telegram
// nonce before the busy error propagates, so a capacity outage
// never burns the user's one-time credential. A >=500 response
// after consume (unprovable writes) restores too; a 4xx verdict
// (blocked account, MFA challenge) keeps the consume, as before.
async function completeIdentityLogin(
  args: CompleteIdentityLoginArgs,
): Promise<Response> {
  let consumed = false;
  const wrapped: CompleteIdentityLoginArgs = {
    ...args,
    consume: async () => {
      const verdict = await args.consume();
      if (verdict === 'ok') consumed = true;
      return verdict;
    },
  };
  const restore = async () => {
    if (!consumed || !args.restore) return;
    consumed = false;
    try { await args.restore(); } catch { /* best effort on a sick DB */ }
  };
  try {
    const res = await completeIdentityLoginInner(wrapped);
    if (res.status >= 500) await restore();
    return res;
  } catch (err) {
    if (isDbUnavailableError(err)) await restore();
    throw err;
  }
}

async function completeIdentityLoginInner(
  args: CompleteIdentityLoginArgs,
): Promise<Response> {
  const { request, env, channel, destination, country, consume } = args;
  const platformArg = args.platform;
  const db = env.DB as D1Database;
  const signingKey = env.SESSION_SIGNING_KEY as string;
  const nowMs = Date.now();
  const lookup = await findUserForIdentity(db, channel, destination);
  if (lookup.kind === 'malformed') return internalError();
  if (lookup.kind === 'blocked') {
    // S13 ban appeal: identity is proven only after the single-use
    // consume succeeds, so consume first, then mint a short-lived
    // appeal-scoped token (type 'ban_appeal' — rejected by every
    // access-token route). Deleted accounts get no appeal path.
    if ((lookup.status === 'banned' || lookup.status === 'suspended') &&
        lookup.userId && lookup.country &&
        parseSupportedCountry(lookup.country) === lookup.country) {
      const verdict = await consume();
      if (verdict === 'error') return internalError();
      if (verdict !== 'ok') return errorJson(400, 'invalid_code', 'invalid_code');
      const appealToken = await signSessionJwt(
        { sub: lookup.userId, country: lookup.country, role: 'user',
          type: 'ban_appeal' },
        signingKey, { nowMs, ttlSeconds: 3600 });
      return errorJson(403, 'account_not_active', 'account_not_active', {
        account_status: lookup.status,
        appeal_token: appealToken,
        appeal_url: '/ban-appeal',
        appeal_expires_in_seconds: 3600,
      });
    }
    return errorJson(403, 'account_not_active', 'account_not_active');
  }
  if (lookup.kind === 'unverified_email_conflict') {
    return errorJson(409, 'email_link_requires_signin', 'email_link_requires_signin');
  }
  let user: UserDbRow | null = lookup.kind === 'user' ? lookup.user : null;
  if (!user) {
    // users.country_code FKs into countries; if the country is not seeded
    // yet, say so (503) BEFORE consuming the code so it stays usable.
    const seeded: unknown = await db
      .prepare('SELECT code FROM countries WHERE code = ? AND is_active = 1')
      .bind(country)
      .first<{ code: string }>();
    if (!isRow(seeded) || seeded.code !== country) {
      return errorJson(503, 'country_not_configured', 'country_not_configured', { country });
    }
  }

  // Atomic single-use consume (caller-supplied: OTP challenge row or
  // Telegram one-tap nonce): a concurrent completion loses.
  const consumeVerdict = await consume();
  if (consumeVerdict === 'error') return internalError();
  if (consumeVerdict !== 'ok') return errorJson(400, 'invalid_code', 'invalid_code');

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
      const userInserted = metaChanges(await db
        .prepare(
          `INSERT INTO users
             (id, country_code, display_name, email, phone_e164, locale, role,
              status, email_verified_at, phone_verified_at, last_seen_at,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, 'user', 'active', ?, NULL, ?, ?, ?)`,
        )
        .bind(
          newUser.id,
          newUser.country_code,
          newUser.display_name,
          newUser.email,
          args.language ?? 'ar',
          channel === 'email' ? nowMs : null,
          nowMs,
          nowMs,
          nowMs,
        )
        .run());
      if (userInserted !== 1) throw new Error('user_insert_not_applied');
      user = newUser;
    } catch {
      // Unique-email race: another request created/linked the account first.
      const raced = await findUserForIdentity(db, channel, destination);
      if (raced.kind === 'malformed') return internalError();
      user = raced.kind === 'user' ? raced.user : null;
      if (!user) return errorJson(500, 'internal_error', 'internal_error');
    }
  }

  if (user.status !== 'active') {
    return errorJson(403, 'account_not_active', 'account_not_active');
  }

  const provider = channel === 'email' ? 'email_otp' : 'telegram_otp';
  const existingIdentity = cleanIdentityRow(await db
    .prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_subject = ?')
    .bind(provider, destination)
    .first<{ user_id: string }>());
  if (existingIdentity === 'malformed') return internalError();
  if (existingIdentity && existingIdentity.user_id !== user.id) {
    return errorJson(409, 'identity_already_linked', 'identity_already_linked');
  }
  if (!existingIdentity) {
    try {
      const identityInserted = metaChanges(await db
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
        .run());
      if (identityInserted !== 1) throw new Error('identity_insert_not_applied');
    } catch {
      const raced = cleanIdentityRow(await db
        .prepare('SELECT user_id FROM identities WHERE provider = ? AND provider_subject = ?')
        .bind(provider, destination)
        .first<{ user_id: string }>());
      if (!raced || raced === 'malformed' || raced.user_id !== user.id) {
        return errorJson(409, 'identity_already_linked', 'identity_already_linked');
      }
    }
  }
  const identityTouched = metaChanges(await db
    .prepare(
      'UPDATE identities SET last_used_at = ? WHERE provider = ? AND provider_subject = ? AND user_id = ?',
    )
    .bind(nowMs, provider, destination, user.id)
    .run());
  if (identityTouched !== 1) return internalError();
  const userTouched = metaChanges(await db
    .prepare(
      `UPDATE users
          SET last_seen_at = ?, updated_at = ?,
              email_verified_at = CASE WHEN ? = 'email'
                THEN COALESCE(email_verified_at, ?) ELSE email_verified_at END
        WHERE id = ?`,
    )
    .bind(nowMs, nowMs, channel, nowMs, user.id)
    .run());
  if (userTouched !== 1) return internalError();

  const mfaGate = await mfaGateResponse(env, db, user);
  if (mfaGate !== null && mfaGate !== undefined) {
    if (!(mfaGate instanceof Response)) return internalError();
    return mfaGate;
  }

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
  const platform = platformArg;
  const sessionInserted = metaChanges(await db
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
    .run());
  // Never hand out tokens for a session row that was not provably
  // stored: authenticateRequest would reject them anyway, and reporting
  // success would be a fake login.
  if (sessionInserted !== 1) return internalError();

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


// ---------------------------------------------------------------------------
// Staging-only test sign-in (2026-01-01, slice D1-c).
//
// Staging intentionally has NO provider secrets (providers all
// false), so no authenticated journey could ever be proven there.
// This is the single alternative, designed so production cannot
// enable it by accident or by planting the same variables there:
//
//   1. ENVIRONMENT must be exactly 'staging' (wrangler [env.staging]
//      vars). Production ('production'), dev, unset, or any other
//      value = the route does not exist (404), whatever else is set.
//   2. STAGING_TEST_LOGIN_ENABLED must be exactly 'true'.
//      Absent/anything else = disabled by default (404).
//   3. The ONE test account is named by owner-planted staging-only
//      env values (email + country + a >=32-char secret). No value
//      lives in code, git, or chat; rotating/disabling is an env
//      change on the staging script only.
//   4. The account is provisioned in the STAGING database on first
//      use with role 'user' -- never admin/moderator. If a row with
//      that email already exists with any other role, another
//      country, or a non-active status, sign-in is refused: this
//      path can never mint a privileged or cross-country session.
//   5. Wrong email/secret is one generic 401 (no enumeration of
//      which half failed); the secret is compared by hash in
//      constant time and is never logged or echoed. The router
//      burst-caps the route (rate-limit.ts auth-staging-login).
//   6. Sessions are ordinary sessions (same JWT/session-row shape,
//      same cookie handling for web, same revocation), so the
//      authenticated journey proven on staging is the real one.
//
// Runbook (owner steps, names only): docs/STAGING-TEST-LOGIN-AR.md
// ---------------------------------------------------------------------------
export interface StagingTestLoginConfig {
  email: string;
  secret: string;
  country: string;
}

export function stagingTestLoginConfig(env: Env): StagingTestLoginConfig | null {
  // Hard environment guard first: production can never pass, even
  // with every variable planted there by mistake.
  if (env.ENVIRONMENT !== 'staging') return null;
  if (env.STAGING_TEST_LOGIN_ENABLED !== 'true') return null;
  const email = cleanDestination('email', env.STAGING_TEST_LOGIN_EMAIL);
  const secret = env.STAGING_TEST_LOGIN_SECRET;
  const country = parseSupportedCountry(env.STAGING_TEST_LOGIN_COUNTRY);
  if (!email || !country) return null;
  if (!present(secret) || secret.length < 32 || secret.length > 512 ||
      /[\s\u0000-\u001f\u007f]/.test(secret)) return null;
  if (!dbOk(env.DB) || !signingKeyOk(env.SESSION_SIGNING_KEY)) return null;
  return { email, secret, country };
}

export function stagingTestLoginEnabled(env: Env): boolean {
  return stagingTestLoginConfig(env) !== null;
}

export async function handleStagingTestLogin(
  request: Request, env: Env,
): Promise<Response> {
  const config = stagingTestLoginConfig(env);
  // Disabled / wrong environment: indistinguishable from an
  // unbuilt route. Nothing about the mechanism is revealed.
  if (!config) return errorJson(404, 'not_found', 'not_found');
  try {
    return await handleStagingTestLoginInner(request, env, config);
  } catch (err) {
    return busyOrInternal(err);
  }
}

async function handleStagingTestLoginInner(
  request: Request, env: Env, config: StagingTestLoginConfig,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  if (body.platform !== undefined && body.platform !== 'web' &&
      body.platform !== 'android' && body.platform !== 'ios') {
    return errorJson(400, 'invalid_platform', 'invalid_platform');
  }
  const givenEmail = cleanDestination('email', body.email ?? body.identifier);
  const givenSecret = typeof body.secret === 'string' ? body.secret : '';
  // Constant-time comparison over hashes of BOTH halves, always
  // evaluated: wrong email and wrong secret are the same generic
  // 401 and the same work.
  const [givenEmailHash, wantEmailHash, givenSecretHash, wantSecretHash] =
    await Promise.all([
      sha256Hex('staging-test-email:' + (givenEmail ?? '')),
      sha256Hex('staging-test-email:' + config.email),
      sha256Hex('staging-test-secret:' + givenSecret),
      sha256Hex('staging-test-secret:' + config.secret),
    ]);
  const emailOk = constantTimeEqual(givenEmailHash, wantEmailHash);
  const secretOk = constantTimeEqual(givenSecretHash, wantSecretHash);
  if (!emailOk || !secretOk) {
    return errorJson(401, 'invalid_credentials', 'invalid_credentials');
  }

  const db = env.DB as D1Database;
  const nowMs = Date.now();
  const rawUser: unknown = await db
    .prepare(`SELECT ${USER_COLUMNS}, deleted_at FROM users WHERE email = ?`)
    .bind(config.email)
    .first<UserDbRow & { deleted_at: number | null }>();
  let user: UserDbRow | null = null;
  if (rawUser !== null && rawUser !== undefined) {
    // Existing row: only the plain active test user in the
    // configured country may sign in. An admin/moderator row, a
    // banned/deleted row, or a different country is refused --
    // never upgraded, never switched (country isolation).
    const clean = isRow(rawUser) && rawUser.deleted_at === null
      ? cleanUserRow(rawUser) : null;
    if (!clean || clean.email !== config.email ||
        clean.role !== 'user' || clean.country_code !== config.country) {
      return errorJson(403, 'staging_test_login_forbidden',
        'staging_test_login_forbidden');
    }
    user = clean;
  } else {
    // First use provisions the test account in the staging DB.
    // Country must be seeded there (same guard as OTP signup).
    const seeded: unknown = await db
      .prepare('SELECT code FROM countries WHERE code = ? AND is_active = 1')
      .bind(config.country)
      .first<{ code: string }>();
    if (!isRow(seeded) || seeded.code !== config.country) {
      return errorJson(503, 'country_not_configured', 'country_not_configured',
        { country: config.country });
    }
    const newUser: UserDbRow = {
      id: crypto.randomUUID(),
      country_code: config.country,
      display_name: 'حساب اختبار Staging',
      email: config.email,
      phone_e164: null,
      role: 'user',
      status: 'active',
    };
    try {
      const inserted = metaChanges(await db
        .prepare(
          `INSERT INTO users
             (id, country_code, display_name, email, phone_e164, locale, role,
              status, email_verified_at, phone_verified_at, last_seen_at,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 'ar', 'user', 'active', ?, NULL, ?, ?, ?)`,
        )
        .bind(newUser.id, newUser.country_code, newUser.display_name,
          newUser.email, nowMs, nowMs, nowMs, nowMs)
        .run());
      if (inserted !== 1) throw new Error('staging_test_user_insert_not_applied');
      user = newUser;
    } catch (err) {
      if (isDbUnavailableError(err)) throw err;
      // Unique-email race: re-read the winner and apply the same
      // role/country/status guard as an existing row.
      const raced: unknown = await db
        .prepare(`SELECT ${USER_COLUMNS}, deleted_at FROM users WHERE email = ?`)
        .bind(config.email)
        .first<UserDbRow & { deleted_at: number | null }>();
      const clean = isRow(raced) && raced.deleted_at === null
        ? cleanUserRow(raced) : null;
      if (!clean || clean.email !== config.email ||
          clean.role !== 'user' || clean.country_code !== config.country) {
        return errorJson(403, 'staging_test_login_forbidden',
          'staging_test_login_forbidden');
      }
      user = clean;
    }
  }

  const touched = metaChanges(await db
    .prepare('UPDATE users SET last_seen_at = ?, updated_at = ? WHERE id = ?')
    .bind(nowMs, nowMs, user.id)
    .run());
  if (touched !== 1) return internalError();

  const signingKey = env.SESSION_SIGNING_KEY as string;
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
  const platform = body.platform === 'web' || body.platform === 'android' ||
      body.platform === 'ios' ? body.platform : null;
  const sessionInserted = metaChanges(await db
    .prepare(
      `INSERT INTO sessions
         (id, user_id, token_hash, refresh_hash, device_label, platform,
          ip_hash, created_at, last_used_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, 'staging-test-login', ?, ?, ?, ?, ?, NULL)`,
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
    .run());
  if (sessionInserted !== 1) return internalError();
  // Audit trail without PII/secret: who (test user id) and where.
  try {
    console.error(JSON.stringify({
      event: 'staging_test_login', user_id: user.id,
      country: user.country_code,
    }));
  } catch { /* logging is best-effort */ }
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
    staging_test_login: true,
  });
}

// Telegram bot-first OTP bootstrap: the user opens the bot and presses
// Start; Telegram POSTs the update here and the bot replies with the
// numeric chat id the client then sends as the OTP identifier. Without
// this webhook a planted TELEGRAM_BOT_TOKEN alone is unusable -- the
// user has no way to learn their chat id. Fail closed: both the bot
// token and the webhook secret (set via setWebhook secret_token, echoed
// by Telegram in x-telegram-bot-api-secret-token) must be configured
// and match; anything else is refused and nothing is sent.

// Telegram one-tap sign-in (owner rule: site -> bot -> Start once ->
// auto sign-in, NO code typing). POST /api/auth/telegram/start mints a
// single-use nonce (only its SHA-256 is stored, 5-minute expiry) and
// returns the t.me deep link carrying it as the /start parameter; the
// webhook below approves the nonce with the sender's chat id; the
// client polls POST /api/auth/telegram/status and, once approved, the
// nonce is consumed atomically and the exact same identity-login
// completion as OTP verify issues the session.
//
// Split-secret binding (2026-12-29, replaces IP/prefix binding): the
// nonce alone is NOT claimable, because it travels through Telegram
// (deep link, /start chat history) where the initiating client cannot
// keep it private. Start therefore also issues a poll token --
// HMAC-SHA256(signing key, domain-separated nonce hash), unforgeable
// from the nonce alone -- returned only to the initiating client, in
// the JSON body (native/checker clients) and as an HttpOnly cookie
// scoped to this path (browsers; also keeps pre-fix web bundles, which
// send cookies via withCredentials but no poll_token, working). Status
// requires the poll token (body or cookie, constant-time compare) and
// never consults the client IP, so CGNAT/VPN/rotating egress between
// start and poll cannot break sign-in. A consumed/expired/unknown
// nonce or a missing/wrong poll token is one generic invalid_nonce.
// No schema change: the token is derived, nothing new is stored.
const TELEGRAM_LOGIN_TTL_MS = 5 * 60 * 1000;
const TELEGRAM_NONCE_RE = /^[A-Za-z0-9_-]{32,64}$/;
const TELEGRAM_POLL_COOKIE = 'hp_tg_poll';

async function telegramPollToken(
  nonceHash: string, signingKey: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(signingKey),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign(
    'HMAC', key,
    new TextEncoder().encode('shaary:telegram-poll:v1:' + nonceHash)));
  let bin = '';
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_')
    .replace(/=+$/, '');
}

function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// Poll proof presented by the status caller: explicit body token, else
// the HttpOnly cookie start set. Exactly-one-cookie parsing is
// cookieValue's (duplicates are a planting signal, never first-wins).
function presentedPollToken(request: Request, body: OtpBody): string | null {
  if (typeof body.poll_token === 'string' &&
      TELEGRAM_NONCE_RE.test(body.poll_token)) {
    return body.poll_token;
  }
  if (body.poll_token !== undefined) return null; // malformed, no fallback
  return cookieValue(request.headers.get('cookie'), TELEGRAM_POLL_COOKIE);
}

function telegramPollCookie(request: Request, pollToken: string): string {
  let secure = false;
  let crossSite = false;
  try {
    const url = new URL(request.url);
    secure = url.protocol === 'https:';
    const origin = request.headers.get('origin');
    crossSite = !!origin &&
      !sameSiteHosts(new URL(origin).hostname.toLowerCase(),
        url.hostname.toLowerCase());
  } catch { /* keep Lax, non-secure dev defaults */ }
  // SameSite=None only honoured with Secure (mirrors auth-cookies.mjs).
  const sameSite = crossSite && secure ? 'None' : 'Lax';
  return TELEGRAM_POLL_COOKIE + '=' + pollToken +
    '; Path=/api/auth/telegram; Max-Age=' +
    Math.round(TELEGRAM_LOGIN_TTL_MS / 1000) +
    '; HttpOnly; SameSite=' + sameSite + (secure ? '; Secure' : '');
}

function telegramNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function handleTelegramLoginStart(
  request: Request, env: Env,
): Promise<Response> {
  try {
    const body = await readBody(request);
    if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
    const country = resolveCountry(body, env, request);
    if (country === null) return errorJson(400, 'country_unsupported', 'country_unsupported');
    if (!dbOk(env.DB) || !providerConfigured('telegram', env) ||
        !signingKeyOk(env.SESSION_SIGNING_KEY)) {
      return notConfigured('telegram');
    }
    const identity = await resolveTelegramBotIdentity(env).catch(() => null);
    const username = normalizeTelegramBotUsername(
      isRow(identity) ? identity.username : null);
    if (!username || !isRow(identity) || identity.verified !== true) {
      return notConfigured('telegram');
    }
    const nowMs = Date.now();
    const hashedIp = await telegramIpHash(request, env);
    if (hashedIp) {
      const recent: unknown = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM telegram_login_nonces WHERE ip_hash = ? AND created_at > ?',
      ).bind(hashedIp, nowMs - 3600000).first();
      if (!isRow(recent) || !cleanInt(recent.n, 0, 1000000)) return internalError();
      if (recent.n >= 20) {
        return json({ detail: 'rate_limited', code: 'rate_limited', retry_after_seconds: 3600 },
          429, { 'cache-control': 'no-store', 'retry-after': '3600' });
      }
    }
    const nonce = telegramNonce();
    const nonceHash = await sha256Hex(nonce);
    // Atomic conditional insert (same pattern as OTP request):
    // the hourly per-prefix cap is re-checked inside the INSERT,
    // so parallel starts that all passed the read-side count
    // cannot all mint nonces past it.
    const inserted = metaChanges(await env.DB.prepare(
      'INSERT INTO telegram_login_nonces ' +
      '(id, nonce_hash, country_code, chat_id, status, ip_hash, expires_at, approved_at, consumed_at, created_at) ' +
      "SELECT ?, ?, ?, NULL, 'pending', ?, ?, NULL, NULL, ? " +
      'WHERE (? IS NULL OR (SELECT COUNT(*) FROM telegram_login_nonces ' +
      'WHERE ip_hash = ? AND created_at > ?) < 20)',
    ).bind(crypto.randomUUID(), nonceHash, country, hashedIp,
      nowMs + TELEGRAM_LOGIN_TTL_MS, nowMs,
      hashedIp, hashedIp, nowMs - 3600000).run());
    if (inserted === null) return internalError();
    if (inserted !== 1) {
      return json({ detail: 'rate_limited', code: 'rate_limited', retry_after_seconds: 3600 },
        429, { 'cache-control': 'no-store', 'retry-after': '3600' });
    }
    const pollToken = await telegramPollToken(
      nonceHash, env.SESSION_SIGNING_KEY as string);
    // Manual Response: the json helpers rightly refuse caller set-cookie.
    return new Response(JSON.stringify({
      ok: true,
      nonce,
      poll_token: pollToken,
      bot_url: 'https://t.me/' + username + '?start=' + nonce,
      telegram_bot_username: username,
      expires_in_seconds: Math.round(TELEGRAM_LOGIN_TTL_MS / 1000),
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': telegramPollCookie(request, pollToken),
      },
    });
  } catch (err) {
    return busyOrInternal(err);
  }
}

export async function handleTelegramLoginStatus(
  request: Request, env: Env,
): Promise<Response> {
  try {
    const body = await readBody(request);
    if (!body || typeof body.nonce !== 'string' ||
        !TELEGRAM_NONCE_RE.test(body.nonce)) {
      return errorJson(400, 'invalid_nonce', 'invalid_nonce');
    }
    if (body.platform !== undefined && body.platform !== 'web' &&
        body.platform !== 'android' && body.platform !== 'ios') {
      return errorJson(400, 'invalid_platform', 'invalid_platform');
    }
    const language = cleanLanguage(body as Record<string, unknown>);
    if (language === undefined) {
      return errorJson(400, 'unsupported_language', 'unsupported_language');
    }
    if (!dbOk(env.DB) || !signingKeyOk(env.SESSION_SIGNING_KEY)) {
      return notConfigured('telegram');
    }
    const db = env.DB;
    const nowMs = Date.now();
    const nonceHash = await sha256Hex(body.nonce);
    const row: unknown = await db.prepare(
      'SELECT id, country_code, chat_id, status, expires_at ' +
      'FROM telegram_login_nonces WHERE nonce_hash = ?',
    ).bind(nonceHash).first();
    const sane = isRow(row) && cleanId(row.id) &&
      parseSupportedCountry(row.country_code) === row.country_code &&
      (row.status === 'pending' || row.status === 'approved') &&
      cleanInt(row.expires_at, 1, nowMs + TELEGRAM_LOGIN_TTL_MS + 60000) &&
      (row.chat_id === null ||
        (typeof row.chat_id === 'string' && /^-?\d{1,20}$/.test(row.chat_id)));
    if (!sane) return errorJson(400, 'invalid_nonce', 'invalid_nonce');
    const nonceRow = row as Record<string, unknown>;
    // Claim binding: only the client that started this flow holds the
    // poll token. Checked before expiry/status so a nonce-only holder
    // (e.g. someone who saw the Telegram /start message) learns nothing
    // and can claim nothing, from any network. The client IP is never
    // consulted here -- rotating egress must not break the poll.
    const presented = presentedPollToken(request, body);
    const expected = await telegramPollToken(
      nonceHash, env.SESSION_SIGNING_KEY as string);
    if (!presented || !constantTimeEqual(presented, expected)) {
      return errorJson(400, 'invalid_nonce', 'invalid_nonce');
    }
    if ((nonceRow.expires_at as number) <= nowMs) {
      return errorJson(410, 'nonce_expired', 'nonce_expired');
    }
    if (nonceRow.status !== 'approved' || typeof nonceRow.chat_id !== 'string') {
      return jsonNoStore({ ok: true, status: 'pending' });
    }
    const destination = cleanDestination('telegram', nonceRow.chat_id);
    if (!destination) return errorJson(400, 'invalid_nonce', 'invalid_nonce');
    return await completeIdentityLogin({
      request, env, channel: 'telegram', destination,
      country: nonceRow.country_code as string, language,
      platform: body.platform === 'web' || body.platform === 'android' ||
          body.platform === 'ios' ? body.platform : null,
      consume: async () => {
        const consumed = await db.prepare(
          "UPDATE telegram_login_nonces SET status = 'consumed', consumed_at = ? " +
          "WHERE id = ? AND status = 'approved' AND expires_at > ?",
        ).bind(Date.now(), nonceRow.id, Date.now()).run();
        const changes = metaChanges(consumed);
        return changes === null ? 'error' : changes === 1 ? 'ok' : 'lost';
      },
      restore: async () => {
        await db.prepare(
          "UPDATE telegram_login_nonces SET status = 'approved', consumed_at = NULL " +
          "WHERE id = ? AND status = 'consumed'",
        ).bind(nonceRow.id).run();
      },
    });
  } catch (err) {
    return busyOrInternal(err);
  }
}

export async function handleTelegramWebhook(
  request: Request, env: Env,
): Promise<Response> {
  try {
    if (!providerConfigured('telegram', env) ||
        !present(env.TELEGRAM_WEBHOOK_SECRET) ||
        env.TELEGRAM_WEBHOOK_SECRET.length < 16 ||
        /[\s\u0000-\u001f\u007f]/.test(env.TELEGRAM_WEBHOOK_SECRET)) {
      return notConfigured('telegram');
    }
    const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
    const expected = env.TELEGRAM_WEBHOOK_SECRET;
    let diff = given.length ^ expected.length;
    for (let i = 0; i < Math.max(given.length, expected.length); i += 1) {
      diff |= (given.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
    }
    if (diff !== 0) {
      return errorJson(401, 'invalid_webhook_secret', 'invalid_webhook_secret');
    }
    const body: unknown = await readBody(request);
    const message = isRow(body) && isRow(body.message) ? body.message : null;
    const chat = message && isRow(message.chat) ? message.chat : null;
    const chatId = chat && typeof chat.id === 'number' &&
      Number.isSafeInteger(chat.id) && chat.id !== 0 ? String(chat.id) : null;
    // U-100: a login identity is the PERSON, never a chat. In a group
    // chat.id is the shared group id (negative), so approving a nonce
    // there would mint/bind a shared group account any member could
    // later claim. Approval/contact/reply require a private chat
    // where from.id === chat.id (Telegram always sends chat.type and
    // from on message updates; absence fails closed).
    const fromRow = message && isRow(message.from) ? message.from : null;
    const isPrivateSender = Boolean(chatId && chat &&
      chat.type === 'private' && fromRow &&
      typeof fromRow.id === 'number' &&
      Number.isSafeInteger(fromRow.id) && String(fromRow.id) === chatId);
    const text = message && typeof message.text === 'string'
      ? message.text.trim() : '';
    // S09 phone proof: a shared contact proves the number itself
    // only when Telegram says it is the sender's own contact
    // (contact.user_id == from.id, private chat) and it matches the
    // pending claim for this linked chat. Anything else is ignored.
    const contact = message && isRow(message.contact) ? message.contact : null;
    const from = message && isRow(message.from) ? message.from : null;
    if (isPrivateSender && chatId && contact && from && dbOk(env.DB) &&
        typeof contact.phone_number === 'string' &&
        typeof contact.user_id === 'number' &&
        typeof from.id === 'number' && contact.user_id === from.id &&
        String(from.id) === chatId) {
      try {
        const digits = contact.phone_number.replace(/[^0-9]/g, '');
        const shared = digits ? '+' + digits : '';
        const pending: unknown = await env.DB.prepare(
          "SELECT id, user_id, phone_e164 FROM phone_verifications " +
          "WHERE channel = 'telegram_contact' AND destination = ? " +
          'AND phone_e164 = ? AND expires_at > ?',
        ).bind(chatId, shared, Date.now()).first();
        if (isRow(pending) && typeof pending.user_id === 'string') {
          const nowMs = Date.now();
          await env.DB.batch([
            env.DB.prepare(
              'UPDATE users SET phone_e164 = ?, phone_verified_at = ?, ' +
              "phone_proof_method = 'telegram_contact', phone_proof_at = ?, " +
              'updated_at = ? WHERE id = ?',
            ).bind(shared, nowMs, nowMs, nowMs, pending.user_id),
            env.DB.prepare(
              'DELETE FROM phone_verifications WHERE user_id = ?',
            ).bind(pending.user_id),
          ]);
          await fetch(
            'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
            { method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId,
                text: 'Shaary: your phone number is verified. Return to Shaary.',
                reply_markup: { remove_keyboard: true } }) },
          ).catch(() => undefined);
        }
      } catch { /* stay 200; user can retry from the app */ }
      return jsonNoStore({ ok: true });
    }
    // One-tap approval: /start <nonce> from the site deep link binds
    // this chat to the pending login nonce; the polling client then
    // completes sign-in with no code typed anywhere.
    const startParam = text.startsWith('/start ')
      ? text.slice('/start '.length).trim() : '';
    let approved = false;
    let dbBusy = false;
    if (isPrivateSender && chatId && TELEGRAM_NONCE_RE.test(startParam) && dbOk(env.DB)) {
      try {
        const updated = metaChanges(await env.DB.prepare(
          "UPDATE telegram_login_nonces SET status = 'approved', chat_id = ?, approved_at = ? " +
          "WHERE nonce_hash = ? AND status = 'pending' AND expires_at > ?",
        ).bind(chatId, Date.now(), await sha256Hex(startParam), Date.now()).run());
        approved = updated === 1;
      } catch (err) {
        approved = false;
        dbBusy = isDbUnavailableError(err);
      }
    }
    // Always 200 for an authenticated update Telegram should not retry.
    if (isPrivateSender && chatId && (text === '/start' || text.startsWith('/start ') || text === '')) {
      const reply = approved
        ? 'Shaary: sign-in approved. Return to Shaary to continue.'
        : dbBusy
          ? 'Shaary: الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل. ' +
            '(The service is temporarily busy; try again in a few minutes.)'
          : 'Shaary sign-in: open Shaary and tap the Telegram sign-in ' +
            'button, then press Start here. Never share sign-in codes ' +
            'with anyone.';
      try {
        await fetch(
          'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: reply }),
          },
        );
      } catch { /* Telegram retries would duplicate; stay 200. */ }
    }
    return jsonNoStore({ ok: true });
  } catch {
    return internalError();
  }
}

export type AuthState =
  | { state: 'none' }
  | { state: 'unverifiable' }
  | { state: 'invalid' }
  | { state: 'valid'; claims: SessionClaims; mfaVerifiedAt: number | null };

// Session check for the guest-first gate. 'unverifiable' (bearer present but
// no signing key configured) is distinct from 'invalid' so the router can
// answer an honest 501 instead of pretending the token was checked.
// Per-request memo (quota audit 2027-01-02): several handlers
// authenticate, then call requireActor which authenticates the
// same Request again -- two session point-reads per request.
// Keyed by the Request object + env identity, so a reused
// request under a different env (tests) never inherits a verdict.
const authMemo = new WeakMap<object, { env: unknown; verdict: Promise<AuthState> }>();

export async function authenticateRequest(request: Request, env: Env): Promise<AuthState> {
  const memoizable = request !== null
    && (typeof request === 'object' || typeof request === 'function');
  if (memoizable) {
    const hit = authMemo.get(request as object);
    if (hit && hit.env === env) return hit.verdict;
  }
  const verdict = (async (): Promise<AuthState> => {
    try {
      return await authenticateRequestInner(request, env);
    } catch {
      // Containment: a DB/crypto failure is never a valid session and
      // never throws into the router.
      return { state: 'invalid' };
    }
  })();
  if (memoizable) {
    try { authMemo.set(request as object, { env, verdict }); } catch { /* unmemoized */ }
  }
  return verdict;
}

async function authenticateRequestInner(request: Request, env: Env): Promise<AuthState> {
  const token = bearerToken(request.headers.get('authorization'));
  if (!token) return { state: 'none' };
  if (!signingKeyOk(env.SESSION_SIGNING_KEY)) return { state: 'unverifiable' };
  const verdict = await verifySessionJwt(token, env.SESSION_SIGNING_KEY, {
    nowMs: Date.now(),
    expectedType: 'access',
  });
  if (!verdict.ok || !verdict.claims) return { state: 'invalid' };
  // A JWT alone is not a session: logout / revoke / logout-all / account
  // deletion must kill the access token immediately, on Phase 2 routes
  // exactly as on Phase 1 routes (session-account authenticate()).
  const claims = verdict.claims;
  // Every token this system mints carries clean sub/sid, a supported
  // country and a known role; anything else is malformed, not a session
  // with silently-null country/role for downstream isolation checks.
  if (!cleanId(claims.sid) || !cleanId(claims.sub)) return { state: 'invalid' };
  const country = parseSupportedCountry(
    typeof claims.country === 'string' ? claims.country : null,
  );
  if (!country || claims.country !== country) return { state: 'invalid' };
  if (typeof claims.role !== 'string' || !ROLES.includes(claims.role)) {
    return { state: 'invalid' };
  }
  const countryDb = (env as unknown as Record<string, unknown>)[`DB_${country}`];
  // A configured-but-malformed country DB is unverifiable; falling back
  // to the default DB would break country isolation.
  if (countryDb !== undefined && countryDb !== null && !dbOk(countryDb)) {
    return { state: 'unverifiable' };
  }
  const db = dbOk(countryDb) ? countryDb : env.DB;
  if (!dbOk(db)) return { state: 'unverifiable' };
  type SessionRow = {
    user_id: string; token_hash: string; expires_at: number;
    revoked_at: number | null; mfa_verified_at?: number | null;
  };
  let session: unknown;
  try {
    session = await db
      .prepare(
        'SELECT user_id, token_hash, expires_at, revoked_at, mfa_verified_at FROM sessions WHERE id = ?',
      )
      .bind(claims.sid)
      .first<SessionRow>();
  } catch (err) {
    // Pre-0052 database (migration not yet applied): ordinary auth
    // must not break for every user; the missing stamp reads as
    // unverified, so staff privilege stays fail-closed (S07).
    if (!/(no such column|has no column named).*mfa_verified_at/i.test(String(err))) throw err;
    session = await db
      .prepare(
        'SELECT user_id, token_hash, expires_at, revoked_at FROM sessions WHERE id = ?',
      )
      .bind(claims.sid)
      .first<SessionRow>();
  }
  if (
    !isRow(session) ||
    session.user_id !== claims.sub ||
    session.revoked_at !== null ||
    !cleanInt(session.expires_at, 1, 253402300799999) ||
    session.expires_at <= Date.now() ||
    typeof session.token_hash !== 'string' ||
    session.token_hash !== (await sha256Hex(token))
  ) {
    return { state: 'invalid' };
  }
  const stamp = (session as { mfa_verified_at?: unknown }).mfa_verified_at;
  return { state: 'valid', claims,
    mfaVerifiedAt: typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 ? stamp : null };
}
