// Phase 1 slice: MFA TOTP (RFC 4226 HOTP / RFC 6238 TOTP) + recovery codes
// + login step-up challenge token.
//
// Pure, dependency-free logic (WebCrypto only: identical in Workers and
// Node >= 19), in the same style as src/auth.mjs. This module does NOT talk
// to D1 and does NOT register routes: callers (a later wiring slice) load a
// user_mfa row, call these functions, and persist the returned record.
// Persistence MUST be atomic/conditional or the protections below are
// raceable; the exact statements are spelled out in
// migrations/0002_mfa.sql (conditional last_counter advance, conditional
// recovery-code consume, delete+insert in one transaction on regenerate).
//
// SECRET STORAGE HONESTY (read before going live):
//   * A TOTP secret is a shared secret: unlike a password it cannot be
//     hashed, because verification needs the original. It must therefore
//     be encrypted at rest (envelope encryption). This module implements
//     AES-256-GCM with a random 96-bit IV per secret, key from the
//     MFA_ENCRYPTION_KEY env secret (base64, exactly 32 bytes), AAD bound
//     to the user id. Only the ciphertext string ("v1.<iv>.<ct>") is ever
//     stored in user_mfa.secret_encrypted.
//   * If MFA_ENCRYPTION_KEY is missing/invalid, enrollment REFUSES with a
//     503-shaped result. It never falls back to plaintext storage.
//   * The owner must provision MFA_ENCRYPTION_KEY (e.g. `openssl rand
//     -base64 32` -> wrangler secret) before MFA can be offered, and must
//     plan key rotation: losing the key makes every enrolled secret
//     undecryptable (users fall back to recovery codes / re-enrollment).
//     Rotation (re-encrypt under a v2 key) is NOT implemented here.
//   * Recovery codes, by contrast, ARE stored only as salted SHA-256
//     hashes (they are high-entropy random strings, so a fast hash is
//     appropriate); plaintext is shown exactly once.
//
// Time convention: every `nowMs` is epoch MILLISECONDS, matching D1.
// ASCII-only file (repo guards); user-facing copy lives in the clients.

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_SECRET_BYTES = 20; // 160-bit secret (RFC 4226 recommends >= 128)
export const TOTP_WINDOW_STEPS = 1; // accept counter-1, counter, counter+1
export const MFA_MAX_FAILED_ATTEMPTS = 5;
export const MFA_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes after 5 failures
export const MFA_PENDING_TTL_MS = 10 * 60 * 1000; // unconfirmed enrollment expires
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60; // login step-up token lifetime
export const RECOVERY_CODE_COUNT = 10;
export const MFA_ISSUER_DEFAULT = 'Alhrajplus';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Malformed-input hardening (2026-12-22 audit): every exported function
// reads only OWN data properties (inherited fields and accessors are
// treated as absent/invalid, never invoked), validates identity/time/
// count inputs fail-closed, and bounds attacker-controlled lengths.
// Valid inputs (plain DB rows / plain option objects) behave exactly
// as before.
const INVALID = Symbol('invalid');
const MAX_NOW_MS = 253402300799999; // 9999-12-31T23:59:59.999Z
const BAD_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const FORMAT_CHARS = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;

function own(obj, key) {
  if (obj === INVALID) return INVALID;
  if (!obj || typeof obj !== 'object') return INVALID;
  try {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    if (!d) return undefined;
    return 'value' in d ? d.value : INVALID;
  } catch {
    return INVALID;
  }
}

function optionsOrInvalid(options) {
  if (options === undefined) return {};
  if (!options || typeof options !== 'object' || Array.isArray(options)) return INVALID;
  return options;
}

function isValidUserId(v) {
  if (typeof v === 'string') {
    return v.length >= 1 && v.length <= 128 && v.trim().length > 0 && !BAD_TEXT.test(v);
  }
  return Number.isSafeInteger(v) && v >= 0;
}

function isValidNowMs(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_NOW_MS;
}

function isValidText(v, maxLength) {
  return typeof v === 'string' && v.trim().length >= 1
    && v.length <= maxLength && !BAD_TEXT.test(v);
}

// ---------------------------------------------------------------------------
// Small encoding helpers (base64url / base32), constant-time compare.
// Duplicated in miniature from auth.mjs on purpose: slices stay independent
// until a shared util slice is approved; no existing file is edited here.
// ---------------------------------------------------------------------------

function bytesToB64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function b64UrlToBytes(s) {
  if (typeof s !== 'string' || s.length > 4096 || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// Standard base64 (with padding / + /), as produced by `openssl rand
// -base64 32` for MFA_ENCRYPTION_KEY. Also accepts base64url.
function b64ToBytes(s) {
  if (typeof s !== 'string' || s.length > 256) return null;
  const t = s.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
  // Exactly one alphabet (standard or url), padding only at the end in
  // a canonical position; mixed alphabets are not a real key encoding.
  const standard = /^[A-Za-z0-9+/]+={0,2}$/.test(t);
  const url = /^[A-Za-z0-9_-]+={0,2}$/.test(t);
  if (!standard && !url) return null;
  if (t.includes('=') && t.length % 4 !== 0) return null;
  return b64UrlToBytes(t.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''));
}

export function timingSafeEqualBytes(a, b) {
  // Non-byte inputs are never "equal": coercing both sides to empty
  // arrays made timingSafeEqualBytes('abc', 'xyz') return true.
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  if (a.length > 65536 || b.length > 65536) return false;
  const x = a;
  const y = b;
  const len = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < len; i++) {
    diff |= (x[i % Math.max(x.length, 1)] ?? 0) ^ (y[i % Math.max(y.length, 1)] ?? 0);
  }
  return diff === 0;
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));
}

