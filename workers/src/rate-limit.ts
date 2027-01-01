// Best-effort per-isolate fixed-window rate limiter for abuse-prone
// surfaces (session verify, MCP/agent search, share opens, IndexNow
// resubmit). Honest limits: Workers isolates are ephemeral and
// per-colo, so this caps bursts from one source hitting one isolate; it
// is NOT a global quota. Durable per-user caps already live in D1 where
// state moves (notification caps, OTP cooldowns). Cloudflare WAF rate-limiting rules remain the owner-side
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
  if (typeof key !== 'string' || key.length === 0) return 'invalid-key';
  if (key.length <= MAX_KEY_CHARS) return key;
  // Oversized keys get a bounded hashed identity instead of all sharing
  // one bucket (one garbage caller must not exhaust everyone else's).
  // Two independent FNV-1a passes keep accidental collisions negligible;
  // the stored key stays short regardless of input size.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i += 1) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x811c9dc5) >>> 0;
  }
  return `long-key:${key.length}:${h1.toString(16)}:${h2.toString(16)}`;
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
  // A finite-but-absurd now (e.g. 1e308) makes resetAt === now, so the
  // bucket would reset on every call and never limit. Real callers pass
  // Date.now(); anything beyond one max-window in the future is garbage.
  const wall = Date.now();
  return typeof now === 'number' && Number.isFinite(now) && now >= 0
    && now <= wall + MAX_WINDOW_MS
    ? now
    : wall;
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
      // Bounded memory AND bounded work: scan only a slice for expired
      // buckets (a full 10,000-entry scan per new key is a CPU lever when
      // the map is full of live buckets), then drop oldest inserts.
      let scanned = 0;
      for (const [k, v] of buckets) {
        if (scanned >= 128) break;
        scanned += 1;
        if (v.resetAt <= at) buckets.delete(k);
      }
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
    // Capped: a backwards clock jump must not emit an absurd
    // retry-after (max window is the longest real wait).
    retryAfterSeconds: Math.min(
      MAX_WINDOW_MS / 1000,
      Math.max(1, Math.ceil((bucket.resetAt - at) / 1000)),
    ),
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

export interface AbuseRateLimit { scope: string; limit: number; windowMs: number }

/**
 * Central abuse-cap table for the router (2026-12-29 perf/security
 * audit). Pure and total: garbage method/pathname returns null (the
 * router's own 404/405 handling decides), never a minted bucket.
 * Existing scopes/limits are unchanged; the audit added the two
 * authenticated-but-costly surfaces that had no burst cap at all:
 * AI calls (each POST can spend provider quota) and media-upload
 * intent/signature minting (each POST can create R2/Cloudinary
 * upload capability). Caps are per-isolate per-IP bursts only --
 * see the file header for the honest scope; durable D1 quotas and
 * WAF rules remain the global layer.
 */
/** Agent/MCP cap: the SAME value the OpenAPI document publishes
 *  (x-rate-limit.agent_search_and_mcp_per_ip_per_minute, env
 *  RATE_LIMIT_AGENT, default 60). Before this the document claimed
 *  60 (or the env value) while the router enforced a hard-coded
 *  120 for agent/search and a shared 60 bucket for MCP, so the
 *  published limit was not the enforced one. Parsing mirrors
 *  phase7-seo openApi(): 1-6 digits, else the 60 default. */
export function agentRateLimit(env: unknown): number {
  let raw: unknown;
  try {
    raw = env !== null && typeof env === 'object'
      ? (env as Record<string, unknown>).RATE_LIMIT_AGENT : undefined;
  } catch { raw = undefined; }
  const text = typeof raw === 'string' ? raw.trim() : '';
  return /^\d{1,6}$/.test(text) ? Number(text) : 60;
}

