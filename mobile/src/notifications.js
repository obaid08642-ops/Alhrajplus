import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import * as Linking from "expo-linking";
import { Platform } from "react-native";
import Constants from "expo-constants";
import api from "./api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colors } from "./theme";

const PUSH_TOKEN_KEY = "hp_expo_push_token";

// Notification URLs are untrusted input: a malformed % escape makes
// decodeURIComponent throw URIError and kills routing. Fall back to the
// raw captured value (the target screen/server validates it).
function safeDecode(value) {
    try { return decodeURIComponent(value); } catch (_) { return value; }
}

// SDK 53+ exposes new banner/list iOS keys. Set them ALL so the OS shows
// the alert and plays sound both in the foreground AND when the app is
// fully closed (cold start).
Notifications.setNotificationHandler({
    handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        // iOS 14+ — present as banner + list entry.
        shouldShowBanner: true,
        shouldShowList: true,
    }),
});

/**
 * Route a tapped notification → navigate to the listing/chat/etc.
 * Backend always includes `url` in the payload (e.g. "/listing/abc",
 * "/chat?to=xyz"). We open it via the harajplus:// scheme so deep-link
 * handlers inside the app pick it up.
 */
let _navigationRef = null;
let _pendingNotificationUrl = null;
export function setNotificationNavigationRef(ref) {
    _navigationRef = ref;
    // Cold-start responses can arrive before NavigationContainer.onReady.
    // Replay the last pending route once the navigator is able to navigate.
    if (_navigationRef?.navigate && _pendingNotificationUrl) {
        const pending = _pendingNotificationUrl;
        _pendingNotificationUrl = null;
        routeFromUrl(pending);
    }
}

// Lightweight pub/sub so UI badges can refresh on every incoming push without
// each consumer setting up its own Notifications.addNotificationReceivedListener.
const _notifyListeners = new Set();
export function onNotificationReceived(cb) {
    _notifyListeners.add(cb);
    return () => _notifyListeners.delete(cb);
}
function _emitReceived(notif) {
    for (const cb of _notifyListeners) {
        try { cb(notif); } catch (_) { /* noop */ }
    }
}

function notificationUrlFromData(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    const payload = data.payload && typeof data.payload === "object" ? { ...data.payload, ...data } : data;
    return payload.route || payload.url || payload.deep_link || payload.link || "";
}

