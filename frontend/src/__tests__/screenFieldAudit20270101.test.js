/**
 * Screen-by-screen / field-by-field audit 2027-01-01. Defects pinned:
 *  1. Register "hide optional details" was a dead button when an
 *     invite link carried ?ref= (derived open state) — web + mobile.
 *  2. Taxonomy "other" free-text stole focus on every re-render.
 *  3. Web search had no clear-query button (mobile had one) and a
 *     min>max price filter silently returned zero results.
 *  4. Chat composer packed 7x44px controls in one row, crushing the
 *     textarea on phones; attachments now fold behind one toggle
 *     (mobile parity).
 *  5. Listing detail had three back affordances (one labelled
 *     "back" but going home) and the 3D button overlapped back.
 *  6. Post media error hid inside the collapsed media <details>.
 *  7. 20-24px touch targets (AI chip reject, chat banner cancel).
 */
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "mobile", rel), "utf8");

test("register optional toggle is a real toggle with invite ref", () => {
    const web = read("pages/Auth.js");
    expect(web).not.toContain("optionalOpen || !!refParam");
    expect(web).toContain("onClick={() => setOptionalOpen(!optionalOpen)}");
    const mobile = readMobile("src/screens/AuthScreens.js");
    expect(mobile).not.toContain("optionalOpen || !!initialRef");
    expect(mobile).toContain("onPress={() => setOptionalOpen(!optionalOpen)}");
});

test("taxonomy other input focuses once, never steals on re-render", () => {
    const src = read("components/TaxonomyFields.js");
    expect(src).toContain("el.dataset.otherFocused");
    expect(src).not.toContain("document.activeElement !== el) el.focus()");
});

test("web search clears query and swaps inverted price range", () => {
    const src = read("pages/SearchAndMap.js");
    expect(src).toContain('data-testid="search-clear-btn"');
    expect(src).toContain('data-testid="filter-price-range-warning"');
    expect(src).toContain("setMinPrice(safeMaxPrice); setMaxPrice(safeMinPrice)");
    const mobile = readMobile("src/screens/SearchScreen.js");
    expect(mobile).toContain("priceMin: local.priceMax, priceMax: local.priceMin");
});

test("chat composer folds attachments behind one toggle", () => {
    const src = read("pages/ChatPage.js");
    expect(src).toContain('data-testid="chat-attach-btn"');
    expect(src).toContain('data-testid="chat-attach-row"');
    // Attach row renders before/outside the input bar.
    expect(src.indexOf('data-testid="chat-attach-row"'))
        .toBeLessThan(src.indexOf('data-testid="chat-input"'));
    for (const id of ["chat-image-btn", "chat-video-btn",
        "chat-document-btn", "chat-location-btn",
        "chat-live-location-btn", "chat-mic", "chat-send"]) {
        expect(src).toContain(`data-testid="${id}"`);
    }
});

test("listing detail: no misleading duplicate back, 3D clear of back", () => {
    const src = read("pages/ListingDetail.js");
    expect(src).not.toContain('{tr(" العودة")}</Link>');
    expect(src).toContain('data-testid="listing-back-btn"');
    expect(src).toContain('data-testid="open-model3d-btn" onClick');
    expect(src).toContain("absolute top-16 end-3");
});

test("auth card does not duplicate the global back bar", () => {
    const src = read("pages/Auth.js");
    expect(src).not.toContain('{tr(" الرئيسية")}</Link>');
});

test("post media error renders outside collapsed details", () => {
    const src = read("pages/PostListing.js");
    expect(src).toContain('data-testid="media-error"');
    expect(src.indexOf('data-testid="media-error"'))
        .toBeLessThan(src.indexOf('data-testid="media-summary-details"'));
});

test("no sub-44px touch targets left in audited controls", () => {
    const post = read("pages/PostListing.js");
    expect(post).not.toContain('className="w-5 h-5 rounded-full text-[var(--danger)]');
    const chat = read("pages/ChatPage.js");
    expect(chat).not.toContain('className="w-6 h-6 rounded-full hover:bg-[var(--surface)]');
});

test("owner bigger-type scale 12/14/16/20/26 on web and mobile", () => {
    const tw = fs.readFileSync(
        path.join(__dirname, "..", "..", "tailwind.config.js"), "utf8");
    for (const needle of ["xs: ['12px'", "sm: ['14px'", "base: ['16px'",
        "lg: ['20px'", "'2xl': ['26px'"]) {
        expect(tw).toContain(needle);
    }
    const theme = readMobile("src/theme.js");
    expect(theme).toContain(
        "typeScale = { label: 12, small: 14, body: 16, h2: 20, h1: 26 }");
    expect(theme).toContain("iconSize = { sm: 18, md: 22, lg: 26, xl: 30 }");
});
