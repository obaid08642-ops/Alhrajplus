import api from "@/lib/api";

/**
 * Web Push helper.
 * - Registers /sw.js
 * - Subscribes the browser to push via PushManager with our VAPID public key
 * - Posts the subscription to /api/push/web/subscribe
 *
 * Returns:
 *   { ok: true, alreadySubscribed: bool } on success,
 *   { ok: false, reason } on failure (denied / unsupported / not-logged-in).
 */

function urlBase64ToUint8Array(base64) {
    if (typeof base64 !== "string" || base64.length > 256) {
        throw new Error("invalid_base64");
    }
    const padding = "=".repeat((4 - (base64.length % 4)) % 4);
    const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
}

function subToJSON(sub) {
    // A subscription object is browser-supplied data, not trusted input:
    // validate the endpoint (bounded https URL, no credentials/control
    // characters) and rebuild keys from only p256dh/auth with bounded
    // base64url shapes, so nothing oversized or extra is posted to the
    // server. Any throwing getter fails closed as invalid_subscription.
    try {
        const j = typeof sub?.toJSON === "function" ? sub.toJSON() : null;
        if (!j || typeof j !== "object" || Array.isArray(j) ||
            typeof j.endpoint !== "string" || !j.endpoint ||
            j.endpoint.length > 2048 ||
            /[\s\u0000-\u001f\u007f]/.test(j.endpoint) ||
            !j.keys || typeof j.keys !== "object" || Array.isArray(j.keys)) {
            throw new Error("invalid_subscription");
        }
        const url = new URL(j.endpoint);
        if (url.protocol !== "https:" || !url.hostname
            || url.username || url.password) {
            throw new Error("invalid_subscription");
        }
        const { p256dh, auth } = j.keys;
        if (typeof p256dh !== "string" || p256dh.length < 80
            || p256dh.length > 120 || !/^[A-Za-z0-9_-]+={0,2}$/.test(p256dh)
            || typeof auth !== "string" || auth.length < 16
            || auth.length > 64 || !/^[A-Za-z0-9_-]+={0,2}$/.test(auth)) {
            throw new Error("invalid_subscription");
        }
        return { endpoint: j.endpoint, keys: { p256dh, auth } };
    } catch {
        throw new Error("invalid_subscription");
    }
}

// A thrown value is not always an Error: api layers can reject with
// null, a string, or an object whose detail/message is not a string.
// The documented contract is { ok: false, reason } with a string reason.
function cleanReason(value) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
        .trim()
        .slice(0, 200);
}

function reasonOf(e, fallback = "error") {
    // Guarded reads + bounded output: a throwing getter must not crash
    // the catch block itself, and a huge/bidi server detail must not be
    // handed to the UI as the reason string.
    try {
        const detail = cleanReason(e?.response?.data?.detail);
        if (detail) return detail;
        const asString = cleanReason(e);
        if (asString) return asString;
        const message = cleanReason(e?.message);
        if (message) return message;
    } catch (_) { /* fall through to fallback */ }
    return fallback;
}

function boundedUserAgent() {
    try {
        return typeof navigator.userAgent === "string"
            ? navigator.userAgent.slice(0, 512) : "";
    } catch (_) {
        return "";
    }
}

export function isWebPushSupported() {
    try {
        if (typeof window === "undefined" || typeof navigator === "undefined") return false;
        // Push API requires a Secure Context (HTTPS or localhost).
        if (window.isSecureContext === false) return false;
        return (
            "serviceWorker" in navigator &&
            "PushManager" in window &&
            "Notification" in window
        );
    } catch (_) {
        return false;
    }
}

// Detailed reason — helps users understand WHY their browser is unsupported.
export function getWebPushUnsupportedReason() {
    try {
    if (typeof window === "undefined" || typeof navigator === "undefined") return "no-window";
    if (window.isSecureContext === false) return "insecure-context";
    if (!("serviceWorker" in navigator)) return "no-service-worker";
    if (!("PushManager" in window)) return "no-push-api";
    if (!("Notification" in window)) return "no-notification-api";
    return null;
    } catch (_) {
        return "unsupported";
    }
}

