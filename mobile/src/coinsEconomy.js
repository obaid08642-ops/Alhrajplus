// Coins economy UI helpers (Slice C). Pure logic mirroring the backend
// rules in backend/coins_economy.py (Slices A+B): Coins are earned only
// (publish / qualified invites / welcome / share-open), spent only on
// featuring a listing for 1h / 2h / 24h, expire 180 days after earning.
// A byte-identical copy lives at mobile/src/coinsEconomy.js (same
// duplication precedent as listingDetailFacts.js); keep both in sync.

export const FEATURE_HOURS = Object.freeze([1, 2, 24]);

// Mirror backend _strict_int: bool is not 1, fractional/NaN/Infinity
// config is unusable rather than truncated into a cheap product or an
// open confirm gate. Integer numeric strings stay accepted.
function strictInt(value) {
    if (typeof value === "boolean") return null;
    if (typeof value === "number") {
        return Number.isSafeInteger(value) ? value : null;
    }
    // Bound the string before trim/regex so a hostile config value
    // cannot force unbounded scanning; real coin numbers are short.
    if (typeof value === "string" && value.length <= 32
        && /^[+-]?\d+$/.test(value.trim())) {
        const n = Number(value.trim());
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}
function nonNegativeInt(value) {
    const n = strictInt(value);
    return n !== null && n >= 0 ? Math.min(n, 1000000) : 0;
}
// Single guarded read: a throwing getter / hostile proxy in stored
// or server data must degrade to "unreadable", never crash a screen.
const UNREADABLE = Symbol("unreadable");
function safeRead(obj, key) {
    try { return obj == null ? UNREADABLE : obj[key]; }
    catch { return UNREADABLE; }
}

// Fallbacks only until GET /economy/config lands; the server config is
// the source of truth for every number shown to the user.
export const ECONOMY_FALLBACK = Object.freeze({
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
    boost_products: Object.freeze([
        Object.freeze({ id: "feature_1h", cost: 15, duration_hours: 1, strength: 1 }),
        Object.freeze({ id: "feature_2h", cost: 25, duration_hours: 2, strength: 1 }),
        Object.freeze({ id: "feature_24h", cost: 100, duration_hours: 24, strength: 1 }),
    ]),
});

export function fill(template, params) {
    // Only real short strings render; an object template/value with a
    // throwing toString, or a huge stored string, must not crash or
    // blow up the screen. Unreadable params leave placeholders intact.
    if (typeof template !== "string") return "";
    let out = template.slice(0, 4096);
    if (!params || typeof params !== "object") return out;
    let entries;
    try { entries = Object.entries(params); } catch { return out; }
    const values = new Map();
    for (const [key, value] of entries.slice(0, 32)) {
        if (key.length > 64) continue;
        const text = typeof value === "string" ? value.slice(0, 512)
            : (typeof value === "number" && Number.isFinite(value))
                || typeof value === "boolean" ? String(value) : null;
        if (text !== null) values.set(key, text);
    }
    // Single pass over the template: a substituted value containing
    // "{other}" must never be re-expanded with another param's value.
    return out.replace(/\{([^{}]{1,64})\}/g,
        (whole, key) => (values.has(key) ? values.get(key) : whole))
        .slice(0, 8192);
}

// Only the owner-approved 1h/2h/24h durations may ever render, even if
// a stale stored config resurrects the removed 72h/7d ladder.
export function featureProducts(products) {
    const list = Array.isArray(products) && products.length
        ? products : ECONOMY_FALLBACK.boost_products;
    // Bounded scan with each field read exactly once: throwing or
    // flipping getters cannot crash the sort or smuggle a removed
    // duration past the filter between check and sort.
    const byHours = new Map();
    const limit = Math.min(list.length, 64);
    for (let i = 0; i < limit; i += 1) {
        const p = safeRead(list, i);
        if (!p || typeof p !== "object" || p === UNREADABLE) continue;
        const hours = strictInt(safeRead(p, "duration_hours"));
        const cost = strictInt(safeRead(p, "cost"));
        if (!FEATURE_HOURS.includes(hours) || cost === null
                || cost <= 0 || cost > 1000000) continue;
        // One product per duration (cheapest): duplicates rendered
        // twice and a flipping getter could change cost after check,
        // so hand back a flat copy with the checked numbers pinned.
        const prev = byHours.get(hours);
        if (prev && prev.cost <= cost) continue;
        const copy = {};
        let fields = [];
        try { fields = Object.entries(p).slice(0, 32); } catch { fields = []; }
        for (const [k, v] of fields) {
            if (k.length > 64) continue;
            if (typeof v === "string") copy[k] = v.slice(0, 512);
            else if ((typeof v === "number" && Number.isFinite(v))
                    || typeof v === "boolean" || v === null) copy[k] = v;
        }
        copy.duration_hours = hours;
        copy.cost = cost;
        byHours.set(hours, { p: copy, hours, cost });
    }
    return [...byHours.values()].sort((a, b) => a.hours - b.hours)
        .map((x) => x.p);
}

// Level thresholds mirror coins_economy.compute_level:
// L2 = 10 approved listings OR 5 qualified invites;
// L3 = 50 approved + rating >= 4 (>= 3 ratings) + no open reports;
// L4 = 25 qualified invites.
export function levelProgress(levelState) {
    const state = levelState && typeof levelState === "object"
        ? levelState : {};
    const rawLevel = strictInt(safeRead(state, "level"));
    const level = rawLevel === null ? 1 : Math.min(4, Math.max(1, rawLevel));
    const approved = nonNegativeInt(safeRead(state, "approved_listings"));
    const invites = nonNegativeInt(safeRead(state, "qualified_invites"));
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
    if (!quote || typeof quote !== "object") return "loading";
    // An unreadable gate keeps confirm disabled ("loading"), never
    // crashes and never silently opens the spend gate.
    const gate = safeRead(quote, "spend_gate");
    if (gate === UNREADABLE) return "loading";
    if (gate !== undefined && gate !== null) {
        if (typeof gate !== "object") return "loading";
        const allowed = safeRead(gate, "allowed");
        if (allowed === UNREADABLE) return "loading";
        // Fail closed: only a real boolean true opens the spend gate;
        // "false"/1/missing used to fall through as allowed.
        if (allowed !== true) return "spend_locked";
    }
    const concurrent = safeRead(quote, "concurrent_reached");
    if (concurrent === UNREADABLE) return "loading";
    if (concurrent) return "concurrent";
    const capped = safeRead(quote, "cap_reached");
    if (capped === UNREADABLE) return "loading";
    if (capped) return "cap";
    const balance = strictInt(safeRead(quote, "balance"));
    const finalCost = strictInt(safeRead(quote, "final_cost"));
    if (balance === null || finalCost === null || balance < 0 || finalCost <= 0
        || balance < finalCost) return "insufficient";
    return null;
}

export function pendingSummary(coins) {
    // Bounded, guarded scan: hostile row counts, throwing getters
    // and garbage/huge release strings cannot crash, hang the sort,
    // or render as a real release date.
    const source = coins && typeof coins === "object" ? coins : {};
    const rows = [];
    for (const key of ["pending_publish", "pending_rollover"]) {
        const list = safeRead(source, key);
        if (!Array.isArray(list)) continue;
        const limit = Math.min(list.length, 500);
        for (let i = 0; i < limit; i += 1) rows.push(safeRead(list, i));
    }
    let total = 0;
    let count = 0;
    const releases = [];
    for (const r of rows) {
        if (!r || typeof r !== "object" || r === UNREADABLE) continue;
        count += 1;
        total = Math.min(10000000, total + nonNegativeInt(safeRead(r, "amount")));
        const v = safeRead(r, "release_at");
        // ISO timestamps only, compared as instants: lexicographic
        // sort picked the wrong earliest across UTC offsets, and
        // Date.parse also accepts free-text dates as real releases.
        if (typeof v === "string" && v.length <= 64
                && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) {
            const when = Date.parse(v);
            const year = Number.isFinite(when)
                ? new Date(when).getUTCFullYear() : 0;
            if (year >= 1970 && year <= 2100) releases.push({ v, when });
        }
    }
    releases.sort((a, b) => a.when - b.when);
    return { total: Math.max(total,
                 nonNegativeInt(safeRead(source, "pending_coins"))),
             earliestRelease: releases[0]?.v || null, count };
}

// Ledger purpose -> Arabic i18n source key (translated x5 in the table).
const PURPOSE_KEYS = Object.freeze({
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
});

export function purposeLabelKey(tx) {
    if (!tx || typeof tx !== "object") return null;
    // Own keys only: purpose "toString"/"constructor"/"__proto__" must
    // fall back to null, not return an inherited function/object that
    // a renderer would choke on.
    for (const key of [safeRead(tx, "purpose"), safeRead(tx, "type")]) {
        if (typeof key === "string" && key.length <= 64
            && Object.prototype.hasOwnProperty.call(PURPOSE_KEYS, key)) {
            return PURPOSE_KEYS[key];
        }
    }
    return null;
}
