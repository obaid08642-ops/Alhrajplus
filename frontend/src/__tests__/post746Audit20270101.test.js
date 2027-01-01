// Post-746 audit (2027-01-01): main landmarks, manual-dialog focus
// traps, deep country routes, category-icon consistency, badge
// polling cadence. Static pins (no browser/device claim).
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === "__tests__" ? [] : walk(full);
        return e.name.endsWith(".js") && !e.name.endsWith(".test.js")
            ? [full] : [];
    });
}

describe("post-746 audit", () => {
    test("exactly one <main> owner: Layout/BareMain, pages render divs", () => {
        const app = read("App.js");
        expect(app).toContain('<main id="main-content"');
        expect(app).toContain("function BareMain");
        // No page/component declares its own <main> (nested/duplicate
        // landmark) or role=main; index.js error screen is standalone.
        const offenders = walk(SRC)
            .filter((f) => !f.endsWith(path.join("src", "App.js"))
                && !f.endsWith(path.join("src", "index.js")))
            .filter((f) => /<main[\s>]|role="main"/.test(
                fs.readFileSync(f, "utf8")));
        expect(offenders).toEqual([]);
    });

    test("every aria-modal dialog file wires the focus trap", () => {
        const modalFiles = walk(SRC).filter((f) =>
            fs.readFileSync(f, "utf8").includes('aria-modal="true"'));
        expect(modalFiles.length).toBeGreaterThanOrEqual(24);
        const untrapped = modalFiles.filter((f) =>
            !fs.readFileSync(f, "utf8").includes("useFocusTrap"));
        expect(untrapped).toEqual([]);
        // Conditional dialogs arm via the active flag.
        expect(read("hooks/useFocusTrap.js"))
            .toContain("useFocusTrap(onClose, active = true)");
    });

    test("deep country routes exist for every bare SPA section", () => {
        const app = read("App.js");
        for (const section of [
            "seller/:sellerId", "company/:employerId", "free", "entities",
            "entity/:entityId", "auctions", "buying-agent", "download",
            "trust", "trust-transparency", "adjacent", "reels", "flights",
            "coins", "referral", "wallet", "chat", "notifications",
            "watchlist", "price-alerts", "my-listings", "seller-dashboard",
            "my-reports", "viewings", "viewings/:id", "offers", "following",
            "saved-searches", "hidden-listings", "buy-requests",
            "verify-seller", "support", "support/:ticketId", "ban-appeal",
            "my-applications", "my-cars", "car-report/:carId",
        ]) {
            expect(app).toContain("path={`/${cc}/" + section + "`}");
        }
        // Public sections sync browsing; account sections must not.
        const sync = app.match(/const m = \/\^\\\/(.*)\/\.exec/)[1];
        for (const pub of ["seller", "company", "auctions", "free",
            "entities", "download"]) {
            expect(sync).toContain(pub);
        }
        for (const acct of ["chat", "coins", "notifications", "profile"]) {
            expect(sync).not.toContain(`|${acct}|`);
            expect(sync).not.toContain(`|${acct})`);
        }
    });

    test("category icon systems agree on glyph semantics web+mobile", () => {
        for (const rel of ["frontend/src/components/ui/CategoryIcon.js",
            "mobile/src/components/ui/CategoryIcon.js"]) {
            const src = readRoot(rel);
            expect(src).toContain('personal: "bag"');
            expect(src).toContain('books_courses: "graduationCap"');
            expect(src).toContain('garden: "sprout"');
        }
        // Mobile lucide set: unknown subcategory -> parent, not Shapes.
        const mobile = readRoot("mobile/src/categoryIcons.js");
        expect(mobile).toContain("SUBCATEGORY_ICON_NAMES[subcategoryKey]");
        expect(mobile).toContain("resolveCategoryIcon(categoryKey, false)");
        // كل الفئات label, never the retired brand label.
        expect(read("pages/SearchAndMap.js")).toContain("كل الفئات");
    });

    test("badge polling is 30s web+mobile (halved Workers requests)", () => {
        expect(read("lib/badgeSummaryClient.js"))
            .toContain("baseIntervalMs: 30000");
        expect(read("lib/badgeSummary.js"))
            .toContain("baseIntervalMs = 30000");
        expect(readRoot("mobile/src/badgeSummaryClient.js"))
            .toContain("baseIntervalMs: 30000");
        expect(readRoot("mobile/src/badgeSummary.js"))
            .toContain("baseIntervalMs = 30000");
    });
});
