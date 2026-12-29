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
