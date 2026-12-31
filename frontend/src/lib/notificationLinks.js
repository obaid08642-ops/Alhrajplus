const LISTING_TYPES = new Set([
  "listing_approved", "price_drop",
  "auction", "auction_outbid", "auction_won",
  "auction_ended", "auction_sold", "auction_bid", "comment",
  "comment_reply", "listing_expired", "listing_expiring", "listing_sold",
  "new_listing", "moderation_flagged", "ai_moderation_flagged",
  "listing_question", "question_answered",
  "question_rejected", "listing_comment", "comment_rejected", "job_application", "job_application_update",
  "comment_new", "listing_question_new", "listing_question_answered",
  "listing_question_answer", "category_new_listing", "category_new",
  "price_alert", "saved_search_match", "wanted_match",
  "auction_buy_now", "auction_buy_now_seller",
  "auction_buy_now_loser", "listing_appeal_decided", "listing_stale_price",
  "listing_reconfirm_due", "listing_reconfirm_expired",
  "price_drop_schedule", "viewed_bought_found", "car_document_expiring",
  "car_document_expired", "car_document_expiry", "job_application_new",
  "job_application_status",
]);

// Canonical-surface types: a stored legacy deep_link (listing page,
// /adjacent, /my-listings, /post, /notifications) must NOT win over
// the one surface that owns the job — viewing/offer/appeal/draft/
// digest notifications land there with their context id.
const VIEWING_TYPES = new Set(["viewing", "viewing_proposed",
  "viewing_accepted", "viewing_declined", "viewing_cancelled",
  "viewing_completed", "viewing_reminder"]);
const OFFER_TYPES = new Set(["listing_offer", "listing_offer_update",
  "offer_accepted", "offer_rejected", "offer_counter",
  "offer_auto_rejected", "seller_offer", "seller_offer_update",
  "follower_offer", "haggle_counter", "haggle_declined"]);
const DIGEST_TYPES = new Set(["digest", "daily_digest",
  "periodic_digest", "price_drop_digest"]);

import { SITE_URL, OWN_HOSTS } from "./siteConfig";

// Push payloads are small; bounds run before any scan/parse so a corrupt
// bridge value cannot force unbounded work on the notifications screen.
const MAX_DATA_CHARS = 16384;
const MAX_DATA_KEYS = 100;
const MAX_URL_CHARS = 2048;
const MAX_ID_CHARS = 128;
const MAX_QUERY_CHARS = 256;
const MAX_TYPE_CHARS = 128;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// One guarded read: a throwing getter is an absent field, never a crash,
// and must not shadow a later valid candidate.
function readGuarded(object, key) {
  try { return isRecord(object) ? object[key] : undefined; } catch (_) { return undefined; }
}

// Bounded shallow copy: callers never receive a live reference into the
// push payload, a throwing getter drops only its own key, and
// prototype-polluting keys are never copied.
function copyBounded(source, into) {
  let keys;
  try { keys = Object.keys(source); } catch (_) { return into; }
  for (const key of keys.slice(0, MAX_DATA_KEYS)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const value = readGuarded(source, key);
    if (value !== undefined) into[key] = value;
  }
  return into;
}

function parseData(notification) {
  const raw = readGuarded(notification, "data");
  if (isRecord(raw)) return copyBounded(raw, {});
  if (typeof raw === "string" && raw.length <= MAX_DATA_CHARS) {
    try {
      const parsed = JSON.parse(raw);
      return isRecord(parsed) ? copyBounded(parsed, {}) : {};
    } catch (_) {}
  }
  return {};
}

// Ids arrive from push bridges that sometimes wrap or corrupt values.
// Only a trimmed, space/control-free bounded string or a positive safe
// integer is usable; an unsafe/float/negative number or a huge string
// must not shadow a later valid candidate or enter the route.
function firstId(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const value = candidate.trim();
      if (value && value.length <= MAX_ID_CHARS && !/[\s\u0000-\u001f\u007f]/.test(value)) return value;
    }
    if (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0) {
      return String(candidate);
    }
  }
  return "";
}

