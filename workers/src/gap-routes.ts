// Gap routes (2026-12-22 re-audit): the client-called FastAPI routes
// that had no Workers handler and fell through to 404/501 —
//   PUT|PATCH|GET /api/users/me, GET|PUT /api/users/me/notifications/settings,
//   POST|GET /api/price-alerts + DELETE /api/price-alerts/{id},
//   POST|GET /api/watches + DELETE /api/watches/{id},
//   POST|DELETE /api/users/me/licence-declaration,
//   GET /api/users/me/trust, GET /api/users/me/verification,
//   GET /api/users/me/seriousness, POST /api/users/me/seriousness/appeals,
//   GET /api/sellers/{id}/seriousness, POST /api/listings/risk-preview,
//   GET /api/locations/admin/overview, GET|POST /api/locations/admin/nodes,
//   PATCH|DELETE /api/locations/admin/nodes/{id}.
// Contracts mirror backend/server.py + backend/locations.py (shapes,
// status codes, Arabic detail strings where the legacy API sends them).
//
// Isolation contract (same as the other route groups): private
// surfaces use the ACCOUNT country from the verified session; a
// differing explicit country is 409 country_switch_required; foreign
// or non-owner entities are indistinguishable 404s. Admin locations
// routes require role=admin on the account row (never the claim
// alone) and may address any supported country explicitly — that is
// the admin panel's whole job — but every row read/write stays
// country-scoped. Supplied-but-invalid credentials never downgrade
// to guest. Prices cross the boundary in legacy major units and are
// stored in minor units like the rest of Workers.
import { applyAdminMfaDowngrade } from './admin-gate.ts';
import { isMissingDemoColumn } from './demo-guard.ts';
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { authenticateRequest } from './auth-routes.ts';
import { majorToMinor, minorToMajor } from './currency.mjs';
import {
  authRequiredBody, dbForCountry, isSupportedCountry,
} from './logic.mjs';
import {
  duplicateIdentifierSignalForPublish,
  extractIdentifiersForPublish,
  riskSignalsJsonForPublish,
} from './listings-routes.ts';
import {
  computeRisk, disclosureRequired, pricePercentileBlock,
} from './listings.mjs';
import { publicBaseUrl } from './media.mjs';
import { scanListingContent } from './content-flags.mjs';
import { computeTrust, grantIsValid } from './trust-truth.ts';

export const GAP_ROUTES = [
  'PUT /api/users/me',
  'GET /api/users/me/notifications/settings',
  'PUT /api/users/me/notifications/settings',
  'POST /api/price-alerts/{listing_id}',
  'GET /api/price-alerts',
  'DELETE /api/price-alerts/{listing_id}',
  'POST /api/watches',
  'GET /api/watches',
  'DELETE /api/watches/{listing_id}',
  'POST /api/users/me/licence-declaration',
  'DELETE /api/users/me/licence-declaration',
  'GET /api/users/me/trust',
  'GET /api/users/me/verification',
  'GET /api/users/me/seriousness',
  'POST /api/users/me/seriousness/appeals',
  'GET /api/sellers/{seller_id}/seriousness',
  'POST /api/listings/risk-preview',
  'GET /api/locations/admin/overview',
  'GET /api/locations/admin/nodes',
  'POST /api/locations/admin/nodes',
  'PATCH /api/locations/admin/nodes/{loc_id}',
  'DELETE /api/locations/admin/nodes/{loc_id}',
] as const;

type Row = Record<string, unknown>;
const COUNTRIES = ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'] as const;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const BAD_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

const isRow = (v: unknown): v is Row =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cleanId = (v: unknown): string | null =>
  typeof v === 'string' && ID_RE.test(v) ? v : null;

// Malformed percent-encoding in a path id is the same family 404 as
// a missing id, never a URIError into the containment 500.
const safeDecodeId = (segment: string): string | null => {
  try { return cleanId(decodeURIComponent(segment)); } catch { return null; }
};
const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length <= max && !BAD_TEXT.test(v) ? v : null;
const iso = (v: unknown): string | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0
    ? new Date(v).toISOString() : null;
const major = (minor: unknown, currency?: unknown): number | null =>
  typeof minor === 'number' && Number.isFinite(minor)
    ? minorToMajor(minor, currency ?? 'SAR') : null;
const err = (status: number, code: string, detail = code): Response =>
  errorJson(status, detail, code);

async function readBody(request: Request): Promise<Row | null> {
  try {
    const text = await request.text();
    if (!text) return {};
    if (text.length > 262_144) return null;
    const parsed: unknown = JSON.parse(text);
    return isRow(parsed) ? parsed : null;
  } catch { return null; }
}

interface Actor { db: D1Database; user: Row; country: string; adminMfaBlocked?: boolean }
type ActorResult = Actor | { error: Response };

async function requireActor(
  request: Request, env: Env, action: string,
): Promise<ActorResult> {
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'none' || auth.state === 'invalid') {
    return { error: jsonNoStore(
      authRequiredBody(action, new URL(request.url).pathname), 401) };
  }
  if (auth.state === 'unverifiable') {
    return { error: err(503, 'provider_not_configured') };
  }
  const claims = auth.claims as unknown as Row;
  const sub = cleanId(claims.sub);
  const country = typeof claims.country === 'string' ? claims.country : '';
  if (!sub || !isSupportedCountry(country)) {
    return { error: err(401, 'invalid_token') };
  }
  const db = dbForCountry(env, country) ?? env.DB;
  if (!db) return { error: err(503, 'db_not_configured') };
  const user: unknown = await db.prepare(
    'SELECT * FROM users WHERE id = ?',
  ).bind(sub).first();
  if (!isRow(user) || user.id !== sub || user.country_code !== country ||
      user.status !== 'active' || user.deleted_at != null) {
    return { error: err(401, 'invalid_token') };
  }
  const adminMfaBlocked = applyAdminMfaDowngrade(env, auth, user as { role?: unknown });
  return { db, user, country, adminMfaBlocked };
}
const isActor = (v: ActorResult): v is Actor => !('error' in v);

/** Explicit country (query or body, every alias) must equal the
 *  account country. Aliases country/country_code/cc are one choice:
 *  a foreign or conflicting alias is never silently ignored while the
 *  action runs in the account country (isolation audit 2026-12-31). */
function countryGate(
  actor: Actor, url: URL, body?: Row | null,
): Response | null {
  const values: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const v of url.searchParams.getAll(name)) {
      if (v.trim() !== '') values.push(v.trim().toUpperCase());
    }
    const b = body?.[name];
    if (b !== undefined && b !== null) {
      if (typeof b !== 'string' || b.trim() === '') {
        return err(400, 'country_unsupported');
      }
      values.push(b.trim().toUpperCase());
    }
  }
  if (new Set(values).size > 1) return err(400, 'country_conflict');
  if (values.length && values[0] !== actor.country) {
    return err(409, 'country_switch_required',
      'الدولة المختارة لا تطابق دولة الحساب');
  }
  return null;
}

async function blockBetween(
  db: D1Database, a: string, b: string, country: string,
): Promise<boolean> {
  const row: unknown = await db.prepare(
    'SELECT 1 AS x FROM blocks WHERE country_code = ? AND ' +
    '((blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?))',
  ).bind(country, a, b, b, a).first();
  return isRow(row) && row.x === 1;
}

/** Publicly visible listing in this country, or null (404 upstream). */
async function publicListing(
  db: D1Database, id: string, country: string,
): Promise<Row | null> {
  const row: unknown = await db.prepare(
    "SELECT id, seller_id, title, price_minor, currency_code, country_code, " +
    "category_id, city_id, status, created_at FROM listings " +
    "WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
  ).bind(id, country).first();
  return isRow(row) && row.id === id && row.country_code === country
    ? row : null;
}

const profileOf = (user: Row): Row => {
  try {
    const parsed: unknown = JSON.parse(
      typeof user.profile_json === 'string' ? user.profile_json : '{}');
    return isRow(parsed) ? parsed : {};
  } catch { return {}; }
};

// Owner profile shape. coins_balance is the spendable referral-era
// balance only (post-epoch referral credits minus upgrade spends/
// expiry); legacy balances stay frozen and are never exposed.
async function presentMe(db: D1Database, user: Row): Promise<Row> {
  const profile = profileOf(user);
  const phone = typeof user.phone_e164 === 'string' ? user.phone_e164 : null;
  const one = async (sql: string): Promise<Row> => {
    try {
      const row: unknown = await db.prepare(sql)
        .bind(user.id, user.country_code).first();
      return isRow(row) ? row : {};
    } catch { return {}; } // partial deploy: missing table = no row
  };
  const resumeRow = await one(
    'SELECT url, file_name, mime_type, updated_at FROM user_resumes ' +
    'WHERE user_id = ? AND country_code = ?');
  const coins = await one(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM coins_ledger ' +
    'WHERE user_id = ?1 AND country_code = ?2 ' +
    "AND reason IN ('referral','boost_spend','feature_spend','expiry') " +
    'AND created_at >= COALESCE((SELECT CAST(value_json AS INTEGER) ' +
    'FROM economy_config WHERE country_code = ?2 ' +
    "AND key = 'referral_coins_epoch_ms'), 0)");
  const referral = await one(
    'SELECT code FROM referral_profiles ' +
    'WHERE user_id = ? AND country_code = ?');
  const referred = await one(
    'SELECT code FROM referral_events ' +
    'WHERE invitee_id = ? AND country_code = ?');
  const coinsBalance = typeof coins.balance === 'number' &&
    Number.isSafeInteger(coins.balance)
    ? Math.max(0, coins.balance) : 0;
  const codeOf = (v: unknown): string | null =>
    typeof v === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(v) ? v : null;
  const vis = typeof user.presence_visibility === 'string' &&
    ['everyone', 'contacts', 'nobody'].includes(user.presence_visibility)
    ? user.presence_visibility : null;
  return {
    banned: user.status === 'banned',
    bio: typeof profile.bio === 'string' ? profile.bio.slice(0, 1000) : '',
    // chat_upgrade.normalize_privacy over the Workers privacy columns
    // (chat-routes mapping: contacts <-> partners).
    chat_privacy: {
      last_seen: vis === null ? 'partners'
        : vis === 'contacts' ? 'partners' : vis,
      online: user.online_visible !== 0,
      read_receipts: user.read_receipts_enabled === undefined
        ? true : user.read_receipts_enabled === 1,
      typing: user.typing_visible !== 0,
    },
    resume: typeof resumeRow.url === 'string' && resumeRow.url
      ? { url: resumeRow.url,
          file_name: typeof resumeRow.file_name === 'string'
            ? resumeRow.file_name : '',
          mime_type: typeof resumeRow.mime_type === 'string'
            ? resumeRow.mime_type : '',
          updated_at: typeof resumeRow.updated_at === 'number'
            ? resumeRow.updated_at : null }
      : null,
    coins_balance: coinsBalance,
    referral_code: codeOf(referral.code),
    referred_by: codeOf(referred.code),
    trust_score: null, // single truth: GET /api/users/me/trust
    verified: false, // identity badge legally blocked (S09)
    id: user.id,
    name: typeof user.display_name === 'string' ? user.display_name : '',
    display_name: typeof user.display_name === 'string' ? user.display_name : '',
    email: typeof user.email === 'string' ? user.email : null,
    phone, phone_full: phone,
    avatar_url: typeof profile.avatar_url === 'string' ? profile.avatar_url : null,
    city: typeof profile.city === 'string' ? profile.city : null,
    city_id: typeof profile.city_id === 'string' ? profile.city_id : null,
    location_id: typeof profile.location_id === 'string' ? profile.location_id : null,
    region_id: typeof profile.region_id === 'string' ? profile.region_id : null,
    country_code: user.country_code,
    browse_country_code: typeof profile.browse_country_code === 'string' &&
      isSupportedCountry(profile.browse_country_code)
      ? profile.browse_country_code : null,
    language: typeof user.locale === 'string' ? user.locale : 'ar',
    locale: typeof user.locale === 'string' ? user.locale : 'ar',
    show_phone: profile.show_phone !== false,
    role: user.role, status: user.status,
    email_verified: typeof user.email_verified_at === 'number',
    phone_verified: typeof user.phone_verified_at === 'number' &&
      (user.phone_proof_method === 'telegram_contact' ||
       user.phone_proof_method === 'sms_otp'),
    phone_proof_method: typeof user.phone_proof_method === 'string'
      ? user.phone_proof_method : null,
    created_at: iso(user.created_at), updated_at: iso(user.updated_at),
  };
}

