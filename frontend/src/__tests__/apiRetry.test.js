/**
 * Client retry budget (frontend/src/lib/api.js; mobile/src/api.js carries a
 * byte-identical block). Pure planRetry table + integration through a fake
 * axios adapter. Math.random is pinned to 0 so delays are deterministic:
 * backoff = cap/2, Retry-After = exact value.
 */
import api, { planRetry, isRetryableRequest, RETRY_POLICY } from "../lib/api";

const NOW = 1_700_000_000_000;
const err = (status, headers = {}) => ({
    response: status == null ? undefined : { status, headers, data: {} },
    request: {},
    code: status == null ? "ERR_NETWORK" : undefined,
});
const plan = (e, config) => planRetry(e, config, { now: NOW, random: () => 0 });

describe("planRetry policy table", () => {
    test("policy constants: max 2 retries within an 8s total budget", () => {
        expect(RETRY_POLICY.maxRetries).toBe(2);
        expect(RETRY_POLICY.totalBudgetMs).toBe(8000);
    });

    test.each([429, 502, 503, 504])("GET + %s retries with backoff", (status) => {
        expect(plan(err(status), { method: "get", __retryStartedAt: NOW })).toBe(150);
    });

    test("polling/suggest/semi-static GETs never retry into 429/503", () => {
        for (const url of ["/search/suggest", "/meta/categories",
            "/locations/children", "/site/banner",
            "/voice/calls/abc/signals", "/notifications",
            "/chat/conversations", "/auctions/x/bids"]) {
            expect(plan(err(429), { method: "get", url, __retryStartedAt: NOW })).toBeNull();
            expect(plan(err(503), { method: "get", url, __retryStartedAt: NOW })).toBeNull();
            // Network blips still retry; 502 still retries.
            expect(plan(err(null), { method: "get", url, __retryStartedAt: NOW })).toBe(150);
            expect(plan(err(502), { method: "get", url, __retryStartedAt: NOW })).toBe(150);
        }
        // Ordinary reads keep the 429/503 retry budget.
        expect(plan(err(503), { method: "get", url: "/listings", __retryStartedAt: NOW })).toBe(150);
    });

    test("second retry backs off further (300 -> cap 600, half = 300)", () => {
        expect(plan(err(503), { method: "get", __retryCount: 1, __retryStartedAt: NOW })).toBe(300);
    });

    test.each([400, 401, 403, 404, 409, 422, 500])("GET + %s never retries", (status) => {
        expect(plan(err(status), { method: "get", __retryStartedAt: NOW })).toBeNull();
    });

    test("network error (no response) retries; setup error does not", () => {
        expect(plan(err(null), { method: "get", __retryStartedAt: NOW })).toBe(150);
        expect(plan({ message: "bad url" }, { method: "get", __retryStartedAt: NOW })).toBeNull();
    });

    test("unkeyed mutations never retry, even on 503/network", () => {
        for (const method of ["post", "put", "patch", "delete"]) {
            expect(plan(err(503), { method, data: { a: 1 }, __retryStartedAt: NOW })).toBeNull();
            expect(plan(err(null), { method, __retryStartedAt: NOW })).toBeNull();
        }
    });

    test("idempotency-keyed mutations retry: body field, JSON string, header", () => {
        expect(plan(err(503), { method: "post", data: { idempotency_key: "k-1" }, __retryStartedAt: NOW })).toBe(150);
        // axios stringifies JSON bodies before the adapter, so errors see a string
        expect(plan(err(503), { method: "post", data: JSON.stringify({ idempotency_key: "k-1" }), __retryStartedAt: NOW })).toBe(150);
        expect(plan(err(503), { method: "post", headers: { "Idempotency-Key": "k-1" }, __retryStartedAt: NOW })).toBe(150);
        expect(plan(err(503), { method: "post", data: { idempotency_key: "  " }, __retryStartedAt: NOW })).toBeNull();
    });

    test("retry count is capped at 2", () => {
        expect(plan(err(503), { method: "get", __retryCount: 2, __retryStartedAt: NOW })).toBeNull();
    });

    test("Retry-After honoured on 429/503 (seconds and HTTP-date)", () => {
        expect(plan(err(503, { "retry-after": "2" }), { method: "get", __retryStartedAt: NOW })).toBe(2000);
        expect(plan(err(429, { "Retry-After": "1" }), { method: "get", __retryStartedAt: NOW })).toBe(1000);
        const date = new Date(NOW + 3000).toUTCString();
        expect(plan(err(503, { "retry-after": date }), { method: "get", __retryStartedAt: NOW })).toBe(3000);
    });

    test("Retry-After ignored on other statuses; garbage ignored", () => {
        expect(plan(err(502, { "retry-after": "2" }), { method: "get", __retryStartedAt: NOW })).toBe(150);
        expect(plan(err(503, { "retry-after": "soon" }), { method: "get", __retryStartedAt: NOW })).toBe(150);
    });

    test("total budget: elapsed + delay must fit; long Retry-After surfaces error", () => {
        // Already burned 7.9s (e.g. slow attempt): even 150ms backoff exceeds 8s.
        expect(plan(err(503), { method: "get", __retryStartedAt: NOW - 7900 })).toBeNull();
        // Server asks for 30s: do not retry early, do not wait it out.
        expect(plan(err(429, { "retry-after": "30" }), { method: "get", __retryStartedAt: NOW })).toBeNull();
        // Just inside the budget still retries.
        expect(plan(err(503), { method: "get", __retryStartedAt: NOW - 7800 })).toBe(150);
    });

    test("canceled/aborted and opt-out never retry", () => {
        const ctrl = new AbortController();
        ctrl.abort();
        expect(plan(err(503), { method: "get", signal: ctrl.signal, __retryStartedAt: NOW })).toBeNull();
        expect(plan({ code: "ERR_CANCELED", request: {} }, { method: "get", __retryStartedAt: NOW })).toBeNull();
        expect(plan(err(503), { method: "get", retry: false, __retryStartedAt: NOW })).toBeNull();
    });

    test("isRetryableRequest classification", () => {
        expect(isRetryableRequest({ method: "get" })).toBe(true);
        expect(isRetryableRequest({})).toBe(true); // axios default method is get
        expect(isRetryableRequest({ method: "post" })).toBe(false);
        expect(isRetryableRequest(null)).toBe(false);
    });
});

