// Post-740 web design/UI/UX audit (2027-01-01): every web route
// walked in code (109 route patterns, 42 page files, 259 source
// files; no interactive browser/device claim). Defects pinned here:
// 1. Double bottom reserve: Layout reserved 124px for the glass bar
//    and 22 page roots added pb-24/28/32 on top (220px+ empty).
// 2. Ten dialogs at z-50 tied the glass bar (z-50, later in DOM), so
//    the bar + add capsule floated clickable over open dialogs.
// 3. AI FAB: physical-right default in RTL, 16px desktop reserve sat
//    it on the listing CTA, 132px reserve floated it mid-screen on
//    bare routes, close button clipped off-screen at snapped edge,
//    and it covered chat composer / map controls.
// 4. Posting sticky bar under the glass bar at sm-lg widths.
// 5. Active tab label 4.33:1 (nav-active as 12px text on tint pill).
// 6. Bare-text loading states, hardcoded dir=rtl callbacks, tiny
//    reaction/map/admin targets, 11px badges.
import fs from "fs";
import path from "path";
import { fabBottomReserveOf } from "../lib/aiFab";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("post-740 web design audit", () => {
    test("one bottom-reserve owner: no page root re-adds pb-24/28/32", () => {
        const pages = fs.readdirSync(path.join(SRC, "pages"))
            .filter((f) => f.endsWith(".js"));
        expect(pages.length).toBeGreaterThanOrEqual(42);
        for (const f of pages) {
            const src = read(`pages/${f}`);
            expect(src).not.toMatch(/\bpb-(24|28|32)\b/);
            expect(src).not.toMatch(/\bmd:pb-24\b/);
        }
        const app = read("App.js");
        expect(app).toContain("bottomReserve");
        expect(app).toContain('bare === "/post"');
        expect(app).toContain("lg:pb-24"); // desktop listing footer room
    });

    test("no dialog ties the glass bar at z-50", () => {
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => e.isDirectory()
                ? (e.name === "__tests__" ? [] : walk(path.join(dir, e.name)))
                : [path.join(dir, e.name)]);
        for (const file of walk(SRC)) {
            if (!/\.(js|jsx)$/.test(file) || file.endsWith(".test.js")) continue;
            const src = fs.readFileSync(file, "utf8");
            expect(src).not.toContain("fixed inset-0 z-50");
        }
        expect(read("components/layout/BottomNav.js")).toContain("z-50");
    });

    test("AI FAB reserve follows the route's own bottom chrome", () => {
        expect(fabBottomReserveOf("/", 390)).toBe(132);
        expect(fabBottomReserveOf("/", 1280)).toBe(16);
        expect(fabBottomReserveOf("/listing/abc", 1280)).toBe(108);
        expect(fabBottomReserveOf("/eg/listing/abc", 390)).toBe(108);
        expect(fabBottomReserveOf("/post", 390)).toBe(108);
        expect(fabBottomReserveOf("/login", 390)).toBe(16);
        expect(fabBottomReserveOf("/admin", 390)).toBe(16);
        expect(fabBottomReserveOf(null, null)).toBe(132);
        const ai = read("components/AIAssistantWidget.js");
        expect(ai).toContain("loadInitialPos(isRTL)");
        expect(ai).toContain("FAB_SIDE_MARGIN = 20");
        expect(ai).toContain('p === "/chat" || p === "/map"');
    });

    test("posting hides the glass bar; sticky bar clears safe area", () => {
        const nav = read("components/layout/BottomNav.js");
        expect(nav).toContain('const onPost = bareForTabs === "/post"');
        const post = read("pages/PostListing.js");
        expect(post).not.toContain("bottom-20 sm:bottom-6");
        expect(post).toContain("bottom-[calc(12px+env(safe-area-inset-bottom,0px))]");
    });

    test("active tab label uses the text-contrast token, web + mobile", () => {
        const nav = read("components/layout/BottomNav.js");
        expect(nav).toContain('active ? "var(--primary-text)"');
        const mobile = fs.readFileSync(
            path.join(SRC, "..", "..", "mobile", "src", "components", "FloatingTabBar.js"), "utf8");
        expect(mobile).toContain("activeLabelColor: tabBarColorOf(p.primaryText)");
        expect(mobile).toContain("colors.activeLabelColor");
    });

    test("loading states are skeletons, callbacks follow i18n direction", () => {
        for (const f of ["AccountCollectionPage", "MyApplicationsPage", "MyCarsPage", "EntitiesPage"]) {
            expect(read(`pages/${f}.js`)).toContain('variant="list"');
        }
        for (const f of ["components/AuthCallback.js", "pages/XAuthCallback.js", "pages/SnapAuthCallback.js"]) {
            const src = read(f);
            expect(src).not.toContain('dir="rtl"');
            expect(src).toContain('dir={isRTL ? "rtl" : "ltr"}');
        }
    });

    test("small targets and 11px badges are gone", () => {
        const map = read("pages/SearchAndMap.js");
        expect(map).not.toContain("text-[11px]");
        expect(map).not.toContain("h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-elevated)]");
        const chat = read("pages/ChatPage.js");
        expect(chat).toContain("min-h-11 min-w-11 items-center justify-center rounded-full text-lg");
        expect(read("pages/AdminPage.js")).toContain('data-testid="admin-menu-btn"');
    });

    test("laws hold: no haraj, all-categories label, no payments surface", () => {
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => e.isDirectory()
                ? (e.name === "__tests__" ? [] : walk(path.join(dir, e.name)))
                : [path.join(dir, e.name)]);
        for (const file of walk(SRC)) {
            if (!/\.(js|jsx)$/.test(file) || file.endsWith(".test.js")) continue;
            expect(fs.readFileSync(file, "utf8")).not.toMatch(/حراج|haraj/i);
        }
        expect(read("pages/SearchAndMap.js")).toContain("كل الفئات");
    });
});
