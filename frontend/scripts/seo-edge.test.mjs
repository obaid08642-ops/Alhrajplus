// SEO edge harness: runs functions/_middleware.js against the built SPA
// shell (build/index.html, CRA-minified) with a mocked Pages context.
// Run: node --test scripts/seo-edge.test.mjs   (from frontend/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const shellPath = existsSync(join(here, "..", "build", "index.html"))
  ? join(here, "..", "build", "index.html")
  : join(here, "..", "public", "index.html");
const shell = readFileSync(shellPath, "utf8");
assert.ok(shell.includes('id="root"'), "shell fixture has #root");

const { onRequest, proxyPath, seoMetaFor } = await import(
  "../functions/_middleware.js"
);

let proxiedTo = null;
globalThis.fetch = async (url) => {
  proxiedTo = String(url);
  return new Response("upstream", { status: 200 });
};

async function get(path, { method = "GET", ua = "Googlebot" } = {}) {
  proxiedTo = null;
  const request = new Request(`https://www.shaary.net${path}`, {
    method,
    headers: { "user-agent": ua },
  });
  const context = {
    request,
    next: async () =>
      new Response(shell, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          etag: '"shell"',
        },
      }),
  };
  const res = await onRequest(context);
  return { res, body: method === "HEAD" ? "" : await res.text(), proxiedTo };
}

const title = (b) => /<title>([^<]*)<\/title>/.exec(b)?.[1];
const canonical = (b) =>
  /<link rel="canonical" href="([^"]*)"/.exec(b)?.[1] ?? null;
const meta = (b, key) =>
  new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`).exec(b)?.[1];

test("home keeps home head + hreflang set", async () => {
  const { res, body } = await get("/");
  assert.equal(res.status, 200);
  assert.equal(title(body), "شاري | بيع، اشترِ، استأجر، وظّف");
  assert.equal(canonical(body), "https://www.shaary.net/");
  assert.equal((body.match(/hreflang=/g) || []).length, 8);
  assert.match(meta(body, "robots"), /^index, follow/);
});

test("country homes: per-country title/canonical/og/locale", async () => {
  const cases = {
    eg: "مصر", sa: "السعودية", ae: "الإمارات", kw: "الكويت",
    qa: "قطر", bh: "البحرين", om: "عُمان",
  };
  for (const [cc, name] of Object.entries(cases)) {
    const { res, body } = await get(`/${cc}`);
    assert.equal(res.status, 200, cc);
    assert.equal(title(body), `إعلانات مبوبة في ${name} | شاري`, cc);
    assert.equal(canonical(body), `https://www.shaary.net/${cc}`, cc);
    assert.equal(meta(body, "og:url"), `https://www.shaary.net/${cc}`, cc);
    assert.equal(meta(body, "og:locale"), `ar_${cc.toUpperCase()}`, cc);
    assert.ok(meta(body, "description").includes(name), cc);
    assert.ok(body.includes(`hreflang="ar-${cc.toUpperCase()}"`), cc);
    assert.ok(!body.includes('rel="canonical" href="https://www.shaary.net/"'), cc);
  }
});

test("country deals + unprefixed deals", async () => {
  const eg = await get("/eg/deals");
  assert.equal(title(eg.body), "صفقات اليوم الذهبية في مصر | شاري");
  assert.equal(canonical(eg.body), "https://www.shaary.net/eg/deals");
  const all = await get("/deals");
  assert.equal(canonical(all.body), "https://www.shaary.net/deals");
  assert.equal((all.body.match(/hreflang=/g) || []).length, 8);
});

test("static indexable pages get own head", async () => {
  for (const p of ["/terms", "/privacy", "/refunds", "/about", "/contact",
                   "/safety", "/download", "/auctions", "/flights"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
    assert.notEqual(title(body), "شاري | بيع، اشترِ، استأجر، وظّف", p);
    assert.match(meta(body, "robots"), /^index/, p);
  }
  const terms = await get("/terms");
  assert.equal(title(terms.body), "الشروط والأحكام | شاري");
});

test("auth/private/search routes are noindex first byte, self canonical", async () => {
  for (const p of ["/login", "/register", "/post", "/search", "/admin",
                   "/auth/callback", "/auth/google/callback", "/profile",
                   "/chat", "/wallet", "/settings", "/viewings/abc123",
                   "/car-report/xyz"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
    assert.equal(meta(body, "googlebot"), "noindex, follow", p);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, follow", p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
  }
  const egLogin = await get("/eg/login");
  assert.equal(meta(egLogin.body, "robots"), "noindex, follow");
  assert.equal(canonical(egLogin.body), "https://www.shaary.net/login");
});

test("unknown paths are true 404 + noindex + no canonical, shell still served", async () => {
  for (const p of ["/no-such-page", "/deals/today", "/eg/unknown",
                   "/xx", "/seller", "/admin/nope", "/missing.png",
                   "/EG", "/terms/extra"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 404, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
    assert.equal(canonical(body), null, p);
    assert.equal(meta(body, "og:url"), undefined, p);
    assert.ok(body.includes('id="root"'), `${p} shell body for SPA 404 page`);
  }
});

test("public dynamic deep links: 200 + self canonical", async () => {
  for (const p of ["/seller/abc123", "/company/xyz-9"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
  }
});

test("trailing slash + /index.html canonicalize with 301, query kept", async () => {
  const eg = await get("/eg/?utm=1");
  assert.equal(eg.res.status, 301);
  assert.equal(eg.res.headers.get("location"), "https://www.shaary.net/eg?utm=1");
  const idx = await get("/index.html");
  assert.equal(idx.res.status, 301);
  assert.equal(idx.res.headers.get("location"), "https://www.shaary.net/");
  const unknown = await get("/nope/");
  assert.equal(unknown.res.status, 404);
});

test("Worker-proxied routes untouched by SEO rewrite", async () => {
  for (const p of ["/api/listings", "/sitemap.xml", "/eg/sitemap.xml",
                   "/listing/abc", "/eg/listing/abc", "/category/cars",
                   "/robots.txt", "/guides", "/compare", "/city/cairo"]) {
    const { proxiedTo } = await get(p);
    assert.equal(proxiedTo, `https://api.shaary.net${p}`, p);
  }
  assert.equal(proxyPath("/eg"), null);
  assert.equal(proxyPath("/seller/abc"), null);
});

test("cache-safety + security headers preserved, etag dropped", async () => {
  const { res } = await get("/sa");
  assert.equal(res.headers.get("cache-control"),
    "public, max-age=0, must-revalidate");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("etag"), null);
});

test("HEAD unknown is 404, HEAD country is 200", async () => {
  assert.equal((await get("/nope", { method: "HEAD" })).res.status, 404);
  assert.equal((await get("/kw", { method: "HEAD" })).res.status, 200);
});

test("classifier agrees with App.js route inventory spot checks", () => {
  assert.equal(seoMetaFor("/reels").robots, "noindex, follow");
  assert.equal(seoMetaFor("/flights").status, 200);
  assert.equal(seoMetaFor("/qa/deals").canonicalPath, "/qa/deals");
  assert.equal(seoMetaFor("/auth/snapchat/callback").status, 200);
});
