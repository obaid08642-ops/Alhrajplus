/**
 * Social-session persistence (Google/X/Snap): the fragment access
 * token parked in page memory must not shadow the HttpOnly cookie
 * after rotation, and a concurrent-rotation 409 must retry on the
 * successor cookie instead of ending the session at ~1h.
 */
import api, { tokenStore, plantSessionCookies } from "../lib/api";

describe("session persistence via fake adapter", () => {
    let calls;
    let authAtCall;
    let handler;
    const originalAdapter = api.defaults.adapter;

    beforeEach(() => {
        calls = [];
        authAtCall = [];
        api.defaults.adapter = async (config) => {
            calls.push(config);
            // Snapshot now: the 401 handler deletes Authorization
            // from the original config before replaying it, so
            // reading calls[0] afterwards sees the replay's headers.
            authAtCall.push(authOf(config));
            return handler(config, calls.length);
        };
    });
    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        tokenStore.clear();
        localStorage.clear();
    });

    const fail = (config, status, data = {}) => {
        const e = new Error(`HTTP ${status}`);
        e.config = config;
        e.request = {};
        e.response = { status, headers: {}, data, config };
        throw e;
    };
    const ok = (config, data = { ok: true }) => ({
        data, status: 200, statusText: "OK", headers: {}, config,
    });
    const authOf = (config) => {
        const h = config.headers || {};
        return typeof h.get === "function"
            ? h.get("Authorization") : h.Authorization;
    };

    test("cookie-mode refresh drops stale fragment Bearer; replay is cookie-only", async () => {
        tokenStore.save({ access_token: "stale-fragment-token" });
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) {
                return ok(config, { token_type: "cookie" });
            }
            // Server: live Bearer wins over cookie, expired Bearer
            // 401s. First call carries the stale token; the replay
            // must carry none (cookie authenticates).
            if (authOf(config)) return fail(config, 401);
            return ok(config, { id: "user-1" });
        };
        const { data } = await api.get("/auth/me");
        expect(data.id).toBe("user-1");
        expect(calls.map((c) => c.url))
            .toEqual(["/auth/me", "/auth/refresh", "/auth/me"]);
        expect(authAtCall[0]).toContain("stale-fragment-token");
        expect(authAtCall[2]).toBeFalsy();
        expect(tokenStore.getAccess()).toBe("");
    });

    test("409 refresh_concurrent retries on successor cookie", async () => {
        let refreshes = 0;
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) {
                refreshes += 1;
                if (refreshes === 1) {
                    return fail(config, 409, { code: "refresh_concurrent" });
                }
                return ok(config, { token_type: "cookie" });
            }
            if (refreshes < 2) return fail(config, 401);
            return ok(config, { id: "user-1" });
        };
        const { data } = await api.get("/auth/me");
        expect(data.id).toBe("user-1");
        expect(refreshes).toBe(2);
    });

    test("plantSessionCookies exchanges fragment refresh; 409 confirms cookie", async () => {
        const bodies = [];
        handler = (config) => {
            bodies.push(config.data);
            if (bodies.length === 1) {
                return fail(config, 409, { code: "refresh_concurrent" });
            }
            return ok(config, { token_type: "cookie" });
        };
        await expect(plantSessionCookies("fragment-refresh"))
            .resolves.toBe(true);
        expect(calls).toHaveLength(2);
        expect(JSON.parse(bodies[0]).refresh_token)
            .toBe("fragment-refresh");
        expect(JSON.parse(bodies[1])).toEqual({});
    });
});
