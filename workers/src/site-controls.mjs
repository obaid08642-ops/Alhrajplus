// Site controls (admin controls pack) — Workers port of the legacy
// backend/site_controls.py decision logic. The panel stored four
// documents (catalog / countries / moderation / lifecycle) that no
// Workers reader consumed: disabling a category, pausing a country,
// requiring new-seller review and the masked-number config were all
// saved, shown as saved, and did nothing (banner was the same class,
// fixed post-763/765). This module is the one place that validates
// those documents at the write gate and applies them at read time.
//
// Storage: admin_controls rows are per-country. catalog / moderation
// / lifecycle are country-scoped by design (isolation law). The
// countries pause list is the one deliberately global control (legacy
// semantics: one list naming paused markets, wherever the admin saved
// it from), so its reader unions every 'countries' row — at most one
// row per supported country, one bounded query.
const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const CC_RE = /^[A-Z]{2}$/;
export const SITE_CONTROL_KEYS = ['catalog', 'countries', 'moderation', 'lifecycle'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function strList(value, { upper = false, pattern = null, cap = 200 } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > cap) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) return null;
    const clean = upper ? item.trim().toUpperCase() : item.trim();
    if (pattern && !pattern.test(clean)) return null;
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}
function boolField(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  return typeof value === 'boolean' ? value : null;
}
function intField(value, fallback, lo, hi) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return value >= lo && value <= hi ? value : null;
}
function textField(value, cap) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > cap) return null;
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}
const unknownKeys = (value, allowed) =>
  Object.keys(value).some((k) => !allowed.includes(k));

/** Normalized control document for `key`, or null when invalid.
 *  Unknown fields are invalid so panel/code drift surfaces at save
 *  time instead of storing dead config (legacy Smoke15-C). The legacy
 *  lifecycle renew_coins field is deliberately NOT accepted: renew is
 *  free for everyone, no coin charge may be configured. */
export function validateSiteControl(key, value) {
  if (!isObj(value)) return null;
  if (key === 'catalog') {
    if (unknownKeys(value, ['disabled', 'order', 'custom'])) return null;
    const disabled = strList(value.disabled, { pattern: KEY_RE });
    const order = strList(value.order, { pattern: KEY_RE });
    if (disabled === null || order === null) return null;
    const customRaw = value.custom ?? [];
    if (!Array.isArray(customRaw) || customRaw.length > 50) return null;
    const custom = [];
    for (const row of customRaw) {
      if (!isObj(row) || unknownKeys(row, ['key', 'name_ar', 'name_en', 'icon'])) {
        return null;
      }
      const ckey = typeof row.key === 'string' ? row.key.trim().toLowerCase() : '';
      if (!KEY_RE.test(ckey)) return null;
      const nameAr = textField(row.name_ar, 80);
      const nameEn = textField(row.name_en, 80);
      const icon = textField(row.icon, 40);
      if (nameAr === null || nameEn === null || icon === null) return null;
      custom.push({
        key: ckey, name_ar: nameAr || ckey, name_en: nameEn || ckey,
        icon: icon || 'Tag',
      });
    }
    return { disabled, order, custom };
  }
  if (key === 'countries') {
    if (unknownKeys(value, ['disabled'])) return null;
    const disabled = strList(value.disabled, { upper: true, pattern: CC_RE, cap: 50 });
    return disabled === null ? null : { disabled };
  }
  if (key === 'moderation') {
    if (unknownKeys(value, [
      'require_review_new_sellers', 'require_phone_verified', 'min_trust_score',
    ])) return null;
    const requireReview = boolField(value.require_review_new_sellers);
    const requirePhone = boolField(value.require_phone_verified, true);
    const minTrust = intField(value.min_trust_score, 60, 0, 100);
    if (requireReview === null || requirePhone === null || minTrust === null) {
      return null;
    }
    return {
      require_review_new_sellers: requireReview,
      require_phone_verified: requirePhone,
      min_trust_score: minTrust,
    };
  }
  if (key === 'lifecycle') {
    if (unknownKeys(value, [
      'lifetimes', 'default_lifetime_days', 'reminder_days', 'masked_numbers',
    ])) return null;
    const lifetimesRaw = value.lifetimes ?? {};
    if (!isObj(lifetimesRaw) || Object.keys(lifetimesRaw).length > 100) return null;
    const lifetimes = {};
    for (const [cat, days] of Object.entries(lifetimesRaw)) {
      const cleanCat = cat.trim().toLowerCase();
      if (!KEY_RE.test(cleanCat)) return null;
      const cleanDays = intField(days, 45, 1, 365);
      if (cleanDays === null) return null;
      lifetimes[cleanCat] = cleanDays;
    }
    const defaultLifetime = intField(value.default_lifetime_days, 45, 1, 365);
    const reminder = intField(value.reminder_days, 3, 0, 30);
    const masked = value.masked_numbers ?? {};
    if (!isObj(masked) || unknownKeys(masked, ['enabled', 'provider', 'countries'])) {
      return null;
    }
    const maskedEnabled = boolField(masked.enabled);
    const provider = textField(masked.provider, 80);
    const maskedCountries = strList(masked.countries, {
      upper: true, pattern: CC_RE, cap: 50,
    });
    if (defaultLifetime === null || reminder === null || maskedEnabled === null
        || provider === null || maskedCountries === null) return null;
    return {
      lifetimes,
      default_lifetime_days: defaultLifetime,
      reminder_days: reminder,
      masked_numbers: {
        enabled: maskedEnabled, provider, countries: maskedCountries,
      },
    };
  }
  return null;
}

