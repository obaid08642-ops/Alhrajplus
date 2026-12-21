// Coins economy UI helpers (Slice C). Pure logic mirroring the backend
// rules in backend/coins_economy.py (Slices A+B): Coins are earned only
// (publish / qualified invites / welcome / share-open), spent only on
// featuring a listing for 1h / 2h / 24h, expire 180 days after earning.
// A byte-identical copy lives at mobile/src/coinsEconomy.js (same
// duplication precedent as listingDetailFacts.js); keep both in sync.

export const FEATURE_HOURS = [1, 2, 24];

// Mirror backend _strict_int: bool is not 1, fractional/NaN/Infinity
// config is unusable rather than truncated into a cheap product or an
// open confirm gate. Integer numeric strings stay accepted.
function strictInt(value) {
    if (typeof value === "boolean") return null;
    if (typeof value === "number") return Number.isInteger(value) ? value : null;
    if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
        const n = Number(value.trim());
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}
function nonNegativeInt(value) {
    const n = strictInt(value);
    return n !== null && n >= 0 ? n : 0;
}

// Fallbacks only until GET /economy/config lands; the server config is
// the source of truth for every number shown to the user.
export const ECONOMY_FALLBACK = {
    welcome_coins: 30,
    referral_coins: 20,
    referral_invitee_coins: 20,
    referral_monthly_cap: 200,
    share_open_coins: 1,
    share_daily_cap: 10,
    publish_coins: 5,
    publish_daily_cap: 30,
    publish_hold_hours: 48,
    monthly_earn_cap: 600,
    coins_expiry_days: 180,
    boost_products: [
        { id: "feature_1h", cost: 15, duration_hours: 1, strength: 1 },
        { id: "feature_2h", cost: 25, duration_hours: 2, strength: 1 },
        { id: "feature_24h", cost: 100, duration_hours: 24, strength: 1 },
    ],
};

export function fill(template, params) {
    let out = String(template || "");
    for (const [key, value] of Object.entries(params || {})) {
        out = out.split(`{${key}}`).join(String(value));
    }
    return out;
}

// Only the owner-approved 1h/2h/24h durations may ever render, even if
// a stale stored config resurrects the removed 72h/7d ladder.
export function featureProducts(products) {
    const list = Array.isArray(products) && products.length
        ? products : ECONOMY_FALLBACK.boost_products;
    return list
        .filter((p) => p && typeof p === "object"
            && FEATURE_HOURS.includes(strictInt(p.duration_hours))
            && strictInt(p.cost) !== null && strictInt(p.cost) > 0)
        .slice()
        .sort((a, b) => strictInt(a.duration_hours) - strictInt(b.duration_hours));
}

// Level thresholds mirror coins_economy.compute_level:
// L2 = 10 approved listings OR 5 qualified invites;
// L3 = 50 approved + rating >= 4 (>= 3 ratings) + no open reports;
// L4 = 25 qualified invites.
export function levelProgress(levelState) {
    const state = levelState || {};
    const rawLevel = strictInt(state.level);
    const level = rawLevel === null ? 1 : Math.min(4, Math.max(1, rawLevel));
    const approved = nonNegativeInt(state.approved_listings);
    const invites = nonNegativeInt(state.qualified_invites);
    if (level >= 4) {
        return { level, nextLevel: null, percent: 100, approved, invites,
                 needApproved: 0, needInvites: 0 };
    }
    if (level === 1) {
        return { level, nextLevel: 2, approved, invites,
                 percent: Math.min(100, Math.round(100 * Math.max(approved / 10, invites / 5))),
                 needApproved: Math.max(0, 10 - approved),
                 needInvites: Math.max(0, 5 - invites) };
    }
    if (level === 2) {
        // Two routes up: L3 via approved listings, L4 via invites.
        return { level, nextLevel: 3, approved, invites,
                 percent: Math.min(100, Math.round(100 * Math.max(approved / 50, invites / 25))),
                 needApproved: Math.max(0, 50 - approved),
                 needInvites: Math.max(0, 25 - invites) };
    }
    return { level, nextLevel: 4, approved, invites,
             percent: Math.min(100, Math.round(100 * invites / 25)),
             needApproved: 0, needInvites: Math.max(0, 25 - invites) };
}

// Why a feature confirm must stay disabled, from the server quote.
// Returns null when the user may confirm at quote.final_cost.
export function quoteBlock(quote) {
    if (!quote) return "loading";
    if (quote.spend_gate && quote.spend_gate.allowed === false) return "spend_locked";
    if (quote.concurrent_reached) return "concurrent";
    if (quote.cap_reached) return "cap";
    const balance = strictInt(quote.balance);
    const finalCost = strictInt(quote.final_cost);
    if (balance === null || finalCost === null || balance < 0 || finalCost < 0
        || balance < finalCost) return "insufficient";
    return null;
}

export function pendingSummary(coins) {
    const rows = [
        ...(Array.isArray(coins?.pending_publish) ? coins.pending_publish : []),
        ...(Array.isArray(coins?.pending_rollover) ? coins.pending_rollover : []),
    ];
    const total = rows.reduce((sum, r) => sum + nonNegativeInt(r?.amount), 0);
    const releases = rows.map((r) => r?.release_at)
        .filter((v) => typeof v === "string" && v).sort();
    return { total: Math.max(total, nonNegativeInt(coins?.pending_coins)),
             earliestRelease: releases[0] || null, count: rows.length };
}

// Ledger purpose -> Arabic i18n source key (translated x5 in the table).
const PURPOSE_KEYS = {
    publish_reward: "مكافأة نشر إعلان معتمد", // i18n-data: tr()/t() key, see auto_translations
    qualified_referral: "مكافأة دعوة مؤهلة", // i18n-data: tr()/t() key, see auto_translations
    qualified_referral_invitee: "مكافأة قبول دعوة", // i18n-data: tr()/t() key, see auto_translations
    referral_reward: "مكافأة دعوة مؤهلة", // i18n-data: tr()/t() key, see auto_translations
    welcome_bonus: "مكافأة الترحيب بالـCoins", // i18n-data: tr()/t() key, see auto_translations
    qualified_share_open: "مكافأة فتح رابط مشاركة", // i18n-data: tr()/t() key, see auto_translations
    listing_boost: "تمييز إعلان", // i18n-data: tr()/t() key, see auto_translations
    coins_expired: "انتهاء صلاحية Coins", // i18n-data: tr()/t() key, see auto_translations
    publish_clawback: "استرجاع مكافأة نشر", // i18n-data: tr()/t() key, see auto_translations
    admin_grant: "منحة من الإدارة", // i18n-data: tr()/t() key, see auto_translations
    monthly_rollover: "مكافأة مؤجلة من الشهر الماضي", // i18n-data: tr()/t() key, see auto_translations
};

export function purposeLabelKey(tx) {
    if (!tx || typeof tx !== "object") return null;
    // Own keys only: purpose "toString"/"constructor"/"__proto__" must
    // fall back to null, not return an inherited function/object that
    // a renderer would choke on.
    for (const key of [tx.purpose, tx.type]) {
        if (typeof key === "string"
            && Object.prototype.hasOwnProperty.call(PURPOSE_KEYS, key)) {
            return PURPOSE_KEYS[key];
        }
    }
    return null;
}
