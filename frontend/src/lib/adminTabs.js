// Admin console tab scope (S07 RBAC, web side).
//
// The server is authoritative: workers/src/phase5-admin.ts
// MODERATOR_PREFIXES = listings / reports / listing-questions /
// chat-appeals, every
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
// scope applies (audit 12c M1). There is no "ALL countries" scope:
// the server routes every staff request to exactly one country DB
// (explicit country, else the actor's own), so an ALL selector was
// a false claim -- panels omitting country_code silently showed the
// admin's own country, and one panel sending country_code=ALL got
// 400 country_unsupported (P12 panel x role x country audit).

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

// Panel x role x country matrix (U-015/U-108/U-123, P12 audit).
// Actual denominator on origin/main after #720: 32 tabs rendering
// 34 panel components (the ops tab renders 3). The historical "35
// panels" count included the S06-removed paid-economy panels and a
// stale mobile "ads" section; neither exists any more.
//   roles:   who may open the tab (server re-checks every call).
//   country: "selector" = shell selector reaches the panel and the
//            panel forwards an explicit country_code;
//            "internal" = panel owns its country filter/target;
//            "own"      = no selector anywhere: the server pins the
//            request to the actor's own country, and the shell says
//            so instead of implying a global view.
//   api:     API prefixes the panel calls (client paths, /api is
//            added by the api client). Moderator tabs must stay
//            inside the server MODERATOR_PREFIXES; the matrix test
//            parses both sides so a new call cannot silently
//            outrun the fence.
const M = (key, panels, country, api, moderator = false) => ({
    key, panels, country, api,
    roles: moderator ? ["admin", "moderator"] : ["admin"],
});
export const ADMIN_PANEL_MATRIX = [
    M("overview", ["OverviewPanel"], "selector",
        ["/admin/overview", "/admin/country-overview", "/admin/listings"]),
    M("stats", ["StatsPanel"], "own", ["/admin/stats"]),
    M("analytics", ["AnalyticsPanel"], "selector", ["/admin/analytics"]),
    M("visitors", ["VisitorsPanel"], "internal", ["/admin/analytics"]),
    M("moderation", ["ModerationPanel"], "selector",
        ["/admin/listings"], true),
    M("appeals", ["AppealsPanel"], "selector",
        ["/admin/listings", "/admin/chat-appeals"], true),
    M("licences", ["LicenceReviewPanel"], "selector",
        ["/admin/licence-verifications", "/admin/users"]),
    M("kyc", ["KycReviewPanel"], "selector", ["/admin/kyc"]),
    M("seriousness", ["SeriousnessAppealsPanel"], "selector",
        ["/admin/seriousness-appeals"]),
    M("questions", ["AdminQuestionsPanel"], "selector",
        ["/admin/listing-questions"], true),
    M("banned_words", ["BannedWordsPanel"], "own", ["/admin/banned-words"]),
    M("listings", ["ListingsPanel"], "selector", ["/admin/listings"], true),
    M("lifecycle", ["ListingLifecyclePanel"], "selector",
        ["/admin/listings"], true),
    M("data_integrity", ["DataIntegrityPanel"], "own",
        ["/admin/data-integrity"]),
    M("users", ["UsersPanel"], "selector", ["/admin/users"]),
    M("team", ["TeamPanel"], "selector", ["/admin/team"]),
    M("controls", ["ControlsPanel"], "own", ["/admin/controls"]),
    M("reports", ["ReportsPanel"], "selector", ["/admin/reports"], true),
    M("insights", ["InsightsPanel"], "selector", ["/admin/reports"]),
    M("reports_center", ["ReportsCenterPanel"], "selector",
        ["/admin/reports"]),
    M("seo", ["SEOPanel"], "internal", ["/admin/seo", "/admin/reports"]),
    M("monitoring", ["MonitoringPanel"], "own",
        ["/admin/monitoring", "/admin/ops"]),
    M("notifications", ["AdminNotificationsPanel"], "internal",
        ["/admin/notifications"]),
    M("fraud", ["FraudPanel"], "selector", ["/admin/fraud"]),
    M("geo", ["LocationsPanel"], "selector",
        ["/locations/admin", "/locations/get"]),
    M("logs", ["LogsPanel"], "own", ["/admin/logs"]),
    M("theme", ["ThemePanel"], "own", ["/admin/theme"]),
    // Read-only mirror of the public, session-country buy-requests
    // list; no admin mutation exists behind this tab.
    M("buy_requests", ["AdminBuyRequestsPanel"], "own", ["/buy-requests"]),
    M("support", ["AdminSupportPanel"], "own",
        ["/admin/support", "/admin/contact-messages", "/admin/ban-appeals"]),
    M("ai", ["AIProvidersPanel"], "own", ["/admin/ai"]),
    M("ops", ["FeatureFlagsPanel", "MediaCleanupPanel", "AdminToolsPanel"],
        "own", ["/admin/feature-flags", "/admin/media-cleanup",
            "/admin/demo-listings", "/admin/digest", "/admin/live-infra"]),
    M("coins_referrals", ["CoinsReferralsPanel"], "own",
        ["/admin/referrals", "/admin/coins/users",
            "/admin/economy/config", "/admin/meetup-stake-disputes"]),
];

const MATRIX_BY_KEY = new Map(ADMIN_PANEL_MATRIX.map((r) => [r.key, r]));

export function panelMatrixRow(key) {
    return MATRIX_BY_KEY.get(key) || null;
}

export function countryScopeKind(key) {
    const row = MATRIX_BY_KEY.get(key);
    return row ? row.country : null;
}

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
