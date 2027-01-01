import { createBadgeSummaryPoller } from "./badgeSummary";
import {
    createBadgeLeaderCoordinator, parseRemoteSummary,
} from "./badgeLeader";

// Post-753 audit: cross-tab leader election. Before, every open
// tab polled /chat/badge-summary every 30s (3s while ringing).
// These tests drive two/three simulated tabs (shared storage +
// channel bus, real poller cores, fake clocks/timers) and pin:
// one fetch total, follower refresh forwarding, hidden-leader
// yield + takeover, lease-expiry takeover, owner isolation,
// malformed broadcast rejection, and pass-through fallback.

const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

function makeWorld() {
    const store = new Map();
    const storage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
    };
    const channels = new Set();
    const makeChannel = () => {
        const ch = {
            onmessage: null,
            postMessage(msg) {
                for (const other of channels) {
                    if (other !== ch && other.onmessage) {
                        other.onmessage({ data: msg });
                    }
                }
            },
        };
        channels.add(ch);
        return ch;
    };
    let clock = 1000000;
    const tabs = [];
    const makeTab = (id) => {
        const timers = [];
        const state = { hidden: false, fetches: 0 };
        const poller = createBadgeSummaryPoller({
            fetchSummary: async () => {
                state.fetches += 1;
                return {
                    chat_unread: 3, notifications_unread: 2,
                    incoming_call: null,
                };
            },
            baseIntervalMs: 30000,
            ringingIntervalMs: 3000,
            isHidden: () => state.hidden,
            setTimer: (fn, ms) => {
                timers.push({ fn, ms });
                return timers.length;
            },
            clearTimer: () => {},
            now: () => clock,
        });
        const coordinator = createBadgeLeaderCoordinator({
            poller,
            channel: makeChannel(),
            storage,
            tabId: id,
            isHidden: () => state.hidden,
            setTimer: (fn, ms) => {
                timers.push({ fn, ms });
                return timers.length;
            },
            clearTimer: () => {},
            now: () => clock,
        });
        const tab = { id, coordinator, state, timers };
        tabs.push(tab);
        return tab;
    };
    // Fire every tab's pending 4s coordinator check timers once.
    const fireChecks = async () => {
        for (const tab of tabs) {
            const due = tab.timers.filter((t) => t.ms === 4000);
            tab.timers = tab.timers.filter((t) => t.ms !== 4000);
            for (const t of due) t.fn();
        }
        await settle();
    };
    return {
        storage, makeTab, fireChecks,
        advance: (ms) => { clock += ms; },
        totalFetches: () => tabs.reduce((n, t) => n + t.state.fetches, 0),
    };
}

