// Menu/motion audit contract (web, 2027-01-01): true gloss bar,
// shrink-on-scroll, floating bar, bottom-sheet long-press menu,
// swipe sections, icon touch response, thumb-reach search,
// shrinking title, edge swipe-back, desktop-only magnetic.
// Push menu + velocity tilt rejected on purpose (see BottomNav /
// index.css comments). Pure math executed for real.
import fs from "fs";
import path from "path";
import {
    CHROME, compactChromeOf, swipeSectionIndexOf,
    edgeSwipeBackOf, magneticOffsetOf,
} from "../lib/chromeMotion";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("chrome motion math", () => {
    test("shrink on scroll: hysteresis, top expands, jitter stable", () => {
        let s = { compact: false, anchorY: 0, dir: 0 };
        s = compactChromeOf(s, 120); // below enter threshold
        expect(s.compact).toBe(false);
        s = compactChromeOf(s, 300);
        expect(s.compact).toBe(true);
        const y = s.anchorY;
        s = compactChromeOf(s, y - 20); // small scroll-up: stays
        expect(s.compact).toBe(true);
        s = compactChromeOf(s, y - CHROME.compactDelta - 30);
        expect(s.compact).toBe(false);
        s = compactChromeOf({ compact: true, anchorY: 900 }, 10);
        expect(s.compact).toBe(false); // near top always expands
        expect(compactChromeOf(null, NaN).compact).toBe(false);
    });

    test("swipe sections follows visual order in RTL and LTR", () => {
        expect(swipeSectionIndexOf(0, -80, 5, true, 4)).toBe(1);
        expect(swipeSectionIndexOf(0, 80, 5, false, 4)).toBe(1);
        expect(swipeSectionIndexOf(2, 80, 5, true, 4)).toBe(1);
        expect(swipeSectionIndexOf(0, 80, 5, true, 4)).toBeNull(); // edge
        expect(swipeSectionIndexOf(1, 30, 0, true, 4)).toBeNull(); // short
        expect(swipeSectionIndexOf(1, -80, 70, true, 4)).toBeNull(); // vertical
    });

    test("edge swipe-back only from the start edge", () => {
        expect(edgeSwipeBackOf(4, 90, 4, 390, false)).toBe(true);
        expect(edgeSwipeBackOf(200, 90, 4, 390, false)).toBe(false);
        expect(edgeSwipeBackOf(386, -90, 4, 390, true)).toBe(true);
        expect(edgeSwipeBackOf(386, 90, 4, 390, true)).toBe(false);
        expect(edgeSwipeBackOf(4, 90, 80, 390, false)).toBe(false);
    });

    test("magnetic lean is capped at 4px", () => {
        expect(magneticOffsetOf(1000, -1000)).toEqual({ x: 4, y: -4 });
        expect(magneticOffsetOf(0, 0)).toEqual({ x: 0, y: 0 });
        expect(magneticOffsetOf(NaN, 5)).toEqual({ x: 0, y: 0 });
    });
});

describe("menu/motion wiring (web)", () => {
    test("true gloss: 78% + blur24 + specular sheen, fallbacks kept", () => {
        const css = read("frontend/src/index.css");
        expect(css).toContain("color-mix(in srgb, var(--surface) 78%, transparent)");
        expect(css).toContain("backdrop-filter: blur(24px) saturate(1.6)");
        expect(css).toContain(".shaary-bottom-bar::before");
        expect(css).toContain("prefers-reduced-transparency: reduce");
        expect(css).toContain('.shaary-bottom-bar[data-compact="true"]');
        expect(css).toContain(".shaary-shortcut-sheet");
        const block = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
        expect(block).toContain(".shaary-shortcut-sheet");
        expect(block).toContain(".shaary-nav-icon");
    });

    test("bottom nav: compact, swipe, long-press sheet, thumb search", () => {
        const nav = read("frontend/src/components/layout/BottomNav.js");
        for (const needle of [
            "compactChromeOf", "swipeSectionIndexOf", "data-compact",
            "nav-shortcut-sheet", "nav-shortcut-${key}", 'to: "/search"',
            "onContextMenu", "aria-haspopup", "shaary-nav-icon",
            "prefers-reduced-motion",
        ]) expect(nav).toContain(needle);
    });

    test("shrinking title + magnetic only for fine pointers", () => {
        const top = read("frontend/src/components/layout/TopBar.js");
        expect(top).toContain("data-scrolled");
        expect(top).toContain("shaary-topbar-brand");
        expect(top).toContain("magneticOffsetOf");
        expect(top).toContain('"(pointer: fine)"');
        expect(top).toContain('e.pointerType !== "mouse"');
    });

    test("back audit: no duplicate global back on own-back/tab surfaces", () => {
        const back = read("frontend/src/components/layout/BackBar.js");
        expect(back).toContain("OWN_BACK");
        expect(back).toContain("edgeSwipeBackOf");
        const statik = read("frontend/src/pages/StaticPages.js");
        expect(statik).not.toContain('{tr(" العودة")}</Link>');
        expect(statik).not.toContain("pb-24");
    });
});
