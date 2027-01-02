// Request-amplification audit (2027-01-02): unstable wrapper
// identities refired fetch effects on every render (listing load,
// chat presence/conversations/messages, profile collections, post
// drafts); country auto-detect spent /geo on every cold load; the
// SW revalidated fresh semi-static/brand copies on every hit;
// below-fold home rails fetched for bounce sessions.
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("stable wrapper identities (no per-render refetch)", () => {
  const pages = [
    "frontend/src/pages/ChatPage.js",
    "frontend/src/pages/ListingDetail.js",
    "frontend/src/pages/PostListing.js",
    "frontend/src/pages/ProfilePage.js",
    "frontend/src/pages/SearchAndMap.js",
  ];
  test.each(pages)("%s memoizes the cleaned user", (p) => {
    const src = read(p);
    expect(src).toContain("const user = useMemo(() => { try { return cleanUser(rawUser); }");
    expect(src).not.toContain("try { user = cleanUser(r.user); }");
  });

  test("navigate wrappers are useCallback-stable", () => {
    for (const p of ["ListingDetail", "PostListing", "ProfilePage"]) {
      const src = read(`frontend/src/pages/${p}.js`);
      expect(src).toContain("return useCallback((to, opts) => {");
    }
  });

  test("chat socket send/subscribe wrappers are stable", () => {
    const src = read("frontend/src/pages/ChatPage.js");
    expect(src).toContain("const send = useCallback((msg) => {");
    expect(src).toContain("const subscribe = useCallback((event, handler) => {");
  });
});

describe("country detect TTL (web + mobile)", () => {
  test("web reuses a fresh detect instead of /geo every load", () => {
    const src = read("frontend/src/contexts/CountryContext.js");
    expect(src).toContain("DETECT_OK_TTL_MS = 6 * 60 * 60 * 1000");
    expect(src).toContain("detectFresh()");
    expect(src).toContain("stampDetect(!!ip)");
  });
  test("mobile same TTL and no duplicate /auth/me in country chain", () => {
    const src = read("mobile/src/CountryContext.js");
    expect(src).toContain("DETECT_OK_TTL_MS = 6 * 60 * 60 * 1000");
    expect(src).not.toContain('api.get("/auth/me")');
    expect(src).toContain('"hp_cached_user"');
  });
});

describe("service worker revalidation suppression", () => {
  test("semi-static fresh hit revalidates only at 5+ minutes", () => {
    const src = read("frontend/public/sw.js");
    expect(src).toContain("ageMs >= 5 * 60 * 1000");
    expect(src).toContain("let networkPromise = null;");
  });
  test("brand assets revalidate at most hourly", () => {
    const src = read("frontend/public/sw.js");
    expect(src).toContain("Date.now() - cachedAt < 60 * 60 * 1000");
  });
});

describe("home rails lazy + guest gating", () => {
  test("web discovery rails wait for near-viewport", () => {
    const src = read("frontend/src/components/discovery/HomeDiscovery.js");
    expect(src).toContain("useNearViewport");
    expect(src).toContain('rootMargin: "600px"');
  });
  test("mobile recommended is guest/hydration gated, rails deferred", () => {
    const src = read("mobile/src/components/HomeDiscovery.js");
    expect(src).toContain("personalizeReady && interestsReady");
    expect(src).toContain("(signedIn || guestInterests.length > 0)");
    const home = read("mobile/src/screens/HomeScreen.js");
    expect(home).toContain("deferred={!discoveryReady}");
  });
});

describe("public-read cache wiring parity", () => {
  test("module copies are byte-identical", () => {
    expect(read("frontend/src/lib/publicReadCache.js"))
      .toBe(read("mobile/src/publicReadCache.js"));
  });
  test("both api layers dispatch + mutation-clear + no-throttle-retry", () => {
    for (const p of ["frontend/src/lib/api.js", "mobile/src/api.js"]) {
      const src = read(p);
      expect(src).toContain("createPublicReadCache");
      expect(src).toContain("CACHE_KEEP_MUTATION_RE");
      expect(src).toContain("discovery\\/listings|deals\\/today");
    }
  });
  test("bell does not fetch the list while closed; interests skip when done", () => {
    expect(read("frontend/src/components/NotificationBell.js"))
      .toContain("if (openRef.current) fetchList();");
    expect(read("frontend/src/components/InterestsOnboarding.js"))
      .toContain("!interestsPickerDone(storage, cc)");
  });
});
