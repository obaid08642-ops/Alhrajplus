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

const { onRequest, proxyPath, seoMetaFor, shellCsp,
  edgeCacheableDoc, SCAN_PATH, profileExists } = await import(
  "../functions/_middleware.js"
);

let proxiedTo = null;
globalThis.fetch = async (url) => {
  proxiedTo = String(url);
  return new Response("upstream", { status: 200 });
};

async function get(path, { method = "GET", ua = "Googlebot", accept } = {}) {
  proxiedTo = null;
  const request = new Request(`https://www.shaary.net${path}`, {
    method,
    headers: accept
      ? { "user-agent": ua, accept }
      : { "user-agent": ua },
  });
  const context = {
    request,
    next: async () =>
      new Response(shell, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          // Pages default observed live on HTML shells; middleware
          // must strip it (shells are not a CORS resource).
          "access-control-allow-origin": "*",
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
                   "/safety", "/download", "/auctions"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
    assert.notEqual(title(body), "شاري | بيع، اشترِ، استأجر، وظّف", p);
    assert.match(meta(body, "robots"), /^index/, p);
  }
  const terms = await get("/terms");
  assert.equal(title(terms.body), "الشروط والأحكام | شاري");
});

test("country legal pages: 200 indexable, self canonical, hreflang", async () => {
  for (const p of ["/eg/privacy", "/sa/terms", "/kw/refunds",
                   "/qa/safety", "/bh/about", "/om/contact",
                   "/ae/privacy"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
    assert.match(meta(body, "robots"), /^index/, p);
    assert.equal((body.match(/hreflang=/g) || []).length, 8, p);
  }
  const eg = await get("/eg/privacy");
  assert.equal(title(eg.body), "سياسة الخصوصية | شاري");
  assert.equal(meta(eg.body, "og:locale"), "ar_EG");
  // Country delete/cancel links: real page, noindex, unprefixed canon.
  for (const p of ["/eg/delete-account", "/sa/cancel-deletion"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
  }
});

test("auth/private/search routes are noindex first byte, self canonical", async () => {
  for (const p of ["/login", "/register", "/post", "/search", "/admin",
                   "/auth/callback", "/auth/google/callback", "/profile",
                   "/chat", "/settings", "/viewings/abc123",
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
  // Discover audit 2027-01-01: country-prefixed search/map/favorites
  // were true-404 while /{cc}/compare worked.
  for (const [p, bare] of [["/sa/search", "/search"], ["/eg/map", "/map"],
                           ["/kw/favorites", "/favorites"]]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
    assert.equal(canonical(body), `https://www.shaary.net${bare}`, p);
  }
});

test("post-746: deep country sections classify, not true-404", async () => {
  // Indexable sections: self canonical + hreflang alternates.
  for (const p of ["/eg/auctions", "/sa/free", "/kw/entities",
                   "/qa/download"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
    assert.match(meta(body, "robots"), /^index/, p);
    assert.equal((body.match(/hreflang=/g) || []).length, 8, p);
  }
  // Noindex sections: 200, canonical is the bare page.
  for (const [p, bare] of [["/eg/coins", "/coins"], ["/sa/chat", "/chat"],
      ["/kw/notifications", "/notifications"],
      ["/eg/buying-agent", "/buying-agent"], ["/om/reels", "/reels"],
      ["/bh/trust", "/trust"], ["/ae/support", "/support"]]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
    assert.equal(canonical(body), `https://www.shaary.net${bare}`, p);
  }
  // Dynamic country forms.
  for (const p of ["/eg/seller/abc123", "/sa/company/xyz-9",
                   "/eg/entity/ent-1"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
  }
  for (const p of ["/eg/support/t-1", "/sa/viewings/v-1",
                   "/kw/car-report/c-1"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
  }
  // Country heals redirect inside the same country.
  for (const [p, to] of [["/eg/wallet", "/eg/coins"],
      ["/sa/referral", "/sa/coins"], ["/kw/flights", "/kw"],
      ["/qa/sell", "/qa/post"]]) {
    const { res } = await get(p);
    assert.equal(res.status, 301, p);
    assert.equal(res.headers.get("location"),
      `https://www.shaary.net${to}`, p);
  }
  const chat = await get("/eg/chat/convo-1");
  assert.equal(chat.res.headers.get("location"),
    "https://www.shaary.net/eg/chat?convo=convo-1");
  // Unknown country section still true-404s.
  const unknown = await get("/eg/no-such-section");
  assert.equal(unknown.res.status, 404);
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

test("security.txt served from static asset, other .well-known proxied", async () => {
  // Post-756 live defect: "/.well-known/" proxied security.txt to
  // api.shaary.net (JSON 404) despite the file being deployed and
  // _routes.json excluding it (ignored in advanced-mode _worker.js).
  const txt = readFileSync(
    join(here, "..", "public", ".well-known", "security.txt"), "utf8");
  for (const method of ["GET", "HEAD"]) {
    proxiedTo = null;
    const res = await onRequest({
      request: new Request(
        "https://www.shaary.net/.well-known/security.txt", { method }),
      next: async () => new Response(txt, {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    });
    assert.equal(res.status, 200, method);
    assert.equal(proxiedTo, null, `${method} must not proxy to the Worker`);
    assert.equal(res.headers.get("content-type"),
      "text/plain; charset=utf-8", method);
    assert.equal(res.headers.get("cache-control"),
      "public, max-age=86400, stale-while-revalidate=604800", method);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", method);
    const body = await res.text();
    if (method === "GET") {
      assert.ok(body.includes("Contact: https://www.shaary.net/contact"));
      assert.ok(body.includes(
        "Canonical: https://www.shaary.net/.well-known/security.txt"));
    } else {
      assert.equal(body, "");
    }
  }
  // Exact-path exemption only: Worker-owned .well-known documents
  // (app-link association files, discovery metadata) keep proxying,
  // as do near-miss variants of the security.txt path itself.
  assert.equal(proxyPath("/.well-known/security.txt"), null);
  for (const p of ["/.well-known/apple-app-site-association",
                   "/.well-known/assetlinks.json",
                   "/.well-known/oauth-authorization-server",
                   "/.well-known/ai-catalog.json",
                   "/.well-known/security.txt/",
                   "/.well-known/security.txt.bak"]) {
    assert.equal(proxyPath(p), p, p);
    const { proxiedTo: to } = await get(p);
    assert.equal(to, `https://api.shaary.net${p}`, p);
  }
});

test("cache-safety + security headers preserved, etag dropped", async () => {
  const { res } = await get("/sa");
  assert.equal(res.headers.get("cache-control"),
    "public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=300");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("etag"), null);
});

test("HEAD unknown is 404, HEAD country is 200", async () => {
  assert.equal((await get("/nope", { method: "HEAD" })).res.status, 404);
  assert.equal((await get("/kw", { method: "HEAD" })).res.status, 200);
});

test("classifier agrees with App.js route inventory spot checks", () => {
  assert.equal(seoMetaFor("/reels").robots, "noindex, follow");
  assert.equal(seoMetaFor("/flights").redirect, "/");
  assert.equal(seoMetaFor("/wallet").redirect, "/coins");
  assert.equal(seoMetaFor("/referral").redirect, "/coins");
  assert.equal(seoMetaFor("/coins").robots, "noindex, follow");
  assert.equal(seoMetaFor("/qa/deals").canonicalPath, "/qa/deals");
  assert.equal(seoMetaFor("/auth/snapchat/callback").status, 200);
});

test("noindex/admin/404 shells are private-cache, indexable stay public, no ACAO *", async () => {
  for (const p of ["/login", "/admin", "/chat", "/no-such-page"]) {
    const { res } = await get(p);
    assert.equal(res.headers.get("cache-control"), "private, no-cache", p);
    assert.equal(res.headers.get("access-control-allow-origin"), null, p);
  }
  const head404 = await get("/nope", { method: "HEAD" });
  assert.equal(head404.res.headers.get("cache-control"), "private, no-cache");
  const home = await get("/");
  assert.equal(home.res.headers.get("cache-control"),
    "public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=300");
  assert.equal(home.res.headers.get("access-control-allow-origin"), null);
});

test("CSP is a host allowlist, not bare https:/wss:", async () => {
  const headers = readFileSync(
    join(here, "..", "public", "_headers"), "utf8");
  const csp = /Content-Security-Policy:\s*(.+)/.exec(headers)?.[1] ?? "";
  assert.ok(csp, "CSP present");
  for (const directive of ["img-src", "media-src", "connect-src"]) {
    const value = new RegExp(`${directive} ([^;]+)`).exec(csp)?.[1] ?? "";
    assert.ok(value, directive);
    assert.ok(!/(^|\s)(https:|wss:|ws:)(\s|$)/.test(value),
      `${directive} must not allow any host: ${value}`);
  }
  // Hosts the app actually uses stay allowed.
  for (const host of ["https://media.shaary.net", "https://res.cloudinary.com",
                      "https://tiles.openfreemap.org",
                      "https://api.shaary.net", "wss://api.shaary.net",
                      "https://*.r2.cloudflarestorage.com",
                      "https://cloudflareinsights.com",
                      "https://static.cloudflareinsights.com"]) {
    assert.ok(csp.includes(host), host);
  }
  // frame-src is exactly the hosts code actually frames: none
  // external (S06 removed the affiliate search box + iframe ads;
  // Maps are links, nothing frames Google).
  const frameSrc = /frame-src ([^;]+)/.exec(csp)?.[1] ?? "";
  assert.equal(frameSrc,
    "'self'");
});

test("country-prefixed /{cc}/post is 200 noindex, canonical /post", async () => {
  for (const cc of ["eg", "sa", "ae", "kw", "qa", "bh", "om"]) {
    const { res, body } = await get(`/${cc}/post`);
    assert.equal(res.status, 200, cc);
    assert.equal(meta(body, "robots"), "noindex, follow", cc);
    assert.equal(canonical(body), "https://www.shaary.net/post", cc);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, follow", cc);
  }
});

test("fabricated seller/company ids are true 404, real ones stay 200", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      proxiedTo = String(url);
      return new Response("not found", { status: 404 });
    };
    for (const p of ["/seller/does-not-exist", "/company/does-not-exist"]) {
      const { res, body } = await get(p);
      assert.equal(res.status, 404, p);
      assert.equal(meta(body, "robots"), "noindex, follow", p);
      assert.equal(canonical(body), null, p);
      assert.ok(body.includes('id="root"'), `${p} shell body for SPA 404 page`);
    }
    // API failure must fail open: a real seller page never 404s
    // because the existence check itself broke.
    globalThis.fetch = async () => { throw new Error("network down"); };
    const real = await get("/seller/abc123");
    assert.equal(real.res.status, 200);
    assert.equal(canonical(real.body), "https://www.shaary.net/seller/abc123");
    globalThis.fetch = async () => new Response("boom", { status: 503 });
    assert.equal((await get("/company/xyz-9")).res.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("dead proxied deep link: HTML navigation gets SPA 404 shell, JSON caller keeps JSON", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      proxiedTo = String(url);
      return new Response(
        JSON.stringify({ detail: "not_found", code: "not_found" }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    };
    // Browser opening a shared dead listing/category link: true 404
    // status, but the SPA shell body (its 404 page), never raw JSON.
    for (const p of ["/eg/listing/dead-1", "/listing/dead-1",
                     "/sa/category/nope"]) {
      const { res, body } = await get(p, {
        accept: "text/html,application/xhtml+xml",
      });
      assert.equal(res.status, 404, p);
      assert.ok(body.includes('id="root"'), `${p} shell body`);
      assert.equal(title(body), "الصفحة غير موجودة | شاري", p);
      assert.equal(meta(body, "robots"), "noindex, follow", p);
      assert.equal(canonical(body), null, p);
      assert.equal(res.headers.get("cache-control"), "private, no-cache", p);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, follow", p);
    }
    const head = await get("/eg/listing/dead-1", {
      method: "HEAD", accept: "text/html",
    });
    assert.equal(head.res.status, 404);
    // Non-HTML callers keep the Worker's JSON error byte-for-byte.
    const json = await get("/eg/listing/dead-1", {
      accept: "application/json",
    });
    assert.equal(json.res.status, 404);
    assert.equal(JSON.parse(json.body).code, "not_found");
    // API paths are never shell-rewritten, even for HTML Accept.
    const api = await get("/api/listings/dead-1", { accept: "text/html" });
    assert.equal(api.res.status, 404);
    assert.equal(JSON.parse(api.body).code, "not_found");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("store canonical URLs (sitemap form) are 200 index, foreign store 404", async () => {
  const originalFetch = globalThis.fetch;
  try {
    // Existence is judged in the URL's own country: the API is asked
    // with that country_code, and only a definitive 404 there turns
    // the shell into a true 404 (same slug in another country must
    // not validate this URL).
    const asked = [];
    globalThis.fetch = async (url) => {
      asked.push(String(url));
      return new Response("{}", { status: 200 });
    };
    for (const cc of ["sa", "ae", "kw", "qa", "bh", "om", "eg"]) {
      const { res, body } = await get(`/${cc}/store/same-store`);
      assert.equal(res.status, 200, cc);
      assert.equal(canonical(body),
        `https://www.shaary.net/${cc}/store/same-store`, cc);
      assert.ok(!meta(body, "robots").startsWith("noindex"), cc);
    }
    assert.deepEqual(asked, ["sa", "ae", "kw", "qa", "bh", "om", "eg"].map(
      (cc) => `https://api.shaary.net/api/stores/same-store?country_code=${cc.toUpperCase()}`));
    const bare = await get("/store/same-store");
    assert.equal(bare.res.status, 200);
    assert.equal(canonical(bare.body),
      "https://www.shaary.net/store/same-store");
    globalThis.fetch = async () =>
      new Response("not found", { status: 404 });
    const foreign = await get("/eg/store/only-sa-store");
    assert.equal(foreign.res.status, 404);
    assert.equal(canonical(foreign.body), null);
    assert.equal(meta(foreign.body, "robots"), "noindex, follow");
    // Unprefixed store resolves in the visitor's browsing country
    // client-side: the edge must fail open, never 404 it.
    assert.equal((await get("/store/only-sa-store")).res.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("audit 2027-01-01: free/entities/entity indexable, private routes noindex (were true 404)", async () => {
  for (const p of ["/free", "/entities", "/entity/abc123"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
    assert.match(meta(body, "robots"), /^index/, p);
  }
  for (const p of ["/cancel-deletion", "/delete-account", "/ban-appeal",
                   "/buying-agent", "/support/ticket123"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
    assert.equal(canonical(body), `https://www.shaary.net${p}`, p);
  }
  for (const p of ["/eg/profile", "/eg/settings", "/eg/forgot-password",
                   "/eg/reset-password", "/eg/verify-email"]) {
    const { res, body } = await get(p);
    assert.equal(res.status, 200, p);
    assert.equal(meta(body, "robots"), "noindex, follow", p);
    assert.equal(canonical(body),
      `https://www.shaary.net${p.replace("/eg", "")}`, p);
  }
});

test("audit 2027-01-01: plural share links redirect to singular listing", async () => {
  for (const [from, to] of [
    ["/eg/listings/some-slug", "/eg/listing/some-slug"],
    ["/sa/listings/123", "/sa/listing/123"],
    ["/listings/123", "/listing/123"],
  ]) {
    const { res } = await get(from);
    assert.ok([301, 302, 307, 308].includes(res.status), `${from} ${res.status}`);
    assert.ok((res.headers.get("location") || "").endsWith(to),
      `${from} -> ${res.headers.get("location")}`);
  }
});

test("post-739: SEO snapshot merges into SPA shell (human direct load works)", async () => {
  const originalFetch = globalThis.fetch;
  const snapshot = '<!doctype html><html lang="ar" dir="rtl"><head>' +
    '<meta charset="utf-8"><title>تويوتا كامري &amp; المزيد</title>' +
    '<meta name="description" content="وصف الإعلان">' +
    '<meta name="robots" content="noindex,follow">' +
    '<link rel="canonical" href="https://www.shaary.net/sa/category/cars">' +
    '<link rel="alternate" hreflang="ar-SA" href="https://www.shaary.net/sa/category/cars">' +
    '<link rel="alternate" hreflang="x-default" href="https://www.shaary.net/sa/category/cars">' +
    '<meta property="og:title" content="تويوتا كامري">' +
    '<meta property="og:image" content="https://media.shaary.net/x.jpg">' +
    '<meta property="og:type" content="product">' +
    '<meta property="og:locale" content="ar_SA">' +
    '<script type="application/ld+json">{"@type":"ItemList"}</script>' +
    '</head><body><main><h1>السيارات</h1><ul><li><a href="https://www.shaary.net/sa/listing/abc">كامري</a></li></ul></main></body></html>';
  try {
    let sentHeaders = null;
    globalThis.fetch = async (url, init) => {
      proxiedTo = String(url);
      sentHeaders = init.headers;
      return new Response(snapshot, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "private, max-age=60",
          "content-security-policy": "default-src 'none'; sandbox",
          etag: '"snap"',
          "x-country-code": "SA",
        },
      });
    };
    for (const p of ["/sa/category/cars", "/category/cars", "/compare",
                     "/eg/guides", "/eg/listing/abc", "/city/riyadh"]) {
      const request = new Request(`https://www.shaary.net${p}`, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone) Safari",
          accept: "text/html",
          "if-none-match": '"old-dead-snapshot"',
        },
      });
      const context = {
        request,
        next: async () => new Response(shell, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "default-src 'self'",
            "access-control-allow-origin": "*",
            etag: '"shell"',
          },
        }),
      };
      const res = await onRequest(context);
      const body = await res.text();
      assert.equal(res.status, 200, p);
      assert.ok(body.includes('id="root"'), `${p} app root present`);
      assert.ok(body.includes('data-seo-snapshot="1"'), `${p} snapshot fallback`);
      assert.ok(body.includes("<h1>السيارات</h1>"), `${p} snapshot body kept`);
      assert.equal(title(body), "تويوتا كامري &amp; المزيد", p);
      assert.equal(canonical(body),
        "https://www.shaary.net/sa/category/cars", p);
      assert.equal(meta(body, "robots"), "noindex,follow", p);
      assert.equal(meta(body, "og:image"),
        "https://media.shaary.net/x.jpg", p);
      assert.equal(meta(body, "og:type"), "product", p);
      assert.ok(body.includes('"@type":"ItemList"'), `${p} JSON-LD kept`);
      assert.ok(body.includes('hreflang="ar-SA"'), `${p} hreflang kept`);
      // App CSP wins; snapshot sandbox CSP must not block the bundle.
      // The function now mints the real shell CSP itself (Pages
      // _headers never reaches Function responses).
      const mergedCsp = res.headers.get("content-security-policy") || "";
      assert.ok(mergedCsp.startsWith("default-src 'self'; script-src 'self'"),
        `${p} app CSP: ${mergedCsp}`);
      assert.ok(!mergedCsp.includes("sandbox"), p);
      assert.equal(res.headers.get("cache-control"),
        "private, max-age=60", p);
      assert.equal(res.headers.get("x-country-code"), "SA", p);
      assert.equal(res.headers.get("etag"), null, p);
      assert.equal(res.headers.get("access-control-allow-origin"), null, p);
      // Conditional headers stripped: no 304 resurrecting dead page.
      assert.equal(sentHeaders.get("if-none-match"), null, p);
    }
    // Non-page proxied routes stay byte-untouched.
    const apiRes = await get("/api/listings");
    assert.equal(apiRes.body, snapshot);
    assert.ok(!apiRes.body.includes('id="root"'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("discovery 2027-01-01: shells carry CSP + security headers (Function responses get no _headers)", async () => {
  const { createHash } = await import("node:crypto");
  for (const p of ["/", "/sa", "/login", "/admin", "/no-such-page", "/terms"]) {
    const { res } = await get(p);
    const csp = res.headers.get("content-security-policy") || "";
    assert.ok(csp.startsWith("default-src 'self'"), `${p} CSP present`);
    const scriptSrc = /script-src ([^;]+)/.exec(csp)?.[1] ?? "";
    assert.ok(!scriptSrc.includes("'unsafe-inline'"),
      `${p} script-src has no unsafe-inline: ${scriptSrc}`);
    assert.ok(csp.includes("frame-ancestors 'self'"), p);
    assert.ok(csp.includes("object-src 'none'"), p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN", p);
    assert.ok((res.headers.get("permissions-policy") || "")
      .includes("payment=()"), p);
    assert.ok((res.headers.get("strict-transport-security") || "")
      .includes("max-age=31536000"), p);
  }
  // Every inline executable script in the shell is hash-pinned.
  const { res } = await get("/");
  const csp = res.headers.get("content-security-policy") || "";
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m; let pinned = 0;
  while ((m = re.exec(shell)) !== null) {
    if (/\bsrc\s*=/.test(m[1] || "")) continue;
    if (/ld\+json/.test(m[1] || "")) continue;
    if (!m[2].trim()) continue;
    const digest = createHash("sha256").update(m[2], "utf8").digest("base64");
    assert.ok(csp.includes(`'sha256-${digest}'`), "inline script pinned");
    pinned += 1;
  }
  assert.ok(pinned >= 1, "shell has inline scripts to pin");
  // Redirects carry the set too.
  const redir = await get("/sa/");
  assert.equal(redir.res.status, 301);
  assert.ok((redir.res.headers.get("content-security-policy") || "")
    .startsWith("default-src 'self'"));
});

test("discovery 2027-01-01: admin SEO settings apply to country home, fail-open", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      proxiedTo = String(url);
      if (String(url).includes("/api/seo/public-settings")) {
        return Response.json({ settings: {
          site_title: "عنوان مخصص | شاري",
          site_description: "وصف مخصص للسعودية",
          meta_keywords: "كلمات, مخصصة",
          og_image: "/og-custom.png",
        } });
      }
      return new Response("upstream", { status: 200 });
    };
    const home = await get("/sa");
    assert.equal(title(home.body), "عنوان مخصص | شاري");
    assert.equal(meta(home.body, "description"), "وصف مخصص للسعودية");
    assert.equal(meta(home.body, "keywords"), "كلمات, مخصصة");
    assert.equal(meta(home.body, "og:image"),
      "https://www.shaary.net/og-custom.png");
    // Deals keeps its own title; keywords/og still apply.
    const deals = await get("/sa/deals");
    assert.ok(title(deals.body).includes("صفقات اليوم"));
    assert.equal(meta(deals.body, "keywords"), "كلمات, مخصصة");
    // Settings outage: shell still serves with built-in head.
    globalThis.fetch = async () => { throw new Error("down"); };
    const fallback = await get("/sa");
    assert.equal(fallback.res.status, 200);
    assert.ok(title(fallback.body).includes("إعلانات مبوبة في السعودية"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("middleware CSP stays in parity with public/_headers", async () => {
  const headers = readFileSync(
    join(here, "..", "public", "_headers"), "utf8");
  const fileCsp = /Content-Security-Policy:\s*(.+)/.exec(headers)?.[1] ?? "";
  const norm = (c) => c.replace(/script-src [^;]+/, "script-src X");
  assert.equal(norm(await shellCsp(shell)), norm(fileCsp));
});


// --- Usage audit 2027-01-02: invocation-saving edge behavior ---
test("scanner paths answer cheap 404 without shell rewrite", async () => {
  for (const path of ["/wp-admin/setup.php", "/.env.local",
                      "/.git/config", "/backup.sql", "/x.php"]) {
    const { res, body } = await get(path);
    assert.equal(res.status, 404, path);
    assert.ok(!body.includes('id="root"'), path);
    assert.equal(res.headers.get("cache-control"),
      "public, max-age=3600", path);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, follow", path);
  }
  for (const path of ["/admin", "/eg/terms", "/seller/abc", "/login"]) {
    assert.equal(SCAN_PATH.test(path), false, path);
  }
});

test("edgeCacheableDoc: only proven-public docs, never credentialed", () => {
  const req = (headers = {}) =>
    new Request("https://www.shaary.net/x", { headers });
  for (const path of ["/robots.txt", "/sitemap.xml", "/auth.md",
                      "/openapi.json", "/.well-known/api-catalog",
                      "/sitemaps/eg-listings.xml", "/eg/sitemap.xml",
                      "/sa/robots.txt"]) {
    assert.equal(edgeCacheableDoc(path, req()), true, path);
  }
  // llms/feed bare forms are IP-country resolved (private) and
  // /api + page sections must never be shared-cached from here.
  for (const path of ["/llms.txt", "/eg/llms.txt", "/feed.xml",
                      "/api/listings", "/listing/abc", "/eg/feed.atom"]) {
    assert.equal(edgeCacheableDoc(path, req()), false, path);
  }
  assert.equal(edgeCacheableDoc("/robots.txt", req({ cookie: "a=b" })),
    false);
  assert.equal(edgeCacheableDoc("/robots.txt",
    req({ authorization: "Bearer x" })), false);
});

test("proxy fetch carries cacheEverything only for public docs", async () => {
  const originalFetch = globalThis.fetch;
  const inits = [];
  try {
    globalThis.fetch = async (url, init) => {
      inits.push([String(url), init]);
      return new Response("upstream", { status: 200 });
    };
    await get("/robots.txt");
    await get("/llms.txt");
    await get("/api/listings?country=EG");
    assert.deepEqual(inits[0][1].cf, { cacheEverything: true });
    assert.equal(inits[1][1].cf, undefined);
    assert.equal(inits[2][1].cf, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("profileExists verdict is edge-cached (one API call per TTL)", async () => {
  const originalFetch = globalThis.fetch;
  const store = new Map();
  globalThis.caches = { default: {
    match: async (key) => store.get(key.url)?.clone(),
    put: async (key, res) => { store.set(key.url, res); },
  } };
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls += 1;
      return new Response("{}", { status: 404 });
    };
    assert.equal(await profileExists("/eg/store/ghost-shop"), false);
    assert.equal(await profileExists("/eg/store/ghost-shop"), false);
    assert.equal(calls, 1, "second verdict served from edge cache");
    // A different country is a different key: never cross-served.
    assert.equal(await profileExists("/sa/store/ghost-shop"), false);
    assert.equal(calls, 2);
    // 5xx fails open and is not cached.
    globalThis.fetch = async () => {
      calls += 1;
      return new Response("err", { status: 503 });
    };
    assert.equal(await profileExists("/kw/store/flaky-shop"), true);
    assert.equal(await profileExists("/kw/store/flaky-shop"), true);
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.caches;
  }
});
