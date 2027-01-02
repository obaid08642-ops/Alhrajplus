// Cloudflare Pages Function: same-origin proxy to the Shaary Worker,
// plus an SEO edge rewrite for SPA shell responses.
//
// Why this exists: frontend config.js BACKEND_URL="" makes the SPA call
// same-origin /api, and SEO/app-link documents must live on
// www.shaary.net — but Pages _redirects cannot proxy external domains
// (relative URLs only; external 200 rules are silently dropped).
// This middleware proxies /api/* and the SEO/discovery documents to
// https://api.shaary.net and lets everything else fall through to the
// static SPA (context.next()).
//
// SEO edge rewrite (2026-12-29): the SPA shell is identical for every
// route, so first byte for /eg, /sa, /terms, /login ... carried the
// HOME title/canonical/og (react-helmet only fixes it after JS runs),
// and unknown paths returned 200 + index + home canonical (soft-404).
// For shell responses this middleware now rewrites title / description
// / canonical / og / twitter / robots per route at the edge, adds
// hreflang alternates for the country homes and deals pages, marks
// private/auth/search routes noindex in the first byte, and returns a
// true 404 (shell body, so the SPA still renders its 404 page and any
// #access_token auth-return hash is still captured client-side) for
// paths that match no SPA route. Dynamic public deep links that are
// not Worker-proxied (/seller/:id, /company/:id) get a self canonical;
// listing/category/city/model/jobs/answer/market/guides/compare are
// proxied to the Worker, whose SEO snapshot is merged INTO the SPA
// shell below (mergeSnapshotIntoShell): the Worker page alone is a
// dead static document (no #root, no bundle, CSP sandbox), so a human
// opening/refreshing/sharing any of those URLs landed on bare text
// with no navigation or actions (live audit 2027-01-01 post-739).
// Titles/descriptions mirror src/components/SEO.js PageSEO output and
// the page components; country names mirror CountryContext. No GA /
// verification values are invented here — those placeholders stay
// fail-closed in index.html until the owner provisions real values.
//
// Deploy requirement: the Pages project root directory must be
// `frontend` (build output `build`) so this functions/ directory is
// picked up. If the root is the repo root, move this file to
// /functions/_middleware.js instead — do not keep both.
// Direct-upload (advanced-mode) deploys have no functions/: run
// `yarn pages:worker` after the build to generate build/_worker.js
// from this file (scripts/build-pages-worker.mjs) — never append
// the adapter by hand.

const API_ORIGIN = "https://api.shaary.net";
const SITE_ORIGIN = "https://www.shaary.net";
const BRAND = "شاري";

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
  "/compare/",
  "/docs/",
  "/agent/",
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
  "answer", "guides", "compare",
]);

// Country display names mirror src/contexts/CountryContext.js (name_ar).
const COUNTRY_NAMES_AR = {
  sa: "السعودية",
  ae: "الإمارات",
  kw: "الكويت",
  qa: "قطر",
  bh: "البحرين",
  om: "عُمان",
  eg: "مصر",
};
const COUNTRY_CODES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"];

const HOME_TITLE = "شاري | بيع، اشترِ، استأجر، وظّف";
const HOME_DESCRIPTION =
  "شاري — بنقرب البايع بالشاري. سوق رقمي للإعلانات المبوبة في السعودية، الإمارات، الكويت، قطر، البحرين، عُمان ومصر: سيارات، عقارات، إلكترونيات، وظائف وخدمات.";
const INDEX_ROBOTS = "index, follow, max-image-preview:large, max-snippet:-1";
const NOINDEX_ROBOTS = "noindex, follow";

// Indexable static SPA routes (no NoIndexSEO in src/App.js). Title and
// description mirror each page's PageSEO props; PageSEO appends
// " | شاري" to the page title, mirrored here.
const STATIC_INDEXABLE = {
  "/download": {
    title: "حمّل التطبيق",
    description: "حمّل تطبيق شاري: تجربة أسرع، إشعارات فورية، ودردشة لحظية على جوالك",
  },
  "/terms": {
    title: "الشروط والأحكام",
    description: "شروط استخدام منصة شاري للإعلانات المبوبة المباشرة بين البائع والمشتري",
  },
  "/privacy": {
    title: "سياسة الخصوصية",
    description: "سياسة خصوصية شاري: ما نجمعه وكيف نستخدمه ونحميه",
  },
  "/refunds": {
    title: "سياسة المجانية وعدم الدفع",
    description: "سياسة المجانية وعدم الدفع على شاري: كل الميزات مجانية والظهور عادل",
  },
  "/safety": {
    title: "مركز السلامة",
    description: "مركز سلامة شاري: تجنّب الاحتيال عند البيع والشراء المباشر",
  },
  "/about": {
    title: "عن شاري",
    description: "عن شاري: منصة إعلانات مبوبة مباشرة بين البائع والمشتري بدون وسيط",
  },
  "/contact": {
    title: "تواصل معنا",
    description: "تواصل مع فريق شاري للدعم والاستفسارات",
  },
  "/auctions": {
    title: "المزادات الحية",
    description: "مزادات حية على شاري: سيارات وعقارات ومقتنيات، ومزايدة فورية بين البائع والمشتري مباشرة",
  },
  "/deals": {
    title: "صفقات اليوم الذهبية",
    description: "أفضل الأسعار تحت متوسط السوق — صفقات اليوم على شاري، بيع وشراء مباشر بدون وسيط",
  },
  "/free": {
    title: "القسم المجاني — عطاء وإعادة استخدام",
    description: "أشياء مجانية للعطاء وإعادة الاستخدام في دولتك، بلا دفع ولا رسوم، والاستلام بالاتفاق المباشر في مكان عام.",
  },
  "/entities": {
    title: "المعارض والوكالات والمتاجر",
    description: "معارض ووكالات ومتاجر مجانية في دولتك على شاري — أنشئ كيانك مجانًا دون اشتراك أو رسوم.",
  },
};