export async function getWebPushStatus() {
    if (!isWebPushSupported()) return "unsupported";
    try {
        if (Notification.permission === "denied") return "denied";
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        if (!reg) return Notification.permission === "granted" ? "granted-unsubscribed" : "default";
        const sub = await reg.pushManager.getSubscription();
        if (sub) return "subscribed";
        return Notification.permission === "granted" ? "granted-unsubscribed" : "default";
    } catch (_) {
        return "default";
    }
}

// After a VAPID rotation, an existing subscription is bound to the old
// (compromised) key and will silently never receive pushes. Compare the
// subscription's applicationServerKey with the server's current key.
export function sameApplicationServerKey(sub, keyBytes) {
    try {
        const current = sub?.options?.applicationServerKey;
        if (!current || !keyBytes) return false;
        const bytes = current instanceof ArrayBuffer
            ? new Uint8Array(current)
            : ArrayBuffer.isView(current)
                ? new Uint8Array(current.buffer, current.byteOffset, current.byteLength)
                : null;
        if (!bytes || bytes.length !== keyBytes.length) return false;
        let diff = 0;
        for (let i = 0; i < bytes.length; i++) diff |= bytes[i] ^ keyBytes[i];
        return diff === 0;
    } catch (_) {
        return false;
    }
}

export async function subscribeWebPush() {
    if (!isWebPushSupported()) return { ok: false, reason: "unsupported" };
    try {
        // 1. Permission
        let perm = Notification.permission;
        if (perm === "default") perm = await Notification.requestPermission();
        if (perm !== "granted") return { ok: false, reason: "denied" };

        // 2. Service worker
        const reg = await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;

        // 3. Fetch VAPID public key first, so an existing subscription
        //    can be checked against the current (post-rotation) key.
        const { data } = await api.get("/push/web/vapid-public-key");
        const vapid = typeof data?.public_key === "string"
            ? data.public_key.trim() : "";
        if (!vapid || vapid.length > 128
            || !/^[A-Za-z0-9_-]+={0,2}$/.test(vapid) ||
            vapid.replace(/=+$/, "").length % 4 === 1) {
            return { ok: false, reason: "no_vapid_key" };
        }
        // A VAPID public key is a 65-byte uncompressed P-256 point:
        // anything else (huge or wrong-length server value) fails
        // closed before PushManager is ever called.
        let applicationServerKey;
        try {
            applicationServerKey = urlBase64ToUint8Array(vapid);
        } catch (_) {
            return { ok: false, reason: "no_vapid_key" };
        }
        if (applicationServerKey.length !== 65) {
            return { ok: false, reason: "no_vapid_key" };
        }

        // 4. Existing subscription? Keep it only if it is bound to the
        //    current key; a stale-key subscription is dropped and
        //    recreated so rotation actually reaches this browser.
        let sub = await reg.pushManager.getSubscription();
        let rotated = false;
        if (sub && sameApplicationServerKey(sub, applicationServerKey)) {
            await api.post("/push/web/subscribe", {
                ...subToJSON(sub),
                user_agent: boundedUserAgent(),
            });
            return { ok: true, alreadySubscribed: true };
        }
        if (sub) {
            rotated = true;
            try { await api.post("/push/web/unsubscribe", subToJSON(sub)); } catch (_) {}
            try { await sub.unsubscribe(); } catch (_) {}
        }

        sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
        });

        await api.post("/push/web/subscribe", {
            ...subToJSON(sub),
            user_agent: boundedUserAgent(),
        });
        return { ok: true, alreadySubscribed: false, rotated };
    } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[webpush] subscribe failed", e);
        return { ok: false, reason: reasonOf(e) };
    }
}

export async function unsubscribeWebPush() {
    if (!isWebPushSupported()) return { ok: false };
    try {
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        if (!reg) return { ok: true };
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
            try { await api.post("/push/web/unsubscribe", subToJSON(sub)); } catch (_) {}
            await sub.unsubscribe();
        }
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: reasonOf(e) };
    }
}

export async function sendTestPush() {
    try {
        await api.post("/push/test");
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: reasonOf(e) };
    }
}
