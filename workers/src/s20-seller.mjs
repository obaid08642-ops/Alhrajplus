// S20 pure seller logic: conversion funnel with Wilson confidence,
// period comparison, unified listing quality + tips, team role
// permissions, lead merge, fair bulk-renew planning. No fabricated
// numbers: thin samples are labelled, rates are null without a base.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v) =>
  Number.isSafeInteger(v) && v >= 0 ? Math.min(v, 1_000_000_000) : 0;
const round4 = (v) => Math.round(v * 10000) / 10000;

/** Wilson score interval for a binomial proportion (95%). */
export function wilsonInterval(successes, trials) {
  const n = count(trials);
  const k = Math.min(count(successes), n);
  if (n === 0) return null;
  const z = 1.959964;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    rate: round4(p),
    ci_low: round4(Math.max(0, centre - margin)),
    ci_high: round4(Math.min(1, centre + margin)),
    sample: n,
    confidence: n >= 100 ? 'high' : n >= 30 ? 'medium' : 'low',
    small_sample: n < 30,
  };
}

export const FUNNEL_STAGES = [
  'impressions', 'views', 'favorites', 'contacts', 'offers', 'deals',
];

/** Stage counts -> per-step conversion with sample/confidence.
 *  A step rate is null when the previous stage is 0 (never 0% fake). */
export function funnelConversion(counts) {
  const src = isObj(counts) ? counts : {};
  const stages = FUNNEL_STAGES.map((key) => ({ key, count: count(src[key]) }));
  const steps = [];
  for (let i = 1; i < stages.length; i++) {
    const from = stages[i - 1];
    const to = stages[i];
    const w = from.count > 0 ? wilsonInterval(to.count, from.count) : null;
    steps.push({
      from: from.key, to: to.key,
      ...(w ?? {
        rate: null, ci_low: null, ci_high: null, sample: from.count,
        confidence: 'none', small_sample: true,
      }),
    });
  }
  const overall = stages[0].count > 0
    ? wilsonInterval(stages[stages.length - 1].count, stages[0].count)
    : null;
  return { stages, steps, overall_impression_to_deal: overall };
}

/** Current vs previous equal-length period, per stage. pct_change is
 *  null when the previous period is 0 (growth from nothing is not %). */
export function comparePeriods(current, previous) {
  const cur = isObj(current) ? current : {};
  const prev = isObj(previous) ? previous : {};
  return FUNNEL_STAGES.map((key) => {
    const c = count(cur[key]);
    const p = count(prev[key]);
    return {
      key, current: c, previous: p, delta: c - p,
      pct_change: p > 0 ? Math.round(((c - p) / p) * 1000) / 10 : null,
      small_sample: p < 30 || c < 30,
    };
  });
}

// --- Unified listing quality (single formula for dashboard, my
// listings and the quality endpoint; groupc.qualityScore delegates).
const visibleLen = (v) =>
  typeof v === 'string'
    ? v.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g, '').trim().length
    : 0;

export function listingQuality(row) {
  const src = isObj(row) ? row : {};
  const tips = [];
  let score = 0;
  const titleLen = visibleLen(src.title);
  if (titleLen >= 10) score += 20;
  else if (titleLen >= 4) { score += 10; tips.push('title_short'); }
  else tips.push('title_too_short');
  const descLen = visibleLen(src.description);
  if (descLen >= 80) score += 25;
  else if (descLen >= 20) { score += 12; tips.push('description_short'); }
  else tips.push('description_too_short');
  const hasPrice = typeof src.price_minor === 'number' &&
    Number.isFinite(src.price_minor) && src.price_minor >= 0;
  if (hasPrice) score += 15; else tips.push('price_missing');
  const media = Number.isSafeInteger(src.media_count) && src.media_count >= 0
    ? src.media_count : 0;
  if (media >= 3) score += 25;
  else if (media >= 1) { score += 12; tips.push('add_more_photos'); }
  else tips.push('photos_missing');
  let attrs = {};
  if (isObj(src.attrs)) attrs = src.attrs;
  else if (typeof src.attrs_json === 'string' && src.attrs_json.length <= 65536) {
    try { const p = JSON.parse(src.attrs_json); if (isObj(p)) attrs = p; }
    catch { attrs = {}; }
  }
  const attrCount = Object.keys(attrs)
    .filter((k) => k !== 'images' && k !== 'district').length;
  if (attrCount >= 3) score += 10;
  else if (attrCount >= 1) { score += 5; tips.push('add_specs'); }
  else tips.push('specs_missing');
  const hasGeo = typeof src.lat === 'number' && Number.isFinite(src.lat) &&
    src.lat >= -90 && src.lat <= 90 &&
    typeof src.lng === 'number' && Number.isFinite(src.lng) &&
    src.lng >= -180 && src.lng <= 180;
  if (hasGeo) score += 5; else tips.push('location_pin_missing');
  score = Math.min(100, score);
  const grade = score >= 85 ? 'excellent' : score >= 65 ? 'good'
    : score >= 40 ? 'fair' : 'weak';
  return { score, grade, tips, basis: 'listing_completeness' };
}

