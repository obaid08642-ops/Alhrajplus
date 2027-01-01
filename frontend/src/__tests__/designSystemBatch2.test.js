// Batch 2 identity contract: home, header, floating bottom bar
// (web + mobile), unified mobile tab bar, honest carousel/empty
// states, no manual hex or gradients on the touched surfaces.
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const WEB_SURFACES = [
    "frontend/src/pages/HomePage.js",
    "frontend/src/components/layout/TopBar.js",
    "frontend/src/components/layout/BottomNav.js",
    "frontend/src/components/layout/Footer.js",
    "frontend/src/components/discovery/HomeDiscovery.js",
];
const MOBILE_SURFACES = [
    "mobile/src/screens/HomeScreen.js",
    "mobile/src/components/FloatingTabBar.js",
    "mobile/src/components/StandaloneFloatingTabBar.js",
    "mobile/src/components/HomeDiscovery.js",
];

describe("shaary identity batch 2", () => {
    test("no manual hex or gradients on touched surfaces", () => {
        for (const rel of [...WEB_SURFACES, ...MOBILE_SURFACES]) {
            const src = read(rel)
                .replace(/\/\/[^\n]*/g, "")
                .replace(/\/\*[\s\S]*?\*\//g, "");
            expect(src).not.toMatch(/#[0-9A-Fa-f]{6}\b/);
            expect(src).not.toMatch(/gradient/i);
        }
    });

    test("web bottom bar: floating 72/30/12, 78% blur24 gloss + solid fallback", () => {
        const nav = read("frontend/src/components/layout/BottomNav.js");
        expect(nav).toContain("h-[72px]");
        // 12px side margin + landscape safe-area insets (browserfix).
        expect(nav).toContain("calc(12px + env(safe-area-inset-left, 0px))");
        expect(nav).toContain("calc(12px + env(safe-area-inset-right, 0px))");
        expect(nav).toContain("safe-area-inset-bottom");
        expect(nav).toContain("h-[80px] w-[56px]");
        expect(nav).toContain("bottom: 16"); // protrudes 24 above 68 bar
        expect(nav).toContain("var(--lime)");
        expect(nav).toContain("var(--nav-active)");
        expect(nav).toContain("var(--notify)");
        expect(nav).toContain("var(--on-notify)"); // black count text
        expect(nav).toContain('pathname.startsWith("/chat")');
        expect(nav).toContain("visualViewport"); // hide above keyboard
        const css = read("frontend/src/index.css");
        expect(css).toContain(".shaary-bottom-bar");
        expect(css).toContain("border-radius: 30px");
        expect(css).toContain("color-mix(in srgb, var(--surface) 78%, transparent)");
        expect(css).toContain("backdrop-filter: blur(24px)");
        expect(css).toContain("@supports");
    });

    test("web header: mark + name + login, search below, no lang/theme", () => {
        const top = read("frontend/src/components/layout/TopBar.js");
        expect(top).toContain("ShaaryMark");
        expect(top).toContain('data-testid="login-cta"');
        expect(top).toContain('data-testid="search-input"');
        expect(top).toContain("order-3 w-full"); // full-width search mobile
        expect(top).not.toContain("lang-btn");
        expect(top).not.toContain("theme-toggle-btn");
        expect(top).not.toContain("logo-haraj");
        // desktop derivation recorded in code
        expect(top).toContain("Desktop derivation");
        expect(top).toContain('data-testid="top-nav-post"');
    });

    test("web home: honest carousel, chips, categories, empty copy", () => {
        const home = read("frontend/src/pages/HomePage.js");
        expect(home).toContain('api.get("/deals/today"');
        expect(home).toContain('api.get("/auctions/active"');
        expect(home).toContain("4000");
        expect(home).toContain("prefers-reduced-motion");
        expect(home).toContain("onTouchStart");
        expect(home).toContain("home-carousel-dots");
        expect(home).toContain("grid-cols-4");
        expect(home).toContain("CategoryIcon");
        expect(home).toContain("كن أول من يعلن في مدينتك"); // i18n-data: dictionary key under test
        expect(home).not.toContain("أكبر سوق رقمي"); // i18n-data: removed claim under test
        expect(home).toContain('"travel_tickets"'); // flights off home only
        const app = read("frontend/src/App.js");
        expect(app).toContain("appBannerReady"); // delayed app banner
    });

    test("mobile tab bars unified into one implementation", () => {
        const bar = read("mobile/src/components/FloatingTabBar.js");
        const shim = read("mobile/src/components/StandaloneFloatingTabBar.js");
        expect(bar).toContain("function ShaaryTabBar");
        expect(bar).toContain("export function StandaloneFloatingTabBar");
        expect(bar).toContain("BAR_HEIGHT = 72");
        expect(bar).toContain("FAB_W = 56");
        expect(bar).toContain("FAB_H = 80");
        expect(bar).toContain("FAB_PROTRUDE = 24");
        expect(bar).toContain("BAR_MARGIN = 12");
        expect(bar).toContain("BAR_RADIUS = 30");
        expect(bar).toContain("Keyboard.addListener");
        expect(bar).toContain("CHAT_ROUTE_NAMES");
        expect(bar).toContain("onNotify");
        expect(shim).toContain('from "./FloatingTabBar"');
        expect(shim).not.toContain("StyleSheet.create");
    });

    test("mobile home mirrors web: header, carousel, chips, empty", () => {
        const home = read("mobile/src/screens/HomeScreen.js");
        expect(home).toContain("ShaaryMark");
        expect(home).toContain('testID="home-login-btn"');
        expect(home).toContain('api.get("/deals/today"');
        expect(home).toContain('api.get("/auctions/active"');
        expect(home).toContain("isReduceMotionEnabled");
        expect(home).toContain("كن أول من يعلن في مدينتك"); // i18n-data: dictionary key under test
        expect(home).not.toContain("أكبر سوق رقمي"); // i18n-data: removed claim under test
        expect(home).not.toContain("home-dark-toggle");
        expect(home).not.toContain("home-lang-btn");
        expect(home).toContain("CategoryIcon");
    });

    test("category shape mapping covers taxonomy keys both platforms", () => {
        for (const rel of [
            "frontend/src/components/ui/CategoryIcon.js",
            "mobile/src/components/ui/CategoryIcon.js",
        ]) {
            const src = read(rel);
            expect(src).toContain("categoryShapeFor");
            expect(src).toContain('cars: "car"');
            expect(src).toContain('realestate: "home"');
        }
    });
});
