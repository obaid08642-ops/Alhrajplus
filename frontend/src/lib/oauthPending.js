// Login-CSRF binding for web OAuth (smoke round 13).
//
// The backend binds each OAuth state to the initiating browser with
// an httpOnly cookie, but tokens still arrive on /auth/callback in
// the URL fragment — and anyone can link a victim straight to
// /auth/callback#access_token=<attacker's token>, bypassing the
// backend callback entirely. So the page that starts a flow leaves
// a short-lived marker in sessionStorage (same tab, survives the
// provider redirect, not writable cross-origin), and the callback
// page only accepts tokens/MFA challenges while a fresh marker for
// that provider exists. The marker is consumed on first use.
const KEY = "hp_oauth_pending";
const TTL_MS = 10 * 60 * 1000; // matches the backend state TTL

const SKEW_MS = 60 * 1000; // tolerate a small backward clock adjustment

function isFresh(ts) {
    if (typeof ts !== "number" || !Number.isFinite(ts)) return false;
    const age = Date.now() - ts;
    // A far-future ts would otherwise keep the marker valid forever.
    return age >= -SKEW_MS && age <= TTL_MS;
}

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Same-site path only: an OAuth returnTo must never become an open
// redirect, however it was supplied.
export function sanitizeOAuthReturnTo(value) {
    if (typeof value !== "string") return null;
    const path = value.trim();
    if (!path || path.length > 512) return null;
    if (!path.startsWith("/") || path.startsWith("//")
        || path.includes("\\")) return null;
    if (/[\s<>"'\u0000-\u001f\u007f]/.test(path)) return null;
    if (path.startsWith("/login") || path.startsWith("/register")
        || path.startsWith("/auth/")) return null;
    return path;
}

function currentReturnTo() {
    try {
        return sanitizeOAuthReturnTo(
            new URLSearchParams(window.location.search).get("returnTo"));
    } catch (_) { return null; }
}

export function markOAuthPending(provider, returnTo) {
    if (typeof provider !== "string" || !provider) return;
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
    let raw = null;
    try { raw = sessionStorage.getItem(KEY); } catch (_) { return null; }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!isRecord(parsed) || !isFresh(parsed.ts)) {
            try { sessionStorage.removeItem(KEY); } catch (_) {}
            return null;
        }
        if (expectedProvider && parsed.provider !== expectedProvider) {
            return null;
        }
        try { sessionStorage.removeItem(KEY); } catch (_) {}
        return sanitizeOAuthReturnTo(parsed.returnTo) || "/";
    } catch (_) {
        return null;
    }
}

export function consumeOAuthPending(expectedProvider) {
    let raw = null;
    try { raw = sessionStorage.getItem(KEY); } catch (_) { return false; }
    if (!raw) return false;
    try {
        const parsed = JSON.parse(raw);
        if (!isRecord(parsed)) return false;
        const { provider, ts } = parsed;
        if (!isFresh(ts)) {
            try { sessionStorage.removeItem(KEY); } catch (_) {}
            return false;
        }
        // A forged callback must not burn the legitimate marker.
        if (expectedProvider && provider !== expectedProvider) return false;
        try { sessionStorage.removeItem(KEY); } catch (_) {}
        return true;
    } catch (_) {
        return false;
    }
}

// X (and the legacy Snapchat POST page) finish via a frontend page
// POSTing {code, state} to the backend. The initiating page stores
// the backend-issued browser binder + state here; the callback page
// must present the binder and refuse a state it did not initiate.
const binderKey = (provider) => `hp_oauth_binder_${provider}`;

export function storeOAuthBinder(provider, state, binder) {
    if (typeof provider !== "string" || !provider
        || typeof state !== "string" || !state
        || typeof binder !== "string" || !binder) return;
    try {
        sessionStorage.setItem(binderKey(provider),
            JSON.stringify({ state, binder, ts: Date.now() }));
    } catch (_) { /* cookie binding still applies */ }
}

export function consumeOAuthBinder(provider, expectedState) {
    if (typeof provider !== "string" || !provider) return null;
    let raw = null;
    try { raw = sessionStorage.getItem(binderKey(provider)); } catch (_) { return null; }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!isRecord(parsed)) return null;
        const { state, binder, ts } = parsed;
        if (!isFresh(ts)) {
            try { sessionStorage.removeItem(binderKey(provider)); } catch (_) {}
            return null;
        }
        if (expectedState && state !== expectedState) return null;
        try { sessionStorage.removeItem(binderKey(provider)); } catch (_) {}
        return typeof binder === "string" && binder ? binder : null;
    } catch (_) {
        return null;
    }
}
