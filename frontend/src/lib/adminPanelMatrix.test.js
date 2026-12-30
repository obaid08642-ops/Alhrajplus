// Panel x role x country matrix proof (U-015/U-108/U-123, P12).
// Source-level like adminS07Web.test.js: the matrix in adminTabs.js
// is checked against the actual shell (AdminPage), the actual panel
// sources (their literal API calls), the actual server fence
// (workers MODERATOR_PREFIXES) and the mobile section index, so a
// panel cannot drift outside its declared fence unnoticed.
import fs from "fs";
import path from "path";
import {
    ADMIN_TAB_KEYS, MODERATOR_TAB_KEYS, COUNTRY_SCOPED_TAB_KEYS,
    ADMIN_PANEL_MATRIX, countryScopeKind, isTabAllowedForRole,
} from "./adminTabs";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const shell = read("pages/AdminPage.js");

// Panel component -> source file. OpsPanels.js exports three panels;
// AdminLoadError/Pagination/RejectListingForm are helpers, not panels.
const PANEL_FILE = {
    FeatureFlagsPanel: "OpsPanels", MediaCleanupPanel: "OpsPanels",
    AdminToolsPanel: "OpsPanels", LocationsPanel: "LocationsPanel",
    AdminNotificationsPanel: "AdminNotificationsPanel",
    AdminBuyRequestsPanel: "AdminBuyRequestsPanel",
    AdminSupportPanel: "AdminSupportPanel",
    AdminQuestionsPanel: "AdminQuestionsPanel",
};
const panelSource = (name) =>
    read(`components/admin/${PANEL_FILE[name] || name}.js`);

