import { createBadgeSummaryPoller, parseBadgeSummary } from "./badgeSummary";

// Batch-realtime: one shared poller replaces the bottom-bar full
// list poll (15s) + bell list/unread-count poll (60s). These tests
// pin coalescing, hidden pause, ringing acceleration, error
// backoff bounds and account-switch isolation with fake timers
// injected through the poller core (no network, no real clocks).

function harness({ hidden = false } = {}) {
    const timers = [];
    let fetches = 0;
    let failNext = 0;
    let payload = { chat_unread: 3, notifications_unread: 2, incoming_call: null };
    const state = { hidden };
    let clock = 1000000;
    const poller = createBadgeSummaryPoller({
        fetchSummary: async () => {
            fetches += 1;
            if (failNext > 0) { failNext -= 1; throw new Error("down"); }
            return payload;
        },
        baseIntervalMs: 15000,
        ringingIntervalMs: 3000,
        isHidden: () => state.hidden,
        setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimer: () => {},
        now: () => clock,
    });
    const fireNext = async () => {
        const t = timers.shift();
        if (!t) return null;
        await t.fn();
        // Let the async tick/refresh chain settle.
        await Promise.resolve();
        await Promise.resolve();
        return t.ms;
    };
    return {
        poller, timers, fireNext, state,
        fetches: () => fetches,
        fail: (n) => { failNext = n; },
        setPayload: (p) => { payload = p; },
        advance: (ms) => { clock += ms; },
    };
}

const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

describe("badge summary poller", () => {
    test("parse: strict counts, malformed payloads rejected", () => {
        expect(parseBadgeSummary({ chat_unread: 3, notifications_unread: 2 }))
            .toEqual({ chatUnread: 3, notificationsUnread: 2, incomingCall: null });
        expect(parseBadgeSummary({ chat_unread: "3", notifications_unread: 2 })).toBeNull();
        expect(parseBadgeSummary({ chat_unread: -1, notifications_unread: 2 })).toBeNull();
        expect(parseBadgeSummary(null)).toBeNull();
        const ringing = parseBadgeSummary({
            chat_unread: 0, notifications_unread: 0,
            incoming_call: { call_id: "c1", conversation_id: "cv1", caller_id: "u2", kind: "video", created_at: 123 },
        });
        expect(ringing.incomingCall.callId).toBe("c1");
        const badCall = parseBadgeSummary({
            chat_unread: 0, notifications_unread: 0,
            incoming_call: { call_id: "c 1", conversation_id: "cv1", caller_id: "u2", kind: "video", created_at: 123 },
        });
        expect(badCall.incomingCall).toBeNull();
    });

    test("two subscribers share one fetch per interval", async () => {
        const h = harness();
        const seenA = [];
        const seenB = [];
        h.poller.subscribe("u1", (s) => seenA.push(s));
        h.poller.subscribe("u1", (s) => seenB.push(s));
        await settle();
        expect(h.fetches()).toBe(1);
        expect(seenA.at(-1)).toEqual({ chatUnread: 3, notificationsUnread: 2, incomingCall: null });
        expect(seenB.at(-1)).toEqual(seenA.at(-1));
        expect(h.timers.at(-1).ms).toBe(15000);
        await h.fireNext();
        expect(h.fetches()).toBe(2);
    });

    test("refresh burst coalesces to at most one follow-up", async () => {
        const h = harness();
        h.poller.subscribe("u1", () => {});
        await settle();
        expect(h.fetches()).toBe(1);
        h.poller.refresh();
        h.poller.refresh();
        h.poller.refresh();
        await settle();
        // First refresh fetched; the burst queued exactly one more.
        expect(h.fetches()).toBeLessThanOrEqual(3);
    });

    test("poke spam inside 10s of a fresh summary mints no request", async () => {
        const h = harness();
        h.poller.subscribe("u1", () => {});
        await settle();
        expect(h.fetches()).toBe(1);
        // visibilitychange + focus + alt-tab churn right after a fetch
        h.poller.poke(); h.poller.poke(); h.poller.poke();
        await settle();
        expect(h.fetches()).toBe(1);
        h.advance(10001);
        h.poller.poke();
        await settle();
        expect(h.fetches()).toBe(2);
    });

    test("hidden tabs issue zero requests; poke on return refreshes now", async () => {
        const h = harness({ hidden: true });
        h.poller.subscribe("u1", () => {});
        await settle();
        expect(h.fetches()).toBe(0);
        await h.fireNext();
        expect(h.fetches()).toBe(0);
        h.state.hidden = false;
        h.poller.poke();
        await settle();
        expect(h.fetches()).toBe(1);
    });

    test("ringing incoming call accelerates to 3s, then back to base", async () => {
        const h = harness();
        h.setPayload({
            chat_unread: 0, notifications_unread: 1,
            incoming_call: { call_id: "c1", conversation_id: "cv1", caller_id: "u2", kind: "audio", created_at: 999 },
        });
        h.poller.subscribe("u1", () => {});
        await settle();
        expect(h.timers.at(-1).ms).toBe(3000);
        h.setPayload({ chat_unread: 0, notifications_unread: 1, incoming_call: null });
        await h.fireNext();
        expect(h.timers.at(-1).ms).toBe(15000);
    });

    test("errors back off bounded, first retry at base cadence", async () => {
        const h = harness();
        h.fail(3);
        h.poller.subscribe("u1", () => {});
        await settle();
        expect(h.timers.at(-1).ms).toBe(15000);
        await h.fireNext();
        expect(h.timers.at(-1).ms).toBe(30000);
        await h.fireNext();
        expect(h.timers.at(-1).ms).toBe(60000);
        await h.fireNext();
        expect(h.timers.at(-1).ms).toBe(15000);
    });

    test("account switch drops previous counts before new fetch lands", async () => {
        const h = harness();
        const seen = [];
        h.poller.subscribe("u1", (s) => seen.push(s));
        await settle();
        expect(seen.at(-1).chatUnread).toBe(3);
        h.setPayload({ chat_unread: 7, notifications_unread: 0, incoming_call: null });
        const seen2 = [];
        h.poller.subscribe("u2", (s) => seen2.push(s));
        // Reset (null) is emitted synchronously on switch.
        expect(seen.at(-1)).toBeNull();
        await settle();
        expect(seen2.at(-1).chatUnread).toBe(7);
    });

    test("last unsubscribe stops polling", async () => {
        const h = harness();
        const off = h.poller.subscribe("u1", () => {});
        await settle();
        expect(h.fetches()).toBe(1);
        off();
        await h.fireNext();
        expect(h.fetches()).toBe(1);
    });
});
