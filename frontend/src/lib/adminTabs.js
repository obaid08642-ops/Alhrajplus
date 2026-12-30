// Admin console tab scope (S07 RBAC, web side).
//
// The server is authoritative: workers/src/phase5-admin.ts
// MODERATOR_PREFIXES = listings / reports / listing-questions, every
// other /api/admin/* route is admin-only (403 for a moderator), and a
// moderator is pinned to their own country (another country = 404).
// This module mirrors that scope so the console never renders a tab
// whose API calls the signed-in role cannot make: a moderator sees
// exactly the panels backed by the moderator prefixes (moderation,
// appeals and lifecycle ride the listings prefix), an admin sees all.
//
// COUNTRY_SCOPED_TAB_KEYS are the tabs whose panel actually receives
// the shell country selector and forwards it to the API. On every
// other tab the shell hides the selector instead of pretending the
// scope applies (audit 12c M1: selector reached only 13/35 panels).

// S06 removed the paid-economy panels (no wallet or
// payments); earned referral coins review is coins_referrals.
export const ADMIN_TAB_KEYS = [
    "overview", "stats", "analytics", "visitors", "moderation",
    "appeals", "licences", "kyc", "seriousness", "questions",
    "banned_words", "listings", "lifecycle", "data_integrity",
    "users", "team", "controls", "reports", "insights",
    "reports_center", "seo", "monitoring", "notifications",
    "fraud", "geo", "logs", "theme", "buy_requests", "support",
    "ai", "ops", "coins_referrals",
];

export const MODERATOR_TAB_KEYS = [
    "moderation", "appeals", "questions", "listings", "lifecycle",
    "reports",
];

export const COUNTRY_SCOPED_TAB_KEYS = [
    "overview", "analytics", "moderation", "appeals", "licences",
    "kyc", "seriousness", "questions", "listings", "lifecycle",
    "users", "team", "reports", "insights", "reports_center",
    "fraud", "geo",
];

const ADMIN_SET = new Set(ADMIN_TAB_KEYS);
const MODERATOR_SET = new Set(MODERATOR_TAB_KEYS);
const COUNTRY_SCOPED_SET = new Set(COUNTRY_SCOPED_TAB_KEYS);

export function isAdminTabKey(key) {
    return typeof key === "string" && ADMIN_SET.has(key);
}

export function tabKeysForRole(role) {
    if (role === "admin") return [...ADMIN_TAB_KEYS];
    if (role === "moderator") return [...MODERATOR_TAB_KEYS];
    return [];
}

export function isTabAllowedForRole(role, key) {
    if (!isAdminTabKey(key)) return false;
    if (role === "admin") return true;
    if (role === "moderator") return MODERATOR_SET.has(key);
    return false;
}

// Deep links / favorites / recents may name a tab the role cannot
// open; resolve to the role's first tab instead of rendering an
// admin-only panel (or a blank console) for a moderator.
export function resolveAdminTab(role, requested) {
    if (isTabAllowedForRole(role, requested)) return requested;
    const allowed = tabKeysForRole(role);
    return allowed.length ? allowed[0] : "";
}

export function countrySelectorApplies(key) {
    return typeof key === "string" && COUNTRY_SCOPED_SET.has(key);
}