export function abuseRateLimitFor(
  method: unknown, rawPathname: unknown, env?: unknown,
): AbuseRateLimit | null {
  if (typeof method !== 'string' || typeof rawPathname !== 'string'
      || rawPathname.length === 0 || rawPathname.length > 2048) return null;
  // Normalize exactly like the dispatchers that accept slash variants
  // (phase5-coins collapses duplicate slashes and strips trailing
  // ones before routing): an exact-match cap here was skipped by
  // POST /api/coins/spend/ while the handler still spent coins, and
  // the guest-writable analytics/referral caps fell the same way.
  // Capping a spelling another handler 404s is harmless.
  const pathname = rawPathname.replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '') || '/';
  const m = method.toUpperCase();
  if (m === 'POST' && pathname === '/api/ws/ticket') {
    return { scope: 'ws-ticket', limit: 60, windowMs: 60_000 };
  }
  if (m === 'POST' && pathname === '/api/mcp') {
    return { scope: 'agent-mcp', limit: agentRateLimit(env), windowMs: 60_000 };
  }
  if (m === 'POST' && (
    pathname === '/api/listings/discovery-preview'
    || /^\/api\/shares\/[^/]+\/open$/.test(pathname)
  )) return { scope: 'public-write', limit: 60, windowMs: 60_000 };
  if (m === 'GET' && pathname === '/api/agent/search') {
    return { scope: 'agent-search', limit: agentRateLimit(env), windowMs: 60_000 };
  }
  if (m === 'GET' && pathname === '/api/discovery/listings') {
    return { scope: 'agent-search', limit: 120, windowMs: 60_000 };
  }
  if (m === 'POST' && pathname === '/api/seo/indexnow/resubmit-all') {
    return { scope: 'indexnow-write', limit: 30, windowMs: 60_000 };
  }
  if (m === 'POST' && pathname.startsWith('/api/ai/')) {
    return { scope: 'ai-write', limit: 30, windowMs: 60_000 };
  }
  if (m === 'POST' && (
    pathname === '/api/media/upload/intent'
    || pathname === '/api/media/upload/complete'
  )) return { scope: 'media-upload', limit: 60, windowMs: 60_000 };
  // Guest-writable ledger surfaces (2026-12-29 lane B audit): each POST
  // inserts D1 rows (analytics batch of up to 20, guest search events)
  // with no account and no durable per-user cap, so the generic write
  // bucket (120/min) allowed ~2,400 analytics rows/min/IP/isolate.
  // Burst caps only; honest clients batch/send far
  // below these rates, and cron retention bounds the tables.
  if (m === 'POST' && pathname === '/api/analytics/events') {
    return { scope: 'analytics-write', limit: 30, windowMs: 60_000 };
  }
  if (m === 'POST' && pathname === '/api/referral/open') {
    return { scope: 'referral-open', limit: 30, windowMs: 60_000 };
  }
  if (m === 'POST' && (
    pathname === '/api/coins/spend' ||
    /^\/api\/listings\/[^/]+\/boost$/.test(pathname)
  )) return { scope: 'coins-spend', limit: 30, windowMs: 60_000 };
  if (m === 'POST' && (
    pathname === '/api/search/event'
    || pathname === '/api/search/log'
  )) return { scope: 'public-write', limit: 60, windowMs: 60_000 };
  // Guest-writable contact/waitlist (post-740 audit): durable caps
  // are 5/hour (contact, per IP+email) and 10/hour (waitlist, per
  // IP), but the generic write bucket allowed 120/min/IP/isolate
  // of row-minting attempts against them. Burst cap only; a human
  // sends one contact message / joins one waitlist.
  if (m === 'POST' && (
    pathname === '/api/contact' || pathname === '/api/waitlist'
  )) return { scope: 'guest-write', limit: 10, windowMs: 60_000 };
  // Credential surfaces the router dispatches BEFORE the abuse
  // table used to run (OTP request/verify, Telegram start/status):
  // durable OTP caps bound codes per destination/IP, but verify
  // guessing and nonce minting only had the generic auth bucket
  // (60/min). The router now applies this table before those
  // early dispatches too, so these caps actually bind.
  if (m === 'POST' && (
    pathname === '/api/auth/otp/request'
    || pathname === '/api/auth/otp/verify'
    || pathname === '/api/auth/telegram/start'
    || pathname === '/api/auth/telegram/status'
  )) return { scope: 'auth-otp', limit: 30, windowMs: 60_000 };
  // Staging-only test sign-in (D1-c): a single shared test secret
  // is a guessing target, so its burst cap is tighter than OTP.
  // The route 404s outside staging regardless; the cap binds first.
  if (m === 'POST' && pathname === '/api/auth/staging/login') {
    return { scope: 'auth-staging-login', limit: 10, windowMs: 60_000 };
  }
  return null;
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
