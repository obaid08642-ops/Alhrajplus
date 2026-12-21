// Phase 2 group B pure logic: listing adjuncts (quality score,
// reconfirmation freshness, shares, boost state, car timeline,
// moving mode, possession challenge, price-drop schedule, price
// position, price votes, reserve requests, trade-ins, translation
// languages). No DB, no network: routes own auth + country isolation.
//
// Honesty boundaries (owner rules):
// - Quality/position/vote scores are computed ONLY from supplied or
//   stored real inputs; below the sample gates the answer is an
//   explicit unavailable/null, never an invented number.
// - Boost PURCHASE is Phase 5 coins economy: this module only reads
//   boost state (boosted_until drives browse ordering in
//   listings-routes). No price/cost is invented here.
// - Translation needs a real provider; only the language allowlist
//   lives here. Routes answer 501 when no provider is configured.
// - Direct classifieds only: reserve/trade-in record intent between
//   buyer and seller; no payment, escrow, shipping or guarantee.

const DAY_MS = 24 * 60 * 60 * 1000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const amount = (v) => {
  if (typeof v === 'boolean' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const filled = (v) => {
  if (v === null || v === undefined || v === false) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v) || isObj(v)) return Object.keys(v).length > 0;
  return true;
};
export const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
export const majorFromMinor = (minor) =>
  minor === null || minor === undefined ? null : Math.round(minor) / 100;

// ---------------------------------------------------------------------------
// Quality score (legacy seller_ops.quality_score parity: weights, tips).
// fieldDefs = applicable taxonomy fields for the chosen category (from
// categories.attrs_schema_json); pass [] when no category is chosen yet
// (completeness scores 0 with a choose_category tip, never free points)
// or when a real category declares no scored fields (full points: there
// is nothing to complete).
// ---------------------------------------------------------------------------
export const QUALITY_GRADES = Object.freeze([
  [85, 'excellent'], [70, 'good'], [50, 'fair'], [0, 'weak'],
]);
const FIELDS_EXCLUDE = new Set([
  'condition', 'price_mode', 'negotiable', 'post_type',
  'is_auction', 'current_bid', 'is_story',
]);
const CONDITION_KEYS = ['condition', 'health_status', 'seal_status'];
const SALARY_KEYS = [
  'salary_min', 'expected_salary_min', 'expected_salary',
  'salary_max', 'expected_salary_max',
];

function stuffed(text) {
  const compact = [...text].filter((c) => !/\s/.test(c));
  if (compact.length >= 10 && new Set(compact).size < 5) return true;
  const words = text.split(/\s+/).filter(Boolean);
  return words.length >= 8 && new Set(words).size / words.length < 0.2;
}
function optionValues(field) {
  const values = new Set();
  for (const opt of Array.isArray(field.options) ? field.options : []) {
    if (!isObj(opt)) continue;
    if (opt.key !== null && opt.key !== undefined) {
      values.add(String(opt.key).trim().toLowerCase());
    }
    if (isObj(opt.labels)) {
      for (const v of Object.values(opt.labels)) {
        if (v) values.add(String(v).trim().toLowerCase());
      }
    }
  }
  return values;
}
function fieldFilled(field, value) {
  const type = String(field.type ?? '').trim().toLowerCase();
  if (type === 'boolean') {
    return typeof value === 'boolean' ||
      ['true', 'false', '1', '0', 'yes', 'no'].includes(
        String(value).trim().toLowerCase());
  }
  if (!filled(value)) return false;
  if (type === 'number') return amount(value) !== null;
  if (type === 'select' || type === 'multi') {
    const accepted = optionValues(field);
    if (accepted.size === 0) return true; // catalog-driven options
    const values = Array.isArray(value) ? value : [value];
    return values.some((v) => accepted.has(String(v).trim().toLowerCase()));
  }
  if (type === 'url') return /^https?:\/\//i.test(String(value).trim());
  if (typeof value === 'string') return value.trim().length >= 2;
  return true;
}
function component(key, points, maxPoints, tip, extra = {}) {
  const row = {
    key, points, max_points: maxPoints,
    status: maxPoints === 0 ? 'not_applicable'
      : points >= maxPoints ? 'good' : points > 0 ? 'partial' : 'missing',
    ...extra,
  };
  if (tip && points < maxPoints) row.tip_key = tip;
  return row;
}