// SPA routes wrapped in NoIndexSEO in src/App.js (auth, account,
// search, admin, private surfaces). First byte must say noindex with a
// self canonical instead of inheriting the indexable home shell.
const NOINDEX_TITLES = {
  "/login": "تسجيل الدخول",
  "/register": "إنشاء حساب",
  "/forgot-password": "استعادة كلمة المرور",
  "/reset-password": "تعيين كلمة مرور جديدة",
  "/verify-email": "تأكيد البريد الإلكتروني",
  "/auth/callback": "تسجيل الدخول",
  "/auth/google/callback": "تسجيل الدخول",
  "/auth/x/callback": "تسجيل الدخول",
  "/auth/snapchat/callback": "تسجيل الدخول",
  "/my-applications": "طلباتي",
  "/my-cars": "سياراتي",
  "/post": "انشر إعلانك",
  "/chat": "المحادثات",
  "/profile": "حسابي",
  "/favorites": "المفضلة",
  "/watchlist": "قائمة المتابعة",
  "/price-alerts": "تنبيهات الأسعار",
  "/my-listings": "إعلاناتي",
  "/seller-dashboard": "لوحة البائع",
  "/my-reports": "بلاغاتي",
  "/viewings": "المعاينات",
  "/adjacent": "إعلانات قريبة",
  "/seller-tools": "أدوات البائع",
  "/trust": "الثقة والأمان",
  "/trust-transparency": "الثقة والشفافية",
  "/offers": "العروض",
  "/following": "المتابَعون",
  "/saved-searches": "عمليات بحث محفوظة",
  "/hidden-listings": "إعلانات مخفية",
  "/buy-requests": "طلبات الشراء",
  "/verify-seller": "توثيق البائع",
  "/support": "الدعم",
  "/notifications": "الإشعارات",
  "/coins": "العملات المكتسبة والدعوات",
  "/search": "البحث",
  "/map": "الخريطة",
  "/admin": "الإدارة",
  "/admin/appeals": "الطعون",
  "/reels": "ريلز",
  "/settings": "الإعدادات",
  "/cancel-deletion": "إلغاء حذف الحساب",
  "/delete-account": "حذف الحساب",
  "/ban-appeal": "الاعتراض على الحظر",
  "/buying-agent": "وكيل الشراء",
};

// Returns the Worker path to proxy to, or null to serve the SPA.
function proxyPath(pathname) {
  // /.well-known/security.txt is a static Pages asset
  // (public/.well-known/security.txt), NOT a Worker document: the
  // "/.well-known/" prefix below proxied it to api.shaary.net, which
  // has no such route, so it answered a JSON 404 live post-756 even
  // though the file was in the deployment. The _routes.json exclude
  // cannot save it in direct-upload advanced mode (_worker.js),
  // where _routes.json is ignored and this middleware receives every
  // request. Exempt the exact path only: every other .well-known
  // document (apple-app-site-association, assetlinks.json, OAuth /
  // discovery metadata) is Worker-owned and keeps proxying.
  if (pathname === "/.well-known/security.txt") return null;
  if (PROXY_EXACT.has(pathname)) return pathname;
  if (PROXY_PREFIXES.some((p) => pathname.startsWith(p))) return pathname;
  // IndexNow key file /<key>.txt (Worker route ^/[A-Za-z0-9-]{8,128}\.txt$):
  // without this the SPA shell answers and key verification fails.
  if (/^\/[A-Za-z0-9-]{8,128}\.txt$/.test(pathname)) return pathname;
  // Country-prefixed canonical form /{cc}/listing/... etc. MUST reach the
  // Worker with the prefix intact: phase7-seo strips /{cc} itself and uses
  // it as the explicit country (canonicals, per-country sitemaps, cache
  // key). Stripping it here silently re-homed every country URL to the
  // IP/default country (EG) — e.g. /sa/sitemap.xml served the EG index.
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && COUNTRIES.has(parts[0])) {
    if (COUNTRY_SECTIONS.has(parts[1])) return pathname;
    if (parts[1] === "sitemap.xml" || parts[1] === "sitemaps") return pathname;
    if (parts[1] === "robots.txt" || parts[1] === "llms.txt" ||
        parts[1] === "llms-full.txt" || parts[1] === "feed.xml" ||
        parts[1] === "feed.atom") return pathname;
  }
  return null;
}

function countryAlternates(suffix) {
  // Mirrors HomePage/DealsPage PageSEO alternates: ar-{CC} per country
  // home (or deals page) plus x-default for the unprefixed form.
  const alternates = COUNTRY_CODES.map((cc) => ({
    lang: `ar-${cc.toUpperCase()}`,
    path: `/${cc}${suffix}`,
  }));
  alternates.push({ lang: "x-default", path: suffix || "/" });
  return alternates;
}

// Classify an SPA pathname (already known not to be Worker-proxied).
// Returns { status, title, description, canonicalPath|null, robots,
// locale, alternates } or { redirect } for trailing-slash / shell-file
// canonicalization. Unknown paths are a true 404 with no canonical.
function seoMetaFor(pathname) {
  if (pathname === "/index.html") return { redirect: "/" };
  // Legacy notification deep links named routes the SPA never had
  // (/chat/<convoId> from every chat/missed-call push, /sell from
  // seller-demand, /admin/listings/<id> from moderation pings):
  // direct loads (web-push tap) hit the true-404 branch. Redirect
  // to the real screens; query strings are preserved by onRequest.
  const legacyChat = /^\/chat\/([^/]+)$/.exec(pathname);
  if (legacyChat) return { redirect: `/chat?convo=${legacyChat[1]}` };
  if (pathname === "/sell") return { redirect: "/post" };
  // Earned-only coins live at /coins; legacy wallet links heal there.
  if (pathname === "/wallet" || pathname === "/referral") return { redirect: "/coins" };
  if (pathname === "/flights") return { redirect: "/" };
  // Country-prefixed twins of the heals above (post-746 audit):
  // /eg/wallet, /sa/flights, /kw/sell, /eg/chat/{convo} previously
  // answered the true-404 branch while the bare forms redirected.
  const ccHeal = /^\/(sa|ae|kw|qa|bh|om|eg)\/(wallet|referral|flights|sell)$/.exec(pathname);
  if (ccHeal) {
    return { redirect: ccHeal[2] === "flights" ? `/${ccHeal[1]}`
      : ccHeal[2] === "sell" ? `/${ccHeal[1]}/post`
      : `/${ccHeal[1]}/coins` };
  }
  const ccChat = /^\/(sa|ae|kw|qa|bh|om|eg)\/chat\/([^/]+)$/.exec(pathname);
  if (ccChat) return { redirect: `/${ccChat[1]}/chat?convo=${ccChat[2]}` };
  // Share links built as /{cc}/listings/{slug} (plural) never matched
  // an SPA route or a Worker section: every shared listing link 404'd
  // for humans. Heal to the singular canonical form.
  const pluralListing = /^\/(sa|ae|kw|qa|bh|om|eg)\/listings\/([^/]+)$/.exec(pathname);
  if (pluralListing) return { redirect: `/${pluralListing[1]}/listing/${pluralListing[2]}` };
  const pluralBare = /^\/listings\/([^/]+)$/.exec(pathname);
  if (pluralBare) return { redirect: `/listing/${pluralBare[1]}` };
  if (/^\/admin\/listings\/[^/]+$/.test(pathname)) {
    return { redirect: "/admin?tab=moderation" };
  }
  // Trailing slash on a known route canonicalizes to the slash-less
  // form the sitemaps and PageSEO canonicals already use.
  const bare = pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
  const meta = seoMetaBare(bare);
  if (meta && bare !== pathname && meta.status === 200) {
    return { redirect: bare };
  }
  return meta;
}

