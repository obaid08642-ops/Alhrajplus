import { fetchHomeProbes, clearHomeProbesCache } from "./homeProbes";
import {
    fetchSearchPanel, clearSearchPanelCache,
} from "./searchSuggest";

// Quota audit post-757 contracts: home probes and the search
// trending/history panel must not refetch inside their TTLs, must
// stay country/account scoped, and must not cache failures.

function fakeApi(handler) {
    const calls = [];
    return {
        calls,
        get: async (url, cfg) => {
            calls.push(url);
            return handler(url, cfg);
        },
    };
}

describe("home probes cache", () => {
    beforeEach(() => clearHomeProbesCache());

    test("repeat home mounts inside TTL cost zero requests", async () => {
        const api = fakeApi(async (url) => ({
            data: url === "/deals/today" ? { items: [{}] } : { items: [] },
        }));
        const first = await fetchHomeProbes(api, "EG");
        const second = await fetchHomeProbes(api, "EG");
        expect(first).toEqual({ hasDeals: true, hasAuctions: false });
        expect(second).toEqual(first);
        expect(api.calls).toHaveLength(2);
    });

    test("country switch re-probes (isolation)", async () => {
        const api = fakeApi(async () => ({ data: { items: [{}] } }));
        await fetchHomeProbes(api, "EG");
        await fetchHomeProbes(api, "SA");
        expect(api.calls).toHaveLength(4);
    });

    test("failed probe is not cached", async () => {
        let fail = true;
        const api = fakeApi(async () => {
            if (fail) throw new Error("down");
            return { data: { items: [{}] } };
        });
        expect((await fetchHomeProbes(api, "EG")).hasDeals).toBe(false);
        fail = false;
        expect((await fetchHomeProbes(api, "EG")).hasDeals).toBe(true);
        expect(api.calls).toHaveLength(4);
    });
});

describe("search panel cache", () => {
    beforeEach(() => clearSearchPanelCache());

    test("refocus inside TTL costs zero requests", async () => {
        const api = fakeApi(async (url) => ({
            data: { items: [{ query: url }] },
        }));
        const opts = { country: "EG", lang: "ar", userKey: "u1" };
        await fetchSearchPanel(api, opts);
        const again = await fetchSearchPanel(api, opts);
        expect(api.calls).toHaveLength(2);
        expect(again.trending.items[0].query).toBe("/search/trending");
        expect(again.history.items[0].query).toBe("/search/history");
    });

    test("guest never fetches history; account switch re-fetches it", async () => {
        const api = fakeApi(async () => ({ data: { items: [] } }));
        await fetchSearchPanel(api, { country: "EG", lang: "ar" });
        expect(api.calls).toEqual(["/search/trending"]);
        await fetchSearchPanel(api,
            { country: "EG", lang: "ar", userKey: "u1" });
        await fetchSearchPanel(api,
            { country: "EG", lang: "ar", userKey: "u2" });
        expect(api.calls.filter((u) => u === "/search/history"))
            .toHaveLength(2);
        // Trending stayed cached across all three.
        expect(api.calls.filter((u) => u === "/search/trending"))
            .toHaveLength(1);
    });

    test("clearSearchPanelCache forces refetch (history delete)", async () => {
        const api = fakeApi(async () => ({ data: { items: [] } }));
        const opts = { country: "EG", lang: "ar", userKey: "u1" };
        await fetchSearchPanel(api, opts);
        clearSearchPanelCache();
        await fetchSearchPanel(api, opts);
        expect(api.calls).toHaveLength(4);
    });
});
