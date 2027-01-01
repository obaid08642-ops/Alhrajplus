// Web wiring for the shared badge-summary poller: one singleton
// for the bottom bar + notification bell (previously two pollers,
// three requests per cycle). Post-746 audit: 15s -> 30s (mobile
// parity) halves signed-in Workers requests (240 -> 120/hour/tab);
// push/WS remain the instant path, focus/visibility refresh is
// immediate, and 30s still discovers a ringing call inside its 45s
// ring window when push fails. Hidden tabs issue zero requests.
//
// Post-753 audit: cross-tab leader election (badgeLeader.js) so
// N open tabs cost ONE badge request per cycle total instead of
// one per tab: the visible leader tab polls and broadcasts the
// summary, followers render from the broadcast. Browsers without
// BroadcastChannel/storage keep the previous per-tab polling.
import api from "@/lib/api";
import { createBadgeSummaryPoller } from "./badgeSummary";
import { createBadgeLeaderCoordinator } from "./badgeLeader";

const isHidden = () => typeof document !== "undefined" && document.hidden;

const poller = createBadgeSummaryPoller({
    fetchSummary: async () => {
        const { data } = await api.get("/chat/badge-summary");
        return data;
    },
    baseIntervalMs: 30000,
    ringingIntervalMs: 3000,
    isHidden,
});

function makeChannel() {
    try {
        if (typeof BroadcastChannel === "undefined") return null;
        return new BroadcastChannel("shaary:badge-summary:v1");
    } catch (_) { return null; }
}

function makeStorage() {
    try {
        if (typeof window === "undefined" || !window.localStorage) return null;
        // Probe: access alone can succeed while writes throw
        // (blocked storage); a failed probe means pass-through.
        const probe = "shaary:badge-leader:probe";
        window.localStorage.setItem(probe, "1");
        window.localStorage.removeItem(probe);
        return window.localStorage;
    } catch (_) { return null; }
}

function makeTabId() {
    try {
        if (typeof crypto !== "undefined"
            && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
        }
    } catch (_) { /* fall through */ }
    return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const coordinator = createBadgeLeaderCoordinator({
    poller,
    channel: makeChannel(),
    storage: makeStorage(),
    tabId: makeTabId(),
    isHidden,
});

let visibilityWired = false;
function wireVisibility() {
    if (visibilityWired || typeof document === "undefined") return;
    visibilityWired = true;
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            // A hidden leader must not hold the lease: yield so a
            // visible tab takes over polling immediately.
            coordinator.yieldLeadership();
        } else {
            coordinator.poke();
        }
    });
    if (typeof window !== "undefined") {
        window.addEventListener("focus", () => coordinator.poke());
        // Closing the leader tab frees the lease at once instead
        // of waiting out its expiry in the surviving tabs.
        window.addEventListener("pagehide", () => coordinator.yieldLeadership());
        window.addEventListener("pageshow", () => coordinator.poke());
    }
}

export function subscribeBadgeSummary(userKey, listener) {
    wireVisibility();
    return coordinator.subscribe(userKey, listener);
}

export function refreshBadgeSummary() {
    return coordinator.refresh();
}