function seoMetaBare(pathname) {
  if (pathname === "/") {
    return {
      status: 200,
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      canonicalPath: "/",
      robots: INDEX_ROBOTS,
      locale: "ar_SA",
      alternates: countryAlternates(""),
    };
  }

  const parts = pathname.split("/").filter(Boolean);

  // Country home /{cc} and country deals /{cc}/deals.
  if (parts.length === 1 && COUNTRIES.has(parts[0])) {
    const cc = parts[0];
    const name = COUNTRY_NAMES_AR[cc];
    return {
      status: 200,
      title: `إعلانات مبوبة في ${name} | ${BRAND}`,
      description: `شاري — بنقرب البايع بالشاري. سوق رقمي للإعلانات المبوبة في ${name}: سيارات، عقارات، إلكترونيات، وظائف وخدمات.`,
      canonicalPath: `/${cc}`,
      robots: INDEX_ROBOTS,
      locale: `ar_${cc.toUpperCase()}`,
      alternates: countryAlternates(""),
    };
  }
  if (parts.length === 2 && COUNTRIES.has(parts[0]) && parts[1] === "deals") {
    const cc = parts[0];
    const name = COUNTRY_NAMES_AR[cc];
    return {
      status: 200,
      title: `صفقات اليوم الذهبية في ${name} | ${BRAND}`,
      description: `أفضل الأسعار تحت متوسط السوق — صفقات اليوم على شاري في ${name}، بيع وشراء مباشر بدون وسيط`,
      canonicalPath: `/${cc}/deals`,
      robots: INDEX_ROBOTS,
      locale: `ar_${cc.toUpperCase()}`,
      alternates: countryAlternates("/deals"),
    };
  }
  // Country-prefixed legal/static pages (/{cc}/terms, /{cc}/privacy,
  // /{cc}/refunds, /{cc}/safety, /{cc}/about, /{cc}/contact): the
  // mobile deep-link resolver and per-country sitemaps use this
  // form, but it fell into the true-404 branch while the unprefixed
  // page worked. Indexable, self-canonical, ar-{CC} alternates +
  // x-default — the country home/deals pattern.
  if (parts.length === 2 && COUNTRIES.has(parts[0]) &&
      STATIC_INDEXABLE[`/${parts[1]}`] &&
      ["terms", "privacy", "refunds", "safety", "about", "contact"]
        .includes(parts[1])) {
    const page = STATIC_INDEXABLE[`/${parts[1]}`];
    return {
      status: 200,
      title: `${page.title} | ${BRAND}`,
      description: page.description,
      canonicalPath: pathname,
      robots: INDEX_ROBOTS,
      locale: `ar_${parts[0].toUpperCase()}`,
      alternates: countryAlternates(`/${parts[1]}`),
    };
  }
  // Country-prefixed SPA sections (post-746 audit): EVERY bare SPA
  // route now answers under /{cc}/... in App.js, so the edge must
  // classify the prefixed form instead of true-404ing it (only
  // login/register/post/profile/settings/auth/search/map/favorites
  // were listed; /eg/auctions, /sa/coins, /kw/chat, /eg/free ...
  // 404'd at the edge). Indexable sections keep a self canonical +
  // ar-{CC} alternates (the legal/deals pattern above); noindex
  // sections canonicalize to the bare page (same screen, one URL).
  // Unknown sections still fall through to the true 404 below.
  if (parts.length === 2 && COUNTRIES.has(parts[0])) {
    const section = parts[1];
    const page = STATIC_INDEXABLE[`/${section}`];
    if (page && ["download", "auctions", "free", "entities"]
        .includes(section)) {
      return {
        status: 200,
        title: `${page.title} | ${BRAND}`,
        description: page.description,
        canonicalPath: pathname,
        robots: INDEX_ROBOTS,
        locale: `ar_${parts[0].toUpperCase()}`,
        alternates: countryAlternates(`/${section}`),
      };
    }
    if (Object.hasOwn(NOINDEX_TITLES, `/${section}`)) {
      return {
        status: 200,
        title: `${NOINDEX_TITLES[`/${section}`]} | ${BRAND}`,
        description: HOME_DESCRIPTION,
        canonicalPath: `/${section}`,
        robots: NOINDEX_ROBOTS,
        locale: `ar_${parts[0].toUpperCase()}`,
        alternates: [],
      };
    }
  }

  const staticPage = STATIC_INDEXABLE[pathname];
  if (staticPage) {
    return {
      status: 200,
      title: `${staticPage.title} | ${BRAND}`,
      description: staticPage.description,
      canonicalPath: pathname,
      robots: INDEX_ROBOTS,
      locale: "ar_SA",
      alternates: pathname === "/deals" ? countryAlternates("/deals") : [],
    };
  }

  if (Object.hasOwn(NOINDEX_TITLES, pathname)) {
    return {
      status: 200,
      title: `${NOINDEX_TITLES[pathname]} | ${BRAND}`,
      description: HOME_DESCRIPTION,
      canonicalPath: pathname,
      robots: NOINDEX_ROBOTS,
      locale: "ar_SA",
      alternates: [],
    };
  }

  // Private dynamic routes (NoIndexSEO in App.js).
  if (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?(?:car-report|viewings)\/[^/]+$/.test(pathname)) {
    return {
      status: 200,
      title: `${pathname.includes("/car-report/") ? "تقرير السيارة" : "المعاينة"} | ${BRAND}`,
      description: HOME_DESCRIPTION,
      canonicalPath: pathname,
      robots: NOINDEX_ROBOTS,
      locale: "ar_SA",
      alternates: [],
    };
  }

  // Public dynamic deep links served by the SPA (not Worker-proxied):
  // existence is decided client-side/API, but first byte must not claim
  // the home canonical. Self canonical; helmet refines title/robots.
  // Store pages are the sitemap canonical form (/{cc}/store/{slug},
  // sellers sitemap + store-share canonical_path) and the unprefixed
  // /store/{slug} SPA route: both previously fell into the true-404
  // branch, so every seller URL the sitemap submits answered 404.
  const storeMatch = /^\/(?:(sa|ae|kw|qa|bh|om|eg)\/)?store\/[^/]+$/.exec(pathname);
  if (storeMatch) {
    return {
      status: 200,
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      canonicalPath: pathname,
      robots: INDEX_ROBOTS,
      locale: storeMatch[1] ? `ar_${storeMatch[1].toUpperCase()}` : "ar_SA",
      alternates: [],
    };
  }
  if (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?entity\/[^/]+$/.test(pathname)) {
    return {
      status: 200,
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      canonicalPath: pathname,
      robots: INDEX_ROBOTS,
      locale: "ar_SA",
      alternates: [],
    };
  }
  if (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?support\/[^/]+$/.test(pathname)) {
    return {
      status: 200,
      title: `الدعم | ${BRAND}`,
      description: HOME_DESCRIPTION,
      canonicalPath: pathname,
      robots: NOINDEX_ROBOTS,
      locale: "ar_SA",
      alternates: [],
    };
  }
  if (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?(?:seller|company)\/[^/]+$/.test(pathname)) {
    return {
      status: 200,
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      canonicalPath: pathname,
      robots: INDEX_ROBOTS,
      locale: "ar_SA",
      alternates: [],
    };
  }

  // No SPA route matches: true 404, noindex, no canonical/og:url.
  return {
    status: 404,
    title: `الصفحة غير موجودة | ${BRAND}`,
    description: HOME_DESCRIPTION,
    canonicalPath: null,
    robots: NOINDEX_ROBOTS,
    locale: "ar_SA",
    alternates: [],
  };
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function setMeta(html, attr, key, content) {
  const pattern = new RegExp(
    `<meta\\s+${attr}="${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s+content="[^"]*"\\s*/?>`,
  );
  const tag = `<meta ${attr}="${key}" content="${escapeAttr(content)}" />`;
  if (pattern.test(html)) return html.replace(pattern, tag);
  return html.replace(/<\/head>/i, `${tag}</head>`);
}

// Rewrite the SPA shell head for one route. Pure string transform over
// our own shell (authored + CRA-minified forms both match); exported
// for the Node harness in scripts/seo-edge.test.mjs.
function rewriteShell(html, meta) {
  const canonicalUrl = meta.canonicalPath === null
    ? null
    : SITE_ORIGIN + meta.canonicalPath;
  let out = html.replace(
    /<title>[^<]*<\/title>/i,
    `<title>${escapeAttr(meta.title)}</title>`,
  );
  out = setMeta(out, "name", "title", meta.title);
  out = setMeta(out, "name", "description", meta.description);
  out = setMeta(out, "name", "robots", meta.robots);
  out = setMeta(out, "name", "googlebot", meta.robots);
  out = setMeta(out, "property", "og:title", meta.title);
  out = setMeta(out, "property", "og:description", meta.description);
  out = setMeta(out, "property", "og:locale", meta.locale);
  out = setMeta(out, "name", "twitter:title", meta.title);
  out = setMeta(out, "name", "twitter:description", meta.description);

  const canonicalPattern = /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/;
  if (canonicalUrl === null) {
    out = out.replace(canonicalPattern, "");
    out = out.replace(/<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/, "");
    out = out.replace(/<meta\s+name="twitter:url"\s+content="[^"]*"\s*\/?>/, "");
  } else {
    out = setMeta(out, "property", "og:url", canonicalUrl);
    out = setMeta(out, "name", "twitter:url", canonicalUrl);
    const alternates = (meta.alternates || [])
      .map((alt) =>
        `<link rel="alternate" hreflang="${alt.lang}" href="${SITE_ORIGIN}${alt.path}" />`)
      .join("");
    const canonicalTag =
      `<link rel="canonical" href="${escapeAttr(canonicalUrl)}" />${alternates}`;
    out = canonicalPattern.test(out)
      ? out.replace(canonicalPattern, canonicalTag)
      : out.replace(/<\/head>/i, `${canonicalTag}</head>`);
  }
  return out;
}

// --- SEO snapshot + SPA shell merge ---------------------------------
// The Worker renders listing/category/city/model/jobs/answer/market/
// guides/compare as a standalone snapshot (phase7-seo page()): correct
// meta/canonical/JSON-LD/body for crawlers, but no app at all. Serving
// it verbatim made every direct human load of those journeys a dead
// page. Merge instead: shell keeps its bundle/styles/manifest, the
// snapshot contributes title/description/robots/canonical/hreflang/
// og/twitter/JSON-LD and its <main> as pre-JS fallback inside #root
// (React's first render replaces it; no-JS and crawlers still read
// the full snapshot content). Same bytes for bots and humans — no
// cloaking, no UA sniffing.
function decodeEntities(value) {
  // Snapshot values arrive HTML-escaped; rewriteShell/setMeta escape
  // again, so decode first or titles with & render as &amp; literally.
  return value
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function snapshotMeta(snapshot, attr, key) {
  const pattern = new RegExp(
    `<meta\\s+${attr}="${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s+content="([^"]*)"`,
  );
  const m = pattern.exec(snapshot);
  return m ? decodeEntities(m[1]) : null;
}

function mergeSnapshotIntoShell(shell, snapshot) {
  const rawTitle = /<title>([^<]*)<\/title>/i.exec(snapshot)?.[1];
  const title = rawTitle ? decodeEntities(rawTitle) : rawTitle;
  const description = snapshotMeta(snapshot, "name", "description");
  const canonical = /<link\s+rel="canonical"\s+href="([^"]*)"/.exec(snapshot)?.[1];
  const main = /<main>([\s\S]*)<\/main>/i.exec(snapshot)?.[1];
  if (!title || !main) return null;
  let canonicalPath = null;
  if (canonical) {
    try {
      const u = new URL(canonical);
      if (u.origin === SITE_ORIGIN) canonicalPath = u.pathname;
    } catch (_) { /* foreign canonical: drop rather than claim it */ }
  }
  const alternates = [...snapshot.matchAll(
    /<link\s+rel="alternate"\s+hreflang="([^"]*)"\s+href="([^"]*)"/g,
  )].map((m) => {
    try {
      const u = new URL(m[2]);
      return u.origin === SITE_ORIGIN
        ? { lang: m[1], path: u.pathname } : null;
    } catch (_) { return null; }
  }).filter(Boolean);
  let out = rewriteShell(shell, {
    status: 200,
    title,
    description: description || HOME_DESCRIPTION,
    canonicalPath,
    robots: snapshotMeta(snapshot, "name", "robots") || INDEX_ROBOTS,
    locale: snapshotMeta(snapshot, "property", "og:locale") || "ar_SA",
    alternates,
  });
  // Share-card fields rewriteShell does not own: a listing's own photo
  // and type must win over the shell's generic og-image.
  for (const [attr, key] of [
    ["property", "og:image"], ["property", "og:type"],
    ["name", "twitter:image"], ["name", "twitter:card"],
  ]) {
    const value = snapshotMeta(snapshot, attr, key);
    if (value) out = setMeta(out, attr, key, value);
  }
  // Structured data from the snapshot (already </script>-escaped by
  // the Worker) joins the shell head verbatim.
  const jsonLd = [...snapshot.matchAll(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/g,
  )].map((m) => m[0]).join("");
  if (jsonLd) out = out.replace(/<\/head>/i, `${jsonLd}</head>`);
  // Language/direction follow the snapshot (?lang=en landings).
  const lang = /<html\s+lang="([a-zA-Z-]{2,16})"\s+dir="(rtl|ltr)"/.exec(snapshot);
  if (lang) {
    out = out.replace(/<html\s+lang="[^"]*"\s+dir="[^"]*"/,
      `<html lang="${lang[1]}" dir="${lang[2]}"`);
  }
  // Snapshot body as the #root fallback. Inline style only (shell CSS
  // is class-based and unknown to snapshot markup); React clears it.
  const fallback = `<main data-seo-snapshot="1" style="max-width:720px;margin:0 auto;padding:24px 16px;font-family:system-ui,sans-serif;line-height:1.8">${main}</main>`;
  if (!/<div id="root"><\/div>/.test(out)) return null;
  return out.replace(/<div id="root"><\/div>/,
    `<div id="root">${fallback}</div>`);
}

