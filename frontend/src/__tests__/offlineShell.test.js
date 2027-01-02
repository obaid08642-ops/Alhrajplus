// Offline shell contract (2026-12-29 lane D): the service worker
// was push-only, so a reload with no connectivity showed the
// browser error page and repeat visits re-fetched hashed assets.
// These tests execute the real sw.js in a vm sandbox with fake
// Cache Storage + fetch and prove: hashed assets cache-first,
// navigations network-first with a public-only shell fallback,
// private paths never stored, cross-origin/non-GET untouched.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SW = fs.readFileSync(
    path.join(__dirname, "..", "..", "public", "sw.js"), "utf8");
const INDEX = fs.readFileSync(
    path.join(__dirname, "..", "..", "public", "index.html"), "utf8");

function makeResponse(body, { ok = true, type = "text/html; charset=utf-8" } = {}) {
    return {
        ok, status: ok ? 200 : 500, body,
        headers: { get: (n) => (n.toLowerCase() === "content-type" ? type : null) },
        clone() { return makeResponse(body, { ok, type }); },
        async text() { return body; },
    };
}

function loadWorker(fetchImpl) {
    const handlers = {};
    const store = new Map();
    const cache = {
        async match(key) {
            const hit = store.get(typeof key === "string" ? key : key.url);
            // Real Cache Storage hands back a fresh Response per match.
            return hit && hit.clone ? hit.clone() : hit;
        },
        async put(key, res) { store.set(typeof key === "string" ? key : key.url, res); },
    };
    const sandbox = {
        console, URL, Promise, Response, Headers,
        fetch: fetchImpl,
        caches: {
            async open() { return cache; },
            async keys() { return [...store.keys()]; },
            async delete() { return true; },
        },
        self: {
            location: { origin: "https://www.shaary.net" },
            addEventListener(name, fn) { (handlers[name] = handlers[name] || []).push(fn); },
            skipWaiting() {}, clients: { claim() {}, matchAll: async () => [] },
            registration: { showNotification: async () => {} },
        },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SW, sandbox);
    return { handlers, store };
}

async function dispatchFetch(handlers, request) {
    let responded = null;
    const waits = [];
    const event = {
        request,
        respondWith(p) { responded = Promise.resolve(p); },
        waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); },
    };
    for (const fn of handlers.fetch || []) fn(event);
    const res = responded ? await responded : null;
    await Promise.all(waits); // background revalidation settles
    return res;
}
const nav = (url) => ({ url, method: "GET", mode: "navigate" });
const get = (url) => ({ url, method: "GET", mode: "cors" });

test("hashed /static asset is cache-first after first fetch", async () => {
    let calls = 0;
    const { handlers } = loadWorker(async () => { calls++; return makeResponse("JS", { type: "text/javascript" }); });
    const url = "https://www.shaary.net/static/js/main.abc.js";
    expect((await dispatchFetch(handlers, get(url))).body).toBe("JS");
    expect((await dispatchFetch(handlers, get(url))).body).toBe("JS");
    expect(calls).toBe(1);
});

test("public navigation caches shell; offline reload serves it", async () => {
    let online = true;
    const { handlers, store } = loadWorker(async () => {
        if (!online) throw new Error("offline");
        return makeResponse('<html><div id="root">shell</div></html>');
    });
    const res = await dispatchFetch(handlers, nav("https://www.shaary.net/eg"));
    expect(res.body).toContain("shell");
    expect(store.has("/__offline-shell__")).toBe(true);
    online = false;
    const offline = await dispatchFetch(handlers, nav("https://www.shaary.net/sa"));
    expect(await offline.text()).toContain("shell");
});

test("SEO snapshot without #root never becomes the offline shell", async () => {
    // Post-748: the Pages middleware merge-failure fallback serves the
    // Worker snapshot verbatim (no #root/bundle); caching it pinned
    // every offline navigation to a dead static document.
    const { handlers, store } = loadWorker(async () =>
        makeResponse("<html><main>listing snapshot</main></html>"));
    await dispatchFetch(handlers, nav("https://www.shaary.net/sa/listing/x"));
    expect(store.has("/__offline-shell__")).toBe(false);
});

test("private/auth/admin navigations are never stored as shell", async () => {
    const { handlers, store } = loadWorker(async () =>
        makeResponse('<html><div id="root">private</div></html>'));
    for (const p of ["/admin", "/eg/login", "/sa/profile", "/chat", "/eg/my-listings",
        "/coins", "/eg/referral", "/wallet", "/delete-account",
        "/sa/cancel-deletion", "/verify-email", "/eg/verify-seller",
        "/ban-appeal"]) {
        await dispatchFetch(handlers, nav("https://www.shaary.net" + p));
    }
    expect(store.has("/__offline-shell__")).toBe(false);
});

test("offline with no cached shell returns honest Arabic 503, not a blank", async () => {
    const { handlers } = loadWorker(async () => { throw new Error("offline"); });
    const res = await dispatchFetch(handlers, nav("https://www.shaary.net/eg"));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("لا يوجد اتصال"); // i18n-data: assertion on the Arabic offline fallback copy in sw.js, not UI copy
});

const navWith = (headers) => ({
    url: "https://www.shaary.net/eg", method: "GET", mode: "navigate",
    headers: { get: (n) => headers[n.toLowerCase()] ?? null },
});