// --- PUT|PATCH|GET /api/users/me -------------------------------------------
// FastAPI MeUpdateIn. Email/phone CHANGES need the step-up proof the
// legacy handler demands (current password / MFA); Workers accounts
// are OTP/social-first with no password verifier wired here, so a
// differing email/phone is refused 403 step_up_required instead of
// being silently dropped or applied — sending the current value back
// (whole-object PUT) is a no-op, matching handleUpdateProfile.
const LANGUAGES = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'];

async function updateMe(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  if (request.method === 'GET') {
    return jsonNoStore(await presentMe(actor.db, actor.user));
  }
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const { db, user } = actor;
  const profile = profileOf(user);
  // S10/U-120: country_code here is the BROWSE country (the web
  // CountryContext PUTs it on every browse switch). It is stored as
  // a preference only -- it must not rewrite the account country or
  // wipe the stored city. Moving the account needs the explicit
  // account_country_code + confirm_country_transfer pair.
  let targetCc = actor.country;
  let transferred = false;
  const browseRaw = body.browse_country_code ?? body.country_code;
  if (browseRaw !== undefined && browseRaw !== null) {
    const cc = typeof browseRaw === 'string'
      ? browseRaw.trim().toUpperCase() : '';
    if (!isSupportedCountry(cc)) {
      return err(422, 'unsupported_country', 'يرجى اختيار دولة مدعومة');
    }
    profile.browse_country_code = cc;
  }
  if (body.account_country_code !== undefined &&
      body.account_country_code !== null) {
    const cc = typeof body.account_country_code === 'string'
      ? body.account_country_code.trim().toUpperCase() : '';
    if (!isSupportedCountry(cc)) {
      return err(422, 'unsupported_country', 'يرجى اختيار دولة مدعومة');
    }
    if (cc !== actor.country && body.confirm_country_transfer !== true) {
      return jsonNoStore({
        detail: 'يلزم تأكيد نقل دولة الحساب؛ سيتم مسح المدينة المحفوظة',
        code: 'country_transfer_confirmation_required',
        account_country: actor.country, requested_country: cc,
        warning: 'account_country_transfer_clears_city',
      }, 400);
    }
    targetCc = cc;
    transferred = cc !== actor.country;
  }
  for (const field of ['email', 'phone'] as const) {
    if (body[field] === undefined || body[field] === null) continue;
    const current = field === 'email' ? user.email : user.phone_e164;
    if (String(body[field]).trim().toLowerCase() !==
        String(current ?? '').trim().toLowerCase()) {
      return err(403, 'step_up_required',
        'يلزم تأكيد الهوية لتغيير البريد أو رقم الجوال');
    }
  }
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (targetCc !== actor.country) {
    sets.push('country_code = ?'); binds.push(targetCc);
    // A location never crosses borders implicitly (الرياض SA != EG).
    delete profile.city; delete profile.city_id;
    delete profile.location_id; delete profile.region_id;
  }
  if (body.name !== undefined && body.name !== null) {
    const name = str(body.name, 80)?.trim() ?? '';
    if ([...name].length >= 2) { sets.push('display_name = ?'); binds.push(name); }
    else if (name !== '') return err(422, 'invalid_name');
  }
  const cityIdRaw = body.city_id ?? body.location_id;
  if (body.city !== undefined || cityIdRaw !== undefined) {
    const cityName = typeof body.city === 'string' ? body.city.trim() : '';
    const locId = cleanId(cityIdRaw);
    if (locId) {
      const loc: unknown = await db.prepare(
        'SELECT id, parent_id, name_ar, country_code FROM locations ' +
        'WHERE id = ? AND country_code = ? AND is_active = 1',
      ).bind(locId, targetCc).first();
      if (!isRow(loc)) return err(422, 'location_not_found', 'الموقع غير موجود في الدولة المختارة');
      profile.city = cityName || (typeof loc.name_ar === 'string' ? loc.name_ar : '');
      profile.city_id = locId;
      profile.location_id = locId;
      profile.region_id = typeof loc.parent_id === 'string' ? loc.parent_id : null;
    } else if (cityName) {
      if (cityName.length > 100) return err(422, 'invalid_city');
      profile.city = cityName;
      delete profile.city_id; delete profile.location_id; delete profile.region_id;
    } else {
      delete profile.city; delete profile.city_id;
      delete profile.location_id; delete profile.region_id;
    }
  }
  if (body.avatar_url !== undefined && body.avatar_url !== null) {
    const avatar = str(body.avatar_url, 500)?.trim() ?? '';
    if (avatar && !avatar.toLowerCase().startsWith('https://')) {
      return err(422, 'invalid_avatar_url', 'avatar_url must be an https URL');
    }
    if (avatar) profile.avatar_url = avatar; else delete profile.avatar_url;
  }
  if (body.show_phone !== undefined && body.show_phone !== null) {
    if (typeof body.show_phone !== 'boolean') return err(422, 'invalid_show_phone');
    profile.show_phone = body.show_phone;
  }
  let languageUpdate: string | null = null;
  if (body.language !== undefined && body.language !== null) {
    const lang = typeof body.language === 'string'
      ? body.language.trim().toLowerCase() : '';
    if (!LANGUAGES.includes(lang)) return err(422, 'unsupported_language', 'لغة غير مدعومة');
    sets.push('locale = ?'); binds.push(lang);
    languageUpdate = lang;
  }
  sets.push('profile_json = ?', 'updated_at = ?');
  binds.push(JSON.stringify(profile), Date.now(), user.id, actor.country);
  const updateUser = db.prepare(
    `UPDATE users SET ${sets.join(', ')} WHERE id = ? AND country_code = ?`,
  ).bind(...binds);
  let pausedListings = 0;
  if (transferred) {
    // Total isolation on transfer, atomically with the move: the
    // account now lives in another market, so its old-country
    // listings must not stay publicly sellable there -- the seller
    // can no longer answer chat/offers in that country (every actor
    // surface fences to the account country) and buyers would
    // message a ghost. Pause (never delete) active old-country
    // listings; transferring back lets the owner resume them.
    // Stories are listings, so they pause too; open buy requests
    // in the old country close for the same ghost reason. Session
    // JWTs carry
    // the old country claim; revoke them in the same batch so no
    // route can act under a stale country.
    const now = Date.now();
    const results: unknown = await db.batch([
      db.prepare(
        "UPDATE listings SET status = 'paused', updated_at = ?, " +
        'version = version + 1 WHERE seller_id = ? AND country_code = ? ' +
        "AND status = 'active' AND deleted_at IS NULL",
      ).bind(now, user.id, actor.country),
      db.prepare(
        "UPDATE buy_requests SET status = 'closed', updated_at = ? " +
        "WHERE user_id = ? AND country_code = ? AND status = 'open'",
      ).bind(now, user.id, actor.country),
      updateUser,
      db.prepare(
        'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      ).bind(now, user.id),
    ]);
    const first = Array.isArray(results) ? results[0] : null;
    const changes = isRow(first) && isRow(first.meta)
      ? first.meta.changes : null;
    pausedListings = typeof changes === 'number' &&
      Number.isSafeInteger(changes) && changes > 0 ? changes : 0;
  } else {
    await updateUser.run();
  }
  if (languageUpdate) {
    // Notification renders read notification_preferences.locale;
    // keep it in sync with the account language or push/inbox/
    // email stay in the old language forever (post-768 audit).
    await db.prepare(
      'UPDATE notification_preferences SET locale = ?, updated_at = ? WHERE user_id = ?',
    ).bind(languageUpdate, Date.now(), user.id).run().catch(() => null);
  }
  const fresh: unknown = await db.prepare(
    'SELECT * FROM users WHERE id = ?',
  ).bind(user.id).first();
  const presented = await presentMe(db, isRow(fresh) ? fresh : user);
  return jsonNoStore(transferred
    ? { ...presented, account_country_transferred: true,
        requires_relogin: true, paused_listings: pausedListings }
    : presented);
}

// --- Notification settings (canonical pref keys, Smoke15-A) -----------------
const PREF_KEYS = [
  'messages', 'listing_status', 'deals', 'watchlist', 'broadcasts',
  'comments', 'listing_questions', 'price_alerts', 'category_alerts', 'jobs',
  // Canonical 11th key (phase6 CANONICAL_NOTIFICATION_PREFS): its
  // absence here made PUT {stale_listing_alerts} a silent ok:true
  // no-op and GET never reported it (post-767 audit).
  'stale_listing_alerts',
] as const;

async function notifSettings(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const { db, user, country } = actor;
  const row: unknown = await db.prepare(
    'SELECT categories_json, channels_json, digest_enabled, quiet_start, quiet_end FROM notification_preferences WHERE user_id = ? AND country_code = ?',
  ).bind(user.id, country).first();
  const parseMap = (v: unknown): Row => {
    if (typeof v !== 'string') return {};
    try {
      const parsed: unknown = JSON.parse(v);
      if (!isRow(parsed)) return {};
      const out: Row = {};
      for (const [k, val] of Object.entries(parsed)) {
        if (/^[a-z0-9_-]{1,50}$/.test(k) && typeof val === 'boolean') out[k] = val;
      }
      return out;
    } catch { return {}; }
  };
  const stored: Row = isRow(row) ? parseMap(row.categories_json) : {};
  const channels: Row = isRow(row) ? parseMap(row.channels_json) : {};
  if (request.method === 'GET') {
    const out: Row = {};
    for (const key of PREF_KEYS) out[key] = stored[key] !== false;
    // Email channel is opt-in only: default off, unlike category prefs.
    out.email_notifications = channels.email === true;
    out.notifications_enabled = stored.notifications_enabled !== false;
    // Quiet hours were backend-only (push/preferences): the mobile
    // settings screen had no way to read or set them.
    const quiet = (v: unknown): number | null =>
      typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : null;
    out.quiet_start = isRow(row) ? quiet(row.quiet_start) : null;
    out.quiet_end = isRow(row) ? quiet(row.quiet_end) : null;
    // Daily digest opt-out (phase6 digest_enabled): absent here, a
    // PUT {digest_enabled:false} was a silent ok:true no-op and GET
    // never reported it (post-768 audit, stale_listing class).
    out.digest_enabled = isRow(row) ? row.digest_enabled !== 0 : true;
    return jsonNoStore(out);
  }
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const update: Row = {};
  for (const key of PREF_KEYS) {
    if (body[key] === undefined || body[key] === null) continue;
    if (typeof body[key] !== 'boolean') return err(422, 'invalid_preference');
    update[key] = body[key];
  }
  if (body.notifications_enabled !== undefined &&
      body.notifications_enabled !== null) {
    if (typeof body.notifications_enabled !== 'boolean') {
      return err(422, 'invalid_preference');
    }
    update.notifications_enabled = body.notifications_enabled;
  }
  let digestUpdate: boolean | undefined;
  if (body.digest_enabled !== undefined && body.digest_enabled !== null) {
    if (typeof body.digest_enabled !== 'boolean') {
      return err(422, 'invalid_preference');
    }
    digestUpdate = body.digest_enabled;
  }
  let emailUpdate: boolean | undefined;
  if (body.email_notifications !== undefined && body.email_notifications !== null) {
    if (typeof body.email_notifications !== 'boolean') {
      return err(422, 'invalid_preference');
    }
    emailUpdate = body.email_notifications;
  }
  const quietVal = (v: unknown): number | null | undefined | 'invalid' =>
    v === undefined ? undefined
      : v === null ? null
      : (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23
        ? v : 'invalid');
  const quietStart = quietVal(body.quiet_start);
  const quietEnd = quietVal(body.quiet_end);
  if (quietStart === 'invalid' || quietEnd === 'invalid') {
    return err(422, 'quiet_hours_invalid');
  }
  if (Object.keys(update).length === 0 && emailUpdate === undefined &&
      digestUpdate === undefined &&
      quietStart === undefined && quietEnd === undefined) {
    return jsonNoStore({ ok: true });
  }
  const merged = { ...stored, ...update };
  const mergedChannels = emailUpdate === undefined
    ? channels : { ...channels, email: emailUpdate };
  const storedQuiet = (v: unknown): number | null =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : null;
  const quietStartFinal = quietStart === undefined
    ? (isRow(row) ? storedQuiet(row.quiet_start) : null) : quietStart;
  const quietEndFinal = quietEnd === undefined
    ? (isRow(row) ? storedQuiet(row.quiet_end) : null) : quietEnd;
  const digestFinal = digestUpdate === undefined
    ? (isRow(row) && row.digest_enabled === 0 ? 0 : 1)
    : (digestUpdate ? 1 : 0);
  await db.prepare(
    'INSERT INTO notification_preferences (user_id, country_code, categories_json, channels_json, digest_enabled, quiet_start, quiet_end, locale, updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET ' +
    'categories_json = excluded.categories_json, channels_json = excluded.channels_json, digest_enabled = excluded.digest_enabled, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, updated_at = excluded.updated_at',
  ).bind(user.id, country, JSON.stringify(merged),
    JSON.stringify(mergedChannels), digestFinal, quietStartFinal, quietEndFinal,
    typeof user.locale === 'string' && LANGUAGES.includes(user.locale)
      ? user.locale : 'ar', Date.now()).run();
  return jsonNoStore({
    ok: true,
    prefs: {
      ...update,
      ...(emailUpdate === undefined
        ? {} : { email_notifications: emailUpdate }),
      ...(digestUpdate === undefined
        ? {} : { digest_enabled: digestUpdate }),
    },
  });
}

// --- Price alerts + watches --------------------------------------------------
const ROW_CAP = 200;

function targetMinor(raw: unknown, country: string): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 ||
      raw > 1_000_000_000_000) return null;
  return majorToMinor(raw, country);
}