// Public seller/company deep links: existence is an API fact, so a
// fabricated id must not answer 200 + index + self-canonical
// (soft-404 that search engines index as a real storefront). Ask
// the Worker once at the edge; only a definitive API 404 turns the
// shell into a true 404. Any other outcome (200, 5xx, network
// error, timeout) fails open with the normal shell so a real
// seller page never breaks because the check did.
async function profileExists(pathname) {
  // Country-prefixed store: existence is judged in THAT country only
  // (same slug may exist in another country; it must not validate
  // this URL). Unprefixed /store/{slug} resolves against the
  // visitor's browsing country client-side, so the edge fails open.
  const store = /^\/(sa|ae|kw|qa|bh|om|eg)\/store\/([^/]+)$/.exec(pathname);
  const m = /^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?(seller|company)\/([^/]+)$/.exec(pathname);
  if (!store && !m) return true;
  const apiPath = store
    ? `/api/stores/${store[2]}?country_code=${store[1].toUpperCase()}`
    : m[1] === "seller"
      ? `/api/sellers/${m[2]}`
      : `/api/employers/${m[2]}`;
  // Usage audit 2027-01-02: cache the existence verdict at the edge
  // (Cache API, this PoP). Every crawler/share hit on a seller/store
  // URL otherwise costs a second Worker invocation + D1 read on top
  // of this Pages invocation. Only definitive verdicts are stored:
  // exists 300s, definitive 404 60s (a just-created store heals
  // within a minute); 5xx/network/timeout fail open and are never
  // cached. Key is the exact API path, so countries never cross.
  const cacheKey = new Request(new URL(apiPath, API_ORIGIN).toString());
  const edgeCache = typeof caches !== "undefined" && caches.default
    ? caches.default : null;
  if (edgeCache) {
    try {
      const hit = await edgeCache.match(cacheKey);
      if (hit) return hit.headers.get("x-profile-exists") === "1";
    } catch (_) { /* cache down: fall through to the API check */ }
  }
  try {
    const res = await fetch(new URL(apiPath, API_ORIGIN), {
      method: "GET",
      headers: { accept: "application/json" },
      // Existence is stable for minutes (quota audit post-757):
      // edge-cache the check instead of one Worker request per
      // seller/company/store page view. A brand-new profile URL
      // probed before creation may 404 for up to the TTL.
      cf: { cacheTtl: 300, cacheEverything: true },
      signal: typeof AbortSignal !== "undefined" &&
        typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(2500)
        : undefined,
    });
    const exists = res.status !== 404;
    if (edgeCache && (res.status === 200 || res.status === 404)) {
      try {
        await edgeCache.put(cacheKey, new Response(null, {
          headers: {
            "cache-control": `public, max-age=${exists ? 300 : 60}`,
            "x-profile-exists": exists ? "1" : "0",
          },
        }));
      } catch (_) { /* best-effort: verdict already decided */ }
    }
    return exists;
  } catch (_) {
    return true;
  }
}

