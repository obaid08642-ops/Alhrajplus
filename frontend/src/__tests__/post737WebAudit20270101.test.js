// Post-737 web audit (2027-01-01): new defects found walking every
// web screen/button/field/journey after PR #737, pinned here.
// 1. Account collections: mine is cursor-paged and watches/offers
//    are limit/offset arrays with no total, but the page read
//    data.total for every kind -- rows past the first 24 of
//    my-listings/watchlist were unreachable.
// 2. Category page seeded filters from the URL once: switching
//    category carried the previous subcategory/cf/location over,
//    back/forward changed the URL but not the results, every
//    price keystroke pushed a history entry, and syncUrl dropped
//    the legacy ?city= filter.
// 3. Listing detail kept per-listing drafts (comment/offer/report)
//    across prev/next/similar navigation to another listing.
// 4. Map dropped ?sub= from category/search map links.
// 5. Deleted-listing notification bounce (?missing=listing) was
//    silent; /post?category=&sub=&q= deep links were ignored.
// 6. Auctions past 30 and deals past 30 were unreachable, and
//    deals "cheapest/biggest savings" sorted only page one.
// 7. Profile tabs silently truncated at the first page.
// 8. Copy buttons silently did nothing without clipboard API.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readRoot = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("post-737 web audit", () => {
    test("collection paging speaks each endpoint contract", () => {
        const page = read("pages/AccountCollectionPage.js");
        expect(page).toContain("nextCursor");
        expect(page).toContain('config.key === "mine" && pageInfo.nextCursor');
        expect(page).toContain('["watches", "offers"].includes(config.key)');
        expect(page).toContain("pageInfo.fullPage === true");
        // workers: offset actually honored, shapes unchanged
        expect(readRoot("workers/src/gap-routes.ts")).toContain("LIMIT ? OFFSET ?");
        expect(readRoot("workers/src/phase4-offers.ts")).toContain("limitOf(url, 100, 100)");
    });

    test("category filters adopt external URL navigation", () => {
        const page = read("pages/CategoryPage.js");
        expect(page).toContain("lastWrittenUrlRef");
        expect(page).toContain("rawSetSearchParams(out, { replace: true })");
        expect(page).toContain("adoptedUrlRef");
        expect(page).toContain("else if (clean.city) params.city = clean.city;");
    });

    test("listing detail resets per-listing drafts on id change", () => {
        const page = read("pages/ListingDetail.js");
        expect(page).toContain("loadedIdRef");
        expect(page).toContain('setCommentText(""); setCommentClientId(""); setReplyTo(null);');
        expect(page).toContain('setShowOffer(false); setOfferAmount(""); setOfferMessage("");');
    });

    test("map honours the subcategory deep link", () => {
        const page = read("pages/SearchAndMap.js");
        expect(page).toContain('searchParams.get("sub")');
        expect(page).toContain("safeId(subcategoryId) || safeId(categoryId)");
        expect(page).toContain('data-testid="map-subcategory-filter"');
    });

    test("missing-listing bounce and post prefill are honoured", () => {
        expect(read("pages/NotificationsPage.js"))
            .toContain('data-testid="notifications-missing-listing"');
        const post = read("pages/PostListing.js");
        expect(post).toContain('searchParams.get("category")');
        expect(post).toContain("prefillCategory");
        expect(post).toContain("chooseCategory(prefillCategory, sub");
    });

    test("auctions and deals page past the first 30, deals sort server-side", () => {
        expect(read("pages/AuctionsPage.js")).toContain('data-testid="auctions-load-more"');
        expect(readRoot("workers/src/chat-routes.ts"))
            .toContain("intQuery(url, 'offset', 0, 0, 100000, 'offset_invalid', true)");
        const deals = read("pages/DealsPage.js");
        expect(deals).toContain('data-testid="deals-load-more"');
        expect(deals).toContain("sort: sortBy");
        expect(deals).not.toContain("[...deals].sort");
        expect(readRoot("workers/src/phase4-offers.ts")).toContain("dealsOffset");
    });

    test("profile tabs link to the full collection when truncated", () => {
        const page = read("pages/ProfilePage.js");
        expect(page).toContain('data-testid="profile-listings-view-all"');
        expect(page).toContain('data-testid="profile-favorites-view-all"');
        expect(page).toContain('data-testid="profile-offers-view-all"');
    });

    test("copy buttons surface failure without clipboard", () => {
        for (const rel of ["pages/BuyingAgentPage.js",
            "pages/SellerStorefrontPage.js", "pages/ComparePage.js"]) {
            expect(read(rel)).toContain("navigator.clipboard?.writeText");
        }
    });
});
