import AsyncStorage from "@react-native-async-storage/async-storage";

// Login-CSRF binding for mobile OAuth (smoke round 13).
//
// The backend state cookie cannot cover the deep-link flow: the
// start call comes from the native app and consent runs in a
// separate in-app browser, so no cookie reaches the callback.
// Instead the app remembers the exact state it initiated before
// opening the browser, and only accepts deep-link tokens/MFA
// challenges whose echoed `state` matches it while fresh. A
// crafted harajplus://auth/callback#access_token=<attacker's>
// link (or a callback for a flow the attacker started) therefore
// cannot log the victim in as the attacker.
const KEY = "hp_oauth_pending";
const TTL_MS = 10 * 60 * 1000; // matches the backend state TTL

export async function markOAuthPending(provider, state) {
    if (!state) return;
    try {
        await AsyncStorage.setItem(KEY,
            JSON.stringify({ provider, state, ts: Date.now() }));
    } catch (_) { /* callback will fail closed */ }
}

export async function consumeOAuthPending(expectedState) {
    let raw = null;
    try { raw = await AsyncStorage.getItem(KEY); } catch (_) { return false; }
    if (!raw || !expectedState) return false;
    try {
        const { state, ts } = JSON.parse(raw);
        if (!ts || Date.now() - ts > TTL_MS) {
            await AsyncStorage.removeItem(KEY).catch(() => {});
            return false;
        }
        // A forged deep link must not burn the legitimate marker.
        if (state !== expectedState) return false;
        await AsyncStorage.removeItem(KEY).catch(() => {});
        return true;
    } catch (_) {
        return false;
    }
}