describe("badge leader election", () => {
    test("two tabs: one fetch total, follower renders broadcast", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        const seenA = [];
        const seenB = [];
        a.coordinator.subscribe("u1", (s) => seenA.push(s));
        b.coordinator.subscribe("u1", (s) => seenB.push(s));
        await settle();
        expect(w.totalFetches()).toBe(1);
        expect(a.coordinator.isLeader()).toBe(true);
        expect(b.coordinator.isLeader()).toBe(false);
        expect(seenA.at(-1)).toEqual(
            { chatUnread: 3, notificationsUnread: 2, incomingCall: null });
        expect(seenB.at(-1)).toEqual(seenA.at(-1));
    });

    test("late-joining follower gets last summary via hello, no fetch", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        a.coordinator.subscribe("u1", () => {});
        await settle();
        expect(w.totalFetches()).toBe(1);
        const b = w.makeTab("tab-b");
        const seenB = [];
        b.coordinator.subscribe("u1", (s) => seenB.push(s));
        await settle();
        expect(w.totalFetches()).toBe(1);
        expect(seenB.at(-1).chatUnread).toBe(3);
    });

    test("follower refresh/poke forward to leader (one fetch)", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        a.coordinator.subscribe("u1", () => {});
        b.coordinator.subscribe("u1", () => {});
        await settle();
        expect(w.totalFetches()).toBe(1);
        await b.coordinator.refresh();
        await settle();
        expect(w.totalFetches()).toBe(2);
        expect(b.state.fetches).toBe(0);
        // Poke inside the core 10s freshness budget mints nothing.
        b.coordinator.poke();
        await settle();
        expect(w.totalFetches()).toBe(2);
    });

    test("hidden leader yields; visible follower takes over", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        a.coordinator.subscribe("u1", () => {});
        b.coordinator.subscribe("u1", () => {});
        await settle();
        a.state.hidden = true;
        a.coordinator.yieldLeadership();
        await settle();
        expect(b.coordinator.isLeader()).toBe(true);
        expect(b.state.fetches).toBe(1);
        expect(a.state.fetches).toBe(1);
    });

    test("crashed leader: lease expiry lets follower claim on check", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        a.coordinator.subscribe("u1", () => {});
        b.coordinator.subscribe("u1", () => {});
        await settle();
        // Leader tab dies without yielding: its timers never run
        // again, so only b's check fires after the lease expires.
        w.advance(12001);
        const due = b.timers.filter((t) => t.ms === 4000);
        b.timers = b.timers.filter((t) => t.ms !== 4000);
        for (const t of due) t.fn();
        await settle();
        expect(b.coordinator.isLeader()).toBe(true);
        expect(b.state.fetches).toBe(1);
    });

    test("owner isolation: other account's broadcast never renders", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        a.coordinator.subscribe("u1", () => {});
        const seenB = [];
        b.coordinator.subscribe("u2", (s) => seenB.push(s));
        await settle();
        // b cannot claim (a holds lease) and must not show u1 counts.
        expect(seenB.filter(Boolean)).toEqual([]);
        expect(parseRemoteSummary(
            { chatUnread: "3", notificationsUnread: 0 })).toBeNull();
        expect(parseRemoteSummary(
            { chatUnread: 1, notificationsUnread: 0, incomingCall: { callId: "c 1" } }))
            .toEqual({ chatUnread: 1, notificationsUnread: 0, incomingCall: null });
    });

    test("starved follower force-claims after 45s without matching summary", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        a.coordinator.subscribe("u1", () => {});
        const seenB = [];
        b.coordinator.subscribe("u2", (s) => seenB.push(s));
        await settle();
        expect(b.coordinator.isLeader()).toBe(false);
        w.advance(45001);
        // Fire only b's check (a is the stale-account leader).
        const due = b.timers.filter((t) => t.ms === 4000);
        b.timers = b.timers.filter((t) => t.ms !== 4000);
        for (const t of due) t.fn();
        await settle();
        expect(b.coordinator.isLeader()).toBe(true);
        expect(seenB.at(-1).chatUnread).toBe(3);
    });

    test("account switch in a follower force-claims immediately", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        a.coordinator.subscribe("u1", () => {});
        b.coordinator.subscribe("u1", () => {});
        await settle();
        expect(b.coordinator.isLeader()).toBe(false);
        const seenB = [];
        b.coordinator.subscribe("u2", (s) => seenB.push(s));
        await settle();
        expect(b.coordinator.isLeader()).toBe(true);
        expect(seenB.at(-1).chatUnread).toBe(3);
    });

    test("no channel/storage: pass-through polls itself (old behaviour)", async () => {
        let fetches = 0;
        const poller = createBadgeSummaryPoller({
            fetchSummary: async () => {
                fetches += 1;
                return { chat_unread: 1, notifications_unread: 0 };
            },
            setTimer: () => 1,
            clearTimer: () => {},
        });
        const coordinator = createBadgeLeaderCoordinator({
            poller, channel: null, storage: null, tabId: "",
        });
        const seen = [];
        coordinator.subscribe("u1", (s) => seen.push(s));
        await settle();
        expect(fetches).toBe(1);
        expect(seen.at(-1).chatUnread).toBe(1);
        expect(coordinator.isLeader()).toBe(true);
    });

    test("last unsubscribe yields leadership to a follower", async () => {
        const w = makeWorld();
        const a = w.makeTab("tab-a");
        const b = w.makeTab("tab-b");
        const offA = a.coordinator.subscribe("u1", () => {});
        b.coordinator.subscribe("u1", () => {});
        await settle();
        offA();
        await settle();
        expect(b.coordinator.isLeader()).toBe(true);
    });
});