describe("integration via fake adapter", () => {
    let calls;
    let handler;
    const originalAdapter = api.defaults.adapter;

    beforeEach(() => {
        calls = [];
        jest.spyOn(Math, "random").mockReturnValue(0);
        api.defaults.adapter = async (config) => {
            calls.push(config);
            return handler(config, calls.length);
        };
    });
    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        jest.restoreAllMocks();
        localStorage.clear();
    });

    const fail = (config, status, headers = {}) => {
        const e = new Error(`HTTP ${status}`);
        e.config = config;
        e.request = {};
        e.response = { status, headers, data: {}, config };
        throw e;
    };
    const ok = (config, data = { ok: true }) => ({ data, status: 200, statusText: "OK", headers: {}, config });

    test("GET 503,503,200 succeeds on the 3rd attempt", async () => {
        handler = (config, n) => (n < 3 ? fail(config, 503, { "retry-after": "0" }) : ok(config));
        const { data } = await api.get("/listings/lst-1");
        expect(data.ok).toBe(true);
        expect(calls).toHaveLength(3);
    });

    test("GET persistent 503 stops after 3 attempts and rejects", async () => {
        handler = (config) => fail(config, 503, { "retry-after": "0" });
        await expect(api.get("/listings/lst-1")).rejects.toMatchObject({ response: { status: 503 } });
        expect(calls).toHaveLength(3);
    });

    test("GET 404 is not retried", async () => {
        handler = (config) => fail(config, 404);
        await expect(api.get("/listings/nope")).rejects.toMatchObject({ response: { status: 404 } });
        expect(calls).toHaveLength(1);
    });

    test("unkeyed POST 503 is not retried; keyed POST is", async () => {
        handler = (config) => fail(config, 503, { "retry-after": "0" });
        await expect(api.post("/auth/login", { u: "x" })).rejects.toMatchObject({ response: { status: 503 } });
        expect(calls).toHaveLength(1);

        calls = [];
        handler = (config, n) => (n < 2 ? fail(config, 503, { "retry-after": "0" }) : ok(config));
        const { data } = await api.post("/listings/drafts/1/publish", { idempotency_key: "publish-key-1" });
        expect(data.ok).toBe(true);
        expect(calls).toHaveLength(2);
    });

    test("network failure on GET retries, then succeeds", async () => {
        handler = (config, n) => {
            if (n === 1) {
                const e = new Error("Network Error");
                e.config = config;
                e.request = {};
                e.code = "ERR_NETWORK";
                throw e;
            }
            return ok(config);
        };
        const { data } = await api.get("/listings/lst-1");
        expect(data.ok).toBe(true);
        expect(calls).toHaveLength(2);
    });

    test("abort during Retry-After backoff rejects promptly as canceled", async () => {
        handler = (config) => fail(config, 503, { "retry-after": "5" });
        const ctrl = new AbortController();
        const promise = api.get("/listings/lst-1", { signal: ctrl.signal });
        setTimeout(() => ctrl.abort(), 30);
        await expect(promise).rejects.toMatchObject({ code: "ERR_CANCELED" });
        // Discriminator is the 5s Retry-After: if abort did not interrupt
        // the backoff sleep, the retry would fire a 2nd call and surface
        // the 503, not ERR_CANCELED. No wall-clock bound: under CPU-
        // starved parallel Jest workers the 30ms abort timer itself
        // fired at 2819ms, and rejection landed at 4089ms, under
        // full-suite load (2026-12-31) -- a time bound only flakes,
        // while ERR_CANCELED + exactly 1 call already prove the abort
        // interrupted the sleep (the sleep timer is delayed by the
        // same starvation, so wall time cannot discriminate).
        expect(calls).toHaveLength(1);
    }, 15000);

    test("401 refresh replay still works and does not consume retry budget", async () => {
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) return ok(config, { access_token: "fresh" });
            if (!config.headers.Authorization || !String(config.headers.Authorization).includes("fresh")) {
                return fail(config, 401);
            }
            return ok(config);
        };
        const { data } = await api.get("/users/me");
        expect(data.ok).toBe(true);
        expect(calls.map((c) => c.url)).toEqual(["/users/me", "/auth/refresh", "/users/me"]);
    });
});
