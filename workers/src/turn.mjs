// Dynamic TURN credentials (Cloudflare Realtime TURN).
//
// Why: a static TURN_ICE_SERVERS_JSON secret embeds credentials that
// expire (Cloudflare TURN credentials live at most 48h), so a planted
// static secret silently rots and calls on strict-NAT networks stop
// relaying while turn_configured still claims true. Instead the Worker
// mints short-lived ICE servers per request window from the long-lived
// TURN key, which never leaves the server:
//
//   POST https://rtc.live.cloudflare.com/v1/turn/keys/{TURN_KEY_ID}/
//        credentials/generate-ice-servers
//   Authorization: Bearer {TURN_KEY_API_TOKEN}
//   { "ttl": 3600 }  ->  201 { "iceServers": [...] }
//
// Owner setup (secrets, never in git/chat): create a TURN key in the
// Cloudflare dashboard (Realtime -> TURN Server), then plant
// TURN_KEY_ID (the key ID / uid) and TURN_KEY_API_TOKEN (the key
// secret shown once at creation -- NOT a Cloudflare account API
// token) as Worker secrets. TURN_ICE_SERVERS_JSON stays as a legacy
// fallback for non-Cloudflare providers / migration only.
//
// Monthly egress guard (owner-set 995 GB, under Cloudflare's free
// 1,000 GB/month shared SFU+TURN allowance; beyond it Cloudflare
// bills $0.05/GB with no automatic stop): active only when BOTH
// CLOUDFLARE_ACCOUNT_ID (plain var) and TURN_ANALYTICS_API_TOKEN
// (secret; a Cloudflare API token with Account Analytics Read only)
// are planted. The guard sums account-wide TURN egressBytes for the
// current cycle via the GraphQL analytics API
// (callsTurnUsageAdaptiveGroups), cached 10 minutes per isolate.
// At/over the limit -- or if the analytics query fails while the
// guard is active (fail closed, so a broken meter can never silently
// run up a bill) -- no TURN credentials are handed out (dynamic or
// static) and callers get honest STUN-only: direct peer-to-peer
// calls still work free, strict-NAT calls may fail; there is no
// server-media relay fallback. Credentials already handed out stay
// valid until their TTL (<=1h, 10min near the limit), so a small
// overshoot past 995 GB is possible but bounded; the 5 GB margin
// under the free allowance only partly absorbs it -- at high call
// volume the overshoot can exceed 5 GB and bill $0.05/GB for the
// excess (owner accepted 995 over the safer 990). Without the two
// guard vars
// there is NO cap at all. TURN_MONTHLY_EGRESS_LIMIT_GB overrides the
// 995 default ('0' disables the guard); TURN_BILLING_CYCLE_START_DAY
// (1-28, default 1) aligns the window if the account's billing
// cycle does not start on the 1st. SFU egress shares the free
// allowance but is not in this dataset; Shaary runs no SFU, and if
// one is added this guard must sum it too.
//
// Honesty contract (same as parseIceServers in chat.mjs): a turn:/
// turns: URL without credentials cannot relay, so it is dropped and
// never flips turn_configured. Any failure (unconfigured, upstream
// error, malformed reply) falls back static -> STUN-only and reports
// source/note truthfully; the upstream body and the API token are
// never reflected to the client or logged here.

export const TURN_TTL_SECONDS = 3600;
// Cache minted credentials briefly per isolate: long enough to absorb
// a burst of call setups, far shorter than the credential TTL so a
// handed-out credential always has >= ~55 minutes of life left.
export const TURN_CACHE_MS = 5 * 60 * 1000;
export const TURN_MONTHLY_EGRESS_LIMIT_GB = 995;
export const TURN_USAGE_CACHE_MS = 10 * 60 * 1000;
const TURN_USAGE_FAILURE_CACHE_MS = 60 * 1000;
const GB_BYTES = 1_000_000_000; // decimal GB, as billed
const NEAR_LIMIT_REMAINING_BYTES = 20 * GB_BYTES;
const TURN_FETCH_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 65536;
const STUN_ONLY = Object.freeze([{ urls: 'stun:stun.cloudflare.com:3478' }]);