// Search text may contain spaces, but stays bounded and control-free.
function firstQuery(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const value = candidate.trim();
      if (value && value.length <= MAX_QUERY_CHARS && !/[\u0000-\u001f\u007f]/.test(value)) return value;
    }
    if (typeof candidate === "number" && Number.isSafeInteger(candidate)) return String(candidate);
  }
  return "";
}

function firstString(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const value = candidate.trim();
      if (value && value.length <= MAX_TYPE_CHARS) return value;
    }
  }
  return "";
}

function internalize(url) {
  if (!url || typeof url !== "string" || url.length > MAX_URL_CHARS) return "";
  // WHATWG URL parsing strips tab/newline/CR anywhere in the string and
  // treats backslashes as slashes for special schemes, so "//host",
  // "/\\host", "\\\\host" and "/<tab>/host" are protocol-relative EXTERNAL
  // URLs despite the leading slash — never internal paths. Reject them
  // instead of letting the leading-slash shortcut bypass the host check.
  // Any other control character or backslash is likewise not a route.
  const value = url.replace(/[\t\n\r]/g, "").trim();
  if (!value || /[\\\u0000-\u001f\u007f]/.test(value)) return "";
  // Protocol-relative "//host" (and "///host") is external, not a path.
  if (value.startsWith("/")) return value.startsWith("//") ? "" : value;
  try {
    const origin = readGuarded(globalThis, "location")?.origin;
    const safeOrigin = typeof origin === "string" && origin.length <= MAX_URL_CHARS ? origin : "";
    const parsed = new URL(value, safeOrigin || SITE_URL);
    // No location origin (SSR/tests) must not internalise every host:
    // only our own hosts qualify then.
    if ((safeOrigin && parsed.origin === safeOrigin) || OWN_HOSTS.includes(parsed.hostname)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch (_) {}
  return "";
}

export function notificationData(notification) {
  const data = parseData(notification);
  // Some push bridges wrap the original payload inside data.payload.
  const payload = readGuarded(data, "payload");
  if (isRecord(payload)) return copyBounded(data, copyBounded(payload, {}));
  return data;
}

function recOfParams(notification) {
  const params = readGuarded(notification, "params");
  return isRecord(params) ? copyBounded(params, {}) : {};
}

export function notificationUrl(notification) {
  const data = notificationData(notification);
  const type = firstString(
    readGuarded(notification, "type"),
    // Backend inbox rows carry kind, not type (notifView contract).
    readGuarded(notification, "kind"),
    readGuarded(data, "type"),
    readGuarded(data, "notification_type"),
  ).toLowerCase();
  // A malformed or external first candidate must not shadow a later
  // valid internal route from another bridge field.
  let explicit = "";
  for (const candidate of [
    readGuarded(data, "route"), readGuarded(data, "url"),
    readGuarded(data, "deep_link"), readGuarded(data, "link"),
    readGuarded(notification, "url"),
    // Backend inbox rows carry a top-level deep_link.
    readGuarded(notification, "deep_link"),
  ]) {
    explicit = internalize(candidate);
    if (explicit) break;
  }
  const ticketIdEarly = firstId(
    readGuarded(data, "ticket_id"), readGuarded(data, "ticketId"),
    readGuarded(notification, "ticket_id"),
    readGuarded(data, "entity") === "support_ticket"
      ? readGuarded(data, "entity_id") : null,
  );
  const paramsEarly = recOfParams(notification);
  const listingIdEarly = firstId(
    readGuarded(data, "listing_id"), readGuarded(data, "listingId"),
    readGuarded(data, "ad_id"), readGuarded(notification, "listing_id"),
    readGuarded(paramsEarly, "listing_id"),
    ["listing", "listing_draft"].includes(readGuarded(data, "entity"))
      && type !== "abandoned_draft"
      ? readGuarded(data, "entity_id") : null,
  );
  if (VIEWING_TYPES.has(type)) {
    const viewingId = firstId(
      readGuarded(data, "viewing_id"), readGuarded(data, "viewingId"),
      readGuarded(notification, "viewing_id"),
      readGuarded(paramsEarly, "viewing_id"),
      readGuarded(data, "entity") === "viewing"
        ? readGuarded(data, "entity_id") : null,
      explicit.startsWith("/viewings/")
        ? explicit.slice("/viewings/".length).split(/[/?#]/)[0] : null,
    );
    return viewingId ? `/viewings/${encodeURIComponent(viewingId)}` : "/viewings";
  }
  if (OFFER_TYPES.has(type)) return "/offers";
  if (type === "listing_removed" || type === "listing_rejected") {
    // Appeal surface: my-listings opens that listing's appeal form.
    return listingIdEarly
      ? `/my-listings?appeal=${encodeURIComponent(listingIdEarly)}`
      : "/my-listings";
  }
  if (type === "abandoned_draft") {
    const draftId = firstId(
      readGuarded(data, "draft_id"), readGuarded(data, "draftId"),
      readGuarded(notification, "draft_id"),
      readGuarded(paramsEarly, "draft_id"),
      readGuarded(data, "entity") === "listing_draft"
        ? readGuarded(data, "entity_id") : null,
      explicit.startsWith("/post?")
        ? new URLSearchParams(explicit.slice("/post?".length)).get("draft") : null,
    );
    return draftId ? `/post?draft=${encodeURIComponent(draftId)}` : "/post";
  }
  if (DIGEST_TYPES.has(type)) {
    // A digest tap must never loop back into /notifications itself.
    return explicit && explicit !== "/notifications" ? explicit : "/";
  }
  if (explicit) {
    // S13: a support tap opens THAT ticket, never the list. Legacy
    // payloads stored '/support' while carrying ticket_id in data.
    if ((explicit === "/support" || explicit.startsWith("/support?")) &&
        ticketIdEarly) {
      return `/support/${encodeURIComponent(ticketIdEarly)}`;
    }
    // Legacy backend deep links (/chat/<convoId>, /sell?..,
    // /admin/listings/<id>) name routes the SPA never had; heal
    // them here so stored inbox rows and old push payloads land
    // on the real screens instead of the 404 page.
    const chat = /^\/chat\/([^/?#]+)(\?[^#]*)?$/.exec(explicit);
    if (chat) return `/chat?convo=${chat[1]}${chat[2] ? `&${chat[2].slice(1)}` : ""}`;
    if (explicit === "/sell" || explicit.startsWith("/sell?")) return `/post${explicit.slice(5)}`;
    if (/^\/admin\/listings\/[^/?#]+$/.test(explicit)) return "/admin?tab=moderation";
    // Earned-only coins: legacy wallet links heal to /coins.
    if (explicit === "/wallet" || explicit.startsWith("/wallet?")
        || explicit === "/referral" || explicit.startsWith("/referral?")) return "/coins";
    if (explicit === "/flights" || explicit.startsWith("/flights?")) return "/";
    return explicit;
  }

  const params = recOfParams(notification);
  const listingId = firstId(
    readGuarded(data, "listing_id"), readGuarded(data, "listingId"),
    readGuarded(data, "ad_id"), readGuarded(notification, "listing_id"),
    readGuarded(params, "listing_id"),
  );
  const commentId = firstId(
    readGuarded(data, "comment_id"), readGuarded(data, "commentId"),
    readGuarded(data, "entity") === "comment" ? readGuarded(data, "entity_id") : null,
  );
  const conversationId = firstId(
    readGuarded(data, "conversation_id"), readGuarded(data, "convo_id"),
    readGuarded(data, "conversationId"), readGuarded(params, "conversation_id"),
  );
  const senderId = firstId(
    readGuarded(data, "sender_id"), readGuarded(data, "senderId"),
    readGuarded(data, "from_user_id"), readGuarded(data, "caller_id"),
    readGuarded(data, "user_id"), readGuarded(params, "from_user_id"),
    readGuarded(params, "caller_id"),
  );
  const query = firstQuery(
    readGuarded(data, "query"), readGuarded(data, "search_query"),
    readGuarded(data, "q"),
  );

  if (["new_message", "chat_message", "message", "chat", "incoming_call", "voice_call", "missed_call"].includes(type)) {
    const params = new URLSearchParams();
    if (senderId) params.set("to", senderId);
    if (listingId) params.set("listing", listingId);
    if (conversationId) params.set("convo", conversationId);
    const queryString = params.toString();
    return queryString ? `/chat?${queryString}` : "/chat";
  }
  if (["search_alert", "saved_search", "search"].includes(type)) {
    // A saved-search hit names the exact listing that matched.
    if (listingId) return `/listing/${encodeURIComponent(listingId)}`;
    return query ? `/search?q=${encodeURIComponent(query)}` : "/saved-searches";
  }
  if (type === "new_follower" || type === "follower") {
    return senderId ? `/seller/${encodeURIComponent(senderId)}` : "/profile";
  }
  if (["coins_granted", "coins_earned", "referral_reward", "referral_qualified",
       "referral", "coins", "coins_expiring"].includes(type)) return "/coins";
  if (type === "auction" && listingId) return `/auctions?openBidFor=${encodeURIComponent(listingId)}`;
  if (LISTING_TYPES.has(type) && listingId) {
    const isComment = ["comment", "comment_reply", "listing_comment"].includes(type);
    const commentQuery = isComment && commentId ? `?focus=comments&comment=${encodeURIComponent(commentId)}` : "";
    return `/listing/${encodeURIComponent(listingId)}${commentQuery}${isComment ? "#comments" : ""}`;
  }
  if (["deal_confirmation", "deal_rating",
       "seriousness_appeal", "licence"].includes(type)) {
    return "/trust";
  }
  if (["buy_request_response", "buy_request_match"].includes(type)) {
    return explicit && explicit.startsWith("/buy-requests")
      ? explicit : "/buy-requests";
  }
  if (type === "follow_new_listing" && listingId) {
    return `/listing/${encodeURIComponent(listingId)}`;
  }
  if (["bundle_offer", "bundle_update", "reservation",
       "reservation_update", "rental_request", "rental_update",
       "vacation", "delivery_pin",
       "delivery_confirmed", "blind_rating_submitted",
       "blind_rating_revealed", "deal_receipt",
       "inspection_checklist"].includes(type)) {
    return "/adjacent";
  }
  if (["appeal_approved", "appeal_rejected",
       "verification_approved", "verification_rejected",
       "account_unbanned"].includes(type)) {
    return "/profile";
  }
  if (["support_reply", "support_ticket_new", "support_ticket_escalated",
       "support_ticket_assigned", "support_user_reply"].includes(type)) {
    if (ticketIdEarly) {
      return type === "support_reply"
        ? `/support/${encodeURIComponent(ticketIdEarly)}`
        : `/admin?tab=support&ticket=${encodeURIComponent(ticketIdEarly)}`;
    }
    return type === "support_reply" ? "/support" : "/admin?tab=support";
  }
  if (["account_ban_appeal_new"].includes(type)) {
    const appealId = firstId(readGuarded(data, "appeal_id"),
      readGuarded(notification, "appeal_id"));
    return appealId
      ? `/admin?tab=support&appeal=${encodeURIComponent(appealId)}`
      : "/admin?tab=support";
  }
  if (["account_ban_appeal_decided", "account_banned"].includes(type)) {
    return "/ban-appeal";
  }
  if (["kyc_approved", "kyc_rejected", "kyc_revoked",
       "verification_approved", "verification_rejected",
       "licence_update", "chat_appeal_approved", "chat_appeal_rejected",
       "seriousness_appeal", "listing_appeal_new"].includes(type)) {
    return "/trust";
  }
  if (type === "vacation_resumed") return "/adjacent";
  if (["coins_earned_referral", "coins_spent_upgrade",
       "coins_expiring_soon", "coins_expired",
       "referral_review_rejected"].includes(type)) return "/coins";
  if (type === "publish_prompt") return "/post";
  if (type === "abandoned_search") {
    return query ? `/search?q=${encodeURIComponent(query)}` : "/search";
  }
  if (type === "reengage") return "/";
  if (type === "report_status_update" || type === "report_resolved") {
    return "/my-reports";
  }
  if (type === "admin_broadcast" && explicit) return explicit;
  return "/notifications";
}