export function qualityScore(draft, fieldDefs = []) {
  const d = isObj(draft) ? draft : {};
  const cf = isObj(d.custom_fields) ? d.custom_fields : {};
  const category = String(d.category ?? '').trim().toLowerCase();
  const breakdown = [];

  const images = Array.isArray(d.images) ? d.images : [];
  const photoCount = new Set(images
    .filter((u) => typeof u === 'string' && u.trim())
    .map((u) => u.trim().split('?')[0].split('#')[0])).size;
  const photoPoints = photoCount === 0 ? 0 : photoCount === 1 ? 8
    : photoCount === 2 ? 12 : photoCount === 3 ? 16
      : photoCount === 4 ? 18 : 20;
  breakdown.push(component('photos', photoPoints, 20,
    photoCount === 0 ? 'add_first_photo' : 'add_more_photos',
    { count: photoCount }));

  const title = String(d.title ?? '').trim();
  let titlePoints = !title ? 0 : title.length < 10 ? 4
    : title.length < 20 ? 7 : 10;
  if (stuffed(title)) titlePoints = Math.min(titlePoints, 4);
  breakdown.push(component('title', titlePoints, 10, 'lengthen_title',
    { length: title.length }));

  const description = String(d.description ?? '').trim();
  let descPoints = !description ? 0 : description.length < 30 ? 4
    : description.length < 80 ? 8 : description.length < 200 ? 12 : 15;
  if (stuffed(description)) descPoints = Math.min(descPoints, 4);
  breakdown.push(component('description', descPoints, 15,
    'lengthen_description', { length: description.length }));

  const priceMode = String(cf.price_mode ?? d.price_type ?? '')
    .trim().toLowerCase();
  let pricePoints; let priceTip = null;
  if (category === 'jobs') {
    const salary = Math.max(0, ...SALARY_KEYS.map((k) => amount(cf[k]) ?? 0));
    pricePoints = salary > 1 ? 15 : 0;
    priceTip = 'add_salary_range';
  } else if (priceMode === 'free') {
    pricePoints = 10;
  } else if (priceMode === 'on_request') {
    pricePoints = 6; priceTip = 'set_real_price';
  } else {
    let price = amount(d.price);
    if (category === 'services' && (price === null || price <= 1)) {
      price = amount(cf.rate);
    }
    if (price !== null && price > 1) pricePoints = 15;
    else if (price !== null && price > 0) {
      pricePoints = 3; priceTip = 'set_real_price';
    } else {
      pricePoints = 0; priceTip = 'set_real_price';
    }
  }
  breakdown.push(component('price', pricePoints, 15, priceTip,
    { price_mode: priceMode || null }));

  const allDefs = (Array.isArray(fieldDefs) ? fieldDefs : [])
    .filter((f) => isObj(f) && f.key && !FIELDS_EXCLUDE.has(f.key));
  let defs = allDefs.filter((f) => f.required || f.prominence === 'primary');
  if (defs.length === 0) defs = allDefs;
  if (!category) {
    breakdown.push(component('category_fields', 0, 20, 'choose_category',
      { filled: 0, total: 0, missing_required: [] }));
  } else if (defs.length === 0) {
    breakdown.push(component('category_fields', 20, 20, null,
      { filled: 0, total: 0, missing_required: [] }));
  } else {
    const filledDefs = defs.filter((f) => fieldFilled(f, cf[f.key]));
    const missingRequired = defs
      .filter((f) => f.required && !fieldFilled(f, cf[f.key]))
      .map((f) => f.key);
    let points = Math.round(20 * filledDefs.length / defs.length);
    if (missingRequired.length > 0) points = Math.min(points, 10);
    breakdown.push(component('category_fields', points, 20,
      'complete_category_fields',
      { filled: filledDefs.length, total: defs.length,
        missing_required: missingRequired }));
  }

  const hasCity = filled(d.city) || filled(d.city_id) || filled(d.location_id);
  const hasDistrict = filled(d.district) || filled(d.district_id);
  const hasRegion = filled(d.region) || filled(d.region_id);
  const locPoints = hasCity && hasDistrict ? 10 : hasCity ? 8
    : hasRegion ? 4 : 0;
  breakdown.push(component('location', locPoints, 10,
    hasCity && !hasDistrict ? 'add_district' : 'add_city'));

  const conditionValue = d.condition ?? cf.condition;
  const conditionApplies =
    (Array.isArray(fieldDefs) ? fieldDefs : [])
      .some((f) => isObj(f) && CONDITION_KEYS.includes(f.key)) ||
    CONDITION_KEYS.some((k) => filled(cf[k])) || filled(d.condition);
  if (conditionApplies) {
    const declared = filled(conditionValue) ||
      CONDITION_KEYS.some((k) => filled(cf[k]));
    breakdown.push(component('condition', declared ? 10 : 0, 10,
      'declare_condition', { declared }));
  } else {
    breakdown.push(component('condition', 0, 0, null, { declared: false }));
  }

  const earned = breakdown.reduce((s, c) => s + c.points, 0);
  const possible = breakdown.reduce((s, c) => s + c.max_points, 0);
  const score = possible ? Math.round(100 * earned / possible) : 0;
  const grade = QUALITY_GRADES.find(([floor]) => score >= floor)[1];
  return {
    score, grade, breakdown,
    tips: breakdown.filter((c) => c.tip_key).map((c) => c.tip_key),
  };
}

