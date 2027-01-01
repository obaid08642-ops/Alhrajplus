// Earned-only coins (owner decision, S06 amendment): coins are earned
// ONLY by referral/inviting others. There is no purchase, top-up,
// wallet, payment or admin grant anywhere in this module or its UI;
// coins are spent only on upgrading/featuring the owner's own listing
// with a server-defined package. A byte-identical copy lives at
// mobile/src/earnedCoins.js; keep both in sync.
//
// Expected API contract (api base already ends with /api):
//   GET  /coins/me        -> { balance, packages?|boost_products?|
//                              products?|config:{...}, referral_coins?,
//                              referral_invitee_coins?, expiry_days?,
//                              expiring_soon_amount?,
//                              expiring_soon_earliest_at? }
//   GET  /coins/ledger    -> [tx] | { items|ledger|transactions: [tx] }
//                            tx: { id, amount, purpose|type, description?,
//                                  listing_id?, created_at }
//   POST /coins/spend     -> { listing_id, product_id,
//                              purpose: "boost"|"feature" (package kind),
//                              idempotency_key }
//                            resp: { balance|balance_after, cost|amount?,
//                                    is_featured|is_boosted?,
//                                    featured_until|boost_until|
//                                    feature_expires_at|expires_at?,
//                                    product_id? }
//   GET  /referral/me     -> { code|referral_code, invite_link|link|url?,
//                              invited_count|referrals_count?,
//                              qualified_count?, reward_coins|
//                              referral_coins?, invitee_reward_coins|
//                              referral_invitee_coins? }
//   POST /referral/open   -> { code, referral_code, visitor_id? }
//                            (invitee opened an invite link; guest calls
//                            carry a stable visitor_id, signed-in calls
//                            after signup link the account)
//   GET  /economy/config  -> fallback package/reward config when
//                            /coins/me carries none (old main contract:
//                            boost_products + referral_coins fields).
// Listing featured state is read from is_featured|is_boosted plus
// featured_until|boost_until|feature_expires_at (old main used
// is_boosted/boost_until). Every reader below tolerates the old field
// names so a partially-migrated backend still renders truthfully, and
// a missing/invalid balance is null (unknown), never a fake zero.

const MAX_COINS = 1000000000;

function isRecord(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function read(obj, key) {
  try { return isRecord(obj) ? obj[key] : undefined; } catch (_) { return undefined; }
}
// Strict integer coins: bool/fraction/NaN/garbage are unusable, integer
// numeric strings (old backend) stay accepted. Returns null if invalid.
export function coinInt(value) {
  if (typeof value === "boolean") return null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && Math.abs(value) <= MAX_COINS ? value : null;
  }
  if (typeof value === "string" && value.length <= 32
      && /^[+-]?\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && Math.abs(n) <= MAX_COINS ? n : null;
  }
  return null;
}
function nonNeg(value) {
  const n = coinInt(value);
  return n !== null && n >= 0 ? n : null;
}
function firstNonNeg(obj, keys) {
  for (const key of keys) {
    const n = nonNeg(read(obj, key));
    if (n !== null) return n;
  }
  return null;
}
function cleanText(value, max = 200) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/g, "")
    .trim().slice(0, max);
}
function cleanId(value) {
  const s = typeof value === "number" && Number.isSafeInteger(value)
    ? String(value) : cleanText(value, 128);
  return /^[A-Za-z0-9_-]{1,128}$/.test(s)
    && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : "";
}
export function cleanDate(value) {
  const s = cleanText(value, 64);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return "";
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return "";
  const year = new Date(t).getUTCFullYear();
  return year >= 1970 && year <= 2100 ? new Date(t).toISOString() : "";
}
function cleanUrl(value) {
  const s = cleanText(value, 2048);
  if (!s || /[\s\\]/.test(s)) return "";
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  try {
    const u = new URL(s);
    return (u.protocol === "https:" || u.protocol === "http:")
      && !u.username && !u.password ? u.href : "";
  } catch (_) { return ""; }
}