export function routeFromUrl(url) {
    // Push/notification payload fields are untyped backend JSON; a
    // non-string route/url would throw on url.startsWith below.
    if (typeof url !== "string" || !url) return;
    // Backend normally sends a relative path; tolerate absolute frontend URLs too.
    try {
        if (/^https?:\/\//i.test(url)) url = new URL(url).pathname + new URL(url).search;
    } catch (_) {}
    if (!url.startsWith("/")) url = `/${url}`;
    // A terminated-app notification may be processed before onReady. Keep the
    // route instead of falling back to Linking.openURL and losing navigation.
    if (!_navigationRef?.navigate) {
        _pendingNotificationUrl = url;
        return;
    }
    // Listing detail, including comment deep-links.
    let m = url.match(/^\/listing\/([^/?#]+)/);
    if (m && _navigationRef?.navigate) {
        const params = new URLSearchParams(url.split("?")[1]?.split("#")[0] || "");
        const isComments = /(?:#comments|[?&](?:focus|section)=comments)/i.test(url);
        const isQuestions = /(?:#questions|[?&](?:focus|section)=questions)/i.test(url);
        _navigationRef.navigate("ListingDetail", { id: m[1], focus: isQuestions ? "questions" : (isComments ? "comments" : undefined), commentId: params.get("comment") || undefined, questionId: params.get("question") || undefined, fromNotification: true });
        return;
    }
    // Seller profile
    m = url.match(/^\/seller\/([^/?#]+)/);
    if (m && _navigationRef?.navigate) { _navigationRef.navigate("SellerProfile", { sellerId: m[1] }); return; }
    // Chat
    m = url.match(/^\/chat(?:\?([^#]+))?/);
    if (m && _navigationRef?.navigate) {
        const params = new URLSearchParams(m[1] || "");
        const to = params.get("to");
        const convo = params.get("convo") || params.get("conversation_id");
        const listing = params.get("listing");
        const callId = params.get("call_id");
        const callerName = params.get("caller_name");
        _navigationRef.navigate("Chat", { ...(to ? { to } : {}), ...(convo ? { convo } : {}), ...(listing ? { listing_id: listing } : {}), ...(callId ? { call_id: callId } : {}), ...(callerName ? { caller_name: callerName } : {}), fromNotification: true });
        return;
    }
    if (url === "/notifications" || url.startsWith("/notifications?")) {
        _navigationRef.navigate("Notifications");
        return;
    }
    if (url === "/saved-searches" || url.startsWith("/saved-searches?")) {
        _navigationRef.navigate("SavedSearches");
        return;
    }
    // Reels / stories — Reels is a tab nested inside Main.
    if (url === "/reels" || url.startsWith("/reels?") || url === "/stories" || url.startsWith("/stories?")) {
        _navigationRef.navigate("Main", { screen: "ReelsTab" });
        return;
    }
    // Auctions, map, offers, and today's deals.
    const topLevelRoutes = [
        ["/auctions", "Auctions"],
        ["/map", "Map"],
        ["/offers", "Offers"],
        ["/deals", "Deals"],
    ];
    const topRoute = topLevelRoutes.find(([prefix]) => url === prefix || url.startsWith(`${prefix}?`));
    if (topRoute) {
        if (topRoute[0] === "/auctions") {
            try {
                const params = new URLSearchParams(url.split("?")[1] || "");
                const listingId = params.get("openBidFor");
                _navigationRef.navigate(topRoute[1], listingId ? { openBidFor: listingId } : undefined);
            } catch (_) { _navigationRef.navigate(topRoute[1]); }
        } else _navigationRef.navigate(topRoute[1]);
        return;
    }
    // Post listing (abandoned-draft reminder)
    if (url === "/post" || url.startsWith("/post?")) {
        if (_navigationRef?.navigate) { _navigationRef.navigate("Post"); return; }
    }
    // Comment notifications without a listing id still land in the comments inbox.
    if (url === "/comments" || url.startsWith("/comments?")) {
        _navigationRef.navigate("Notifications");
        return;
    }
    // Search (abandoned-search reminder) — supports /search?q=... or /c/{category}
    m = url.match(/^\/search(?:\?q=([^&]+))?/);
    if (m && _navigationRef?.navigate) {
        const q = m[1] ? safeDecode(m[1]) : "";
        _navigationRef.navigate("Search", q ? { q } : {});
        return;
    }
    m = url.match(/^\/c\/([^/?#]+)/);
    if (m && _navigationRef?.navigate) {
        _navigationRef.navigate("Search", { category: safeDecode(m[1]) });
        return;
    }
    // Account/digest destinations (periodic digest, listing
    // lifecycle, support, adjacent/trust) — explicit navigate so a
    // cold-start tap never depends on the linking fallback.
    const explicitRoutes = [
        ["/my-listings", "MyListings"], ["/profile", "Main", { screen: "ProfileTab" }],
        ["/adjacent", "Adjacent"], ["/trust", "Trust"],
        ["/wallet", "Wallet"], ["/favorites", "Favorites"],
        ["/price-alerts", "PriceAlerts"], ["/seller-dashboard", "SellerDashboard"],
        ["/my-reports", "MyReports"], ["/calls", "CallHistory"],
        ["/support", "Support"], ["/settings/notifications", "NotifSettings"],
        ["/following", "Following"], ["/categories", "Categories"],
    ];
    for (const [prefix, screen, params] of explicitRoutes) {
        if (url === prefix || url.startsWith(`${prefix}?`) || url.startsWith(`${prefix}/`)) {
            _navigationRef.navigate(screen, params);
            return;
        }
    }
    if (url === "/" || url.startsWith("/?")) {
        _navigationRef.navigate("Main", { screen: "HomeTab" });
        return;
    }
    // Fallback — try built-in deep linking
    Linking.openURL(`harajplus://${url.startsWith("/") ? url.slice(1) : url}`).catch(() => {});
}

let _listenersAttached = false;
function attachListenersOnce() {
    if (_listenersAttached) return;
    _listenersAttached = true;
    // Tap on a foreground/background notification
    Notifications.addNotificationResponseReceivedListener((response) => {
        const data = response?.notification?.request?.content?.data || {};
        const url = notificationUrlFromData(data);
        const payload = data.payload && typeof data.payload === "object" ? { ...data.payload, ...data } : data;
        if (payload?.type === "incoming_call" && payload.call_id) {
            const query = new URLSearchParams({
                to: String(payload.caller_id || ""),
                convo: String(payload.convo_id || payload.conversation_id || ""),
                call_id: String(payload.call_id),
                caller_name: String(payload.caller_name || ""),
            });
            routeFromUrl(`/chat?${query.toString()}`);
            return;
        }
        routeFromUrl(url);
    });
    // Fired the moment a notification arrives — let UI badges refresh live.
    Notifications.addNotificationReceivedListener((notif) => {
        _emitReceived(notif);
    });
    // Cold start — app opened from a notification
    Notifications.getLastNotificationResponseAsync().then((response) => {
        const data = response?.notification?.request?.content?.data || {};
        const url = notificationUrlFromData(data);
        const payload = data.payload && typeof data.payload === "object" ? { ...data.payload, ...data } : data;
        if (payload?.type === "incoming_call" && payload.call_id) {
            const query = new URLSearchParams({
                to: String(payload.caller_id || ""),
                convo: String(payload.convo_id || payload.conversation_id || ""),
                call_id: String(payload.call_id),
                caller_name: String(payload.caller_name || ""),
            });
            routeFromUrl(`/chat?${query.toString()}`);
        } else if (url) routeFromUrl(url);
    }).catch(() => {});
}

// The committed app.json carries a REPLACE_WITH_* placeholder until
// the owner runs `eas init`. Passing it to getExpoPushTokenAsync
// throws on device; detect it (and a missing id) and skip push
// registration cleanly instead of failing every launch.
function validEasProjectId() {
    const projectId =
        Constants.expoConfig?.extra?.eas?.projectId ||
        Constants.easConfig?.projectId;
    if (!projectId || typeof projectId !== "string" ||
        projectId.startsWith("REPLACE_WITH")) {
        return null;
    }
    return projectId;
}

export async function registerForNotifications() {
    try {
        attachListenersOnce();
        if (Platform.OS === "android") {
            // Owner mandate: notifications must play sound + arrive when
            // the app is fully closed. Importance MAX + bypassDnd ensures
            // delivery even in Do Not Disturb mode; sound: "default"
            // explicitly enables audio.
            await Notifications.setNotificationChannelAsync("default", {
                name: "default",
                importance: Notifications.AndroidImportance.MAX,
                vibrationPattern: [0, 250, 250, 250],
                lightColor: colors.brandSky,
                sound: "default",
                bypassDnd: false,
                lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
                enableLights: true,
                enableVibrate: true,
            });
        }

        if (!Device.isDevice) return null; // Push not supported on simulators

        const projectId = validEasProjectId();
        if (!projectId) {
            console.warn("[notifications] EAS projectId not configured " +
                "(placeholder in app.json); skipping push registration");
            return null;
        }

        const { status: existing } = await Notifications.getPermissionsAsync();
        let status = existing;
        if (status !== "granted") {
            const req = await Notifications.requestPermissionsAsync();
            status = req.status;
        }
        if (status !== "granted") return null;

        const tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });

        const expoToken = tokenResp.data;
        if (!expoToken) return null;

        // Remember the token so logout can unregister exactly this device
        // (DELETE /push/unregister?expo_token=...) even if the OS token rotates.
        try { await AsyncStorage.setItem(PUSH_TOKEN_KEY, expoToken); } catch (_) {}
        // Send to backend (auth required)
        try {
            await api.post("/push/register", {
                expo_token: expoToken,
                platform: Platform.OS,
            });
        } catch (e) {
            // ignore — token will be retried next launch
        }
        return expoToken;
    } catch (e) {
        return null;
    }
}

/**
 * Unregister this device's push token for the signed-in user.
 * MUST run while the auth token is still present (before clearToken),
 * otherwise the backend cannot attribute the token to the account.
 * Best-effort: a failure never blocks logout.
 */
export async function unregisterForNotifications() {
    try {
        let expoToken = null;
        try { expoToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY); } catch (_) {}
        if (!expoToken && Device.isDevice) {
            try {
                const projectId = validEasProjectId();
                if (projectId) {
                    const tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });
                    expoToken = tokenResp?.data || null;
                }
            } catch (_) {}
        }
        if (expoToken) {
            try {
                // Body variant keeps the device token out of URLs/logs.
                await api.post("/push/unregister", { expo_token: expoToken });
            } catch (e) {
                const status = e?.response?.status;
                if (status === 404 || status === 405) {
                    await api.delete("/push/unregister", { params: { expo_token: expoToken } });
                } else throw e;
            }
        }
    } catch (_) {
        // Offline / already removed — logout proceeds regardless.
    } finally {
        try { await AsyncStorage.removeItem(PUSH_TOKEN_KEY); } catch (_) {}
    }
}

export async function fireLocalNotification(title, body, data = {}) {
    try {
        await Notifications.scheduleNotificationAsync({
            content: { title, body, data, sound: true },
            trigger: null,
        });
    } catch (_) {}
}
