// Post-763 audit (2027-01-02): site banner chain repaired end to
// end (admin key/shape -> canonical control -> flat public shape ->
// country-scoped refetch), browse-country classification gaps
// closed, and the direct-upload _worker.js adapter now generated
// from the repo instead of appended by hand at deploy time.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("site banner chain (web + mobile parity)", () => {
  test("banner refetches per browsing country on both platforms", () => {
    const web = read("frontend/src/components/SiteBanner.js");
    expect(web).toContain("useCountry");
    expect(web).toContain("}, [country]);");
    const mob = read("mobile/src/components/SiteBannerMobile.js");
    expect(mob).toContain("useCountry");
    expect(mob).toContain("}, [country]);");
  });

  test("browseCountry copies stay byte-identical and classify site public", () => {
    const web = read("frontend/src/lib/browseCountry.js");
    const mob = read("mobile/src/browseCountry.js");
    expect(mob).toBe(web);
    expect(web).toContain('"seo", "site"');
    for (const head of ['"deal-stories"', '"real-estate"', '"trust-circle"']) {
      expect(web).toContain(head);
    }
  });

  test("workers banner control is unified under one canonical row", () => {
    const src = read("workers/src/phase5-admin.ts");
    expect(src).toContain("normalizeBannerControl");
    expect(src).toContain("key === 'banner' ? 'site_banner' : key");
    expect(src).toContain("text_ar: active ? active.text_ar : ''");
  });
});

describe("direct-upload _worker.js is generated, not hand-appended", () => {
  test("generator script + package scripts exist; postbuild untouched", () => {
    const gen = read("frontend/scripts/build-pages-worker.mjs");
    expect(gen).toContain("env.ASSETS.fetch(request)");
    expect(gen).toContain("renderPagesWorker");
    const pkg = JSON.parse(read("frontend/package.json"));
    expect(pkg.scripts["pages:worker"])
      .toBe("node scripts/build-pages-worker.mjs");
    // Advanced mode ignores _routes.json: generating _worker.js in
    // postbuild would switch git-integration deploys to it and put
    // every static asset on the Functions invocation allowance.
    expect(pkg.scripts.postbuild).not.toContain("build-pages-worker");
  });

  test("middleware header documents the generator", () => {
    expect(read("frontend/functions/_middleware.js"))
      .toContain("yarn pages:worker");
  });
});
