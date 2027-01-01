// Batch 1 identity contract: tokens, contrast-bearing choices,
// self-hosted fonts, shared components render with token styles.
import React from "react";
import { renderToString } from "react-dom/server";
import fs from "fs";
import path from "path";
import {
    Button, NotifyBadge, ListingCard, CategoryIcon, Header, Chip,
    Skeleton, EmptyState,
} from "../components/ui";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

describe("shaary identity batch 1", () => {
    test("web tokens carry brief values, no legacy palette or gradients", () => {
        const css = read("frontend/src/index.css");
        for (const v of ["#F5F5F7", "#0F0F10", "#FF6A00", "#FF7A1A",
                         "#FFB88A", "#7A3D12", "#C6F432", "#F4544A",
                         "#C24E00", "-apple-system", "system-ui",
                         "Segoe UI", "Roboto"]) {
            expect(css).toContain(v);
        }
        for (const legacy of ["#89CFF0", "#0A1128", "#D4AF37", "#4FB6E6",
                              "linear-gradient", "radial-gradient",
                              "Alexandria", "Tajawal"]) {
            expect(css).not.toContain(legacy);
        }
        const tailwind = read("frontend/tailwind.config.js");
        expect(tailwind).not.toMatch(/baby-blue|navy-deep|gold-luxury/);
    });

    test("fonts are self-hosted, no external font loading", () => {
        const html = read("frontend/public/index.html");
        expect(html).not.toContain("fonts.googleapis.com");
        expect(html).not.toContain("fonts.gstatic.com");
        expect(html).toContain('content="#F5F5F7"');
        expect(html).toContain('content="#0F0F10"');
        // og-image.png is really 512x512 (post-737 audit); the old
        // 1200 claim was false metadata.
        expect(html).toContain('og:image:width" content="512"');
        expect(html).toContain('og:image:height" content="512"');
        const manifest = JSON.parse(read("frontend/public/manifest.webmanifest"));
        expect(manifest.theme_color).toBe("#FF6A00");
        expect(manifest.background_color).toBe("#F5F5F7");
        expect(manifest.short_name).toBe("شاري");
    });

    test("primary button is orange fill with black text token", () => {
        const html = renderToString(<Button>نشر</Button>);
        expect(html).toContain("var(--primary)");
        expect(html).toContain("var(--on-primary)");
        expect(html).toContain("min-height:52px");
    });

    test("notify badge uses coral with black text token", () => {
        const html = renderToString(<NotifyBadge count={7} />);
        expect(html).toContain("var(--notify)");
        expect(html).toContain("var(--on-notify)");
        expect(renderToString(<NotifyBadge count={0} />)).toBe("");
    });

    test("listing card, category icon, header, chip render", () => {
        const card = renderToString(
            <ListingCard title="عنوان" priceLabel="100 ر.س" city="الرياض"
                         timeLabel="الآن" featured featuredLabel="مميز" />);
        expect(card).toContain("aspect-ratio:4 / 3");
        expect(card).toContain("مميز");
        const cat = renderToString(<CategoryIcon category="car" label="سيارات" />);
        expect(cat).toContain("var(--category-bg)");
        expect(cat).toContain("var(--radius-category)");
        const header = renderToString(<Header />);
        expect(header).toContain("شاري");
        expect(header).toContain("var(--bg)");
        const chip = renderToString(<Chip selected>سيارات</Chip>);
        expect(chip).toContain('aria-pressed="true"');
    });

    test("skeleton and empty state render content-shaped", () => {
        expect(renderToString(<Skeleton variant="card" />))
            .toContain("aspect-ratio:4 / 3");
        const empty = renderToString(
            <EmptyState title="فارغ" message="لا شيء" actionLabel="أضف" />);
        expect(empty).toContain("أضف");
    });

    test("server defaults and client legacy guards exist", () => {
        const workers = read("workers/src/phase5-admin.ts");
        expect(workers).toContain("primary_color: '#FF6A00'");
        expect(workers).toContain("LEGACY_THEME_COLORS");
        const seed = read("backend/seed_data.py");
        expect(seed).toContain('"primary_color": "#FF6A00"');
        expect(seed).toContain('"site_name": "شاري"');
        for (const rel of ["frontend/src/contexts/ThemeContext.js",
                           "mobile/src/ThemeContext.js"]) {
            expect(read(rel)).toContain("LEGACY_THEME_COLORS");
        }
        const guidelines = JSON.parse(read("design_guidelines.json"));
        expect(guidelines.project_name).toBe("شاري");
    });
});