async function priceAlerts(
  request: Request, env: Env, url: URL, listingId: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const gate = countryGate(actor, url);
  if (gate) return gate;
  const { db, user, country } = actor;
  if (request.method === 'GET') {
    const res = await db.prepare(
      'SELECT * FROM price_alerts WHERE user_id = ? AND country_code = ? ' +
      'ORDER BY created_at DESC LIMIT 200',
    ).bind(user.id, country).all();
    return jsonNoStore((res.results ?? []).filter(isRow).map((r) => ({
      id: r.id, user_id: r.user_id, listing_id: r.listing_id,
      country_code: r.country_code,
      target_price: major(r.target_price_minor, r.currency_code),
      current_price: major(r.current_price_minor, r.currency_code),
      title: r.title, currency: r.currency_code,
      currency_code: r.currency_code, created_at: iso(r.created_at),
    })));
  }
  if (!listingId) return err(404, 'not_found');
  if (request.method === 'DELETE') {
    // Own-row cleanup across a country switch (legacy Smoke14-A).
    const res = await db.prepare(
      'DELETE FROM price_alerts WHERE user_id = ? AND listing_id = ?',
    ).bind(user.id, listingId).run();
    return jsonNoStore({ ok: true, deleted: (res.meta?.changes ?? 0) > 0 });
  }
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const bodyGate = countryGate(actor, url, body);
  if (bodyGate) return bodyGate;
  const target = targetMinor(body.target_price, country);
  if (target === null) {
    return err(422, 'invalid_target_price',
      'target_price must be a positive number');
  }
  const listing = await publicListing(db, listingId, country);
  if (!listing) return err(404, 'listing_not_found', 'Listing not found');
  if (listing.seller_id === user.id) {
    return err(400, 'own_listing', 'لا يمكنك إنشاء تنبيه سعر على إعلانك');
  }
  if (await blockBetween(db, String(user.id), String(listing.seller_id), country)) {
    return err(403, 'blocked', 'تنبيه السعر غير متاح مع هذا المستخدم');
  }
  const now = Date.now();
  const alert = {
    id: crypto.randomUUID(), user_id: user.id, listing_id: listingId,
    country_code: country,
    target_price: major(target, listing.currency_code),
    current_price: major(listing.price_minor, listing.currency_code),
    title: listing.title, currency: listing.currency_code,
    currency_code: listing.currency_code,
    created_at: new Date(now).toISOString(),
  };
  const current = typeof listing.price_minor === 'number'
    ? listing.price_minor : null;
  if (current === null || current <= 0) {
    return err(422, 'price_not_available',
      'لا يوجد سعر حالي لهذا الإعلان');
  }
  // S14: a target at/above the current price means "any drop" (the
  // clients' default). Store it as current-1 minor so the next real
  // drop crosses it and notifies once -- never claim success while
  // storing nothing (the old stored:false silent delete).
  const anyDrop = target >= current;
  const effectiveTarget = anyDrop ? current - 1 : target;
  if (effectiveTarget <= 0) {
    return err(422, 'invalid_target_price',
      'target_price must be below the current price');
  }
  alert.target_price = major(effectiveTarget, listing.currency_code);
  const existing: unknown = await db.prepare(
    'SELECT id FROM price_alerts WHERE user_id = ? AND listing_id = ? AND country_code = ?',
  ).bind(user.id, listingId, country).first();
  if (!isRow(existing)) {
    const count: unknown = await db.prepare(
      'SELECT COUNT(*) AS n FROM price_alerts WHERE user_id = ? AND country_code = ?',
    ).bind(user.id, country).first();
    if (isRow(count) && typeof count.n === 'number' && count.n >= ROW_CAP) {
      return err(422, 'row_cap', 'وصلت لحد التنبيهات الأقصى (200)');
    }
  }
  const insertAlert = (rearm: boolean) => db.prepare(
    'INSERT INTO price_alerts (id, user_id, listing_id, country_code, target_price_minor, current_price_minor, title, currency_code, created_at, updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id, listing_id, country_code) DO UPDATE SET ' +
    'target_price_minor = excluded.target_price_minor, current_price_minor = excluded.current_price_minor, ' +
    'title = excluded.title, currency_code = excluded.currency_code, updated_at = excluded.updated_at' +
    (rearm ? ', triggered_at = NULL' : ''),
  ).bind(alert.id, user.id, listingId, country, effectiveTarget, current,
    typeof listing.title === 'string' ? listing.title.slice(0, 200) : '',
    typeof listing.currency_code === 'string' ? listing.currency_code : null,
    now, now).run();
  try { await insertAlert(true); } catch { await insertAlert(false); }
  return jsonNoStore({ ok: true, alert, triggered: false, stored: true,
    any_drop: anyDrop });
}

