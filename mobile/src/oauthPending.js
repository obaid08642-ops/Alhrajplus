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
// A real marker is a short provider name, a short opaque state and
// a timestamp. Caps keep a malformed start response or tampered
// storage from writing/parsing a giant value on the login path.
const MAX_STATE_LENGTH = 512;
const MAX_PROVIDER_LENGTH = 64;
const MAX_RAW_LENGTH = 4096;

function isUsableState(value) {
    // Exact-match token: whitespace/control anywhere (including
    // padding the callback echo will not reproduce) or a huge
    // value can never be a state this app initiated.
    return typeof value === "string" && value.length > 0
        && value.length <= MAX_STATE_LENGTH
        && !/[\s\u0000-\u001f\u007f]/.test(value);
}

function isUsableProvider(value) {
    return typeof value === "string" && value.length > 0
        && value.length <= MAX_PROVIDER_LENGTH
        && !/[\s\u0000-\u001f\u007f]/.test(value);
}

async function removePending() {
    // removeItem may throw synchronously or return a non-promise
    // on a malformed storage shim; neither may crash the callback.
    // Reports success: a marker that could not be removed is still
    // live, so a consume must not claim single-use success.
    try { await AsyncStorage.removeItem(KEY); return true; }
    catch (_) { return false; }
}

let pendingChain = Promise.resolve();
function serializePending(task) {
    // Serialize mark/consume in-process: two overlapping consumes
    // both read the same marker before either removed it, so the
    // single-use state could be accepted twice (replayed callback).
    // A mark racing a consume likewise lands in call order instead
    // of whichever storage op happened to finish last.
    const run = pendingChain.then(task, task);
    pendingChain = run.then(() => {}, () => {});
    return run;
}

export function markOAuthPending(provider, state) {
    return serializePending(() => markOAuthPendingInner(provider, state));
}

async function markOAuthPendingInner(provider, state) {
    // A malformed start response must not overwrite a legitimate
    // pending marker with a value the callback can never match.
    if (!isUsableState(state)) return;
    try {
        await AsyncStorage.setItem(KEY, JSON.stringify({
            provider: isUsableProvider(provider) ? provider : null,
            state,
            ts: Date.now(),
        }));
    } catch (_) { /* callback will fail closed */ }
}

export function consumeOAuthPending(expectedState) {
    return serializePending(() => consumeOAuthPendingInner(expectedState));
}

async function consumeOAuthPendingInner(expectedState) {
    let raw = null;
    try { raw = await AsyncStorage.getItem(KEY); } catch (_) { return false; }
    if (!raw || !isUsableState(expectedState)) return false;
    // Anything that is not a short string is not a marker we wrote.
    if (typeof raw !== "string" || raw.length > MAX_RAW_LENGTH) {
        await removePending();
        return false;
    }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) { parsed = null; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        await removePending();
        return false;
    }
    const { provider, state, ts } = parsed;
    // The expiry check must fail closed on a malformed timestamp:
    // Date.now() - "abc" (or - {}) is NaN, and NaN > TTL_MS is
    // false, so a garbage/future ts used to pass as "fresh"
    // forever. Only a finite numeric ts within the TTL (plus a
    // small same-device clock-skew allowance) is fresh.
    const age = typeof ts === "number" && Number.isFinite(ts)
        ? Date.now() - ts
        : NaN;
    if (!isUsableState(state)
        || !(provider === null || provider === undefined
            || isUsableProvider(provider))
        || !(age >= -MAX_CLOCK_SKEW_MS && age <= TTL_MS)) {
        await removePending();
        return false;
    }
    // A forged deep link must not burn the legitimate marker.
    if (state !== expectedState) return false;
    // Single-use means removed: if removal failed the same callback
    // could be replayed, so fail closed instead of accepting it.
    return removePending();
}
