import AsyncStorage from "@react-native-async-storage/async-storage";

// Ratings prompt policy (docs/SEO-S5-ASO-AR.md): only after a real
// success moment, official store UI only (no review gating, no
// incentives), at most once per 90 days, after >=3 sessions.
// expo-store-review is lazy-required so a build without the native
// module degrades silently instead of crashing.
const KEY = "hp_rating_prompt_v1";
const SESSION_KEY = "hp_session_count_v1";
const NINETY_DAYS = 90 * 24 * 3600 * 1000;
const SKEW_MS = 60 * 1000; // tolerate a small backward clock adjustment

const TIMEOUT = Symbol("hp-rating-timeout");
function withTimeout(promise, ms) {
    // Bound every await on the prompt/session paths; the losing
    // promise keeps race handlers, so a late rejection is not
    // unhandled, and the timer is always cleared.
    let timer;
    const bounded = Promise.race([
        Promise.resolve(promise),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(TIMEOUT), ms);
        }),
    ]);
    return bounded.finally(() => clearTimeout(timer));
}

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Session counts are only ever written as a plain non-negative
// integer string. Anything else ("1e999", "-5", "2.9", "0x10",
// objects) is malformed storage, not a session count: Number()
// coercion turned "1e999" into Infinity sessions and kept negative
// or fractional counts alive forever.
function parseSessionCount(raw) {
    // A safe-integer count fits in 16 digits; longer stored text is
    // malformed and must not be trimmed/regex-scanned unboundedly.
    if (typeof raw !== "string" || raw.length > 32) return 0;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return 0;
    const value = Number(trimmed);
    return Number.isSafeInteger(value) ? value : 0;
}

export function ratingPromptAllowed(state, now = Date.now()) {
    // A state object with throwing getters (or a revoked proxy) is
    // malformed storage, not a reason to crash the success path.
    let sessions, lastPromptAt;
    try {
        if (!isRecord(state) || typeof now !== "number" || !Number.isFinite(now)) {
            return false;
        }
        ({ sessions, lastPromptAt } = state);
    } catch (_) { return false; }
    if (typeof sessions !== "number" || !Number.isSafeInteger(sessions)
        || sessions < 3) {
        return false;
    }
    if (lastPromptAt === undefined || lastPromptAt === null) return true;
    // A malformed lastPromptAt ("abc", {}, true, a future stamp)
    // made `now - lastPromptAt < NINETY_DAYS` compare against NaN or
    // a negative age, so the once-per-90-days cap silently vanished
    // and the prompt could fire on every success. Fail closed.
    if (typeof lastPromptAt !== "number" || !Number.isFinite(lastPromptAt)
        || lastPromptAt <= 0 || lastPromptAt > now + SKEW_MS) {
        return false;
    }
    return now - lastPromptAt >= NINETY_DAYS;
}

let sessionChain = Promise.resolve();
export function noteAppSession() {
    // Serialize increments: two overlapping calls both read the same
    // count and both wrote count+1, losing a session every race.
    const run = sessionChain.then(async () => {
        try {
            const raw = await withTimeout(AsyncStorage.getItem(SESSION_KEY), 5000);
            if (raw === TIMEOUT) return 0;
            const next = Math.min(parseSessionCount(raw) + 1,
                Number.MAX_SAFE_INTEGER);
            await withTimeout(AsyncStorage.setItem(SESSION_KEY, String(next)), 5000);
            return next;
        } catch (_) { return 0; }
    });
    sessionChain = run.then(() => {}, () => {});
    return run;
}

let ratingRequestInFlight = false;
export async function maybeRequestRatingAfterSuccess() {
    // Overlapping success moments both read "not prompted yet" and both
    // fired the store prompt, bypassing the once-per-90-days cap.
    if (ratingRequestInFlight) return false;
    ratingRequestInFlight = true;
    try {
        return await maybeRequestRatingAfterSuccessInner();
    } finally {
        ratingRequestInFlight = false;
    }
}

async function maybeRequestRatingAfterSuccessInner() {
    try {
        const reads = await withTimeout(Promise.all([
            AsyncStorage.getItem(KEY),
            AsyncStorage.getItem(SESSION_KEY),
        ]), 5000);
        if (reads === TIMEOUT) return false;
        const [raw, sessionsRaw] = reads;
        // The stored state is one timestamp; oversized text is malformed
        // storage and must fail closed, not be JSON-parsed unboundedly
        // (and a huge padded old stamp must not re-arm the prompt).
        if (typeof raw === "string" && raw.length > 1024) return false;
        if (raw !== null && raw !== undefined && typeof raw !== "string") return false;
        const parsed = raw ? JSON.parse(raw) : {};
        if (raw && !isRecord(parsed)) return false;
        const state = {
            ...(isRecord(parsed) ? parsed : {}),
            sessions: parseSessionCount(sessionsRaw),
        };
        if (!ratingPromptAllowed(state)) return false;
        let StoreReview = null;
        try {
            // eslint-disable-next-line global-require
            StoreReview = require("expo-store-review");
        } catch (_) { return false; }
        if (typeof StoreReview?.hasAction !== "function"
            || typeof StoreReview?.requestReview !== "function") return false;
        const canAct = await withTimeout(StoreReview.hasAction(), 5000);
        if (canAct === TIMEOUT || !canAct) return false;
        const written = await withTimeout(AsyncStorage.setItem(KEY, JSON.stringify({
            lastPromptAt: Date.now(),
        })), 5000);
        if (written === TIMEOUT) return false;
        await withTimeout(StoreReview.requestReview(), 5000);
        return true;
    } catch (_) { return false; }
}