const ICE_URL_RE = /^(stun|turn|turns):(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/;
function isValidIceUrl(u) {
  if (typeof u !== 'string' || u.length > 512) return false;
  const m = ICE_URL_RE.exec(u);
  if (!m) return false;
  if (m[3] !== undefined && (Number(m[3]) < 1 || Number(m[3]) > 65535)) {
    return false;
  }
  if (m[4] !== undefined && m[1] === 'stun') return false;
  return true;
}
const isValidIceCredential = (v) => typeof v === 'string'
  && v.length >= 1 && v.length <= 512 && !/[\s\u0000-\u001f\u007f]/.test(v);
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Sanitize an ICE server list (array, or {iceServers:[...]} envelope)
 * from any source. Up to 8 entries, 8 urls each (Cloudflare returns
 * 6 TURN urls incl. 443/80 fallbacks; the static parser's 4-url cap
 * would silently drop those). Credential-less TURN urls are dropped;
 * STUN urls from the same entry survive.
 */
export function sanitizeIceServers(input) {
  const list = Array.isArray(input) ? input
    : (isRecord(input) ? input.iceServers : null);
  if (!Array.isArray(list)) return { iceServers: [], turn_configured: false };
  const clean = [];
  let turn = false;
  for (const entry of list.slice(0, 8)) {
    if (!isRecord(entry)) continue;
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
      .filter(isValidIceUrl)
      .slice(0, 8);
    if (!urls.length) continue;
    const hasUser = entry.username !== undefined;
    const hasCred = entry.credential !== undefined;
    if (hasUser !== hasCred
      || (hasUser && (!isValidIceCredential(entry.username)
        || !isValidIceCredential(entry.credential)))) continue;
    const usable = (hasUser && hasCred)
      ? urls
      : urls.filter((u) => u.startsWith('stun:'));
    if (!usable.length) continue;
    if (usable.some((u) => u.startsWith('turn'))) turn = true;
    clean.push({
      urls: usable.length === 1 ? usable[0] : usable,
      ...(hasUser ? { username: entry.username } : {}),
      ...(hasCred ? { credential: entry.credential } : {}),
    });
  }
  return { iceServers: clean, turn_configured: turn };
}

function staticFallback(env) {
  const raw = isRecord(env) ? env.TURN_ICE_SERVERS_JSON : undefined;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = sanitizeIceServers(JSON.parse(raw));
      if (parsed.turn_configured) {
        return { ...parsed, source: 'static', expires_at: null, ttl_seconds: null, note: null };
      }
      if (parsed.iceServers.length) {
        return { ...parsed, source: 'static', expires_at: null, ttl_seconds: null, note: null };
      }
    } catch { /* fall through to STUN-only */ }
  }
  return {
    iceServers: STUN_ONLY.map((s) => ({ ...s })),
    turn_configured: false,
    source: 'stun_only',
    expires_at: null,
    ttl_seconds: null,
    note: null,
  };
}

const validKeyId = (v) => typeof v === 'string'
  && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const validApiToken = (v) => typeof v === 'string'
  && v.length >= 1 && v.length <= 512 && !/[\s\u0000-\u001f\u007f]/.test(v);


const validAccountId = (v) => typeof v === 'string'
  && /^[A-Za-z0-9]{1,64}$/.test(v);

/** Egress limit in bytes; null = guard explicitly disabled ('0'). */
export function turnEgressLimitBytes(env) {
  const raw = isRecord(env) ? env.TURN_MONTHLY_EGRESS_LIMIT_GB : undefined;
  if (raw === undefined || raw === null || raw === '') {
    return TURN_MONTHLY_EGRESS_LIMIT_GB * GB_BYTES;
  }
  const gb = Number(raw);
  if (!Number.isFinite(gb) || gb < 0 || gb > 100_000) {
    return TURN_MONTHLY_EGRESS_LIMIT_GB * GB_BYTES;
  }
  return gb === 0 ? null : Math.floor(gb * GB_BYTES);
}

/** Current usage window [from, to] as UTC YYYY-MM-DD dates. */
export function turnUsagePeriod(nowMs, startDayRaw) {
  const startDay = Number.isInteger(Number(startDayRaw))
    && Number(startDayRaw) >= 1 && Number(startDayRaw) <= 28
    ? Number(startDayRaw) : 1;
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const start = d.getUTCDate() >= startDay
    ? Date.UTC(y, m, startDay)
    : Date.UTC(y, m - 1, startDay);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { from: iso(start), to: iso(nowMs) };
}

