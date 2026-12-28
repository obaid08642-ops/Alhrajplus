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
// Cloudflare dashboard (Realtime -> TURN), then plant TURN_KEY_ID and
// TURN_KEY_API_TOKEN as Worker secrets. TURN_ICE_SERVERS_JSON stays as
// a legacy fallback for non-Cloudflare providers / migration only.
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
        return { ...parsed, source: 'static', expires_at: null, ttl_seconds: null };
      }
      if (parsed.iceServers.length) {
        return { ...parsed, source: 'static', expires_at: null, ttl_seconds: null };
      }
    } catch { /* fall through to STUN-only */ }
  }
  return {
    iceServers: STUN_ONLY.map((s) => ({ ...s })),
    turn_configured: false,
    source: 'stun_only',
    expires_at: null,
    ttl_seconds: null,
  };
}

const validKeyId = (v) => typeof v === 'string'
  && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const validApiToken = (v) => typeof v === 'string'
  && v.length >= 1 && v.length <= 512 && !/[\s\u0000-\u001f\u007f]/.test(v);

/**
 * Resolver factory (own cache + in-flight dedupe) so tests inject
 * fetch/now; production uses the module singleton below.
 * resolve(env) -> { iceServers, turn_configured,
 *                   source: 'cloudflare'|'static'|'stun_only',
 *                   expires_at: epoch-ms|null, ttl_seconds: number|null,
 *                   error: 'turn_credentials_unavailable'|null }
 * error is set only when dynamic minting was configured but failed
 * (whatever the fallback), so the route can report it honestly.
 */
export function createIceResolver(deps = {}) {
  const fetchImpl = typeof deps.fetchImpl === 'function'
    ? deps.fetchImpl
    : (...args) => fetch(...args);
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  let cache = null; // { keyId, untilMs, result }
  let inflight = null; // { keyId, promise }

  async function mint(keyId, apiToken) {
    const res = await fetchImpl(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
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
      expires_at: mintedAt + TURN_TTL_SECONDS * 1000,
      ttl_seconds: TURN_TTL_SECONDS,
      error: null,
    };
  }

  async function resolve(env) {
    const keyId = isRecord(env) ? env.TURN_KEY_ID : undefined;
    const apiToken = isRecord(env) ? env.TURN_KEY_API_TOKEN : undefined;
    if (!validKeyId(keyId) || !validApiToken(apiToken)) {
      return { ...staticFallback(env), error: null };
    }
    const t = now();
    if (cache && cache.keyId === keyId && cache.untilMs > t) {
      return cache.result;
    }
    if (!inflight || inflight.keyId !== keyId) {
      const promise = mint(keyId, apiToken)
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
      return await inflight.promise;
    } catch {
      // Configured but minting failed: honest fallback, generic error.
      return { ...staticFallback(env), error: 'turn_credentials_unavailable' };
    }
  }

  return { resolve };
}

const defaultResolver = createIceResolver();
export function resolveIceServers(env) {
  return defaultResolver.resolve(env);
}
