import { isAccountApiPath, shouldAttachBrowseCountry } from "./browseCountry";

// Browsing country (hp_country: IP/manual) is independent of account
// country. Attaching it to account surfaces made the server refuse
// them (409 country_switch_required on chat, 400 on notifications)
// whenever the two differed -- Messages opened on an error state.
describe("browseCountry", () => {
  test("account surfaces never receive the browsing country", () => {
    for (const path of [
      "/chat/conversations", "/chat/messages/cv_1", "/chat/send",
      "/chat/presence", "/notifications", "/notifications/unread-count",
      "/notification-mutes", "/inbox/intents", "/push/preferences",
      "/favorites", "/blocks/u1", "/voice/calls", "/coins/balance",
      "/referral/me", "/auth/me", "/auth/refresh", "/admin/users",
      "/users/me", "/users/me/kyc", "/listings/me/mine",
      "/seller/dashboard", "/ai/translate", "/media/upload",
      "/offers/mine", "/buy-requests/mine", "/support/tickets",
      "/search/history", "/search/saved", "/listings/recent",
    ]) {
      expect(isAccountApiPath(path)).toBe(true);
      expect(shouldAttachBrowseCountry(path, "get")).toBe(false);
      expect(shouldAttachBrowseCountry(path, "post")).toBe(false);
    }
  });

  test("public browse surfaces keep the browsing country", () => {
    for (const path of [
      "/listings", "/listings/lst_1", "/meta/categories",
      "/meta/countries", "/search", "/sellers/u1", "/locations/children",
      "/deals/today", "/free-section", "/auctions/lst_1/state",
      "/collections/col_1", "/users/u1", "/stores/s1",
    ]) {
      expect(shouldAttachBrowseCountry(path, "get")).toBe(true);
    }
  });

  test("mutations on mixed prefixes are account actions", () => {
    expect(shouldAttachBrowseCountry("/listings", "post")).toBe(false);
    expect(shouldAttachBrowseCountry("/listings/lst_1", "patch")).toBe(false);
    expect(shouldAttachBrowseCountry("/auctions/lst_1/bid", "post")).toBe(false);
    expect(shouldAttachBrowseCountry("/listing-comments", "post")).toBe(false);
    // Public view tracking still scopes to the browsed market.
    expect(shouldAttachBrowseCountry("/listings/lst_1/view", "post")).toBe(true);
  });

  test("garbage urls fail safe to no-attach", () => {
    expect(shouldAttachBrowseCountry("", "get")).toBe(false);
    expect(shouldAttachBrowseCountry(null, "get")).toBe(false);
    expect(shouldAttachBrowseCountry(undefined, "get")).toBe(false);
    expect(isAccountApiPath("/chat/conversations?archived=1")).toBe(true);
  });
});
