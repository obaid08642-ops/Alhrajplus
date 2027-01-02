// Public-read dedupe/TTL cache (2027-01-02 request amplification).
// Module is a byte-identical copy on web + mobile.
import {
    createPublicReadCache, isPublicReadGet, publicReadKey,
} from "./publicReadCache";

describe("publicRead allowlist", () => {
    test("public rails in, private/personalized out", () => {
        for (const u of ["/listings", "/listings/trending",
            "/listings/stories", "/discovery/listings",
            "/deals/today", "/auctions/active", "/search/trending",
            "/listings/abc123/similar", "/listings/abc123/neighbors",
            "/sellers/u1/trust", "/sellers/u1/ratings"]) {
            expect(isPublicReadGet(u, {})).toBe(true);
        }
        for (const u of ["/auth/me", "/users/me", "/listings/me/mine",
            "/listings/recent", "/listings/recommended",
            "/listings/abc123", "/chat/conversations",
            "/notifications", "/favorites", "/search/history",
            "/admin/users", "/listings/map/nearby"]) {
            expect(isPublicReadGet(u, {})).toBe(false);
        }
        expect(isPublicReadGet("/listings",
            { headers: { Authorization: "Bearer x" } })).toBe(false);
        expect(isPublicReadGet("/listings",
            { params: { lat: 1, lng: 2 } })).toBe(false);
        expect(isPublicReadGet("/listings",
            { publicCache: false })).toBe(false);
    });

    test("key separates country, lang, params and session", () => {
        const base = publicReadKey("/listings",
            { params: { limit: 20, page: 1 } }, "SA", "ar", 0);
        expect(publicReadKey("/listings",
            { params: { page: 1, limit: 20 } }, "SA", "ar", 0)).toBe(base);
        expect(publicReadKey("/listings",
            { params: { limit: 20, page: 1 } }, "EG", "ar", 0)).not.toBe(base);
        expect(publicReadKey("/listings",
            { params: { limit: 20, page: 1 } }, "SA", "en", 0)).not.toBe(base);
        expect(publicReadKey("/listings",
            { params: { limit: 20, page: 2 } }, "SA", "ar", 0)).not.toBe(base);
        expect(publicReadKey("/listings",
            { params: { limit: 20, page: 1 } }, "SA", "ar", 1)).not.toBe(base);
    });
});

describe("publicRead cache behaviour", () => {
    test("in-flight dedupe + 30s TTL + clone isolation + clear", async () => {
        let now = 1_000_000;
        let calls = 0;
        const cache = createPublicReadCache({
            now: () => now,
            fetchFresh: async (url, cfg) => {
                calls += 1;
                expect(cfg.retry).toBe(false);
                return { data: { items: [{ id: `v${calls}` }] }, status: 200 };
            },
        });
        const [a, b] = await Promise.all([
            cache.get("/listings/trending", { params: { limit: 10 } }, "SA", "ar", 0),
            cache.get("/listings/trending", { params: { limit: 10 } }, "SA", "ar", 0),
        ]);
        expect(calls).toBe(1);
        a.data.items.push({ id: "mutated" });
        const c = await cache.get("/listings/trending",
            { params: { limit: 10 } }, "SA", "ar", 0);
        expect(calls).toBe(1);
        expect(c.data.items).toHaveLength(1);
        expect(b.data.items).toHaveLength(1);
        now += 31 * 1000;
        const d = await cache.get("/listings/trending",
            { params: { limit: 10 } }, "SA", "ar", 0);
        expect(calls).toBe(2);
        expect(d.data.items[0].id).toBe("v2");
        cache.clear();
        await cache.get("/listings/trending",
            { params: { limit: 10 } }, "SA", "ar", 0);
        expect(calls).toBe(3);
    });

    test("429 serves stale and honours Retry-After cooldown", async () => {
        let now = 5_000_000;
        let calls = 0;
        const cache = createPublicReadCache({
            now: () => now,
            fetchFresh: async () => {
                calls += 1;
                if (calls === 1) return { data: { ok: 1 }, status: 200 };
                const e = new Error("throttled");
                e.response = { status: 429, headers: { "retry-after": "120" } };
                throw e;
            },
        });
        await cache.get("/deals/today", { params: { limit: 1 } }, "EG", "ar", 0);
        now += 31 * 1000;
        const stale = await cache.get("/deals/today",
            { params: { limit: 1 } }, "EG", "ar", 0);
        expect(stale.data).toEqual({ ok: 1 });
        expect(calls).toBe(2);
        now += 60 * 1000; // inside Retry-After: no new request
        const cooled = await cache.get("/deals/today",
            { params: { limit: 1 } }, "EG", "ar", 0);
        expect(cooled.data).toEqual({ ok: 1 });
        expect(calls).toBe(2);
    });

    test("force refresh bypasses TTL; caller abort does not kill flight", async () => {
        let calls = 0;
        const cache = createPublicReadCache({
            fetchFresh: async () => ({ data: { n: ++calls }, status: 200 }),
        });
        await cache.get("/auctions/active", { params: { limit: 1 } }, "SA", "ar", 0);
        const refreshed = await cache.get("/auctions/active",
            { params: { limit: 1 }, publicCache: "refresh" }, "SA", "ar", 0);
        expect(refreshed.data.n).toBe(2);
        const ctrl = new AbortController();
        ctrl.abort();
        await expect(cache.get("/search/trending",
            { params: { limit: 8 }, signal: ctrl.signal }, "SA", "ar", 0),
        ).rejects.toMatchObject({ code: "ERR_CANCELED" });
    });
});
