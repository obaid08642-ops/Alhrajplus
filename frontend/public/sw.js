/* شاري — Service Worker (Web Push)
 * Handles incoming push events while the page is closed/backgrounded and
 * routes notification clicks to the appropriate deep link.
 */
self.addEventListener("install", (event) => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener("push", (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch (_) {
        payload = { title: "شاري", body: event.data ? event.data.text() : "" };
    }
    const title = payload.title || "شاري";
    const richImage = payload.image || payload.data?.image || null;
    const lang = payload.data?.language || payload.language || "ar";
    const rtl = ["ar", "ur"].includes(lang);
    // Tag per conversation/entity: a type-only tag made every new
    // message/comment replace the previous notification unseen.
    const tagKey = payload.data?.conversation_id || payload.data?.convo_id
        || payload.data?.entity_id || payload.data?.listing_id || "";
    const options = {
        body: payload.body || "",
        icon: "/favicon-192.png",
        badge: "/favicon-192.png",
        dir: rtl ? "rtl" : "ltr",
        lang,
        data: { ...(payload.data || {}), url: payload.url || payload.data?.url || "/", image: richImage },
        // Native vibration pattern — Android only (iOS Safari ignores).
        vibrate: payload.data?.type === "new_message" ? [80, 40, 80] : [40, 20, 40],
        tag: `${payload.data?.type || "shaary"}:${tagKey}`,
        renotify: true,
        requireInteraction: payload.data?.type === "incoming_call",
    };
    // Rich notification image (Chrome desktop + Android). iOS / Safari ignore.
    if (richImage) options.image = richImage;
    event.waitUntil(self.registration.showNotification(title, options));
});

// Browser rotated/expired the push subscription: recreate it with the
// same options and tell open pages to re-register it with the server
// (auth lives in the page, not the worker). VAPID key rotation itself
// is handled page-side in webPush.js by key comparison.
self.addEventListener("pushsubscriptionchange", (event) => {
    event.waitUntil((async () => {
        try {
            const options = event.oldSubscription?.options;
            if (options) {
                await self.registration.pushManager.subscribe(options);
            }
        } catch (_) { /* page-side subscribe will repair on next visit */ }
        const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of allClients) {
            try { client.postMessage({ type: "shaary:push-subscription-changed" }); } catch (_) {}
        }
    })());
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    let url = (event.notification.data && event.notification.data.url) || "/";
    // Only same-origin destinations may open — a push payload must
    // never turn a Shaary notification into a phishing-shaped link
    // to an arbitrary https host (javascript:/data:/protocol-
    // relative payloads are likewise refused). Absolute URLs on
    // our own hosts normalize to their path.
    if (typeof url !== "string") url = "/";
    else if (/^https:\/\/(www\.)?shaary\.net(?=[/?#]|$)/i.test(url)) {
        try { const u = new URL(url); url = u.pathname + u.search + u.hash; }
        catch (_) { url = "/"; }
    } else if (!/^\/(?![/\\])/.test(url)) url = "/";
    event.waitUntil((async () => {
        const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        // If a tab is already open on our origin, focus it and navigate.
        for (const client of allClients) {
            try {
                const u = new URL(client.url);
                const target = new URL(url, self.location.origin);
                if (u.origin === target.origin) {
                    client.focus();
                    client.navigate(target.href);
                    return;
                }
            } catch (_) {}
        }
        // Otherwise open a new tab.
        await self.clients.openWindow(url);
    })());
});

/* Offline shell + repeat-visit speed (2026-12-29 lane D).
 * Before this the worker was push-only: a repeat visit still paid
 * full network for every hashed asset the browser had evicted, and
 * losing connectivity mid-session meant the browser error page on
 * any reload/navigation even though the app shell is static.
 * Rules (deliberately narrow so nothing private or stale can pin):
 *  - /static/* is content-hashed + immutable: cache-first.
 *  - Root brand assets (icons/logo/og/manifest): stale-while-
 *    revalidate, so an owner identity swap still propagates.
 *  - Navigations: network-first (a new deploy always wins online);
 *    only a public 200 HTML shell is remembered, and it is served
 *    solely when the network fails. Private/auth/admin paths are
 *    never stored. The SPA re-reads the URL on boot, so one shell
 *    honestly serves every public route offline; data calls still
 *    fail soft in-app behind the offline banner.
 *  - Everything else (API is cross-origin anyway) passes through
 *    untouched: no respondWith, no caching of data responses. */
const SHELL_CACHE = "shaary-shell-v1";
const SHELL_KEY = "/__offline-shell__";
const PRIVATE_PREFIXES = [
    "/admin", "/login", "/register", "/profile", "/chat", "/wallet",
    "/post", "/settings", "/notifications", "/favorites", "/my-",
    "/seller-dashboard", "/seller-tools", "/auth", "/verify",
    "/forgot-password", "/reset-password", "/offers", "/following",
    "/watchlist", "/hidden-listings", "/saved-searches",
    "/buy-requests", "/viewings", "/price-alerts", "/adjacent",
    "/support", "/compare",
];
function stripCountry(pathname) {
    return pathname.replace(/^\/(sa|ae|kw|qa|bh|om|eg)(?=\/|$)/, "") || "/";
}
function isPrivatePath(pathname) {
    const p = stripCountry(pathname);
    return PRIVATE_PREFIXES.some((pre) => p === pre || p.startsWith(pre + "/") || (pre.endsWith("-") && p.startsWith(pre)));
}

/* Offline fallback copy in every supported UI language (ar/en/ur/
 * hi/bn/fr, same allowlist as I18nContext). The worker cannot read
 * localStorage, so language resolution mirrors the app mechanism
 * with what a navigation request carries: a stored manual choice
 * (hp_lang + hp_lang_manual cookies mirrored by I18nProvider) wins,
 * otherwise the device language from Accept-Language, otherwise
 * Arabic. Anything unsupported/poisoned falls through, never
 * renders. Copy is static literals only — request data is never
 * interpolated into the page. */
const OFFLINE_COPY = {
    ar: { dir: "rtl", title: "شاري", heading: "لا يوجد اتصال", body: "تحقق من الإنترنت ثم أعد المحاولة." },
    en: { dir: "ltr", title: "Shaary", heading: "No connection", body: "Check your internet connection, then try again." },
    ur: { dir: "rtl", title: "شاری", heading: "کوئی کنکشن نہیں ہے", body: "اپنا انٹرنیٹ کنکشن چیک کریں اور دوبارہ کوشش کریں۔" },
    hi: { dir: "ltr", title: "Shaary", heading: "कोई कनेक्शन नहीं है", body: "अपना इंटरनेट कनेक्शन जाँचें और फिर कोशिश करें।" },
    bn: { dir: "ltr", title: "Shaary", heading: "কোনো সংযোগ নেই", body: "আপনার ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।" },
    fr: { dir: "ltr", title: "Shaary", heading: "Pas de connexion", body: "Vérifiez votre connexion Internet, puis réessayez." },
};
function normalizeOfflineLang(value) {
    if (typeof value !== "string" || value.length > 35) return "";
    const base = value.trim().toLowerCase().split(/[-_]/)[0];
    return Object.prototype.hasOwnProperty.call(OFFLINE_COPY, base) ? base : "";
}
function offlineLang(req) {
    try {
        const headers = req && req.headers;
        const cookie = headers && typeof headers.get === "function"
            ? headers.get("cookie") : null;
        if (typeof cookie === "string" && cookie.length <= 4096) {
            const jar = {};
            for (const part of cookie.split(";")) {
                const eq = part.indexOf("=");
                if (eq > 0) jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
            }
            if (jar.hp_lang_manual === "1") {
                const stored = normalizeOfflineLang(jar.hp_lang);
                if (stored) return stored;
            }
        }
        const accept = headers && typeof headers.get === "function"
            ? headers.get("accept-language") : null;
        if (typeof accept === "string" && accept.length <= 512) {
            const ranked = accept.split(",").slice(0, 32).map((entry, i) => {
                const [tag, ...params] = entry.split(";");
                let q = 1;
                for (const param of params) {
                    const m = /^\s*q\s*=\s*(0(?:\.\d{1,3})?|1(?:\.0{1,3})?)\s*$/.exec(param);
                    if (m) q = Number(m[1]);
                }
                return { lang: normalizeOfflineLang(tag), q, i };
            }).filter((x) => x.lang && x.q > 0)
                .sort((a, b) => (b.q - a.q) || (a.i - b.i));
            if (ranked.length) return ranked[0].lang;
        }
    } catch (_) { /* fall through to the Arabic default */ }
    return "ar";
}
function offlineResponse(req) {
    const lang = offlineLang(req);
    const copy = OFFLINE_COPY[lang];
    return new Response(
        "<!doctype html><html lang=\"" + lang + "\" dir=\"" + copy.dir + "\"><meta charset=\"utf-8\">" +
        "<title>" + copy.title + "</title><body style=\"font-family:sans-serif;text-align:center;padding:3rem 1rem\">" +
        "<h1>" + copy.heading + "</h1><p>" + copy.body + "</p></body></html>",
        { status: 503, headers: { "content-type": "text/html; charset=utf-8", "content-language": lang } });
}
self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith("shaary-") && k !== SHELL_CACHE)
            .map((k) => caches.delete(k)));
    })());
});
self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (!req || req.method !== "GET") return;
    let url;
    try { url = new URL(req.url); } catch (_) { return; }
    if (url.origin !== self.location.origin) return;

    if (url.pathname.startsWith("/static/")) {
        event.respondWith((async () => {
            const cache = await caches.open(SHELL_CACHE);
            const hit = await cache.match(req);
            if (hit) return hit;
            const res = await fetch(req);
            if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
            return res;
        })());
        return;
    }

    if (/^\/(favicon|apple-touch-icon|logo-|og-image|manifest\.)/.test(url.pathname)) {
        event.respondWith((async () => {
            const cache = await caches.open(SHELL_CACHE);
            const hit = await cache.match(req);
            const network = fetch(req).then((res) => {
                if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
                return res;
            }).catch(() => null);
            return hit || (await network) || Response.error();
        })());
        return;
    }

    if (req.mode === "navigate") {
        event.respondWith((async () => {
            try {
                const res = await fetch(req);
                const type = (res && res.headers && res.headers.get("content-type")) || "";
                if (res && res.ok && type.includes("text/html") && !isPrivatePath(url.pathname)) {
                    const cache = await caches.open(SHELL_CACHE);
                    cache.put(SHELL_KEY, res.clone()).catch(() => {});
                }
                return res;
            } catch (_) {
                const cache = await caches.open(SHELL_CACHE);
                const shell = await cache.match(SHELL_KEY);
                if (shell) return shell;
                return offlineResponse(req);
            }
        })());
    }
});
