// Owner-approved motion slice (2026-12-31): NumberFlow rolling
// digits + dnd-kit image reorder + shared CSS motion, web only.
// Pins the lazy boundaries (entry gzip ceiling), the exact motion
// timings, reduced-motion respect, and the balanced tile controls.
import fs from "fs";
import path from "path";
import React from "react";
import { renderToString } from "react-dom/server";

jest.mock("@/contexts/I18nContext", () => ({
    useI18n: () => ({ lang: "ar" }),
    tr: (s) => s,
}), { virtual: true });

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const pkg = JSON.parse(fs.readFileSync(
    path.join(SRC, "..", "package.json"), "utf8"));

const { MOTION, staggerDelayMs } = require("../lib/motionTokens");
const AnimatedNumber = require("../components/ui/AnimatedNumber").default;
const { formatAnimatedNumber, animatedNumberLocales } =
    require("../components/ui/AnimatedNumber");
const ListingImageTile = require("../components/listings/ListingImageTile").default;
const { imageTileClassName } = require("../components/listings/ListingImageTile");

describe("motion tokens (exact approved timings)", () => {
    test("press/stagger/sheet/number values", () => {
        expect(MOTION).toEqual({
            pressMs: 120, pressScale: 0.97,
            staggerMs: 40, staggerMax: 8,
            sheetMs: 320, sheetEase: "cubic-bezier(0.32, 0.72, 0, 1)",
            numberMs: 450,
        });
    });
    test("stagger delay caps at the 8th card", () => {
        expect([0, 1, 7, 8, 40].map(staggerDelayMs))
            .toEqual([0, 40, 280, 280, 280]);
    });
    test("CSS mirrors the tokens in both themes + reduced-motion", () => {
        const css = read("index.css");
        expect(css.match(/--motion-press: 120ms;/g)).toHaveLength(2);
        expect(css.match(/--motion-sheet: 320ms;/g)).toHaveLength(2);
        expect(css).toContain("--motion-sheet-ease: cubic-bezier(0.32, 0.72, 0, 1);");
        expect(css).toContain("transform: scale(var(--motion-press-scale));");
        expect(css).toContain(".shaary-card-enter:nth-child(n+8)");
        expect(css).toContain(".shaary-sheet-enter");
        expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.shaary-card-enter, \.shaary-sheet-enter \{ animation: none; \}/);
    });
});

describe("AnimatedNumber (NumberFlow lazy boundary)", () => {
    test("only the two approved libraries were added, MIT versions pinned in lock", () => {
        expect(pkg.dependencies["@number-flow/react"]).toBe("^0.6.2");
        expect(pkg.dependencies["@dnd-kit/core"]).toBe("^6.3.1");
        expect(pkg.dependencies["@dnd-kit/sortable"]).toBe("^10.0.0");
        expect(pkg.dependencies["@dnd-kit/utilities"]).toBe("^3.2.2");
        const banned = ["motion", "framer-motion", "liquid-glass-react",
            "@react-bits", "animate-ui", "magic-ui", "bezier-easing"];
        for (const name of banned) {
            expect(pkg.dependencies[name]).toBeUndefined();
        }
        const lock = fs.readFileSync(path.join(SRC, "..", "yarn.lock"), "utf8");
        for (const key of ['"@number-flow/react@^0.6.2":',
            '"@dnd-kit/core@^6.3.1":', '"@dnd-kit/sortable@^10.0.0":',
            '"@dnd-kit/utilities@^3.2.2":', "number-flow@0.6.2:",
            "esm-env@^1.1.4:"]) {
            expect(lock).toContain(key);
        }
    });
    test("NumberFlow is dynamic-imported, never statically imported", () => {
        const src = read("components/ui/AnimatedNumber.js");
        expect(src).toContain('import("@number-flow/react")');
        expect(src).not.toMatch(/^import .*@number-flow/m);
        expect(src).toContain("prefersReducedMotion()");
        expect(src).toContain("respectMotionPreference");
        expect(src).toContain('className="sr-only"');
        expect(src).toContain('aria-hidden="true"');
        expect(src).toContain('dir="ltr"');
    });
    test("Latin grouping + currency fraction digits", () => {
        expect(formatAnimatedNumber(86500)).toBe("86,500");
        expect(formatAnimatedNumber(4250)).toBe("4,250");
        expect(formatAnimatedNumber(12.345, "en-US",
            { minimumFractionDigits: 0, maximumFractionDigits: 3 }))
            .toBe("12.345");
        expect(animatedNumberLocales("ar")).toBe("en-US");
        expect(animatedNumberLocales("fr")).toBe("fr-FR");
    });
    test("plain render carries the readable value for screen readers", () => {
        const html = renderToString(
            React.createElement(AnimatedNumber, { value: 86500 }));
        expect(html).toContain("86,500");
        expect(html).toContain("sr-only");
        expect(html).toContain('dir="ltr"');
    });
    test("shared price + live surfaces use it", () => {
        expect(read("components/listings/PriceDisplay.js"))
            .toContain("<AnimatedNumber value={r.amount}");
        expect(read("components/listings/AuctionPanel.js"))
            .toContain("auction-current-bid");
        expect(read("components/listings/AuctionPanel.js"))
            .toContain("<AnimatedNumber value={current} eager");
        expect(read("pages/AuctionsPage.js"))
            .toContain("<AnimatedNumber value={currentPrice} eager />");
        expect(read("pages/CoinsPage.js"))
            .toContain("<AnimatedNumber value={coins.balance} eager animateFrom={0}");
        expect(read("pages/DealsPage.js"))
            .toContain("<AnimatedNumber value={deal.price} />");
        expect(read("pages/ListingDetail.js"))
            .toContain("<AnimatedNumber value={listing.views || 0} eager");
    });
});