/** Read-side normalization: a stored document that fails today's
 *  schema reads as absent (fail-open defaults), never partially. */
export function normalizeStoredControl(key, value) {
  return validateSiteControl(key, value);
}

const parseControlJson = (text) => {
  if (typeof text !== 'string' || text.length > 65_536) return null;
  try { return JSON.parse(text); } catch { return null; }
};

/** One country-scoped control row. Fail-open null on any storage
 *  error (legacy _site_control_value): a broken read must not pause
 *  posting or hide the catalog. */
export async function readSiteControl(db, country, key) {
  try {
    const row = await db.prepare(
      'SELECT value_json FROM admin_controls WHERE country_code = ? AND key = ?',
    ).bind(country, key).first();
    if (!isObj(row)) return null;
    return normalizeStoredControl(key, parseControlJson(row.value_json));
  } catch { return null; }
}

/** Global paused-country set: union of every stored 'countries'
 *  document (see header). Fail-open empty set. */
export async function readPausedCountries(db) {
  try {
    const res = await db.prepare(
      "SELECT value_json FROM admin_controls WHERE key = 'countries' LIMIT 50",
    ).all();
    const rows = isObj(res) && Array.isArray(res.results) ? res.results : [];
    const out = new Set();
    for (const row of rows) {
      if (!isObj(row)) continue;
      const clean = normalizeStoredControl(
        'countries', parseControlJson(row.value_json));
      for (const cc of clean?.disabled ?? []) out.add(cc);
    }
    return out;
  } catch { return new Set(); }
}

/** Create/edit write gate inputs in ONE query: this country's catalog
 *  document plus the global paused-country union. */
export async function readWriteGateControls(db, country) {
  try {
    const res = await db.prepare(
      "SELECT country_code, key, value_json FROM admin_controls " +
      "WHERE key = 'countries' OR (country_code = ? AND key = 'catalog') LIMIT 50",
    ).bind(country).all();
    const rows = isObj(res) && Array.isArray(res.results) ? res.results : [];
    let catalog = null;
    const paused = new Set();
    for (const row of rows) {
      if (!isObj(row)) continue;
      if (row.key === 'catalog' && row.country_code === country) {
        catalog = normalizeStoredControl(
          'catalog', parseControlJson(row.value_json));
      } else if (row.key === 'countries') {
        const clean = normalizeStoredControl(
          'countries', parseControlJson(row.value_json));
        for (const cc of clean?.disabled ?? []) paused.add(cc);
      }
    }
    return { catalog, paused };
  } catch { return { catalog: null, paused: new Set() }; }
}

/** Apply catalog overrides to the meta/categories root tree: drop
 *  disabled roots AND disabled subcategories, append admin custom
 *  roots (legacy shape), then stable-reorder roots by `order`
 *  (unmentioned roots keep relative order after mentioned ones). */