async function watches(
  request: Request, env: Env, url: URL, listingId: string | null,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const gate = countryGate(actor, url);
  if (gate) return gate;
  const { db, user, country } = actor;
  if (request.method === 'GET') {
    const rawLimit = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 200;
    // Post-737 web audit: offset paging (the collection page asked
    // for limit=24&offset=N but offset was ignored and no total
    // came back, so watches past the first 24 were unreachable).
    // The block exclusion lives in SQL now: filtering after LIMIT
    // made every page short and broke full-page has-more checks.
    const rawOffset = Number(url.searchParams.get('offset') ?? 0);
    const offset = Number.isFinite(rawOffset)
      ? Math.max(0, Math.min(100000, Math.trunc(rawOffset))) : 0;
    const res = await db.prepare(
      'SELECT w.*, l.title AS l_title, l.price_minor AS l_price, ' +
      'l.currency_code AS l_currency, l.seller_id AS l_seller, l.status AS l_status ' +
      'FROM watches w JOIN listings l ON l.id = w.listing_id ' +
      "AND l.country_code = w.country_code AND l.status = 'active' AND l.deleted_at IS NULL " +
      'WHERE w.user_id = ? AND w.country_code = ? AND w.active = 1 ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.country_code = w.country_code ' +
      'AND ((b.blocker_id = w.user_id AND b.blocked_id = l.seller_id) ' +
      'OR (b.blocker_id = l.seller_id AND b.blocked_id = w.user_id))) ' +
      'ORDER BY w.created_at DESC, w.id ASC LIMIT ? OFFSET ?',
    ).bind(user.id, country, limit, offset).all();
    const rows = (res.results ?? []).filter(isRow);
    const out: Row[] = [];
    for (const r of rows) {
      out.push({
        id: r.id, user_id: r.user_id, listing_id: r.listing_id,
        country_code: r.country_code,
        target_price: major(r.target_price_minor, r.l_currency),
        last_price: major(r.last_price_minor, r.l_currency),
        active: r.active === 1, created_at: iso(r.created_at),
        listing: {
          id: r.listing_id, title: r.l_title,
          price: major(r.l_price, r.l_currency), currency: r.l_currency,
          currency_code: r.l_currency, status: r.l_status,
          user_id: r.l_seller, country_code: country, images: [],
        },
      });
    }
    return jsonNoStore(out);
  }
  if (request.method === 'DELETE') {
    if (!listingId) return err(422, 'invalid_listing_id', 'معرّف إعلان غير صالح');
    const res = await db.prepare(
      'DELETE FROM watches WHERE user_id = ? AND listing_id = ?',
    ).bind(user.id, listingId).run();
    return jsonNoStore({
      success: true, deleted: res.meta?.changes ?? 0,
    });
  }
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const bodyGate = countryGate(actor, url, body);
  if (bodyGate) return bodyGate;
  const id = cleanId(body.listing_id);
  if (!id) return err(422, 'invalid_listing_id');
  let target: number | null = null;
  if (body.target_price !== undefined && body.target_price !== null) {
    target = targetMinor(body.target_price, country);
    if (target === null) return err(422, 'invalid_target_price');
  }
  const listing = await publicListing(db, id, country);
  if (!listing) {
    return err(404, 'listing_not_found', 'الإعلان غير موجود في الدولة المختارة');
  }
  if (listing.seller_id === user.id) {
    return err(400, 'own_listing', 'لا يمكنك متابعة إعلانك');
  }
  if (await blockBetween(db, String(user.id), String(listing.seller_id), country)) {
    return err(403, 'blocked', 'المتابعة غير متاحة مع هذا المستخدم');
  }
  const existing: unknown = await db.prepare(
    'SELECT id, created_at FROM watches WHERE user_id = ? AND listing_id = ? AND country_code = ?',
  ).bind(user.id, id, country).first();
  if (!isRow(existing)) {
    // Count only live watches -- the same join the list above uses.
    // Watches on sold/paused/deleted listings (or inactive rows) are
    // invisible in both clients and cannot be removed there, so
    // counting them filled the cap forever with an empty watchlist.
    const count: unknown = await db.prepare(
      'SELECT COUNT(*) AS n FROM watches w JOIN listings l ' +
      'ON l.id = w.listing_id AND l.country_code = w.country_code ' +
      "AND l.status = 'active' AND l.deleted_at IS NULL " +
      'WHERE w.user_id = ? AND w.country_code = ? AND w.active = 1 ' +
      'AND NOT EXISTS (SELECT 1 FROM blocks b ' +
      'WHERE b.country_code = w.country_code ' +
      'AND ((b.blocker_id = w.user_id AND b.blocked_id = l.seller_id) ' +
      'OR (b.blocker_id = l.seller_id AND b.blocked_id = w.user_id)))',
    ).bind(user.id, country).first();
    if (isRow(count) && typeof count.n === 'number' && count.n >= ROW_CAP) {
      return err(422, 'row_cap', 'وصلت لحد المتابعة الأقصى (200)');
    }
  }
  const now = Date.now();
  const watchId = isRow(existing) && typeof existing.id === 'string'
    ? existing.id : crypto.randomUUID();
  const insertWatch = (rearm: boolean) => db.prepare(
    'INSERT INTO watches (id, user_id, listing_id, country_code, target_price_minor, last_price_minor, active, created_at, updated_at) ' +
    'VALUES (?,?,?,?,?,?,1,?,?) ON CONFLICT(user_id, listing_id, country_code) DO UPDATE SET ' +
    'target_price_minor = excluded.target_price_minor, last_price_minor = excluded.last_price_minor, ' +
    'active = 1, updated_at = excluded.updated_at' +
    (rearm ? ', triggered_at = NULL' : ''),
  ).bind(watchId, user.id, id, country, target,
    typeof listing.price_minor === 'number' ? listing.price_minor : null,
    isRow(existing) && typeof existing.created_at === 'number'
      ? existing.created_at : now, now).run();
  try { await insertWatch(true); } catch { await insertWatch(false); }
  const saved: unknown = await db.prepare(
    'SELECT * FROM watches WHERE user_id = ? AND listing_id = ? AND country_code = ?',
  ).bind(user.id, id, country).first();
  const r = isRow(saved) ? saved : {};
  return jsonNoStore({
    success: true,
    watch: {
      id: r.id ?? watchId, user_id: user.id, listing_id: id,
      country_code: country,
      target_price: major(r.target_price_minor, listing.currency_code),
      last_price: major(r.last_price_minor, listing.currency_code), active: true,
      created_at: iso(r.created_at),
    },
  });
}

// --- Licence declaration + verification block --------------------------------
const LICENCE_TYPES = ['commercial', 'real_estate', 'dealer', 'other'];

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function licenceRow(
  db: D1Database, userId: string,
): Promise<Row | null> {
  const row: unknown = await db.prepare(
    'SELECT * FROM licence_declarations WHERE user_id = ?',
  ).bind(userId).first();
  return isRow(row) ? row : null;
}

/** backend/trust_sweep.verification_levels + trust_lifecycle block. */
export async function verificationBlock(actor: Actor): Promise<Row> {
  const { db, user, country } = actor;
  const now = Date.now();
  const declared = await licenceRow(db, String(user.id));
  const identity: unknown = await db.prepare(
    "SELECT status, verified_at, expires_at, evidence_ref, reviewer_id, " +
    "second_reviewer_id FROM trust_identity_verifications " +
    "WHERE user_id = ? AND country_code = ? AND kind = 'identity'",
  ).bind(user.id, country).first();
  const licenceGrant: unknown = await db.prepare(
    "SELECT status, verified_at, expires_at, evidence_ref, reviewer_id, " +
    "second_reviewer_id FROM trust_identity_verifications " +
    "WHERE user_id = ? AND country_code = ? AND kind = 'licence'",
  ).bind(user.id, country).first().catch(() => null);
  const licenceGrantRow = isRow(licenceGrant) ? licenceGrant : null;
  const idRow = isRow(identity) ? identity : null;
  const idExpires = typeof idRow?.expires_at === 'number'
    ? idRow.expires_at : null;
  const idExpired = idExpires !== null && idExpires <= now;
  const identityOk = false; // legally blocked (S09), grant or not
  const licenceExpires = typeof declared?.verified_at === 'number' &&
      typeof declared?.declared_expires_at === 'number'
    ? declared.declared_expires_at
    : typeof declared?.declared_expires_at === 'number'
      ? declared.declared_expires_at : null;
  const licenceExpired = licenceExpires !== null && licenceExpires <= now;
  const licenceVerified = licenceGrantRow?.status === 'verified' &&
    grantIsValid(licenceGrantRow, now) && !licenceExpired;
  const licenceStatus = licenceVerified ? 'verified'
    : licenceExpired && declared ? 'expired'
    : declared ? 'declared' : 'missing';
  const phoneOk = typeof user.phone_verified_at === 'number' &&
    (user.phone_proof_method === 'telegram_contact' ||
     user.phone_proof_method === 'sms_otp');
  const emailOk = typeof user.email_verified_at === 'number';
  const level = (key: string, status: string, verifiedAt: unknown,
    expiresAt: unknown, basis: unknown, extra: Row = {}): Row => ({
    key, status, verified_at: iso(verifiedAt), expires_at: iso(expiresAt),
    basis: basis ?? null, ...extra,
  });
  const levels = [
    level('phone', phoneOk ? 'verified' : 'missing',
      user.phone_verified_at, null, phoneOk ? user.phone_proof_method : null),
    level('email', emailOk ? 'verified' : 'missing',
      user.email_verified_at, null, emailOk ? 'email_link' : null),
    level('identity', 'legally_blocked',
      null, null, 'official_provider_required'),
    level('licence', licenceStatus, declared?.verified_at, licenceExpires,
      licenceVerified ? 'admin_review' : declared ? 'seller_declared' : null,
      {
        licence_type: declared?.licence_type ?? null,
        number_masked: declared?.number_masked ?? null,
        country_code: declared?.country_code ?? null,
      }),
  ];
  const tier = licenceVerified ? 'licence'
    : identityOk ? 'identity' : phoneOk ? 'contact' : 'none';
  return {
    tier,
    tier_level: tier === 'licence' ? 3 : tier === 'identity' ? 2
      : tier === 'contact' ? 1 : 0,
    levels,
    phone_verified: phoneOk, email_verified: emailOk,
    identity_verified: false, identity_expired: idExpired,
    identity_legally_blocked: true,
    identity_verified_at: null,
    identity_expires_at: null,
    identity_method: null,
    licence_verified: licenceVerified,
    licence_expires_at: iso(licenceGrantRow?.expires_at),
  };
}

async function licenceDeclaration(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const { db, user, country } = actor;
  if (request.method === 'DELETE') {
    await db.prepare(
      'DELETE FROM licence_declarations WHERE user_id = ? AND country_code = ?',
    ).bind(user.id, country).run();
    return jsonNoStore({ user_id: user.id, ...await verificationBlock(actor) });
  }
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const gate = countryGate(actor, url, body);
  if (gate) return gate;
  const type = typeof body.licence_type === 'string'
    ? body.licence_type.trim().toLowerCase() : '';
  if (!LICENCE_TYPES.includes(type)) {
    return err(422, 'invalid_licence_type', 'licence_type: اختر نوع الترخيص');
  }
  const number = typeof body.licence_number === 'string'
    ? body.licence_number.replace(/[\s-]/g, '') : '';
  if (!/^[A-Za-z0-9]{4,40}$/.test(number)) {
    return err(422, 'invalid_licence_number', 'licence_number: رقم ترخيص غير صالح');
  }
  let expires: number | null = null;
  if (body.expires_at !== undefined && body.expires_at !== null &&
      body.expires_at !== '') {
    const parsed = typeof body.expires_at === 'string'
      ? Date.parse(body.expires_at) : NaN;
    if (!Number.isFinite(parsed)) {
      return err(422, 'invalid_expires_at', 'expires_at: تاريخ غير صالح');
    }
    if (parsed <= Date.now()) {
      return err(422, 'licence_expired', 'expires_at: الترخيص منتهٍ بالفعل');
    }
    expires = parsed;
  }
  const now = Date.now();
  const masked = number.length <= 3 ? '***' : `***${number.slice(-3)}`;
  // A new declaration resets any prior verification (legacy rule).
  await db.prepare(
    'INSERT INTO licence_declarations (user_id, country_code, licence_type, number_masked, number_hash, declared_expires_at, declared_at, verified_at, verified_by, review_status, updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,NULL,NULL,NULL,?) ON CONFLICT(user_id) DO UPDATE SET ' +
    'country_code = excluded.country_code, licence_type = excluded.licence_type, ' +
    'number_masked = excluded.number_masked, number_hash = excluded.number_hash, ' +
    'declared_expires_at = excluded.declared_expires_at, declared_at = excluded.declared_at, ' +
    'verified_at = NULL, verified_by = NULL, review_status = NULL, updated_at = excluded.updated_at',
  ).bind(user.id, country, type, masked,
    await sha256Hex(number.toUpperCase()), expires, now, now).run();
  return jsonNoStore({ user_id: user.id, ...await verificationBlock(actor) });
}

