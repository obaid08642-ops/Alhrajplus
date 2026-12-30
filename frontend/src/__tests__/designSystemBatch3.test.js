// Batch 3 identity contract: search, category, deals and listing
// detail (web + mobile). Tokens/components from batch 1, sticky
// search + chips + BottomSheet filters + sort + grid/list + honest
// result count, full-bleed gallery with counter, price/title/place
// order, seller/verification/safety/similar, sticky chat/call bar
// replacing the bottom bar, content-shaped skeletons, explicit
// error (never rendered as empty), optimistic favorites with
// rollback, safe-area/keyboard, no manual hex/gradient/emoji.
// Featured badge is a prop/data state only: its earning criterion
// is an owner decision and is not invented here.
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const strip = (src) => src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

const WEB_SURFACES = [
    "frontend/src/pages/SearchAndMap.js",
    "frontend/src/pages/CategoryPage.js",
    "frontend/src/pages/ListingDetail.js",
    "frontend/src/pages/DealsPage.js",
    "frontend/src/components/TaxonomyFilters.js",
    "frontend/src/components/LocationPicker.jsx",
    "frontend/src/components/MapCanvas.jsx",
    "frontend/src/components/ListingSpecs.js",
    ...fs.readdirSync(path.join(root, "frontend/src/components/listings"))
        .filter((f) => f.endsWith(".js"))
        .map((f) => `frontend/src/components/listings/${f}`),
];
const MOBILE_SURFACES = [
    "mobile/src/screens/SearchScreen.js",
    "mobile/src/screens/ListingDetailScreen.js",
    "mobile/src/screens/MapScreen.native.js",
    "mobile/src/screens/MapScreen.web.js",
    "mobile/src/components/TaxonomyFiltersMobile.js",
    "mobile/src/components/ListingCard.js",
    "mobile/src/components/Skeleton.js",
    "mobile/src/components/LocationPicker.js",
    "mobile/src/components/PriceDisplay.js",
];

