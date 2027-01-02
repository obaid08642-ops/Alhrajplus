import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import * as Linking from "expo-linking";
import { AppState, Platform } from "react-native";
import Constants from "expo-constants";
import api from "./api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colors } from "./theme";
import {
    showIncomingNativeCall, endNativeCall, subscribeNativeCallEvents,
} from "./calls/nativeCallSystem";
import { OWN_HOSTS } from "./siteConfig";
import { pushRegisterRetryDelayMs } from "./pushPriming";
import { isPublicLinkSection } from "./deepLink";

const PUSH_TOKEN_KEY = "hp_expo_push_token";

// Notification URLs are untrusted input: a malformed % escape makes
// decodeURIComponent throw URIError and kills routing. Fall back to the
// raw captured value (the target screen/server validates it).
function safeDecode(value) {
    try { return decodeURIComponent(value); } catch (_) { return value; }
}

// Bidi overrides / zero-width / control chars in push payloads are a
// spoofing vector (fake caller names, disguised ids); strip them.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
function cleanText(value, max) {
    return typeof value === "string" ? value.replace(UNSAFE_CHARS, "").slice(0, max) : "";
}
function cleanId(value) {
    const id = cleanText(safeDecode(String(value ?? "")), 256).trim();
    return id && !/\s/.test(id) ? id : "";
}
function scalarText(value, max) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    return cleanText(String(value), max).trim();
}
function safeField(obj, key) {
    try { return obj && typeof obj === "object" ? obj[key] : undefined; }
    catch (_) { return undefined; }
}

// SDK 53+ exposes new banner/list iOS keys. Set them ALL so the OS shows
// the alert and plays sound both in the foreground AND when the app is
// fully closed (cold start).
try {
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
} catch (_) { /* unsupported environment: routing still works */ }

/**
 * Route a tapped notification → navigate to the listing/chat/etc.
 * Backend always includes `url` in the payload (e.g. "/listing/abc",
 * "/chat?to=xyz"). We open it via the shaary:// scheme so deep-link
 * handlers inside the app pick it up.
 */
let _navigationRef = null;
let _pendingNotificationUrl = null;
let _browseCountrySwitcher = null;
// App registers its browse-country setter here (same pattern as the
// navigation ref): a push naming a public surface in another
// country (/eg/listing/…) must switch browsing before navigating,
// or the screen fetches under the stored market and 404s. Account
// surfaces never move browsing (account country scopes them).
export function setNotificationCountrySwitcher(fn) {
    _browseCountrySwitcher = typeof fn === "function" ? fn : null;
}
function navNavigate() {
    try {
        return typeof _navigationRef?.navigate === "function"
            ? _navigationRef.navigate.bind(_navigationRef) : null;
    } catch (_) { return null; }
}
export function setNotificationNavigationRef(ref) {
    _navigationRef = ref || null;
    // Cold-start responses can arrive before NavigationContainer.onReady.
    // Replay the last pending route once the navigator is able to navigate.
    if (navNavigate() && _pendingNotificationUrl) {
        const pending = _pendingNotificationUrl;
        _pendingNotificationUrl = null;
        routeFromUrl(pending);
    }
}

// Lightweight pub/sub so UI badges can refresh on every incoming push without
// each consumer setting up its own Notifications.addNotificationReceivedListener.
const _notifyListeners = new Set();
export function onNotificationReceived(cb) {
    if (typeof cb !== "function") return () => {};
    if (_notifyListeners.size >= 100 && !_notifyListeners.has(cb)) return () => {};
    _notifyListeners.add(cb);
    return () => _notifyListeners.delete(cb);
}
function _emitReceived(notif) {
    for (const cb of [..._notifyListeners]) {
        try { cb(notif); } catch (_) { /* noop */ }
    }
}

function payloadField(raw, key) {
    const direct = safeField(raw, key);
    if (direct !== undefined) return direct;
    const payload = safeField(raw, "payload");
    return safeField(payload, key);
}
function notificationUrlFromData(raw) {
    for (const key of ["route", "url", "deep_link", "link"]) {
        const v = payloadField(raw, key);
        if (typeof v === "string" && v.trim()) return v.slice(0, 2048);
    }
    return "";
}
// Incoming-call push fields: backend sends convo_id + conversation_id
// twins; older/voip payloads may carry only one. Video arrives as
// call_kind/kind="video" or a boolean hasVideo/video flag.
function callHasVideo(data) {
    return payloadField(data, "hasVideo") === true
        || payloadField(data, "video") === true
        || payloadField(data, "call_kind") === "video"
        || payloadField(data, "kind") === "video";
}
function callConvoId(data) {
    return scalarText(payloadField(data, "convo_id")
        || payloadField(data, "conversation_id"), 256);
}
const CALL_CANCEL_TYPES = new Set([
    "call_cancelled", "call_canceled", "call_cancel",
    "incoming_call_cancelled", "incoming_call_canceled",
    "call_ended", "missed_call",
]);
function isCallCancel(data) {
    const type = scalarText(payloadField(data, "type"), 64);
    if (CALL_CANCEL_TYPES.has(type)) return true;
    const state = scalarText(payloadField(data, "state")
        || payloadField(data, "status"), 64);
    return type === "incoming_call"
        && ["cancelled", "canceled", "ended", "missed", "rejected"]
            .includes(state);
}
function safeNavigate(url, screen, params) {
    const navigate = navNavigate();
    if (!navigate) { _pendingNotificationUrl = url; return false; }
    try {
        navigate(screen, params);
        return true;
    } catch (_) {
        // Navigator not ready / screen missing: keep for replay on
        // the next setNotificationNavigationRef instead of crashing.
        _pendingNotificationUrl = url;
        return false;
    }
}

