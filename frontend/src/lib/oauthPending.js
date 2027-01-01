// Login-CSRF binding for web OAuth (smoke round 13).
//
// The backend binds each OAuth state to the initiating browser with
// an httpOnly cookie, but tokens still arrive on /auth/callback in
// the URL fragment — and anyone can link a victim straight to
// /auth/callback#access_token=<redacted>
// backend callback entirely. So the page that starts a flow leaves
// a short-lived marker in sessionStorage (same tab, survives the
// provider redirect, not writable cross-origin), and the callback
// page only accepts tokens/MFA challenges while a fresh marker for
// that provider exists. The marker is consumed on first use.
const KEY = "hp_oauth_pending";
const TTL_MS = 10 * 60 * 1000; // matches the backend state TTL

const SKEW_MS = 60 * 1000; // tolerate a small backward clock adjustment
const MAX_PENDING_RAW = 4096;
const MAX_BINDER_RAW = 8192;

function isFresh(ts) {
    if (typeof ts !== "number" || !Number.isFinite(ts)) return false;
    const age = Date.now() - ts;
    // A far-future ts would otherwise keep the marker valid forever.
    return age >= -SKEW_MS && age <= TTL_MS;
}

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Provider names become storage keys (binder) and marker fields, so
// they must be short plain identifiers, never unbounded/free text.
function isProvider(value) {
    return typeof value === "string"
        && /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(value);
}

