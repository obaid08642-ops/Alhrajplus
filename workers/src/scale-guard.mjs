// Scale/security guardrails (audit 2026-12-22): pure, dependency-free,
// unit-testable with plain node. ASCII-only like logic.mjs.
//
// Honest scope: the rate limiter below is PER-ISOLATE memory. It blunts
// a single-source flood before it burns D1 reads/writes, but it is NOT
// a global quota (each Cloudflare isolate/colocation counts alone).
// The global ceiling stays the account free-tier caps + the per-feature
// D1-count limits already in the route modules; a hard global limiter
// needs the owner's paid decision (Cloudflare Rate Limiting rules /
// a DO counter), documented in docs/scale-security-audit-2026-12-22.md.

// Route classes with separate buckets: reads are cheap and cacheable,
// writes cost D1 row-writes (100k/day free), auth is credential surface.
export function rateClass(method, pathname) {
  const m = (typeof method === 'string' && method ? method : 'GET').toUpperCase();
  const path = typeof pathname === 'string' ? pathname : '';
  if (path === '/api/auth' || path.startsWith('/api/auth/')
      || path === '/api/admin' || path.startsWith('/api/admin/')) return 'auth';
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return 'read';
  return 'write';
}

// Defaults per IP per minute per isolate. Generous for a human on a
// shared NAT (carrier-grade NAT in EG/Gulf puts many users on one IP),
// tight enough to stop a script burning the daily D1 write budget.
// Owner-tunable via RATE_LIMIT_<CLASS>_PER_MIN vars; '0' disables a class.
export const RATE_DEFAULTS = Object.freeze({ read: 600, write: 120, auth: 60 });

const MAX_RATE_PER_MIN = 1_000_000;
export function rateLimitFor(env, cls) {
  // Unknown class: tightest default, never 0 (0 disables the limiter).
  const fallback = Object.hasOwn(RATE_DEFAULTS, cls) ? RATE_DEFAULTS[cls] : RATE_DEFAULTS.auth;
  let raw;
  try {
    raw = env && typeof env === 'object'
      ? env[`RATE_LIMIT_${String(cls).toUpperCase()}_PER_MIN`] : undefined;
  } catch { return fallback; }
  if (raw === undefined || raw === null || raw === '') return fallback;
  // Env vars are decimal strings; hex/exponent/float spellings are a
  // malformed deployment and fall back instead of silently rescaling.
  if (typeof raw === 'string' && /^\d{1,7}$/.test(raw.trim())) {
    return Math.min(Number(raw.trim()), MAX_RATE_PER_MIN);
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
    return Math.min(raw, MAX_RATE_PER_MIN);
  }
  return fallback;
}

const MAX_BUCKETS = 10000; // bounded memory: ~10k IPs x small record

