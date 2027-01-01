// Cross-tab leader election for the web badge-summary poller
// (post-753 audit; known open item: every open tab polled
// GET /chat/badge-summary every 30s, so N tabs = N requests per
// cycle against the Workers free-tier budget, and 3s each while a
// call rang). Now exactly one VISIBLE tab leads: it subscribes to
// the shared poller core and broadcasts each summary over a
// BroadcastChannel; follower tabs render from the broadcast and
// issue zero badge requests. Leadership is a localStorage lease
// (12s, renewed every 4s):
//   - a hidden leader yields immediately, so a visible follower
//     takes over instead of starving behind a tab that never polls;
//   - a closed/crashed leader's lease expires and a follower
//     claims within one check tick (<=4s);
//   - refresh/poke from a follower are forwarded to the leader,
//     preserving the core's poke budget and single-flight rules;
//   - summaries are tagged with the owner key and strictly
//     re-validated, so another account's counts (or a malformed
//     broadcast) never render in this tab;
//   - a visible follower that hears no matching summary for 45s
//     (e.g. the leader tab still shows the previous account after
//     a switch elsewhere) force-claims rather than starving.
// Without BroadcastChannel or storage (old browsers, blocked
// storage) the coordinator is a pass-through: this tab polls
// itself, exactly the previous behaviour. Mobile needs no twin:
// one app instance has no tabs, and its poller core is unchanged.

const LEASE_KEY = "shaary:badge-leader:v1";
const LEASE_MS = 12000;
const CHECK_MS = 4000;
const STARVE_MS = 45000;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function countOf(value) {
    return typeof value === "number" && Number.isSafeInteger(value)
        && value >= 0 ? Math.min(value, 1000000) : null;
}

// Broadcast payloads cross a trust boundary (any same-origin script
// can post), so a remote summary gets the same strict shape check
// the poller core applies to the server payload.
export function parseRemoteSummary(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const chatUnread = countOf(data.chatUnread);
    const notificationsUnread = countOf(data.notificationsUnread);
    if (chatUnread === null || notificationsUnread === null) return null;
    let incomingCall = null;
    const raw = data.incomingCall;
    if (raw && typeof raw === "object" && !Array.isArray(raw)
        && typeof raw.callId === "string" && ID_RE.test(raw.callId)
        && typeof raw.conversationId === "string"
        && ID_RE.test(raw.conversationId)
        && typeof raw.callerId === "string" && ID_RE.test(raw.callerId)
        && (raw.kind === "audio" || raw.kind === "video")
        && typeof raw.createdAt === "number"
        && Number.isSafeInteger(raw.createdAt) && raw.createdAt > 0) {
        incomingCall = {
            callId: raw.callId,
            conversationId: raw.conversationId,
            callerId: raw.callerId,
            kind: raw.kind,
            createdAt: raw.createdAt,
        };
    }
    return { chatUnread, notificationsUnread, incomingCall };
}

