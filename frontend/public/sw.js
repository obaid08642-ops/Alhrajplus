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
    "/admin", "/login", "/register", "/profile", "/chat",
    "/post", "/settings", "/notifications", "/favorites", "/my-",
    "/seller-dashboard", "/seller-tools", "/auth", "/verify",
    "/forgot-password", "/reset-password", "/offers", "/following",
    "/watchlist", "/hidden-listings", "/saved-searches",
    "/buy-requests", "/viewings", "/price-alerts", "/adjacent",
    "/support", "/compare",
    // Account/token pages the prefix list missed (post-748 audit):
    // "/verify" never matched /verify-email or /verify-seller
    // (exact-or-slash rule), and coins/referral/wallet, the emailed
    // deletion links and ban-appeal were absent entirely.
    "/coins", "/referral", "/wallet", "/delete-account",
    "/cancel-deletion", "/verify-email", "/verify-seller",
    "/ban-appeal",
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
    ar: { dir: "rtl", title: "شاري", heading: "لا يوجد اتصال", body: "تحقق من الإنترنت ثم أعد المحاولة.", retry: "إعادة المحاولة" },
    en: { dir: "ltr", title: "Shaary", heading: "No connection", body: "Check your internet connection, then try again.", retry: "Retry" },
    ur: { dir: "rtl", title: "شاری", heading: "کوئی کنکشن نہیں ہے", body: "اپنا انٹرنیٹ کنکشن چیک کریں اور دوبارہ کوشش کریں۔", retry: "دوبارہ کوشش کریں" },
    hi: { dir: "ltr", title: "Shaary", heading: "कोई कनेक्शन नहीं है", body: "अपना इंटरनेट कनेक्शन जाँचें और फिर कोशिश करें।", retry: "फिर कोशिश करें" },
    bn: { dir: "ltr", title: "Shaary", heading: "কোনো সংযোগ নেই", body: "আপনার ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।", retry: "আবার চেষ্টা করুন" },
    fr: { dir: "ltr", title: "Shaary", heading: "Pas de connexion", body: "Vérifiez votre connexion Internet, puis réessayez.", retry: "Réessayer" },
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
        "<h1>" + copy.heading + "</h1><p>" + copy.body + "</p>" +
        "<p><button type=\"button\" onclick=\"location.reload()\" " +
        "style=\"padding:.75rem 1.5rem;font-size:1rem;cursor:pointer\">" +
        copy.retry + "</button></p></body></html>",
        { status: 503, headers: { "content-type": "text/html; charset=utf-8", "content-language": lang } });
}
/* S21 public read cache + image cache. /listings/recent is the
 * per-user history and is deliberately NOT public-cacheable:
 * cookie-auth requests carry no Authorization header, so it would
 * otherwise be cached and served to the next account offline.
 * - Public API GETs (allowlist below, never auth/private, never a
 *   request carrying an Authorization header) are network-first;
 *   the last good copy is served offline with an x-shaary-cached-at
 *   stamp so the UI can show "last updated". TTL 15min: older copies
 *   are still served offline (stale beats blank) but stamped.
 * - Images: cache-first with a hard entry cap and LRU trim, so the
 *   cache cannot grow without bound (audit 06h gap 5).
 * - Logout posts shaary:purge-private: every cache is dropped.
 *   Private data was never cached, but the shell/read copies go too
 *   so a shared device keeps nothing from the previous session. */
const READ_CACHE = "shaary-read-v1";
const IMAGE_CACHE = "shaary-images-v1";
const READ_TTL_MS = 15 * 60 * 1000;
const IMAGE_CACHE_MAX = 120;
const READ_CACHE_MAX = 120;
const PUBLIC_API_RE = /^\/api\/(listings(\/(trending|recommended|discovery-preview|short-videos|stories|map\/nearby))?|search(\/(suggest|trending|multi-location))?|categories|cities|countries|taxonomy|home|discovery)(\/|\?|$)/;
// A personalized variant (e.g. signed-in /listings/recommended,
// ranked from the viewer's own signals) answers private/no-store
// even though its path is public for guests, and cookie auth is
// invisible here (no Authorization header, Cookie unreadable).
// The response's own Cache-Control is therefore the gate: only an
// explicitly public, storable answer may enter the shared read
// cache, or it would be served offline to the next account.
function isStorablePublic(res) {
    try {
        const cc = (res.headers.get("cache-control") || "").toLowerCase();
        return /(^|,)\s*public\b/.test(cc)
            && !/(^|,)\s*(private|no-store|no-cache)\b/.test(cc);
    } catch (_) { return false; }
}
/* Semi-static API GETs (meta/locations-children/banner/theme):
 * stale-while-revalidate inside READ_TTL_MS instead of the
 * network-first public-read path — these payloads are identical
 * for every visitor of a country+lang (both ride the URL), change
 * rarely, and were refetched on every mount/reload. Same gates as
 * the public read cache: no Authorization header, no token query,
 * and only an explicitly public Cache-Control answer is stored.
 * Older than the TTL: network-first, stale copy only offline.
 * The API may be same-origin (/api) or api.shaary.net. */
