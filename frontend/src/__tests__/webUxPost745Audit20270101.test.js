// Post-745 web pages/UX/design audit (2027-01-01, base e0a361c3):
// 120 Route elements / 83 literal + 37 country-templated paths, 43
// page files, 265 UI source files, 921 buttons, 426 fields walked
// statically (no browser/device claim). Defects pinned here:
// 1. Remote theme applied inline broke paired tokens: server-default
//    secondary #161616 made dark secondary surfaces black-on-black,
//    nav-active-bg = primary made the active bottom-nav tab
//    orange-on-orange, and primary/accent fills kept identity
//    foregrounds whatever color an admin picked.
// 2. ThemePanel fallbacks were var() strings: color input rendered
//    black, text input showed "var(--b", save posted the var().
//    Nav/secondary fields promised recolors clients must ignore.
// 3. Shared Dialog/BottomSheet declared aria-modal with no focus
//    trap (Tab escaped, focus never entered/returned).
// 4. Always-dark call/toast surfaces used theme-flipping tokens
//    (dark --on-danger = black-on-black; reconnecting pill was
//    warning text on a warning fill = invisible).
// 5. Admin palette favorite star was lime on light surface (1.28:1);
//    five 11px texts sat under the 12px type floor.
import React from "react";
import { renderToString } from "react-dom/server";
import fs from "fs";
import path from "path";
import { BottomSheet, Dialog } from "../components/ui";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

function luminance(hex) {
    const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
        .map((s) => (s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};

describe("post-745 web UX audit", () => {
    test("remote theme: paired foregrounds, no secondary/nav-active override", () => {
        const ctx = read("contexts/ThemeContext.js");
        expect(ctx).toContain("pairedForeground(data.primary_color)");
        expect(ctx).toContain('setVar("--on-primary", primaryFg)');
        expect(ctx).toContain('setVar("--primary-fg", primaryFg)');
        expect(ctx).toContain("pairedForeground(data.accent_color)");
        expect(ctx).toContain('setVar("--on-lime", accentFg)');
        expect(ctx).not.toContain('setVar("--secondary"');
        expect(ctx).not.toContain('setVar("--nav-active-bg"');
        expect(ctx).toContain('setVar("--nav-bg", data.nav_color)');
        expect(ctx).not.toContain("data.nav_color || data.primary_color");
    });

    test("theme panel: identity hex fallbacks, no ignored nav/secondary fields", () => {
        const panel = read("components/admin/ThemePanel.js");
        expect(panel).not.toContain("var(--brand-black)");
        expect(panel).toContain('safeColor(t.primary_color, tokenColor("--primary"))');
        expect(panel).toContain('safeColor(t.accent_color, tokenColor("--accent"))');
        expect(panel).not.toContain("لون شريط التنقل");
        expect(panel).not.toContain("اللون الثانوي");
    });

    test("shared Dialog/BottomSheet arm the focus trap only while open", () => {
        const src = read("components/ui/feedback.js");
        expect(src).toContain("useFocusTrap(onClose)");
        expect(src).toContain("BottomSheetInner");
        expect(src).toContain("DialogInner");
        expect(src).not.toContain("useEscape");
        const sheet = renderToString(
            <BottomSheet open title="الفلاتر"><button type="button">تطبيق</button></BottomSheet>);
        expect(sheet).toContain('role="dialog"');
        expect(sheet).toContain('aria-modal="true"');
        expect(renderToString(<BottomSheet open={false} title="x" />)).toBe("");
        const dialog = renderToString(
            <Dialog open title="تأكيد"><button type="button">حذف</button></Dialog>);
        expect(dialog).toContain('aria-modal="true"');
        expect(renderToString(<Dialog open={false} title="x" />)).toBe("");
    });

    test("on-media tokens are theme-invariant and readable on brand-black", () => {
        const css = read("index.css");
        for (const [name, hex] of [
            ["on-media-muted", "#A1A1A8"], ["on-media-accent", "#FFB88A"],
            ["on-media-danger", "#FF6B6B"], ["on-media-warning", "#F5B544"],
            ["on-media-success", "#4CC38A"],
        ]) {
            const occurrences = css.split(`--${name}: ${hex};`).length - 1;
            expect(occurrences).toBe(2); // :root and .dark, same value
            expect(contrast(hex, "#161616")).toBeGreaterThanOrEqual(4.5);
        }
        const voice = read("components/VoiceCallModal.js");
        expect(voice).not.toContain("var(--primary-tint)");
        expect(voice).toContain("var(--on-media-danger)");
        expect(voice).toContain("var(--on-media-muted)");
        const video = read("components/VideoCallPanel.js");
        expect(video).not.toContain("var(--primary-tint)");
        expect(video).not.toContain("text-[var(--warning)]");
        expect(video).toContain("bg-[var(--on-media-warning)]");
        expect(video).toContain("text-[var(--brand-black)]");
        const feedback = read("components/ui/feedback.js");
        expect(feedback).toContain('"var(--on-media-success)"');
        expect(feedback).toContain('"var(--on-media-danger)"');
    });

    test("no sub-floor 11px text; admin palette star uses accent-text", () => {
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => (e.isDirectory()
                ? (e.name === "__tests__" ? [] : walk(path.join(dir, e.name)))
                : [path.join(dir, e.name)]));
        for (const file of walk(SRC)) {
            if (!/\.(js|jsx)$/.test(file) || file.endsWith(".test.js")) continue;
            expect(fs.readFileSync(file, "utf8")).not.toContain("text-[11px]");
        }
        expect(read("pages/AdminPage.js"))
            .toContain('Star className="w-4 h-4 text-[var(--accent-text)] ms-auto"');
        expect(contrast("#4D7C0F", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
        expect(contrast("#C6F432", "#FFFFFF")).toBeLessThan(1.5);
    });

    test("laws hold: كل الفئات, earned coins only, no old brand in UI", () => {
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => (e.isDirectory()
                ? (e.name === "__tests__" ? [] : walk(path.join(dir, e.name)))
                : [path.join(dir, e.name)]));
        let allCats = 0;
        for (const file of walk(SRC)) {
            if (!/\.(js|jsx)$/.test(file) || file.endsWith(".test.js")) continue;
            const src = fs.readFileSync(file, "utf8");
            expect(src).not.toMatch(/حراج|haraj/i);
            allCats += src.split("كل الفئات").length - 1;
        }
        expect(allCats).toBeGreaterThanOrEqual(11);
        expect(read("pages/CoinsPage.js"))
            .toContain("لا شراء ولا شحن ولا محفظة نقدية");
    });
});
