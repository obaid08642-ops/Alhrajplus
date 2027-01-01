// Edge-cache busting for non-hashed root assets (post-752 audit).
//
// The zone cache rule ("Cache static assets edge 30d") stores every
// js/css/png/ico/svg/woff response at the edge for 30 days with
// edge_ttl override_origin, so the `Cache-Control: no-cache` in
// _headers never reaches the edge for fixed-name assets: after the
// #752 deploy, /sw.js was still served from some PoPs as two older
// builds (Age up to ~3.2 days) and /og-image.png as the pre-logo
// image, until a manual purge. Hashed CRA bundles are immune; the
// fixed-name root assets below are not.
//
// This postbuild step stamps each such asset reference with
// ?v=<content-hash> in the built HTML/manifest and rewrites the
// service-worker registration URL in the JS bundles, so a changed
// asset is a new cache key at every PoP on the next deploy, with no
// purge and no zone-rule change required. Unchanged assets keep
// their URL and their edge cache. Fails the build if an expected
// reference disappears, rather than silently shipping unstamped.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const buildDir = process.argv[2]
  || join(dirname(fileURLToPath(import.meta.url)), '..', 'build');

const ASSETS = [
  'sw.js', 'boot.js', 'config.js', 'posthog-loader.js',
  'voice-call.js', 'voice-call.css',
  'og-image.png', 'favicon.ico', 'favicon-32.png', 'favicon-192.png',
  'favicon-512.png', 'favicon-maskable-512.png', 'apple-touch-icon.png',
];

const hashOf = (name) => {
  const path = join(buildDir, name);
  if (!existsSync(path)) throw new Error(`stamp-static-assets: missing build/${name}`);
  return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12);
};

const stamps = new Map(ASSETS.map((name) => [name, hashOf(name)]));

// Stamp references inside a text file: "/name" (optionally absolute
// URL, the path part matches) immediately followed by a quote.
function stampFile(rel, required) {
  const path = join(buildDir, rel);
  if (!existsSync(path)) {
    if (required.length) throw new Error(`stamp-static-assets: missing build/${rel}`);
    return;
  }
  let text = readFileSync(path, 'utf8');
  const hit = new Set();
  for (const [name, hash] of stamps) {
    const re = new RegExp(`/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\?v=[0-9a-f]{12})?(?=["'])`, 'g');
    text = text.replace(re, () => { hit.add(name); return `/${name}?v=${hash}`; });
  }
  for (const name of required) {
    if (!hit.has(name)) {
      throw new Error(`stamp-static-assets: no /${name} reference found in build/${rel}`);
    }
  }
  writeFileSync(path, text);
}

// Manifest first (its icon refs get stamped), then hash the stamped
// manifest so the <link rel="manifest"> in index.html busts too.
stampFile('manifest.webmanifest', ['favicon-192.png', 'favicon-512.png']);
stamps.set('manifest.webmanifest', hashOf('manifest.webmanifest'));

stampFile('index.html', [
  'boot.js', 'config.js', 'posthog-loader.js', 'og-image.png',
  'favicon-192.png', 'apple-touch-icon.png', 'manifest.webmanifest',
]);
stampFile('voice-call.html', ['voice-call.js', 'voice-call.css']);

// Service-worker registration lives in the hashed bundles as the
// exact string "/sw.js" (index.js + lib/webPush.js). A query on the
// script URL keeps scope "/" and makes each changed worker a fresh
// edge cache key; getRegistration("/sw.js?v=...") still resolves by
// scope. Rewrite every bundle that carries the literal.
//
// Post-753 audit: the runtime og:image fallback (components/SEO.js
// `${SITE}/og-image.png`, lib/siteConfig.js "/og-image.png") also
// lives in the bundles as the exact literal "/og-image.png" and
// was the one unstamped reference #753 left behind: social
// crawlers executing JS (or reading the runtime meta) could keep
// the pre-logo edge copy for 30 days. Stamp it the same way. The
// Workers SEO pages cannot read this build hash, so they carry a
// pinned constant (workers/src/og-image.ts) tied to the same
// content hash by test.
const jsDir = join(buildDir, 'static', 'js');
let swRefs = 0;
let ogRefs = 0;
for (const file of readdirSync(jsDir)) {
  if (!file.endsWith('.js')) continue;
  const path = join(jsDir, file);
  const text = readFileSync(path, 'utf8');
  const next = text
    .replace(/"\/sw\.js(?:\?v=[0-9a-f]{12})?"/g,
      `"/sw.js?v=${stamps.get('sw.js')}"`)
    // Covers "/og-image.png", '/og-image.png' and the template
    // form `${SITE}/og-image.png` (closing backtick lookahead).
    .replace(/\/og-image\.png(?:\?v=[0-9a-f]{12})?(?=["'`])/g,
      `/og-image.png?v=${stamps.get('og-image.png')}`);
  swRefs += (text.match(/"\/sw\.js(?:\?v=[0-9a-f]{12})?"/g) || []).length;
  ogRefs += (text.match(/\/og-image\.png(?:\?v=[0-9a-f]{12})?(?=["'`])/g) || []).length;
  if (next !== text) writeFileSync(path, next);
}
if (!swRefs) throw new Error('stamp-static-assets: no "/sw.js" registration found in bundles');
if (!ogRefs) throw new Error('stamp-static-assets: no "/og-image.png" runtime reference found in bundles');

console.log(`stamp-static-assets: ${stamps.size} assets stamped, ${swRefs} SW + ${ogRefs} og-image reference(s) rewritten`);