// --- Trust (own full criteria) ------------------------------------------------
// S09 single truth: trust-truth.computeTrust, confirmed deals only.
async function myTrust(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const { db, user, country } = actor;
  const one = async (sql: string): Promise<Row> => {
    try {
      const row: unknown = await db.prepare(sql).bind(user.id, country).first();
      return isRow(row) ? row : {};
    } catch { return {}; }
  };
  const deals = await one(
    "SELECT COUNT(*) AS n FROM deal_confirmations WHERE seller_id = ? " +
    "AND country_code = ? AND status = 'confirmed'");
  const active = await one(
    "SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ? AND status = 'active'");
  const rating = await one(
    "SELECT COALESCE(AVG(stars),0) AS avg, COUNT(*) AS n FROM deal_ratings " +
    "WHERE subject_id = ? AND country_code = ? AND status = 'revealed'");
  const reports = await one(
    "SELECT COUNT(*) AS n FROM reports WHERE target_id = ? AND country_code = ? " +
    "AND target_type = 'user' AND status IN ('open','reviewing')");
  const block = await verificationBlock(actor);
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0;
  const ageDays = typeof user.created_at === 'number'
    ? Math.max(0, Math.floor((Date.now() - user.created_at) / 86_400_000)) : 0;
  const result = computeTrust({
    accountAgeDays: ageDays,
    emailVerified: block.email_verified === true,
    phoneProven: block.phone_verified === true,
    phoneVerifiedAt: typeof user.phone_verified_at === 'number'
      ? user.phone_verified_at : null,
    identityVerified: false,
    identityExpiresAt: null,
    licenceVerified: block.licence_verified === true,
    licenceExpiresAt: typeof block.licence_expires_at === 'string'
      ? Date.parse(block.licence_expires_at) : null,
    confirmedDeals: num(deals.n),
    dealRatingAvg: num(rating.n) > 0 ? num(rating.avg) : null,
    dealRatingCount: num(rating.n),
    activeListings: num(active.n),
    vouchesReceived: 0,
    openReports: num(reports.n),
  });
  return jsonNoStore({
    seller_id: user.id, score: result.score, tier: result.tier,
    badge: result.badge, criteria: result.criteria,
    badges: result.badges,
    next_steps: result.criteria
      .filter((c) => c.key !== 'open_reports' && c.points < c.max_points)
      .map((c) => c.key),
    signals: {
      phone_verified: block.phone_verified,
      email_verified: block.email_verified,
      identity_verified: false,
      identity_legally_blocked: true,
      licence_verified: block.licence_verified === true,
      age_days: ageDays,
      confirmed_deals: num(deals.n),
      active_count: num(active.n),
      rating_avg: num(rating.n) > 0
        ? Math.round(num(rating.avg) * 10) / 10 : null,
      rating_count: num(rating.n), open_reports: num(reports.n),
    },
    signals_available: true,
  });
}

// --- Seriousness (explained recorded outcomes) --------------------------------
// backend/trust_sweep weights + saturating score, verbatim. Events are
// derived from the Workers outcome tables in ONE country, last 365d.
export const SERIOUSNESS_WEIGHTS: Record<string, number> = {
  deal_confirmed: 3, viewing_completed: 2, reservation_completed: 2,
  rental_completed: 2, offer_accepted: 1, viewing_no_show: -4,
  reservation_expired_hold: -3, reservation_cancelled_after_accept: -2,
  viewing_cancelled_late: -2, rental_no_show: -4,
};

interface SeriousEvent { key: string; kind: string; at: string | null;
  listing_title: string | null }

async function seriousnessEvents(
  db: D1Database, userId: string, country: string,
): Promise<SeriousEvent[]> {
  const since = Date.now() - 365 * 86_400_000;
  const events: SeriousEvent[] = [];
  const add = (key: string, kind: string, at: unknown, title?: unknown): void => {
    events.push({ key, kind, at: iso(at),
      listing_title: typeof title === 'string' ? title.slice(0, 200) : null });
  };
  const rows = async (sql: string): Promise<Row[]> => {
    try {
      const res = await db.prepare(sql).bind(country, since, userId, userId).all();
      return (res.results ?? []).filter(isRow);
    } catch { return []; } // partial deploy: missing table = no events
  };
  for (const r of await rows(
    "SELECT id, status, confirmed_at, updated_at, listing_title FROM deal_confirmations " +
    "WHERE country_code = ? AND created_at >= ? AND (seller_id = ? OR buyer_id = ?) LIMIT 500")) {
    if (r.status === 'confirmed') {
      add(`deal:${r.id}:confirmed`, 'deal_confirmed',
        r.confirmed_at ?? r.updated_at, r.listing_title);
    }
  }
  for (const r of await rows(
    'SELECT id, status, buyer_id, expires_at, updated_at FROM listing_reservations ' +
    'WHERE country_code = ? AND created_at >= ? AND (buyer_id = ? OR seller_id = ?) LIMIT 500')) {
    if (r.status === 'completed') {
      add(`reservation:${r.id}:completed`, 'reservation_completed', r.updated_at);
    } else if (r.status === 'expired' && r.buyer_id === userId) {
      add(`reservation:${r.id}:expired_hold`, 'reservation_expired_hold',
        r.expires_at ?? r.updated_at);
    } else if (r.status === 'cancelled' && r.buyer_id === userId) {
      add(`reservation:${r.id}:cancelled_after_accept`,
        'reservation_cancelled_after_accept', r.updated_at);
    }
  }
  for (const r of await rows(
    'SELECT id, status, renter_id, start_date, updated_at, listing_title FROM rental_requests ' +
    'WHERE country_code = ? AND created_at >= ? AND (renter_id = ? OR owner_id = ?) LIMIT 500')) {
    if (r.status === 'completed') {
      add(`rental:${r.id}:completed`, 'rental_completed',
        r.updated_at, r.listing_title);
    } else if ((r.status === 'accepted' || r.status === 'handover_pending') &&
        r.renter_id === userId && typeof r.start_date === 'string' &&
        Date.now() > Date.parse(r.start_date) + 86_400_000) {
      add(`rental:${r.id}:no_show`, 'rental_no_show',
        Date.parse(r.start_date), r.listing_title);
    }
  }
  for (const r of await rows(
    "SELECT id, decision_at, updated_at FROM listing_offers " +
    "WHERE country_code = ? AND created_at >= ? AND status = 'accepted' " +
    'AND (buyer_id = ? OR seller_id = ?) LIMIT 500')) {
    add(`offer:${r.id}:accepted`, 'offer_accepted',
      r.decision_at ?? r.updated_at);
  }
  events.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  return events;
}

function seriousnessScore(events: SeriousEvent[], excluded: string[]): Row {
  const excludedSet = new Set(excluded);
  const counted = events.filter((e) =>
    e.kind in SERIOUSNESS_WEIGHTS && !excludedSet.has(e.key));
  const breakdown = new Map<string, Row>();
  for (const e of counted) {
    const row = breakdown.get(e.kind) ?? {
      kind: e.kind, count: 0,
      weight_each: SERIOUSNESS_WEIGHTS[e.kind], points: 0,
    };
    row.count = Number(row.count) + 1;
    row.points = Number(row.points) + (SERIOUSNESS_WEIGHTS[e.kind] ?? 0);
    breakdown.set(e.kind, row);
  }
  const positives = counted.filter(
    (e) => (SERIOUSNESS_WEIGHTS[e.kind] ?? 0) > 0).length;
  const base: Row = {
    events_counted: counted.length, positive_events: positives,
    negative_events: counted.length - positives,
    breakdown: [...breakdown.values()].sort((a, b) =>
      String(a.kind).localeCompare(String(b.kind))),
    window_days: 365, min_events: 3, basis: 'recorded_outcomes_only',
  };
  if (counted.length < 3) {
    return { ...base, available: false, score: null, level: null,
      reason: 'insufficient_outcomes' };
  }
  const points = counted.reduce(
    (sum, e) => sum + (SERIOUSNESS_WEIGHTS[e.kind] ?? 0), 0);
  const score = Math.max(0, Math.min(100,
    Math.round(50 + 50 * Math.tanh(points / 8))));
  return { ...base, available: true, score,
    level: score >= 75 ? 'high' : score >= 55 ? 'good'
      : score >= 40 ? 'mixed' : 'low',
    points, reason: null };
}

export async function seriousnessFor(
  db: D1Database, userId: string, country: string,
): Promise<{ summary: Row; events: SeriousEvent[]; appeals: Row[] }> {
  const events = await seriousnessEvents(db, userId, country);
  let appeals: Row[] = [];
  try {
    const res = await db.prepare(
      'SELECT * FROM seriousness_appeals WHERE user_id = ? AND country_code = ? ' +
      'ORDER BY created_at DESC LIMIT 100',
    ).bind(userId, country).all();
    appeals = (res.results ?? []).filter(isRow);
  } catch { appeals = []; }
  const excluded = appeals
    .filter((a) => a.status === 'accepted')
    .map((a) => String(a.event_key));
  return { summary: seriousnessScore(events, excluded), events, appeals };
}

async function mySeriousness(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const gate = countryGate(actor, url);
  if (gate) return gate;
  const { summary, events, appeals } = await seriousnessFor(
    actor.db, String(actor.user.id), actor.country);
  const byKey = new Map(appeals.map((a) => [String(a.event_key), a]));
  return jsonNoStore({
    country_code: actor.country, ...summary,
    events: events.map((e) => ({
      ...e, weight: SERIOUSNESS_WEIGHTS[e.kind],
      excluded_by_appeal: byKey.get(e.key)?.status === 'accepted',
      appeal_status: byKey.get(e.key)?.status ?? null,
    })),
    appeals: appeals.map((a) => ({
      id: a.id, event_key: a.event_key, status: a.status,
      reason: a.reason, decision_note: a.decision_note ?? null,
      created_at: iso(a.created_at), decided_at: iso(a.decided_at),
    })),
  });
}

async function appealSeriousness(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const gate = countryGate(actor, url, body);
  if (gate) return gate;
  const eventKey = str(body.event_key, 160);
  const reasonRaw = str(body.reason, 1000)?.trim() ?? '';
  if (!eventKey || eventKey.length < 3) return err(422, 'invalid_event_key');
  if (reasonRaw.length < 10) return err(422, 'invalid_reason');
  const { events } = await seriousnessFor(
    actor.db, String(actor.user.id), actor.country);
  if (!events.some((e) => e.key === eventKey)) {
    return err(404, 'event_not_found', 'الحدث غير موجود في سجلك');
  }
  // Contact details never ride an appeal reason (legacy masking rule).
  const reason = reasonRaw
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '***')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '***').slice(0, 1000);
  const now = Date.now();
  const id = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO seriousness_appeals (id, user_id, country_code, event_key, reason, status, created_at, updated_at) ' +
      "VALUES (?,?,?,?,?,'pending',?,?)",
    ).bind(id, actor.user.id, actor.country, eventKey, reason, now, now).run();
  } catch {
    return err(409, 'appeal_already_open', 'لديك اعتراض مفتوح على هذا الحدث بالفعل');
  }
  return jsonNoStore({ id, event_key: eventKey, status: 'pending',
    created_at: new Date(now).toISOString() });
}