export function routeFromUrl(rawUrl) {
    // Push/notification payload fields are untyped backend JSON; a
    // non-string route/url would throw on url.startsWith below.
    if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl.length > 2048) return false;
    let url = rawUrl.trim().replace(UNSAFE_CHARS, "").replace(/\\/g, "/");
    // Backend normally sends a relative path; tolerate absolute frontend URLs too.
    try {
        if (/^shaary:\/\//i.test(url)) {
            // Own custom scheme: the first
            // segment rides in the host slot (shaary://chat/{id}).
            const parsed = new URL(url);
            const host = parsed.hostname.toLowerCase();
            if (!host) return false;
            url = `/${host}${parsed.pathname}${parsed.search}${parsed.hash}`;
        } else if (/^https?:\/\//i.test(url) || url.startsWith("//")) {
            const parsed = new URL(url.startsWith("//") ? `https:${url}` : url);
            // A push payload naming a foreign host must never route
            // as if it were ours (phishing-shaped deep links).
            if (!OWN_HOSTS.includes(parsed.hostname.toLowerCase())) {
                return false;
            }
            url = parsed.pathname + parsed.search + parsed.hash;
        } else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(url)) {
            return false; // foreign scheme in a push payload: never route it
        }
    } catch (_) { return false; }
    if (!url.startsWith("/")) url = `/${url}`;
    url = url.replace(/^\/+/, "/");
    // Canonical country-prefixed form (/sa/listing/…, /eg/chat?…):
    // capture the supported {cc} segment (never silently discard
    // it) and strip it so the matchers below see the bare section.
    let linkCountry = null;
    const ccPrefix = url.match(/^\/(sa|ae|kw|qa|bh|om|eg)(?=\/[a-z])/i);
    if (ccPrefix) {
        linkCountry = ccPrefix[1].toUpperCase();
        url = url.slice(ccPrefix[0].length);
    }
    // A ?country_code= naming a different country than the prefix
    // is a conflict: reject rather than open under either guess
    // (same rule as parseDeepLink).
    try {
        const query = new URLSearchParams(url.split("?")[1]?.split("#")[0] || "");
        const named = ["country", "country_code", "cc"]
            .flatMap((n) => query.getAll(n)).map((v) => v.toUpperCase());
        if (new Set(named).size > 1) return false;
        if (named.length) {
            if (!/^(SA|AE|KW|QA|BH|OM|EG)$/.test(named[0])) return false;
            if (linkCountry && linkCountry !== named[0]) return false;
            linkCountry = named[0];
        }
    } catch (_) { return false; }
    if (linkCountry && _browseCountrySwitcher) {
        const section = url.split(/[/?#]/).filter(Boolean)[0] || "";
        if (isPublicLinkSection(section)) {
            try { _browseCountrySwitcher(linkCountry, { source: "link" }); }
            catch (_) {}
        }
    }
    if (!/#(comments|questions)\b/i.test(url)) url = url.split("#")[0];
    // A terminated-app notification may be processed before onReady. Keep the
    // route instead of falling back to Linking.openURL and losing navigation.
    if (!navNavigate()) {
        // Replay the RAW url: the stripped form has already lost
        // its country prefix, and the switcher may not have been
        // registered yet on a cold start.
        _pendingNotificationUrl = rawUrl;
        return false;
    }
    // Listing detail, including comment deep-links.
    let m = url.match(/^\/listing\/([^/?#]+)/);
    if (m) {
        const params = new URLSearchParams(url.split("?")[1]?.split("#")[0] || "");
        const isComments = /(?:#comments|[?&](?:focus|section)=comments)/i.test(url);
        const isQuestions = /(?:#questions|[?&](?:focus|section)=questions)/i.test(url);
        const listingId = cleanId(m[1]);
        if (!listingId) return false;
        safeNavigate(url, "ListingDetail", { id: listingId, focus: isQuestions ? "questions" : (isComments ? "comments" : undefined), commentId: cleanId(params.get("comment")) || undefined, questionId: cleanId(params.get("question")) || undefined, fromNotification: true });
        return;
    }
    // Seller profile
    m = url.match(/^\/seller\/([^/?#]+)/);
    if (m) {
        const sellerId = cleanId(m[1]);
        if (!sellerId) return false;
        safeNavigate(url, "SellerProfile", { sellerId });
        return true;
    }
    // Legacy backend deep link /chat/<convoId> (every chat-message
    // and missed-call push before the contract fix): open that
    // exact thread instead of falling through to an unmapped
    // shaary://chat/<id> that navigated nowhere.
    m = url.match(/^\/chat\/([^/?#]+)(?:\?([^#]+))?$/);
    if (m) {
        const convo = cleanId(m[1]);
        const params = new URLSearchParams(m[2] || "");
        const callId = cleanId(params.get("call_id"));
        if (!convo) return false;
        const video = params.get("video") === "1";
        safeNavigate(url, "Chat", { convo, ...(callId ? { call_id: callId } : {}), ...(video ? { video: true } : {}), fromNotification: true });
        return true;
    }
    // Legacy seller-demand CTA /sell?... -> the real Post screen.
    if (url === "/sell" || url.startsWith("/sell?")) {
        safeNavigate(url, "Post"); return true;
    }
    // Chat
    m = url.match(/^\/chat(?:\?([^#]+))?$/);
    if (m) {
        const params = new URLSearchParams(m[1] || "");
        const to = cleanId(params.get("to"));
        const convo = cleanId(params.get("convo") || params.get("conversation_id"));
        const listing = cleanId(params.get("listing"));
        const callId = cleanId(params.get("call_id"));
        const callerName = cleanText(params.get("caller_name") || "", 128).trim();
        const video = params.get("video") === "1" || params.get("hasVideo") === "1";
        const autoAccept = params.get("auto_accept") === "1";
        safeNavigate(url, "Chat", { ...(to ? { to } : {}), ...(convo ? { convo } : {}), ...(listing ? { listing_id: listing } : {}), ...(callId ? { call_id: callId } : {}), ...(callerName ? { caller_name: callerName } : {}), ...(video ? { video: true } : {}), ...(autoAccept && callId ? { auto_accept: true } : {}), fromNotification: true });
        return true;
    }
    if (url === "/notifications" || url.startsWith("/notifications?")) {
        safeNavigate(url, "Notifications");
        return;
    }
    if (url === "/saved-searches" || url.startsWith("/saved-searches?")) {
        safeNavigate(url, "SavedSearches");
        return;
    }
    // Reels / stories — Reels is a tab nested inside Main.
    if (url === "/reels" || url.startsWith("/reels?") || url === "/stories" || url.startsWith("/stories?")) {
        safeNavigate(url, "Main", { screen: "ReelsTab" });
        return;
    }
    // Deal-receipt QR link shaary://deal-receipt/{id}?code={code}:
    // land on the deal-tools tab with receipt + code prefilled so
    // the counterparty only confirms (never auto-confirms).
    m = url.match(/^\/deal-receipt\/([^/?#]+)(?:\?([^#]+))?$/);
    if (m) {
        const receiptId = cleanId(m[1]);
        if (!receiptId) return false;
        const code = cleanId(new URLSearchParams(m[2] || "").get("code"));
        safeNavigate(url, "Adjacent", {
            tab: "dealtools", dealReceiptId: receiptId,
            ...(code ? { dealReceiptCode: code } : {}),
        });
        return true;
    }
    // Free section (workers s32b deepLink "/free"): explicit, not
    // dependent on the Linking fallback resolving the tab config.
    if (url === "/free" || url.startsWith("/free?")) {
        safeNavigate(url, "FreeSection"); return true;
    }
    // Admin is web-only by parity decision: a moderation push tap
    // must open the web admin, not a shaary://admin link no screen
    // owns (previously a dead tap for admins on mobile).
    if (url === "/admin" || url.startsWith("/admin?") || url.startsWith("/admin/")) {
        try {
            const p = Linking.openURL(`https://www.shaary.net${url}`);
            if (p && typeof p.catch === "function") p.catch(() => {});
        } catch (_) { /* noop */ }
        return true;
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
                const listingId = cleanId(params.get("openBidFor"));
                safeNavigate(url, topRoute[1], listingId ? { openBidFor: listingId } : undefined);
            } catch (_) { safeNavigate(url, topRoute[1]); }
        } else safeNavigate(url, topRoute[1]);
        return;
    }
    // Post listing: demand/seller notifications heal to
    // /post?category=&sub=&q=, abandoned-draft to /post?draft=,
    // edit links to /post?edit=, reels to /post?video=1. Dropping
    // the query (previous behaviour) lost the exact preselection /
    // draft the tap promised (web fixed the form side in #737).
    if (url === "/post" || url.startsWith("/post?")) {
        try {
            const params = new URLSearchParams(url.split("?")[1] || "");
            const out = {};
            const category = cleanId(params.get("category"));
            const sub = cleanId(params.get("sub"));
            const q = cleanText(params.get("q") || "", 200).trim();
            const draft = cleanId(params.get("draft"));
            const edit = cleanId(params.get("edit"));
            if (category) out.category = category;
            if (sub) out.sub = sub;
            if (q) out.q = q;
            if (draft) out.draft = draft;
            if (edit) out.editId = edit;
            if (params.get("video") === "1") out.video = true;
            safeNavigate(url, "Post", Object.keys(out).length ? out : undefined);
        } catch (_) { safeNavigate(url, "Post"); }
        return true;
    }
    // Shared-collection invite tap: SellerTools owns the explicit
    // join press; forward id + invite token, never auto-join.
    m = url.match(/^\/collections\/([^/?#]+)(?:\?([^#]+))?$/);
    if (m) {
        const collectionId = cleanId(m[1]);
        if (!collectionId) return false;
        const invite = cleanId(new URLSearchParams(m[2] || "").get("invite"));
        safeNavigate(url, "SellerTools", {
            collectionId,
            ...(invite && invite.length >= 16 ? { collectionInvite: invite } : {}),
        });
        return true;
    }
    // Comment notifications without a listing id still land in the comments inbox.
    if (url === "/comments" || url.startsWith("/comments?")) {
        safeNavigate(url, "Notifications");
        return;
    }
    // Search (abandoned-search reminder) — supports /search?q=... or /c/{category}
    m = url.match(/^\/search(?:\?([^#]+))?$/);
    if (m) {
        const q = cleanText(new URLSearchParams(m[1] || "").get("q") || "", 256).trim();
        safeNavigate(url, "Search", q ? { q } : {});
        return true;
    }
    m = url.match(/^\/c\/([^/?#]+)/);
    if (m) {
        const category = cleanId(m[1]);
        if (!category) return false;
        safeNavigate(url, "Search", { category });
        return true;
    }
    // S13: support ticket deep link opens THAT ticket (was: list).
    m = url.match(/^\/support\/([^/?#]+)/);
    if (m) {
        const ticketId = cleanId(m[1]);
        if (!ticketId) return false;
        safeNavigate(url, "SupportTicketDetail", { ticketId });
        return true;
    }
    if (url === "/ban-appeal" || url.startsWith("/ban-appeal?")) {
        safeNavigate(url, "BanAppeal");
        return true;
    }
    // Account/digest destinations (periodic digest, listing
    // lifecycle, support, adjacent/trust) — explicit navigate so a
    // cold-start tap never depends on the linking fallback.
    const explicitRoutes = [
        ["/my-listings", "MyListings"], ["/profile", "Main", { screen: "ProfileTab" }],
        ["/coins", "Coins"], ["/referral", "Coins"], ["/wallet", "Coins"],
        ["/adjacent", "Adjacent"], ["/trust", "Trust"],
        ["/favorites", "Favorites"],
        ["/price-alerts", "PriceAlerts"], ["/seller-dashboard", "SellerDashboard"],
        ["/my-reports", "MyReports"], ["/calls", "CallHistory"],
        ["/support", "Support"], ["/settings/notifications", "NotifSettings"],
        ["/following", "Following"], ["/categories", "Categories"],
        ["/my-cars", "MyCars"], ["/my-applications", "MyApplications"],
        ["/watchlist", "Watchlist"], ["/hidden-listings", "HiddenListings"],
        ["/verify-seller", "VerifySeller"], ["/buy-requests", "BuyRequests"],
        ["/seller-tools", "SellerTools"], ["/viewings", "Viewings"],
        ["/trust-transparency", "Trust", { tab: "transparency" }],
    ];
    if (url === "/buy-requests" || url.startsWith("/buy-requests?")) {
        const params = new URLSearchParams(url.split("?")[1] || "");
        const request = cleanId(params.get("request"));
        safeNavigate(url, "BuyRequests", request ? { request } : undefined);
        return true;
    }
    if (url === "/compare" || url.startsWith("/compare?")) {
        const params = new URLSearchParams(url.split("?")[1] || "");
        const ids = (params.get("ids") || "").split(",").map(cleanId).filter(Boolean).slice(0, 4).join(",");
        const cc = (params.get("country_code") || "").toUpperCase();
        safeNavigate(url, "Compare", ids ? { ids, ...( /^[A-Z]{2}$/.test(cc) ? { country_code: cc } : {}) } : undefined);
        return true;
    }
    for (const [prefix, screen, params] of explicitRoutes) {
        if (url === prefix || url.startsWith(`${prefix}?`) || url.startsWith(`${prefix}/`)) {
            safeNavigate(url, screen, params);
            return;
        }
    }
    if (url === "/" || url.startsWith("/?")) {
        safeNavigate(url, "Main", { screen: "HomeTab" });
        return;
    }
    // Fallback — try built-in deep linking
    try {
        const p = Linking.openURL(`shaary://${url.slice(1)}`);
        if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (_) { /* noop */ }
    return true;
}

const _handledResponses = new Map();
function handleNotificationResponse(response) {
    // Opening the app from a notification clears the iOS badge;
    // nothing else ever reset it, so the count only grew.
    try {
        const bp = Notifications.setBadgeCountAsync?.(0);
        if (bp && typeof bp.catch === "function") bp.catch(() => {});
    } catch (_) { /* badge unsupported: routing still works */ }
    try {
        const request = safeField(safeField(response, "notification"), "request");
        const data = safeField(safeField(request, "content"), "data") || {};
        const identifier = scalarText(safeField(request, "identifier"), 256);
        let target = "";
        if (isCallCancel(data)) {
            // Caller hung up / call already ended: kill any native
            // ringing UI and open the thread (or call history)
            // WITHOUT a call_id, so no dead call is re-rung.
            const cancelId = scalarText(payloadField(data, "call_id"), 256);
            if (cancelId && !/\s/.test(cancelId)) {
                try { endNativeCall(cancelId, "remote"); } catch (_) {}
            }
            const convo = callConvoId(data);
            target = convo && !/\s/.test(convo)
                ? `/chat?${new URLSearchParams({ convo }).toString()}`
                : "/calls";
        } else if (payloadField(data, "type") === "incoming_call") {
            const callId = scalarText(payloadField(data, "call_id"), 256);
            if (callId && !/\s/.test(callId)) {
                const query = new URLSearchParams({
                    to: scalarText(payloadField(data, "caller_id"), 256),
                    convo: callConvoId(data),
                    call_id: callId,
                    caller_name: cleanText(scalarText(payloadField(data, "caller_name"), 128), 128),
                    ...(callHasVideo(data) ? { video: "1" } : {}),
                });
                target = `/chat?${query.toString()}`;
            }
        }
        if (!target) target = notificationUrlFromData(data);
        if (!target) return;
        if (identifier) {
            // The same tap can surface via both the response listener
            // and getLastNotificationResponseAsync on cold start.
            const key = `${identifier}|${target}`;
            const now = Date.now();
            if (now - (_handledResponses.get(key) || 0) < 10000) return;
            _handledResponses.set(key, now);
            if (_handledResponses.size > 20) {
                _handledResponses.delete(_handledResponses.keys().next().value);
            }
        }
        routeFromUrl(target);
    } catch (_) { /* a malformed push must never crash the listener */ }
}
// Global CallKit/ConnectionService answer/end handling. The chat
// screen only subscribes while its thread is mounted, so answering
// from the system UI with the app on any other screen (or cold)
// used to do nothing. Answer navigates to Chat with the knownCalls
// payload (+auto_accept so the recovered ringing call is accepted
// server-side, not re-rung); end rejects a still-ringing incoming
// call on the server. Answered/connected/outgoing calls are left
// to the chat screen's hangup path — a global reject there could
// kill a live call.
const _globalEndHandled = new Map();
function inChatSurface() {
    try {
        const route = _navigationRef?.getCurrentRoute?.();
        return route?.name === "Chat" || route?.name === "ChatTab";
    } catch (_) { return false; }
}
function attachGlobalNativeCallHandler() {
    try {
        subscribeNativeCallEvents((event) => {
            try {
                const callId = scalarText(event?.callId, 256);
                if (!callId || /\s/.test(callId)) return;
                const call = event?.call && typeof event.call === "object"
                    ? event.call : {};
                const payload = call.payload && typeof call.payload === "object"
                    ? call.payload : {};
                if (event.type === "answer") {
                    const query = new URLSearchParams({
                        to: scalarText(payload.to, 256),
                        convo: scalarText(payload.convo_id
                            || payload.conversation_id, 256),
                        call_id: callId,
                        caller_name: cleanText(scalarText(
                            payload.caller_name || call.callerName, 128), 128),
                        ...(call.hasVideo === true || payload.hasVideo === true
                            ? { video: "1" } : {}),
                        // Already inside a chat surface: its own
                        // subscriber accepts; auto_accept here would
                        // double-post accept from a second instance.
                        ...(inChatSurface() ? {} : { auto_accept: "1" }),
                    });
                    routeFromUrl(`/chat?${query.toString()}`);
                } else if (event.type === "end") {
                    if (call.direction !== "incoming"
                        || call.answered === true
                        || call.connected === true) return;
                    const now = Date.now();
                    if (now - (_globalEndHandled.get(callId) || 0) < 30000) return;
                    _globalEndHandled.set(callId, now);
                    if (_globalEndHandled.size > 20) {
                        _globalEndHandled.delete(
                            _globalEndHandled.keys().next().value);
                    }
                    // Best-effort: signed-out/expired sessions and
                    // already-terminal calls fail server-side and
                    // are swallowed; the caller still sees the
                    // call end via the ringing timeout sweep.
                    Promise.resolve(api.post(
                        `/voice/calls/${encodeURIComponent(callId)}/respond`,
                        { action: "reject" })).catch(() => {});
                }
            } catch (_) { /* native event must never crash JS */ }
        });
    } catch (_) { /* web/no native module: in-app UI only */ }
}
let _listenersAttached = false;
function attachListenersOnce() {
    if (_listenersAttached) return;
    attachGlobalNativeCallHandler();
    // Tap on a foreground/background notification
    Notifications.addNotificationResponseReceivedListener(handleNotificationResponse);
    // Fired the moment a notification arrives — let UI badges refresh live.
    Notifications.addNotificationReceivedListener((notif) => {
        _emitReceived(notif);
        // Incoming-call push while JS is alive (foreground/background):
        // raise the native CallKit/ConnectionService UI, not just a
        // banner. A killed app still needs VoIP PushKit (iOS) /
        // FCM data + full-screen intent (Android) — owner credentials.
        try {
            const data = safeField(safeField(safeField(notif, "request"),
                "content"), "data") || {};
            if (isCallCancel(data)) {
                // Remote cancel while CallKit/ConnectionService is
                // ringing: dismiss the native UI, never leave a
                // ghost call ringing after the caller hung up.
                const cancelId = scalarText(payloadField(data, "call_id"), 256);
                if (cancelId && !/\s/.test(cancelId)) {
                    endNativeCall(cancelId, "remote");
                }
            } else if (payloadField(data, "type") === "incoming_call") {
                const callId = scalarText(payloadField(data, "call_id"), 256);
                if (callId && !/\s/.test(callId)) {
                    const callerName = cleanText(scalarText(
                        payloadField(data, "caller_name"), 128), 128)
                        || "Shaary";
                    const hasVideo = callHasVideo(data);
                    showIncomingNativeCall({
                        callId,
                        callerName,
                        handle: "Shaary",
                        hasVideo,
                        payload: {
                            to: scalarText(payloadField(data, "caller_id"), 256),
                            convo_id: callConvoId(data),
                            call_id: callId,
                            caller_name: callerName,
                            hasVideo,
                        },
                    }).catch(() => {});
                }
            }
        } catch (_) { /* banner remains the fallback */ }
    });
    // Push-token rotation: APNs/FCM can rotate the device token
    // while the app lives; without this the backend keeps pushing
    // to the dead token until the next cold launch re-registers.
    // Only re-bind when a previous registration exists (a signed-in
    // session registered this device) so a rotation during/after
    // logout never re-binds the device to a signed-out account;
    // the next login's registerForNotifications covers that case.
    try {
        Notifications.addPushTokenListener?.(async (tokenResp) => {
            try {
                // tokenResp.data is the RAW APNs/FCM device token,
                // not an Expo token: registering it as token_kind
                // "expo" poisons the backend row (Expo transport
                // can never deliver to it). Re-fetch the Expo token
                // for the rotated device token instead.
                if (!validPushToken(tokenResp?.data)) return;
                const gen = pushGeneration;
                const current = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
                if (!current) return; // signed out: next login registers
                const projectId = validEasProjectId();
                if (!projectId || !Device.isDevice) return;
                const expoResp = await Notifications
                    .getExpoPushTokenAsync({ projectId });
                const expoToken = expoResp?.data;
                if (!validPushToken(expoToken) || expoToken === current) return;
                if (gen !== pushGeneration) return; // logout raced us
                await api.post("/push/register", {
                    expo_token: expoToken,
                    platform: Platform.OS,
                    token_kind: "expo",
                });
                if (gen !== pushGeneration) return; // logout raced us
                // Only overwrite the stored key AFTER the backend
                // accepted the new token: on any failure above the
                // old key stays, so logout still unregisters the
                // token the backend actually holds and the next
                // launch/rotation retries the swap.
                await AsyncStorage.setItem(PUSH_TOKEN_KEY, expoToken);
            } catch (_) { /* next launch re-registers */ }
        });
    } catch (_) { /* older runtime: launch registration still works */ }
    try {
        AppState.addEventListener("change", (state) => {
            // Returning to foreground is the natural retry moment
            // (connectivity often restored with it); only when a
            // registration already failed this session.
            if (state === "active" && pushRetryPending) {
                if (pushRetryTimer) { clearTimeout(pushRetryTimer); pushRetryTimer = null; }
                registerForNotifications();
            }
        });
    } catch (_) { /* foreground retry is best-effort */ }
    _listenersAttached = true;
    // Cold start — app opened from a notification
    try {
        const p = Notifications.getLastNotificationResponseAsync();
        if (p && typeof p.then === "function") p.then(handleNotificationResponse).catch(() => {});
    } catch (_) { /* noop */ }
}

// No EAS projectId is committed (S26): it arrives from the owner's
// real EAS project via EXPO_PUBLIC_EAS_PROJECT_ID / eas init, or it
// stays absent. A placeholder passed to getExpoPushTokenAsync throws
// on device, so anything not UUID-shaped is treated as absent and
// push registration skips cleanly instead of failing every launch.
function validEasProjectId() {
    let projectId;
    try {
        projectId = Constants.expoConfig?.extra?.eas?.projectId
            || Constants.easConfig?.projectId;
    } catch (_) { return null; }
    if (typeof projectId !== "string") return null;
    const id = projectId.trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return null;
    }
    return id;
}
function validPushToken(v) {
    return typeof v === "string" && v.length >= 8 && v.length <= 512
        && !/[\s\u0000-\u001f\u007f]/.test(v);
}
let pushGeneration = 0;
let registerPromise = null;
// In-session registration retry (bounded backoff in pushPriming):
// a transient failure at login must not leave the device
// unregistered until the next cold launch.
let pushRetryAttempt = 0;
let pushRetryTimer = null;
let pushRetryPending = false;
function cancelPushRegisterRetry() {
    pushRetryPending = false;
    pushRetryAttempt = 0;
    if (pushRetryTimer) { clearTimeout(pushRetryTimer); pushRetryTimer = null; }
}
function schedulePushRegisterRetry(gen) {
    if (gen !== pushGeneration) return;
    const delay = pushRegisterRetryDelayMs(pushRetryAttempt);
    if (delay === null) { pushRetryPending = false; return; }
    pushRetryAttempt += 1;
    pushRetryPending = true;
    if (pushRetryTimer) clearTimeout(pushRetryTimer);
    pushRetryTimer = setTimeout(() => {
        pushRetryTimer = null;
        if (gen !== pushGeneration) { pushRetryPending = false; return; }
        registerForNotifications();
    }, delay);
}

export async function getPushPermissionState() {
    try {
        const resp = await Notifications.getPermissionsAsync();
        return {
            status: typeof resp?.status === "string" ? resp.status : "undetermined",
            canAskAgain: resp?.canAskAgain !== false,
        };
    } catch (_) {
        return { status: "undetermined", canAskAgain: true };
    }
}

// Explicit user action only (priming banner / settings): this is the
// one path allowed to fire the OS prompt.
export function requestPushPermissionAndRegister() {
    // Explicit user action starts a fresh bounded retry budget.
    cancelPushRegisterRetry();
    return registerForNotifications({ requestPermission: true });
}

// Android channels must exist before ANY notification can arrive
// (a push naming a never-created channel is silently dropped),
// and the response/received listeners must be bound at startup so
// a guest-session or pre-login tap still routes. Neither needs an
// account: only token registration (below) is login-gated.
let _channelsPromise = null;
function ensureAndroidChannelsOnce() {
    if (!_channelsPromise) {
        _channelsPromise = (async () => {
            if (Platform.OS === "android") {
                // Owner mandate: notifications must play sound + arrive when
                // the app is fully closed. Importance MAX + bypassDnd ensures
                // delivery even in Do Not Disturb mode; sound: "default"
                // explicitly enables audio.
                await Notifications.setNotificationChannelAsync("default", {
                    name: "الإشعارات",
                    importance: Notifications.AndroidImportance.MAX,
                    vibrationPattern: [0, 250, 250, 250],
                    lightColor: colors.primary,
                    sound: "default",
                    bypassDnd: false,
                    // PRIVATE: message/notification text stays hidden
                    // on the lock screen until unlock (the user can
                    // relax this per-channel in Android settings).
                    // Calls below stay PUBLIC so a ringing caller is
                    // identifiable without unlocking.
                    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
                    enableLights: true,
                    enableVibrate: true,
                });
                // Backend sends high-priority call pushes on channelId
                // "shaary_calls"; Android silently drops a notification
                // whose channel was never created, so a closed-app call
                // would never ring. MAX importance + public lockscreen.
                await Notifications.setNotificationChannelAsync("shaary_calls", {
                    name: "المكالمات الصوتية",
                    importance: Notifications.AndroidImportance.MAX,
                    vibrationPattern: [0, 500, 250, 500],
                    lightColor: colors.primary,
                    sound: "default",
                    bypassDnd: true,
                    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
                    enableLights: true,
                    enableVibrate: true,
                });
            }
        })().catch(() => { _channelsPromise = null; });
    }
    return _channelsPromise;
}

export function initNotifications() {
    attachListenersOnce();
    return ensureAndroidChannelsOnce();
}

export function registerForNotifications(options) {
    const mayRequest = Boolean(options && options.requestPermission === true);
    if (registerPromise) return registerPromise;
    const gen = pushGeneration;
    const p = (async () => {
    try {
        await initNotifications();
        if (!Device.isDevice) return null; // Push not supported on simulators

        const projectId = validEasProjectId();
        if (!projectId) {
            console.warn("[notifications] EAS projectId not configured " +
                "(owner: eas init); skipping push registration");
            return null;
        }

        const existingResp = await Notifications.getPermissionsAsync();
        let status = existingResp?.status;
        if (status !== "granted" && mayRequest) {
            const req = await Notifications.requestPermissionsAsync();
            status = req?.status;
        }
        // Not granted and no explicit user action: never fire the OS
        // prompt cold. The priming banner explains the value first.
        if (status !== "granted") return null;

        let tokenResp;
        try {
            tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });
        } catch (_) {
            schedulePushRegisterRetry(gen);
            return null;
        }

        const expoToken = tokenResp?.data;
        if (!validPushToken(expoToken)) { schedulePushRegisterRetry(gen); return null; }
        // Logout/unregister happened while registering: do not save or
        // bind this device token to the (now signed-out) account.
        if (gen !== pushGeneration) return null;

        // Same token already registered recently (quota audit
        // post-757): every cold start re-POSTed /push/register (a
        // D1 write) for an unchanged binding. Logout unregisters
        // and clears the stored token, so a same-token record can
        // only belong to the current account; re-register weekly
        // as a self-heal, and immediately on token rotation.
        try {
            const prevToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
            const prevAt = Number(await AsyncStorage.getItem(
                "hp_expo_push_registered_at"));
            if (prevToken === expoToken && Number.isFinite(prevAt)
                && prevAt <= Date.now()
                && Date.now() - prevAt < 7 * 24 * 60 * 60 * 1000) {
                cancelPushRegisterRetry();
                return expoToken;
            }
        } catch (_) { /* fall through to register */ }
        // Remember the token so logout can unregister exactly this device
        // (DELETE /push/unregister?expo_token=...) even if the OS token rotates.
        try { await AsyncStorage.setItem(PUSH_TOKEN_KEY, expoToken); } catch (_) {}
        // Send to backend (auth required)
        try {
            await api.post("/push/register", {
                expo_token: expoToken,
                platform: Platform.OS,
                token_kind: "expo",
            });
        } catch (e) {
            // Retry inside this session (bounded backoff), not only
            // next launch; the stored token still lets logout
            // unregister exactly what the backend may hold.
            schedulePushRegisterRetry(gen);
            return expoToken;
        }
        try {
            await AsyncStorage.setItem("hp_expo_push_registered_at",
                String(Date.now()));
        } catch (_) {}
        cancelPushRegisterRetry();
        return expoToken;
    } catch (e) {
        return null;
    }
    })();
    registerPromise = p;
    p.then(() => { if (registerPromise === p) registerPromise = null; },
           () => { if (registerPromise === p) registerPromise = null; });
    return p;
}

/**
 * Unregister this device's push token for the signed-in user.
 * MUST run while the auth token is still present (before clearToken),
 * otherwise the backend cannot attribute the token to the account.
 * Best-effort: a failure never blocks logout.
 */
export async function unregisterForNotifications() {
    pushGeneration += 1;
    cancelPushRegisterRetry();
    let expoToken = null;
    try {
        try { expoToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY); } catch (_) {}
        if (!validPushToken(expoToken)) expoToken = null;
        if (!expoToken && Device.isDevice) {
            try {
                const projectId = validEasProjectId();
                if (projectId) {
                    const tokenResp = await Notifications.getExpoPushTokenAsync({ projectId });
                    expoToken = validPushToken(tokenResp?.data) ? tokenResp.data : null;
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
        try {
            const current = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
            if (current === expoToken) await AsyncStorage.removeItem(PUSH_TOKEN_KEY);
            await AsyncStorage.removeItem("hp_expo_push_registered_at");
        } catch (_) {}
    }
}

export async function fireLocalNotification(title, body, data = {}) {
    try {
        const cleanTitle = cleanText(title, 256).trim();
        const cleanBody = cleanText(body, 1024).trim();
        if (!cleanTitle && !cleanBody) return;
        let cleanData = {};
        if (data && typeof data === "object" && !Array.isArray(data)) {
            try {
                const json = JSON.stringify(data);
                if (json && json.length <= 4096 && Object.keys(data).length <= 32) {
                    cleanData = JSON.parse(json);
                }
            } catch (_) { cleanData = {}; }
        }
        await Notifications.scheduleNotificationAsync({
            content: { title: cleanTitle, body: cleanBody, data: cleanData, sound: true },
            trigger: null,
        });
    } catch (_) {}
}