export function fill(template, params) {
  if (typeof template !== "string") return "";
  const values = new Map();
  if (isRecord(params)) {
    let entries = [];
    try { entries = Object.entries(params).slice(0, 32); } catch (_) { entries = []; }
    for (const [key, value] of entries) {
      if (key.length > 64) continue;
      if (typeof value === "string") values.set(key, value.slice(0, 512));
      else if (typeof value === "number" && Number.isFinite(value)) values.set(key, String(value));
    }
  }
  return template.slice(0, 4096)
    .replace(/\{([^{}]{1,64})\}/g, (whole, key) => (values.has(key) ? values.get(key) : whole))
    .slice(0, 8192);
}

// Packages come from the server only — no hardcoded prices/durations,
// so the UI can never promise a package the backend does not sell for
// earned coins. Accepts packages|boost_products|products at the top
// level or nested under config/economy.
export function normalizePackages(source) {
  const roots = [source, read(source, "config"), read(source, "economy")];
  let list = null;
  for (const root of roots) {
    for (const key of ["packages", "boost_products", "products", "feature_packages"]) {
      const v = read(root, key);
      if (Array.isArray(v) && v.length) { list = v; break; }
    }
    if (list) break;
  }
  if (!list) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, 64)) {
    if (!isRecord(raw)) continue;
    const id = cleanId(read(raw, "id") ?? read(raw, "product_id") ?? read(raw, "key"));
    const cost = firstNonNeg(raw, ["cost", "coins", "price_coins", "amount"]);
    let hours = firstNonNeg(raw, ["duration_hours", "hours"]);
    const days = firstNonNeg(raw, ["duration_days", "days"]);
    if (hours === null && days !== null) hours = days * 24;
    if (!id || seen.has(id) || cost === null || cost <= 0
        || hours === null || hours <= 0 || hours > 24 * 366) continue;
    seen.add(id);
    const kind = cleanText(read(raw, "kind"), 20).toLowerCase();
    out.push({
      id,
      cost,
      duration_hours: hours,
      kind: kind === "boost" || kind === "feature" ? kind : "",
      name: cleanText(read(raw, "name") ?? read(raw, "label"), 120),
    });
  }
  return out.sort((a, b) => a.duration_hours - b.duration_hours || a.cost - b.cost);
}

function rewardFields(source) {
  const roots = [source, read(source, "config"), read(source, "economy")];
  const pick = (keys) => {
    for (const root of roots) {
      const n = firstNonNeg(root, keys);
      if (n !== null) return n;
    }
    return null;
  };
  return {
    rewardCoins: pick(["referral_coins", "referral_reward_coins", "reward_points", "reward_coins"]),
    inviteeRewardCoins: pick(["invitee_reward_coins", "referral_invitee_coins", "invitee_coins"]),
  };
}

// Returns null when the payload is unusable (caller shows an error and
// retry, never a zero balance). balance may be null only if the server
// omitted it while still sending a usable config.
export function normalizeCoinsMe(raw) {
  if (!isRecord(raw)) return null;
  const balance = firstNonNeg(raw, ["balance", "coins_balance", "available_coins"]);
  const packages = normalizePackages(raw);
  if (balance === null && !packages.length) return null;
  return {
    balance,
    packages,
    ...rewardFields(raw),
    expiryDays: firstNonNeg(raw, ["expiry_days", "coins_expiry_days"]),
    expiringSoonAmount: firstNonNeg(raw, ["expiring_soon_amount"]) || 0,
    expiringSoonAt: cleanDate(read(raw, "expiring_soon_earliest_at")),
  };
}

export function normalizeEconomyConfig(raw) {
  if (!isRecord(raw)) return { packages: [], rewardCoins: null, inviteeRewardCoins: null };
  return { packages: normalizePackages(raw), ...rewardFields(raw) };
}

export function normalizeLedger(raw) {
  const list = Array.isArray(raw) ? raw
    : ["items", "ledger", "transactions", "results"]
      .map((k) => read(raw, k)).find((v) => Array.isArray(v)) || [];
  const out = [];
  const seen = new Set();
  for (const tx of list.slice(0, 500)) {
    if (!isRecord(tx)) continue;
    const id = cleanId(read(tx, "id"));
    const amount = coinInt(read(tx, "amount") ?? read(tx, "coins") ?? read(tx, "delta"));
    if (!id || seen.has(id) || amount === null) continue;
    seen.add(id);
    out.push({
      id,
      amount,
      purpose: cleanText(read(tx, "purpose") ?? read(tx, "type") ?? read(tx, "kind"), 100),
      description: cleanText(read(tx, "description"), 300),
      listingId: cleanId(read(tx, "listing_id")),
      balanceAfter: firstNonNeg(tx, ["balance_after", "balance"]),
      createdAt: cleanDate(read(tx, "created_at") ?? read(tx, "ts")),
    });
  }
  return out;
}