/** Strict quality-score input validation (legacy QualityScoreIn bounds).
 *  Returns { ok, errors, value }; unknown fields are ignored, wrong
 *  types are errors (malformed input is rejected, never coerced). */
export function validateQualityInput(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const str = (name, max) => {
    const v = body[name];
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string' || v.length > max) {
      errors.push(name); return '';
    }
    return v;
  };
  const value = {
    title: str('title', 120),
    description: str('description', 4000),
    category: str('category', 80).trim().toLowerCase(),
    subcategory: str('subcategory', 80).trim().toLowerCase() || null,
    city: str('city', 120) || null,
    district: str('district', 120) || null,
    region_id: str('region_id', 120) || null,
    city_id: str('city_id', 120) || null,
    district_id: str('district_id', 120) || null,
    location_id: str('location_id', 120) || null,
    post_type: str('post_type', 32) || null,
    condition: str('condition', 32) || null,
    price_type: str('price_type', 32) || null,
    country_code: str('country_code', 8) || null,
  };
  if (body.price === undefined || body.price === null) value.price = null;
  else if (typeof body.price !== 'number' || !Number.isFinite(body.price) ||
      body.price < 0 || body.price > 1e12) errors.push('price');
  else value.price = body.price;
  if (body.custom_fields === undefined || body.custom_fields === null) {
    value.custom_fields = {};
  } else if (!isObj(body.custom_fields) ||
      Object.keys(body.custom_fields).length > 100 ||
      JSON.stringify(body.custom_fields).length > 16384) {
    errors.push('custom_fields'); value.custom_fields = {};
  } else value.custom_fields = body.custom_fields;
  if (body.images === undefined || body.images === null) value.images = [];
  else if (!Array.isArray(body.images) || body.images.length > 30 ||
      body.images.some((i) => typeof i !== 'string' || i.length > 2048)) {
    errors.push('images'); value.images = [];
  } else value.images = body.images;
  return { ok: errors.length === 0, errors, value };
}

// ---------------------------------------------------------------------------
// Reconfirmation freshness (legacy seller_ops: 14d stale / 3d expiring /
// 7d grace). Reconfirming stamps freshness only; it never bumps rank.
// ---------------------------------------------------------------------------
export const RECONFIRM_AFTER_DAYS = 14;
export const RECONFIRM_GRACE_DAYS = 7;
export const EXPIRING_SOON_DAYS = 3;

