// Post-755 audit (2027-01-02): owner slogan reaches the SEO/social
// surfaces (it was only in splash/footer/mobile home), and
// /.well-known/security.txt exists with routing + cache wiring on
// both static topologies. CSP parity lives in
// noPaymentsExposure.test.js; store-subtitle length in mobile
// contracts.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const SLOGAN = "بنقرب البايع بالشاري";

describe("slogan on SEO/social surfaces", () => {
  test("index.html meta + og + twitter + JSON-LD carry the slogan", () => {
    const html = read("frontend/public/index.html");
    const hits = html.split(SLOGAN).length - 1;
    expect(hits).toBeGreaterThanOrEqual(4);
    expect(html).toContain(
      `content="شاري — ${SLOGAN}. سوق رقمي للإعلانات المبوبة`);
  });

  test("Pages middleware home + country descriptions carry it", () => {
    const mw = read("frontend/functions/_middleware.js");
    expect(mw.split(SLOGAN).length - 1).toBeGreaterThanOrEqual(2);
  });

  test("PWA manifest description carries it", () => {
    const manifest = JSON.parse(
      read("frontend/public/manifest.webmanifest"));
    expect(manifest.description).toContain(SLOGAN);
  });

  test("home PageSEO description key is translated in 5/5 languages", () => {
    const home = read("frontend/src/pages/HomePage.js");
    const key = `شاري — ${SLOGAN}. سوق رقمي للإعلانات المبوبة في السعودية، الإمارات، الكويت، قطر، البحرين، عُمان ومصر: سيارات، عقارات، إلكترونيات، وظائف وخدمات.`;
    expect(home).toContain(key);
    const table = JSON.parse(read("frontend/src/auto_translations.json"));
    expect(Object.keys(table[key]).sort())
      .toEqual(["bn", "en", "fr", "hi", "ur"]);
    expect(table[key].en).toContain(
      "we bring the seller closer to the buyer");
  });
});

describe("security.txt (RFC 9116)", () => {
  test("file has Contact, Canonical and a future Expires", () => {
    const txt = read("frontend/public/.well-known/security.txt");
    expect(txt).toContain("Contact: https://www.shaary.net/contact");
    expect(txt).toContain(
      "Canonical: https://www.shaary.net/.well-known/security.txt");
    const expires = txt.match(/Expires: (\S+)/)[1];
    expect(Date.parse(expires)).toBeGreaterThan(Date.parse("2027-01-02"));
  });

  test("Pages _routes excludes it and both topologies cache it", () => {
    const routes = JSON.parse(read("frontend/public/_routes.json"));
    expect(routes.exclude).toContain("/.well-known/security.txt");
    expect(read("frontend/public/_headers"))
      .toContain("/.well-known/security.txt");
    const vercel = JSON.parse(read("vercel.json"));
    const entry = vercel.headers
      .find((h) => h.source === "/.well-known/security.txt");
    expect(entry).toBeTruthy();
    expect(entry.headers[0].value).toContain("max-age=86400");
  });
});