async function sellerSeriousness(
  request: Request, env: Env, url: URL, sellerId: string,
): Promise<Response> {
  const db = env.DB;
  if (!db) return err(503, 'db_not_configured');
  const seller: unknown = await db.prepare(
    "SELECT id, country_code, status FROM users WHERE id = ? " +
    "AND status = 'active' AND deleted_at IS NULL",
  ).bind(sellerId).first();
  if (!isRow(seller) || typeof seller.country_code !== 'string') {
    return err(404, 'seller_not_found', 'Seller not found');
  }
  // A signed-in viewer who is blocked with the seller sees a 404,
  // exactly like a missing seller (legacy _viewer_blocked_ids).
  const auth = await authenticateRequest(request, env);
  if (auth.state === 'valid') {
    const claims = auth.claims as unknown as Row;
    const viewer = cleanId(claims.sub);
    if (viewer && viewer !== sellerId &&
        await blockBetween(db, viewer, sellerId, seller.country_code)) {
      return err(404, 'seller_not_found', 'Seller not found');
    }
  }
  // Every country alias is the same explicit choice (canonical
  // resolveRequestCountry semantics): conflicting aliases are a 400
  // country_conflict and an unsupported explicit country is a 400
  // country_unsupported, never silently ignored (the old code read
  // only country_code, so ?country=EG returned the SA seller's real
  // score and ?country_code=XX echoed XX with a 200).
  const requestedValues: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const v of url.searchParams.getAll(name)) {
      if (v.trim() !== '') requestedValues.push(v.trim().toUpperCase());
    }
  }
  if (new Set(requestedValues).size > 1) {
    return err(400, 'country_conflict');
  }
  const requested = requestedValues[0];
  if (requested && !isSupportedCountry(requested)) {
    return err(400, 'country_unsupported');
  }
  if (requested && requested !== seller.country_code) {
    return jsonNoStore({ seller_id: sellerId, country_code: requested,
      ...seriousnessScore([], []) });
  }
  const sellerDb = dbForCountry(env, seller.country_code) ?? db;
  const { summary } = await seriousnessFor(
    sellerDb, sellerId, seller.country_code);
  return jsonNoStore({ seller_id: sellerId,
    country_code: seller.country_code, ...summary });
}

// --- Risk preview (pre-publish, nothing persisted) ----------------------------
// Explained deterministic signals; a high score routes to human
// review on publish — never a silent rejection or auto-ban.
async function riskPreview(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return err(422, 'invalid_body');
  const gate = countryGate(actor, url, body);
  if (gate) return gate;
  const title = str(body.title, 120) ?? '';
  const description = str(body.description, 4000) ?? '';
  const category = (str(body.category, 80) ?? '').trim().toLowerCase();
  const subcategory = (str(body.subcategory, 80) ?? '').trim().toLowerCase() || null;
  const postType = str(body.post_type, 32);
  let price: number | null = null;
  if (body.price !== undefined && body.price !== null) {
    if (typeof body.price !== 'number' || !Number.isFinite(body.price) ||
        body.price < 0 || body.price > 1_000_000_000_000) {
      return err(422, 'invalid_price');
    }
    price = body.price;
  }
  // RiskPreviewIn law: images is a list of at most 30
  // strings, each at most 2048 chars (server.py 8570-8611).
  if (body.images !== undefined && body.images !== null) {
    if (!Array.isArray(body.images)) {
      return err(422, 'invalid_images');
    }
    if (body.images.length > 30) {
      return err(422, 'too_many_images');
    }
    if (body.images.some((u) => typeof u !== 'string' ||
        u.length > 2048)) {
      return err(422, 'invalid_images');
    }
  }
  const customFields = isRow(body.custom_fields)
    ? body.custom_fields : {};
  if (Object.keys(customFields).length > 200) {
    return err(422, 'invalid_custom_fields');
  }
  const { db, user, country } = actor;
  let categoryId: string | null = null;
  if (category) {
    const cat: unknown = await db.prepare(
      'SELECT id, slug FROM categories WHERE country_code = ? AND (slug = ? OR id = ?) AND is_active = 1',
    ).bind(country, category, category).first();
    if (!isRow(cat)) return err(422, 'invalid_category', '\u0641\u0626\u0629 \u063a\u064a\u0631 \u0635\u0627\u0644\u062d\u0629');
    categoryId = String(cat.id);
    if (subcategory) {
      // Child row when seeded: the signals pipeline then resolves
      // parent slug + subcategory slug from the rows themselves.
      const child: unknown = await db.prepare(
        'SELECT id FROM categories WHERE country_code = ? ' +
        'AND slug = ? AND parent_id = ? AND is_active = 1',
      ).bind(country, subcategory, categoryId).first()
        .catch(() => null);
      if (isRow(child)) categoryId = String(child.id);
    }
  }
  let excludeId: string | null = null;
  let subjectCreatedAt: number | null = null;
  if (body.listing_id !== undefined && body.listing_id !== null) {
    const ownId = cleanId(body.listing_id);
    const own: unknown = ownId ? await db.prepare(
      'SELECT id, created_at FROM listings WHERE id = ? AND seller_id = ? AND country_code = ?',
    ).bind(ownId, user.id, country).first() : null;
    if (!isRow(own)) return err(404, 'listing_not_found', '\u0627\u0644\u0625\u0639\u0644\u0627\u0646 \u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f');
    excludeId = ownId;
    subjectCreatedAt = typeof own.created_at === 'number' &&
      Number.isFinite(own.created_at) ? own.created_at : null;
  }
  const declaration = isRow(body.defects_declaration)
    ? body.defects_declaration : null;
  const attrs: Row = {
    ...customFields,
    ...(subcategory ? { subcategory } : {}),
    ...(postType ? { post_type: postType } : {}),
    ...(declaration ? { defects_declaration: declaration } : {}),
  };
  // Identifier law shared with publish: invalid imei/vin is a
  // 422, records are hashes only, the duplicate signal compares
  // hashes and never leaks the other listing.
  const identifiers = await extractIdentifiersForPublish(body, attrs);
  if (identifiers.error) return identifiers.error;
  // Price percentile within the same country+category (8-sample
  // gate; below it the block and the price signal stay absent).
  let percentile: Row | null = null;
  let percentileJson: string | null = null;
  if (price !== null && categoryId) {
    // Samples, expired rows and non-active sellers never move the
    // percentile (owner law); only a pre-0020 schema may drop the
    // demo clause.
    const percentileSql = (demo: string) =>
      'SELECT l.price_minor FROM listings l ' +
      'JOIN users u ON u.id = l.seller_id ' +
      'AND u.country_code = l.country_code ' +
      'WHERE l.country_code = ? AND l.category_id = ? ' +
      "AND l.status = 'active' AND l.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
      'AND l.price_minor IS NOT NULL ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL" + demo + ' ' +
      'ORDER BY l.price_minor ASC LIMIT 2000';
    let res;
    try {
      res = await db.prepare(percentileSql(' AND l.is_demo = 0'))
        .bind(country, categoryId, Date.now()).all();
    } catch (err) {
      if (!isMissingDemoColumn(err)) throw err;
      res = await db.prepare(percentileSql(''))
        .bind(country, categoryId, Date.now()).all();
    }
    const prices = (res.results ?? []).filter(isRow)
      .map((r) => r.price_minor)
      .filter((p): p is number => typeof p === 'number' &&
        Number.isFinite(p) && p > 0)
      .map((p) => minorToMajor(p, country) ?? 0);
    const block = pricePercentileBlock(
      price, prices, 'country_category',
      new Date().toISOString());
    if (block) {
      percentile = block as unknown as Row;
      percentileJson = JSON.stringify(block);
    }
  }
  // Same observed-signal pipeline as publish + computeRisk
  // (trust_core exact). Draft image URLs on the configured
  // platform media base resolve to hashed media rows and
  // the photo signals observe (watch-2227; backend
  // fingerprints draft URLs, server.py 8614-8691); empty
  // images observe all-false like backend. External or
  // unresolvable URLs stay unobserved and the score stays
  // null -- never a fabricated clean preview. With
  // listing_id and no draft images the attached hashed
  // media is observed, exactly like the edit that follows.
  const signalsJson = await riskSignalsJsonForPublish(db, {
    country, sellerId: String(user.id), excludeId,
    title, description,
    priceMinor: majorToMinor(price, country),
    percentileJson, categoryId, attrs: identifiers.attrs,
    draftImages: body.images ?? [],
    draftMediaBase: publicBaseUrl(
      env as unknown as Record<string, unknown>),
  });
  const duplicateSignal = await duplicateIdentifierSignalForPublish(
    db, identifiers.records, {
      country, sellerId: String(user.id), excludeId,
      subjectCreatedAt,
    });
  let signals: Row = {};
  try {
    const parsed: unknown = JSON.parse(signalsJson);
    if (isRow(parsed)) signals = parsed;
  } catch { /* unobserved: score stays null */ }
  const risk = computeRisk({
    ...signals,
    duplicate_identifier_other_seller:
      duplicateSignal === 1 ? true
        : duplicateSignal === 0 ? false : null,
  });
  // S08-A: deterministic content flags route to human review
  // exactly like risk_high at publish (riskHoldDecision), so
  // the preview must include them -- a banned-word / link /
  // bank / offsite text previewing routes_to_review=false (or
  // null beside a clean score) is a false-clean preview. Same
  // producer + country banned words as publish. Scan failure
  // reads checked=false with no fabricated flags.
  const content = await scanListingContent(db, {
    country, title, description,
  }).catch(() => ({ flags: [] as string[], checked: false }));
  const routesToReview = content.flags.length > 0
    ? true
    : risk ? risk.routes_to_review : null;
  return jsonNoStore({
    score: risk ? risk.score : null,
    level: risk ? risk.level : null,
    reasons: risk ? risk.reasons : [],
    routes_to_review: routesToReview,
    content_flags: content.flags,
    content_checked: content.checked,
    // Backend preview summary carries same_seller_photo_
    // reuse; workers includes it only when the photo gate
    // observed it (attached media, resolved draft URLs, or
    // an explicitly empty draft; otherwise key omitted,
    // never a fabricated false).
    ...(typeof signals.same_seller_photo_reuse === 'boolean'
      ? { same_seller_photo_reuse:
          signals.same_seller_photo_reuse }
      : {}),
    price_percentile: percentile,
    disclosure: {
      required: disclosureRequired(category, subcategory, postType),
      answered: declaration !== null,
      status: typeof declaration?.status === 'string'
        ? declaration.status : null,
    },
    country_code: country, category: category || null, subcategory,
  });
}

// --- Locations admin -----------------------------------------------------------
const LEVEL_ORDER: Record<string, number> =
  { adm1: 1, adm2: 2, adm3: 3, city: 4 };
const COUNTRY_KIND: Record<string, string> = {
  adm1: 'region', adm2: 'city', adm3: 'district', city: 'city',
};