export { proxyPath, seoMetaFor, rewriteShell, profileExists, mergeSnapshotIntoShell };

// Cache honesty per route class: indexable public shells may be
// shared-cached (revalidated every time, so a new deploy wins at
// once); noindex/auth/admin shells and true 404s must never be
// labelled "public" -- a shared cache storing /login or /admin
// shells (or a 404) under a public directive is exactly the
// misleading header this replaces. private+no-cache still lets the
// browser keep a copy it must revalidate before reuse.
function shellCacheControl(meta) {
  // Indexable shells (quota audit post-757): browsers still
  // revalidate (max-age=0, a new deploy wins at once for humans),
  // but the shared edge may serve the rewritten shell for 60s
  // (+5 min stale-while-revalidate) instead of invoking this
  // Pages Function -- and, on country homes, the SEO-settings
  // fetch -- for every single navigation/crawl hit.
  return meta.status === 200 && !meta.robots.startsWith("noindex")
    ? "public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=300"
    : "private, no-cache";
}


// Security headers for shell responses (discovery audit 2027-01-01):
// Cloudflare Pages _headers applies ONLY to static-asset responses,
// never to Pages Function responses -- so every HTML shell this
// middleware rewrites (home, country homes, login, admin, 404, the
// merged SEO snapshot) shipped live with NO Content-Security-Policy
// at all, despite _headers carrying one and the merge code assuming
// "shell headers carry the app CSP". The function must set the set
// itself. Values mirror public/_headers /* exactly; CSP script-src
// hashes the shell's own inline scripts at runtime (the same bodies
// scripts/csp-inline-hashes.mjs pins into build/_headers), so no
// 'unsafe-inline' is needed and a build-env change cannot desync it.
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-frame-options": "SAMEORIGIN",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy":
    "camera=(self), microphone=(self), geolocation=(self), payment=(), usb=()",
};
const CSP_TAIL =
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' data: https://fonts.gstatic.com; " +
  "img-src 'self' data: blob: https://media.shaary.net " +
  "https://res.cloudinary.com https://tiles.openfreemap.org " +
  "https://lh3.googleusercontent.com https://pbs.twimg.com " +
  "https://*.sc-cdn.net https://www.googletagmanager.com " +
  "https://www.google-analytics.com; " +
  "media-src 'self' blob: https://media.shaary.net " +
  "https://res.cloudinary.com; " +
  "connect-src 'self' https://tiles.openfreemap.org " +
  "https://api.shaary.net wss://api.shaary.net " +
  "https://*.r2.cloudflarestorage.com https://us.i.posthog.com " +
  "https://us-assets.i.posthog.com https://www.googletagmanager.com " +
  "https://www.google-analytics.com " +
  "https://region1.google-analytics.com " +
  "https://cloudflareinsights.com https://static.cloudflareinsights.com; " +
  "frame-src 'self'; worker-src 'self' blob:; manifest-src 'self'; " +
  "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; " +
  "form-action 'self'";
