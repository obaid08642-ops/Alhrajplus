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
    message_seller: "contact",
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

export function normalizeGuestAction(action) {
    if (typeof action !== "string") return null;
    const key = action.trim().toLowerCase();
    if (GUEST_FREE_ACTIONS.includes(key) || GUEST_GATED_ACTIONS.includes(key)) return key;
    return ACTION_ALIASES[key] || null;
}

// A user object counts as authenticated only with a real id and no
// explicit guest flag; malformed values are treated as guests.
export function isAuthenticated(user) {
    if (!user || typeof user !== "object" || Array.isArray(user)) return false;
    if (user.is_guest === true || user.guest === true) return false;
    const id = user.id ?? user.user_id;
    if (typeof id === "number") return Number.isFinite(id) && id !== 0;
    return typeof id === "string" && id.trim().length > 0;
}

// Only same-app absolute paths may be return targets: no protocol-
// relative "//host", no backslash tricks, no scheme, bounded length.
// %-encoded slash/backslash/control and dot segments are rejected
// (a later router could decode them into "//host" or a traversal),
// and auth pages are never return targets (sign-in loop). Sensitive
// query params (token/code/...) are stripped, never carried across
// the sign-in boundary.
const SENSITIVE_PARAMS = new Set([
    "token", "access_token", "refresh_token", "password", "secret",
    "otp", "code", "challenge_id",
    // A nested returnTo inside the return target is how the login
    // URL grew one encoding layer per back/reload cycle
    // (/post?returnTo=... re-gated into /login?returnTo=%2Fpost%3F
    // returnTo%3D...): strip it, never carry it across sign-in.
    "returnto", "return_to",
]);
export function sanitizeReturnTo(value) {
    if (typeof value !== "string") return null;
    const path = value.trim();
    if (!path || path.length > 512) return null;
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null;
    if (/[\s<>"'\u0000-\u001f\u007f]/.test(path)) return null;
    if (/%(?:2f|5c|00|01|02|03|04|05|06|07|08|09|0a|0b|0c|0d|0e|0f|10|11|12|13|14|15|16|17|18|19|1a|1b|1c|1d|1e|1f|7f)/i.test(path)) return null;
    // Double-encoded separators/controls (%252f) become protocol-
    // relative after a downstream second decode: reject, not decode.
    if (/%25(?:2f|5c|00|01|02|03|04|05|06|07|08|09|0a|0b|0c|0d|0e|0f|10|11|12|13|14|15|16|17|18|19|1a|1b|1c|1d|1e|1f|7f)/i.test(path)) return null;
    const pathname = path.split(/[?#]/, 1)[0];
    // %-encoded unreserved ASCII in the pathname ("/%6cogin")
    // decodes downstream into a path this check never saw.
    if (/%(?:2d|2e|30|31|32|33|34|35|36|37|38|39|41|42|43|44|45|46|47|48|49|4a|4b|4c|4d|4e|4f|50|51|52|53|54|55|56|57|58|59|5a|5f|61|62|63|64|65|66|67|68|69|6a|6b|6c|6d|6e|6f|70|71|72|73|74|75|76|77|78|79|7a|7e)/i.test(pathname)) return null;
    if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname)) return null;
    const lower = pathname.toLowerCase();
    // Optional trailing slash: "/login/" is the same auth screen
    // to the router, so it is the same sign-in loop as "/login".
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
        return !SENSITIVE_PARAMS.has(key);
    });
    return path.slice(0, q) + (kept.length ? `?${kept.join("&")}` : "") + hash;
}

// Login URL carrying a sanitized return target (or plain /login when
// there is nowhere meaningful to return to). Every guest gate uses
// this instead of a bare "/login" that loses the user's place.
export function loginUrlFor(returnTo) {
    const safe = sanitizeReturnTo(returnTo);
    if (!safe || safe === "/") return "/login";
    // Keep the country prefix on the sign-in URL itself: a guest
    // gated from /sa/post signs in at /sa/login, not a bare /login
    // that drops the market context (and its dialect) mid-journey.
    const cc = /^\/(sa|ae|kw|qa|bh|om|eg)(?=\/|$)/.exec(safe);
    return `${cc ? `/${cc[1]}` : ""}/login?returnTo=${encodeURIComponent(safe)}`;
}

