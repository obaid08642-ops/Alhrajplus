// Best-effort per-isolate fixed-window rate limiter for abuse-prone
// surfaces (session verify, MCP/agent search, share opens, coin spends,
// IndexNow resubmit). Honest limits: Workers isolates are ephemeral and
// per-colo, so this caps bursts from one source hitting one isolate; it
// is NOT a global quota. Durable per-user caps already live in D1 where
// money-like state moves (coins monthly cap, notification caps, OTP
// cooldowns). Cloudflare WAF rate-limiting rules remain the owner-side
// global layer at cutover.
//
// Malformed-input hardening (2026-12-22 slice C verification): every
// argument is validated before it can mint a bucket or be reflected in
// a response. Garbage keys/scopes share one fail-closed bucket instead
// of minting unbounded limiter keys; garbage limits deny instead of
// producing NaN remaining/retry values; garbage windows fall back to
// the 60s caller default instead of a never-/always-expiring bucket.
import { errorJson } from './http.ts';

interface Bucket { count: number; resetAt: number }
const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10000;
const MAX_KEY_CHARS = 256;
const MAX_LIMIT = 1_000_000;
const MAX_WINDOW_MS = 86_400_000;
const DEFAULT_WINDOW_MS = 60_000;
const SCOPE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
// IPv4, or IPv6 (hex groups, colons, optional embedded IPv4 / zone is
// rejected: Cloudflare cf-connecting-ip never carries a zone id).
const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]{2,45})$/;

function saneKey(key: unknown): string {
  return typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_CHARS
    ? key
    : 'invalid-key';
}

function saneLimit(limit: unknown): number {
  // 0 is a real caller value (block everything); anything non-integer,
  // negative, non-finite or absurd denies via a 0 limit.
  return typeof limit === 'number' && Number.isInteger(limit)
    && limit >= 0 && limit <= MAX_LIMIT
    ? limit
    : 0;
}

function saneWindowMs(windowMs: unknown): number {
  return typeof windowMs === 'number' && Number.isFinite(windowMs)
    && windowMs >= 1 && windowMs <= MAX_WINDOW_MS
    ? Math.floor(windowMs)
    : DEFAULT_WINDOW_MS;
}

function saneNow(now: unknown): number {
  return typeof now === 'number' && Number.isFinite(now) && now >= 0
    ? now
    : Date.now();
}

export function rateLimit(
  key: string, limit: number, windowMs: number, now = Date.now(),
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const bucketKey = saneKey(key);
  const cap = saneLimit(limit);
  const window = saneWindowMs(windowMs);
  const at = saneNow(now);
  let bucket = buckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= at) {
    if (buckets.size >= MAX_BUCKETS && !buckets.has(bucketKey)) {
      // Bounded memory: drop expired buckets first, then oldest inserts.
      for (const [k, v] of buckets) if (v.resetAt <= at) buckets.delete(k);
      while (buckets.size >= MAX_BUCKETS) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
    bucket = { count: 0, resetAt: at + window };
    buckets.set(bucketKey, bucket);
  }
  bucket.count += 1;
  const allowed = bucket.count <= cap;
  return {
    allowed,
    remaining: Math.max(0, cap - bucket.count),
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - at) / 1000)),
  };
}

/** Client identity for limiting: only Cloudflare's header is trustworthy;
 *  x-forwarded-for is client-spoofable. Without it (local/tests) all
 *  callers share one bucket — fail-closed, never unlimited. A garbage or
 *  oversized header value also shares the fail-closed bucket instead of
 *  minting an unbounded limiter key. */
export function clientKey(request: Request): string {
  let ip: string | null = null;
  try {
    ip = request?.headers?.get('cf-connecting-ip') ?? null;
  } catch {
    ip = null;
  }
  if (typeof ip !== 'string') return 'no-ip';
  const trimmed = ip.trim();
  return trimmed.length <= 45 && IP_RE.test(trimmed) ? trimmed : 'no-ip';
}

export function rateLimitResponse(
  request: Request, scope: string, limit: number, windowMs: number,
): Response | null {
  const safeScope = typeof scope === 'string' && SCOPE_RE.test(scope)
    ? scope
    : 'invalid-scope';
  const cap = saneLimit(limit);
  const verdict = rateLimit(`${safeScope}:${clientKey(request)}`, cap, windowMs);
  if (verdict.allowed) return null;
  const res = errorJson(429, 'rate_limited', 'rate_limited', {
    scope: safeScope, retry_after_seconds: verdict.retryAfterSeconds,
  });
  const headers = new Headers(res.headers);
  headers.set('retry-after', String(verdict.retryAfterSeconds));
  headers.set('x-ratelimit-limit', String(cap));
  headers.set('x-ratelimit-remaining', '0');
  return new Response(res.body, { status: 429, headers });
}
