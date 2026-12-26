// Cloudflare Pages Function: same-origin proxy to the Shaary Worker.
//
// Why this exists: frontend config.js BACKEND_URL="" makes the SPA call
// same-origin /api, and SEO/app-link documents must live on
// www.shaary.net — but Pages _redirects cannot proxy external domains
// (relative URLs only; external 200 rules are silently dropped).
// This middleware proxies /api/* and the SEO/discovery documents to
// https://api.shaary.net and lets everything else fall through to the
// static SPA (context.next()).
//
// Deploy requirement: the Pages project root directory must be
// `frontend` (build output `build`) so this functions/ directory is
// picked up. If the root is the repo root, move this file to
// /functions/_middleware.js instead — do not keep both.

const API_ORIGIN = "https://api.shaary.net";

const PROXY_PREFIXES = [
  "/api/",
  "/.well-known/",
  "/sitemaps/",
  "/listing/",
  "/category/",
  "/city/",
  "/model/",
  "/jobs/",
  "/answer/",
  "/market/",
  "/guides/",
];

const PROXY_EXACT = new Set([
  "/auth.md",
  "/llms.txt",
  "/llms-full.txt",
  "/docs/api",
  "/openapi.json",
  "/sitemap.xml",
  "/robots.txt",
  "/feed.xml",
  "/feed.atom",
  "/guides",
  "/compare",
  "/agent/home.md",
]);

const COUNTRIES = new Set(["sa", "ae", "kw", "qa", "bh", "om", "eg"]);
const COUNTRY_SECTIONS = new Set([
  "listing", "category", "city", "model", "jobs", "market",
]);

// Returns the Worker path to proxy to, or null to serve the SPA.
function proxyPath(pathname) {
  if (PROXY_EXACT.has(pathname)) return pathname;
  if (PROXY_PREFIXES.some((p) => pathname.startsWith(p))) return pathname;
  // Country-prefixed share form /{cc}/listing/... -> /listing/...
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && COUNTRIES.has(parts[0])) {
    if (COUNTRY_SECTIONS.has(parts[1])) return "/" + parts.slice(1).join("/");
    if (parts[1] === "sitemap.xml") return "/sitemap.xml";
    if (parts[1] === "sitemaps") return "/" + parts.slice(1).join("/");
  }
  return null;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const target = proxyPath(url.pathname);
  if (!target) return context.next();

  const upstream = new URL(target + url.search, API_ORIGIN);
  const headers = new Headers(context.request.headers);
  headers.delete("host");
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

  const init = {
    method: context.request.method,
    headers,
    redirect: "manual",
  };
  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    init.body = context.request.body;
  }
  return fetch(upstream, init);
}
