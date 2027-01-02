import {
  applyBrowseCountry,
  classifyApiPath,
  shouldAttachBrowseCountry,
  stripCountryQuery,
} from "./browseCountry";

const SEVEN = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];

// Account surfaces that broke when the browsing country rode them
// (409 country_switch_required / 400) for a user whose account
// country differs from the browsed market.
const ACCOUNT_CALLS = [
  ["get", "/chat/conversations"],
  ["post", "/chat/send"],
  ["get", "/notifications"],
  ["get", "/notifications/unread-count"],
  ["get", "/favorites"],
  ["post", "/favorites/abc/toggle"],
  ["get", "/favorites/check-batch"],
  ["get", "/favorites/folders"],
  ["get", "/watches"],
  ["get", "/hidden-listings"],
  ["get", "/listings/me/mine"],
  ["get", "/listings/recent"],
  ["get", "/listings/reconfirm-due"],
  ["get", "/offers/mine"],
  ["get", "/following"],
  ["get", "/search/saved"],
  ["get", "/search/history"],
  ["post", "/search/save"],
  ["get", "/notification-mutes"],
  ["get", "/users/me"],
  ["get", "/users/me/price-drop-schedules"],
  ["get", "/seller/dashboard"],
  ["get", "/seller/analytics"],
  ["get", "/listings/abc/offers"],
  ["get", "/listings/abc/applications"],
  ["get", "/coins/balance"],
  ["get", "/push/subscription"],
  ["get", "/compare/set"],
  ["put", "/compare/set"],
  ["get", "/trust/badges/me"],
  ["post", "/auctions/abc/bid"],
  ["post", "/listings"],
  ["delete", "/listings/abc"],
  ["post", "/sellers/abc/follow"],
  ["post", "/listing-comments"],
  ["get", "/ai/assistant/history"],
  ["post", "/ai/buying-agent/parse"],
  ["get", "/viewings"],
  ["get", "/buy-requests/mine"],
  ["get", "/support/tickets"],
  ["get", "/deal-stories"],
  ["get", "/real-estate/unit-groups"],
  ["post", "/trust-circle/vouch"],
];

const PUBLIC_CALLS = [
  ["get", "/listings"],
  ["get", "/listings/abc"],
  ["get", "/listings/stories"],
  ["get", "/listings/map/nearby"],
  ["get", "/search/suggest"],
  ["get", "/search/trending"],
  ["get", "/meta/categories"],
  ["get", "/meta/countries"],
  ["get", "/locations/children"],
  ["get", "/sellers/abc"],
  ["get", "/sellers/abc/listings"],
  ["get", "/auctions/active"],
  ["get", "/deals/today"],
  ["get", "/seo/landing"],
  ["get", "/market/heat"],
  ["get", "/compare/listings"],
  ["get", "/geo/detect-country"],
  ["post", "/listings/abc/view"],
  ["post", "/search/log"],
  ["get", "/site/banner"],
];

