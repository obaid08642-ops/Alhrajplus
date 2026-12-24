// Listing <head> completeness for the Worker-rendered page: canonical,
// ar/en hreflang pair, meta keywords (from seo-keywords), OG/Twitter,
// app-link meta (only when store ids are configured — never invented),
// and complete Product/Offer + BreadcrumbList JSON-LD. Fields are
// emitted only when the listing actually carries them.
import { listingUrl, hreflangAlternates, validBase } from './seo-indexing.mjs';

const esc = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
  .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CONDITION = {
  new: 'https://schema.org/NewCondition',
  used: 'https://schema.org/UsedCondition',
  refurbished: 'https://schema.org/RefurbishedCondition',
};

/**
 * productJsonLd(listing, {base, country}) — listing fields: id, slug,
 * title, description, price_minor, currency_code, price_type, status,
 * condition, category_name, city_name, image_url, published_at,
 * expires_at. Honest price rule (matches frontend SEO.js): auction /
 * on_request / non-active listings never advertise a sale price.
 */
export function productJsonLd(listing, { base, country } = {}) {
  const url = listingUrl(base, country, listing?.slug ?? listing?.id);
  if (!url || typeof listing?.title !== 'string' || !listing.title.trim()) return null;
  const ld = {
    '@context': 'https://schema.org', '@type': 'Product',
    name: listing.title.slice(0, 300),
    description: String(listing.description || listing.title).slice(0, 5000),
    url, sku: String(listing.id ?? listing.slug),
  };
  if (typeof listing.image_url === 'string' && validBase(listing.image_url.split('/').slice(0, 3).join('/'))) {
    ld.image = [listing.image_url];
  }
  if (listing.category_name) ld.category = String(listing.category_name).slice(0, 200);
  if (CONDITION[listing.condition]) ld.itemCondition = CONDITION[listing.condition];
  const priceOk = listing.status === 'active' &&
    !['auction', 'on_request'].includes(listing.price_type) &&
    Number.isSafeInteger(listing.price_minor) && listing.price_minor >= 0 &&
    /^[A-Z]{3}$/.test(listing.currency_code || '');
  if (priceOk) {
    ld.offers = {
      '@type': 'Offer', url,
      priceCurrency: listing.currency_code,
      price: (listing.price_minor / 100).toFixed(2),
      availability: 'https://schema.org/InStock',
      areaServed: country,
      // Direct classifieds: seller-stated price, dealt face to face.
      // No shippingDetails/returnPolicy — we ship nothing, guarantee nothing.
    };
    if (Number.isSafeInteger(listing.published_at) && listing.published_at > 0) {
      ld.offers.validFrom = new Date(listing.published_at).toISOString();
    }
    if (Number.isSafeInteger(listing.expires_at) && listing.expires_at > 0) {
      ld.offers.priceValidUntil = new Date(listing.expires_at).toISOString().slice(0, 10);
    }
  } else if (listing.status && listing.status !== 'active') {
    ld.offers = { '@type': 'Offer', url, availability: 'https://schema.org/OutOfStock', areaServed: country };
  }
  return ld;
}

export function breadcrumbJsonLd(listing, { base, country } = {}) {
  const b = validBase(base); const url = listingUrl(base, country, listing?.slug ?? listing?.id);
  if (!b || !url) return null;
  const cc = country.toLowerCase();
  const items = [{ '@type': 'ListItem', position: 1, name: 'Alhrajplus', item: `${b}/${cc}/` }];
  if (listing.category_slug && listing.category_name) {
    items.push({ '@type': 'ListItem', position: 2, name: String(listing.category_name),
      item: `${b}/${cc}/category/${encodeURIComponent(listing.category_slug)}` });
  }
  items.push({ '@type': 'ListItem', position: items.length + 1,
    name: String(listing.title || '').slice(0, 300), item: url });
  return { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items };
}

/**
 * headTags(listing, {base, country, lang, keywords, env}) -> string of
 * <head> tags. env: ANDROID_APP_LINK_PACKAGE, IOS_APP_STORE_ID — app
 * meta appears only when really configured (owner step), so a tap on
 * a shared link offers the app without inventing store ids.
 */
export function headTags(listing, { base, country, lang = 'ar', keywords = '', env = {} } = {}) {
  const url = listingUrl(base, country, listing?.slug ?? listing?.id);
  if (!url) return '';
  const canonical = lang === 'en' ? `${url}?lang=en` : url;
  const title = String(listing.title || '').slice(0, 300);
  const desc = String(listing.description || listing.title || '').slice(0, 300);
  const tags = [
    `<link rel="canonical" href="${esc(canonical)}">`,
    ...hreflangAlternates(url).map((a) =>
      `<link rel="alternate" hreflang="${a.hreflang}" href="${esc(a.href)}">`),
    `<meta name="description" content="${esc(desc)}">`,
    keywords ? `<meta name="keywords" content="${esc(keywords.slice(0, 500))}">` : '',
    '<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">',
    `<meta property="og:type" content="product">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(canonical)}">`,
    `<meta property="og:locale" content="${lang === 'en' ? 'en_US' : 'ar_SA'}">`,
    `<meta property="og:locale:alternate" content="${lang === 'en' ? 'ar_SA' : 'en_US'}">`,
    listing.image_url ? `<meta property="og:image" content="${esc(listing.image_url)}">` : '',
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
  ];
  const pkg = typeof env.ANDROID_APP_LINK_PACKAGE === 'string' &&
    /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(env.ANDROID_APP_LINK_PACKAGE.trim())
    ? env.ANDROID_APP_LINK_PACKAGE.trim() : '';
  if (pkg) {
    tags.push(`<meta property="al:android:package" content="${esc(pkg)}">`,
      `<meta property="al:android:url" content="harajplus://listing/${esc(encodeURIComponent(String(listing.slug ?? listing.id)))}?country=${country}">`,
      '<meta property="al:android:app_name" content="Alhrajplus">');
  }
  const iosId = typeof env.IOS_APP_STORE_ID === 'string' && /^\d{5,15}$/.test(env.IOS_APP_STORE_ID.trim())
    ? env.IOS_APP_STORE_ID.trim() : '';
  if (iosId) {
    tags.push(`<meta property="al:ios:app_store_id" content="${iosId}">`,
      `<meta property="al:ios:url" content="harajplus://listing/${esc(encodeURIComponent(String(listing.slug ?? listing.id)))}?country=${country}">`,
      '<meta property="al:ios:app_name" content="Alhrajplus">');
  }
  const ld = [productJsonLd(listing, { base, country }),
    breadcrumbJsonLd(listing, { base, country })].filter(Boolean);
  if (ld.length) {
    tags.push(`<script type="application/ld+json">${JSON.stringify(ld)
      .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}</script>`);
  }
  return tags.filter(Boolean).join('');
}