function randomBytes(n) {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function randomId() {
  // 128-bit random id, hex. (Row ids elsewhere are ULID TEXT; any unique
  // TEXT works for mfa_recovery_codes.id.)
  return [...randomBytes(16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Base32 (RFC 4648, alphabet A-Z2-7). Encoding emits no padding (the form
// authenticator apps expect in otpauth URIs); decoding tolerates lower
// case, spaces, hyphens and optional padding, and rejects anything else.
// ---------------------------------------------------------------------------

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 4096) return null;
  const input = bytes;
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(raw) {
  if (typeof raw !== 'string' || raw.length > 1024) return null;
  // ASCII only before upper-casing: Unicode case folding fabricates
  // alphabet letters (sharp-s -> SS, ligature ff -> FF).
  if (!/^[A-Za-z2-7\t\n\r -]*=*$/.test(raw)) return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (s.length === 0 || !/^[A-Z2-7]+$/.test(s)) return null;
  // Valid unpadded lengths mod 8 are 0,2,4,5,7; 1,3,6 cannot encode bytes.
  if ([1, 3, 6].includes(s.length % 8)) return null;
  const out = [];
  let bits = 0;
  let value = 0;
  for (const ch of s) {
    value = (value << 5) | B32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const bytes = new Uint8Array(out);
  // Canonical form only: non-zero trailing pad bits (MZ vs MY) are a
  // second encoding of the same secret and are rejected.
  if (base32Encode(bytes) !== s) return null;
  return bytes;
}

// 160-bit secret -> 32 base32 chars. Returned as base32 because that is
// what the user types/scans and what gets encrypted for storage.
export function generateTotpSecret() {
  return base32Encode(randomBytes(TOTP_SECRET_BYTES));
}

function secretToBytes(secret) {
  // 80..512-bit secrets only: generated secrets are 160-bit; a 1-byte
  // "secret" from a corrupt row must not verify codes.
  const bytes = secret instanceof Uint8Array ? secret : base32Decode(secret);
  return bytes && bytes.length >= 10 && bytes.length <= 64 ? bytes : null;
}

// ---------------------------------------------------------------------------
// HOTP (RFC 4226) / TOTP (RFC 6238) via WebCrypto HMAC.
// SHA-1 is the interoperable default (every authenticator app); SHA-256 is
// supported for clients that advertise it. SHA-512 is intentionally not
// offered: app support is spotty and it buys nothing here.
// ---------------------------------------------------------------------------

function normalizeAlgorithm(raw) {
  if (raw === undefined) return 'SHA-1';
  if (typeof raw !== 'string' || raw.length > 16) return null;
  const a = raw.trim().toUpperCase().replace(/[-_]/g, '');
  if (a === 'SHA1') return 'SHA-1';
  if (a === 'SHA256') return 'SHA-256';
  return null;
}

export async function hotp(secret, counter, options = {}) {
  const opts = optionsOrInvalid(options);
  const keyBytes = secretToBytes(secret);
  const algorithm = normalizeAlgorithm(own(opts, 'algorithm'));
  const digitsRaw = own(opts, 'digits');
  const digits = digitsRaw === undefined ? TOTP_DIGITS : digitsRaw;
  if (!keyBytes || !algorithm) return null;
  if (!Number.isInteger(digits) || digits < 6 || digits > 10) return null;
  // Counter is an integer in the 64-bit HOTP space; strings/booleans/
  // arrays are not coerced, and >= 2^64 must not wrap to a low counter.
  let c;
  if (typeof counter === 'bigint') c = counter;
  else if (Number.isSafeInteger(counter) && counter >= 0) c = BigInt(counter);
  else return null;
  if (c < 0n || c > 18446744073709551615n) return null;
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, c, false); // 8-byte big-endian
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash: algorithm }, false, ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const offset = mac[mac.length - 1] & 0x0f; // dynamic truncation
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function totpCounter(nowMs, periodSeconds = TOTP_PERIOD_SECONDS) {
  if (!isValidNowMs(nowMs)) return null;
  if (typeof periodSeconds !== 'number' || !Number.isFinite(periodSeconds)
      || periodSeconds < 1 || periodSeconds > 86400) return null;
  const counter = Math.floor(nowMs / 1000 / periodSeconds);
  return Number.isSafeInteger(counter) ? counter : null;
}

export async function totp(secret, nowMs, options = {}) {
  const opts = optionsOrInvalid(options);
  const periodRaw = own(opts, 'periodSeconds');
  const counter = totpCounter(nowMs, periodRaw === undefined ? TOTP_PERIOD_SECONDS : periodRaw);
  if (counter === null) return null;
  return hotp(secret, counter, options);
}

export function normalizeTotpCode(raw, digits = TOTP_DIGITS) {
  if (!Number.isInteger(digits) || digits < 6 || digits > 10) return null;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) return null;
    raw = String(raw);
  }
  if (typeof raw !== 'string' || raw.length > 64) return null;
  // Fold Arabic-Indic (U+0660-0669), Eastern Arabic (U+06F0-06F9) and
  // fullwidth (U+FF10-FF19) digits to ASCII: an Egyptian/Gulf keyboard
  // typing the correct code must not read as malformed and burn one of
  // the 5 lockout attempts. Folding only maps digit glyphs 1:1, so a
  // wrong code stays wrong.
  const folded = String(raw).replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (ch) => {
    const cp = ch.codePointAt(0);
    const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(cp - zero);
  });
  const s = folded.replace(FORMAT_CHARS, '').replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${digits}}$`).test(s) ? s : null;
}

// Stateless verification with a +/-1 step window and replay protection.
// `lastCounter` is the highest counter ever accepted for this user
// (user_mfa.last_counter); a code matching a counter <= lastCounter is a
// replay and is rejected even inside the window. On success the caller
// MUST persist `counter` as the new last_counter (conditionally, see the
// migration) before treating the login as complete.
export async function verifyTotp(input) {
  const secret = own(input, 'secret');
  const code = own(input, 'code');
  const nowMs = own(input, 'nowMs');
  const lastCounterRaw = own(input, 'lastCounter');
  const lastCounter = lastCounterRaw === undefined ? null : lastCounterRaw;
  const windowRaw = own(input, 'windowSteps');
  const windowSteps = windowRaw === undefined ? TOTP_WINDOW_STEPS : windowRaw;
  const digitsRaw = own(input, 'digits');
  const digits = digitsRaw === undefined ? TOTP_DIGITS : digitsRaw;
  const algorithm = own(input, 'algorithm');
  const periodRaw = own(input, 'periodSeconds');
  const periodSeconds = periodRaw === undefined ? TOTP_PERIOD_SECONDS : periodRaw;
  const submitted = normalizeTotpCode(code, digits);
  if (!submitted || secret === INVALID) {
    return { ok: false, reason: 'malformed', counter: null };
  }
  if (!secretToBytes(secret)) return { ok: false, reason: 'bad_secret', counter: null };
  const current = totpCounter(nowMs, periodSeconds);
  if (current === null) return { ok: false, reason: 'malformed', counter: null };
  // Hostile configuration is malformed, never silently widened (a
  // string windowSteps used to fall back to the +/-1 default) and a
  // corrupt lastCounter (NaN) must not disable replay protection.
  if (!Number.isInteger(windowSteps) || windowSteps < 0 || windowSteps > 2
      || !normalizeAlgorithm(algorithm)
      || (lastCounter !== null
        && !(Number.isSafeInteger(lastCounter) && lastCounter >= 0))) {
    return { ok: false, reason: 'malformed', counter: null };
  }
  const window = windowSteps;
  // Check every counter in the window (no early exit on match position).
  let matched = null;
  for (let delta = -window; delta <= window; delta++) {
    const counter = current + delta;
    if (counter < 0) continue;
    const expected = await hotp(secret, counter, { digits, algorithm });
    if (expected && timingSafeEqualString(expected, submitted)) matched = counter;
  }
  if (matched === null) return { ok: false, reason: 'mismatch', counter: null };
  if (lastCounter !== null && lastCounter !== undefined && matched <= lastCounter) {
    return { ok: false, reason: 'replay', counter: matched };
  }
  return { ok: true, reason: 'ok', counter: matched };
}

export function buildOtpauthUri(input) {
  const secretBase32 = own(input, 'secretBase32');
  const account = own(input, 'account');
  const issuerRaw = own(input, 'issuer');
  const issuer = issuerRaw === undefined ? MFA_ISSUER_DEFAULT : issuerRaw;
  const algorithm = own(input, 'algorithm');
  const digitsRaw = own(input, 'digits');
  const digits = digitsRaw === undefined ? TOTP_DIGITS : digitsRaw;
  const periodRaw = own(input, 'periodSeconds');
  const periodSeconds = periodRaw === undefined ? TOTP_PERIOD_SECONDS : periodRaw;
  // A URI the authenticator reads differently from the verifier (bad
  // digits/period), a weak secret, or bidi/control spoofing in the
  // label must never be issued.
  if (!secretToBytes(secretBase32) || !isValidText(account, 254)
      || !isValidText(issuer, 64)
      || !Number.isInteger(digits) || digits < 6 || digits > 10
      || !Number.isInteger(periodSeconds) || periodSeconds < 1 || periodSeconds > 86400) {
    return null;
  }
  const algo = normalizeAlgorithm(algorithm);
  if (!algo) return null;
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account.trim())}`;
  const params = new URLSearchParams({
    secret: secretBase32.replace(/[\s-]/g, '').toUpperCase(),
    issuer,
    algorithm: algo.replace('-', ''),
    digits: String(digits),
    period: String(periodSeconds),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Envelope encryption of the TOTP secret at rest: AES-256-GCM, random
// 96-bit IV, key = MFA_ENCRYPTION_KEY (base64, exactly 32 bytes), AAD
// binds the ciphertext to one user so a row copied to another user fails
// to decrypt. Stored form: "v1.<iv b64url>.<ciphertext+tag b64url>".
// ---------------------------------------------------------------------------

export class MfaConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MfaConfigError';
    this.code = 'mfa_encryption_unavailable';
    this.status = 503;
  }
}

export function parseMfaEncryptionKey(raw) {
  const bytes = b64ToBytes(raw);
  return bytes && bytes.length === 32 ? bytes : null;
}

export function isMfaEncryptionConfigured(raw) {
  return parseMfaEncryptionKey(raw) !== null;
}

async function importAesKey(rawKey) {
  const bytes = parseMfaEncryptionKey(rawKey);
  if (!bytes) {
    throw new MfaConfigError(
      'MFA_ENCRYPTION_KEY is missing or not base64 of exactly 32 bytes; refusing to handle TOTP secrets.',
    );
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, [
    'encrypt', 'decrypt',
  ]);
}

function aadFor(userId) {
  return encoder.encode(`alhrajplus:mfa:v1:${String(userId)}`);
}

export async function encryptTotpSecret(secretBase32, rawKey, options = {}) {
  // The AAD user binding is mandatory: encrypting under an empty user
  // id would let a copied row decrypt for any other account.
  const userId = own(optionsOrInvalid(options), 'userId');
  if (!secretToBytes(secretBase32) || !isValidUserId(userId)) return null;
  const key = await importAesKey(rawKey); // throws MfaConfigError (503)
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aadFor(userId) },
    key,
    encoder.encode(secretBase32.toUpperCase().replace(/[\s-]/g, '')),
  ));
  return `v1.${bytesToB64Url(iv)}.${bytesToB64Url(ct)}`;
}

