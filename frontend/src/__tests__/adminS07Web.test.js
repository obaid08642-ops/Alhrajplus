// S07 web acceptance, pinned at source level (the panels are dense
// and there is no component-render harness for them): moderator scope
// wiring, grant/role payloads, confirmation before sensitive
// mutations, explicit API failure states, honest country selector,
// and the MFA-setup destination instead of a silent bounce.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const panel = (name) => read(`components/admin/${name}.js`);

describe("admin shell scope + MFA destination", () => {
    const shell = read("pages/AdminPage.js");
    const app = read("App.js");

    test("tabs are filtered by role and deep links resolve in scope", () => {
        expect(shell).toContain("tabKeysForRole(role)");
        expect(shell).toContain("resolveAdminTab(role");
        expect(shell).toContain("isTabAllowedForRole(role, safeKey)");
        expect(shell).toContain("adminConsoleRole");
    });

    test("staff owing MFA go to MFA setup, not silently home", () => {
        expect(shell).toContain('"/settings?security=mfa"');
        expect(app).toContain("canAccessAdminConsole");
        expect(app).toContain('"/settings?security=mfa"');
    });

    test("country selector renders only where it reaches the panel", () => {
        expect(shell).toContain("countrySelectorApplies(safeTab)");
        expect(shell).toContain('data-testid="admin-country-scope-note"');
        // Moderator is pinned to their own country: no selector.
        expect(shell).toContain('role === "admin" && countrySelectorApplies(safeTab)');
        for (const scoped of ["ModerationPanel", "ListingsPanel",
            "ListingLifecyclePanel", "TeamPanel"]) {
            expect(shell).toContain(`<${scoped} country={safeAdminCountry} />`);
        }
    });
});

describe("team grant / role change contract", () => {
    const team = panel("TeamPanel");

    test("grant sends email, explicit role and reason after confirmation", () => {
        expect(team).toContain('api.post("/admin/team/grant-by-email"');
        expect(team).toContain("{ email: cleanEmail, role, reason, confirm: true }");
        expect(team.indexOf("confirmDialog")).toBeLessThan(
            team.indexOf('api.post("/admin/team/grant-by-email"'));
        expect(team).toContain('data-testid="grant-role"');
        expect(team).toContain('data-testid="grant-reason"');
    });

    test("role change sends role and reason, confirmed before the call", () => {
        expect(team).toContain("{ role: nextRole, reason, confirm: true }");
        expect(team).toContain("promptDialog");
        const changeRole = team.slice(team.indexOf("const changeRole"));
        expect(changeRole.indexOf("askReasonAndConfirm")).toBeLessThan(
            changeRole.indexOf("api.post("));
    });

    test("team load failure is explicit, MFA absence is not claimed off", () => {
        expect(team).toContain("AdminLoadError");
        expect(team).toContain("mfa_enabled: typeof row.mfa_enabled === \"boolean\" ? row.mfa_enabled : null");
        expect(team).not.toContain("setAdmins([])");
    });
});

describe("confirmation before sensitive mutations", () => {
    const cases = [
        // [panel, mutation marker that must come after a confirm]
        ["UsersPanel", "/${actName}`, reason ? { reason }"],
        ["KycReviewPanel", "/decision`"],
        ["LicenceReviewPanel", "/licence-verification`"],
        ["AppealsPanel", "/decide`"],
        ["SeriousnessAppealsPanel", "/admin/seriousness-appeals/"],
        ["FraudPanel", "/decide`"],
    ];
    for (const [name, marker] of cases) {
        test(`${name} confirms before ${marker}`, () => {
            const src = panel(name);
            expect(src).toContain("confirmDialog");
            expect(src.indexOf("confirmDialog")).toBeLessThan(src.indexOf(marker));
        });
    }

    test("ban collects and sends the server-required reason", () => {
        const users = panel("UsersPanel");
        expect(users).toContain("promptDialog");
        expect(users).toContain("{ reason }");
    });

    test("appeal decisions use the server contract (reject + reason)", () => {
        const appeals = panel("AppealsPanel");
        // S08 canonical contract: decision is approve|reject directly.
        expect(appeals).toContain('decision !== "approve" && decision !== "reject"');
        expect(appeals).not.toContain('decide("deny")');
        expect(appeals).toContain("reason,");
        const seriousness = panel("SeriousnessAppealsPanel");
        expect(seriousness).toContain('["approve", "reject"].includes(decision)');
        expect(seriousness).toContain("reason, note: reason");
    });
});

describe("explicit API failure in admin panels", () => {
    // Every panel in scope (S06 deleted economy/finance/referrals;
    // earned-coins review panel included) must surface load failure
    // instead of endless loading or misleading zeros/empty states.
    const panels = [
        "AIProvidersPanel", "AdminBuyRequestsPanel",
        "AdminNotificationsPanel", "AdminSupportPanel",
        "AnalyticsPanel", "AppealsPanel", "BannedWordsPanel",
        "ControlsPanel", "DataIntegrityPanel", "InsightsPanel",
        "KycReviewPanel", "LicenceReviewPanel",
        "ListingLifecyclePanel", "ListingsPanel", "LocationsPanel",
        "LogsPanel", "ModerationPanel", "MonitoringPanel",
        "OpsPanels", "OverviewPanel", "ReportsCenterPanel",
        "ReportsPanel", "SEOPanel", "SeriousnessAppealsPanel",
        "CoinsReferralsPanel", "StatsPanel", "TeamPanel",
        "ThemePanel", "UsersPanel",
        "VisitorsPanel",
    ];
    for (const name of panels) {
        test(`${name} renders AdminLoadError`, () => {
            expect(panel(name)).toContain("AdminLoadError");
        });
    }

    test("analytics/stats no longer fail into spinner/zeros", () => {
        expect(panel("AnalyticsPanel")).not.toContain(
            ".catch(() => { if (active) setReport(null); })");
        expect(panel("StatsPanel")).not.toContain(
            ".catch(() => { if (!cancelled) setStats({}); })");
    });
});

describe("MFA enrollment password re-proof (S07 integration)", () => {
    const fs = require("fs");
    const path = require("path");
    test("web MFA setup sends current_password when provided", () => {
        const src = fs.readFileSync(
            path.join(__dirname, "..", "pages", "StaticPages.js"), "utf8");
        expect(src).toContain('data-testid="mfa-current-password"');
        expect(src).toContain("{ current_password: safeStr(currentPassword, 256) }");
        expect(src).toContain('autoComplete="current-password"');
    });
    test("mobile MFA setup sends current_password when provided", () => {
        const src = fs.readFileSync(
            path.join(__dirname, "..", "..", "..", "mobile", "src",
                "screens", "MoreScreens.js"), "utf8");
        expect(src).toContain('testID="mobile-mfa-current-password"');
        expect(src).toContain("{ current_password: textOf(currentPassword, 256) }");
        expect(src).toContain("secureTextEntry");
    });
});

describe("DataIntegrity Workers contract (U-123 re-audit)", () => {
    const src = panel("DataIntegrityPanel");
    test("preview/apply/rollback use dry_run+confirm+run_id, not apply/batch_id", () => {
        expect(src).toContain('{ dry_run: true }');
        expect(src).toContain('{ dry_run: false, confirm: true }');
        expect(src).toContain("run_id: batch");
        expect(src).not.toContain("batch_id");
        expect(src).not.toContain("apply: false");
        expect(src).not.toContain("apply: true");
    });
    test("apply locked until fresh preview; rollback target from server ledger", () => {
        expect(src).toContain("disabled={busy || !previewed}");
        expect(src).toContain("recent_runs");
    });
});