export function createBadgeLeaderCoordinator({
    poller,
    channel = null,
    storage = null,
    tabId = "",
    isHidden = () => false,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    now = () => Date.now(),
} = {}) {
    const enabled = Boolean(poller && channel && storage && tabId
        && typeof channel.postMessage === "function"
        && typeof storage.getItem === "function"
        && typeof storage.setItem === "function");
    if (!enabled) {
        // Pass-through: previous per-tab polling, unchanged.
        return {
            subscribe: (userKey, listener) => poller.subscribe(userKey, listener),
            refresh: () => poller.refresh(),
            poke: () => poller.poke(),
            yieldLeadership: () => {},
            isLeader: () => true,
        };
    }

    const listeners = new Map(); // listener -> userKey
    let ownerKey = null;
    let leader = false;
    let leaderUnsubscribe = null;
    let checkTimer = null;
    let lastSummary = null;
    let lastMatchingAt = 0;

    const emit = (summary) => {
        for (const listener of [...listeners.keys()]) {
            try { listener(summary); } catch (_) { /* isolated */ }
        }
    };

    const post = (msg) => {
        try { channel.postMessage(msg); } catch (_) { /* closed */ }
    };

    const readLease = () => {
        try {
            const raw = storage.getItem(LEASE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed.id !== "string"
                || typeof parsed.exp !== "number"
                || !Number.isFinite(parsed.exp)) return null;
            return parsed;
        } catch (_) { return null; }
    };

    const writeLease = () => {
        try {
            storage.setItem(LEASE_KEY,
                JSON.stringify({ id: tabId, exp: now() + LEASE_MS }));
            return true;
        } catch (_) { return false; }
    };

    const stopLeading = () => {
        if (leaderUnsubscribe) { leaderUnsubscribe(); leaderUnsubscribe = null; }
        leader = false;
    };

    const becomeLeader = () => {
        if (leader || ownerKey === null) return;
        leader = true;
        const key = ownerKey;
        leaderUnsubscribe = poller.subscribe(key, (summary) => {
            if (!leader || ownerKey !== key) return;
            lastSummary = summary;
            if (summary) lastMatchingAt = now();
            emit(summary);
            post({ type: "summary", ownerKey: key, summary });
        });
        post({ type: "leader", ownerKey: key });
    };

    // Claim only when visible: a hidden leader never polls, so it
    // must not hold the lease away from a visible tab. The re-read
    // after writing resolves simultaneous claims (last writer wins,
    // the loser sees a foreign id and stays follower).
    const tryClaim = (force = false) => {
        if (leader || ownerKey === null || isHidden()) return leader;
        const lease = readLease();
        if (!force && lease && lease.id !== tabId && lease.exp > now()) {
            return false;
        }
        if (!writeLease()) return false;
        const verify = readLease();
        if (!verify || verify.id !== tabId) return false;
        becomeLeader();
        return leader;
    };

    const yieldLeadership = () => {
        if (!leader) return;
        stopLeading();
        try {
            const lease = readLease();
            if (lease && lease.id === tabId) storage.removeItem(LEASE_KEY);
        } catch (_) { /* lease expiry is the backstop */ }
        post({ type: "yield", ownerKey });
    };

    const check = () => {
        checkTimer = null;
        if (!listeners.size || ownerKey === null) return;
        if (leader) {
            if (isHidden()) {
                yieldLeadership();
            } else {
                const lease = readLease();
                if (lease && lease.id !== tabId && lease.exp > now()) {
                    // Another tab force-claimed (starvation guard):
                    // step down and follow its broadcasts.
                    stopLeading();
                    lastMatchingAt = now();
                    post({ type: "hello", ownerKey });
                } else if (!writeLease()) {
                    stopLeading();
                }
            }
        } else if (!isHidden()) {
            const starved = now() - lastMatchingAt > STARVE_MS;
            if (!tryClaim(starved) && !lastSummary) {
                post({ type: "hello", ownerKey });
            }
        }
        scheduleCheck();
    };

    const scheduleCheck = () => {
        if (checkTimer !== null || !listeners.size) return;
        checkTimer = setTimer(check, CHECK_MS);
    };

    const onMessage = (event) => {
        const msg = event && event.data;
        if (!msg || typeof msg !== "object" || Array.isArray(msg)) return;
        if (ownerKey === null || msg.ownerKey !== ownerKey) return;
        if (msg.type === "summary") {
            if (leader) return; // our own broadcast echo guard
            const summary = msg.summary === null
                ? null : parseRemoteSummary(msg.summary);
            if (msg.summary !== null && !summary) return;
            lastSummary = summary;
            if (summary) lastMatchingAt = now();
            emit(summary);
        } else if (msg.type === "hello") {
            if (leader && lastSummary) {
                post({ type: "summary", ownerKey, summary: lastSummary });
            }
        } else if (msg.type === "refresh") {
            if (leader) void poller.refresh();
        } else if (msg.type === "poke") {
            if (leader) poller.poke();
        } else if (msg.type === "yield") {
            if (!leader) tryClaim();
        }
    };
    try { channel.onmessage = onMessage; } catch (_) { /* no-op */ }

    function subscribe(userKey, listener) {
        const key = typeof userKey === "string" && userKey ? userKey : null;
        if (!key || typeof listener !== "function") return () => {};
        let switched = false;
        if (ownerKey !== key) {
            // Account switch in this tab: drop the previous counts
            // and any leadership bound to the old owner.
            switched = ownerKey !== null;
            if (leader) yieldLeadership();
            ownerKey = key;
            lastSummary = null;
            lastMatchingAt = now();
            if (switched) emit(null);
        }
        listeners.set(listener, key);
        if (lastSummary) {
            try { listener(lastSummary); } catch (_) {}
        }
        // An account switch in this tab is the freshest identity
        // view (the auth cookie is shared, so a lease holder still
        // showing the previous account is stale): force-claim
        // instead of starving behind it for the watchdog window.
        if (!tryClaim(switched) && !lastSummary) {
            post({ type: "hello", ownerKey: key });
        }
        scheduleCheck();
        return () => {
            listeners.delete(listener);
            if (!listeners.size) {
                if (checkTimer !== null) {
                    clearTimer(checkTimer);
                    checkTimer = null;
                }
                yieldLeadership();
                ownerKey = null;
                lastSummary = null;
            }
        };
    }

    function refresh() {
        if (ownerKey === null) return Promise.resolve(null);
        if (leader) return poller.refresh();
        if (tryClaim()) return poller.refresh();
        post({ type: "refresh", ownerKey });
        return Promise.resolve(lastSummary);
    }

    function poke() {
        if (ownerKey === null || isHidden()) return;
        if (leader) { poller.poke(); return; }
        if (tryClaim()) { poller.poke(); return; }
        post({ type: "poke", ownerKey });
    }

    return {
        subscribe, refresh, poke, yieldLeadership,
        isLeader: () => leader,
    };
}
