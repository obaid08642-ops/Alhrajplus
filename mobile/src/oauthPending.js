import AsyncStorage from "@react-native-async-storage/async-storage";

// Login-CSRF binding for mobile OAuth (smoke round 13).
//
// The backend state cookie cannot cover the deep-link flow: the
// start call comes from the native app and consent runs in a
// separate in-app browser, so no cookie reaches the callback.
// Instead the app remembers the exact state it initiated before
// opening the browser, and only accepts deep-link tokens/MFA
// challenges whose echoed `state` matches it while fresh. A
// crafted harajplus://auth/callback#access_token=<redacted>
// link (or a callback for a flow the attacker started) therefore
// cannot log the victim in as the attacker.
const KEY = "hp_oauth_pending";
const TTL_MS = 10 * 60 * 1000; // matches the backend state TTL
const MAX_CLOCK_SKEW_MS = 60 * 1000;

function isUsableState(value) {
    return typeof value === "string" && value.trim().length > 0;
}

export async function markOAuthPending(provider, state) {
    // A malformed start response must not overwrite a legitimate
    // pending marker with a value the callback can never match.
    if (!isUsableState(state)) return;
    try {
        await AsyncStorage.setItem(KEY, JSON.stringify({
            provider: typeof provider === "string" ? provider : null,
            state,
            ts: Date.now(),
        }));
    } catch (_) { /* callback will fail closed */ }
}

export async function consumeOAuthPending(expectedState) {
    let raw = null;
    try { raw = await AsyncStorage.getItem(KEY); } catch (_) { return false; }
    if (!raw || !isUsableState(expectedState)) return false;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) { parsed = null; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        await AsyncStorage.removeItem(KEY).catch(() => {});
        return false;
    }
    const { state, ts } = parsed;
    // The expiry check must fail closed on a malformed timestamp:
    // Date.now() - "abc" (or - {}) is NaN, and NaN > TTL_MS is
    // false, so a garbage/future ts used to pass as "fresh"
    // forever. Only a finite numeric ts within the TTL (plus a
    // small same-device clock-skew allowance) is fresh.
    const age = typeof ts === "number" && Number.isFinite(ts)
        ? Date.now() - ts
        : NaN;
    if (!isUsableState(state)
        || !(age >= -MAX_CLOCK_SKEW_MS && age <= TTL_MS)) {
        await AsyncStorage.removeItem(KEY).catch(() => {});
        return false;
    }
    // A forged deep link must not burn the legitimate marker.
    if (state !== expectedState) return false;
    await AsyncStorage.removeItem(KEY).catch(() => {});
    return true;
}