// Returns the base32 secret, or null for malformed/tampered/wrong-user
// ciphertext. Throws MfaConfigError only when the KEY is unconfigured, so
// callers can answer an honest 503 instead of "wrong code".
export async function decryptTotpSecret(stored, rawKey, options = {}) {
  const key = await importAesKey(rawKey);
  const userId = own(optionsOrInvalid(options), 'userId');
  if (!isValidUserId(userId)) return null;
  if (typeof stored !== 'string' || stored.length > 1024) return null;
  const parts = stored.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const iv = b64UrlToBytes(parts[1]);
  const ct = b64UrlToBytes(parts[2]);
  if (!iv || iv.length !== 12 || !ct || ct.length < 17 || ct.length > 256) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aadFor(userId) }, key, ct,
    );
    const secret = decoder.decode(plain);
    return secretToBytes(secret) ? secret : null;
  } catch {
    return null; // GCM tag mismatch: tampered, wrong key, or wrong user
  }
}

// ---------------------------------------------------------------------------
// Recovery codes: 10 codes, XXXX-XXXX-XXXX-XXXX from a 31-symbol
// unambiguous alphabet (~79 bits each, rejection-sampled: bytes >= 248
// are redrawn so every symbol is equiprobable).
// Only salted SHA-256 hashes are stored: "v1:<salt b64url>:<hash b64url>",
// hash input binds user id + normalized code. Single-use via used_at.
// ---------------------------------------------------------------------------

