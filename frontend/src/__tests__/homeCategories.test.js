// Home categories regression: the section vanished live because
// /meta/categories answers { items: [...] } and the web treated the
// wrapper as the list. Owner ask 2026-12-31: two icon rows under the
// carousel + عرض المزيد revealing every category, premium icons.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(process.cwd(), "..", rel), "utf8");

describe("home categories two rows + more", () => {
    const home = read("frontend/src/pages/HomePage.js");
    const mobile = read("mobile/src/screens/HomeScreen.js");

    test("web unwraps items and dedupes by key", () => {
        expect(home).toContain("Array.isArray(raw.items)");
        expect(home).toContain("!seen.has(c.key)");
    });

    test("categories never vanish: fallback catalog both platforms", () => {
        for (const src of [home, mobile]) {
            expect(src).toContain("FALLBACK_CATEGORIES");
            expect(src).toContain('["cars"');
            expect(src).toContain('["auctions"');
        }
        expect(home).toContain("safeCats.length ? safeCats : FALLBACK_CATEGORIES");
        expect(mobile).toContain("FALLBACK_CATEGORIES.slice(0, 8)");
        expect(home).not.toContain("if (safeCats.length === 0) return null");
        expect(mobile).not.toContain("if (!cats.length) return null");
    });

    test("web collapsed is two rows at every width, more reveals all", () => {
        expect(home).toContain("grid-cols-4 sm:grid-cols-6 lg:grid-cols-8");
        expect(home).toContain("cats.slice(0, 16)");
        expect(home).toContain('"hidden sm:flex"');
        expect(home).toContain('"hidden lg:flex"');
        expect(home).toContain('data-testid="home-categories"');
        expect(home).toContain('data-testid="toggle-categories"');
        expect(home).toContain("aria-expanded={safeExpanded}");
    });

    test("mobile collapsed eight (4x2), more reveals all", () => {
        expect(mobile).toContain("liveCategories.slice(0, 8)");
        expect(mobile).toContain('testID="home-categories"');
    });

    test("distinct premium shape per taxonomy key, both platforms", () => {
        for (const rel of [
            "frontend/src/components/ui/CategoryIcon.js",
            "mobile/src/components/ui/CategoryIcon.js",
        ]) {
            const src = read(rel);
            for (const pair of [
                'electronics: "laptop"', 'food: "utensils"',
                'tickets_events: "ticket"', 'business: "building"',
                'equipment: "forklift"', 'beauty_health: "heartPulse"',
                'auctions: "gavel"', 'services: "wrench"',
                'kids: "baby"', 'books: "book"', 'sports: "dumbbell"',
            ]) expect(src).toContain(pair);
            // every mapped shape is actually drawn (mobile lacked
            // wrench/baby/book/dumbbell and fell back to the grid)
            for (const shape of ["wrench", "baby", "book", "dumbbell",
                "laptop", "utensils", "ticket", "building",
                "forklift", "heartPulse", "gavel"]) {
                expect(src).toMatch(new RegExp(`\\b${shape}: \\(`));
            }
        }
    });
});
