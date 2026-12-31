// Screenshot-defect regressions (2026-12-28): country sitemap home and
// deals card 404 under a country prefix, categories/nearby empty
// skeletons, Apple button shown while disabled, signup defaulting to
// Saudi Arabia in an Egypt context.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("country-prefixed SPA routes", () => {
  const app = read("../App.js");
  test("home/deals/register/login/listing/category exist per country", () => {
    expect(app).toContain('COUNTRY_ROUTE_CODES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"]');
    expect(app).toContain("path={`/${cc}`}");
    expect(app).toContain("path={`/${cc}/deals`}");
    expect(app).toContain("path={`/${cc}/register`}");
    expect(app).toContain("path={`/${cc}/listing/:id`}");
  });
  test("URL country syncs into CountryContext", () => {
    expect(app).toContain("setCountry(m[1].toUpperCase()");
  });
  test("deal card link keeps the deal country", () => {
    const deals = read("../pages/DealsPage.js");
    expect(deals).toContain("`/${cc}/listing/${encodeURIComponent(deal.id)}`");
  });
});

describe("social buttons fail closed", () => {
  const auth = read("../pages/Auth.js");
  const caps = read("../lib/authCapabilities.js");
  test("providers start disabled and stay disabled on fetch failure", () => {
    // S10: capabilities live in authCapabilities; EMPTY_CAPABILITIES is
    // all-false and is both the initial state and the fetch-failure
    // state, so no dead provider button can render.
    expect(caps).toContain(
      "google: false, apple: false, x: false, snapchat: false, telegram: false"
    );
    expect(auth).toContain("useState(EMPTY_CAPABILITIES)");
    expect(auth).not.toContain("apple: true");
    expect(auth).toContain("setCap(EMPTY_CAPABILITIES); setFailed(true)");
  });
});

describe("signup country follows browsing context", () => {
  const auth = read("../pages/Auth.js");
  test("register and OTP default from CountryContext, not hardcoded SA/EG", () => {
    expect(auth).toContain("country_code: contextCountry || \"SA\"");
    expect(auth).toContain("contextCountry || \"EG\"");
    expect(auth).toContain("countryTouchedRef");
  });
});

describe("home sections load independently", () => {
  const home = read("../pages/HomePage.js");
  test("categories are not coupled to listings via Promise.all", () => {
    expect(home).not.toContain("Promise.all([");
    expect(home).toContain('data-testid="categories-loading"');
    // Empty-without-error stays hidden; a failed request is a visible
    // retryable state (2026-12-31: silent null made categories "absent").
    expect(home).toContain("if (error !== true) return null;");
    expect(home).toContain('data-testid="categories-error"');
  });
});

describe("dial codes stay valid syntax", () => {
  test("COUNTRY_DIAL is a plain object (i18n wrap broke the build in #620)", () => {
    const auth = read("../pages/Auth.js");
    expect(auth).toContain('EG: "+20", SA: "+966"');
    expect(auth).not.toContain('tr("+20", SA:');
  });
});