/**
 * Resolver factory (own cache + in-flight dedupe) so tests inject
 * fetch/now; production uses the module singleton below.
 * resolve(env) -> { iceServers, turn_configured,
 *                   source: 'cloudflare'|'static'|'stun_only',
 *                   expires_at: epoch-ms|null, ttl_seconds: number|null,
 *                   note: string|null, turn_usage_bytes: number|null,
 *                   turn_limit_bytes: number|null, error: string|null }
 * error is set when dynamic minting was configured but failed, or
 * the monthly egress guard stopped TURN, so the route can report
 * it honestly.
 */
export function createIceResolver(deps = {}) {
  const fetchImpl = typeof deps.fetchImpl === 'function'
    ? deps.fetchImpl
    : (...args) => fetch(...args);
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  let cache = null; // { keyId, untilMs, result }
  let inflight = null; // { keyId, promise }
  let usageCache = null; // { cacheKey, untilMs, verdict }
  let usageInflight = null; // { cacheKey, promise }

  async function mint(keyId, apiToken, ttlSeconds) {
    const res = await fetchImpl(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: ttlSeconds }),
        signal: AbortSignal.timeout(TURN_FETCH_TIMEOUT_MS),
      },
    );
    if (!res || res.ok !== true) throw new Error('turn_upstream_error');
    const text = await res.text();
    if (typeof text !== 'string' || text.length > MAX_RESPONSE_BYTES) {
      throw new Error('turn_upstream_error');
    }
    const parsed = sanitizeIceServers(JSON.parse(text));
    // A 201 without a usable credentialed TURN entry is not TURN.
    if (!parsed.turn_configured) throw new Error('turn_upstream_error');
    const mintedAt = now();
    return {
      ...parsed,
      source: 'cloudflare',
      expires_at: mintedAt + ttlSeconds * 1000,
      ttl_seconds: ttlSeconds,
      note: null,
      error: null,
    };
  }

  // Monthly egress verdict. Inactive (no account id / analytics
  // token, or limit '0') never fetches and imposes no cap.
  async function checkUsage(env) {
    const limitBytes = turnEgressLimitBytes(env);
    const accountId = isRecord(env) ? env.CLOUDFLARE_ACCOUNT_ID : undefined;
    const analyticsToken = isRecord(env)
      ? env.TURN_ANALYTICS_API_TOKEN : undefined;
    if (limitBytes === null || !validAccountId(accountId)
      || !validApiToken(analyticsToken)) {
      return { state: 'inactive', usage_bytes: null, limit_bytes: limitBytes };
    }
    const period = turnUsagePeriod(now(), env.TURN_BILLING_CYCLE_START_DAY);
    const cacheKey = `${accountId}|${period.from}|${limitBytes}`;
    const t = now();
    if (usageCache && usageCache.cacheKey === cacheKey
      && usageCache.untilMs > t) {
      return usageCache.verdict;
    }
    if (!usageInflight || usageInflight.cacheKey !== cacheKey) {
      const query = '{ viewer { accounts(filter: { accountTag: "'
        + accountId + '" }) { callsTurnUsageAdaptiveGroups(limit: 1, '
        + `filter: { date_geq: "${period.from}", date_leq: "${period.to}" }) `
        + '{ sum { egressBytes } } } } }';
      const promise = (async () => {
        const res = await fetchImpl(
          'https://api.cloudflare.com/client/v4/graphql',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${analyticsToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ query }),
            signal: AbortSignal.timeout(TURN_FETCH_TIMEOUT_MS),
          },
        );
        if (!res || res.ok !== true) throw new Error('turn_usage_error');
        const text = await res.text();
        if (typeof text !== 'string' || text.length > MAX_RESPONSE_BYTES) {
          throw new Error('turn_usage_error');
        }
        const body = JSON.parse(text);
        const groups = body?.data?.viewer?.accounts?.[0]
          ?.callsTurnUsageAdaptiveGroups;
        if (!Array.isArray(groups)) throw new Error('turn_usage_error');
        let usage = 0;
        for (const g of groups) {
          const v = g?.sum?.egressBytes;
          if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
            throw new Error('turn_usage_error');
          }
          usage += v;
        }
        return {
          state: usage >= limitBytes ? 'exceeded' : 'ok',
          usage_bytes: usage,
          limit_bytes: limitBytes,
        };
      })().then((verdict) => {
        usageCache = {
          cacheKey, untilMs: now() + TURN_USAGE_CACHE_MS, verdict,
        };
        return verdict;
      }).catch(() => {
        // Fail closed while the guard is configured; cache briefly
        // so an analytics outage does not hammer the GraphQL API.
        const verdict = {
          state: 'unavailable', usage_bytes: null, limit_bytes: limitBytes,
        };
        usageCache = {
          cacheKey, untilMs: now() + TURN_USAGE_FAILURE_CACHE_MS, verdict,
        };
        return verdict;
      }).finally(() => {
        if (usageInflight && usageInflight.promise === promise) {
          usageInflight = null;
        }
      });
      usageInflight = { cacheKey, promise };
    }
    return usageInflight.promise;
  }

  async function resolve(env) {
    const keyId = isRecord(env) ? env.TURN_KEY_ID : undefined;
    const apiToken = isRecord(env) ? env.TURN_KEY_API_TOKEN : undefined;
    const dynamicConfigured = validKeyId(keyId) && validApiToken(apiToken);
    const staticConfigured = isRecord(env)
      && typeof env.TURN_ICE_SERVERS_JSON === 'string'
      && env.TURN_ICE_SERVERS_JSON.trim() !== '';
    if (!dynamicConfigured && !staticConfigured) {
      return {
        ...staticFallback(env), error: null,
        turn_usage_bytes: null,
        turn_limit_bytes: turnEgressLimitBytes(env),
      };
    }
    const verdict = await checkUsage(env);
    const usageFields = {
      turn_usage_bytes: verdict.usage_bytes,
      turn_limit_bytes: verdict.limit_bytes,
    };
    if (verdict.state === 'exceeded' || verdict.state === 'unavailable') {
      // No TURN at all (static fallback included): STUN-only, so
      // direct calls still connect and nothing relays/bills.
      const reason = verdict.state === 'exceeded'
        ? 'turn_monthly_limit_reached'
        : 'turn_usage_guard_unavailable';
      return {
        iceServers: STUN_ONLY.map((srv) => ({ ...srv })),
        turn_configured: false,
        source: 'stun_only',
        expires_at: null,
        ttl_seconds: null,
        note: reason,
        error: reason,
        ...usageFields,
      };
    }
    if (!dynamicConfigured) {
      return { ...staticFallback(env), error: null, ...usageFields };
    }
    const remaining = verdict.state === 'ok'
      ? verdict.limit_bytes - verdict.usage_bytes : null;
    const ttlSeconds = remaining !== null
      && remaining < NEAR_LIMIT_REMAINING_BYTES ? 600 : TURN_TTL_SECONDS;
    const t = now();
    if (cache && cache.keyId === keyId && cache.untilMs > t
      && cache.result.ttl_seconds === ttlSeconds) {
      return { ...cache.result, ...usageFields };
    }
    if (!inflight || inflight.keyId !== keyId) {
      const promise = mint(keyId, apiToken, ttlSeconds)
        .then((result) => {
          cache = { keyId, untilMs: now() + TURN_CACHE_MS, result };
          return result;
        })
        .finally(() => {
          if (inflight && inflight.promise === promise) inflight = null;
        });
      inflight = { keyId, promise };
    }
    try {
      const result = await inflight.promise;
      return { ...result, ...usageFields };
    } catch {
      // Configured but minting failed: honest fallback, generic error.
      return {
        ...staticFallback(env),
        error: 'turn_credentials_unavailable',
        ...usageFields,
      };
    }
  }

  // Guard status for admin ops proof (2026-12-29): reports the
  // egress verdict WITHOUT minting credentials, so an admin can
  // verify live that the cap is wired (account var + analytics
  // token present, usage readable, limit set) without a call.
  async function guardStatus(env) {
    const verdict = await checkUsage(env);
    const keyId = isRecord(env) ? env.TURN_KEY_ID : undefined;
    const apiToken = isRecord(env) ? env.TURN_KEY_API_TOKEN : undefined;
    return {
      guard_state: verdict.state,
      usage_bytes: verdict.usage_bytes,
      limit_bytes: verdict.limit_bytes,
      dynamic_configured: validKeyId(keyId) && validApiToken(apiToken),
      account_id_set: validAccountId(
        isRecord(env) ? env.CLOUDFLARE_ACCOUNT_ID : undefined),
      analytics_token_set: validApiToken(
        isRecord(env) ? env.TURN_ANALYTICS_API_TOKEN : undefined),
    };
  }

  return { resolve, guardStatus };
}

const defaultResolver = createIceResolver();
export function resolveIceServers(env) {
  return defaultResolver.resolve(env);
}
export function turnGuardStatus(env) {
  return defaultResolver.guardStatus(env);
}
