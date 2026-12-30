// S10 (U-119/U-023): tri-state session. Only a real 401 from
// /auth/me means "guest". Offline / 5xx / timeout mean "unknown":
// a signed-in user must never be shown a guest profile or a sign-in
// invitation just because the network failed, and the session is
// re-checked when connectivity returns.

const get = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };

export function classifySessionError(err) {
    const status = get(get(err, "response"), "status");
    if (status === 401) return "guest";
    return "unknown";
}

export const SESSION_STATES = Object.freeze([
    "checking", "authenticated", "guest", "unknown",
]);

export function isSessionState(v) {
    return SESSION_STATES.includes(v);
}

// Minimal profile cache (sessionStorage only, cleared with the tab
// and on 401/logout) so an offline reload can still show the account
// shell with an honest "could not verify" notice instead of a guest.
export const CACHED_USER_KEY = "hp_cached_user";
const CACHED_FIELDS = [
    "id", "name", "display_name", "email", "phone", "avatar_url",
    "city", "country_code", "locale", "language", "role",
    "email_verified", "phone_verified", "verified", "show_phone",
    "presence_visibility", "linked_providers",
];

export function cacheableUser(user) {
    if (!user || typeof user !== "object" || Array.isArray(user)) return null;
    const out = {};
    for (const k of CACHED_FIELDS) {
        const v = get(user, k);
        if (typeof v === "string") out[k] = v.slice(0, 500);
        else if (typeof v === "boolean" || typeof v === "number") out[k] = v;
        else if (Array.isArray(v)) {
            out[k] = v.filter((x) => typeof x === "string").slice(0, 16);
        }
    }
    return out.id ? out : null;
}

export function readCachedUser(storage) {
    try {
        const raw = storage && storage.getItem(CACHED_USER_KEY);
        if (typeof raw !== "string" || !raw || raw.length > 8192) return null;
        return cacheableUser(JSON.parse(raw));
    } catch (_) { return null; }
}

export function writeCachedUser(storage, user) {
    try {
        const clean = cacheableUser(user);
        if (!storage) return;
        if (clean) storage.setItem(CACHED_USER_KEY, JSON.stringify(clean));
        else storage.removeItem(CACHED_USER_KEY);
    } catch (_) { /* storage unavailable: cache is best-effort */ }
}

export function clearCachedUser(storage) {
    try { if (storage) storage.removeItem(CACHED_USER_KEY); } catch (_) {}
}