// A typed money amount (bid / price-watch target) carried across
// sign-in so the guest resumes with their number, not a blank box.
// Positive decimal string only, bounded; anything else is dropped.
export function cleanPendingAmount(value) {
    const raw = typeof value === "number" && Number.isFinite(value)
        ? String(value) : typeof value === "string" ? value.trim() : "";
    if (!/^\d{1,13}(\.\d{1,2})?$/.test(raw)) return null;
    const n = Number(raw);
    return n > 0 && n <= 1000000000000 ? raw : null;
}
function cleanContextText(value, cap) {
    if (typeof value !== "string") return null;
    const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, cap);
    return text || null;
}
// Search-alert context: the query + headline filters the guest had
// set when they asked for an alert, so sign-in returns to that exact
// search instead of a blank one.
function searchContextOf(ctx) {
    const out = {};
    const query = cleanContextText(ctx.query ?? ctx.q, 200);
    if (query) out.query = query;
    for (const key of ["category", "subcategory"]) {
        const v = cleanContextId(ctx[key]);
        if (v) out[key] = v;
    }
    const city = cleanContextText(ctx.city, 120);
    if (city) out.city = city;
    for (const key of ["priceMin", "priceMax"]) {
        const v = cleanPendingAmount(ctx[key]);
        if (v) out[key] = v;
    }
    if (typeof ctx.sort === "string" && /^[a-z_]{1,32}$/.test(ctx.sort)) out.sort = ctx.sort;
    return out;
}

function cleanContextId(value) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.trim())) {
        return value.trim();
    }
    return null;
}

// Default return target per gated action, derived from context ids.
// An explicit sanitized context.returnTo / context.path always wins.
export function buildReturnTo(action, context = {}) {
    const ctx = context && typeof context === "object" ? context : {};
    const explicit = sanitizeReturnTo(ctx.returnTo ?? ctx.path);
    if (explicit) return explicit;
    const listingId = cleanContextId(ctx.listingId ?? ctx.listing_id);
    const sellerId = cleanContextId(ctx.sellerId ?? ctx.seller_id);
    switch (normalizeGuestAction(action)) {
        case "publish": return "/post";
        // Resume the actual action after sign-in, not just the page:
        // contact lands in the chat thread when the seller is known;
        // comment/reveal carry ?resume= so the listing page reopens
        // the comment box / phone number exactly once.
        case "contact":
            if (listingId && sellerId) return `/chat?to=${sellerId}&listing=${listingId}`;
            return listingId ? `/listing/${listingId}?resume=contact` : "/chat";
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
                ? cleanPendingAmount(ctx.amount) : null;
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
    const ctx = context && typeof context === "object" ? context : {};
    const amount = cleanPendingAmount(ctx.amount);
    return {
        action: normalized,
        returnTo: buildReturnTo(normalized, ctx),
        listingId: cleanContextId(ctx.listingId ?? ctx.listing_id),
        ...(amount ? { amount } : {}),
        ...(normalized === "search_alert" ? searchContextOf(ctx) : {}),
        created_at: Number.isFinite(now) ? now : Date.now(),
    };
}

// After sign-in, resolve a stashed pending action. Returns the action
// to resume, or null when still a guest, expired, or malformed.
export function resolvePendingAction(pending, user, now = Date.now()) {
    if (!pending || typeof pending !== "object" || Array.isArray(pending)) return null;
    const normalized = normalizeGuestAction(pending.action);
    if (!normalized || !GUEST_GATED_ACTIONS.includes(normalized)) return null;
    if (!isAuthenticated(user)) return null;
    const createdAt = Number.isFinite(pending.created_at) ? pending.created_at : null;
    const at = Number.isFinite(now) ? now : Date.now();
    if (createdAt === null || at - createdAt > PENDING_ACTION_TTL_MS || createdAt > at) return null;
    const amount = cleanPendingAmount(pending.amount);
    return {
        action: normalized,
        returnTo: sanitizeReturnTo(pending.returnTo) || buildReturnTo(normalized, pending),
        listingId: cleanContextId(pending.listingId ?? pending.listing_id),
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
export function parsePendingAction(raw) {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
    if (typeof raw !== "string" || !raw.trim()) return null;
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed : null;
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
        return { name: "ListingDetail", params: {
            id: resolved.listingId, resume: resolved.action,
            ...(resolved.amount ? { amount: resolved.amount } : {}),
        } };
    }
    if (resolved.action === "contact") return { name: "Main", params: { screen: "ChatTab" } };
    return null;
}

// Stash a pending action in injected storage (localStorage on web,
// AsyncStorage adapter on mobile). Returns the pending action or null;
// storage failures never block the sign-in navigation.
export function stashPendingAction(storage, action, context = {}, now = Date.now()) {
    const pending = createPendingAction(action, context, now);
    if (!pending || !storage?.setItem) return null;
    try {
        const written = storage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending));
        if (written?.catch) written.catch(() => {});
    } catch (_) { return null; }
    return pending;
}