function isToken(value, max) {
    // Backend-issued opaque tokens are plain ASCII; bidi/tag/zero-width
    // or C1 controls in a state/binder are spoofing, never a real token.
    return typeof value === "string" && value.length > 0
        && value.length <= max
        && !/[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u.test(value);
}

function removeKey(key) {
    try { sessionStorage.removeItem(key); return true; }
    catch (_) { return false; }
}

// Bounded read + parse: a poisoned/huge marker is removed, never
// parsed unbounded and never left behind to fail every callback.
function readMarker(key, maxRaw) {
    let raw = null;
    try { raw = sessionStorage.getItem(key); } catch (_) { return null; }
    if (!raw) return null;
    if (typeof raw !== "string" || raw.length > maxRaw) {
        removeKey(key);
        return null;
    }
    try {
        const parsed = JSON.parse(raw);
        if (!isRecord(parsed)) { removeKey(key); return null; }
        return parsed;
    } catch (_) {
        removeKey(key);
        return null;
    }
}

// Same-site path only: an OAuth returnTo must never become an open
// redirect, however it was supplied.
export function sanitizeOAuthReturnTo(value) {
    if (typeof value !== "string" || value.length > 8192) return null;
    const path = value.trim();
    if (!path || path.length > 512) return null;
    if (!path.startsWith("/") || path.startsWith("//")
        || path.includes("\\")) return null;
    if (/[\s<>"'\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u.test(path)) return null;
    if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(path)) return null;
    // Dot segments (raw or %-encoded) let a later router normalize
    // "/x/../login" or "/%2e%2e/auth" past the auth-loop check below,
    // and %-encoded unreserved ASCII in the pathname ("/%6cogin")
    // decodes downstream into a path this check never saw.
    const pathname = path.split(/[?#]/, 1)[0];
    if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname)) return null;
    if (/%(?:2d|2e|30|31|32|33|34|35|36|37|38|39|41|42|43|44|45|46|47|48|49|4a|4b|4c|4d|4e|4f|50|51|52|53|54|55|56|57|58|59|5a|5f|61|62|63|64|65|66|67|68|69|6a|6b|6c|6d|6e|6f|70|71|72|73|74|75|76|77|78|79|7a|7e)/i.test(pathname)) return null;
    // Encoded slash/backslash/control can be decoded by a later
    // router into "//host" or a traversal: reject, do not decode.
    if (/%(?:2f|5c|00|01|02|03|04|05|06|07|08|09|0a|0b|0c|0d|0e|0f|10|11|12|13|14|15|16|17|18|19|1a|1b|1c|1d|1e|1f|7f)/i.test(path)) return null;
    const lower = path.toLowerCase();
    // Auth screens are never destinations, country-prefixed or not
    // ("/sa/login" used to pass and bounce the OAuth landing back
    // into sign-in), with or without a trailing slash.
    const bare = lower.split(/[?#]/, 1)[0];
    if (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?(?:login|register|forgot-password|reset-password|verify-email)\/?$/.test(bare)
        || bare === "/auth" || bare.startsWith("/auth/")) return null;
    // Strip sensitive + nested-returnTo params exactly like the
    // guest gate, so an OAuth landing cannot grow encoding layers.
    const q = path.indexOf("?");
    if (q < 0) return path;
    const hashAt = path.indexOf("#", q);
    const query = hashAt >= 0 ? path.slice(q + 1, hashAt) : path.slice(q + 1);
    const hash = hashAt >= 0 ? path.slice(hashAt) : "";
    const kept = query.split("&").filter((pair) => {
        if (!pair) return false;
        const key = pair.split("=")[0].toLowerCase();
        return !["token", "access_token", "refresh_token", "password",
            "secret", "otp", "code", "challenge_id",
            "returnto", "return_to"].includes(key);
    });
    return path.slice(0, q) + (kept.length ? `?${kept.join("&")}` : "") + hash;
}

function currentReturnTo() {
    try {
        const search = window.location.search;
        if (typeof search !== "string" || search.length > 4096) return null;
        return sanitizeOAuthReturnTo(
            new URLSearchParams(search).get("returnTo"));
    } catch (_) { return null; }
}

export function markOAuthPending(provider, returnTo) {
    if (!isProvider(provider)) return;
    // Callers on /login?returnTo=... need not thread the value through:
    // the marker captures it before the external provider redirect,
    // which is exactly where it used to be lost.
    const dest = sanitizeOAuthReturnTo(returnTo) || currentReturnTo();
    try {
        sessionStorage.setItem(KEY, JSON.stringify({
            provider, ts: Date.now(),
            ...(dest ? { returnTo: dest } : {}),
        }));
    } catch (_) { /* storage unavailable: callback will fail closed */ }
}

// Consume the marker: returns its sanitized destination, "/" for a
// valid marker without one, or null when the marker is absent, stale,
// malformed, or for another provider (login-CSRF gate).
export function consumeOAuthPendingDestination(expectedProvider) {
    if (expectedProvider !== undefined && expectedProvider !== null
        && expectedProvider !== "" && !isProvider(expectedProvider)) {
        return null;
    }
    const parsed = readMarker(KEY, MAX_PENDING_RAW);
    if (!parsed) return null;
    const { provider, ts, returnTo } = parsed;
    if (!isProvider(provider) || !isFresh(ts)) {
        removeKey(KEY);
        return null;
    }
    if (expectedProvider && provider !== expectedProvider) {
        return null;
    }
    // If the marker cannot be removed it would stay replayable for the
    // whole TTL: fail closed instead of accepting a reusable marker.
    if (!removeKey(KEY)) return null;
    return sanitizeOAuthReturnTo(returnTo) || "/";
}

export function consumeOAuthPending(expectedProvider) {
    if (expectedProvider !== undefined && expectedProvider !== null
        && expectedProvider !== "" && !isProvider(expectedProvider)) {
        return false;
    }
    const parsed = readMarker(KEY, MAX_PENDING_RAW);
    if (!parsed) return false;
    const { provider, ts } = parsed;
    if (!isProvider(provider) || !isFresh(ts)) {
        removeKey(KEY);
        return false;
    }
    // A forged callback must not burn the legitimate marker.
    if (expectedProvider && provider !== expectedProvider) return false;
    if (!removeKey(KEY)) return false;
    return true;
}

// X (and the legacy Snapchat POST page) finish via a frontend page
// POSTing {code, state} to the backend. The initiating page stores
// the backend-issued browser binder + state here; the callback page
// must present the binder and refuse a state it did not initiate.
const binderKey = (provider) => `hp_oauth_binder_${provider}`;

export function storeOAuthBinder(provider, state, binder) {
    if (!isProvider(provider) || !isToken(state, 512)
        || !isToken(binder, 2048)) return;
    try {
        sessionStorage.setItem(binderKey(provider),
            JSON.stringify({ state, binder, ts: Date.now() }));
    } catch (_) { /* cookie binding still applies */ }
}

export function consumeOAuthBinder(provider, expectedState) {
    if (!isProvider(provider)) return null;
    // A missing/malformed expected state must never widen the gate
    // to "any state"; fail closed without burning the marker.
    if (!isToken(expectedState, 512)) return null;
    const key = binderKey(provider);
    const parsed = readMarker(key, MAX_BINDER_RAW);
    if (!parsed) return null;
    const { state, binder, ts } = parsed;
    if (!isFresh(ts) || !isToken(state, 512) || !isToken(binder, 2048)) {
        removeKey(key);
        return null;
    }
    if (state !== expectedState) return null;
    if (!removeKey(key)) return null;
    return binder;
}
