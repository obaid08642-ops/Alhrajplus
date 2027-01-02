/**
 * Cookie-session login completion (2026-12-31 auth audit).
 *
 * Social login lands on /auth/callback with fragment tokens; the page
 * saves the access token in memory, then exchanges the refresh token
 * through the same-origin proxy so the server plants HttpOnly cookies.
 * That exchange ROTATES the session (old session row revoked) and the
 * web response carries no body tokens (token_type "cookie"). The stale
 * memory bearer must be dropped, or the request interceptor keeps
 * re-attaching it, the server prefers Authorization over the cookie,
 * /auth/me 401s, and the user looks logged out until a reload.
 * Same for email-OTP verify / Telegram completion cookie sessions.
 */
import api, { tokenStore, refreshSession } from "../lib/api";

describe("cookie-session responses clear the stale memory bearer", () => {
    let calls;
    let handler;
    const originalAdapter = api.defaults.adapter;

    beforeEach(() => {
        calls = [];
        tokenStore.clear();
        // Unknown-session starting point: clear() now also writes
        // the proven-guest hint, which would (correctly, in prod)
        // suppress the refresh these tests exercise.
        localStorage.clear();
        api.defaults.adapter = async (config) => {
            calls.push(config);
            return handler(config, calls.length);
        };
    });
    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        tokenStore.clear();
        localStorage.clear();
    });

    const ok = (config, data = { ok: true }) => ({
        data, status: 200, statusText: "OK", headers: {}, config,
    });
    const fail = (config, status) => {
        const e = new Error(`HTTP ${status}`);
        e.config = config;
        e.request = {};
        e.response = { status, headers: {}, data: {}, config };
        throw e;
    };

    test("refresh exchange (social callback) drops the fragment access token", async () => {
        tokenStore.save({ access_token: "fragment-access" });
        expect(tokenStore.getAccess()).toBe("fragment-access");
        handler = (config) => ok(config, { token_type: "cookie", expires_in: 3600 });
        await api.post("/auth/refresh", { refresh_token: "fragment-refresh" });
        expect(tokenStore.getAccess()).toBe("");
    });

    test("email-OTP verify and Telegram status cookie sessions clear it too", async () => {
        handler = (config) => ok(config, {
            user: { id: "u1" }, token_type: "cookie", expires_in: 3600,
        });
        tokenStore.save({ access_token: "previous-account-access" });
        await api.post("/auth/otp/verify", { channel: "email" });
        expect(tokenStore.getAccess()).toBe("");

        tokenStore.save({ access_token: "previous-account-access" });
        await api.post("/auth/telegram/status", { nonce: "n" });
        expect(tokenStore.getAccess()).toBe("");
    });

    test("non-session auth responses never clear a live bearer", async () => {
        tokenStore.save({ access_token: "live-access" });
        handler = (config) => ok(config, { ok: true, nonce: "abc", status: "pending" });
        await api.post("/auth/telegram/start", { country: "SA" });
        await api.post("/auth/telegram/status", { nonce: "abc" });
        await api.post("/auth/otp/request", { channel: "email" });
        expect(tokenStore.getAccess()).toBe("live-access");
    });

    test("401 -> cookie refresh -> replay carries no stale Authorization", async () => {
        tokenStore.save({ access_token: "rotated-away-access" });
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) {
                return ok(config, { token_type: "cookie", expires_in: 3600 });
            }
            // Cookie-authenticated replay: succeeds only with no
            // (stale) Authorization header attached.
            if (config.headers.Authorization) return fail(config, 401);
            return ok(config, { id: "u1" });
        };
        const { data } = await api.get("/auth/me");
        expect(data.id).toBe("u1");
        expect(calls.map((c) => c.url)).toEqual([
            "/auth/me", "/auth/refresh", "/auth/me",
        ]);
        expect(tokenStore.getAccess()).toBe("");
    });

    test("body-token auth responses still capture the fresh access token", async () => {
        tokenStore.save({ access_token: "old-access" });
        handler = (config) => ok(config, {
            access_token: "fresh-access", token_type: "Bearer",
        });
        await api.post("/auth/refresh", {});
        expect(tokenStore.getAccess()).toBe("fresh-access");
    });
    // Session persistence (owner: Google success, then guest, dead
    // inside the hour). Refresh rotates, so parallel spenders and a
    // duplicated cookie jar must heal, not log the user out.
    const failCode = (config, status, code, headers = {}) => {
        const e = new Error(`HTTP ${status}`);
        e.config = config;
        e.request = {};
        e.response = { status, headers, data: { code }, config };
        throw e;
    };

    test("409 refresh_concurrent retries once and replays the request", async () => {
        let refreshes = 0;
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) {
                refreshes += 1;
                if (refreshes === 1) {
                    return failCode(config, 409, "refresh_concurrent");
                }
                return ok(config, { token_type: "cookie", expires_in: 3600 });
            }
            if (refreshes < 2) return fail(config, 401);
            return ok(config, { id: "u1" });
        };
        const { data } = await api.get("/auth/me");
        expect(data.id).toBe("u1");
        expect(refreshes).toBe(2);
    });

    test("400 cookie-heal retries once against the healed jar", async () => {
        let refreshes = 0;
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) {
                refreshes += 1;
                if (refreshes === 1) {
                    return failCode(config, 400, "refresh_token_required",
                        { "x-shaary-cookie-heal": "1" });
                }
                return ok(config, { token_type: "cookie", expires_in: 3600 });
            }
            if (refreshes < 2) return fail(config, 401);
            return ok(config, { id: "u1" });
        };
        const { data } = await api.get("/auth/me");
        expect(data.id).toBe("u1");
        expect(refreshes).toBe(2);
    });

    test("socket refreshSession joins the interceptor flight (one POST)", async () => {
        let refreshes = 0;
        handler = async (config) => {
            if (config.url.includes("/auth/refresh")) {
                refreshes += 1;
                await new Promise((r) => { setTimeout(r, 30); });
                return ok(config, { token_type: "cookie", expires_in: 3600 });
            }
            if (refreshes === 0) return fail(config, 401);
            return ok(config, { id: "u1" });
        };
        const mePromise = api.get("/auth/me");
        const socketPromise = refreshSession(true);
        const [{ data }, socketOk] = await Promise.all([mePromise, socketPromise]);
        expect(data.id).toBe("u1");
        expect(socketOk).toBe(true);
        expect(refreshes).toBe(1);
    });

    test("real auth rejection still ends the session (no retry loop)", async () => {
        let refreshes = 0;
        handler = (config) => {
            if (config.url.includes("/auth/refresh")) {
                refreshes += 1;
                return failCode(config, 401, "invalid_refresh_token");
            }
            return fail(config, 401);
        };
        await expect(api.get("/auth/me")).rejects.toThrow();
        expect(refreshes).toBe(1);
    });

});