const CSP_SCRIPT_HOSTS =
  "https://www.googletagmanager.com https://us.i.posthog.com " +
  "https://us-assets.i.posthog.com https://static.cloudflareinsights.com";
let cspMemo = { key: null, value: null };

async function shellCsp(html) {
  // HEAD/redirect: no body to hash; reuse the memoized shell CSP
  // from this isolate when a GET already computed it.
  if (typeof html !== "string" && cspMemo.value) return cspMemo.value;
  const bodies = [];
  if (typeof html === "string") {
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      if (/\bsrc\s*=/.test(m[1] || "")) continue;
      if (/type\s*=\s*["']application\/ld\+json["']/.test(m[1] || "")) continue;
      if (m[2].trim()) bodies.push(m[2]);
    }
  }
  const key = bodies.join("\u0000");
  if (cspMemo.key === key && cspMemo.value) return cspMemo.value;
  const hashes = [];
  for (const body of bodies) {
    const digest = await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(body));
    let bin = "";
    for (const byte of new Uint8Array(digest)) bin += String.fromCharCode(byte);
    hashes.push(`'sha256-${btoa(bin)}'`);
  }
  const value = "default-src 'self'; script-src 'self' " +
    [...new Set(hashes)].sort().join(" ") +
    (hashes.length ? " " : "") + CSP_SCRIPT_HOSTS + "; " + CSP_TAIL;
  cspMemo = { key, value };
  return value;
}

async function applySecurityHeaders(headers, html) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  headers.set("content-security-policy", await shellCsp(html));
  return headers;
}

// Admin SEO settings (site title/description/keywords/og image per
// country) were saved to D1 but consumed nowhere: the panel's save
// always failed (flat body vs {settings}) and even a stored value
// changed nothing live. The Worker now exposes the allowlisted
// values at /api/seo/public-settings; country home/deals shells
// apply them at the edge. Fail-open with a short timeout: a settings
// outage must never break or delay the shell beyond the budget.
function applySeoSettings(html, settings, { titleAndDescription }) {
  if (!settings || typeof settings !== "object") return html;
  const clean = (v, max) => typeof v === "string" &&
    v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v)
    ? v.trim() : null;
  let out = html;
  const title = titleAndDescription ? clean(settings.site_title, 200) : null;
  const description = titleAndDescription
    ? clean(settings.site_description, 500) : null;
  const keywords = clean(settings.meta_keywords, 500);
  const ogImage = clean(settings.og_image, 500);
  if (title) {
    out = out.replace(/<title>[^<]*<\/title>/i,
      `<title>${escapeAttr(title)}</title>`);
    out = setMeta(out, "name", "title", title);
    out = setMeta(out, "property", "og:title", title);
    out = setMeta(out, "name", "twitter:title", title);
  }
  if (description) {
    out = setMeta(out, "name", "description", description);
    out = setMeta(out, "property", "og:description", description);
    out = setMeta(out, "name", "twitter:description", description);
  }
  if (keywords) out = setMeta(out, "name", "keywords", keywords);
  if (ogImage && (/^\/[A-Za-z0-9._~%/-]*$/.test(ogImage) &&
      !ogImage.startsWith("//") || /^https:\/\/[^\s"'<>]+$/.test(ogImage))) {
    const absolute = ogImage.startsWith("/")
      ? SITE_ORIGIN + ogImage : ogImage;
    out = setMeta(out, "property", "og:image", absolute);
    out = setMeta(out, "name", "twitter:image", absolute);
  }
  return out;
}

async function fetchSeoSettings(country) {
  try {
    const res = await fetch(
      `${API_ORIGIN}/api/seo/public-settings?country=${country}`,
      {
        headers: { accept: "application/json" },
        signal: typeof AbortSignal !== "undefined" &&
          typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(800) : undefined,
        cf: { cacheTtl: 300, cacheEverything: true },
      });
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === "object" ? data.settings : null;
  } catch (_) {
    return null;
  }
}

export { shellCsp, applySeoSettings };

// Usage audit 2027-01-02: proven-public discovery documents may be
// stored by the edge cache in front of api.shaary.net (the Worker
// already labels them public/s-maxage=3600 and country-independent:
// bare robots/sitemap index are forcePublic, .well-known/auth.md/
// openapi are static metadata, /sitemaps/* and /{cc}/robots|sitemap
// carry the country in the path). Live check 2027-01-02: robots.txt
// was a cache HIT but sitemap.xml was DYNAMIC despite s-maxage --
// XML/text is not cache-eligible by default, cacheEverything makes
// it eligible while still respecting the origin Cache-Control.
// Deliberately NOT eligible: llms/feed (bare forms are IP-country
// resolved and labelled private -- shared-caching them could cross
// countries), /api/* (mixed private/public), page sections (merged
// shell must stay fresh), and anything credentialed.
const EDGE_CACHE_EXACT = new Set([
  "/robots.txt", "/sitemap.xml", "/auth.md", "/openapi.json",
]);
function edgeCacheableDoc(pathname, request) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (request.headers.get("cookie") ||
      request.headers.get("authorization")) return false;
  if (EDGE_CACHE_EXACT.has(pathname)) return true;
  if (pathname.startsWith("/.well-known/") ||
      pathname.startsWith("/sitemaps/")) return true;
  const parts = pathname.split("/").filter(Boolean);
  return parts.length >= 2 && COUNTRIES.has(parts[0]) &&
    (parts[1] === "robots.txt" || parts[1] === "sitemap.xml" ||
     parts[1] === "sitemaps");
}