export const QUALITY_TIP_AR = {
  title_short: 'طوّل العنوان واذكر أهم مواصفة',
  title_too_short: 'العنوان قصير جدًا — اكتب عنوانًا وصفيًا',
  description_short: 'زوّد الوصف: الحالة والمواصفات وسبب البيع',
  description_too_short: 'الوصف قصير جدًا — اشرح الحالة والمواصفات',
  price_missing: 'أضف سعرًا واضحًا بدل «عند التواصل»',
  add_more_photos: 'أضف صورًا أكثر (3 على الأقل) من زوايا مختلفة',
  photos_missing: 'أضف صورًا حقيقية للإعلان',
  add_specs: 'أكمل المواصفات الإضافية',
  specs_missing: 'أضف المواصفات (الموديل/الحالة/المقاس)',
  location_pin_missing: 'حدّد موقعًا تقريبيًا على الخريطة',
};

// --- Store team roles -------------------------------------------------
// owner: everything. manager: leads/analytics/quality/renew/import
// view + team view. editor: quality/renew/import + leads view.
// responder: leads view + triage only. Nobody but the owner changes
// store settings, deletes listings, or manages the team.
export const TEAM_ROLES = ['manager', 'editor', 'responder'];
const ROLE_ACTIONS = {
  owner: ['leads_view', 'leads_triage', 'analytics', 'quality',
    'bulk_renew', 'import', 'team_view', 'team_manage', 'store_settings',
    'listing_delete'],
  manager: ['leads_view', 'leads_triage', 'analytics', 'quality',
    'bulk_renew', 'import', 'team_view'],
  editor: ['leads_view', 'quality', 'bulk_renew', 'import'],
  responder: ['leads_view', 'leads_triage'],
};
export function teamCan(role, action) {
  return Array.isArray(ROLE_ACTIONS[role]) &&
    ROLE_ACTIONS[role].includes(action);
}

// --- Leads -------------------------------------------------------------
export const LEAD_KINDS = [
  'chat', 'offer', 'question', 'comment', 'contact_reveal', 'trade_in',
];
export const LEAD_STATUSES = [
  'new', 'contacted', 'qualified', 'closed', 'spam',
];
/** Merge derived leads: dedupe by key (newest wins), newest first. */
export function mergeLeads(leads, limit = 100) {
  const byKey = new Map();
  for (const lead of Array.isArray(leads) ? leads : []) {
    if (!isObj(lead) || typeof lead.lead_key !== 'string' ||
        !LEAD_KINDS.includes(lead.kind) ||
        !Number.isSafeInteger(lead.created_at)) continue;
    const prev = byKey.get(lead.lead_key);
    if (!prev || lead.created_at > prev.created_at) byKey.set(lead.lead_key, lead);
  }
  const cap = Number.isSafeInteger(limit)
    ? Math.max(1, Math.min(limit, 5000)) : 100;
  return [...byKey.values()]
    .sort((a, b) => b.created_at - a.created_at ||
      (a.lead_key < b.lead_key ? -1 : 1))
    .slice(0, cap);
}

// --- Fair bulk renew ---------------------------------------------------
// One free bump per listing per 24h (same gate as single renew).
// Oldest sort_at first, capped per call, staggered sort_at by 1ms so
// the pre-renew order is preserved instead of a same-instant clump
// jumping the queue together. Risk-held / non-renewable are skipped
// with a reason, never silently dropped.
export const BULK_RENEW_CAP = 50;
export function bulkRenewPlan(rows, nowMs, cap = BULK_RENEW_CAP) {
  const now = Number.isSafeInteger(nowMs) ? nowMs : Date.now();
  const limit = Number.isSafeInteger(cap)
    ? Math.max(1, Math.min(cap, BULK_RENEW_CAP)) : BULK_RENEW_CAP;
  const due = [];
  const skipped = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isObj(row) || typeof row.id !== 'string') continue;
    if (row.risk_held === true) {
      skipped.push({ id: row.id, reason: 'risk_held' }); continue;
    }
    if (!['active', 'expired', 'paused'].includes(row.status)) {
      skipped.push({ id: row.id, reason: 'not_renewable' }); continue;
    }
    const expired = row.status === 'expired' ||
      (typeof row.expires_at === 'number' && row.expires_at <= now);
    const sortAt = typeof row.sort_at === 'number' && row.sort_at > 0
      ? row.sort_at : 0;
    if (!expired && now < sortAt + 86400000) {
      skipped.push({
        id: row.id, reason: 'renew_not_due',
        next_renew_at: new Date(sortAt + 86400000).toISOString(),
      });
      continue;
    }
    due.push({ id: row.id, sort_at: sortAt });
  }
  due.sort((a, b) => a.sort_at - b.sort_at || (a.id < b.id ? -1 : 1));
  const planned = due.slice(0, limit)
    .map((r, i) => ({ id: r.id, new_sort_at: now + i }));
  for (const r of due.slice(limit)) {
    skipped.push({ id: r.id, reason: 'fairness_cap' });
  }
  return { planned, skipped, cap: limit };
}
