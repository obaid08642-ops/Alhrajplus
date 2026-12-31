// Proactive design audit 2026-12-31: shared-primitive state
// completeness (hover/disabled/loading/pressed), field a11y wiring,
// icon parity names, shadow/state tokens. Ratchet census lives in
// tools/check_design_consistency.py.
import React from "react";
import { renderToString } from "react-dom/server";
import fs from "fs";
import path from "path";
import {
    Button, Chip, Tabs, Input, Select, Icon, ICON_NAMES,
} from "../components/ui";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("design consistency 2026-12-31", () => {
    test("button sizes, hover class, loading spinner without <style>", () => {
        const md = renderToString(<Button>نشر</Button>);
        expect(md).toContain("shaary-btn");
        expect(md).toContain('data-variant="primary"');
        expect(md).toContain("min-height:52px");
        expect(renderToString(<Button size="sm">x</Button>))
            .toContain("min-height:48px");
        expect(renderToString(<Button size="lg">x</Button>))
            .toContain("min-height:56px");
        const loading = renderToString(<Button loading>نشر</Button>);
        expect(loading).toContain("shaary-spinner");
        expect(loading).toContain('aria-busy="true"');
        expect(loading).toContain("disabled");
        expect(loading).not.toContain("<style");
    });

    test("chip and tabs expose disabled state", () => {
        const chip = renderToString(<Chip disabled>سيارات</Chip>);
        expect(chip).toContain("disabled");
        expect(chip).toContain("shaary-chip");
        const tabs = renderToString(
            <Tabs value="a" ariaLabel="t" tabs={[
                { value: "a", label: "أ" },
                { value: "b", label: "ب", disabled: true },
            ]} />);
        expect(tabs).toContain("disabled");
        expect(tabs).toContain("var(--shadow-card)");
        expect(tabs).not.toContain("media-overlay");
    });

    test("fields wire label, error and describedby with stable ids", () => {
        // Error is not red before touch; showError (submit attempt)
        // reveals it with the stable describedby wiring.
        const untouched = renderToString(
            <Input label="السعر" error="مطلوب" />);
        expect(untouched).not.toContain('aria-invalid="true"');
        expect(untouched).not.toContain("مطلوب");
        const html = renderToString(
            <Input label="السعر" error="مطلوب" showError />);
        const id = /id="([^"]+)"/.exec(html)[1];
        expect(html).toContain(`aria-describedby="${id}-msg"`);
        expect(html).toContain(`id="${id}-msg"`);
        expect(html).toContain('aria-invalid="true"');
        const sel = renderToString(
            <Select label="المدينة" disabled
                    options={[{ value: "r", label: "الرياض" }]} />);
        expect(sel).toContain("disabled");
    });

    test("icon wrapper covers the parity name set", () => {
        for (const name of ["trash", "flag", "sparkles", "users",
                            "badgeCheck", "download", "globe", "gavel",
                            "eyeOff", "pencil", "chevronLeft",
                            "chevronRight", "arrowRight", "filter"]) {
            expect(ICON_NAMES).toContain(name);
            expect(renderToString(<Icon name={name} />)).toContain("<svg");
        }
    });

    test("state/shadow tokens exist in both themes, hover is gated", () => {
        const css = read("frontend/src/index.css");
        for (const token of ["--state-disabled-opacity",
                             "--state-pressed-opacity",
                             "--shadow-card", "--shadow-dialog",
                             "--icon-md"]) {
            expect(css.split(`${token}:`).length - 1)
                .toBeGreaterThanOrEqual(2);
        }
        expect(css).toContain("@media (hover: hover) and (pointer: fine)");
        expect(css).toContain("::placeholder");
        expect(css).toContain("forced-colors: active");
        // Disabled buttons must not take the press transform.
        expect(css).toContain(
            ':not(:disabled):not([aria-disabled="true"]):active');
    });

    test("mobile header is palette-driven, primitives press/disable", () => {
        const app = read("mobile/App.js");
        expect(app).toContain("palette.navActive");
        expect(app).not.toContain("colors.surface");
        expect(app).not.toContain("#FEF3C7");
        const prim = read("mobile/src/components/ui/primitives.js");
        expect(prim).toContain("stateTokens.pressedOpacity");
        expect(prim).toContain("stateTokens.disabledOpacity");
        const theme = read("mobile/src/theme.js");
        expect(theme).toContain("typeScale");
        expect(theme).toContain("iconSize");
    });
});
