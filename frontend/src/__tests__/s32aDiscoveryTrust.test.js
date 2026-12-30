// S32a (U-081) web+mobile parity pins: explicit trust filters with
// honest meanings, one-switch saved-search mute (PATCH
// alerts_enabled, never delete), payment/deposit warning before
// phone reveal and proactively in chat. Hide/undo/manage already
// existed on both clients and stays pinned by muteScopesParity.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("S32a discovery trust parity", () => {
  const webSearch = read("../pages/SearchAndMap.js");
  const mobSearch = read("../../../mobile/src/screens/SearchScreen.js");
  const webSaved = read("../pages/AccountCollectionPage.js");
  const mobSaved = read("../../../mobile/src/screens/MoreScreens.js");
  const webDetail = read("../pages/ListingDetail.js");
  const mobDetail = read("../../../mobile/src/screens/ListingDetailScreen.js");

  test("explicit trust filter params + saved payload, both clients", () => {
    for (const src of [webSearch, mobSearch]) {
      expect(src).toContain("phone_verified_only");
      expect(src).toContain("seller_verified_only");
      expect(src).toContain("confirmed_deals_only");
      // Honest meaning line, not a vague "verified account".
      expect(src).toContain("trust-filter-meaning");
      expect(src).not.toContain("حساب موثّق فقط"); // i18n-data: retired vague label under test
    }
  });

  test("saved-search mute is the alerts switch, both clients", () => {
    for (const src of [webSaved, mobSaved]) {
      expect(src).toContain("/search/saved/");
      expect(src).toContain("alerts_enabled");
      expect(src).not.toContain('scope="search"');
    }
  });

  test("payment warning shows before reveal, both clients", () => {
    // Not gated on the number already being shown: call/WhatsApp
    // reveal-and-leave must not skip the warning.
    expect(webDetail).toContain("payment-safety-warning");
    expect(webDetail).not.toContain("showPhone === true && phone && !isOwner");
    expect(mobDetail).toContain("mobile-payment-safety-warning");
    expect(mobDetail).not.toContain("numberShown && _normalizedPhone && <View testID=\"mobile-payment-safety-warning\"");
  });

  test("proactive chat safety note, both clients", () => {
    const webChat = read("../pages/ChatPage.js");
    const mobChat = read("../../../mobile/src/screens/ChatScreen.js");
    expect(webChat).toContain("ChatSafetyNote");
    expect(mobChat).toContain("ChatSafetyNoteMobile");
    expect(read("../components/ChatSafetyBanner.js"))
      .toContain("chat-payment-safety-note");
    expect(read("../../../mobile/src/components/ChatSafetyBannerMobile.js"))
      .toContain("chat-payment-safety-note");
  });
});
