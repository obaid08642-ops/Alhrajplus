// Liquid motion contract (2027-01-01): glass bottom bar, tab pill
// glide, toggle squash, search expand, skeleton handoff,
// origin-aware menus, button-to-progress, hold-to-confirm (danger
// only), liquid heart. Magnetic + velocity tilt rejected on purpose.
import React from "react";
import { renderToString } from "react-dom/server";
import fs from "fs";
import path from "path";
import {
    Button, Chip, HoldToConfirmButton, Skeleton, Tabs, ToggleSwitch,
} from "../components/ui";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("liquid motion web", () => {
    test("glass bar: 78% + blur24/saturate gloss, solid + reduced-transparency fallback", () => {
        const css = read("frontend/src/index.css");
        expect(css).toContain("color-mix(in srgb, var(--surface) 78%, transparent)");
        expect(css).toContain("backdrop-filter: blur(24px) saturate(1.6)");
        expect(css).toContain("prefers-reduced-transparency: reduce");
        expect(css).toContain("prefers-contrast: more");
        const nav = read("frontend/src/components/layout/BottomNav.js");
        expect(nav).toContain('data-testid="bottom-nav-pill"');
        expect(nav).toContain("shaary-tab-pill");
        expect(nav).toContain("offsetLeft"); // measured, RTL-safe
    });

    test("reduced motion disables every liquid animation", () => {
        const css = read("frontend/src/index.css");
        const block = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
        for (const cls of [".shaary-tab-pill", ".shaary-origin-menu",
                           ".shaary-liquid-heart", ".shaary-skeleton::after",
                           ".shaary-btn-progress::after"]) {
            expect(block).toContain(cls);
        }
    });

    test("toggle squash + chip render with switch semantics", () => {
        const sw = renderToString(
            <ToggleSwitch checked label="إشعارات" testId="sw" />);
        expect(sw).toContain('role="switch"');
        expect(sw).toContain('aria-checked="true"');
        expect(sw).toContain("shaary-switch-knob");
        expect(sw).toContain("var(--primary)");
        const chip = renderToString(<Chip selected>سيارات</Chip>);
        expect(chip).toContain("shaary-toggle-squash");
        const css = read("frontend/src/index.css");
        expect(css).toContain(".shaary-switch:active .shaary-switch-knob");
        expect(css).toContain("scaleX(1.35) scaleY(0.82)");
    });

    test("button to progress only while loading; publish wired", () => {
        const busy = renderToString(<Button loading>نشر</Button>);
        expect(busy).toContain("shaary-btn-progress");
        expect(busy).toContain('aria-busy="true"');
        const idle = renderToString(<Button>نشر</Button>);
        expect(idle).not.toContain("shaary-btn-progress");
        const post = read("frontend/src/pages/PostListing.js");
        expect(post).toContain('busy ? "shaary-btn-progress"');
        expect(post).toContain("aria-busy={busy");
    });

    test("hold to confirm renders fill + hint, wired to account deletion only", () => {
        const html = renderToString(
            <HoldToConfirmButton hint="اضغط مطولاً للتأكيد" testId="hold">
                طلب حذف الحساب
            </HoldToConfirmButton>);
        expect(html).toContain("shaary-hold-fill");
        expect(html).toContain('data-hold-progress="0"');
        expect(html).toContain("اضغط مطولاً للتأكيد");
        const panel = read("frontend/src/components/account/AccountSettingsPanels.js");
        expect(panel).toContain("HoldToConfirmButton");
        expect(panel).toContain('data-testid="delete-account-btn"');
        // Listing deletion stays a normal confirmed tap (recoverable).
        const card = read("frontend/src/pages/AccountCollectionPage.js");
        expect(card).not.toContain("HoldToConfirmButton");
    });

    test("origin menu + skeleton handoff + heart wiring (search expand removed: owner flicker report)", () => {
        const top = read("frontend/src/components/layout/TopBar.js");
        expect(top).not.toContain("shaary-search-expand");
        expect(top).toContain("shaary-origin-menu");
        const bell = read("frontend/src/components/NotificationBell.js");
        expect(bell).toContain("shaary-origin-menu");
        const skel = renderToString(<Skeleton variant="card" />);
        expect(skel).toContain("shaary-skeleton");
        expect(skel).not.toContain("<style>");
        const card = read("frontend/src/components/listings/ListingCard.js");
        expect(card).toContain("shaary-liquid-heart");
        expect(card).toContain("shaary-heart-ring");
        expect(card).toContain("shaary-content-handoff");
        const tabs = renderToString(
            <Tabs value="a" onChange={() => {}}
                  tabs={[{ value: "a", label: "أ" }, { value: "b", label: "ب" }]} />);
        expect(tabs).toContain('role="tablist"');
        expect(tabs).toContain('aria-selected="true"');
    });

    test("raised size scale: type/icons/touch + glass bar geometry", () => {
        const css = read("frontend/src/index.css");
        for (const token of ["--font-size-body: 16px", "--font-size-label: 12px",
                             "--icon-md: 22px", "--touch-min: 48px"]) {
            expect(css).toContain(token);
        }
        const tw = read("frontend/tailwind.config.js");
        expect(tw).toContain("xs: ['12px'");
        expect(tw).toContain("base: ['16px'");
        const nav = read("frontend/src/components/layout/BottomNav.js");
        expect(nav).toContain("h-[72px]");
        expect(nav).toContain("h-[80px] w-[56px]");
        expect(nav).toContain("h-[22px] w-[22px]");
        const prim = read("frontend/src/components/ui/primitives.js");
        expect(prim).toContain("md: { minHeight: 52");
    });

    test("magnetic and velocity tilt are absent, with the reason recorded", () => {
        const css = read("frontend/src/index.css");
        expect(css).not.toMatch(/\.shaary-(magnetic|velocity)/i);
        const doc = read("docs/design/liquid-motion-20270101.md");
        expect(doc).toContain("Magnetic button");
        expect(doc).toContain("Velocity tilt");
        expect(doc).toContain("Rejected");
    });
});