// One ledger page with its server total: load-more keys off the
// total, so movements older than the first page stay reachable.
export function normalizeLedgerPage(raw) {
  const items = normalizeLedger(raw);
  const total = firstNonNeg(raw, ["total"]);
  return {
    items,
    total: total === null ? items.length : Math.max(total, items.length),
  };
}
export function mergeLedgerPage(prev, next) {
  const seen = new Set();
  const out = [];
  for (const tx of [...(Array.isArray(prev) ? prev : []),
      ...(Array.isArray(next) ? next : [])]) {
    if (!isRecord(tx) || !tx.id || seen.has(tx.id)) continue;
    seen.add(tx.id);
    out.push(tx);
  }
  return out;
}

// Ledger purpose -> Arabic i18n source key (translated in all locales).
const PURPOSE_KEYS = Object.freeze({
  qualified_referral: "مكافأة دعوة مؤهلة", // i18n-data: tr()/t() key, see translations
  referral_reward: "مكافأة دعوة مؤهلة", // i18n-data: tr()/t() key, see translations
  referral: "مكافأة دعوة مؤهلة", // i18n-data: tr()/t() key, see translations
  qualified_referral_invitee: "مكافأة قبول دعوة", // i18n-data: tr()/t() key, see translations
  referral_invitee: "مكافأة قبول دعوة", // i18n-data: tr()/t() key, see translations
  listing_feature: "تمييز إعلان بالعملات المكتسبة", // i18n-data: tr()/t() key
  listing_boost: "تمييز إعلان بالعملات المكتسبة", // i18n-data: tr()/t() key
  feature_spend: "تمييز إعلان بالعملات المكتسبة", // i18n-data: tr()/t() key
  boost_spend: "تمييز إعلان بالعملات المكتسبة", // i18n-data: tr()/t() key
  coins_expired: "انتهاء صلاحية عملات مكتسبة", // i18n-data: tr()/t() key
  expired: "انتهاء صلاحية عملات مكتسبة", // i18n-data: tr()/t() key
  expiry: "انتهاء صلاحية عملات مكتسبة", // i18n-data: tr()/t() key
});
export function purposeLabelKey(tx) {
  const purpose = isRecord(tx) ? cleanText(read(tx, "purpose"), 100) : "";
  return Object.prototype.hasOwnProperty.call(PURPOSE_KEYS, purpose)
    ? PURPOSE_KEYS[purpose] : "حركة عملات مكتسبة"; // i18n-data: tr()/t() key
}

export function normalizeReferral(raw) {
  if (!isRecord(raw)) return null;
  const code = cleanId(read(raw, "code") ?? read(raw, "referral_code"));
  const link = cleanUrl(read(raw, "invite_link") ?? read(raw, "link")
    ?? read(raw, "url") ?? read(raw, "share_url"));
  if (!code && !link) return null;
  return {
    code,
    link,
    invitedCount: firstNonNeg(raw, ["invited_count", "referrals_count", "total_referrals", "invites"]) || 0,
    qualifiedCount: firstNonNeg(raw, ["qualified_count", "qualified_invites", "qualified_referrals"]),
    ...rewardFields(raw),
  };
}

// Invite link: prefer the server link; otherwise build the register
// link from the code (old main contract: /register?ref=<code>).
export function inviteLink(referral, origin) {
  const link = cleanUrl(read(referral, "link"));
  if (link) return link;
  const code = cleanId(read(referral, "code"));
  const base = cleanUrl(origin).replace(/\/+$/, "");
  return code && base ? `${base}/register?ref=${encodeURIComponent(code)}` : "";
}