const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/L/O/0/1

export function normalizeRecoveryCode(raw) {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  // ASCII only before upper-casing (ligature ff -> FF fabricated a
  // valid-looking code); zero-width paste artifacts are stripped.
  const stripped = raw.replace(FORMAT_CHARS, '');
  if (!/^[A-Za-z2-9\t\n\r -]*$/.test(stripped)) return null;
  const s = stripped.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z2-9]{16}$/.test(s) ? s : null;
}

function formatRecoveryCode(normalized) {
  return normalized.match(/.{4}/g).join('-');
}

async function hashRecoveryCode(userId, normalized, saltBytes) {
  const material = encoder.encode(`recovery:${String(userId)}:${normalized}`);
  const joined = new Uint8Array(saltBytes.length + material.length);
  joined.set(saltBytes, 0);
  joined.set(material, saltBytes.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', joined));
}

export async function generateRecoveryCodes(userId, options = {}) {
  const opts = optionsOrInvalid(options);
  const countRaw = own(opts, 'count');
  const count = countRaw === undefined ? RECOVERY_CODE_COUNT : countRaw;
  const nowRaw = own(opts, 'nowMs');
  const nowMs = nowRaw === undefined ? null : nowRaw;
  // Programmer-error inputs throw instead of returning an empty set a
  // caller could persist over the user's existing recovery codes.
  if (!isValidUserId(userId) || !Number.isInteger(count) || count < 1 || count > 50
      || (nowMs !== null && !isValidNowMs(nowMs))) {
    throw new RangeError('generateRecoveryCodes: invalid userId, count, or nowMs');
  }
  const codes = [];
  const records = [];
  for (let i = 0; i < count; i++) {
    let normalized = '';
    while (normalized.length < 16) {
      for (const b of randomBytes(16)) {
        if (b >= 248) continue; // 248 = 8 * 31, rejection bound
        normalized += RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length];
        if (normalized.length === 16) break;
      }
    }
    const salt = randomBytes(16);
    const hash = await hashRecoveryCode(userId, normalized, salt);
    codes.push(formatRecoveryCode(normalized)); // shown once, never stored
    records.push({
      id: randomId(),
      user_id: userId,
      code_hash: `v1:${bytesToB64Url(salt)}:${bytesToB64Url(hash)}`,
      used_at: null,
      created_at: nowMs,
    });
  }
  return { codes, records };
}

// Checks a submitted code against stored records. On success returns a NEW
// records array with that code's used_at set; the caller must persist the
// consume conditionally (UPDATE ... WHERE id=? AND used_at IS NULL and
// check rows-affected) so two parallel requests cannot spend one code.
export async function verifyRecoveryCode(input) {
  const records = own(input, 'records');
  const userId = own(input, 'userId');
  const code = own(input, 'code');
  const nowMs = own(input, 'nowMs');
  const normalized = normalizeRecoveryCode(code);
  if (!normalized || !Array.isArray(records) || records.length > 1000
      || !isValidUserId(userId) || !isValidNowMs(nowMs)) {
    return {
      ok: false, reason: 'malformed',
      records: Array.isArray(records) ? records : [], recordId: null,
    };
  }
  let matchedId = null;
  let hasMatch = false;
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    if (own(record, 'user_id') !== userId || own(record, 'used_at') !== null) continue;
    const codeHash = own(record, 'code_hash');
    const parts = typeof codeHash === 'string' && codeHash.length <= 256
      ? codeHash.split(':') : [];
    if (parts.length !== 3 || parts[0] !== 'v1') continue;
    const salt = b64UrlToBytes(parts[1]);
    const storedHash = b64UrlToBytes(parts[2]);
    // Exact generated shape only: an empty/short salt record is not a
    // weaker-but-valid credential.
    if (!salt || salt.length !== 16 || !storedHash || storedHash.length !== 32) continue;
    const id = own(record, 'id');
    if (!(typeof id === 'string' && id.length >= 1 && id.length <= 128)
        && !Number.isSafeInteger(id)) continue;
    const candidate = await hashRecoveryCode(userId, normalized, salt);
    if (timingSafeEqualBytes(candidate, storedHash)) {
      matchedId = id; // id 0 is a real id; track the match separately
      hasMatch = true;
    }
  }
  if (!hasMatch) return { ok: false, reason: 'mismatch', records, recordId: null };
  return {
    ok: true,
    reason: 'ok',
    recordId: matchedId,
    records: records.map((r) => (r && typeof r === 'object' && own(r, 'id') === matchedId
      ? { ...cloneRecord(r), used_at: nowMs } : r)),
  };
}