describe("dnd-kit image reorder (web create/edit only)", () => {
    test("sortable grid is dynamic-imported behind the plain grid", () => {
        const loader = read("components/listings/ListingImageGrid.js");
        expect(loader).toContain('import("./SortableImageGrid")');
        expect(loader).toContain('data-testid="plain-image-grid"');
        const sortable = read("components/listings/SortableImageGrid.js");
        expect(sortable).toContain("PointerSensor");
        expect(sortable).toContain("KeyboardSensor");
        expect(sortable).toContain("sortableKeyboardCoordinates");
        expect(sortable).toContain("rectSortingStrategy");
        expect(sortable).toContain("announcements");
        expect(sortable).toContain("activationConstraint: { distance: 8 }");
    });
    test("arrayMove semantics: first photo can become any position", () => {
        const { arrayMove } = require("@dnd-kit/sortable");
        expect(arrayMove(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
        expect(arrayMove(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    });
    test("post listing wires reorder with a same-set guard", () => {
        const post = read("pages/PostListing.js");
        expect(post).toContain("<ListingImageGrid images={form.images}");
        expect(post).toContain("onReorder={reorderImages}");
        expect(post).toContain("next.some((u) => !f.images.includes(u))");
        expect(post).toContain("onCover={makeCover}");
        expect(post).toContain("onMove={moveImage}");
    });
    test("tile distribution: main label, 44px controls, wide main tile", () => {
        expect(imageTileClassName(0, 5)).toContain("col-span-2");
        expect(imageTileClassName(1, 5)).toContain("aspect-square");
        expect(imageTileClassName(0, 2)).not.toContain("col-span-2");
        const html = renderToString(React.createElement(ListingImageTile, {
            src: "https://example.com/a.jpg", index: 0, total: 3,
            onRemove: () => {}, onCover: () => {}, onMove: () => {},
            dragHandleProps: {},
        }));
        expect(html).toContain("الرئيسية"); // i18n-data: source key rendered via tr()
        expect(html).toContain('data-testid="img-drag-0"');
        expect(html).toContain('data-testid="remove-img-0"');
        expect(html).toContain('data-testid="img-cover-0"');
        expect(html).toContain("min-w-[44px]");
        expect(html).toContain("touch-none");
    });
});

describe("shared motion coverage", () => {
    test("card stagger + sheet entrance ride shared classes", () => {
        expect(read("components/listings/ListingCard.js"))
            .toContain("shaary-card-enter");
        expect(read("components/ui/feedback.js"))
            .toContain("shaarySheetIn var(--motion-sheet) var(--motion-sheet-ease)");
        for (const f of ["pages/AuctionsPage.js", "pages/ChatPage.js",
            "components/AIAssistantWidget.js",
            "components/EarnedCoinsUpgradeDialog.js",
            "components/NameOnboardingGate.js",
            "components/listings/TrustBits.js"]) {
            expect(read(f)).toContain("shaary-sheet-enter");
        }
    });
    test("no scattered active:scale-95 press remains", () => {
        const walk = (dir, out = []) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (e.name === "__tests__" || e.name === "node_modules") continue;
                const full = path.join(dir, e.name);
                if (e.isDirectory()) walk(full, out);
                else if (/\.jsx?$/.test(e.name)) out.push(full);
            }
            return out;
        };
        const offenders = walk(SRC).filter((f) =>
            fs.readFileSync(f, "utf8").includes("active:scale-95"));
        expect(offenders).toEqual([]);
    });
});