export function referralOpenPayload(code, visitorId) {
  const clean = cleanId(code);
  if (!clean) return null;
  const payload = { code: clean, referral_code: clean };
  const visitor = cleanId(visitorId);
  if (visitor && visitor.length >= 8) payload.visitor_id = visitor;
  return payload;
}

// Transparent featured state: only a live (not yet expired) feature
// shows a badge; an expired timestamp never renders as featured even
// if a stale boolean rides along.
export function featuredState(listing, now = Date.now()) {
  if (!isRecord(listing)) return { featured: false, until: "" };
  const until = cleanDate(read(listing, "featured_until")
    ?? read(listing, "boosted_until") ?? read(listing, "boost_until")
    ?? read(listing, "feature_expires_at")
    ?? read(listing, "featured_expires_at"));
  const kind = cleanText(read(listing, "boost_kind"), 20).toLowerCase();
  const flagged = read(listing, "is_featured") === true
    || read(listing, "is_boosted") === true || read(listing, "featured") === true
    || kind === "boost" || kind === "feature";
  if (until) return { featured: Date.parse(until) > now, until };
  return { featured: flagged, until: "" };
}

export function spendPayload(listingId, productOrId, idempotencyKey) {
  const listing = cleanId(listingId);
  const product = cleanId(isRecord(productOrId)
    ? read(productOrId, "id") : productOrId);
  const kind = isRecord(productOrId)
    ? cleanText(read(productOrId, "kind"), 20).toLowerCase() : "";
  const key = cleanText(idempotencyKey, 200);
  if (!listing || !product || !key || /[\s]/.test(key)) return null;
  const payload = {
    listing_id: listing,
    product_id: product,
    idempotency_key: key,
  };
  // Server purpose vocabulary is the package kind; omit it when the
  // package carries no kind (product_id alone identifies the package).
  if (kind === "boost" || kind === "feature") payload.purpose = kind;
  return payload;
}

export function normalizeSpendResult(raw, fallback) {
  const src = isRecord(raw) ? raw : {};
  const fb = isRecord(fallback) ? fallback : {};
  const until = cleanDate(read(src, "featured_until") ?? read(src, "boosted_until")
    ?? read(src, "boost_until") ?? read(src, "feature_expires_at")
    ?? read(src, "expires_at"));
  return {
    balanceAfter: firstNonNeg(src, ["balance_after", "balance", "coins_balance"]),
    cost: firstNonNeg(src, ["cost", "amount", "coins_spent"]) ?? nonNeg(read(fb, "cost")),
    featuredUntil: until,
    isFeatured: read(src, "is_featured") === true || read(src, "is_boosted") === true
      || Boolean(until),
    productId: cleanId(read(src, "product_id")) || cleanId(read(fb, "productId")),
  };
}

export function newIdempotencyKey(prefix = "coins_spend") {
  let rand = "";
  try {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === "function") rand = c.randomUUID();
    else if (c && typeof c.getRandomValues === "function") {
      rand = Array.from(c.getRandomValues(new Uint8Array(16)),
        (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (_) { rand = ""; }
  if (!rand) rand = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
  return `${cleanId(prefix) || "coins_spend"}_${rand}`.slice(0, 200);
}

// Admin review rows (read-only): old main GET /admin/referrals shape.
export function normalizeAdminReferrals(raw) {
  const list = Array.isArray(raw) ? raw
    : ["items", "referrals", "results"]
      .map((k) => read(raw, k)).find((v) => Array.isArray(v)) || [];
  const out = [];
  const seen = new Set();
  for (const row of list.slice(0, 600)) {
    if (!isRecord(row)) continue;
    const id = cleanId(read(row, "id"));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const status = cleanText(read(row, "status"), 40).toLowerCase();
    out.push({
      id,
      inviterCode: cleanId(read(row, "inviter_code") ?? read(row, "referral_code") ?? read(row, "code")),
      inviteeId: cleanId(read(row, "invitee_id") ?? read(row, "invitee") ?? read(row, "user_id")),
      status: ["pending", "qualified", "rewarded", "rejected"].includes(status) ? status : "",
      rewardCoins: firstNonNeg(row, ["reward_coins", "reward_points", "coins", "amount"]) || 0,
      createdAt: cleanDate(read(row, "created_at")),
    });
    if (out.length >= 300) break;
  }
  return out;
}
