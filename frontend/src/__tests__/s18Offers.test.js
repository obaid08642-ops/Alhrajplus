// S18 offers completion contract (web + mobile parity): buyer
// withdraw, buyer counter-back, amount-warning confirms, mobile
// offer message (was always ""), accepted -> cv_ conversation link,
// withdrawn/superseded labels. Server behaviour is proven in
// workers/test/s18-offers-complete-20261230.test.mjs; this pins the
// client surfaces to the same contract.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const readMobile = (rel) => fs.readFileSync(
    path.join(SRC, "..", "..", "mobile", "src", rel), "utf8");

describe("S18 web offers", () => {
    const collection = read("pages/AccountCollectionPage.js");
    const profile = read("pages/ProfilePage.js");
    const detail = read("pages/ListingDetail.js");

    test("offers page: withdraw + buyer counter + chat link + labels", () => {
        expect(collection).toContain('"withdraw"');
        expect(collection).toContain('decide(offer, "withdraw")');
        expect(collection).toContain("buyerCountered");
        expect(collection).toContain("/chat?convo=");
        expect(collection).toContain("superseded");
        expect(collection).toContain("reserve_until");
    });

    test("profile: offers tab restored beside the menu entry (integration)", () => {
        // Post-724 integration restored the profile collection tabs;
        // /offers above stays the canonical offers surface and the
        // menu entry reaches it too.
        expect(profile).toContain('data-testid="tab-offers"');
        expect(profile).toContain('data-testid="menu-offers"');
    });

    test("amount warnings confirm before sending (detail + counters)", () => {
        for (const src of [detail, collection]) {
            expect(src).toContain("confirm_above_asking");
            expect(src).toContain("confirm_far_below_asking");
        }
    });
});

describe("S18 mobile offers", () => {
    const offers = readMobile("screens/OffersScreen.js");
    const detail = readMobile("screens/ListingDetailScreen.js");

    test("offer message is a real input, sent to the server", () => {
        expect(detail).toContain('testID="mobile-offer-message"');
        expect(detail).toContain("offerMessage");
        expect(detail).not.toContain('amount, message: ""');
    });

    test("offers screen: withdraw + buyer counter + chat + labels", () => {
        expect(offers).toContain('decide(offer, "withdraw")');
        expect(offers).toContain("offer-withdraw-");
        expect(offers).toContain('"Chat", { convo: offer.conversation_id');
        expect(offers).toContain('"withdrawn", "superseded"');
        expect(offers).toContain("confirm_above_asking");
        expect(detail).toContain("confirm_far_below_asking");
    });
});
