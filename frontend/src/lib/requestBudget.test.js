// Request-budget fixes (2027-01-01): semi-static cache, suggest
// prefix cache/abort/cooldown, coalesced search logging. These
// modules are byte-identical copies on web + mobile.
import {
    createSemiStaticCache, isSemiStaticGet, semiStaticKey, semiStaticPath,
} from "./semiStaticCache";
import { fetchSuggestions, clearSuggestionCache } from "./searchSuggest";
import { queueSearchLog, flushSearchLog } from "./searchLog";

function memoryStorage() {
    const map = new Map();
    return {
        map,
        get: (k) => map.get(k) ?? null,
        set: (k, v) => { map.set(k, v); },
        remove: (k) => { map.delete(k); },
        keys: () => [...map.keys()],
    };
}

describe("semiStatic allowlist", () => {
    test("meta/locations/banner in, private/auth/admin out", () => {
        for (const u of ["/meta/categories", "/meta/countries", "/meta/theme",
            "/meta/catalog/cars", "/locations/children", "/locations/get/abc",
            "/locations/path/abc", "/site/banner",
            "https://api.shaary.net/api/meta/categories?lang=ar"]) {
            expect(isSemiStaticGet(u, {})).toBe(true);
        }
        for (const u of ["/auth/me", "/users/me", "/admin/controls/banner",
            "/locations/admin/nodes", "/locations/detect-country",
            "/locations/locate", "/listings", "/chat/conversations",
            "/meta/unknown-thing"]) {
            expect(isSemiStaticGet(u, {})).toBe(false);
        }
        expect(isSemiStaticGet("/meta/categories",
            { headers: { Authorization: "Bearer x" } })).toBe(false);
        expect(isSemiStaticGet("/meta/categories",
            { semiStatic: false })).toBe(false);
        expect(semiStaticPath("/api/meta/theme")).toBe("/meta/theme");
    });

    test("key separates country, lang, params and view", () => {
        const base = semiStaticKey("/meta/categories",
            { params: { view: "summary" } }, "SA", "ar");
        expect(semiStaticKey("/meta/categories",
            { params: { view: "summary" } }, "EG", "ar")).not.toBe(base);
        expect(semiStaticKey("/meta/categories",
            { params: { view: "summary" } }, "SA", "en")).not.toBe(base);
        expect(semiStaticKey("/meta/categories", {}, "SA", "ar")).not.toBe(base);
        expect(semiStaticKey("/meta/categories?view=summary", {}, "SA", "ar"))
            .toBe(base);
    });
});

describe("semiStatic cache behaviour", () => {
    test("in-flight dedupe + session hit + persisted SWR + country isolation", async () => {
        let now = 1_000_000;
        const storage = memoryStorage();
        let calls = 0;
        const fetchFresh = async (url, cfg) => {
            calls += 1;
            expect(cfg.retry).toBe(false);
            return { data: { items: [{ key: `v${calls}` }] }, status: 200 };
        };
        const cache = createSemiStaticCache({
            storage, fetchFresh, now: () => now,
        });
        const [a, b] = await Promise.all([
            cache.get("/meta/categories", { params: { view: "summary" } }, "SA", "ar"),
            cache.get("/meta/categories", { params: { view: "summary" } }, "SA", "ar"),
        ]);
        expect(calls).toBe(1);
        expect(a.data).toEqual(b.data);
        a.data.items.push({ key: "mutated" }); // clones: no shared state
        const c = await cache.get("/meta/categories",
            { params: { view: "summary" } }, "SA", "ar");
        expect(calls).toBe(1);
        expect(c.data.items).toHaveLength(1);
        // Different country is a different entry (isolation).
        await cache.get("/meta/categories",
            { params: { view: "summary" } }, "EG", "ar");
        expect(calls).toBe(2);

        // New session (fresh memory, same storage): persisted copy
        // serves stale-while-revalidate past the soft TTL.
        now += 20 * 60 * 1000;
        const cache2 = createSemiStaticCache({
            storage, fetchFresh, now: () => now,
        });
        const stale = await cache2.get("/meta/categories",
            { params: { view: "summary" } }, "SA", "ar");
        expect(stale.data.items[0].key).toBe("v1");
        await new Promise((r) => setTimeout(r, 0)); // bg revalidate
        expect(calls).toBe(3);
        const fresh = await cache2.get("/meta/categories",
            { params: { view: "summary" } }, "SA", "ar");
        expect(fresh.data.items[0].key).toBe("v3");
        expect(calls).toBe(3);
    });

    test("429 honours Retry-After cooldown and serves stale", async () => {
        let now = 5_000_000;
        let calls = 0;
        const fetchFresh = async () => {
            calls += 1;
            if (calls === 1) return { data: { ok: 1 }, status: 200 };
            const e = new Error("throttled");
            e.response = { status: 429, headers: { "retry-after": "120" } };
            throw e;
        };
        const cache = createSemiStaticCache({
            storage: memoryStorage(), fetchFresh, now: () => now,
        });
        await cache.get("/site/banner", {}, "SA", "ar");
        now += 10 * 60 * 1000; // past soft (5m), inside hard (60m)
        const stale = await cache.get("/site/banner", {}, "SA", "ar");
        expect(stale.data).toEqual({ ok: 1 });
        await new Promise((r) => setTimeout(r, 0));
        expect(calls).toBe(2); // one failed revalidation
        now += 60 * 1000; // still inside Retry-After: 120
        await cache.get("/site/banner", {}, "SA", "ar");
        await new Promise((r) => setTimeout(r, 0));
        expect(calls).toBe(2); // cooldown: no retry into the limit
    });

    test("force refresh bypasses, clear drops persisted copies", async () => {
        const storage = memoryStorage();
        let calls = 0;
        const cache = createSemiStaticCache({
            storage,
            fetchFresh: async () => ({ data: { n: ++calls }, status: 200 }),
            now: () => 9_000_000,
        });
        await cache.get("/meta/theme", {}, "SA", "ar");
        const refreshed = await cache.get("/meta/theme",
            { semiStatic: "refresh" }, "SA", "ar");
        expect(refreshed.data.n).toBe(2);
        expect(storage.map.size).toBe(1);
        await cache.clear();
        expect(storage.map.size).toBe(0);
    });
});