async function requireAdmin(
  request: Request, env: Env,
): Promise<ActorResult> {
  const actor = await requireActor(request, env, 'admin');
  if (!isActor(actor)) return actor;
  if (actor.adminMfaBlocked) {
    return { error: err(403, 'admin_mfa_required', 'admin_mfa_required') };
  }
  if (actor.user.role !== 'admin') {
    return { error: err(403, 'admin_required', 'admin_required') };
  }
  return actor;
}

function publicNode(r: Row): Row {
  const parse = (v: unknown): unknown[] => {
    try {
      const parsed: unknown = JSON.parse(typeof v === 'string' ? v : '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  };
  return {
    id: r.id, country: r.country_code, level: r.level,
    kind: typeof r.kind === 'string' ? r.kind
      : COUNTRY_KIND[String(r.level)] ?? null,
    parent_id: r.parent_id ?? null,
    name: typeof r.name_ar === 'string' ? r.name_ar : '',
    name_ar: r.name_ar ?? null, name_en: r.name_en ?? null,
    name_short_ar: typeof r.name_short_ar === 'string' ? r.name_short_ar : r.name_ar ?? null,
    aliases: parse(r.aliases_json).filter((a) => typeof a === 'string'),
    lat: typeof r.lat === 'number' ? r.lat : null,
    lng: typeof r.lng === 'number' ? r.lng : null,
    population: typeof r.population === 'number' ? r.population : 0,
    active: r.is_active !== 0,
    needs_parent: r.needs_parent === 1,
    path_ids: parse(r.path_ids_json).filter((a) => typeof a === 'string'),
  };
}

async function auditAdmin(
  db: D1Database, actor: Actor, action: string, target: string, meta: Row,
  targetCountry?: string,
): Promise<void> {
  try {
    await db.prepare(
      'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, created_at) ' +
      "VALUES (?,?,?,'admin',?,'location',?,?,?)",
    // Audit row belongs to the TARGET node's country, not the
    // actor's home: a cross-country edit must appear in that
    // country's log and never in the actor's home log.
    ).bind(crypto.randomUUID(),
      targetCountry && isSupportedCountry(targetCountry)
        ? targetCountry : actor.country,
      actor.user.id, action,
      target, JSON.stringify(meta).slice(0, 4000), Date.now()).run();
  } catch { /* audit is best-effort; the write already landed */ }
}

async function locationsAdmin(
  request: Request, env: Env, url: URL, sub: string, locId: string | null,
): Promise<Response> {
  const actor = await requireAdmin(request, env);
  if (!isActor(actor)) return actor.error;
  const method = request.method;
  const dbFor = (cc: string): D1Database =>
    dbForCountry(env, cc) ?? actor.db;

  if (sub === 'overview') {
    const out: Row = {};
    for (const cc of COUNTRIES) {
      const res = await dbFor(cc).prepare(
        'SELECT level, is_active, needs_parent, COUNT(*) AS n FROM locations ' +
        'WHERE country_code = ? GROUP BY level, is_active, needs_parent',
      ).bind(cc).all();
      const levels: Record<string, number> = {};
      let inactive = 0; let needsParent = 0; let total = 0;
      for (const r of (res.results ?? []).filter(isRow)) {
        const n = typeof r.n === 'number' ? r.n : 0;
        levels[String(r.level)] = (levels[String(r.level)] ?? 0) + n;
        if (r.is_active === 0) inactive += n;
        if (r.needs_parent === 1) needsParent += n;
        total += n;
      }
      out[cc] = { total, levels, inactive, needs_parent: needsParent };
    }
    return jsonNoStore(out);
  }
  if (sub !== 'nodes' && sub !== 'node') return err(404, 'not_found');

  if (method === 'GET' && sub === 'nodes') {
    const cc = (url.searchParams.get('country') ?? actor.country)
      .trim().toUpperCase();
    if (!isSupportedCountry(cc)) {
      return err(422, 'unsupported_country', 'unsupported country');
    }
    const qRaw = url.searchParams.get('q')?.trim() ?? '';
    // Bounded search text: an unbounded q makes the LIKE scan (and the
    // bind) arbitrarily large for a 120-char name column.
    if (qRaw.length > 120) return err(422, 'q_too_long', 'q_too_long');
    const q = qRaw;
    const level = url.searchParams.get('level')?.trim() ?? '';
    const parentId = url.searchParams.get('parent_id')?.trim() ?? '';
    const needsParent = url.searchParams.get('needs_parent') === 'true';
    const includeInactive =
      url.searchParams.get('include_inactive') !== 'false';
    const rawLimit = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(2000, Math.trunc(rawLimit))) : 200;
    const where = ['country_code = ?'];
    const binds: unknown[] = [cc];
    if (parentId) { where.push('parent_id = ?'); binds.push(parentId); }
    else if (!q && !level && !needsParent) where.push('parent_id IS NULL');
    if (level) {
      const levels = level.split(',').map((s) => s.trim()).filter(Boolean);
      // Only real levels, bounded count: garbage levels previously
      // minted an unbounded IN (...) bind list that matched nothing.
      if (levels.length > 4 || levels.some((l) => !(l in LEVEL_ORDER))) {
        return err(422, 'invalid_level', 'invalid_level');
      }
      where.push(`level IN (${levels.map(() => '?').join(',')})`);
      binds.push(...levels);
    }
    if (needsParent) where.push('needs_parent = 1');
    if (!includeInactive) where.push('is_active = 1');
    if (q) {
      // Escape LIKE wildcards: q='%'/'_' must search literally, not
      // match every node (and defeat the name scan's selectivity).
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        "(name_ar LIKE ? ESCAPE '\\' OR name_en LIKE ? ESCAPE '\\' " +
        "OR slug LIKE ? ESCAPE '\\')");
      binds.push(like, like, like);
    }
    const db = dbFor(cc);
    const totalRow: unknown = await db.prepare(
      `SELECT COUNT(*) AS n FROM locations WHERE ${where.join(' AND ')}`,
    ).bind(...binds).first();
    const res = await db.prepare(
      `SELECT * FROM locations WHERE ${where.join(' AND ')} ` +
      'ORDER BY level ASC, sort_order ASC, name_ar ASC LIMIT ?',
    ).bind(...binds, limit).all();
    const rows = (res.results ?? []).filter(isRow);
    // Children counts in ONE grouped query (was N+1: limit=2000 meant
    // 2,001 sequential D1 queries for one admin page load).
    const childCounts = new Map<string, number>();
    const ids = rows.map((r) => r.id)
      .filter((v): v is string => typeof v === 'string' && v.length > 0);
    // Chunk 90: cc binds too (100 ids + cc = 101 > D1's 100 cap,
    // which broke admin locations past 99 rows).
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      const marks = chunk.map(() => '?').join(',');
      const counted: unknown = await db.prepare(
        'SELECT parent_id, COUNT(*) AS n FROM locations ' +
        `WHERE country_code = ? AND parent_id IN (${marks}) ` +
        'GROUP BY parent_id',
      ).bind(cc, ...chunk).all();
      const countedRows = isRow(counted) && Array.isArray(counted.results)
        ? counted.results.filter(isRow) : [];
      for (const c of countedRows) {
        if (typeof c.parent_id === 'string' && typeof c.n === 'number') {
          childCounts.set(c.parent_id, c.n);
        }
      }
    }
    const items: Row[] = [];
    for (const r of rows) {
      const item = publicNode(r);
      item.children_count = typeof r.id === 'string'
        ? childCounts.get(r.id) ?? 0 : 0;
      item.path_names_ar = [item.name_ar];
      item.path_names_en = [item.name_en ?? item.name_ar];
      items.push(item);
    }
    return jsonNoStore({
      country: cc,
      total: isRow(totalRow) && typeof totalRow.n === 'number' ? totalRow.n : 0,
      items,
    });
  }

  const parseNodeBody = (body: Row, partial: boolean): Row | Response => {
    const out: Row = {};
    const textField = (key: string, max: number, required: boolean): boolean => {
      if (body[key] === undefined) return !required;
      if (body[key] === null) {
        if (key === 'parent_id' && partial) { out[key] = null; return true; }
        return false;
      }
      const value = str(body[key], max)?.trim() ?? '';
      if (required && !value) return false;
      out[key] = value || null;
      return true;
    };
    if (!partial) {
      const cc = typeof body.country === 'string'
        ? body.country.trim().toUpperCase() : '';
      if (!isSupportedCountry(cc)) return err(422, 'unsupported_country', 'unsupported country');
      out.country = cc;
      const level = typeof body.level === 'string' ? body.level : '';
      if (!(level in LEVEL_ORDER)) return err(422, 'invalid_level');
      out.level = level;
      if (!textField('name_ar', 120, true)) return err(422, 'invalid_name_ar');
    } else if (body.name_ar !== undefined && !textField('name_ar', 120, true)) {
      return err(422, 'invalid_name_ar');
    }
    if (body.name_en !== undefined && !textField('name_en', 120, partial)) {
      return err(422, 'invalid_name_en');
    }
    if (body.parent_id !== undefined &&
        !textField('parent_id', 120, false)) {
      return err(422, 'invalid_parent_id', 'parent_id must not be empty');
    }
    if (body.aliases !== undefined) {
      if (!Array.isArray(body.aliases) || body.aliases.length > 20 ||
          body.aliases.some((a) => typeof a !== 'string' || a.length > 120)) {
        return err(422, 'invalid_aliases');
      }
      out.aliases = [...new Set(
        (body.aliases as string[]).map((a) => a.trim()).filter(Boolean))];
    }
    for (const [key, lo, hi] of [['lat', -90, 90], ['lng', -180, 180]] as const) {
      if (body[key] === undefined) continue;
      if (body[key] === null && !partial) { out[key] = null; continue; }
      if (typeof body[key] !== 'number' || !Number.isFinite(body[key]) ||
          (body[key] as number) < lo || (body[key] as number) > hi) {
        return err(422, `invalid_${key}`);
      }
      out[key] = body[key];
    }
    for (const key of ['population', 'sort'] as const) {
      if (body[key] === undefined) continue;
      if (body[key] === null && !partial) { out[key] = null; continue; }
      if (typeof body[key] !== 'number' || !Number.isInteger(body[key]) ||
          (body[key] as number) < 0 || (body[key] as number) > 100_000_000) {
        return err(422, `invalid_${key}`);
      }
      out[key] = body[key];
    }
    if (partial && body.active !== undefined) {
      if (typeof body.active !== 'boolean') return err(422, 'invalid_active');
      out.active = body.active;
    }
    return out;
  };

  const checkParent = async (
    db: D1Database, cc: string, level: string, parentId: string,
  ): Promise<Row | Response> => {
    const parent: unknown = await db.prepare(
      'SELECT * FROM locations WHERE id = ? AND country_code = ?',
    ).bind(parentId, cc).first();
    if (!isRow(parent)) return err(422, 'parent_not_found', 'parent not found in country');
    if ((LEVEL_ORDER[String(parent.level)] ?? 9) !==
        (LEVEL_ORDER[level] ?? 9) - 1) {
      return err(422, 'invalid_parent_level',
        `parent of a ${level} node must be one level above`);
    }
    if (typeof parent.merged_into_id === 'string' && parent.merged_into_id) {
      return err(422, 'parent_merged', 'parent is a merged duplicate');
    }
    if (parent.is_active === 0) return err(422, 'parent_inactive', 'parent is inactive');
    return parent;
  };

  if (method === 'POST' && sub === 'nodes') {
    const body = await readBody(request);
    if (!body) return err(422, 'invalid_body');
    const parsed = parseNodeBody(body, false);
    if (parsed instanceof Response) return parsed;
    const cc = String(parsed.country);
    const level = String(parsed.level);
    const db = dbFor(cc);
    let parent: Row | null = null;
    if (typeof parsed.parent_id === 'string' && parsed.parent_id) {
      const checked = await checkParent(db, cc, level, parsed.parent_id);
      if (checked instanceof Response) return checked;
      parent = checked;
    }
    const nameEn = typeof parsed.name_en === 'string' && parsed.name_en
      ? parsed.name_en : String(parsed.name_ar);
    const slugBase = (nameEn.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'node').slice(0, 80);
    const now = Date.now();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const slug = attempt === 0
        ? `${cc.toLowerCase()}-${slugBase}` : `${cc.toLowerCase()}-${slugBase}-${attempt + 1}`;
      const pathIds = parent
        ? [...(publicNode(parent).path_ids as string[]), slug] : [slug];
      try {
        await db.prepare(
          'INSERT INTO locations (id, country_code, parent_id, level, slug, name_ar, name_en, lat, lng, sort_order, is_active, aliases_json, population, kind, needs_parent, admin_edited, path_ids_json, created_at, updated_at) ' +
          'VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,1,?,?,?)',
        ).bind(slug, cc, parent ? parent.id : null, level, slug,
          parsed.name_ar, nameEn,
          typeof parsed.lat === 'number' ? parsed.lat : null,
          typeof parsed.lng === 'number' ? parsed.lng : null,
          typeof parsed.sort === 'number' ? parsed.sort : 1_000_000_000,
          JSON.stringify(parsed.aliases ?? []),
          typeof parsed.population === 'number' ? parsed.population : null,
          COUNTRY_KIND[level] ?? null,
          !parent && level !== 'adm1' ? 1 : 0,
          JSON.stringify(pathIds), now, now).run();
        const created: unknown = await db.prepare(
          'SELECT * FROM locations WHERE id = ?',
        ).bind(slug).first();
        await auditAdmin(db, actor, 'location_create', slug,
          { country: cc, level }, cc);
        return jsonNoStore(publicNode(isRow(created) ? created : {}));
      } catch { /* slug owned: take the next suffix, never overwrite */ }
    }
    return err(409, 'slug_conflict', 'could not allocate a unique location id');
  }

  if (sub === 'node' && locId && (method === 'PATCH' || method === 'DELETE')) {
    // The node itself names its country; search the account DB first,
    // then the other country DBs (admin surface, still row-scoped).
    let found: Row | null = null;
    let db = actor.db;
    for (const cc of [actor.country, ...COUNTRIES.filter((c) => c !== actor.country)]) {
      const candidate = dbFor(cc);
      const row: unknown = await candidate.prepare(
        'SELECT * FROM locations WHERE id = ? AND country_code = ?',
      ).bind(locId, cc).first();
      if (isRow(row)) { found = row; db = candidate; break; }
    }
    if (!found) return err(404, 'location_not_found', 'location not found');
    const cc = String(found.country_code);
    const activeChildren = async (): Promise<boolean> => {
      const row: unknown = await db.prepare(
        'SELECT COUNT(*) AS n FROM locations WHERE parent_id = ? AND country_code = ? AND is_active = 1',
      ).bind(locId, cc).first();
      return isRow(row) && typeof row.n === 'number' && row.n > 0;
    };
    if (method === 'DELETE') {
      if (found.is_active === 0) {
        return err(409, 'already_inactive', 'location already inactive');
      }
      if (await activeChildren()) {
        return err(422, 'has_active_children',
          'cannot deactivate a node with active children');
      }
      const res = await db.prepare(
        'UPDATE locations SET is_active = 0, admin_edited = 1, updated_at = ? ' +
        'WHERE id = ? AND country_code = ? AND is_active = 1',
      ).bind(Date.now(), locId, cc).run();
      if ((res.meta?.changes ?? 0) !== 1) {
        return err(409, 'already_inactive', 'location already inactive');
      }
      await auditAdmin(db, actor, 'location_deactivate', locId,
        { country: cc }, cc);
      return jsonNoStore({ ok: true, id: locId, active: false });
    }
    const body = await readBody(request);
    if (!body) return err(422, 'invalid_body');
    const parsed = parseNodeBody(body, true);
    if (parsed instanceof Response) return parsed;
    if (parsed.active === true && typeof found.merged_into_id === 'string' &&
        found.merged_into_id) {
      return err(422, 'merged_duplicate', 'cannot reactivate a merged duplicate');
    }
    if (parsed.active === false && found.is_active !== 0 &&
        await activeChildren()) {
      return err(422, 'has_active_children',
        'cannot deactivate a node with active children');
    }
    const sets: string[] = ['admin_edited = 1', 'updated_at = ?'];
    const binds: unknown[] = [Date.now()];
    const column: Record<string, string> = {
      name_ar: 'name_ar', name_en: 'name_en', lat: 'lat', lng: 'lng',
      population: 'population', sort: 'sort_order',
    };
    for (const [key, col] of Object.entries(column)) {
      if (parsed[key] !== undefined) { sets.push(`${col} = ?`); binds.push(parsed[key]); }
    }
    if (parsed.aliases !== undefined) {
      sets.push('aliases_json = ?'); binds.push(JSON.stringify(parsed.aliases));
    }
    if (parsed.active !== undefined) {
      sets.push('is_active = ?'); binds.push(parsed.active ? 1 : 0);
    }
    if (parsed.parent_id !== undefined) {
      if (parsed.parent_id === locId) return err(422, 'invalid_parent_id');
      let pathIds: string[] = [locId];
      if (typeof parsed.parent_id === 'string' && parsed.parent_id) {
        const checked = await checkParent(
          db, cc, String(found.level), parsed.parent_id);
        if (checked instanceof Response) return checked;
        const parentPath = publicNode(checked).path_ids as string[];
        if (parentPath.includes(locId)) {
          return err(422, 'descendant_parent',
            'cannot move node under its descendant');
        }
        pathIds = [...parentPath, locId];
      }
      sets.push('parent_id = ?', 'path_ids_json = ?', 'needs_parent = ?',
        'former_parent_id = ?');
      binds.push(parsed.parent_id, JSON.stringify(pathIds),
        parsed.parent_id === null && found.level !== 'adm1' ? 1 : 0,
        found.parent_id ?? null);
    }
    binds.push(locId, cc);
    await db.prepare(
      `UPDATE locations SET ${sets.join(', ')} WHERE id = ? AND country_code = ?`,
    ).bind(...binds).run();
    const fresh: unknown = await db.prepare(
      'SELECT * FROM locations WHERE id = ? AND country_code = ?',
    ).bind(locId, cc).first();
    await auditAdmin(db, actor, 'location_update', locId,
      { country: cc, fields: Object.keys(parsed) }, cc);
    return jsonNoStore(publicNode(isRow(fresh) ? fresh : found));
  }
  return err(404, 'not_found');
}