// Vulnerability-scanner paths (usage audit 2027-01-02): these never
// match an SPA route or a public asset in this app, yet each one
// previously cost a full shell fetch + head rewrite to answer 404.
// Answer cheaply and label it public-cacheable so a zone cache rule
// (owner step, docs/CF-FREE-TIER-USAGE-2027-01-02.md) can absorb
// repeat scans before they reach the Function at all. Extensions
// that could be real future public assets (.js/.css/.png/...) are
// deliberately not listed: those still fall through to the shell
// classification so a new static file can never be masked.
const SCAN_PATH = /^(?:\/(?:wp-admin|wp-login\.php|wp-content|wp-includes|xmlrpc\.php|\.env(?:\.[a-z0-9]+)?|\.git|\.aws|phpmyadmin|adminer)(?:\/.*)?|.*\.(?:php|asp|aspx|jsp|env|sql|bak|old|swp))$/i;

export { edgeCacheableDoc, SCAN_PATH };

export async function onRequest(context) {
  const url = new URL(context.request.url);
  // Static security.txt (see proxyPath): serve the deployed asset
  // via context.next() (ASSETS in advanced mode) before any proxy
  // decision, with the content type + cache policy public/_headers
  // declares -- _headers does not apply to Function responses, and
  // in advanced mode it may not apply at all, so set them here.
  if (url.pathname === "/.well-known/security.txt" &&
      (context.request.method === "GET" ||
       context.request.method === "HEAD")) {
    const asset = await context.next();
    if (asset.status !== 200) return asset;
    const headers = new Headers(asset.headers);
    headers.set("content-type", "text/plain; charset=utf-8");
    headers.set("cache-control",
      "public, max-age=86400, stale-while-revalidate=604800");
    headers.set("x-content-type-options", "nosniff");
    return new Response(
      context.request.method === "HEAD" ? null : asset.body,
      { status: 200, headers });
  }
  const target = proxyPath(url.pathname);
  if (target) {
    const upstream = new URL(target + url.search, API_ORIGIN);
    const headers = new Headers(context.request.headers);
    headers.delete("host");
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
    const parts = url.pathname.split("/").filter(Boolean);
    const cc = COUNTRIES.has(parts[0]) ? parts[0] : null;
    const section = cc ? parts[1] : parts[0];
    const isPageSection = COUNTRY_SECTIONS.has(section);
    if (isPageSection && context.request.method === "GET") {
      // A conditional request could earn a 304 for the OLD dead
      // snapshot body cached pre-merge; always fetch the snapshot so
      // the merged shell+snapshot document is what gets cached now.
      headers.delete("if-none-match");
      headers.delete("if-modified-since");
    }

    const init = {
      method: context.request.method,
      headers,
      redirect: "manual",
    };
    if (edgeCacheableDoc(url.pathname, context.request)) {
      init.cf = { cacheEverything: true };
    }
    if (context.request.method !== "GET" && context.request.method !== "HEAD") {
      init.body = context.request.body;
    }
    const upstreamRes = await fetch(upstream, init);
    // Live SEO page (200 HTML snapshot): merge it into the SPA shell
    // so humans get the working app and crawlers/no-JS keep the full
    // snapshot meta + body (see mergeSnapshotIntoShell). Any failure
    // in the merge falls back to the snapshot verbatim, never a 500.
    if (isPageSection && context.request.method === "GET" &&
        upstreamRes.status === 200 &&
        (upstreamRes.headers.get("content-type") || "").includes("text/html")) {
      const snapshot = await upstreamRes.clone().text();
      if (!snapshot.includes('id="root"')) {
        const shellRes = await context.next();
        const shellType = shellRes.headers.get("content-type") || "";
        if (shellRes.status === 200 && shellType.includes("text/html")) {
          const shell = await shellRes.text();
          const merged = shell.includes('id="root"')
            ? mergeSnapshotIntoShell(shell, snapshot) : null;
          if (merged) {
            // Shell headers carry the app CSP/security set; the
            // snapshot's `default-src 'none'; sandbox` CSP would
            // block the bundle, and its etag/length describe the
            // unmerged body. Cache policy + country + robots stay
            // the Worker's, decided per URL/country there.
            const mergedHeaders = new Headers(shellRes.headers);
            mergedHeaders.delete("content-length");
            mergedHeaders.delete("etag");
            mergedHeaders.delete("access-control-allow-origin");
            mergedHeaders.set("content-type", "text/html; charset=utf-8");
            for (const name of ["cache-control", "vary",
                                "x-country-code", "x-robots-tag"]) {
              const value = upstreamRes.headers.get(name);
              if (value) mergedHeaders.set(name, value);
            }
            await applySecurityHeaders(mergedHeaders, shell);
            return new Response(merged, {
              status: 200, headers: mergedHeaders,
            });
          }
        }
      }
      return upstreamRes;
    }
    // Dead public deep link (deleted/expired listing, category, city...):
    // the Worker answers a JSON 404, which a browser renders as raw
    // {"detail":"not_found"} text -- a shared dead link must land on the
    // SPA 404 page instead, with the true 404 status kept. Only for
    // page-like proxied sections and HTML navigations; API clients and
    // JSON callers keep the Worker's JSON error untouched.
    const isPageDeepLink = isPageSection &&
      parts.length >= (cc ? 3 : 2);
    const accept = context.request.headers.get("accept") || "";
    if (upstreamRes.status !== 404 || !isPageDeepLink ||
        (context.request.method !== "GET" &&
         context.request.method !== "HEAD") ||
        !accept.includes("text/html") ||
        (upstreamRes.headers.get("content-type") || "")
          .includes("text/html")) {
      return upstreamRes;
    }
    const shellRes = await context.next();
    const shellType = shellRes.headers.get("content-type") || "";
    if (shellRes.status !== 200 || !shellType.includes("text/html")) {
      return upstreamRes;
    }
    const meta = {
      status: 404,
      title: `الصفحة غير موجودة | ${BRAND}`,
      description: HOME_DESCRIPTION,
      canonicalPath: null,
      robots: NOINDEX_ROBOTS,
      locale: cc ? `ar_${cc.toUpperCase()}` : "ar_SA",
      alternates: [],
    };
    const shellHeaders = new Headers(shellRes.headers);
    shellHeaders.delete("content-length");
    shellHeaders.delete("etag");
    shellHeaders.set("cache-control", shellCacheControl(meta));
    shellHeaders.delete("access-control-allow-origin");
    shellHeaders.set("x-robots-tag", "noindex, follow");
    const html = await shellRes.text();
    if (!html.includes('id="root"')) return upstreamRes;
    await applySecurityHeaders(shellHeaders, html);
    if (context.request.method === "HEAD") {
      return new Response(null, { status: 404, headers: shellHeaders });
    }
    return new Response(rewriteShell(html, meta), {
      status: 404,
      headers: shellHeaders,
    });
  }

  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    return context.next();
  }

  if (SCAN_PATH.test(url.pathname)) {
    const scanHeaders = await applySecurityHeaders(new Headers(), null);
    scanHeaders.set("content-type", "text/plain; charset=utf-8");
    scanHeaders.set("cache-control", "public, max-age=3600");
    scanHeaders.set("x-robots-tag", "noindex, follow");
    return new Response(
      context.request.method === "HEAD" ? null : "not found\n",
      { status: 404, headers: scanHeaders });
  }

  let meta = seoMetaFor(url.pathname);
  if (meta.status === 200 &&
      (/^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?(?:seller|company)\/[^/]+$/.test(url.pathname) ||
       /^\/(?:sa|ae|kw|qa|bh|om|eg)\/store\/[^/]+$/.test(url.pathname)) &&
      !(await profileExists(url.pathname))) {
    meta = {
      status: 404,
      title: `الصفحة غير موجودة | ${BRAND}`,
      description: HOME_DESCRIPTION,
      canonicalPath: null,
      robots: NOINDEX_ROBOTS,
      locale: "ar_SA",
      alternates: [],
    };
  }
  if (meta.redirect) {
    const sep = meta.redirect.includes("?")
      ? (url.search ? "&" + url.search.slice(1) : "")
      : url.search;
    const redirectHeaders = await applySecurityHeaders(new Headers(), null);
    redirectHeaders.set("location",
      new URL(meta.redirect + sep, url.origin).toString());
    return new Response(null, { status: 301, headers: redirectHeaders });
  }

  const response = await context.next();
  const contentType = response.headers.get("content-type") || "";
  if (response.status !== 200 || !contentType.includes("text/html")) {
    return response;
  }
  if (context.request.method === "HEAD") {
    const headers = new Headers(response.headers);
    headers.set("cache-control", shellCacheControl(meta));
    // HTML shells are not a CORS resource; Pages' default
    // Access-Control-Allow-Origin: * on them is misleading.
    headers.delete("access-control-allow-origin");
    if (meta.robots.startsWith("noindex")) {
      headers.set("x-robots-tag", "noindex, follow");
    }
    // No body to hash on HEAD; the memoized CSP from the last GET
    // shell (same deploy) is reused when present.
    await applySecurityHeaders(headers, null);
    return new Response(null, { status: meta.status, headers });
  }

  const html = await response.text();
  // Only the SPA shell is rewritten. A real static HTML file (e.g.
  // /voice-call.html) has no #root mount and passes through untouched;
  // a missing asset that fell back to the shell is classified above
  // (unknown path -> 404) instead of soft-200 HTML.
  if (!html.includes('id="root"')) {
    const staticHeaders = new Headers(response.headers);
    staticHeaders.delete("content-length");
    staticHeaders.delete("etag");
    await applySecurityHeaders(staticHeaders, html);
    return new Response(html, {
      status: response.status,
      headers: staticHeaders,
    });
  }

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  // Rewritten per URL: never let a shared cache serve one route's head
  // for another, and revalidate so a new deploy's shell wins at once.
  // Noindex/404 shells are private (see shellCacheControl).
  headers.set("cache-control", shellCacheControl(meta));
  headers.delete("access-control-allow-origin");
  if (meta.robots.startsWith("noindex")) {
    headers.set("x-robots-tag", "noindex, follow");
  }
  await applySecurityHeaders(headers, html);
  let out = rewriteShell(html, meta);
  const homeMatch = /^\/(sa|ae|kw|qa|bh|om|eg)(\/deals)?$/.exec(url.pathname);
  if (homeMatch && meta.status === 200) {
    const settings = await fetchSeoSettings(homeMatch[1].toUpperCase());
    out = applySeoSettings(out, settings,
      { titleAndDescription: !homeMatch[2] });
  }
  return new Response(out, {
    status: meta.status,
    headers,
  });
}
