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
        async match(key) { return store.get(typeof key === "string" ? key : key.url); },
        async put(key, res) { store.set(typeof key === "string" ? key : key.url, res); },
    };
    const sandbox = {
        console, URL, Promise, Response,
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
    const event = { request, respondWith(p) { responded = Promise.resolve(p); } };
    for (const fn of handlers.fetch || []) fn(event);
    return responded ? await responded : null;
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
        return makeResponse("<html>shell</html>");
    });
    const res = await dispatchFetch(handlers, nav("https://www.shaary.net/eg"));
    expect(res.body).toContain("shell");
    expect(store.has("/__offline-shell__")).toBe(true);
    online = false;
    const offline = await dispatchFetch(handlers, nav("https://www.shaary.net/sa"));
    expect(offline.body).toContain("shell");
});

test("private/auth/admin navigations are never stored as shell", async () => {
    const { handlers, store } = loadWorker(async () => makeResponse("<html>private</html>"));
    for (const p of ["/admin", "/eg/login", "/sa/profile", "/chat", "/eg/my-listings"]) {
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

test("cross-origin and non-GET requests are left untouched", async () => {
    const { handlers } = loadWorker(async () => makeResponse("x"));
    expect(await dispatchFetch(handlers, get("https://api.shaary.net/api/listings"))).toBeNull();
    expect(await dispatchFetch(handlers,
        { url: "https://www.shaary.net/static/js/a.js", method: "POST", mode: "cors" })).toBeNull();
});

test("index.html preconnects the API origin the first data call needs", () => {
    expect(INDEX).toContain('<link rel="preconnect" href="https://api.shaary.net" crossorigin />');
});