// Literal client API paths in a source file, template holes removed.
const apiPaths = (src) => [...src.matchAll(/["`](\/[a-z][^"`\s]*)/g)]
    .map((m) => m[1].replace(/\$\{[^}]+\}/g, "{}").split("?")[0])
    .filter((p) => p.startsWith("/admin/") || p.startsWith("/locations/")
        || p.startsWith("/buy-requests"));

describe("admin panel matrix denominator", () => {
    test("32 tabs / 34 panels, matrix keys exactly the tab keys", () => {
        expect(ADMIN_PANEL_MATRIX.map((r) => r.key)).toEqual(ADMIN_TAB_KEYS);
        expect(ADMIN_TAB_KEYS).toHaveLength(32);
        const panels = ADMIN_PANEL_MATRIX.flatMap((r) => r.panels);
        expect(panels).toHaveLength(34);
        expect(new Set(panels).size).toBe(34);
    });

    test("every panel file exists and is rendered by its tab", () => {
        for (const row of ADMIN_PANEL_MATRIX) {
            expect(shell).toContain(`safeTab === "${row.key}"`);
            for (const panel of row.panels) {
                expect(panelSource(panel).length).toBeGreaterThan(0);
                expect(shell).toContain(`<${panel}`);
            }
        }
        // No panel component file is orphaned outside the matrix.
        const files = fs.readdirSync(path.join(SRC, "components/admin"))
            .filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
        const helpers = ["AdminLoadError", "Pagination", "RejectListingForm"];
        const matrixFiles = new Set(ADMIN_PANEL_MATRIX
            .flatMap((r) => r.panels.map((p) => PANEL_FILE[p] || p)));
        expect(files.filter((f) => !helpers.includes(f)).sort())
            .toEqual([...matrixFiles].sort());
    });

    test("nav groups cover every tab exactly once (coins was missing)", () => {
        const groupsBlock = shell.slice(shell.indexOf("const groups = ["),
            shell.indexOf("const byKey"));
        const grouped = [...groupsBlock.matchAll(/keys: \[([^\]]+)\]/g)]
            .flatMap((m) => [...m[1].matchAll(/"([a-z_]+)"/g)]
                .map((x) => x[1]));
        expect(grouped.sort()).toEqual([...ADMIN_TAB_KEYS].sort());
        const allTabsBlock = shell.slice(shell.indexOf("const allTabs = ["),
            shell.indexOf("const allowedKeys"));
        const tabKeys = [...allTabsBlock.matchAll(/key: "([a-z_]+)"/g)]
            .map((m) => m[1]);
        expect(tabKeys).toEqual(ADMIN_TAB_KEYS);
    });
});

describe("role fence: moderator tabs stay inside the server prefixes", () => {
    const workers = readRoot("workers/src/phase5-admin.ts");
    const prefixBlock = workers.match(/MODERATOR_PREFIXES = \[([^\]]+)\]/)[1];
    const moderatorPrefixes = [...prefixBlock.matchAll(/'([^']+)'/g)]
        .map((m) => m[1]);

    test("server fence is the four declared prefixes", () => {
        expect(moderatorPrefixes).toEqual([
            "/api/admin/listings", "/api/admin/reports",
            "/api/admin/listing-questions", "/api/admin/chat-appeals",
        ]);
    });

    test("matrix roles match tabKeysForRole scope", () => {
        for (const row of ADMIN_PANEL_MATRIX) {
            expect(row.roles).toContain("admin");
            expect(row.roles.includes("moderator"))
                .toBe(MODERATOR_TAB_KEYS.includes(row.key));
            expect(isTabAllowedForRole("moderator", row.key))
                .toBe(row.roles.includes("moderator"));
            expect(isTabAllowedForRole("user", row.key)).toBe(false);
        }
    });

    test("every literal API call of a moderator panel is fenced", () => {
        for (const row of ADMIN_PANEL_MATRIX
            .filter((r) => r.roles.includes("moderator"))) {
            for (const panel of row.panels) {
                for (const p of apiPaths(panelSource(panel))) {
                    const serverPath = `/api${p}`;
                    expect(moderatorPrefixes.some((pre) =>
                        serverPath === pre
                        || serverPath.startsWith(`${pre}/`))).toBe(true);
                }
            }
            // Declared prefixes are inside the fence too.
            for (const p of row.api) {
                expect(moderatorPrefixes).toContain(`/api${p}`);
            }
        }
        // RejectListingForm rides the moderation panel.
        for (const p of apiPaths(read(
            "components/admin/RejectListingForm.js"))) {
            expect(p.startsWith("/admin/listings/")).toBe(true);
        }
    });

    test("declared api prefixes cover each panel's literal calls", () => {
        for (const row of ADMIN_PANEL_MATRIX) {
            for (const panel of row.panels) {
                for (const p of apiPaths(panelSource(panel))) {
                    expect(row.api.some((pre) => p === pre
                        || p.startsWith(`${pre}/`))).toBe(true);
                }
            }
        }
    });
});

describe("country scope honesty", () => {
    test("selector/internal/own partition is complete", () => {
        const kinds = ADMIN_PANEL_MATRIX.map((r) => r.country);
        expect(kinds.filter((k) => k === "selector")).toHaveLength(17);
        expect(kinds.filter((k) => k === "internal")).toHaveLength(3);
        expect(kinds.filter((k) => k === "own")).toHaveLength(12);
        expect(ADMIN_PANEL_MATRIX
            .filter((r) => r.country === "selector").map((r) => r.key))
            .toEqual(COUNTRY_SCOPED_TAB_KEYS);
        for (const row of ADMIN_PANEL_MATRIX) {
            expect(countryScopeKind(row.key)).toBe(row.country);
        }
    });

    test("shell passes country only to selector panels, no ALL option", () => {
        for (const row of ADMIN_PANEL_MATRIX) {
            for (const panel of row.panels) {
                const renders = [...shell.matchAll(
                    new RegExp(`<${panel}\\b([\\s\\S]*?)/>`, "g"))]
                    .map((m) => m[1]);
                expect(renders.length).toBeGreaterThan(0);
                for (const attrs of renders) {
                    expect(attrs.includes("country={safeAdminCountry}"))
                        .toBe(row.country === "selector");
                }
            }
        }
        expect(shell).not.toContain('{ code: "ALL"');
        expect(shell).not.toContain("النطاق: كل الدول");
        // Non-selector tabs say whose country they show.
        expect(shell).toContain("نطاق دولتك فقط");
        expect(shell).toContain("فلتر الدولة داخل هذا القسم");
        // Moderator never gets a selector naming another country.
        expect(shell).toContain(
            'role === "admin" && countrySelectorApplies(safeTab)');
    });

    test("no panel sends country_code=ALL (server answers 400)", () => {
        for (const row of ADMIN_PANEL_MATRIX) {
            for (const panel of row.panels) {
                expect(panelSource(panel))
                    .not.toMatch(/country_code:\s*["']ALL["']/);
                expect(panelSource(panel))
                    .not.toMatch(/country_code=[^&"']*ALL/);
            }
        }
    });
});

describe("mobile admin index (web-only law, U-123)", () => {
    const mobile = readRoot("mobile/src/adminSections.js");

    test("sections mirror the 32 web tabs, no orphan, no route parity", () => {
        const keys = [...mobile.matchAll(/\{ key: "([a-z_]+)"/g)]
            .map((m) => m[1]);
        expect(keys).toEqual(ADMIN_TAB_KEYS);
        expect(mobile).not.toContain('key: "ads"');
        // Only in-screen read-only cards may claim a mobile surface.
        const surfaces = [...mobile.matchAll(
            /\{ key: "([a-z_]+)", label: "[^"]+", (webOnly: true|inScreen: "[a-z]+")/g)];
        expect(surfaces).toHaveLength(32);
        expect(surfaces.filter((m) => m[2].startsWith("inScreen"))
            .map((m) => m[1]))
            .toEqual(["overview", "stats", "monitoring"]);
    });
});
