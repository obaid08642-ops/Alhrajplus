// S32b giveaway create gate (U-083), shared by the two Workers
// listing-create paths (direct POST /api/listings in listings-routes
// and draft-publish in groupa-routes) so the free/giveaway rules
// cannot drift between them: giver no-resale pledge, blocked
// categories, money-demand rejection, active cap, intentional
// labelled zero, and the 90-day same-title relist block for claim
// recipients re-listing for money. Storage is migration 0068
// (listings.giveaway_* + giveaway_claims); a pre-0068 D1 fails a
// giveaway create closed (503) while ordinary priced creates keep
// working (no claims can exist before the table does).
import { errorJson } from './http.ts';
import {
  GIVEAWAY_MAX_ACTIVE_PER_USER, GIVEAWAY_RELIST_BLOCK_DAYS,
  relistBlocked, validateGiveaway, type GiveawayFields,
} from './s32b-free.mjs';

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const DAY_MS = 24 * 60 * 60 * 1000;

export const s32bMigrationRequired = (): Response =>
  errorJson(503, 's32b_migration_required', 's32b_migration_required', {
    note_ar: 'يلزم تطبيق هجرتي 0068 و0069 قبل استخدام الكيانات المجانية وقسم العطاء وحسم طلباته',
  });

const GIVEAWAY_ERROR_AR: Record<string, string> = {
  giveaway_pledge_required: 'تعهد العطاء المجاني بلا مقابل مطلوب',
  giveaway_category_not_allowed: 'العطاء غير متاح في هذه الفئة',
  giveaway_money_demand: 'إعلان العطاء لا يطلب أي مقابل مالي',
  giveaway_condition_required: 'اختر حالة السلعة المعطاة',
  giveaway_kind_invalid: 'نوع العطاء غير صحيح',
  giveaway_invalid: 'بيانات العطاء غير صحيحة',
};

export interface GiveawayGateInput {
  country: string;
  sellerId: string;
  categoryId: string;
  title: string;
  description: string;
  /** Raw create container (body or draft payload) carrying
   *  giveaway / listing_mode / listing_format / min_offer_amount. */
  container: Row;
  priceMinor: number | null;
  priceType: string;
}

/** Parent category slug for a listing category row (subcategory rows
 *  inherit the top category, matching the legacy category key). */
export async function categorySlugFor(
  db: D1Database, country: string, categoryId: string,
): Promise<string | null> {
  const row = await db.prepare(
    'SELECT COALESCE(p.slug, c.slug) AS slug FROM categories c ' +
    'LEFT JOIN categories p ON p.id = c.parent_id ' +
    'AND p.country_code = c.country_code ' +
    'WHERE c.id = ? AND c.country_code = ?',
  ).bind(categoryId, country).first<Row>() as Row | null;
  return isObj(row) && typeof row.slug === 'string' ? row.slug : null;
}

/** Validate a create payload's giveaway block (or the relist block
 *  for a priced create). Returns the normalized fields to persist
 *  after insert, null for an ordinary listing, or an error. */