const SEMI_STATIC_API_RE = /^\/api\/(meta\/(categories|countries|theme|feature-flags|client-contract|taxonomy-legacy-map|lifecycle|car-models|car-trims|phone-models|phone-variants|catalog\/[A-Za-z0-9_-]+)|locations\/(children|get\/[^/]+|path\/[^/]+)|site\/banner)$/;
function isSemiStaticApiGet(req, url) {
    if (req.method !== "GET") return false;
    if (url.origin !== self.location.origin
        && url.hostname !== "api.shaary.net") return false;
    try { if (req.headers && req.headers.get("authorization")) return false; } catch (_) { return false; }
    if (/[?#&](token|password|otp|secret)=/i.test(url.search)) return false;
    return SEMI_STATIC_API_RE.test(url.pathname);
}
async function semiStaticFetch(event, req) {
    const cache = await caches.open(READ_CACHE);
    const hit = await cache.match(req, { ignoreVary: true });
    const cachedAt = hit ? Number(hit.headers.get("x-shaary-cached-at")) : NaN;
    const ageMs = Number.isFinite(cachedAt) && cachedAt > 0
        ? Date.now() - cachedAt : Infinity;
    let networkPromise = null;
    const network = () => {
        if (!networkPromise) {
            networkPromise = (async () => {
                const res = await fetch(req);
                if (res && res.ok && isStorablePublic(res)) {
                    await cache.put(req, await stampedCopy(res));
                    trimCache(READ_CACHE, READ_CACHE_MAX).catch(() => {});
                }
                return res;
            })();
        }
        return networkPromise;
    };
    if (hit && ageMs < READ_TTL_MS) {
        // Fresh enough: serve now. Revalidate behind the response
        // only once the copy is 5+ minutes old -- revalidating on
        // every hit doubled the app cache's own background refresh
        // (one network fetch whose result nobody read).
        if (ageMs >= 5 * 60 * 1000) event.waitUntil(network().catch(() => {}));
        return hit;
    }
    try {
        return await network();
    } catch (err) {
        if (hit) return hit; // stamped; UI shows last-updated
        throw err;
    }
}
function isPublicApiGet(req, url) {
    if (req.method !== "GET") return false;
    // The API may be same-origin (/api via the Pages proxy) or
    // api.shaary.net (REACT_APP_BACKEND_URL / runtime config) --
    // the semi-static lane already allows both, but this lane was
    // only reached for same-origin requests, so the offline read
    // cache was dead whenever the bundle pointed at the API host.
    if (url.origin !== self.location.origin
        && url.hostname !== "api.shaary.net") return false;
    try { if (req.headers.get("authorization")) return false; } catch (_) { return false; }
    if (/[?#&](token|password|otp|secret)=/i.test(url.search)) return false;
    return PUBLIC_API_RE.test(url.pathname);
}
async function trimCache(name, max) {
    try {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (let i = 0; i < keys.length - max; i += 1) await cache.delete(keys[i]);
    } catch (_) { /* trim is best-effort */ }
}
async function stampedCopy(res) {
    try {
        const headers = new Headers(res.headers);
        headers.set("x-shaary-cached-at", String(Date.now()));
        const body = await res.clone().arrayBuffer();
        return new Response(body, { status: res.status, headers });
    } catch (_) { return res.clone(); }
}
self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "shaary:purge-private") {
        event.waitUntil((async () => {
            const keys = await caches.keys();
            await Promise.all(keys.filter((k) => k.startsWith("shaary-"))
                .map((k) => caches.delete(k)));
        })());
    }
});
self.addEventListener("sync", (event) => {
    if (event.tag === "shaary-sync") {
        event.waitUntil((async () => {
            const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
            for (const client of all) {
                try { client.postMessage({ type: "shaary:sync-wake" }); } catch (_) {}
            }
        })());
    }
});
self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        const keep = new Set([SHELL_CACHE, READ_CACHE, IMAGE_CACHE]);
        await Promise.all(keys.filter((k) => k.startsWith("shaary-") && !keep.has(k))
            .map((k) => caches.delete(k)));
        await trimCache(SHELL_CACHE, 80);
        await trimCache(READ_CACHE, READ_CACHE_MAX);
        await trimCache(IMAGE_CACHE, IMAGE_CACHE_MAX);
    })());
});
self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (!req || req.method !== "GET") return;
    let url;
    try { url = new URL(req.url); } catch (_) { return; }
    if (isSemiStaticApiGet(req, url)) {
        event.respondWith(semiStaticFetch(event, req));
        return;
    }
    if (isPublicApiGet(req, url)) {
        event.respondWith((async () => {
            const cache = await caches.open(READ_CACHE);
            try {
                const res = await fetch(req);
                if (res && res.ok && isStorablePublic(res)) {
                    cache.put(req, await stampedCopy(res)).then(() => trimCache(READ_CACHE, READ_CACHE_MAX)).catch(() => {});
                }
                return res;
            } catch (_) {
                const hit = await cache.match(req, { ignoreVary: true });
                if (hit) return hit; // stamped x-shaary-cached-at; UI shows last-updated
                throw _;
            }
        })());
        return;
    }

    if (url.origin !== self.location.origin) {
        // Cross-origin listing/chat images only (media CDN): cached
        // with the same cap; API/data cross-origin passes untouched.
        if (req.destination === "image" && url.protocol === "https:") {
            event.respondWith((async () => {
                const cache = await caches.open(IMAGE_CACHE);
                const hit = await cache.match(req, { ignoreVary: true });
                if (hit) return hit;
                const res = await fetch(req);
                if (res && (res.ok || res.type === "opaque")) {
                    cache.put(req, res.clone()).then(() => trimCache(IMAGE_CACHE, IMAGE_CACHE_MAX)).catch(() => {});
                }
                return res;
            })());
        }
        return;
    }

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
        // Icons/logo/manifest: a stamped copy younger than 1h is
        // served with no network at all (below); older copies
        // stale-while-revalidate, so a replaced logo still lands
        // within the hour even on an unstamped URL.
        event.respondWith((async () => {
            const cache = await caches.open(SHELL_CACHE);
            const hit = await cache.match(req);
            const cachedAt = hit ? Number(hit.headers.get("x-shaary-cached-at")) : NaN;
            const fresh = Number.isFinite(cachedAt) && cachedAt > 0
                && Date.now() - cachedAt < 60 * 60 * 1000;
            if (hit && fresh) return hit;
            const network = fetch(req).then(async (res) => {
                if (res && res.ok) {
                    try { await cache.put(req, await stampedCopy(res)); }
                    catch (_) { cache.put(req, res.clone()).catch(() => {}); }
                }
                return res;
            }).catch(() => null);
            return hit || (await network) || Response.error();
        })());
        return;
    }

    if (req.destination === "image" || /\.(webp|png|jpe?g|gif|avif)$/i.test(url.pathname)) {
        event.respondWith((async () => {
            const cache = await caches.open(IMAGE_CACHE);
            const hit = await cache.match(req, { ignoreVary: true });
            if (hit) return hit;
            const res = await fetch(req);
            if (res && (res.ok || res.type === "opaque")) {
                cache.put(req, res.clone()).then(() => trimCache(IMAGE_CACHE, IMAGE_CACHE_MAX)).catch(() => {});
            }
            return res;
        })());
        return;
    }

    if (req.mode === "navigate") {
        event.respondWith((async () => {
            try {
                const res = await fetch(req);
                const type = (res && res.headers && res.headers.get("content-type")) || "";
                if (res && res.ok && type.includes("text/html") && !isPrivatePath(url.pathname)) {
                    // Only a real SPA shell may become the offline
                    // shell: a Worker SEO snapshot (the middleware's
                    // merge-failure fallback serves it verbatim) has
                    // no #root/bundle, and caching it would pin every
                    // offline navigation to a dead static document.
                    const copy = res.clone();
                    event.waitUntil(copy.text().then(async (body) => {
                        if (!body.includes('id="root"')) return;
                        const cache = await caches.open(SHELL_CACHE);
                        // Content-type only: replaying the stored
                        // response's set-cookie/cache/robots headers
                        // on an unrelated offline navigation is wrong.
                        await cache.put(SHELL_KEY, new Response(body, {
                            status: 200,
                            headers: { "content-type": "text/html; charset=utf-8" },
                        }));
                    }).catch(() => {}));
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