describe("browseCountry classification", () => {
  test("account surfaces never receive the browsing country (all 7)", () => {
    for (const browse of SEVEN) {
      for (const [method, url] of ACCOUNT_CALLS) {
        const config = { method, url, params: { limit: 20 } };
        expect(applyBrowseCountry(config, browse)).toBe("account");
        expect(config.params.country_code).toBeUndefined();
        expect(config.params.country).toBeUndefined();
        expect(config.params.limit).toBe(20);
      }
    }
  });

  test("explicit browsing-country params are stripped from account calls", () => {
    for (const browse of SEVEN) {
      const config = {
        method: "get",
        url: `/favorites?country_code=${browse}&limit=5`,
        params: { country_code: browse, country: browse, limit: 5 },
      };
      applyBrowseCountry(config, browse);
      expect(config.url).toBe("/favorites?limit=5");
      expect(config.params).toEqual({ limit: 5 });
    }
  });

  test("public browse reads receive the browsing country (all 7)", () => {
    for (const browse of SEVEN) {
      for (const [method, url] of PUBLIC_CALLS) {
        const config = { method, url, params: {} };
        expect(applyBrowseCountry(config, browse)).toBe("public");
        expect(config.params.country_code).toBe(browse);
      }
    }
  });

  test("an explicit pin (listing's own country) is never clobbered", () => {
    for (const browse of SEVEN) {
      const pinned = SEVEN.find((c) => c !== browse);
      const config = {
        method: "get", url: "/listings/abc/similar",
        params: { country_code: pinned },
      };
      applyBrowseCountry(config, browse);
      expect(config.params.country_code).toBe(pinned);
      const inUrl = { method: "get", url: `/listings?country_code=${pinned}` };
      applyBrowseCountry(inUrl, browse);
      expect(inUrl.url).toBe(`/listings?country_code=${pinned}`);
      expect(inUrl.params).toBeUndefined();
    }
  });

  test("admin: browsing never attaches, explicit selector kept", () => {
    for (const browse of SEVEN) {
      const own = { method: "get", url: "/admin/stats", params: {} };
      expect(applyBrowseCountry(own, browse)).toBe("admin");
      expect(own.params.country_code).toBeUndefined();
      const selector = {
        method: "get", url: "/admin/overview",
        params: { country_code: browse },
      };
      applyBrowseCountry(selector, "SA");
      expect(selector.params.country_code).toBe(browse);
      const locations = {
        method: "get", url: "/locations/admin/nodes",
        params: { country_code: browse },
      };
      expect(applyBrowseCountry(locations, "SA")).toBe("admin");
      expect(locations.params.country_code).toBe(browse);
    }
  });

  test("auth and unknown paths fail closed (no attach, explicit kept)", () => {
    for (const [method, url] of [
      ["post", "/auth/login"], ["post", "/auth/register"],
      ["post", "/auth/refresh"], ["get", "/auth/me"],
      ["post", "/valuation"], ["post", "/tools/finance-calculator"],
      ["get", "/brand-new-endpoint"], ["get", ""], ["get", null],
      ["get", "/listings/%E0%A4%A"],
    ]) {
      const config = { method, url, params: {} };
      applyBrowseCountry(config, "EG");
      expect(config.params.country_code).toBeUndefined();
      expect(shouldAttachBrowseCountry(url, method)).toBe(false);
    }
    const explicit = {
      method: "post", url: "/valuation", params: { country_code: "KW" },
    };
    applyBrowseCountry(explicit, "EG");
    expect(explicit.params.country_code).toBe("KW");
  });

  test("URLSearchParams params are handled both ways", () => {
    const account = {
      method: "get", url: "/chat/conversations",
      params: new URLSearchParams("country_code=EG&archived=1"),
    };
    applyBrowseCountry(account, "EG");
    expect(account.params.get("country_code")).toBeNull();
    expect(account.params.get("archived")).toBe("1");
    const pub = { method: "get", url: "/listings", params: new URLSearchParams() };
    applyBrowseCountry(pub, "QA");
    expect(pub.params.get("country_code")).toBe("QA");
  });

  test("stripCountryQuery preserves other params and fragment", () => {
    expect(stripCountryQuery("/x?a=1&country=EG&b=2#frag")).toBe("/x?a=1&b=2#frag");
    expect(stripCountryQuery("/x?country_code=EG")).toBe("/x");
    expect(stripCountryQuery("/x")).toBe("/x");
    expect(classifyApiPath("/api/chat/conversations", "get")).toBe("account");
    expect(classifyApiPath("https://api.shaary.net/api/listings", "get")).toBe("public");
  });

  test("body country fields are never touched", () => {
    const config = {
      method: "post", url: "/search/save",
      data: { q: "x", country_code: "EG" }, params: { country_code: "EG" },
    };
    applyBrowseCountry(config, "EG");
    expect(config.data.country_code).toBe("EG");
    expect(config.params.country_code).toBeUndefined();
  });
});