// Regeneration invalidates every old code: the returned record set
// replaces the old one wholesale. Caller MUST delete old rows and insert
// these in a single D1 transaction/batch, or old codes survive.
export async function regenerateRecoveryCodes(input) {
  const userId = own(input, 'userId');
  const nowMs = own(input, 'nowMs');
  const previousRecords = own(input, 'previousRecords');
  const fresh = await generateRecoveryCodes(userId, { nowMs });
  let invalidatedCount = 0;
  try {
    if (Array.isArray(previousRecords)) invalidatedCount = previousRecords.length;
  } catch { invalidatedCount = 0; }
  return { codes: fresh.codes, records: fresh.records, invalidatedCount };
}

// ---------------------------------------------------------------------------
// Enrollment / verification / disable state machine over a user_mfa row:
//   { user_id, secret_encrypted, enabled_at, last_counter,
//     failed_attempts, locked_until, created_at, updated_at }
// enabled_at NULL = pending (secret issued, not yet confirmed); pending
// rows never satisfy a login challenge. Disabling deletes the row.
// Every function returns the next record for the caller to persist; none
// mutates its input.
// ---------------------------------------------------------------------------

function cloneRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const out = {};
  let keys;
  try { keys = Reflect.ownKeys(record); } catch { return null; }
  for (const key of keys) {
    let d;
    try { d = Object.getOwnPropertyDescriptor(record, key); } catch { continue; }
    if (!d || !d.enumerable || !('value' in d)) continue; // never invoke getters
    Object.defineProperty(out, key, {
      value: d.value, enumerable: true, writable: true, configurable: true,
    });
  }
  return out;
}

function isLocked(record, nowMs) {
  const lockedUntil = own(record, 'locked_until');
  if (lockedUntil === null || lockedUntil === undefined) return false;
  // A corrupt lock timestamp fails closed (locked), never open.
  if (!isValidNowMs(lockedUntil)) return true;
  return lockedUntil > nowMs;
}

function isEnabledRecord(record) {
  const enabledAt = own(record, 'enabled_at');
  return typeof enabledAt === 'number' && Number.isFinite(enabledAt)
    && enabledAt > 0 && enabledAt <= MAX_NOW_MS;
}

function hasEnabledMarker(record) {
  const enabledAt = own(record, 'enabled_at');
  return enabledAt !== null && enabledAt !== undefined;
}

function sanitizedFailedAttempts(record) {
  const v = own(record, 'failed_attempts');
  if (Number.isSafeInteger(v) && v >= 0) return Math.min(v, 1000000);
  if (v === null || v === undefined) return 0;
  // Corrupt counter (NaN/negative/string) counts as already at the
  // limit so the next failure locks instead of never locking.
  return MFA_MAX_FAILED_ATTEMPTS;
}

// Applies one failed attempt: increments the counter, locks at the limit.
// An expired lock resets the counter before counting the new failure.
function registerFailure(record, nowMs) {
  const next = cloneRecord(record);
  const lockedUntil = own(record, 'locked_until');
  let attempts = sanitizedFailedAttempts(record);
  if (isValidNowMs(lockedUntil) && lockedUntil <= nowMs) {
    attempts = 0;
    next.locked_until = null;
  }
  next.failed_attempts = attempts + 1;
  if (next.failed_attempts >= MFA_MAX_FAILED_ATTEMPTS) {
    next.locked_until = nowMs + MFA_LOCKOUT_MS;
  }
  next.updated_at = nowMs;
  return next;
}

function registerSuccess(record, nowMs, counter) {
  const next = cloneRecord(record);
  next.failed_attempts = 0;
  next.locked_until = null;
  if (counter !== null && counter !== undefined) next.last_counter = counter;
  next.updated_at = nowMs;
  return next;
}

function failureResult(reason, record, nowMs) {
  const locked = record ? isLocked(record, nowMs) : false;
  const attempts = record ? sanitizedFailedAttempts(record) : 0;
  const lockedUntil = record ? own(record, 'locked_until') : null;
  return {
    ok: false,
    reason: locked && reason !== 'locked' ? 'locked' : reason,
    record,
    failedAttempts: attempts,
    attemptsRemaining: Math.max(0, MFA_MAX_FAILED_ATTEMPTS - attempts),
    lockedUntil: isValidNowMs(lockedUntil) ? lockedUntil : null,
  };
}

