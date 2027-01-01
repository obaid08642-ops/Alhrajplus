// Live-browser walkthrough defects (2027-01-01), fixed above PR #740:
// empty search stuck loading, /post returnTo, cookie/interests banner
// collision, AI FAB overlap, bottom nav, category duplicate search +
// shapes, map filters, reels filters, login validation, language.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("live browser fixes", () => {
    test("search effect depends on primitive user id, not rebuilt user object", () => {
        const s = read("pages/SearchAndMap.js");
        expect(s).toContain("const searchUserId =");
        expect(s).toContain("[safeQ, searchUserId, searchUserCity,");
        expect(s).not.toContain("[safeQ, user,");
        // Zero-result only after first settled load (no empty flash).
        expect(s).toContain("safeResults.length === 0 && !searchError && hasLoaded");
    });

    test("post guest redirect keeps country prefix in returnTo", () => {
        const s = read("pages/PostListing.js");
        expect(s).toContain("window.location.pathname");
        expect(s).not.toContain("encodeURIComponent(`/post${search}`)");
    });

    test("forgot/reset chain threads returnTo back to login", () => {
        const s = read("pages/Auth.js");
        expect(s).toContain("`${authBase(returnTo)}/forgot-password?returnTo=${encodeURIComponent(returnTo)}`");
        expect(s).toContain("nav(loginHref, { replace: true })");
    });

    test("interests picker sequences after cookie consent", () => {
        const s = read("components/InterestsOnboarding.js");
        expect(s).toContain("getAnalyticsConsent() !== null");
        expect(s).toContain('"hp-analytics-consent"');
        expect(s).toContain("const open = consentDecided &&");
        // Failed account fetch must not re-prompt as "no interests".
        expect(s).not.toContain("setAccountSlugs([])");
    });

    test("AI FAB reserve includes safe area and avoids own-CTA routes", () => {
        const s = read("components/AIAssistantWidget.js");
        expect(s).toContain('"--safe-bottom"');
        expect(s).toContain("return 132 + safe;");
        expect(s).toContain('bare.startsWith("/listing/")');
        expect(s).toContain("bottom-[calc(124px+env(safe-area-inset-bottom,0px))]");
    });

    test("bottom nav unique testid and wider active mapping", () => {
        const s = read("components/layout/BottomNav.js");
        expect(s).toContain('<nav data-testid="bottom-nav"');
        expect(s.match(/data-testid="bottom-nav-pill"/g)).toHaveLength(1);
        expect(s).toContain('bareForTabs.startsWith("/category/")');
        expect(s).toContain("chatActive, compact]);");
    });

    test("category page has one search field and one back", () => {
        expect(read("components/layout/TopBar.js"))
            .toContain('barePath.startsWith("/category/")');
        expect(read("components/layout/BackBar.js"))
            .toContain("/^\\/category\\/[^/]+/");
    });

    test("unknown subcategory icon falls back to parent, not Shapes", () => {
        const s = read("lib/categoryIcons.js");
        expect(s).toContain("SUBCATEGORY_ICON_NAMES[subcategoryKey]");
        expect(s).toContain("resolveCategoryIcon(categoryKey, false)");
    });

    test("map filters sheet scrolls, chips normalize ids, radius needs position", () => {
        const s = read("pages/SearchAndMap.js");
        // Browserfix map/reels/cat: pinned apply footer — outer sheet is
        // flex-col overflow-hidden, inner region scrolls.
        expect(s).toContain("max-h-[calc(100%-144px)] flex-col overflow-hidden");
        expect(s).toContain("min-h-0 flex-1 overflow-y-auto overscroll-contain");
        expect(s).toContain("safeId(categoryId) === safeId(c.id)");
        expect(s).toContain('radiusKm > 0 && safeMyPos ? "r" : ""');
    });

    test("reels categories accept bare list, drop all, reset on country", () => {
        const s = read("pages/ReelsPage.js");
        expect(s).toContain("Array.isArray(data) ? data :");
        expect(s).toContain('c?.key !== "all"');
        expect(s).toContain('setCategoryId(""); setCityId("");');
        expect(s).toContain('data-testid="reels-clear-filters"');
    });

    test("login validates client-side with localized inline errors", () => {
        const s = read("pages/Auth.js");
        expect(s).toContain("const cleanEmail = safeEmail(safeEmailInput);");
        expect(s).toContain("login(cleanEmail, safePassword)");
        expect(s).toContain("/^\\d{6}$/.test(safeOtpCode)");
        expect(s).toContain('role="alert" aria-live="polite"');
        expect(s.match(/<form noValidate/g).length).toBeGreaterThanOrEqual(3);
    });

    test("language menu anchors end, auto label localized, no forced rtl", () => {
        const s = read("pages/Auth.js");
        expect(s).toContain('auto: tr("تلقائي (لغة الجهاز)")');
        expect(s).toContain("absolute top-10 end-0");
        for (const f of ["components/AuthCallback.js",
            "pages/XAuthCallback.js", "pages/SnapAuthCallback.js"]) {
            expect(read(f)).not.toContain('dir="rtl"');
        }
    });
});