export async function giveawayCreateGate(
  db: D1Database, input: GiveawayGateInput,
): Promise<{ error: Response } | { giveaway: GiveawayFields | null }> {
  const raw = input.container.giveaway;
  if (raw === undefined || raw === null) {
    // Anti-resale: a claim recipient cannot re-list the claimed
    // title for money for 90 days (legacy create law).
    if (typeof input.priceMinor === 'number' && input.priceMinor > 0) {
      try {
        const since = Date.now() - GIVEAWAY_RELIST_BLOCK_DAYS * DAY_MS;
        const found: unknown = await db.prepare(
          'SELECT listing_title FROM giveaway_claims ' +
          "WHERE claimer_id = ? AND country_code = ? AND status = 'accepted' " +
          'AND decided_at >= ? LIMIT 50',
        ).bind(input.sellerId, input.country, since).all();
        const rows = isObj(found) && Array.isArray(found.results)
          ? found.results.filter(isObj) : [];
        const titles = rows.map((r) => r.listing_title)
          .filter((t): t is string => typeof t === 'string');
        if (relistBlocked(input.title, titles)) {
          return {
            error: errorJson(422, 'لا يمكن إعادة بيع سلعة استلمتها بالعطاء',
              'giveaway_relist_blocked'),
          };
        }
      } catch { /* pre-0068: no claims table, hence no recipients */ }
    }
    return { giveaway: null };
  }
  const mode = input.container.listing_mode;
  const format = input.container.listing_format;
  if ((typeof mode === 'string' && mode !== '' && mode !== 'standard')
      || (typeof format === 'string' && format !== ''
          && format !== 'standard')
      || input.priceType === 'auction'
      || (input.container.auction !== undefined
          && input.container.auction !== null)) {
    return {
      error: errorJson(422, 'العطاء لا يجمع مع المقايضة/الإيجار/المزاد',
        'giveaway_mode_conflict'),
    };
  }
  const minOffer = input.container.min_offer_amount;
  if (minOffer !== undefined && minOffer !== null) {
    return {
      error: errorJson(422, 'العطاء بلا حد أدنى للعروض',
        'giveaway_min_offer_not_allowed'),
    };
  }
  let slug: string | null;
  try {
    slug = await categorySlugFor(db, input.country, input.categoryId);
  } catch {
    return { error: errorJson(500, 'internal_error', 'internal_error') };
  }
  const validated = validateGiveaway(
    raw, slug ?? '', input.title, input.description);
  if (!validated.ok) {
    return {
      error: errorJson(422,
        GIVEAWAY_ERROR_AR[validated.code] ?? validated.code,
        validated.code),
    };
  }
  try {
    const row = await db.prepare(
      'SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? ' +
      "AND country_code = ? AND status = 'active' " +
      "AND giveaway_state = 'available' AND deleted_at IS NULL",
    ).bind(input.sellerId, input.country).first<Row>() as Row | null;
    const n = isObj(row) && typeof row.n === 'number' ? row.n : 0;
    if (n >= GIVEAWAY_MAX_ACTIVE_PER_USER) {
      return {
        error: errorJson(429, 'وصلت إلى حد إعلانات العطاء النشطة',
          'giveaway_active_cap'),
      };
    }
  } catch {
    return { error: s32bMigrationRequired() };
  }
  return { giveaway: validated.fields };
}

/** Persist the 0068 giveaway columns + intentional zero on a just-
 *  inserted listing. Throws when the row did not land (caller maps
 *  to its own failure shape); the 0068 triggers re-check the zero. */
export async function applyGiveawayColumns(
  db: D1Database, listingId: string, country: string,
  fields: GiveawayFields,
): Promise<void> {
  const res: unknown = await db.prepare(
    'UPDATE listings SET giveaway_kind = ?, giveaway_state = ?, ' +
    "giveaway_condition = ?, price_type = 'free', price_minor = 0 " +
    'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
  ).bind(fields.kind, fields.state, fields.condition, listingId, country)
    .run();
  const meta = isObj(res) ? res.meta : null;
  const changes = isObj(meta) && typeof meta.changes === 'number'
    ? meta.changes : 0;
  if (changes !== 1) throw new Error('giveaway_columns_not_applied');
}

/** Edit guard: a stored giveaway listing keeps its intentional zero
 *  (the 0068 update trigger would abort otherwise — answer a clean
 *  422 instead of a 500). Pre-0068 D1 has no giveaway rows. */
export async function giveawayEditGuard(
  db: D1Database, country: string, listingId: string,
  priceMinor: number | null, priceType: string,
): Promise<Response | null> {
  if (priceType === 'free'
      && (priceMinor === 0 || priceMinor === null)) return null;
  try {
    const row = await db.prepare(
      'SELECT giveaway_kind FROM listings WHERE id = ? AND country_code = ?',
    ).bind(listingId, country).first<Row>() as Row | null;
    if (isObj(row) && typeof row.giveaway_kind === 'string'
        && row.giveaway_kind !== '') {
      return errorJson(422,
        'إعلان العطاء بسعر صفر مقصود ولا يمكن تسعيره',
        'giveaway_price_locked');
    }
  } catch { /* pre-0068: nothing to lock */ }
  return null;
}
