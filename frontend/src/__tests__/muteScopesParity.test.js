// Mute-scope parity (2026-12-29 lane B): web and mobile both offer
// mute-listing, mute-seller, and mute-saved-search. Those scope
// strings are the contract with the backend (MUTE_SCOPES + migration
// 0048 CHECK + isMuted); pin them on both clients so a rename on one
// side can never silently un-mute the other again.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("mute scopes web+mobile parity", () => {
  const webDetail = read("../pages/ListingDetail.js");
  const webSaved = read("../pages/AccountCollectionPage.js");
  const mobileDetail = read("../../../mobile/src/screens/ListingDetailScreen.js");
  const mobileSaved = read("../../../mobile/src/screens/MoreScreens.js");

  test("listing + seller mute on listing detail, both clients", () => {
    for (const src of [webDetail, mobileDetail]) {
      expect(src).toContain('scope="listing"');
      expect(src).toContain('scope="seller"');
    }
  });

  test("saved-search mute on saved searches, both clients", () => {
    // S32a: saved-search mute moved to the canonical alerts_enabled
    // switch (PATCH /search/saved/:id); the legacy scope="search"
    // mute row is cleared server-side on toggle. Listing/seller
    // mutes above keep the notification-mutes scopes.
    for (const src of [webSaved, mobileSaved]) {
      expect(src).toContain("/search/saved/");
      expect(src).toContain("alerts_enabled");
      expect(src).not.toContain('scope="search"');
    }
  });

  test("both mute buttons post to the same backend route", () => {
    const web = read("../components/listings/HideMuteButtons.js");
    const mobile = read("../../../mobile/src/components/HideMuteButtonsMobile.js");
    expect(web).toContain('"/notification-mutes"');
    expect(mobile).toContain('"/notification-mutes"');
    expect(web).toContain("/hidden-listings/");
    expect(mobile).toContain("/hidden-listings/");
  });
});
