// Shared badge-summary poller (batch-realtime 2027-01-01).
//
// Before: the bottom bar polled the FULL conversation list every
// 15s just to sum unread (and read fields the server never sends,
// so the badge was always 0), while the notification bell polled
// the notifications list AND unread-count every 60s. Now both
// subscribe to ONE poller hitting GET /chat/badge-summary: one
// request per interval total, at the fastest previous cadence
// (15s web), faster (3s) while an incoming call is ringing, paused
// while hidden/backgrounded, immediate on return to visible, and
// single-flight so overlapping refresh triggers coalesce into one
// request (plus at most one follow-up if a refresh lands mid-flight).
// Pure core: fetch/visibility/timers are injected so web and mobile
// share the exact logic and tests drive it without a network.

const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function countOf(value) {
    return typeof value === "number" && Number.isSafeInteger(value)
        && value >= 0 ? Math.min(value, 1000000) : null;
}

export function parseBadgeSummary(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const chatUnread = countOf(data.chat_unread);
    const notificationsUnread = countOf(data.notifications_unread);
    if (chatUnread === null || notificationsUnread === null) return null;
    let incomingCall = null;
    const raw = data.incoming_call;
    if (raw && typeof raw === "object" && !Array.isArray(raw)
        && typeof raw.call_id === "string" && ID_RE.test(raw.call_id)
        && typeof raw.conversation_id === "string"
        && ID_RE.test(raw.conversation_id)
        && typeof raw.caller_id === "string" && ID_RE.test(raw.caller_id)
        && (raw.kind === "audio" || raw.kind === "video")
        && typeof raw.created_at === "number"
        && Number.isSafeInteger(raw.created_at) && raw.created_at > 0) {
        incomingCall = {
            callId: raw.call_id,
            conversationId: raw.conversation_id,
            callerId: raw.caller_id,
            kind: raw.kind,
            createdAt: raw.created_at,
        };
    }
    return { chatUnread, notificationsUnread, incomingCall };
}

export function createBadgeSummaryPoller({
    fetchSummary,
    baseIntervalMs = 30000,
    ringingIntervalMs = 3000,
    isHidden = () => false,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    now = () => Date.now(),
} = {}) {
    const listeners = new Map(); // listener -> userKey
    let ownerKey = null;
    let generation = 0;
    let timer = null;
    let inFlight = null;
    let refreshQueued = false;
    let failures = 0;
    let lastSummary = null;
    let flightStartedAt = 0;
    let lastSuccessAt = 0;

    const emit = (summary) => {
        for (const listener of [...listeners.keys()]) {
            try { listener(summary); } catch (_) { /* listener fault isolated */ }
        }
    };

    const stopTimer = () => {
        if (timer !== null) { clearTimer(timer); timer = null; }
    };

    const schedule = (ms) => {
        stopTimer();
        if (!listeners.size || ownerKey === null) return;
        timer = setTimer(() => { timer = null; void tick(); }, ms);
    };

    const nextDelay = () => {
        if (failures > 0) {
            // First retry at the base cadence (never slower than the
            // old fixed pollers), then bounded backoff while the
            // backend is unreachable; success resets immediately.
            return Math.min(baseIntervalMs * 2 ** (failures - 1), 60000);
        }
        return lastSummary && lastSummary.incomingCall
            ? ringingIntervalMs : baseIntervalMs;
    };

    async function tick() {
        if (!listeners.size || ownerKey === null) return;
        if (isHidden()) { schedule(baseIntervalMs); return; }
        await refresh();
    }

    function refresh() {
        if (ownerKey === null) return Promise.resolve(null);
        if (inFlight) {
            // Coalesce: a burst landing while the flight is young
            // (visibilitychange + focus fire together on tab return)
            // is already answered by that flight -- queueing a
            // follow-up doubled every tab-return to two requests.
            // Only a trigger arriving well into a slow flight queues
            // exactly one follow-up.
            if (now() - flightStartedAt >= 1500) refreshQueued = true;
            return inFlight;
        }
        const gen = generation;
        const owner = ownerKey;
        flightStartedAt = now();
        inFlight = (async () => {
            try {
                const data = await fetchSummary();
                if (gen !== generation || owner !== ownerKey) return null;
                const summary = parseBadgeSummary(data);
                if (!summary) throw new Error("badge_summary_invalid");
                failures = 0;
                lastSummary = summary;
                lastSuccessAt = now();
                emit(summary);
                return summary;
            } catch (_) {
                if (gen === generation && owner === ownerKey) failures += 1;
                return null;
            } finally {
                if (gen === generation) {
                    inFlight = null;
                    if (refreshQueued) {
                        refreshQueued = false;
                        void refresh();
                    } else {
                        schedule(nextDelay());
                    }
                }
            }
        })();
        return inFlight;
    }

    function subscribe(userKey, listener) {
        const key = typeof userKey === "string" && userKey ? userKey : null;
        if (!key || typeof listener !== "function") return () => {};
        if (ownerKey !== key) {
            // Account switch: drop the previous account's counts and
            // any in-flight result before the new owner subscribes.
            ownerKey = key;
            generation += 1;
            inFlight = null;
            refreshQueued = false;
            failures = 0;
            lastSummary = null;
            lastSuccessAt = 0;
            stopTimer();
            emit(null);
        }
        listeners.set(listener, key);
        if (lastSummary) {
            try { listener(lastSummary); } catch (_) {}
        }
        if (!inFlight && timer === null) void tick();
        return () => {
            listeners.delete(listener);
            if (!listeners.size) {
                stopTimer();
                ownerKey = null;
                generation += 1;
                inFlight = null;
                refreshQueued = false;
                lastSummary = null;
                failures = 0;
                lastSuccessAt = 0;
            }
        };
    }

    // Visibility/focus return: refresh now instead of waiting out
    // the interval (the old bell did this; the bottom bar did not).
    function poke() {
        if (!listeners.size || ownerKey === null || isHidden()) return;
        // Focus/visibility spam (alt-tabbing, window focus churn)
        // must not mint a request each time: a summary fetched
        // seconds ago is already fresh. Ringing calls and a failed
        // last fetch always poke through immediately.
        if (lastSummary && !lastSummary.incomingCall && failures === 0
            && now() - lastSuccessAt < 10000) return;
        stopTimer();
        void refresh();
    }

    return { subscribe, refresh, poke };
}
