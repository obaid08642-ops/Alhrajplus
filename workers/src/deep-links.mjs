// Deep-link parity: ONE listing ref, same on web/Android/iOS.
//   web:     https://{domain}/{cc}/listing/{ref}        (canonical)
//   app:     harajplus://listing/{ref}?country={CC}
//   Android App Link / iOS Universal Link = the web URL itself,
//   verified via /.well-known/assetlinks.json + AASA below.
// Config-driven from env, fail-closed: no domain/fingerprint/team id
// configured => empty well-known bodies, never placeholder values.
// Owner steps: set PUBLIC_SITE_URL, ANDROID_APP_LINK_PACKAGE +
// ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS (Play App Signing SHA-256),
// IOS_UNIVERSAL_LINK_APP_IDS ({TeamID}.{bundleId}).
import { COUNTRIES, listingUrl, validBase } from './seo-indexing.mjs';

export const APP_SCHEME = 'harajplus';
const refOk = (s) => typeof s === 'string' && s.length >= 1 && s.length <= 128 &&
  !/[\s\u0000-\u001f\u007f/\\?#<>"'`:]/.test(s) && s !== '.' && s !== '..' && !s.includes('..');

export function buildListingLinks({ base, country, ref } = {}) {
  const web = listingUrl(base, country, ref);
  if (!web) return null;
  return {
    web,
    webEn: `${web}?lang=en`,
    app: `${APP_SCHEME}://listing/${encodeURIComponent(ref)}?country=${country}`,
    // Android intent fallback: opens app if installed, else the web URL.
    androidIntent: `intent://${new URL(web).host}/${country.toLowerCase()}/listing/${encodeURIComponent(ref)}` +
      `#Intent;scheme=https;package={package};S.browser_fallback_url=${encodeURIComponent(web)};end`,
    country, ref,
  };
}

/**
 * Parse any incoming listing link (web canonical, legacy /listing/{ref},
 * app scheme) into {country|null, ref}. ownHosts: configured hosts only —
 * a foreign host never routes into the app. Country from path wins over
 * ?country=; conflict => null (isolation: never guess a country).
 */
export function parseListingDeepLink(raw, ownHosts = []) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  const isApp = u.protocol === `${APP_SCHEME}:`;
  if (!isApp) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const hosts = ownHosts.map((h) => String(h).toLowerCase());
    if (hosts.length && !hosts.includes(u.host.toLowerCase())) return null;
  }
  const seg = u.pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  // App scheme: harajplus://listing/{ref} => host='listing', seg=[ref]
  const parts = isApp && u.host === 'listing' ? ['listing', ...seg] : seg;
  let country = null; let ref = null;
  if (parts.length === 3 && COUNTRIES.includes(parts[0].toUpperCase()) && parts[1] === 'listing') {
    country = parts[0].toUpperCase(); ref = parts[2];
  } else if (parts.length === 2 && parts[0] === 'listing') {
    ref = parts[1];
  } else return null;
  const qCountry = (u.searchParams.get('country') || '').toUpperCase();
  if (qCountry) {
    if (!COUNTRIES.includes(qCountry)) return null;
    if (country && country !== qCountry) return null;
    country = qCountry;
  }
  if (!refOk(ref)) return null;
  return { country, ref };
}

const pkgOk = (p) => typeof p === 'string' && p.length <= 128 &&
  /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(p.trim());
const fpOk = (f) => typeof f === 'string' && /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/i.test(f.trim());

/** /.well-known/assetlinks.json body. [] when unconfigured. */
export function assetLinks(env = {}) {
  const pkg = pkgOk(env.ANDROID_APP_LINK_PACKAGE) ? env.ANDROID_APP_LINK_PACKAGE.trim() : '';
  const fps = String(env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS || '')
    .split(',').map((s) => s.trim()).filter(fpOk).slice(0, 10);
  if (!pkg || !fps.length) return [];
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fps },
  }];
}

/** /.well-known/apple-app-site-association body (modern components form,
 *  country-prefixed + legacy listing/category/city paths). */
export function appleAppSiteAssociation(env = {}) {
  const ids = String(env.IOS_UNIVERSAL_LINK_APP_IDS || '').split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z0-9]{6,20}\.[A-Za-z0-9][A-Za-z0-9.-]{2,120}$/.test(s))
    .slice(0, 10);
  const paths = ['/listing/*', '/*/listing/*', '/category/*', '/*/category/*',
    '/city/*', '/*/city/*'];
  return {
    applinks: {
      details: ids.map((appID) => ({
        appID,
        components: paths.map((p) => ({ '/': p })),
      })),
    },
    configured: ids.length > 0,
  };
}

/** Hosts the mobile app must claim, derived from the one configured
 *  domain (apex + www twin) — replaces hardcoded undecided domains. */
export function ownHostsFromBase(base) {
  const b = validBase(base);
  if (!b) return [];
  const host = new URL(b).host;
  const apex = host.startsWith('www.') ? host.slice(4) : host;
  return [...new Set([host, apex, `www.${apex}`])];
}