describe("shaary identity batch 3", () => {
    test("no manual hex, gradients or emoji on touched surfaces", () => {
        for (const rel of [...WEB_SURFACES, ...MOBILE_SURFACES]) {
            const src = strip(read(rel));
            expect(src).not.toMatch(/#[0-9A-Fa-f]{6}\b/);
            expect(src).not.toMatch(/#[0-9A-Fa-f]{3}\b/);
            expect(src).not.toMatch(/gradient/i);
            expect(src).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
        }
    });

    test("on-* tokens exist web + mobile for filled semantic surfaces", () => {
        const css = read("frontend/src/index.css");
        for (const name of ["--on-danger", "--on-success", "--on-warning", "--on-media", "--media-overlay"]) {
            expect(css.split(name).length).toBeGreaterThan(2); // light + dark
        }
        const theme = read("mobile/src/theme.js");
        for (const name of ["onDanger", "onSuccess", "onWarning", "onMedia", "mediaOverlay"]) {
            expect(theme.split(name).length).toBeGreaterThan(2);
        }
    });

    test("web search: sticky bar, chips, BottomSheet, sort, grid/list, count, states", () => {
        const src = read("frontend/src/pages/SearchAndMap.js");
        expect(src).toContain('data-testid="search-sticky-bar"');
        expect(src).toContain("BottomSheet");
        expect(src).toContain("shaary_view_mode");
        expect(src).toContain('data-testid="search-results-count"');
        expect(src).toContain('data-testid="search-loading-skeleton"');
        expect(src).toContain("ListingCardSkeleton");
        expect(src).toContain("ErrorState");
        expect(src).toContain("EmptyState");
        expect(src).toContain("layout={viewMode}");
    });

    test("web category: in-category sticky search, BottomSheet, grid/list, states", () => {
        const src = read("frontend/src/pages/CategoryPage.js");
        expect(src).toContain('data-testid="category-search-form"');
        expect(src).toContain("BottomSheet");
        expect(src).toContain("shaary_view_mode");
        expect(src).toContain("ListingCardSkeleton");
        expect(src).toContain("ErrorState");
        expect(src).toContain("EmptyState");
    });

    test("web deals: sort, grid/list, count, skeleton, error retry, empty", () => {
        const src = read("frontend/src/pages/DealsPage.js");
        expect(src).toContain('data-testid="deals-count"');
        expect(src).toContain("shaary_view_mode");
        expect(src).toContain("ListingCardSkeleton");
        expect(src).toContain("ErrorState");
        expect(src).toContain("EmptyState");
        expect(src).toContain("retryTick");
    });

    test("web detail: gallery counter, price/title/place, sticky CTA, optimistic fav", () => {
        const src = read("frontend/src/pages/ListingDetail.js");
        expect(src).toContain('data-testid="listing-image-counter"');
        expect(src.indexOf('data-testid="listing-price"')).toBeLessThan(src.indexOf("<h1"));
        expect(src).toContain('data-testid="listing-sticky-cta"');
        expect(src).toContain("var(--safe-bottom)");
        expect(src).toContain("visualViewport"); // hide above keyboard
        expect(src).toContain('data-testid="listing-detail-loading-skeleton"');
        expect(src).toContain('data-testid="listing-detail-error"');
        expect(src).toMatch(/optimistic|rollback/i);
    });

    test("web listing card: list layout, optimistic favorite rollback, black featured", () => {
        const src = read("frontend/src/components/listings/ListingCard.js");
        expect(src).toContain('layout = "grid"');
        expect(src).toMatch(/rollback/i);
        expect(src).toContain("brand-black");
        expect(src).toContain("featuredState(listing)"); // existing data, no invented criterion
    });

    test("mobile search: palette styles, sheet filters, grid/list, skeleton, error", () => {
        const src = read("mobile/src/screens/SearchScreen.js");
        expect(src).toContain("makeStyles(palette)");
        expect(src).toContain("KeyboardAvoidingView");
        expect(src).toContain("shaary_view_mode");
        expect(src).toContain('testID="search-loading-skeleton"');
        expect(src).toContain('testID="search-error-state"');
        expect(src).toContain("layout={viewMode}");
        expect(src).not.toContain("safeColors");
    });

    test("mobile detail: counter, price/title/place, skeleton/error, sticky CTA", () => {
        const src = read("mobile/src/screens/ListingDetailScreen.js");
        expect(src).toContain('testID="listing-image-counter"');
        expect(src.indexOf('size="detail"')).toBeLessThan(src.indexOf("styles.title"));
        expect(src).toContain('testID="listing-detail-loading-skeleton"');
        expect(src).toContain('testID="listing-detail-error"');
        expect(src).toContain('testID="listing-sticky-contact-btn"');
        expect(src).toContain("insets.bottom");
        expect(src).toContain("palette.brandBlack"); // featured badge
    });

    test("mobile card: optimistic favorite rollback, list layout, notify heart", () => {
        const src = read("mobile/src/components/ListingCard.js");
        expect(src).toMatch(/optimistic/);
        expect(src).toMatch(/rollback/);
        expect(src).toContain('field(props, "layout") === "list"');
        expect(src).toContain("palette.notify");
        expect(src).toContain("palette.brandBlack");
    });

    test("mobile maps: palette pins, explicit error vs empty, skeleton", () => {
        const native = read("mobile/src/screens/MapScreen.native.js");
        expect(native).toContain("makeStyles(palette)");
        expect(native).toContain("palette.primary");
        expect(native).toContain('testID="map-empty"');
        const web = read("mobile/src/screens/MapScreen.web.js");
        expect(web).toContain("makeStyles(palette)");
        expect(web).toContain('testID="map-loading-skeleton"');
        expect(web).toContain("ErrorState");
        expect(web).toContain("EmptyState");
    });
});
