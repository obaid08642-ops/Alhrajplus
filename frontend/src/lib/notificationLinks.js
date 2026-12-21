const LISTING_TYPES = new Set([
  "listing_approved", "listing_rejected", "price_drop", "listing_offer",
  "listing_offer_update", "auction", "auction_outbid", "comment",
  "comment_reply", "listing_expired", "listing_sold", "new_listing",
  "moderation_flagged", "ai_moderation_flagged",
]);

import { SITE_URL, OWN_HOSTS } from "./siteConfig";

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseData(notification) {
  const raw = notification?.data;
  if (isRecord(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return isRecord(parsed) ? parsed : {};
    } catch (_) {}
  }
  return {};
}

// Ids and search text arrive from push bridges that sometimes wrap or
// corrupt values. Only a non-empty string or a finite number is usable;
// an object/array/boolean candidate must not shadow a later valid one
// or stringify into the route as "[object Object]".
function firstScalar(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate) return candidate;
    if (typeof candidate === "number" && Number.isFinite(candidate)) return String(candidate);
  }
  return "";
}

function firstString(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return "";
}

function internalize(url) {
  if (!url || typeof url !== "string") return "";
  // WHATWG URL parsing strips tab/newline/CR anywhere in the string and
  // treats backslashes as slashes for special schemes, so "//host",
  // "/\host", "\\host" and "/<tab>/host" are protocol-relative EXTERNAL
  // URLs despite the leading slash — never internal paths. Reject them
  // instead of letting the leading-slash shortcut bypass the host check.
  const value = url.replace(/[\t\n\r]/g, "").trim();
  if (/^[/\\][/\\]/.test(value)) return "";
  if (value.startsWith("/")) return value;
  try {
    const parsed = new URL(value, globalThis.location?.origin || SITE_URL);
    const origin = globalThis.location?.origin;
    // No location origin (SSR/tests) must not internalise every host:
    // only our own hosts qualify then.
    if ((origin && parsed.origin === origin) || OWN_HOSTS.includes(parsed.hostname)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch (_) {}
  return "";
}

export function notificationData(notification) {
  const data = parseData(notification);
  // Some push bridges wrap the original payload inside data.payload.
  if (isRecord(data.payload)) return { ...data.payload, ...data };
  return data;
}

export function notificationUrl(notification) {
  const data = notificationData(notification);
  const type = firstString(notification?.type, data.type, data.notification_type).toLowerCase();
  // A malformed or external first candidate must not shadow a later
  // valid internal route from another bridge field.
  let explicit = "";
  for (const candidate of [data.route, data.url, data.deep_link, data.link, notification?.url]) {
    explicit = internalize(candidate);
    if (explicit) break;
  }
  if (explicit) return explicit;

  const listingId = firstScalar(data.listing_id, data.listingId, data.ad_id, notification?.listing_id);
  const commentId = firstScalar(data.comment_id, data.commentId, data.entity === "comment" ? data.entity_id : null);
  const conversationId = firstScalar(data.conversation_id, data.convo_id, data.conversationId);
  const senderId = firstScalar(data.sender_id, data.senderId, data.from_user_id, data.caller_id, data.user_id);
  const query = firstScalar(data.query, data.search_query, data.q);

  if (["new_message", "message", "chat", "incoming_call", "voice_call"].includes(type)) {
    const params = new URLSearchParams();
    if (senderId) params.set("to", senderId);
    if (listingId) params.set("listing", listingId);
    if (conversationId) params.set("convo", conversationId);
    const queryString = params.toString();
    return queryString ? `/chat?${queryString}` : "/chat";
  }
  if (["search_alert", "saved_search", "search"].includes(type)) {
    return query ? `/search?q=${encodeURIComponent(query)}` : "/saved-searches";
  }
  if (type === "new_follower" || type === "follower") {
    return senderId ? `/seller/${encodeURIComponent(senderId)}` : "/profile";
  }
  if (type === "auction" && listingId) return `/auctions?openBidFor=${encodeURIComponent(listingId)}`;
  if (LISTING_TYPES.has(type) && listingId) {
    const isComment = type === "comment" || type === "comment_reply";
    const commentQuery = isComment && commentId ? `?focus=comments&comment=${encodeURIComponent(commentId)}` : "";
    return `/listing/${encodeURIComponent(listingId)}${commentQuery}${isComment ? "#comments" : ""}`;
  }
  if (["deal_confirmation", "deal_rating", "seller_offer",
       "seriousness_appeal", "licence"].includes(type)) {
    return "/trust";
  }
  if (["bundle_offer", "reservation", "rental_request",
       "vacation"].includes(type)) {
    return "/adjacent";
  }
  if (type === "admin_broadcast" && explicit) return explicit;
  return "/notifications";
}