export function reconfirmDue(row, nowMs) {
  if (!row || row.status !== 'active' || row.deleted_at) {
    return { due: false, reason: null, due_at: null };
  }
  if (row.expires_at !== null && row.expires_at !== undefined &&
      row.expires_at <= nowMs) {
    return { due: false, reason: null, due_at: null };
  }
  const confirmed = row.availability_confirmed_at ?? row.created_at;
  const staleAt = confirmed + RECONFIRM_AFTER_DAYS * DAY_MS;
  if (nowMs >= staleAt) {
    return { due: true, reason: 'stale_confirmation', due_at: staleAt };
  }
  if (row.expires_at !== null && row.expires_at !== undefined &&
      row.expires_at <= nowMs + EXPIRING_SOON_DAYS * DAY_MS &&
      confirmed <= nowMs - EXPIRING_SOON_DAYS * DAY_MS) {
    return { due: true, reason: 'expiring_soon', due_at: row.expires_at };
  }
  return { due: false, reason: null, due_at: null };
}

// ---------------------------------------------------------------------------
// Shares: client_share_id dedupe is the idempotency key (legacy).
// ---------------------------------------------------------------------------
export function validateShareInput(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const clientShareId = body.client_share_id;
  if (typeof clientShareId !== 'string' ||
      clientShareId.trim().length < 8 || clientShareId.trim().length > 160) {
    errors.push('client_share_id');
  }
  let channel = body.channel === undefined || body.channel === null
    ? 'system' : body.channel;
  if (typeof channel !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(channel.trim())) {
    errors.push('channel'); channel = 'system';
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      client_share_id: typeof clientShareId === 'string'
        ? clientShareId.trim() : '',
      channel: String(channel).trim().toLowerCase(),
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}
export function publicShare(row) {
  return {
    id: row.id, listing_id: row.listing_id, country_code: row.country_code,
    sharer_id: row.sharer_id, channel: row.channel,
    client_share_id: row.client_share_id, status: row.status,
    created_at: iso(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// Boost state only. Purchase/quote pricing is Phase 5 coins economy;
// routes return an honest 501 for purchase and never invent a cost.
// ---------------------------------------------------------------------------
export function boostState(row, nowMs) {
  const until = row?.boosted_until ?? null;
  const active = until !== null && until > nowMs;
  return {
    is_boosted: active,
    boost_until: active ? iso(until) : null,
    already_featured: active,
  };
}

// ---------------------------------------------------------------------------
// Car timeline: seller-declared entries, append-only merge, odometer
// warnings (warn, never accuse — legacy novel3).
// ---------------------------------------------------------------------------
export const CAR_TIMELINE_MAX_ENTRIES = 50;
export const CAR_TIMELINE_MAX_TOTAL = 500;

export function validateCarTimelineInput(body) {
  const errors = [];
  if (!isObj(body) || !Array.isArray(body.entries) ||
      body.entries.length < 1 || body.entries.length > CAR_TIMELINE_MAX_ENTRIES) {
    return { ok: false, errors: ['entries'], value: { entries: [] } };
  }
  const entries = [];
  for (const entry of body.entries) {
    if (!isObj(entry)) { errors.push('entries'); continue; }
    const date = typeof entry.date === 'string' ? entry.date.trim() : '';
    const parsed = Date.parse(date);
    const km = entry.odometer_km;
    const kind = entry.kind === undefined || entry.kind === null
      ? 'service' : entry.kind;
    if (!date || date.length > 32 || !Number.isFinite(parsed) ||
        typeof km !== 'number' || !Number.isFinite(km) ||
        km < 0 || km > 2_000_000 ||
        typeof kind !== 'string' || kind.trim().length < 1 ||
        kind.trim().length > 32) {
      errors.push('entries'); continue;
    }
    entries.push({
      date: new Date(parsed).toISOString().slice(0, 10),
      odometer_km: km, kind: kind.trim(),
    });
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      entries,
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}

export function mergeCarTimeline(existing, incoming) {
  const seen = new Set((existing ?? []).map(
    (e) => `${e.date}|${e.odometer_km}`));
  const merged = [...(existing ?? [])];
  for (const entry of incoming ?? []) {
    const key = `${entry.date}|${entry.odometer_km}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged.slice(0, CAR_TIMELINE_MAX_TOTAL);
}

export function odometerAnomalies(entries) {
  const rows = [...(entries ?? [])]
    .filter((e) => isObj(e) && Number.isFinite(Date.parse(e.date)) &&
      typeof e.odometer_km === 'number')
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const warnings = [];
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1]; const cur = rows[i];
    if (cur.odometer_km < prev.odometer_km) {
      warnings.push({
        code: 'odometer_decreased',
        from_km: prev.odometer_km, to_km: cur.odometer_km,
        from_date: prev.date, to_date: cur.date,
        label: 'warning_not_accusation',
      });
    }
    const days = (Date.parse(cur.date) - Date.parse(prev.date)) / DAY_MS;
    if (days > 0 && cur.odometer_km - prev.odometer_km > 1500 * days) {
      warnings.push({
        code: 'odometer_jump_implausible',
        from_km: prev.odometer_km, to_km: cur.odometer_km,
        from_date: prev.date, to_date: cur.date,
        label: 'warning_not_accusation',
      });
    }
  }
  return { entries: rows, warnings };
}

const normKey = (v) => String(v ?? '').trim().toLowerCase()
  .replace(/\s+/g, ' ');
/** Same-car fingerprint from declared attrs (make/model/year/vin tail/
 *  city). Null when the listing declares nothing identifying. */
export function carFingerprint(attrs, cityId) {
  const a = isObj(attrs) ? attrs : {};
  const vin = normKey(a.vin_masked ?? a.vin ?? '').replace(/[^a-z0-9]/g, '');
  const core = [
    normKey(a.make ?? a.brand), normKey(a.model),
    String(a.year ?? ''), vin ? vin.slice(-6) : '', normKey(cityId),
  ].join('|');
  if (!core.replace(/\|/g, '')) return null;
  return core;
}

// ---------------------------------------------------------------------------
// Moving mode (legacy novel3: deadline <= 60d, discount 5..50%,
// escalating linearly; the label is computed, the price never moves).
// ---------------------------------------------------------------------------
export const MOVING_MAX_DAYS = 60;
export const MOVING_MAX_DISCOUNT_PCT = 50;

export function validateMovingInput(body, nowMs) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const deadlineRaw = body.deadline;
  const deadline = typeof deadlineRaw === 'string'
    ? Date.parse(deadlineRaw) : NaN;
  if (!Number.isFinite(deadline) || deadline <= nowMs ||
      deadline > nowMs + MOVING_MAX_DAYS * DAY_MS) {
    errors.push('deadline');
  }
  const pct = body.max_discount_pct;
  if (typeof pct !== 'number' || !Number.isFinite(pct) ||
      pct < 5 || pct > MOVING_MAX_DISCOUNT_PCT) {
    errors.push('max_discount_pct');
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      deadline: Number.isFinite(deadline) ? deadline : null,
      max_discount_pct: typeof pct === 'number'
        ? Math.round(pct * 10) / 10 : null,
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}

export function movingLabel(row, priceMinor, nowMs) {
  if (!row) return null;
  const start = row.started_at; const deadline = row.deadline;
  if (!start || !deadline || deadline <= start || nowMs >= deadline) {
    return null;
  }
  const share = Math.max(0, Math.min(1,
    (nowMs - start) / (deadline - start)));
  const pct = Math.round(row.max_discount_pct * share * 10) / 10;
  const label = {
    mode: 'leaving_moving',
    deadline: iso(deadline),
    current_discount_pct: pct,
    max_discount_pct: row.max_discount_pct,
  };
  if (priceMinor !== null && priceMinor !== undefined && priceMinor > 0) {
    label.effective_price =
      Math.round(majorFromMinor(priceMinor) * (1 - pct / 100) * 100) / 100;
  }
  return label;
}

// ---------------------------------------------------------------------------
// Possession challenge (legacy trust_sweep: 6-char code, 30min TTL,
// 5 attempts, 7-day badge). Only the salted hash is stored.
// ---------------------------------------------------------------------------
export const POSSESSION_CODE_TTL_MINUTES = 30;
export const POSSESSION_BADGE_DAYS = 7;
export const POSSESSION_MAX_ATTEMPTS = 5;
export const POSSESSION_DAILY_LIMIT = 5;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function newPossessionCode(randomBytes) {
  const bytes = randomBytes(6);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
export function possessionPublicBlock(row, nowMs) {
  if (!row || !row.completed_at || !row.badge_expires_at ||
      row.badge_expires_at <= nowMs || !row.photo_url) {
    return null;
  }
  return {
    status: 'fresh',
    photo_url: row.photo_url,
    completed_at: iso(row.completed_at),
    badge_expires_at: iso(row.badge_expires_at),
    basis: row.basis ?? 'seller_photo_with_one_time_code',
    platform_ocr_verified: row.basis === 'seller_photo_ocr_code_matched',
  };
}
export function validatePossessionCompleteInput(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const code = typeof body.code === 'string'
    ? body.code.trim().toUpperCase() : '';
  if (!/^[A-Z0-9]{4,12}$/.test(code)) errors.push('code');
  const photo = typeof body.photo_url === 'string'
    ? body.photo_url.trim() : '';
  if (!photo || photo.length > 2048 ||
      !(/^(https:\/\/|\/media\/)/.test(photo))) {
    errors.push('photo_url');
  }
  return {
    ok: errors.length === 0, errors,
    value: { code, photo_url: photo },
  };
}

// ---------------------------------------------------------------------------
// Price-drop schedule (legacy novel_features: pct 1..30 int, interval
// 1..30d, floor below current price; floor is owner-only).
// ---------------------------------------------------------------------------
export function validatePriceDropInput(body, currentPriceMinor) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const pct = body.pct;
  if (typeof pct !== 'number' || !Number.isInteger(pct) ||
      pct < 1 || pct > 30) errors.push('pct');
  const interval = body.interval_days;
  if (typeof interval !== 'number' || !Number.isInteger(interval) ||
      interval < 1 || interval > 30) errors.push('interval_days');
  const floor = body.floor_price;
  if (typeof floor !== 'number' || !Number.isFinite(floor) || floor <= 0 ||
      floor > 1e12) errors.push('floor_price');
  if (errors.length === 0) {
    if (!currentPriceMinor || currentPriceMinor <= 0) {
      return { ok: false, errors: ['price_drop_no_price'], value: {} };
    }
    if (Math.round(floor * 100) >= currentPriceMinor) {
      return { ok: false, errors: ['price_drop_floor_range'], value: {} };
    }
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      pct: Number.isInteger(pct) ? pct : null,
      interval_days: Number.isInteger(interval) ? interval : null,
      floor_price_minor: typeof floor === 'number'
        ? Math.round(floor * 100) : null,
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}

export function priceDropView(row, owner) {
  if (!row) return null;
  const label = row.status === 'active' ? {
    active: true, pct: row.pct, interval_days: row.interval_days,
    next_drop_at: iso(row.next_drop_at),
    drops_done: (() => {
      try {
        const drops = JSON.parse(row.drops_json ?? '[]');
        return Array.isArray(drops) ? drops.length : 0;
      } catch { return 0; }
    })(),
  } : null;
  if (!owner) return label;
  let drops = [];
  try {
    const parsed = JSON.parse(row.drops_json ?? '[]');
    if (Array.isArray(parsed)) drops = parsed;
  } catch { drops = []; }
  return {
    id: row.id, listing_id: row.listing_id, country_code: row.country_code,
    pct: row.pct, interval_days: row.interval_days,
    floor_price: majorFromMinor(row.floor_price_minor),
    status: row.status, pause_reason: row.pause_reason ?? null,
    next_drop_at: iso(row.next_drop_at), drops, label,
    created_at: iso(row.created_at), updated_at: iso(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Price position (legacy price_position.py: min 8 comparables,
// mid-rank percentile, deal/fair/high bands). Prices in minor units;
// the view reports major units like the legacy payload.
// ---------------------------------------------------------------------------
export const PRICE_POSITION_MIN_SAMPLES = 8;

export function computePricePosition(priceMinor, comparableMinors, scope) {
  const prices = (comparableMinors ?? [])
    .filter((p) => typeof p === 'number' && Number.isFinite(p) && p > 0)
    .sort((a, b) => a - b);
  if (!priceMinor || priceMinor <= 0 ||
      prices.length < PRICE_POSITION_MIN_SAMPLES) {
    return null;
  }
  const below = prices.filter((p) => p < priceMinor).length;
  const equal = prices.filter((p) => p === priceMinor).length;
  const percentile = Math.round(
    1000 * (below + 0.5 * equal) / prices.length) / 10;
  const quantile = (q) => prices[Math.min(prices.length - 1,
    Math.max(0, Math.round(q * (prices.length - 1))))];
  return {
    price: majorFromMinor(priceMinor),
    percentile,
    band: percentile <= 25 ? 'deal' : percentile <= 75 ? 'fair' : 'high',
    median: majorFromMinor(quantile(0.5)),
    p25: majorFromMinor(quantile(0.25)),
    p75: majorFromMinor(quantile(0.75)),
    min: majorFromMinor(prices[0]),
    max: majorFromMinor(prices[prices.length - 1]),
    samples: prices.length,
    scope,
  };
}

// ---------------------------------------------------------------------------
// Price votes (legacy novel2: fair/expensive, >=5 distinct voters gate
// with NO counts below it, weight capped, votes die when the price
// moves >10%). Seriousness weighting is a later phase: weight is
// neutral 1.0, brand-new accounts (<7d) capped at the 0.5 floor.
// ---------------------------------------------------------------------------
export const VOTE_VALUES = Object.freeze(['fair', 'expensive']);
export const VOTE_MIN_DISTINCT = 5;
export const VOTE_MAX_PER_USER_DAY = 20;
export const VOTE_MAX_PER_SELLER_DAY = 3;
export const VOTE_PRICE_TOLERANCE = 0.10;

export function voteWeight(accountCreatedAtMs, nowMs) {
  if (accountCreatedAtMs && nowMs - accountCreatedAtMs < 7 * DAY_MS) {
    return 0.5;
  }
  return 1.0;
}

export function priceVoteAggregate(votes, currentPriceMinor) {
  const gate = {
    min_distinct_voters: VOTE_MIN_DISTINCT,
    basis: 'community_votes_weighted_by_seriousness',
    price_tolerance_pct: 10,
  };
  if (!currentPriceMinor || currentPriceMinor <= 0) {
    return { available: false, reason: 'no_price', gate };
  }
  const byUser = new Map();
  for (const row of votes ?? []) {
    if (!isObj(row) || !row.user_id || !VOTE_VALUES.includes(row.vote) ||
        !row.price_at_vote_minor || row.price_at_vote_minor <= 0) continue;
    if (Math.abs(row.price_at_vote_minor - currentPriceMinor) /
        currentPriceMinor > VOTE_PRICE_TOLERANCE) continue;
    byUser.set(row.user_id, row);
  }
  const rows = [...byUser.values()];
  if (rows.length < VOTE_MIN_DISTINCT) {
    return { available: false, reason: 'insufficient_votes', gate };
  }
  let weights = rows.map((r) => {
    const w = amount(r.weight) ?? 1.0;
    return Math.max(0.5, Math.min(2.0, w));
  });
  // Cap any single voter's effective share at 25% (legacy).
  for (let i = 0; i < 10; i += 1) {
    const total = weights.reduce((s, w) => s + w, 0);
    if (total <= 0) break;
    const cap = total * 0.25;
    if (weights.every((w) => w <= cap + 1e-9)) break;
    weights = weights.map((w) => Math.min(w, cap));
  }
  const total = weights.reduce((s, w) => s + w, 0);
  const fair = weights.reduce(
    (s, w, i) => s + (rows[i].vote === 'fair' ? w : 0), 0);
  return {
    available: true,
    fair_pct: total ? Math.round(100 * fair / total) : null,
    expensive_pct: total ? Math.round(100 * (total - fair) / total) : null,
    distinct_voters: rows.length,
    gate,
  };
}

// ---------------------------------------------------------------------------
// Reserve request + trade-in: intent records between buyer and seller.
// No hold is stamped until the seller accepts (respond route is a
// later slice); no money moves, nothing is guaranteed.
// ---------------------------------------------------------------------------
export const RESERVE_MIN_HOURS = 1;
export const RESERVE_MAX_HOURS = 168;
export const RESERVE_OPEN_CAP = 10;

export function validateReserveInput(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const hold = body.hold_hours === undefined || body.hold_hours === null
    ? 24 : body.hold_hours;
  if (typeof hold !== 'number' || !Number.isInteger(hold) ||
      hold < RESERVE_MIN_HOURS || hold > RESERVE_MAX_HOURS) {
    errors.push('hold_hours');
  }
  const message = body.message === undefined || body.message === null
    ? '' : body.message;
  if (typeof message !== 'string' || message.length > 500) {
    errors.push('message');
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      hold_hours: Number.isInteger(hold) ? hold : null,
      message: typeof message === 'string' ? message : '',
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}

export function validateTradeInInput(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const value = body.trade_in_value;
  if (typeof value !== 'number' || !Number.isFinite(value) ||
      value < 0 || value > 1e12) errors.push('trade_in_value');
  const title = typeof body.trade_in_title === 'string'
    ? body.trade_in_title.trim() : '';
  if (title.length < 2 || title.length > 120) errors.push('trade_in_title');
  const message = body.message === undefined || body.message === null
    ? '' : body.message;
  if (typeof message !== 'string' || message.length > 1000) {
    errors.push('message');
  }
  return {
    ok: errors.length === 0, errors,
    value: {
      trade_in_value_minor: typeof value === 'number'
        ? Math.round(value * 100) : null,
      trade_in_title: title,
      message: typeof message === 'string' ? message : '',
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}

/** Estimated difference from declared numbers only (legacy label). */
export function tradeInDifference(listingPriceMinor, tradeInValueMinor) {
  if (!listingPriceMinor || listingPriceMinor <= 0) return null;
  return {
    listing_price: majorFromMinor(listingPriceMinor),
    trade_in_value_declared: majorFromMinor(tradeInValueMinor),
    estimated_difference:
      majorFromMinor(listingPriceMinor - tradeInValueMinor),
    label: 'فرق تقديري: قيمة الاستبدال كما صرّحت بها، ' +
      'والتقييم النهائي عند المعرض بعد المعاينة',
  };
}

// ---------------------------------------------------------------------------
// Translation languages (legacy LANG_NAMES). Provider call lives in
// routes; absent provider = honest 501, never a fake translation.
// ---------------------------------------------------------------------------
export const TRANSLATE_LANGS = Object.freeze({
  ar: 'Arabic', en: 'English', ur: 'Urdu',
  hi: 'Hindi', bn: 'Bengali', fr: 'French',
});

export function validateTranslateInput(body) {
  const errors = [];
  if (!isObj(body)) return { ok: false, errors: ['body_object'], value: {} };
  const target = typeof body.target_lang === 'string'
    ? body.target_lang.trim().toLowerCase() : '';
  if (!(target in TRANSLATE_LANGS)) errors.push('target_lang');
  return {
    ok: errors.length === 0, errors,
    value: {
      target_lang: target,
      country_code: typeof body.country_code === 'string'
        ? body.country_code : null,
    },
  };
}