// Step 1: issue a pending secret. Refuses (503) without an encryption key
// and refuses (409) to silently replace an ACTIVE enrollment; replacing a
// still-pending one is allowed (user lost the QR before confirming).
export async function beginMfaEnrollment(input) {
  const userId = own(input, 'userId');
  const accountLabel = own(input, 'accountLabel');
  const encryptionKey = own(input, 'encryptionKey');
  const nowMs = own(input, 'nowMs');
  const issuerRaw = own(input, 'issuer');
  const issuer = issuerRaw === undefined ? MFA_ISSUER_DEFAULT : issuerRaw;
  const existingRaw = own(input, 'existingRecord');
  const existingRecord = existingRaw === undefined ? null : existingRaw;
  if (!isValidUserId(userId) || !isValidText(accountLabel, 254)
      || !isValidText(issuer, 64) || !isValidNowMs(nowMs)
      || (existingRecord !== null
        && (typeof existingRecord !== 'object' || Array.isArray(existingRecord)))) {
    return { ok: false, status: 400, reason: 'malformed' };
  }
  if (!isMfaEncryptionConfigured(encryptionKey)) {
    return { ok: false, status: 503, reason: 'encryption_unavailable' };
  }
  // Any enabled marker (even a corrupt one) blocks silent replacement
  // of a possibly-active enrollment.
  if (existingRecord && hasEnabledMarker(existingRecord)) {
    return { ok: false, status: 409, reason: 'already_enabled' };
  }
  const secretBase32 = generateTotpSecret();
  const secretEncrypted = await encryptTotpSecret(secretBase32, encryptionKey, { userId });
  const otpauthUri = buildOtpauthUri({ secretBase32, account: accountLabel, issuer });
  if (!secretEncrypted || !otpauthUri) {
    return { ok: false, status: 503, reason: 'encryption_unavailable' };
  }
  return {
    ok: true,
    status: 200,
    reason: 'pending',
    // Shown to the user exactly once (QR + manual entry); never persisted
    // or logged in plaintext.
    secretBase32,
    otpauthUri,
    record: {
      user_id: userId,
      secret_encrypted: secretEncrypted,
      enabled_at: null,
      last_counter: null,
      failed_attempts: 0,
      locked_until: null,
      created_at: nowMs,
      updated_at: nowMs,
    },
  };
}

// Step 2: confirm with a code from the authenticator. Activates the
// enrollment, seeds last_counter with the confirm counter (so that same
// code cannot be replayed as the first login code), and issues the 10
// recovery codes (plaintext once + hash records to store).
export async function confirmMfaEnrollment(input) {
  const record = own(input, 'record');
  const code = own(input, 'code');
  const encryptionKey = own(input, 'encryptionKey');
  const nowMs = own(input, 'nowMs');
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, status: 404, reason: 'not_enrolled', record: null };
  }
  if (!isValidNowMs(nowMs)) {
    return { ok: false, status: 400, reason: 'malformed', record: cloneRecord(record) };
  }
  if (hasEnabledMarker(record)) {
    return { ok: false, status: 409, reason: 'already_enabled', record: cloneRecord(record) };
  }
  if (!isMfaEncryptionConfigured(encryptionKey)) {
    return { ok: false, status: 503, reason: 'encryption_unavailable', record: cloneRecord(record) };
  }
  if (isLocked(record, nowMs)) {
    return { ...failureResult('locked', cloneRecord(record), nowMs), status: 423 };
  }
  // Pending expiry fails closed: a missing/corrupt/future created_at
  // must not make a pending secret confirmable forever.
  const createdAt = own(record, 'created_at');
  if (!isValidNowMs(createdAt) || createdAt > nowMs + 60000
      || nowMs - createdAt > MFA_PENDING_TTL_MS) {
    return { ok: false, status: 410, reason: 'pending_expired', record: cloneRecord(record) };
  }
  const secret = await decryptTotpSecret(own(record, 'secret_encrypted'), encryptionKey, {
    userId: own(record, 'user_id'),
  });
  if (!secret) {
    return { ok: false, status: 503, reason: 'secret_undecryptable', record: cloneRecord(record) };
  }
  const verdict = await verifyTotp({
    secret, code, nowMs, lastCounter: own(record, 'last_counter'),
  });
  if (!verdict.ok) {
    const next = registerFailure(record, nowMs);
    return { ...failureResult(verdict.reason, next, nowMs), status: 401 };
  }
  const activated = registerSuccess(record, nowMs, verdict.counter);
  activated.enabled_at = nowMs;
  const recovery = await generateRecoveryCodes(own(record, 'user_id'), { nowMs });
  return {
    ok: true,
    status: 200,
    reason: 'enabled',
    record: activated,
    recoveryCodes: recovery.codes, // shown once
    recoveryRecords: recovery.records,
  };
}

// Login step-up verification against an ACTIVE enrollment. Enforces the
// lockout (5 failures -> 15 min; even a correct code is refused while
// locked) and replay protection via last_counter.
export async function verifyMfaCode(input) {
  const record = own(input, 'record');
  const code = own(input, 'code');
  const encryptionKey = own(input, 'encryptionKey');
  const nowMs = own(input, 'nowMs');
  if (!record || typeof record !== 'object' || Array.isArray(record)
      || !isEnabledRecord(record)) {
    return { ok: false, status: 404, reason: 'not_enabled', record: cloneRecord(record) };
  }
  // A NaN clock must neither unlock a locked record nor corrupt the
  // lockout state on the failure path.
  if (!isValidNowMs(nowMs)) {
    return { ok: false, status: 400, reason: 'malformed', record: cloneRecord(record) };
  }
  if (!isMfaEncryptionConfigured(encryptionKey)) {
    return { ok: false, status: 503, reason: 'encryption_unavailable', record: cloneRecord(record) };
  }
  if (isLocked(record, nowMs)) {
    return { ...failureResult('locked', cloneRecord(record), nowMs), status: 423 };
  }
  const secret = await decryptTotpSecret(own(record, 'secret_encrypted'), encryptionKey, {
    userId: own(record, 'user_id'),
  });
  if (!secret) {
    return { ok: false, status: 503, reason: 'secret_undecryptable', record: cloneRecord(record) };
  }
  const verdict = await verifyTotp({
    secret, code, nowMs, lastCounter: own(record, 'last_counter'),
  });
  if (!verdict.ok) {
    const next = registerFailure(record, nowMs);
    return { ...failureResult(verdict.reason, next, nowMs), status: 401 };
  }
  return {
    ok: true,
    status: 200,
    reason: 'ok',
    counter: verdict.counter,
    record: registerSuccess(record, nowMs, verdict.counter),
  };
}

