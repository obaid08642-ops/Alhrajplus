jest.mock("@/lib/api", () => ({ __esModule: true, default: { post: jest.fn() } }));

import api from "@/lib/api";
import { flushAnalyticsQueue, getAnalyticsConsent, getAnalyticsIds, setAnalyticsConsent, trackEvent, trackSessionHeartbeat } from "./analytics";

function lastPayload() {
    flushAnalyticsQueue();
    const calls = api.post.mock.calls;
    const events = calls[calls.length - 1][1].events;
    return events[events.length - 1];
}

function setViewport(width, height) {
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
}

describe("analytics malformed inputs", () => {
    beforeEach(() => {
        api.post.mockReset();
        api.post.mockResolvedValue({});
        window.localStorage.clear();
        setAnalyticsConsent(true);
        setViewport(390, 844);
        window.history.pushState({}, "", "/listings");
    });

    test("healthy event payload is unchanged in shape and values", () => {
        trackEvent("listing_view", { category: "cars", listing_id: "42", country_code: "EG", duration_ms: 1200 });
        expect(api.post).not.toHaveBeenCalled(); // queued, not per-event
        flushAnalyticsQueue();
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(api.post.mock.calls[0][0]).toBe("/analytics/events");
        const payload = lastPayload();
        expect(payload.event).toBe("listing_view");
        expect(payload.category).toBe("cars");
        expect(payload.listing_id).toBe("42");
        expect(payload.country_code).toBe("EG");
        expect(payload.duration_ms).toBe(1200);
        expect(payload.path).toBe("/listings");
        expect(payload.device_type).toBe("mobile");
        expect(payload.screen_width).toBe(390);
        expect(payload.screen_height).toBe(844);
        expect(payload.visitor_id).toMatch(/^v_/);
        expect(payload.session_id).toMatch(/^s_/);
    });

    test("null or non-record details and malformed events never throw or send junk", () => {
        expect(() => trackEvent("page_view", null)).not.toThrow();
        expect(lastPayload().event).toBe("page_view");
        expect(() => trackEvent("page_view", "cars")).not.toThrow();
        expect(lastPayload().category).toBeUndefined();
        trackEvent({ name: "x" }, {});
        trackEvent("   ", {});
        trackEvent(42, {});
        flushAnalyticsQueue();
        // Two valid events total (first already flushed by
        // lastPayload above), each flush one batched POST.
        expect(api.post).toHaveBeenCalledTimes(2);
        expect(api.post.mock.calls[1][1].events).toHaveLength(1);
        trackEvent("  listing_view  ", {});
        expect(lastPayload().event).toBe("listing_view");
    });

    test("object fields and invalid durations never reach the payload", () => {
        trackEvent("x", { category: { a: 1 }, listing_id: { b: 2 }, country_code: ["EG"], source: { c: 3 }, campaign: 42 });
        const payload = lastPayload();
        expect(payload.category).toBeUndefined();
        expect(payload.listing_id).toBeUndefined();
        expect(payload.country_code).toBeUndefined();
        expect(payload.campaign).toBeUndefined();
        trackEvent("x", { listing_id: 42, category: " cars " });
        expect(lastPayload().listing_id).toBe(42);
        expect(lastPayload().category).toBe("cars");
        for (const duration_ms of [-5000, NaN, Infinity, "abc", {}, true]) {
            trackEvent("x", { duration_ms });
            expect(typeof lastPayload().duration_ms).toBe("number");
            expect(lastPayload().duration_ms).toBeGreaterThanOrEqual(0);
            expect(Number.isFinite(lastPayload().duration_ms)).toBe(true);
        }
        trackEvent("x", { duration_ms: 0 });
        expect(lastPayload().duration_ms).toBe(0);
    });

    test("malformed viewport dimensions are zeroed, not NaN or negative", () => {
        setViewport("abc", -50);
        trackEvent("x", {});
        expect(lastPayload().screen_width).toBe(0);
        expect(lastPayload().screen_height).toBe(0);
        expect(lastPayload().device_type).toBe("mobile");
        setViewport(1440, 900);
        trackEvent("x", {});
        expect(lastPayload().device_type).toBe("desktop");
        expect(lastPayload().screen_width).toBe(1440);
    });

    test("corrupt stored ids and session start are regenerated", () => {
        window.localStorage.setItem("hp_visitor_id", "   ");
        window.localStorage.setItem("hp_session_id", "null");
        window.localStorage.setItem("hp_session_started_at", "-999999999999");
        const ids = getAnalyticsIds();
        expect(ids.visitor_id).toMatch(/^v_/);
        expect(ids.session_id).toMatch(/^s_/);
        trackEvent("x", {});
        expect(lastPayload().duration_ms).toBeGreaterThanOrEqual(0);
        expect(lastPayload().duration_ms).toBeLessThan(60000);
        window.localStorage.setItem("hp_visitor_id", "v_keepme");
        expect(getAnalyticsIds().visitor_id).toBe("v_keepme");
    });

    test("blank utm params fall through and padded values are trimmed", () => {
        window.history.pushState({}, "", "/listings?utm_source=%20%20%20&ref=partner&utm_campaign=%20spring%20");
        trackEvent("x", {});
        expect(lastPayload().source).toBe("partner");
        expect(lastPayload().campaign).toBe("spring");
    });

    test("no consent: no event, no minted ids (S25 U-068)", () => {
        window.localStorage.clear();
        expect(getAnalyticsConsent()).toBeNull();
        trackEvent("page_view", {});
        trackSessionHeartbeat();
        expect(api.post).not.toHaveBeenCalled();
        expect(getAnalyticsIds()).toEqual(
            { visitor_id: undefined, session_id: undefined });
        expect(window.localStorage.getItem("hp_visitor_id")).toBeNull();
        expect(window.localStorage.getItem("hp_session_id")).toBeNull();
    });

    test("denied consent stays off; withdrawing deletes minted ids", () => {
        trackEvent("page_view", {});
        flushAnalyticsQueue();
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(window.localStorage.getItem("hp_visitor_id")).toMatch(/^v_/);
        setAnalyticsConsent(false);
        expect(getAnalyticsConsent()).toBe("denied");
        expect(window.localStorage.getItem("hp_visitor_id")).toBeNull();
        expect(window.localStorage.getItem("hp_session_id")).toBeNull();
        trackEvent("page_view", {});
        expect(api.post).toHaveBeenCalledTimes(1);
    });

    test("a failing transport never surfaces to the caller", () => {
        api.post.mockImplementation(() => undefined);
        expect(() => trackEvent("x", {})).not.toThrow();
        api.post.mockImplementation(() => { throw new Error("sync boom"); });
        expect(() => trackEvent("x", {})).not.toThrow();
        api.post.mockRejectedValue(new Error("async boom"));
        expect(() => trackSessionHeartbeat()).not.toThrow();
        expect(lastPayload().event).toBe("session_heartbeat");
    });

    test("events batch: 20 flush immediately, session_end flushes, withdrawal drops queue", () => {
        for (let i = 0; i < 19; i++) trackEvent("page_view", {});
        expect(api.post).not.toHaveBeenCalled();
        trackEvent("page_view", {});
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(api.post.mock.calls[0][1].events).toHaveLength(20);
        trackEvent("session_end", {});
        expect(api.post).toHaveBeenCalledTimes(2);
        trackEvent("page_view", {});
        setAnalyticsConsent(false);
        flushAnalyticsQueue();
        expect(api.post).toHaveBeenCalledTimes(2);
    });
});