export function applyCatalogOverrides(roots, overrides) {
  const list = Array.isArray(roots) ? roots : [];
  const clean = isObj(overrides) ? overrides : {};
  const disabled = new Set(
    (Array.isArray(clean.disabled) ? clean.disabled : [])
      .filter((k) => typeof k === 'string'));
  let out = list.filter((node) => isObj(node) && !disabled.has(node.key)
    && !disabled.has(node.slug));
  out = out.map((node) => {
    const subs = Array.isArray(node.subcategories) ? node.subcategories : [];
    const kept = subs.filter((sub) => isObj(sub) && !disabled.has(sub.key)
      && !disabled.has(sub.slug));
    return kept.length === subs.length ? node : { ...node, subcategories: kept };
  });
  const existing = new Set(out.map((node) => node.key));
  for (const custom of Array.isArray(clean.custom) ? clean.custom : []) {
    if (!isObj(custom) || typeof custom.key !== 'string' || !custom.key
        || existing.has(custom.key) || disabled.has(custom.key)) continue;
    out.push({
      id: custom.key, country_code: null, parent_id: null,
      slug: custom.key, key: custom.key,
      name: custom.name_ar || custom.key,
      name_ar: custom.name_ar || custom.key,
      name_en: custom.name_en || custom.key,
      icon: custom.icon || 'Tag', sort_order: 999,
      fields: [], search_synonyms_ar: [], subcategories: [], custom: true,
    });
    existing.add(custom.key);
  }
  const order = (Array.isArray(clean.order) ? clean.order : [])
    .filter((k) => typeof k === 'string');
  if (order.length) {
    const rank = new Map(order.map((k, i) => [k, i]));
    out = out
      .map((node, i) => ({ node, i }))
      .sort((a, b) => ((rank.get(a.node.key) ?? order.length)
        - (rank.get(b.node.key) ?? order.length)) || (a.i - b.i))
      .map(({ node }) => node);
  }
  return out;
}

const NEW_SELLER_MAX_AGE_MS = 7 * 86_400_000;

/** Auto-moderation hold (legacy moderation_needs_review): with the
 *  toggle on, a brand-new seller (account < 7 days OR zero prior
 *  approved listings) is always held; phone/trust rules then apply
 *  to everyone else. Signals the caller cannot supply are unknown,
 *  not proof of newness. `trustScore` is the computed score when the
 *  caller has one; null skips the trust leg rather than inventing. */
export function moderationNeedsReview(settings, seller, nowMs) {
  if (!isObj(settings) || settings.require_review_new_sellers !== true) {
    return false;
  }
  const user = isObj(seller) ? seller : {};
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs)
    ? nowMs : Date.now();
  if (typeof user.created_at === 'number' && Number.isFinite(user.created_at)
      && now - user.created_at < NEW_SELLER_MAX_AGE_MS) return true;
  if (typeof user.approved_listings_count === 'number'
      && Number.isFinite(user.approved_listings_count)
      && user.approved_listings_count <= 0) return true;
  if (settings.require_phone_verified !== false
      && user.phone_verified !== true) return true;
  const minTrust = settings.min_trust_score;
  if (typeof minTrust === 'number' && Number.isFinite(minTrust)
      && typeof user.trust_score === 'number'
      && Number.isFinite(user.trust_score)
      && user.trust_score < minTrust) return true;
  return false;
}

export const LIFECYCLE_DEFAULTS = {
  lifetimes: {
    food: 14, tickets_events: 30, jobs: 30, services: 60, cars: 60,
    realestate: 90, business: 90, equipment: 60, livestock: 30,
    auctions: 30,
  },
  default_lifetime_days: 45,
  reminder_days: 3,
};

/** Public masked-number status (legacy masked_status): enabled only
 *  when the flag is on AND a provider is named AND this country is
 *  allowlisted; available stays false until a real provider ships,
 *  so clients never render a call button that cannot work. */
export function maskedStatus(lifecycle, country) {
  const masked = isObj(lifecycle) && isObj(lifecycle.masked_numbers)
    ? lifecycle.masked_numbers : {};
  const countries = (Array.isArray(masked.countries) ? masked.countries : [])
    .filter((c) => typeof c === 'string' && CC_RE.test(c));
  const providerConfigured = typeof masked.provider === 'string'
    && masked.provider.trim().length > 0;
  const cc = typeof country === 'string' ? country.trim().toUpperCase() : '';
  return {
    available: false,
    enabled: masked.enabled === true && providerConfigured
      && (!cc || countries.includes(cc)),
    provider_configured: providerConfigured,
    countries,
  };
}

/** /meta/lifecycle body from the stored control over the defaults.
 *  Note: listing expiry itself stays on the free 24h renew model
 *  (listings.mjs LISTING_TTL_MS); lifetimes here are the published
 *  contract metadata clients already consume. */
export function lifecycleView(stored, country) {
  const clean = normalizeStoredControl('lifecycle', stored);
  return {
    lifetimes: { ...LIFECYCLE_DEFAULTS.lifetimes, ...(clean?.lifetimes ?? {}) },
    default_lifetime_days: clean?.default_lifetime_days
      ?? LIFECYCLE_DEFAULTS.default_lifetime_days,
    reminder_days: clean?.reminder_days ?? LIFECYCLE_DEFAULTS.reminder_days,
    renew_free: true,
    masked_numbers: maskedStatus(clean, country),
    country_code: typeof country === 'string' && CC_RE.test(country)
      ? country : null,
  };
}