// Accepts either a fresh TOTP code or a single-use recovery code. Used for
// login fallback and for disabling. Exactly one failure is registered per
// call, whichever path was tried; shape decides the path (6 digits = TOTP,
// 16 recovery chars = recovery), anything else is one malformed failure.
async function verifyTotpOrRecovery(input) {
  const record = own(input, 'record');
  const recoveryRaw = own(input, 'recoveryRecords');
  const recoveryRecords = recoveryRaw === undefined ? [] : recoveryRaw;
  const code = own(input, 'code');
  const encryptionKey = own(input, 'encryptionKey');
  const nowMs = own(input, 'nowMs');
  if (!isValidNowMs(nowMs) || !Array.isArray(recoveryRecords)) {
    return {
      ok: false, status: 400, reason: 'malformed', method: null,
      record: cloneRecord(record),
      recoveryRecords: Array.isArray(recoveryRecords) ? recoveryRecords : [],
    };
  }
  if (normalizeTotpCode(code)) {
    const verdict = await verifyMfaCode({ record, code, encryptionKey, nowMs });
    return { ...verdict, method: 'totp', recoveryRecords };
  }
  if (normalizeRecoveryCode(code)) {
    if (!record || typeof record !== 'object' || Array.isArray(record)
        || !isEnabledRecord(record)) {
      return {
        ok: false, status: 404, reason: 'not_enabled', method: 'recovery',
        record: cloneRecord(record), recoveryRecords,
      };
    }
    if (isLocked(record, nowMs)) {
      return {
        ...failureResult('locked', cloneRecord(record), nowMs),
        status: 423, method: 'recovery', recoveryRecords,
      };
    }
    const verdict = await verifyRecoveryCode({
      records: recoveryRecords, userId: own(record, 'user_id'), code, nowMs,
    });
    if (!verdict.ok) {
      const next = registerFailure(record, nowMs);
      return {
        ...failureResult(verdict.reason, next, nowMs),
        status: 401, method: 'recovery', recoveryRecords,
      };
    }
    return {
      ok: true, status: 200, reason: 'ok', method: 'recovery',
      record: registerSuccess(record, nowMs, null),
      recoveryRecords: verdict.records,
      recoveryRecordId: verdict.recordId,
    };
  }
  // Malformed shape: still counts toward lockout when enrollment is active,
  // so shape fuzzing cannot bypass the attempt limit.
  if (record && typeof record === 'object' && !Array.isArray(record)
      && isEnabledRecord(record) && !isLocked(record, nowMs)) {
    const next = registerFailure(record, nowMs);
    return {
      ...failureResult('malformed', next, nowMs),
      status: 401, method: null, recoveryRecords,
    };
  }
  return {
    ok: false, status: 401, reason: 'malformed', method: null,
    record: cloneRecord(record), recoveryRecords,
  };
}

export async function verifyLoginMfa(input) {
  return verifyTotpOrRecovery(input);
}

// Disabling requires proof of possession: a FRESH TOTP code (replay of an
// already-accepted code is refused) or an unused recovery code. There is
// deliberately no "password only" or "session only" path. On success the
// caller deletes the user_mfa row and all recovery rows in one batch.
export async function disableMfa(input) {
  const verdict = await verifyTotpOrRecovery(input);
  if (!verdict.ok) return { ...verdict, action: null };
  return {
    ok: true,
    status: 200,
    reason: 'disabled',
    method: verdict.method,
    action: 'delete', // delete user_mfa + mfa_recovery_codes for this user
    record: null,
    recoveryRecords: [],
    recoveryRecordId: verdict.recoveryRecordId ?? null,
  };
}

// ---------------------------------------------------------------------------
// Login step-up challenge token: after the first factor succeeds for an
// MFA-enabled user, the server issues this short-lived (5 min) HMAC token
// instead of a session. It binds user + session intent (+ optional pending
// session id) so it cannot be swapped to another account or purpose.
// Format: "mfa1.<payload b64url>.<HMAC-SHA256 b64url>", signed with
// SESSION_SIGNING_KEY under a domain-separation prefix so it can never be
// confused with a session JWT. NOTE: stateless, so single-use is NOT
// enforced here; the wiring slice must consume `jti` server-side (or rely
// on the 5-minute TTL + attempt lockout) before minting a session.
// ---------------------------------------------------------------------------

async function hmacSha256(keyText, dataText) {
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(keyText), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(dataText)));
}

function signingKeyUsable(raw) {
  return typeof raw === 'string' && raw.length >= 32 && raw.length <= 4096
    && !BAD_TEXT.test(raw);
}

