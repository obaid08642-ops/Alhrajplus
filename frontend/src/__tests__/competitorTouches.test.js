// Competitor touches (2026-12-31), web only: always-multi-slide home
// carousel, static search placeholder, autoplay progress bar.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const home = read("pages/HomePage.js");
const carousel = home.slice(home.indexOf("const CAROUSEL_AUTOPLAY_MS"), home.indexOf("function HomeChips"));
const top = read("components/layout/TopBar.js");
const css = read("index.css");
const app = read("App.js");

describe("home carousel is always multi-slide", () => {
    test("evergreen slides link to real existing routes", () => {
        for (const testid of ["home-carousel-post", "home-carousel-cars",
            "home-carousel-realestate", "home-carousel-phones", "home-carousel-free"]) {
            expect(carousel).toContain(testid);
        }
        expect(carousel).toContain('to: "/post"');
        expect(carousel).toContain('cat("cars")');
        expect(carousel).toContain('cat("realestate")');
        expect(carousel).toContain('cat("phones")');
        expect(carousel).toContain('to: "/free"');
        // The routes behind those links really exist.
        expect(app).toContain('path="/free"');
        expect(app).toContain('path="/category/:categoryKey"');
    });

    test("deals/auctions stay conditional on real content", () => {
        expect(carousel).toContain('...(hasDeals ? [{ key: "deals"');
        expect(carousel).toContain('...(hasAuctions ? [{ key: "auctions"');
        // Probes run through the shared 10-min homeProbes cache
        // (post-757 quota audit); the endpoints live there.
        expect(carousel).toContain("fetchHomeProbes(api, country)");
    });

    test("original SVG/Lucide artwork, no external images, translated subtitles", () => {
        expect(carousel).toContain("<svg");
        expect(carousel).toContain("CarFront");
        expect(carousel).toContain("Building2");
        expect(carousel).toContain("Smartphone");
        expect(carousel).toContain("Gift");
        expect(carousel).not.toContain("<img");
        expect(carousel).not.toMatch(/https?:\/\//);
        expect(carousel).toContain("subtitle: tr(");
        expect(carousel).toContain("s.subtitle");
    });

    test("autoplay pauses on hover/touch/focus and respects reduced motion", () => {
        expect(carousel).toContain("CAROUSEL_AUTOPLAY_MS = 4000");
        expect(carousel).toContain("onMouseEnter");
        expect(carousel).toContain("onTouchStart");
        expect(carousel).toContain("onFocus");
        expect(carousel).toContain("prefers-reduced-motion: reduce");
        expect(carousel).toContain("home-carousel-dots");
    });

    test("thin progress bar tracks the autoplay timer", () => {
        expect(carousel).toContain("home-carousel-progress");
        expect(carousel).toContain("animationPlayState: paused ? \"paused\" : \"running\"");
        expect(css).toContain("@keyframes carouselProgress");
        expect(css).toContain(".home-carousel-progress");
    });
});

describe("static search placeholder (owner flicker report 2027-01-01)", () => {
    test("no rotating hints anywhere in the header", () => {
        expect(top).not.toContain("hintIndex");
        expect(top).not.toContain("setInterval(() => setHintIndex");
        expect(top).toContain('placeholder={safeText(t("search_placeholder"), 120)}');
        expect(top).toContain('aria-label={tr("بحث")}'); // i18n-data: dictionary key under test
    });

    test("header search hides on pages that own a search field", () => {
        expect(top).toContain('barePath === "/search"');
        expect(top).toContain('barePath === "/map"');
        expect(top).toContain("{!ownSearchPage && (");
    });
});