// --- Dispatcher ------------------------------------------------------------------
export async function handleGapRoute(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  try {
    if (path === '/api/users/me') {
      if (!['GET', 'PUT', 'PATCH'].includes(method)) {
        return methodNotAllowed(['GET', 'PUT', 'PATCH']);
      }
      return await updateMe(request, env);
    }
    if (path === '/api/users/me/notifications/settings') {
      if (!['GET', 'PUT'].includes(method)) return methodNotAllowed(['GET', 'PUT']);
      return await notifSettings(request, env);
    }
    if (path === '/api/users/me/licence-declaration') {
      if (!['POST', 'DELETE'].includes(method)) {
        return methodNotAllowed(['POST', 'DELETE']);
      }
      return await licenceDeclaration(request, env, url);
    }
    if (path === '/api/users/me/trust') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await myTrust(request, env);
    }
    if (path === '/api/users/me/verification') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const actor = await requireActor(request, env, 'personal');
      if (!isActor(actor)) return actor.error;
      return jsonNoStore({ user_id: actor.user.id,
        ...await verificationBlock(actor) });
    }
    if (path === '/api/users/me/seriousness') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await mySeriousness(request, env, url);
    }
    if (path === '/api/users/me/seriousness/appeals') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await appealSeriousness(request, env, url);
    }
    const sellerMatch = path.match(/^\/api\/sellers\/([^/]+)\/seriousness$/);
    if (sellerMatch) {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const sellerId = safeDecodeId(sellerMatch[1] ?? '');
      if (!sellerId) return err(404, 'seller_not_found', 'Seller not found');
      return await sellerSeriousness(request, env, url, sellerId);
    }
    if (path === '/api/listings/risk-preview') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      return await riskPreview(request, env, url);
    }
    if (path === '/api/price-alerts') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return await priceAlerts(request, env, url, null);
    }
    const alertMatch = path.match(/^\/api\/price-alerts\/([^/]+)$/);
    if (alertMatch) {
      if (!['POST', 'DELETE'].includes(method)) {
        return methodNotAllowed(['POST', 'DELETE']);
      }
      const id = safeDecodeId(alertMatch[1] ?? '');
      if (!id) return err(404, 'listing_not_found', 'Listing not found');
      return await priceAlerts(request, env, url, id);
    }
    if (path === '/api/watches') {
      if (!['GET', 'POST'].includes(method)) return methodNotAllowed(['GET', 'POST']);
      return await watches(request, env, url, null);
    }
    const watchMatch = path.match(/^\/api\/watches\/([^/]+)$/);
    if (watchMatch) {
      if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
      const id = safeDecodeId(watchMatch[1] ?? '');
      if (!id) return err(422, 'invalid_listing_id', 'معرّف إعلان غير صالح');
      return await watches(request, env, url, id);
    }
    const adminMatch = path.match(
      /^\/api\/locations\/admin\/(overview|nodes)(?:\/([^/]+))?$/);
    if (adminMatch) {
      const sub = adminMatch[1] ?? '';
      const locId = adminMatch[2]
        ? safeDecodeId(adminMatch[2]) : null;
      // A present-but-malformed node id is a 404, never the list route.
      if (adminMatch[2] && !locId) {
        return err(404, 'location_not_found', 'Location not found');
      }
      if (sub === 'overview' && method !== 'GET') return methodNotAllowed(['GET']);
      if (sub === 'nodes' && !locId && !['GET', 'POST'].includes(method)) {
        return methodNotAllowed(['GET', 'POST']);
      }
      if (sub === 'nodes' && locId && !['PATCH', 'DELETE'].includes(method)) {
        return methodNotAllowed(['PATCH', 'DELETE']);
      }
      return await locationsAdmin(
        request, env, url, locId ? 'node' : sub, locId);
    }
    return null;
  } catch {
    return err(500, 'internal_error');
  }
}