function saneBucketKey(key) {
  if (typeof key !== 'string' || key.length === 0) return 'invalid-key';
  if (key.length <= 256) return key;
  // Fold overlong keys deterministically (prefix+length+FNV-1a) so the
  // stored key stays bounded while distinct keys stay distinct.
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${key.slice(0, 64)}:${key.length}:${h.toString(16)}`;
}
function saneNowMs(nowMs) {
  return typeof nowMs === 'number' && Number.isFinite(nowMs)
    && nowMs >= 0 && nowMs <= 253402300799999
    ? nowMs : Date.now();
}

export class TokenBucketLimiter {
  constructor(maxBuckets = MAX_BUCKETS) {
    this.buckets = new Map(); // key -> {tokens, updatedAt}
    this.maxBuckets = Number.isSafeInteger(maxBuckets)
      && maxBuckets >= 1 && maxBuckets <= 100000
      ? maxBuckets : MAX_BUCKETS;
  }

  /** Returns {allowed, retryAfterSeconds}. limit 0 = disabled (owner
   *  env); a garbage limit denies instead of disabling or NaN-ing. */
  take(key, limit, nowMs) {
    if (limit === 0) return { allowed: true, retryAfterSeconds: 0 };
    if (typeof limit !== 'number' || !Number.isFinite(limit)
        || limit < 1 || limit > MAX_RATE_PER_MIN) {
      return { allowed: false, retryAfterSeconds: 60 };
    }
    const cap = Math.floor(limit);
    const at = saneNowMs(nowMs);
    key = saneBucketKey(key);
    const refillPerMs = cap / 60000;
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxBuckets) {
        // Evict oldest-inserted (Map order); a flood of new IPs cannot
        // grow memory past the cap, it only resets the oldest buckets.
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
      b = { tokens: cap, updatedAt: at };
      this.buckets.set(key, b);
    }
    // A bucket stamped far in the future (garbage clock) must not stay
    // depleted until that future arrives: past one window it refills.
    const elapsed = b.updatedAt - at > 60000
      ? 60000 : Math.max(0, at - b.updatedAt);
    b.tokens = Math.min(cap, b.tokens + elapsed * refillPerMs);
    b.updatedAt = at;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const waitMs = (1 - b.tokens) / refillPerMs;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }
}

// Body-size ceiling by content type. JSON APIs never need >256KiB
// (handlers already cap at 64-128KiB; this is the outer wall so an
// oversized body is refused before routing/auth/D1). Multipart audio
// transcription is the one legitimately large body (25MiB handler cap).
// Exact-path JSON allowances (2026-12-29 audit): these four handlers
// deliberately cap their streamed JSON body ABOVE the generic 256KiB
// wall -- bulk-import carries a dealer CSV (web sends up to 500,000
// chars), image-search and listing-autofill carry a base64 photo --
// so the generic wall 413'd every real payload before the handler's
// own cap ever ran. The wall now matches each handler cap exactly
// (groupc-routes readBody 2_100_000 / 12_200_000, discovery-routes
// aiHelper description 6_000_000); no other path inherits a larger
// ceiling, and trailing-slash/case variants stay on the generic wall.
const LARGE_JSON_BODY_LIMITS = new Map([
  ['/api/seller/bulk-import/preview', 2_100_000],
  ['/api/seller/bulk-import/commit', 2_100_000],
  ['/api/ai/image-search', 12_200_000],
  ['/api/ai/listing-autofill', 6_000_000],
]);

export function bodyLimitBytes(pathname, contentType) {
  const ct = (typeof contentType === 'string' ? contentType : '')
    .split(';', 1)[0].trim().toLowerCase();
  // Handlers JSON-parse regardless of the declared content type, so
  // the exact-path allowance is not content-type gated either; the
  // handler's streamed cap is the same number, never a larger one.
  if (typeof pathname === 'string' && LARGE_JSON_BODY_LIMITS.has(pathname)) {
    return LARGE_JSON_BODY_LIMITS.get(pathname);
  }
  // The 26MiB wall is for audio transcription ONLY; multipart anywhere
  // else (media upload refuses it, callbacks are small forms) keeps the
  // generic ceiling instead of inheriting the largest one.
  if (ct === 'multipart/form-data' && pathname === '/api/ai/transcribe') {
    return 26 * 1024 * 1024;
  }
  if (ct === 'application/json' || ct.endsWith('+json')) return 256 * 1024;
  return 1024 * 1024;
}

export function bodyTooLarge(pathname, headers) {
  if (!headers || typeof headers.get !== 'function') return true;
  let raw;
  try { raw = headers.get('content-length'); } catch { return true; }
  if (raw === null || raw === undefined) return false; // chunked: handler caps
  if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw.trim())) return true;
  let ct;
  try { ct = headers.get('content-type'); } catch { return true; }
  return Number(raw.trim()) > bodyLimitBytes(pathname, ct);
}

// Edge-cache eligibility: ONLY anonymous public GET/HEAD 200s. Any
// Authorization/Cookie on the request, or a non-public cache-control
// on the response, keeps it off the shared cache, so one user's (or
// one country's private) response can never serve another. Public
// handlers already emit `public` only when the country is explicit in
// the URL, which makes the URL itself the country-scoped cache key.
export function cacheableRequest(method, headers) {
  const m = (typeof method === 'string' && method ? method : 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return false;
  try {
    if (headers.get('authorization') || headers.get('cookie')) return false;
  } catch { return false; }
  return true;
}

export function cacheableResponse(status, headers) {
  if (status !== 200) return false;
  let ccRaw; let setCookie;
  try {
    ccRaw = headers.get('cache-control');
    setCookie = headers.get('set-cookie');
  } catch { return false; }
  // Directive-exact parsing: 'publicity' / 'x-public' are not 'public',
  // and a substring check would shared-cache a non-public response.
  const directives = new Set(
    (typeof ccRaw === 'string' ? ccRaw : '').toLowerCase()
      .split(',').map((d) => d.trim().split('=', 1)[0]).filter(Boolean),
  );
  if (!directives.has('public')) return false;
  if (directives.has('no-store') || directives.has('private')
      || directives.has('no-cache')) return false;
  if (setCookie) return false;
  return true;
}

// CORS preflight: never echo arbitrary requested headers back with
// credentials allowed; intersect with the headers the API actually uses.
export const CORS_ALLOWED_HEADERS = Object.freeze([
  'authorization', 'content-type', 'x-country-code', 'x-requested-with',
  'idempotency-key', 'x-client-version',
  'x-shaary-language', 'x-shaary-client', 'x-shaary-contract-version',
  'x-haraj-language', 'x-haraj-client', 'x-haraj-contract-version',
]);

export function corsAllowHeaders(requested) {
  if (typeof requested !== 'string' || !requested) {
    return 'authorization, content-type';
  }
  const wanted = requested.slice(0, 4096).split(',')
    .map((s) => s.trim().toLowerCase()).filter(Boolean);
  const allowed = CORS_ALLOWED_HEADERS.filter((h) => wanted.includes(h));
  return allowed.length ? allowed.join(', ') : 'authorization, content-type';
}

// Durable Object backpressure: one room/auction is single-threaded by
// design; an unbounded in-memory promise chain lets a flood queue
// unbounded work (and memory) behind a slow D1 op. Past the cap the
// caller gets a fast 429-shaped result and retries with backoff
// (client OFFLINE_QUEUE contract already retries 429).
export const DO_QUEUE_MAX_PENDING = 100;
export const WS_MESSAGE_MAX_BYTES = 64 * 1024;
