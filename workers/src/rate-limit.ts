// Best-effort per-isolate fixed-window rate limiter for abuse-prone
// surfaces (session verify, MCP/agent search, share opens, coin spends,
// IndexNow resubmit). Honest limits: Workers isolates are ephemeral and
// per-colo, so this caps bursts from one source hitting one isolate; it
// is NOT a global quota. Durable per-user caps already live in D1 where
// money-like state moves (coins monthly cap, notification caps, OTP
// cooldowns). Cloudflare WAF rate-limiting rules remain the owner-side
// global layer at cutover.
import { errorJson } from './http.ts';

interface Bucket { count: number; resetAt: number }
const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10000;

export function rateLimit(
  key: string, limit: number, windowMs: number, now = Date.now(),
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) {
      // Bounded memory: drop expired buckets first, then oldest inserts.
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
      while (buckets.size >= MAX_BUCKETS) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  const allowed = bucket.count <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

/** Client identity for limiting: only Cloudflare's header is trustworthy;
 *  x-forwarded-for is client-spoofable. Without it (local/tests) all
 *  callers share one bucket — fail-closed, never unlimited. */
export function clientKey(request: Request): string {
  return request.headers.get('cf-connecting-ip')?.trim() || 'no-ip';
}

export function rateLimitResponse(
  request: Request, scope: string, limit: number, windowMs: number,
): Response | null {
  const verdict = rateLimit(`${scope}:${clientKey(request)}`, limit, windowMs);
  if (verdict.allowed) return null;
  const res = errorJson(429, 'rate_limited', 'rate_limited', {
    scope, retry_after_seconds: verdict.retryAfterSeconds,
  });
  const headers = new Headers(res.headers);
  headers.set('retry-after', String(verdict.retryAfterSeconds));
  headers.set('x-ratelimit-limit', String(limit));
  headers.set('x-ratelimit-remaining', '0');
  return new Response(res.body, { status: 429, headers });
}
