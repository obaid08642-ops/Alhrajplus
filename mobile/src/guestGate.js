// Hardened 2026-12-24: malformed-id and double-encoded return-route guards.
// Shared guest gate (web + mobile identical logic).
//
// Guests browse freely; an account is required only to publish, contact
// a seller, comment, or reveal a phone number. When a guest attempts a
// gated action the caller sends them to sign-in carrying a return-to
// target, then resumes the original action after authentication
// (return-to-action). This module returns reason codes only — all
// user-visible copy stays in the existing i18n catalogues.

export const GUEST_FREE_ACTIONS = Object.freeze([
    "browse",
    "search",
    "view_listing",
    "view_profile",
    "view_category",
]);

export const GUEST_GATED_ACTIONS = Object.freeze([
    "publish",
    "contact",
    "comment",
    "reveal_number",
    // Journey-other: every gated listing action resumes after
    // sign-in, not only chat/comment/phone. Before this, a guest
    // tapping offer/report/favorite/follow/watch/bid/apply landed
    // back on the listing and had to find and tap the action again.
    "offer",
    "report",
    "favorite",
    "follow",
    "watch",
    "bid",
    "apply",
    "viewing",
    "search_alert",
    // Journey-remaining: reserve/bundle/rental intent must survive
    // sign-in exactly like offer/viewing — before this a guest was
    // dropped back on the listing and had to find the button again.
    "reserve",
    "bundle",
    "rental",
    // Deal-confirm intent resumes after sign-in like reserve/bundle:
    // a guest tapping "confirm final price" returns to the open
    // modal, never to a bare listing they must re-navigate.
    "deal_confirm",
]);

// Aliases used by existing screens map onto the canonical actions.
const ACTION_ALIASES = Object.freeze({
    post_listing: "publish",
    create_listing: "publish",
    chat: "contact",
    message: "contact",
    message_seller: "contact",
    send_message: "contact",
    call: "reveal_number",
    show_phone: "reveal_number",
    add_comment: "comment",
    make_offer: "offer",
    report_listing: "report",
    add_favorite: "favorite",
    favourite: "favorite",
    follow_seller: "follow",
    price_watch: "watch",
    place_bid: "bid",
    apply_job: "apply",
    propose_viewing: "viewing",
    save_search: "search_alert",
    search_save: "search_alert",
    reserve_listing: "reserve",
    request_reserve: "reserve",
    bundle_offer: "bundle",
    request_bundle: "bundle",
    rental_request: "rental",
    request_rental: "rental",
    deal_confirmation: "deal_confirm",
    confirm_deal: "deal_confirm",
});

export const PENDING_ACTION_TTL_MS = 30 * 60 * 1000;

// Guarded field read: caller/context/storage objects with throwing
// getters degrade to undefined instead of crashing the gate.
const field = (obj, key) => {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
};
// A sane wall-clock stamp: negative / absurd-future values are
// malformed config, not a creation time (they made pending actions
// instantly expired or never expiring).
const saneNow = (value) => (typeof value === "number"
    && Number.isFinite(value) && value > 0 && value < 4102444800000
    ? value : Date.now());

export function normalizeGuestAction(action) {
    if (typeof action !== "string" || action.length > 128) return null;
    // Fold "post-listing" / "view listing" spellings to snake_case.
    const key = action.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (GUEST_FREE_ACTIONS.includes(key) || GUEST_GATED_ACTIONS.includes(key)) return key;
    // Own aliases only: ACTION_ALIASES["constructor"] / ["__proto__"]
    // used to return inherited Object members as the "action".
    return Object.prototype.hasOwnProperty.call(ACTION_ALIASES, key)
        ? ACTION_ALIASES[key] : null;
}