test("offline fallback follows device language for every supported locale", async () => {
    const cases = [
        ["ar-EG,ar;q=0.9", 'lang="ar"', "rtl"],
        ["en-US,en;q=0.9", 'lang="en"', "ltr"],
        ["ur-PK,ur;q=0.9", 'lang="ur"', "rtl"],
        ["hi-IN,hi;q=0.9", 'lang="hi"', "ltr"],
        ["bn-BD,bn;q=0.9", 'lang="bn"', "ltr"],
        ["fr-FR,fr;q=0.9", 'lang="fr"', "ltr"],
    ];
    for (const [accept, langAttr, dir] of cases) {
        const { handlers } = loadWorker(async () => { throw new Error("offline"); });
        const res = await dispatchFetch(handlers,
            navWith({ "accept-language": accept }));
        expect(res.status).toBe(503);
        const text = await res.text();
        expect(text).toContain(langAttr);
        expect(text).toContain(`dir="${dir}"`);
    }
    const { handlers } = loadWorker(async () => { throw new Error("offline"); });
    const en = await dispatchFetch(handlers,
        navWith({ "accept-language": "de-DE,de;q=0.9,en;q=0.8" }));
    expect(await en.text()).toContain("No connection");
});

test("stored manual language beats device language; poisoned values fall through", async () => {
    const { handlers } = loadWorker(async () => { throw new Error("offline"); });
    const fr = await dispatchFetch(handlers, navWith({
        cookie: "hp_lang=fr; hp_lang_manual=1",
        "accept-language": "en-US,en;q=0.9",
    }));
    expect(await fr.text()).toContain("Pas de connexion");

    // Auto (non-manual) stored value must not pin the page: device wins.
    const auto = await dispatchFetch(handlers, navWith({
        cookie: "hp_lang=fr; hp_lang_manual=0",
        "accept-language": "en-US,en;q=0.9",
    }));
    expect(await auto.text()).toContain("No connection");

    // Unsupported/poisoned cookie + header values never render.
    const poisoned = await dispatchFetch(handlers, navWith({
        cookie: "hp_lang=<script>; hp_lang_manual=1",
        "accept-language": "__proto__,constructor;q=0.9",
    }));
    const text = await poisoned.text();
    expect(text).not.toContain("<script>");
    expect(text).toContain('lang="ar"');
});

test("cross-origin and non-GET requests are left untouched", async () => {
    const { handlers } = loadWorker(async () => makeResponse("x"));
    expect(await dispatchFetch(handlers, get("https://api.shaary.net/api/listings"))).toBeNull();
    expect(await dispatchFetch(handlers,
        { url: "https://www.shaary.net/static/js/a.js", method: "POST", mode: "cors" })).toBeNull();
});

test("index.html preconnects the API origin the first data call needs", () => {
    expect(INDEX).toContain('<link rel="preconnect" href="https://api.shaary.net" crossorigin />');
});

// S21: public read cache, image cap, purge, offline retry button.
test("S21 offline page has a retry button in all six languages", async () => {
    const { handlers } = loadWorker(async () => { throw new Error("offline"); });
    for (const [lang, label] of [["ar", "إعادة المحاولة"], ["en", "Retry"],
        ["ur", "دوبارہ کوشش کریں"], ["hi", "फिर कोशिश करें"],
        ["bn", "আবার চেষ্টা করুন"], ["fr", "Réessayer"]]) {
        const res = await dispatchFetch(handlers, navWith({ "accept-language": lang }));
        const text = await res.text();
        expect(text).toContain(label);
        expect(text).toContain("location.reload()");
    }
});

test("S21 SW declares capped public read + image caches and purge", () => {
    expect(SW).toContain("shaary-read-v1");
    expect(SW).toContain("shaary-images-v1");
    expect(SW).toContain("IMAGE_CACHE_MAX = 120");
    expect(SW).toContain("x-shaary-cached-at");
    expect(SW).toContain("shaary:purge-private");
    expect(SW).toContain("authorization");
});

test("semi-static API GET is cache-fresh inside 5 min, SWR after", async () => {
    let calls = 0;
    const { handlers } = loadWorker(async () => {
        calls++;
        return new Response(JSON.stringify({ items: [calls] }), {
            status: 200,
            headers: {
                "content-type": "application/json",
                "cache-control": "public, max-age=60",
            },
        });
    });
    const req = {
        url: "https://api.shaary.net/api/meta/categories?country_code=SA&lang=ar&view=summary",
        method: "GET", mode: "cors",
        headers: { get: () => null },
    };
    const first = await dispatchFetch(handlers, req);
    expect(await first.text()).toContain("[1]");
    // Inside the fresh window (<5 min) the cached copy answers with
    // NO network at all (post-757 quota audit); background
    // revalidation only starts after that window.
    const second = await dispatchFetch(handlers, req);
    expect(await second.text()).toContain("[1]");
    const third = await dispatchFetch(handlers, req);
    expect(await third.text()).toContain("[1]");
    expect(calls).toBe(1);
    // Authorization-bearing and private variants never enter it.
    const authed = {
        ...req,
        headers: { get: (n) => (n === "authorization" ? "Bearer x" : null) },
    };
    expect(await dispatchFetch(handlers, authed)).toBeNull();
    expect(await dispatchFetch(handlers, {
        ...req, url: "https://api.shaary.net/api/users/me",
    })).toBeNull();
});

test("semi-static answer without public Cache-Control is never stored", async () => {
    let calls = 0;
    const { handlers, store } = loadWorker(async () => {
        calls++;
        return new Response("{}", {
            status: 200,
            headers: {
                "content-type": "application/json",
                "cache-control": "private, no-store",
            },
        });
    });
    const req = {
        url: "https://www.shaary.net/api/site/banner?country_code=SA&lang=ar",
        method: "GET", mode: "cors",
        headers: { get: () => null },
    };
    await dispatchFetch(handlers, req);
    await dispatchFetch(handlers, req);
    expect(calls).toBe(2);
    expect([...store.keys()].some((k) => String(k).includes("banner"))).toBe(false);
});
