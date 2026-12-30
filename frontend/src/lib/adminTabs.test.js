import {
    ADMIN_TAB_KEYS, MODERATOR_TAB_KEYS, COUNTRY_SCOPED_TAB_KEYS,
    tabKeysForRole, isTabAllowedForRole, resolveAdminTab,
    countrySelectorApplies,
} from "./adminTabs";
import {
    adminConsoleRole, adminMfaEnrollmentRequired,
    canAccessAdmin, canAccessAdminConsole,
} from "./accessControl";

describe("S07 admin console scope", () => {
    test("admin sees all 32 tabs (S06 removed 4, added coins_referrals), moderator only the server scope", () => {
        expect(ADMIN_TAB_KEYS).toHaveLength(32);
        expect(tabKeysForRole("admin")).toEqual(ADMIN_TAB_KEYS);
        expect(tabKeysForRole("moderator")).toEqual(MODERATOR_TAB_KEYS);
        // Server MODERATOR_PREFIXES: listings / reports /
        // listing-questions. No admin-only panel may render.
        for (const key of MODERATOR_TAB_KEYS) {
            expect(ADMIN_TAB_KEYS).toContain(key);
        }
        for (const adminOnly of ["overview", "users", "team", "controls",
            "kyc", "licences", "fraud", "logs", "ai", "ops", "theme",
            "coins_referrals"]) {
            expect(isTabAllowedForRole("moderator", adminOnly)).toBe(false);
            expect(isTabAllowedForRole("admin", adminOnly)).toBe(true);
        }
        // S06 deleted panels are not tabs for anyone.
        for (const gone of ["economy", "finance", "ads", "referrals"]) {
            expect(ADMIN_TAB_KEYS).not.toContain(gone);
            expect(isTabAllowedForRole("admin", gone)).toBe(false);
        }
        expect(tabKeysForRole("user")).toEqual([]);
        expect(tabKeysForRole(null)).toEqual([]);
    });

    test("deep links resolve inside the role scope", () => {
        expect(resolveAdminTab("moderator", "team")).toBe("moderation");
        expect(resolveAdminTab("moderator", "reports")).toBe("reports");
        expect(resolveAdminTab("moderator", "appeals")).toBe("appeals");
        expect(resolveAdminTab("admin", "team")).toBe("team");
        expect(resolveAdminTab("admin", "bogus")).toBe("overview");
        expect(resolveAdminTab("user", "overview")).toBe("");
    });

    test("country selector only where the panel forwards the scope", () => {
        for (const key of COUNTRY_SCOPED_TAB_KEYS) {
            expect(countrySelectorApplies(key)).toBe(true);
        }
        // Panels that never receive the selector must not pretend.
        for (const key of ["stats", "visitors", "banned_words",
            "data_integrity", "controls", "seo", "monitoring",
            "notifications", "logs", "theme", "buy_requests",
            "support", "ai", "ops"]) {
            expect(countrySelectorApplies(key)).toBe(false);
        }
        expect(COUNTRY_SCOPED_TAB_KEYS.length).toBeLessThan(ADMIN_TAB_KEYS.length);
    });
});

describe("S07 staff MFA gate", () => {
    const staff = (role, extra = {}) => ({
        role, admin_mfa_required: true,
        mfa_enabled: true, mfa_session_verified: true, ...extra,
    });

    test("moderator is staff for the console but not an admin", () => {
        expect(canAccessAdminConsole(staff("moderator"))).toBe(true);
        expect(adminConsoleRole(staff("moderator"))).toBe("moderator");
        expect(canAccessAdmin(staff("moderator"))).toBe(false);
        expect(canAccessAdminConsole(staff("admin"))).toBe(true);
        expect(adminConsoleRole(staff("admin"))).toBe("admin");
        expect(canAccessAdminConsole(staff("user"))).toBe(false);
        expect(adminConsoleRole(null)).toBeNull();
    });

    test("staff owing MFA enrollment get no console and a setup route", () => {
        for (const role of ["admin", "moderator"]) {
            const owing = staff(role, { mfa_enabled: false, mfa_session_verified: false });
            expect(adminMfaEnrollmentRequired(owing)).toBe(true);
            expect(canAccessAdminConsole(owing)).toBe(false);
            expect(adminConsoleRole(owing)).toBeNull();
            const unverified = staff(role, { mfa_session_verified: false });
            expect(adminMfaEnrollmentRequired(unverified)).toBe(true);
            expect(canAccessAdminConsole(unverified)).toBe(false);
        }
        // No MFA policy: staff pass without enrollment.
        expect(canAccessAdminConsole({ role: "moderator", admin_mfa_required: false })).toBe(true);
        // Malformed flags fail closed for staff.
        expect(canAccessAdminConsole({ role: "moderator", admin_mfa_required: "false" })).toBe(false);
        expect(adminMfaEnrollmentRequired({ role: "user", admin_mfa_required: true })).toBe(false);
    });
});
