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

export function markOAuthPending(provider) {
    try {
        sessionStorage.setItem(KEY, JSON.stringify({ provider, ts: Date.now() }));
    } catch (_) { /* storage unavailable: callback will fail closed */ }
}

export function consumeOAuthPending(expectedProvider) {
    let raw = null;
    try { raw = sessionStorage.getItem(KEY); } catch (_) { return false; }
    if (!raw) return false;
    try {
        const { provider, ts } = JSON.parse(raw);
        if (!ts || Date.now() - ts > TTL_MS) {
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
    try {
        sessionStorage.setItem(binderKey(provider),
            JSON.stringify({ state, binder, ts: Date.now() }));
    } catch (_) { /* cookie binding still applies */ }
}

export function consumeOAuthBinder(provider, expectedState) {
    let raw = null;
    try { raw = sessionStorage.getItem(binderKey(provider)); } catch (_) { return null; }
    if (!raw) return null;
    try {
        const { state, binder, ts } = JSON.parse(raw);
        if (!ts || Date.now() - ts > TTL_MS) {
            try { sessionStorage.removeItem(binderKey(provider)); } catch (_) {}
            return null;
        }
        if (expectedState && state !== expectedState) return null;
        try { sessionStorage.removeItem(binderKey(provider)); } catch (_) {}
        return binder || null;
    } catch (_) {
        return null;
    }
}
