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
  const m = String(method || 'GET').toUpperCase();
  if (pathname.startsWith('/api/auth/') || pathname.startsWith('/api/admin/')) return 'auth';
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return 'read';
  return 'write';
}

// Defaults per IP per minute per isolate. Generous for a human on a
// shared NAT (carrier-grade NAT in EG/Gulf puts many users on one IP),
// tight enough to stop a script burning the daily D1 write budget.
// Owner-tunable via RATE_LIMIT_<CLASS>_PER_MIN vars; '0' disables a class.
export const RATE_DEFAULTS = Object.freeze({ read: 600, write: 120, auth: 60 });

export function rateLimitFor(env, cls) {
  const raw = env ? env[`RATE_LIMIT_${cls.toUpperCase()}_PER_MIN`] : undefined;
  if (raw === undefined || raw === null || raw === '') return RATE_DEFAULTS[cls] ?? 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return RATE_DEFAULTS[cls] ?? 0;
  return Math.floor(n);
}

const MAX_BUCKETS = 10000; // bounded memory: ~10k IPs x small record

export class TokenBucketLimiter {
  constructor(maxBuckets = MAX_BUCKETS) {
    this.buckets = new Map(); // key -> {tokens, updatedAt}
    this.maxBuckets = maxBuckets;
  }

  /** Returns {allowed, retryAfterSeconds}. limit<=0 = disabled. */
  take(key, limit, nowMs) {
    if (!limit || limit <= 0) return { allowed: true, retryAfterSeconds: 0 };
    const refillPerMs = limit / 60000;
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxBuckets) {
        // Evict oldest-inserted (Map order); a flood of new IPs cannot
        // grow memory past the cap, it only resets the oldest buckets.
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
      b = { tokens: limit, updatedAt: nowMs };
      this.buckets.set(key, b);
    }
    const elapsed = Math.max(0, nowMs - b.updatedAt);
    b.tokens = Math.min(limit, b.tokens + elapsed * refillPerMs);
    b.updatedAt = nowMs;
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
export function bodyLimitBytes(pathname, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.startsWith('multipart/form-data')) return 26 * 1024 * 1024;
  if (ct.includes('application/json')) return 256 * 1024;
  return 1024 * 1024;
}

export function bodyTooLarge(pathname, headers) {
  const raw = headers.get('content-length');
  if (raw === null) return false; // chunked: handler readBody caps apply
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return true; // malformed length: refuse
  return n > bodyLimitBytes(pathname, headers.get('content-type'));
}

// Edge-cache eligibility: ONLY anonymous public GET/HEAD 200s. Any
// Authorization/Cookie on the request, or a non-public cache-control
// on the response, keeps it off the shared cache, so one user's (or
// one country's private) response can never serve another. Public
// handlers already emit `public` only when the country is explicit in
// the URL, which makes the URL itself the country-scoped cache key.
export function cacheableRequest(method, headers) {
  const m = String(method || 'GET').toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return false;
  if (headers.get('authorization') || headers.get('cookie')) return false;
  return true;
}

export function cacheableResponse(status, headers) {
  if (status !== 200) return false;
  const cc = String(headers.get('cache-control') || '').toLowerCase();
  if (!cc.includes('public')) return false;
  if (cc.includes('no-store') || cc.includes('private')) return false;
  if (headers.get('set-cookie')) return false;
  return true;
}

// CORS preflight: never echo arbitrary requested headers back with
// credentials allowed; intersect with the headers the API actually uses.
export const CORS_ALLOWED_HEADERS = Object.freeze([
  'authorization', 'content-type', 'x-country-code', 'x-requested-with',
  'idempotency-key', 'x-client-version',
]);

export function corsAllowHeaders(requested) {
  if (!requested) return 'authorization, content-type';
  const wanted = String(requested).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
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
