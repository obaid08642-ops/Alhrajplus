// S30 regulated-category gate (U-078). Honest blocking, fail closed.
//
// Saudi real-estate advertising is regulated (REGA/FAL): the platform
// must be registered/linked, advertisers identity-verified via Nafath,
// and no unlicensed ad may be published (06f legal research; NOT a
// legal opinion -- a licensed Saudi lawyer/owner decision is still
// required, see docs/S30-LEGAL-BRAND-BLOCKED-AR.md). Until the owner
// plants SA_REAL_ESTATE_REGA_COMPLIANT='true' AFTER that compliance
// exists, publishing a Saudi real-estate listing is blocked with a
// plain reason -- never silently accepted, never labelled verified.
// Even with the flag, the listing must carry a declared ad-licence
// number; a declared number is NOT verified against REGA here and
// must never be displayed as official verification.
//
// Extra regulated slugs can be added by the owner via
// REGULATED_CATEGORY_SLUGS (comma list); each stays blocked until
// REGULATED_CATEGORY_COMPLIANCE_<SLUG>='true' is planted after the
// matching legal compliance exists. Drafts are not publication and
// are not gated by callers.

export const REAL_ESTATE_SLUGS = new Set([
  'realestate', 'real_estate', 'properties', 'property',
]);

export const LICENCE_ATTR_KEYS = [
  'fal_license_number', 'fal_licence_number',
  'ad_license_number', 'ad_licence_number',
  'real_estate_license_number', 'real_estate_licence_number',
  'licence_number', 'license_number', 'trakheesi_permit',
];

const cleanSlug = (v) =>
  typeof v === 'string' ? v.trim().toLowerCase() : '';

export function declaredLicenceNumber(attrs) {
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) {
    return null;
  }
  for (const key of LICENCE_ATTR_KEYS) {
    const v = attrs[key];
    if (typeof v === 'string' && v.trim().length >= 3 &&
        v.trim().length <= 64) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      return String(v);
    }
  }
  return null;
}

function extraRegulatedSlugs(env) {
  const raw = env && typeof env.REGULATED_CATEGORY_SLUGS === 'string'
    ? env.REGULATED_CATEGORY_SLUGS : '';
  return new Set(raw.split(',').map(cleanSlug).filter(Boolean));
}

/**
 * Pure decision. Input slugs are the listing category slug and its
 * parent slug (either may be the regulated root). Returns
 * { blocked, regulated, code, missing, licence_declared }.
 * licence_declared only says a number was typed by the advertiser;
 * it is never official verification.
 */
export function regulatedGateDecision(input) {
  const country = typeof input?.country === 'string'
    ? input.country.trim().toUpperCase() : '';
  const slugs = [cleanSlug(input?.categorySlug),
    cleanSlug(input?.parentSlug)].filter(Boolean);
  const env = input?.env && typeof input.env === 'object'
    ? input.env : {};
  const licence = declaredLicenceNumber(input?.attrs);
  const base = { licence_declared: licence !== null };

  const isRealEstate = slugs.some((s) => REAL_ESTATE_SLUGS.has(s));
  if (country === 'SA' && isRealEstate) {
    if (env.SA_REAL_ESTATE_REGA_COMPLIANT !== 'true') {
      return { ...base, blocked: true, regulated: true,
        code: 'regulated_category_blocked',
        missing: ['rega_platform_compliance'] };
    }
    if (!licence) {
      return { ...base, blocked: true, regulated: true,
        code: 'regulated_licence_missing',
        missing: ['ad_licence_number'] };
    }
    return { ...base, blocked: false, regulated: true,
      code: null, missing: [] };
  }

  const extra = extraRegulatedSlugs(env);
  const hit = slugs.find((s) => extra.has(s));
  if (hit) {
    const flag = 'REGULATED_CATEGORY_COMPLIANCE_' +
      hit.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    if (env[flag] !== 'true') {
      return { ...base, blocked: true, regulated: true,
        code: 'regulated_category_blocked',
        missing: ['category_compliance:' + hit] };
    }
    return { ...base, blocked: false, regulated: true,
      code: null, missing: [] };
  }

  return { ...base, blocked: false, regulated: false,
    code: null, missing: [] };
}