describe("searchSuggest", () => {
    beforeEach(() => clearSuggestionCache());

    test("min length, prefix cache, retry:false", async () => {
        const api = { get: jest.fn(async () => ({ data: { items: ["iphone"] } })) };
        expect(await fetchSuggestions(api, "i", {})).toBeNull();
        expect(api.get).not.toHaveBeenCalled();
        const first = await fetchSuggestions(api, "iph", { country: "SA", lang: "ar" });
        const second = await fetchSuggestions(api, "iph", { country: "SA", lang: "ar" });
        expect(first).toEqual(second);
        expect(api.get).toHaveBeenCalledTimes(1);
        expect(api.get.mock.calls[0][1].retry).toBe(false);
        await fetchSuggestions(api, "iph", { country: "EG", lang: "ar" });
        expect(api.get).toHaveBeenCalledTimes(2); // country-keyed
    });

    test("newer prefix aborts the previous in-flight request", async () => {
        const signals = [];
        const api = {
            get: jest.fn((url, cfg) => new Promise((resolve, reject) => {
                signals.push(cfg.signal);
                cfg.signal.addEventListener("abort", () => {
                    const e = new Error("canceled");
                    e.code = "ERR_CANCELED";
                    reject(e);
                });
                setTimeout(() => resolve({ data: { items: [] } }), 20);
            })),
        };
        const p1 = fetchSuggestions(api, "iph", {});
        const p2 = fetchSuggestions(api, "iphone", {});
        expect(signals[0].aborted).toBe(true);
        expect(await p1).toBeNull();
        expect(await p2).toEqual({ items: [] });
    });

    test("429 cooldown blocks further suggest requests", async () => {
        const api = {
            get: jest.fn(async () => {
                const e = new Error("throttled");
                e.response = { status: 429, headers: { "retry-after": "60" } };
                throw e;
            }),
        };
        expect(await fetchSuggestions(api, "iph", {})).toBeNull();
        expect(await fetchSuggestions(api, "iphone", {})).toBeNull();
        expect(api.get).toHaveBeenCalledTimes(1);
    });
});

describe("searchLog coalescing", () => {
    test("guest: log + guest event only, never /users/me", () => {
        const api = { post: jest.fn(async () => ({})) };
        queueSearchLog(api, {
            query: "iphone", countryCode: "SA", resultsCount: 3,
            signedIn: false,
        });
        flushSearchLog();
        const paths = api.post.mock.calls.map((c) => c[0]);
        expect(paths).toEqual(["/search/log", "/search/event"]);
    });

    test("signed-in empty: log + empty + user event, no guest event", () => {
        const api = { post: jest.fn(async () => ({})) };
        queueSearchLog(api, {
            query: "zzzzqq", countryCode: "EG", resultsCount: 0,
            signedIn: true, category: "cars", city: "Cairo",
        });
        flushSearchLog();
        const paths = api.post.mock.calls.map((c) => c[0]);
        expect(paths).toEqual(
            ["/search/log", "/search/empty", "/users/me/search-event"]);
    });

    test("rapid refinements collapse to the latest; identical repeats dedupe", () => {
        const api = { post: jest.fn(async () => ({})) };
        queueSearchLog(api, { query: "iph", resultsCount: 5, signedIn: false });
        queueSearchLog(api, { query: "iphone", resultsCount: 2, signedIn: false });
        flushSearchLog();
        expect(api.post.mock.calls[0][1].query).toBe("iphone");
        const callsAfterFirst = api.post.mock.calls.length;
        queueSearchLog(api, { query: "iphone", resultsCount: 2, signedIn: false });
        flushSearchLog();
        expect(api.post.mock.calls.length).toBe(callsAfterFirst);
    });
});