// A user object counts as authenticated only with a real id and no
// explicit guest flag; malformed values are treated as guests.
export function isAuthenticated(user) {
    if (!user || typeof user !== "object" || Array.isArray(user)) return false;
    // Guest flags fail closed in every common encoding ("true"/1/"yes"
    // from a JSON payload used to read as authenticated).
    const guestFlag = (v) => v === true || v === 1
        || (typeof v === "string" && v.length <= 16
            && ["true", "yes", "1", "on", "y"].includes(v.trim().toLowerCase()));
    if (guestFlag(field(user, "is_guest")) || guestFlag(field(user, "guest"))) {
        return false;
    }
    const id = field(user, "id") ?? field(user, "user_id");
    if (typeof id === "number") return Number.isSafeInteger(id) && id > 0;
    if (typeof id !== "string" || id.length > 256) return false;
    const trimmed = id.trim();
    return trimmed.length > 0 && trimmed.length <= 128
        && !/[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(trimmed)
        && !["0", "guest", "null", "undefined", "false", "__proto__",
            "constructor", "prototype"].includes(trimmed.toLowerCase());
}

// Only same-app absolute paths may be return targets: no protocol-
// relative "//host", no backslash tricks, no scheme, bounded length.
export function sanitizeReturnTo(value) {
    // Bounded before trimming; encoded separators (/%2f%2fhost,
    // /%5chost), encoded controls (/%09...) and raw control chars
    // must not decode into a protocol-relative or off-app target
    // in a downstream router.
    if (typeof value !== "string" || value.length > 1024) return null;
    const path = value.trim();
    if (!path || path.length > 512) return null;
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null;
    if (/[\s<>"'\u0000-\u001f\u007f]/.test(path)) return null;
    if (/%(2f|5c|00|0[0-9a-f]|1[0-9a-f]|7f)/i.test(path)) return null;
    if (/%2e%2e/i.test(path)) return null;
    // Double-encoded separators/controls (/%252f%252fhost) must not
    // become protocol-relative after a downstream second decode, and
    // raw/encoded dot segments must not normalize to another route.
    if (/%25(2f|5c|00|0[0-9a-f]|1[0-9a-f]|7f)/i.test(path)) return null;
    if (path.split("/").some((seg) => seg === "." || seg === ".."
        || /^(%2e|\.){1,2}$/i.test(seg))) return null;
    // Parity with web: auth screens are never return targets (the
    // sign-in loop), %-encoded unreserved pathname bytes are
    // rejected, and sensitive/nested-returnTo params are stripped
    // instead of carried across the sign-in boundary.
    const pathname = path.split(/[?#]/, 1)[0];
    if (/%(?:2d|2e|30|31|32|33|34|35|36|37|38|39|41|42|43|44|45|46|47|48|49|4a|4b|4c|4d|4e|4f|50|51|52|53|54|55|56|57|58|59|5a|5f|61|62|63|64|65|66|67|68|69|6a|6b|6c|6d|6e|6f|70|71|72|73|74|75|76|77|78|79|7a|7e)/i.test(pathname)) return null;
    const lower = pathname.toLowerCase();
    if (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?(?:login|register|forgot-password|reset-password|verify-email)\/?$/.test(lower)
        || lower === "/auth" || lower.startsWith("/auth/")) return null;
    const q = path.indexOf("?");
    if (q < 0) return path;
    const hashAt = path.indexOf("#", q);
    const query = hashAt >= 0 ? path.slice(q + 1, hashAt) : path.slice(q + 1);
    const hash = hashAt >= 0 ? path.slice(hashAt) : "";
    const kept = query.split("&").filter((pair) => {
        if (!pair) return false;
        const key = pair.split("=")[0].toLowerCase();
        return !["token", "access_token", "refresh_token", "password",
            "secret", "otp", "code", "challenge_id",
            "returnto", "return_to"].includes(key);
    });
    return path.slice(0, q) + (kept.length ? `?${kept.join("&")}` : "") + hash;
}

function cleanContextId(value) {
    // Positive safe integers only: -5 / 1.5 / 1e21 used to be
    // interpolated verbatim into return-to URLs.
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    }
    if (typeof value === "string" && value.length <= 256
            && /^[A-Za-z0-9_-]{1,128}$/.test(value.trim())) {
        const trimmed = value.trim();
        // "0"/"000" and prototype-polluting names are not real ids.
        if (/^0+$/.test(trimmed)
            || ["__proto__", "constructor", "prototype"]
                .includes(trimmed.toLowerCase())) return null;
        return trimmed;
    }
    return null;
}
// A typed money amount (bid / price-watch target) carried across
// sign-in so the guest resumes with their number, not a blank box.
export function cleanPendingAmount(value) {
    const raw = typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : typeof value === "string" && value.length <= 32 ? value.trim() : "";
    if (!/^\d{1,13}(\.\d{1,2})?$/.test(raw)) return null;
    const n = Number(raw);
    return n > 0 && n <= 1000000000000 ? raw : null;
}
function cleanContextText(value, cap) {
    if (typeof value !== "string" || value.length > 1024) return null;
    const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, cap);
    return text || null;
}
// Search-alert context: query + headline filters, so sign-in returns
// to that exact search instead of a blank one.
function searchContextOf(ctx) {
    const out = {};
    const query = cleanContextText(field(ctx, "query") ?? field(ctx, "q"), 200);
    if (query) out.query = query;
    for (const key of ["category", "subcategory"]) {
        const v = cleanContextId(field(ctx, key));
        if (v) out[key] = v;
    }
    const city = cleanContextText(field(ctx, "city"), 120);
    if (city) out.city = city;
    for (const key of ["priceMin", "priceMax"]) {
        const v = cleanPendingAmount(field(ctx, key));
        if (v) out[key] = v;
    }
    const sort = field(ctx, "sort");
    if (typeof sort === "string" && /^[a-z_]{1,32}$/.test(sort)) out.sort = sort;
    return out;
}
// Context objects: records only, every read guarded.
const ctxOf = (context) => (context && typeof context === "object"
    && !Array.isArray(context) ? context : {});

// Default return target per gated action, derived from context ids.
// An explicit sanitized context.returnTo / context.path always wins.
export function buildReturnTo(action, context = {}) {
    const ctx = ctxOf(context);
    const explicit = sanitizeReturnTo(field(ctx, "returnTo") ?? field(ctx, "path"));
    if (explicit) return explicit;
    const listingId = cleanContextId(field(ctx, "listingId") ?? field(ctx, "listing_id"));
    const sellerId = cleanContextId(field(ctx, "sellerId") ?? field(ctx, "seller_id"));
    switch (normalizeGuestAction(action)) {
        case "publish": return "/post";
        // Resume the actual action after sign-in, not just the page:
        // contact lands in the chat thread when the seller is known;
        // comment/reveal carry ?resume= so the listing page reopens
        // the comment box / phone number exactly once.
        case "contact":
            if (listingId && sellerId) return `/chat?to=${sellerId}&listing=${listingId}`;
            return listingId ? `/listing/${listingId}?resume=contact` : "/messages";
        case "comment": return listingId ? `/listing/${listingId}?resume=comment#comments` : "/";
        case "reveal_number": return listingId ? `/listing/${listingId}?resume=reveal_number` : "/";
        case "offer":
        case "report":
        case "favorite":
        case "follow":
        case "watch":
        case "bid":
        case "apply":
        case "viewing":
        case "reserve":
        case "bundle":
        case "rental":
        case "deal_confirm": {
            const act = normalizeGuestAction(action);
            if (!listingId) return "/";
            const amount = (act === "bid" || act === "watch")
                ? cleanPendingAmount(field(ctx, "amount")) : null;
            return `/listing/${listingId}?resume=${act}`
                + (amount ? `&amount=${encodeURIComponent(amount)}` : "");
        }
        case "search_alert": {
            const search = searchContextOf(ctx);
            const params = new URLSearchParams({ resume: "search_alert" });
            if (search.query) params.set("q", search.query);
            if (search.category) params.set("category", search.category);
            if (search.city) params.set("city", search.city);
            return `/search?${params.toString()}`;
        }
        default: return "/";
    }
}

// Decide one action for one user.
// -> { allowed, requiresAuth, action, reason, returnTo }
// Unknown actions fail closed (not allowed, no auth prompt loop).
export function guestGate(action, user, context = {}) {
    const normalized = normalizeGuestAction(action);
    if (!normalized) {
        return { allowed: false, requiresAuth: false, action: null, reason: "unknown_action", returnTo: null };
    }
    if (GUEST_FREE_ACTIONS.includes(normalized)) {
        return { allowed: true, requiresAuth: false, action: normalized, reason: "free", returnTo: null };
    }
    if (isAuthenticated(user)) {
        return { allowed: true, requiresAuth: false, action: normalized, reason: "authenticated", returnTo: null };
    }
    return {
        allowed: false,
        requiresAuth: true,
        action: normalized,
        reason: "account_required",
        returnTo: buildReturnTo(normalized, context),
    };
}

export function canGuestDo(action, user, context = {}) {
    return guestGate(action, user, context).allowed;
}

// Stash the gated action before sending a guest to sign-in so it can
// resume afterwards. Returns null for free/unknown actions.
export function createPendingAction(action, context = {}, now = Date.now()) {
    const normalized = normalizeGuestAction(action);
    if (!normalized || !GUEST_GATED_ACTIONS.includes(normalized)) return null;
    const ctx = ctxOf(context);
    const amount = cleanPendingAmount(field(ctx, "amount"));
    return {
        action: normalized,
        returnTo: buildReturnTo(normalized, ctx),
        listingId: cleanContextId(field(ctx, "listingId") ?? field(ctx, "listing_id")),
        sellerId: cleanContextId(field(ctx, "sellerId") ?? field(ctx, "seller_id")),
        ...(amount ? { amount } : {}),
        ...(normalized === "search_alert" ? searchContextOf(ctx) : {}),
        created_at: saneNow(now),
    };
}

// After sign-in, resolve a stashed pending action. Returns the action
// to resume, or null when still a guest, expired, or malformed.
export function resolvePendingAction(pending, user, now = Date.now()) {
    if (!pending || typeof pending !== "object" || Array.isArray(pending)) return null;
    const normalized = normalizeGuestAction(field(pending, "action"));
    if (!normalized || !GUEST_GATED_ACTIONS.includes(normalized)) return null;
    if (!isAuthenticated(user)) return null;
    const rawCreated = field(pending, "created_at");
    const createdAt = typeof rawCreated === "number"
        && Number.isFinite(rawCreated) && rawCreated > 0 ? rawCreated : null;
    const at = saneNow(now);
    if (createdAt === null || at - createdAt > PENDING_ACTION_TTL_MS || createdAt > at) return null;
    const amount = cleanPendingAmount(field(pending, "amount"));
    return {
        action: normalized,
        returnTo: sanitizeReturnTo(field(pending, "returnTo"))
            || buildReturnTo(normalized, pending),
        listingId: cleanContextId(field(pending, "listingId") ?? field(pending, "listing_id")),
        sellerId: cleanContextId(field(pending, "sellerId") ?? field(pending, "seller_id")),
        ...(amount ? { amount } : {}),
        ...(normalized === "search_alert" ? searchContextOf(pending) : {}),
    };
}

// Storage key shared by the guest-gate stash (Chat screens) and the
// resume-after-login consumers (auth screens, web + mobile).
export const PENDING_ACTION_KEY = "hp_pending_guest_action";

// Parse a stashed pending action from storage. Accepts the JSON string
// written by the stash side or an already-parsed object; anything else
// (corrupt JSON, arrays, primitives) is null so resume fails closed.
const PENDING_FIELDS = ["action", "returnTo", "listingId", "listing_id",
    "sellerId", "seller_id", "created_at", "amount", "query", "q",
    "category", "subcategory", "city", "priceMin", "priceMax", "sort"];
function pickPendingFields(obj) {
    // Only the known stash fields survive: an unbounded/hostile object
    // (thousands of keys, nested payloads) must not ride into resume.
    const out = {};
    for (const key of PENDING_FIELDS) {
        const value = field(obj, key);
        if (value !== undefined) out[key] = value;
    }
    return out;
}
export function parsePendingAction(raw) {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return pickPendingFields(raw);
    }
    // Bounded: a multi-megabyte storage value is corrupt, not parsed.
    if (typeof raw !== "string" || raw.length > 4096 || !raw.trim()) return null;
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? pickPendingFields(parsed) : null;
    } catch (_) { return null; }
}

// Mobile navigation target for a resumed pending action, or null when
// the pending action does not resolve (guest/expired/malformed) so the
// caller falls back to its normal post-login home navigation.
// Contact/comment/reveal land back on the listing (the seller/chat
// entry lives there; no seller id is stashed, so inventing a chat
// thread would be wrong). Publish lands on the post screen.
export function pendingActionRoute(pending, user, now = Date.now()) {
    const resolved = resolvePendingAction(pending, user, now);
    if (!resolved) return null;
    if (resolved.action === "publish") return { name: "Post", params: {} };
    // Resume the same ACTION, not just the same screen (S10): contact
    // with a known seller lands in that chat thread; comment/reveal
    // carry resume= so ListingDetail reopens the comment box / shows
    // the number exactly once after sign-in.
    if (resolved.action === "contact" && resolved.sellerId) {
        return {
            name: "Chat",
            params: {
                to: resolved.sellerId,
                seller_id: resolved.sellerId,
                ...(resolved.listingId ? { listing_id: resolved.listingId } : {}),
            },
        };
    }
    if (resolved.action === "search_alert") {
        const { query, category, subcategory, city, priceMin, priceMax, sort } = resolved;
        return { name: "Search", params: {
            resume: "search_alert",
            ...(query ? { q: query } : {}),
            ...(category ? { category } : {}),
            ...(subcategory ? { subcategory } : {}),
            ...(city ? { city } : {}),
            ...(priceMin ? { priceMin } : {}),
            ...(priceMax ? { priceMax } : {}),
            ...(sort ? { sort } : {}),
        } };
    }
    if (resolved.listingId) {
        return {
            name: "ListingDetail",
            params: { id: resolved.listingId, resume: resolved.action,
                ...(resolved.amount ? { amount: resolved.amount } : {}) },
        };
    }
    if (resolved.action === "contact") return { name: "Main", params: { screen: "ChatTab" } };
    return null;
}

// Stash a pending action in injected storage (localStorage on web,
// AsyncStorage adapter on mobile). Returns the pending action or null;
// storage failures never block the sign-in navigation.
export function stashPendingAction(storage, action, context = {}, now = Date.now()) {
    const pending = createPendingAction(action, context, now);
    const setItem = field(storage, "setItem");
    if (!pending || typeof setItem !== "function") return null;
    try {
        const written = setItem.call(storage, PENDING_ACTION_KEY,
            JSON.stringify(pending));
        // A thenable whose .catch getter throws still counts as
        // written; only a real write failure returns null.
        try {
            if (written?.catch) written.catch(() => {});
        } catch (_) { /* write already handed off */ }
    } catch (_) { return null; }
    return pending;
}
