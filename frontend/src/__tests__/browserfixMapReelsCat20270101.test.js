// Live-browser slice 3 (2027-01-01): filter apply button cut off
// at the bottom of sheets on short screens, map/reels/category
// clipping, overlap and duplicate-label defects.
import fs from "fs";
import path from "path";

const root = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const sheet = read("frontend/src/components/ui/feedback.js");
const searchMap = read("frontend/src/pages/SearchAndMap.js");
const reels = read("frontend/src/pages/ReelsPage.js");
const category = read("frontend/src/pages/CategoryPage.js");
const app = read("frontend/src/App.js");
const top = read("frontend/src/components/layout/TopBar.js");
const fab = read("frontend/src/components/AIAssistantWidget.js");

describe("filter sheets: apply always visible (root fix)", () => {
  test("BottomSheet scroll area shrinks and scrolls internally", () => {
    expect(sheet).toContain('flex: "1 1 auto", minHeight: 0, overflowY: "auto"');
    expect(sheet).toContain('overscrollBehavior: "contain"');
    expect(sheet).toContain("dvh`");
    expect(sheet).not.toContain("height = dragY != null ? dragY : snapPoints[snap] * vh");
  });
  test("BottomSheet footer is pinned outside the scroll area, safe-area owned", () => {
    expect(sheet).toContain('data-testid="bottom-sheet-footer"');
    expect(sheet).toContain('flex: "0 0 auto"');
    expect(sheet).toContain("calc(12px + var(--safe-bottom))");
    expect(sheet).toContain('data-testid="bottom-sheet-close"');
    expect(sheet).toContain("width: 44, height: 44");
  });
  test("search + category apply live in the pinned footer, not scroll content", () => {
    for (const src of [searchMap, category]) {
      const footerAt = src.indexOf("footer={(");
      const applyAt = src.indexOf('data-testid="filters-apply-btn"');
      const panelAt = src.indexOf("filter-panel");
      expect(footerAt).toBeGreaterThan(-1);
      expect(applyAt).toBeGreaterThan(footerAt);
      expect(applyAt).toBeLessThan(panelAt);
      // exactly one apply button per page
      expect(src.split('data-testid="filters-apply-btn"').length).toBe(2);
    }
  });
  test("map sheet: pinned apply footer + internal scroll + close", () => {
    expect(searchMap).toContain("flex max-h-[calc(100%-144px)] flex-col overflow-hidden");
    expect(searchMap).toContain("min-h-0 flex-1 overflow-y-auto overscroll-contain");
    expect(searchMap).toContain('data-testid="map-filters-close"');
    expect(searchMap).toContain("shrink-0 border-t border-[var(--border)] p-3");
  });
});

describe("map: single bottom reserve, no clipping/overlap", () => {
  test("height subtracts TopBar only; layout adds no second reserve", () => {
    expect(searchMap).toContain("calc(100dvh - 65px - env(safe-area-inset-top, 0px))");
    expect(searchMap).not.toContain("calc(100dvh - 124px");
    expect(app).toContain('bare === "/map" ? ""');
    expect(searchMap).toContain("MAP_BOTTOM_RESERVE");
  });
  test("status pills wrap within the frame and hide under the sheet", () => {
    expect(searchMap).toContain("max-w-[calc(100%-24px)]");
    expect(searchMap).not.toContain("whitespace-nowrap rounded-full bg-[var(--surface)]/95");
    expect(searchMap).toContain("!filtersOpen && safeItems.length === 0");
  });
  test("count badge solid contrast; locate/count drop when no card strip", () => {
    expect(searchMap).toContain("bg-[var(--brand-black)] px-3.5");
    expect(searchMap).not.toContain("bg-[var(--brand-black)]/85");
    expect(searchMap).toContain('safeItems.length > 0 ? "bottom-[132px]" : "bottom-3"');
  });
  test("AI FAB hidden on map; duplicate all-categories row dropped", () => {
    expect(fab).toContain('p === "/map"');
    expect(searchMap).toContain('c.name_ar !== "كل الفئات"'); // i18n-data: source string under test
  });
});

describe("reels: back, one-row filters, no duplicate, balanced empty", () => {
  test("categories/cities deduped incl. the prepended all-label", () => {
    expect(reels).toContain("seenCat");
    expect(reels).toContain('c.name !== "كل الفئات"'); // i18n-data: source string under test
    expect(reels).toContain('c.name !== "كل المدن"'); // i18n-data: source string under test
  });
  test("filter row is full-width basis-0, never vw-squeezed/clipped", () => {
    expect(reels).toContain('className="flex w-full flex-nowrap gap-2"');
    expect(reels).toContain("flex-1 basis-0 truncate");
    expect(reels).not.toContain("max-w-[46vw]");
  });
  test("viewer back is a labelled solid pill; upload >=44px", () => {
    expect(reels).toContain("bg-[var(--brand-black)] px-3.5");
    expect(reels).toContain("flex min-h-11 items-center gap-1.5 whitespace-nowrap");
  });
  test("empty state card fills balance with browse action", () => {
    expect(reels).toContain("min-h-[min(480px,72dvh)]");
    expect(reels).toContain('data-testid="reels-empty-browse-btn"');
    expect(reels).toContain("env(safe-area-inset-bottom)");
  });
});

describe("category: natural buttons, one search, scrollable chips", () => {
  test("header wraps; actions shrink-0 nowrap; back is 44px", () => {
    expect(category).toContain("flex flex-wrap items-center gap-2");
    expect(category).toContain("min-h-11 shrink-0 whitespace-nowrap flex items-center");
    expect(category).toContain("flex h-11 w-11 shrink-0 items-center justify-center rounded-full");
    const follow = read("frontend/src/components/FollowTargetButton.js");
    expect(follow).toContain("min-h-11 shrink-0 whitespace-nowrap");
  });
  test("header search hidden on category (single search field)", () => {
    expect(top).toContain('barePath.startsWith("/category/")');
    expect(category.split('data-testid="category-search-input"').length).toBe(2);
  });
  test("subcategory chips snap-scroll with end indicator padding", () => {
    expect(category).toContain('data-testid="category-subcategory-chips"');
    expect(category).toContain("snap-x gap-2 overflow-x-auto no-scrollbar mb-4 pb-2 pe-8");
    expect(category).toContain("shrink-0 snap-start whitespace-nowrap min-h-11");
  });
});

describe("mobile parity: same sheet defects fixed", () => {
  test("search filters scroll shrinks, footer pinned, sheet 92%", () => {
    const mobileSearch = read("mobile/src/screens/SearchScreen.js");
    expect(mobileSearch).toContain("flexShrink: 1");
    expect(mobileSearch).not.toContain('maxHeight: "75%"');
    expect(mobileSearch).toContain('maxHeight: "92%"');
  });
  test("map filters sheet bounded with shrinking scroll area", () => {
    const mobileMap = read("mobile/src/screens/MapScreen.native.js");
    expect(mobileMap).toContain('maxHeight: "72%"');
    expect(mobileMap).toContain("filtersScroll: { flexShrink: 1 }");
  });
});
