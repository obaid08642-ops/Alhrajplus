// Browser-fix slice 1 (2027-01-01): AI FAB overlap/clipping,
// bottom-nav crowding/clipping, general edge clipping, and
// inconsistent button shapes — web + mobile parity.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(SRC, "..", "..", "mobile", rel), "utf8");

describe("browserfix AI/nav/shapes", () => {
    const ai = read("components/AIAssistantWidget.js");
    const nav = read("components/layout/BottomNav.js");
    const mFab = readMobile("src/components/AIAssistantFab.js");
    const mBar = readMobile("src/components/FloatingTabBar.js");

    test("AI FAB side margins include landscape safe-area insets", () => {
        expect(ai).toContain('safeInsetOf("--safe-left")');
        expect(ai).toContain('safeInsetOf("--safe-right")');
        expect(ai).toContain('safeInsetOf("--safe-top")');
        // Narrower-than-FAB viewport clamps fully on-screen.
        expect(ai).toContain("const clampAxis =");
        expect(ai).not.toContain("w - 56 - FAB_SIDE_MARGIN");
    });

    test("AI FAB yields to first-visit bottom sheets", () => {
        expect(ai).toContain("analytics-consent-banner");
        expect(ai).toContain("interests-onboarding");
        expect(ai).toContain("if (bottomSheetOpen && !open) return null;");
    });

    test("AI panel fits short screens and narrow headers", () => {
        expect(ai).toContain("max-h-[85dvh] overflow-hidden");
        expect(ai).not.toContain("min-h-[280px]");
        expect(ai).toContain("flex flex-wrap items-center");
        expect(ai).toContain("flex-1 min-w-0 min-h-[48px]");
    });

    test("AI restore pill cannot clip off the end edge", () => {
        expect(ai).toContain("max-w-[calc(100vw-2rem)]");
        expect(ai).toContain("insetInlineEnd");
        expect(ai).toContain('<span className="truncate">');
    });

    test("AI equivalent actions share pill/card shapes", () => {
        expect(ai).not.toContain("rounded-md");
        expect(ai).not.toContain("rounded-xl px-3 py-2");
        expect(ai).toContain("rounded-full inline-flex items-center shrink-0");
        expect(ai).toContain("rounded-3xl px-4 py-2");
    });

    test("bottom nav respects side safe areas", () => {
        expect(nav).toContain(
            'left: "calc(12px + env(safe-area-inset-left, 0px))"');
        expect(nav).toContain(
            'right: "calc(12px + env(safe-area-inset-right, 0px))"');
        expect(nav).not.toContain("fixed inset-x-3");
    });

    test("bottom nav labels ellipsize, badge stays in its slot", () => {
        expect(nav).toContain("max-w-full truncate whitespace-nowrap");
        expect(nav).toContain("absolute -end-1 -top-1.5");
        expect(nav).not.toContain("absolute -end-2");
    });

    test("bottom nav shapes: pill focus, pill icon fallback", () => {
        expect(nav).toContain(
            "shaary-nav-icon relative flex h-8 min-w-8 items-center "
            + "justify-center rounded-full");
        expect(nav).not.toContain("justify-center rounded-2xl px-2");
        // Shortcut sheet scrolls instead of clipping on short screens.
        expect(nav).toContain("max-h-[calc(100dvh-24px)]");
        expect(nav).toContain("overflow-y-auto rounded-t-[28px]");
    });

    test("mobile FAB parity: hide routes, logical corners, safe restore", () => {
        expect(mFab).toContain('"ListingDetail", "Post", "Map"');
        expect(mFab).toContain("useSafeAreaInsets");
        expect(mFab).toContain("bottom: 124 + (insets?.bottom || 0)");
        expect(mFab).not.toContain("bottom: 110");
        expect(mFab).toContain("isRTL ? 16 : W - FAB_SIZE - 16");
        expect(mFab).toContain("isRTL ? { left: -6 } : { right: -6 }");
        expect(mFab).toContain("isRTL ? { right: -6 } : { left: -6 }");
        expect(mFab).toContain("maxWidth: Math.max(0, W - 32)");
    });

    test("mobile tab bar parity: side insets, tile radius, sheet scroll", () => {
        expect(mBar).toContain(
            "marginLeft: BAR_MARGIN + (insets?.left || 0)");
        expect(mBar).toContain(
            "marginRight: BAR_MARGIN + (insets?.right || 0)");
        expect(mBar).not.toContain("marginHorizontal: BAR_MARGIN");
        expect(mBar).toContain('width: "31.5%", minHeight: 76, borderRadius: 24');
        expect(mBar).toContain('maxHeight: "92%"');
        expect(mBar).toContain("<ScrollView");
        expect(mBar).toContain("end: -4,");
    });
});