export async function createMfaChallengeToken(input) {
  const userId = own(input, 'userId');
  const intent = own(input, 'intent');
  const sessionRaw = own(input, 'sessionId');
  const sessionId = sessionRaw === undefined ? null : sessionRaw;
  const signingKey = own(input, 'signingKey');
  const nowMs = own(input, 'nowMs');
  const ttlRaw = own(input, 'ttlSeconds');
  const ttlSeconds = ttlRaw === undefined ? MFA_CHALLENGE_TTL_SECONDS : ttlRaw;
  if (!isValidUserId(userId) || !isValidText(intent, 64)
      || (sessionId !== null && !isValidUserId(sessionId))) {
    return { ok: false, status: 400, reason: 'malformed' };
  }
  // Fail closed on time inputs: a NaN nowMs or an unbounded TTL must
  // never mint a token that outlives the documented 5-minute window.
  if (!isValidNowMs(nowMs)
      || !Number.isInteger(ttlSeconds) || ttlSeconds < 1
      || ttlSeconds > MFA_CHALLENGE_TTL_SECONDS) {
    return { ok: false, status: 400, reason: 'malformed' };
  }
  if (!signingKeyUsable(signingKey)) {
    return { ok: false, status: 503, reason: 'signing_unavailable' };
  }
  const iat = Math.floor(nowMs / 1000);
  const claims = {
    typ: 'mfa_challenge',
    sub: String(userId),
    intent: intent.trim(),
    sid: sessionId ? String(sessionId) : null,
    jti: randomId(),
    iat,
    exp: iat + ttlSeconds,
  };
  const payload = bytesToB64Url(encoder.encode(JSON.stringify(claims)));
  const signature = bytesToB64Url(
    await hmacSha256(signingKey, `alhrajplus:mfa-challenge:v1.${payload}`),
  );
  return {
    ok: true,
    status: 200,
    reason: 'issued',
    token: `mfa1.${payload}.${signature}`,
    claims,
    expiresAtMs: claims.exp * 1000,
  };
}

export async function verifyMfaChallengeToken(token, signingKey, options = {}) {
  const opts = optionsOrInvalid(options);
  const nowMs = own(opts, 'nowMs');
  const expectedUserId = own(opts, 'expectedUserId');
  const expectedIntent = own(opts, 'expectedIntent');
  const expectedSessionId = own(opts, 'expectedSessionId');
  if (!signingKeyUsable(signingKey)) {
    return { ok: false, status: 503, reason: 'signing_unavailable', claims: null };
  }
  if (typeof token !== 'string' || token.length > 4096) {
    return { ok: false, status: 401, reason: 'malformed', claims: null };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'mfa1') {
    return { ok: false, status: 401, reason: 'malformed', claims: null };
  }
  const payloadBytes = b64UrlToBytes(parts[1]);
  const givenSig = b64UrlToBytes(parts[2]);
  if (!payloadBytes || !givenSig || givenSig.length !== 32) {
    return { ok: false, status: 401, reason: 'malformed', claims: null };
  }
  const expectedSig = await hmacSha256(
    signingKey, `alhrajplus:mfa-challenge:v1.${parts[1]}`,
  );
  if (!timingSafeEqualBytes(expectedSig, givenSig)) {
    return { ok: false, status: 401, reason: 'bad_signature', claims: null };
  }
  let claims;
  try {
    claims = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { ok: false, status: 401, reason: 'malformed', claims: null };
  }
  // Exact minted shape only, and only known fields are returned: a
  // signed-but-foreign payload (missing jti, fractional times, empty
  // subject, numeric sid, extra keys) is malformed.
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)
      || claims.typ !== 'mfa_challenge'
      || !isValidUserId(claims.sub) || typeof claims.sub !== 'string'
      || !isValidText(claims.intent, 64)
      || !(claims.sid === null
        || (typeof claims.sid === 'string' && isValidUserId(claims.sid)))
      || typeof claims.jti !== 'string' || !/^[0-9a-f]{32}$/.test(claims.jti)
      || !Number.isSafeInteger(claims.iat) || claims.iat < 0
      || !Number.isSafeInteger(claims.exp)
      || claims.exp <= claims.iat
      || claims.exp - claims.iat > MFA_CHALLENGE_TTL_SECONDS) {
    return { ok: false, status: 401, reason: 'malformed', claims: null };
  }
  claims = {
    typ: claims.typ, sub: claims.sub, intent: claims.intent,
    sid: claims.sid, jti: claims.jti, iat: claims.iat, exp: claims.exp,
  };
  // Fail closed: without a finite verification time the expiry check
  // below compares against NaN and would accept an expired token.
  if (!isValidNowMs(nowMs)) {
    return { ok: false, status: 401, reason: 'malformed', claims: null };
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (claims.iat > nowSeconds + 60) {
    return { ok: false, status: 401, reason: 'not_yet_valid', claims: null };
  }
  if (nowSeconds >= claims.exp) {
    return { ok: false, status: 401, reason: 'expired', claims: null };
  }
  if (expectedUserId !== undefined
      && (!isValidUserId(expectedUserId) || claims.sub !== String(expectedUserId))) {
    return { ok: false, status: 401, reason: 'user_mismatch', claims: null };
  }
  if (expectedIntent !== undefined && claims.intent !== expectedIntent) {
    return { ok: false, status: 401, reason: 'intent_mismatch', claims: null };
  }
  if (expectedSessionId !== undefined
      && claims.sid !== (expectedSessionId === null ? null
        : isValidUserId(expectedSessionId) ? String(expectedSessionId) : INVALID)) {
    return { ok: false, status: 401, reason: 'session_mismatch', claims: null };
  }
  return { ok: true, status: 200, reason: 'ok', claims };
}
