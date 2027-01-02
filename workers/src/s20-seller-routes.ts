// S20 seller dashboard completion: unified leads + triage, conversion
// funnel with period comparison + peer benchmark (sample/confidence),
// unified listing quality + tips, free store team roles + audit, fair
// bulk/scheduled renew, store slug resolution + share/QR payload, and
// import-run reports. Everything free; earned referral coins (0051)
// are untouched and nothing here sells visibility.
import type { Env } from './env.ts';
import { json, jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { dbForCountry } from './logic.mjs';
import { hasRiskHoldFlag, nextExpiryMs } from './listings.mjs';
import { economyGate } from './no-payments.ts';
import {
  isActor, readBody, requireActor, resolveRequestCountry,
  publicCacheHeaders, type Actor,
} from './listings-routes.ts';
import {
  BULK_RENEW_CAP, LEAD_KINDS, LEAD_STATUSES, QUALITY_TIP_AR, TEAM_ROLES,
  bulkRenewPlan, comparePeriods, funnelConversion, listingQuality,
  mergeLeads, teamCan,
} from './s20-seller.mjs';

type Row = Record<string, unknown>;
const isObj = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const cleanId = (v: unknown): string | null =>
  typeof v === 'string' && ID_RE.test(v) ? v : null;

// Malformed percent-encoding in a path id is the same family 404 as
// a missing id, never a URIError into the containment 500.
const safeDecodeId = (segment: string): string | null => {
  try { return cleanId(decodeURIComponent(segment)); } catch { return null; }
};
const cleanStr = (v: unknown, max: number): string =>
  typeof v === 'string'
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
      .slice(0, max)
    : '';
const intOf = (v: unknown): number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
const iso = (ms: number): string => new Date(ms).toISOString();
const internalError = (): Response =>
  errorJson(500, 'internal_error', 'internal_error');
const migrationRequired = (): Response =>
  errorJson(503, 's20_migration_required', 's20_migration_required', {
    note_ar: 'يلزم تطبيق هجرة 0065 قبل استخدام ميزات لوحة البائع الجديدة',
  });
const rowsOf = (res: unknown): Row[] =>
  isObj(res) && Array.isArray(res.results)
    ? (res.results as Row[]).filter(isObj) : [];
const changesOf = (res: unknown): number => {
  const meta = isObj(res) ? res.meta : null;
  const n = isObj(meta) ? meta.changes : null;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : 0;
};

function countryGuard(actor: Actor, values: unknown[]): Response | null {
  for (const raw of values) {
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) {
      return errorJson(400, 'country_unsupported', 'country_unsupported');
    }
    if (raw.toUpperCase() !== actor.user.country_code) {
      return errorJson(409, 'country_switch_required',
        'country_switch_required', {
          country: raw.toUpperCase(),
          account_country: actor.user.country_code,
        });
    }
  }
  return null;
}
const guardQuery = (actor: Actor, url: URL): Response | null =>
  countryGuard(actor, ['country', 'country_code', 'cc']
    .flatMap((n) => url.searchParams.getAll(n)));
const guardBody = (actor: Actor, body: Row): Response | null =>
  countryGuard(actor, [body.country, body.country_code, body.cc]);

interface Scope { ownerId: string; role: string }
/** Own store, or a store where the actor is an ACTIVE team member
 *  whose role allows `action`. Revoked/invited members get nothing. */
async function resolveScope(
  actor: Actor, ownerRaw: unknown, action: string,
): Promise<Scope | { error: Response }> {
  if (ownerRaw === undefined || ownerRaw === null || ownerRaw === '' ||
      ownerRaw === actor.user.id) {
    return { ownerId: actor.user.id, role: 'owner' };
  }
  const ownerId = cleanId(ownerRaw);
  if (!ownerId) {
    return { error: errorJson(400, 'owner_id_invalid', 'owner_id_invalid') };
  }
  let member: Row | null = null;
  try {
    member = await actor.db.prepare(
      'SELECT role FROM seller_team_members WHERE country_code = ? ' +
      "AND owner_id = ? AND member_id = ? AND status = 'active'",
    ).bind(actor.user.country_code, ownerId, actor.user.id)
      .first<Row>() as Row | null;
  } catch { return { error: migrationRequired() }; }
  const role = isObj(member) && typeof member.role === 'string'
    ? member.role : null;
  if (!role || !teamCan(role, action)) {
    return {
      error: errorJson(403, 'team_forbidden', 'team_forbidden', {
        note_ar: 'دورك في فريق هذا المتجر لا يسمح بهذا الإجراء',
      }),
    };
  }
  return { ownerId, role };
}

async function auditTeam(
  actor: Actor, ownerId: string, memberId: string | null,
  action: string, detail: Row,
): Promise<void> {
  try {
    await actor.db.prepare(
      'INSERT INTO seller_team_audit (id, country_code, owner_id, actor_id, ' +
      'member_id, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(crypto.randomUUID(), actor.user.country_code, ownerId,
      actor.user.id, memberId, action,
      JSON.stringify(detail).slice(0, 2000), Date.now()).run();
  } catch { /* audit table pre-0065: action itself already gated */ }
}

// --- Unified leads -----------------------------------------------------
async function sellerLeads(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/leads');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const scope = await resolveScope(
    actor, url.searchParams.get('owner_id'), 'leads_view');
  if ('error' in scope) return scope.error;
  const country = actor.user.country_code;
  const listingId = url.searchParams.get('listing_id');
  if (listingId !== null && !cleanId(listingId)) {
    return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  }
  const kindFilter = url.searchParams.get('kind');
  if (kindFilter !== null && !LEAD_KINDS.includes(kindFilter)) {
    return errorJson(400, 'kind_invalid', 'kind_invalid');
  }
  const statusFilter = url.searchParams.get('status');
  if (statusFilter !== null && !LEAD_STATUSES.includes(statusFilter)) {
    return errorJson(400, 'status_invalid', 'status_invalid');
  }
  const limitRaw = Number(url.searchParams.get('limit') ?? 50);
  const offsetRaw = Number(url.searchParams.get('offset') ?? 0);
  if (!Number.isSafeInteger(limitRaw) || limitRaw < 1 || limitRaw > 100 ||
      !Number.isSafeInteger(offsetRaw) || offsetRaw < 0 || offsetRaw > 10000) {
    return errorJson(400, 'paging_invalid', 'paging_invalid');
  }
  const owner = scope.ownerId;
  const lf = listingId ? ' AND l.id = ?' : '';
  const lb: unknown[] = listingId ? [listingId] : [];
  const fetchCap = Math.min(2000, offsetRaw + limitRaw + 1000);
  let batches: Row[][];
  try {
    const q = (sql: string, binds: unknown[]) =>
      actor.db.prepare(sql).bind(...binds).all().then(rowsOf);
    batches = await Promise.all([
      q(
        "SELECT 'chat' AS kind, c.id AS ref_id, c.listing_id, l.title AS listing_title, " +
        'cp2.user_id AS actor_id, u.display_name AS actor_name, ' +
        'c.last_message_at AS created_at, NULL AS detail, NULL AS amount_minor, ' +
        '(SELECT COUNT(*) FROM messages m JOIN conversation_participants cp3 ' +
        ' ON cp3.conversation_id = m.conversation_id AND cp3.user_id = ? ' +
        ' WHERE m.conversation_id = c.id AND m.country_code = ? ' +
        ' AND m.sender_id <> ? AND m.seq > cp3.last_read_seq ' +
        ' AND m.deleted_for_all_at IS NULL) AS unread ' +
        'FROM conversations c JOIN listings l ON l.id = c.listing_id ' +
        'AND l.country_code = c.country_code ' +
        'JOIN conversation_participants cp ON cp.conversation_id = c.id ' +
        'AND cp.user_id = ? AND cp.left_at IS NULL ' +
        'JOIN conversation_participants cp2 ON cp2.conversation_id = c.id ' +
        'AND cp2.user_id <> ? ' +
        'LEFT JOIN users u ON u.id = cp2.user_id ' +
        `WHERE c.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL${lf} ` +
        'ORDER BY c.last_message_at DESC LIMIT ?',
        [owner, country, owner, owner, owner, country, owner, ...lb, fetchCap]),
      q(
        "SELECT 'offer' AS kind, o.id AS ref_id, o.listing_id, l.title AS listing_title, " +
        'o.buyer_id AS actor_id, u.display_name AS actor_name, ' +
        'o.created_at, o.status AS detail, o.amount_minor, 0 AS unread ' +
        'FROM listing_offers o JOIN listings l ON l.id = o.listing_id ' +
        'AND l.country_code = o.country_code ' +
        'LEFT JOIN users u ON u.id = o.buyer_id ' +
        `WHERE o.country_code = ? AND o.seller_id = ? AND l.deleted_at IS NULL${lf} ` +
        'ORDER BY o.created_at DESC LIMIT ?',
        [country, owner, ...lb, fetchCap]),
      q(
        "SELECT 'question' AS kind, qq.id AS ref_id, qq.listing_id, l.title AS listing_title, " +
        'qq.asker_id AS actor_id, u.display_name AS actor_name, ' +
        "qq.created_at, CASE WHEN qq.answer IS NULL OR TRIM(qq.answer) = '' " +
        "THEN 'unanswered' ELSE 'answered' END AS detail, NULL AS amount_minor, 0 AS unread " +
        'FROM listing_questions qq JOIN listings l ON l.id = qq.listing_id ' +
        'AND l.country_code = qq.country_code ' +
        'LEFT JOIN users u ON u.id = qq.asker_id ' +
        "WHERE qq.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL " +
        `AND qq.status = 'visible' AND qq.asker_id <> ?${lf} ` +
        'ORDER BY qq.created_at DESC LIMIT ?',
        [country, owner, owner, ...lb, fetchCap]),
      q(
        "SELECT 'comment' AS kind, cm.id AS ref_id, cm.listing_id, l.title AS listing_title, " +
        'cm.author_id AS actor_id, u.display_name AS actor_name, ' +
        "cm.created_at, 'comment' AS detail, NULL AS amount_minor, 0 AS unread " +
        'FROM listing_comments cm JOIN listings l ON l.id = cm.listing_id ' +
        'AND l.country_code = cm.country_code ' +
        'LEFT JOIN users u ON u.id = cm.author_id ' +
        "WHERE cm.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL " +
        `AND cm.status = 'visible' AND cm.deleted_at IS NULL AND cm.parent_id IS NULL ` +
        `AND cm.author_id <> ?${lf} ORDER BY cm.created_at DESC LIMIT ?`,
        [country, owner, owner, ...lb, fetchCap]),
      q(
        "SELECT 'contact_reveal' AS kind, r.id AS ref_id, r.listing_id, l.title AS listing_title, " +
        'r.viewer_id AS actor_id, u.display_name AS actor_name, ' +
        "r.created_at, 'phone_revealed' AS detail, NULL AS amount_minor, 0 AS unread " +
        'FROM listing_contact_reveals r JOIN listings l ON l.id = r.listing_id ' +
        'AND l.country_code = r.country_code ' +
        'LEFT JOIN users u ON u.id = r.viewer_id ' +
        `WHERE r.country_code = ? AND l.seller_id = ? AND l.deleted_at IS NULL ` +
        `AND r.viewer_id <> ?${lf} ORDER BY r.created_at DESC LIMIT ?`,
        [country, owner, owner, ...lb, fetchCap]),
      q(
        "SELECT 'trade_in' AS kind, t.id AS ref_id, t.listing_id, l.title AS listing_title, " +
        't.buyer_id AS actor_id, u.display_name AS actor_name, ' +
        't.created_at, t.status AS detail, t.trade_in_value_minor AS amount_minor, 0 AS unread ' +
        'FROM trade_ins t JOIN listings l ON l.id = t.listing_id ' +
        'AND l.country_code = t.country_code ' +
        'LEFT JOIN users u ON u.id = t.buyer_id ' +
        `WHERE t.country_code = ? AND t.seller_id = ? AND l.deleted_at IS NULL${lf} ` +
        'ORDER BY t.created_at DESC LIMIT ?',
        [country, owner, ...lb, fetchCap]),
    ]);
  } catch { return internalError(); }
  const raw = batches.flat()
    .filter((r) => cleanId(r.ref_id) && cleanId(r.listing_id) &&
      typeof r.created_at === 'number' && Number.isSafeInteger(r.created_at))
    .map((r) => ({
      lead_key: `${r.kind as string}:${r.ref_id as string}`,
      kind: r.kind as string,
      ref_id: r.ref_id as string,
      listing_id: r.listing_id as string,
      listing_title: cleanStr(r.listing_title, 200),
      actor_id: cleanId(r.actor_id),
      actor_name: cleanStr(r.actor_name, 120) || null,
      detail: cleanStr(r.detail, 60) || null,
      amount_minor: typeof r.amount_minor === 'number' ? r.amount_minor : null,
      unread: intOf(r.unread),
      created_at: r.created_at as number,
    }));
  let merged = mergeLeads(raw as unknown as Row[],
    offsetRaw + limitRaw + 1000) as unknown as typeof raw;
  // Seller triage state (pre-0065: every lead is honestly 'new').
  const states = new Map<string, Row>();
  try {
    const stateRows = rowsOf(await actor.db.prepare(
      'SELECT lead_key, status, note FROM seller_lead_states ' +
      'WHERE country_code = ? AND seller_id = ? LIMIT 1000',
    ).bind(country, owner).all());
    for (const s of stateRows) {
      if (typeof s.lead_key === 'string') states.set(s.lead_key, s);
    }
  } catch { /* pre-0065 */ }
  let items = merged.map((lead) => {
    const st = states.get(lead.lead_key);
    return {
      ...lead,
      status: st && LEAD_STATUSES.includes(st.status as string)
        ? st.status as string : 'new',
      note: st ? cleanStr(st.note, 500) || null : null,
      created_at: iso(lead.created_at),
    };
  });
  if (kindFilter) items = items.filter((i) => i.kind === kindFilter);
  if (statusFilter) items = items.filter((i) => i.status === statusFilter);
  const byKind: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const i of items) {
    byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
    byStatus[i.status] = (byStatus[i.status] ?? 0) + 1;
  }
  return jsonNoStore({
    country_code: country,
    owner_id: owner,
    role: scope.role,
    total: items.length,
    by_kind: byKind,
    by_status: byStatus,
    items: items.slice(offsetRaw, offsetRaw + limitRaw),
    note_ar: 'كل العملاء المحتملين لكل إعلان في مكان واحد: محادثات وعروض وأسئلة وتعليقات وكشف تواصل واستبدال — دون كشف أي بيانات تواصل إضافية',
  });
}

async function leadState(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/leads/state');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const scope = await resolveScope(actor, body.owner_id, 'leads_triage');
  if ('error' in scope) return scope.error;
  const leadKey = typeof body.lead_key === 'string' &&
    /^[a-z_]+:[A-Za-z0-9._:-]{1,128}$/.test(body.lead_key) &&
    LEAD_KINDS.includes(body.lead_key.split(':')[0]!)
    ? body.lead_key : null;
  if (!leadKey) return errorJson(400, 'lead_key_invalid', 'lead_key_invalid');
  if (typeof body.status !== 'string' || !LEAD_STATUSES.includes(body.status)) {
    return errorJson(400, 'status_invalid', 'status_invalid');
  }
  const note = body.note === undefined || body.note === null
    ? null : cleanStr(body.note, 500) || null;
  const listingId = body.listing_id === undefined || body.listing_id === null
    ? null : cleanId(body.listing_id);
  if (body.listing_id != null && !listingId) {
    return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  }
  const now = Date.now();
  try {
    await actor.db.prepare(
      'INSERT INTO seller_lead_states (country_code, seller_id, lead_key, ' +
      'listing_id, status, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(country_code, seller_id, lead_key) DO UPDATE SET ' +
      'listing_id = excluded.listing_id, status = excluded.status, ' +
      'note = excluded.note, updated_at = excluded.updated_at',
    ).bind(actor.user.country_code, scope.ownerId, leadKey, listingId,
      body.status, note, now).run();
  } catch { return migrationRequired(); }
  if (scope.role !== 'owner') {
    await auditTeam(actor, scope.ownerId, actor.user.id,
      'lead.triage', { lead_key: leadKey, status: body.status });
  }
  return jsonNoStore({
    lead_key: leadKey, status: body.status, note,
    owner_id: scope.ownerId, updated_at: iso(now),
  });
}

// --- Conversion funnel ---------------------------------------------------
async function funnelCounts(
  db: D1Database, country: string, owner: string,
  listingId: string | null, from: number, to: number,
): Promise<Record<string, number>> {
  const lf = listingId ? ' AND l.id = ?' : '';
  const lb: unknown[] = listingId ? [listingId] : [];
  const one = async (sql: string, binds: unknown[]): Promise<number> => {
    try {
      const row = await db.prepare(sql).bind(...binds).first<Row>() as Row | null;
      return isObj(row) ? intOf(row.n) : 0;
    } catch { return 0; }
  };
  // Aggregate impression counter (migration 0083) sums with the
  // legacy per-viewer rows; day-granular at the window edges.
  const fromDay = new Date(from).toISOString().slice(0, 10);
  const toDay = new Date(Math.max(from, to - 1)).toISOString().slice(0, 10);
  const [impressions, counterImp, legacyImp, views, favorites, reveals,
    chats, offers, deals] = await Promise.all([
    one(
      'SELECT COUNT(*) AS n FROM listing_impressions i ' +
      'JOIN listings l ON l.id = i.listing_id AND l.country_code = i.country_code ' +
      `WHERE i.country_code = ? AND i.seller_id = ? AND i.created_at >= ? AND i.created_at < ?${lf}`,
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COALESCE(SUM(i.impressions), 0) AS n ' +
      'FROM listing_impression_daily i ' +
      'JOIN listings l ON l.id = i.listing_id AND l.country_code = i.country_code ' +
      `WHERE i.country_code = ? AND i.seller_id = ? AND i.day >= ? AND i.day <= ?${lf}`,
      [country, owner, fromDay, toDay, ...lb]),
    one(
      'SELECT COALESCE(SUM(count), 0) AS n FROM seller_events ' +
      "WHERE country_code = ? AND seller_id = ? AND kind = 'impressions' " +
      'AND created_at >= ? AND created_at < ?' +
      (listingId ? ' AND listing_id = ?' : ''),
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COUNT(*) AS n FROM listing_counter_events e ' +
      'JOIN listings l ON l.id = e.listing_id AND l.country_code = e.country_code ' +
      `WHERE e.country_code = ? AND e.kind = 'view' AND l.seller_id = ? ` +
      `AND e.created_at >= ? AND e.created_at < ?${lf}`,
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COUNT(*) AS n FROM favorites f ' +
      'JOIN listings l ON l.id = f.listing_id AND l.country_code = f.country_code ' +
      `WHERE f.country_code = ? AND l.seller_id = ? AND f.created_at >= ? AND f.created_at < ?${lf}`,
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COUNT(*) AS n FROM listing_contact_reveals r ' +
      'JOIN listings l ON l.id = r.listing_id AND l.country_code = r.country_code ' +
      `WHERE r.country_code = ? AND l.seller_id = ? AND r.created_at >= ? AND r.created_at < ?${lf}`,
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COUNT(*) AS n FROM conversations c ' +
      'JOIN listings l ON l.id = c.listing_id AND l.country_code = c.country_code ' +
      `WHERE c.country_code = ? AND l.seller_id = ? AND c.created_at >= ? AND c.created_at < ?${lf}`,
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COUNT(*) AS n FROM listing_offers o ' +
      'JOIN listings l ON l.id = o.listing_id AND l.country_code = o.country_code ' +
      `WHERE o.country_code = ? AND o.seller_id = ? AND o.created_at >= ? AND o.created_at < ?${lf}`,
      [country, owner, from, to, ...lb]),
    one(
      'SELECT COUNT(*) AS n FROM deal_confirmations d ' +
      'JOIN listings l ON l.id = d.listing_id AND l.country_code = d.country_code ' +
      "WHERE d.country_code = ? AND d.seller_id = ? AND d.status = 'confirmed' " +
      `AND COALESCE(d.confirmed_at, d.created_at) >= ? AND COALESCE(d.confirmed_at, d.created_at) < ?${lf}`,
      [country, owner, from, to, ...lb]),
  ]);
  return {
    impressions: impressions + counterImp + legacyImp, views, favorites,
    contacts: reveals + chats, offers, deals,
  };
}

async function sellerConversion(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/conversion');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const scope = await resolveScope(
    actor, url.searchParams.get('owner_id'), 'analytics');
  if ('error' in scope) return scope.error;
  const daysRaw = url.searchParams.get('days');
  const days = daysRaw === null ? 30 : Number(daysRaw);
  if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
    return errorJson(400, 'days_invalid', 'days_invalid');
  }
  const listingId = url.searchParams.get('listing_id');
  if (listingId !== null && !cleanId(listingId)) {
    return errorJson(400, 'listing_id_invalid', 'listing_id_invalid');
  }
  const country = actor.user.country_code;
  let categoryId: string | null = null;
  if (listingId) {
    const row = await actor.db.prepare(
      'SELECT id, category_id FROM listings WHERE id = ? AND seller_id = ? ' +
      'AND country_code = ? AND deleted_at IS NULL',
    ).bind(listingId, scope.ownerId, country).first<Row>() as Row | null;
    if (!isObj(row)) return errorJson(404, 'listing_not_found', 'listing_not_found');
    categoryId = cleanId(row.category_id);
  }
  const now = Date.now();
  const span = days * 86400000;
  const [current, previous] = await Promise.all([
    funnelCounts(actor.db, country, scope.ownerId, listingId, now - span, now),
    funnelCounts(actor.db, country, scope.ownerId, listingId,
      now - 2 * span, now - span),
  ]);
  // Peer benchmark (same category, other sellers, anonymised aggregate
  // only, gated on >=5 distinct sellers so nobody is identifiable).
  let peers: Row | null = null;
  if (listingId && categoryId) {
    try {
      const sellerRow = await actor.db.prepare(
        'SELECT COUNT(DISTINCT seller_id) AS n FROM listings ' +
        'WHERE country_code = ? AND category_id = ? AND seller_id <> ? ' +
        "AND status = 'active' AND deleted_at IS NULL",
      ).bind(country, categoryId, scope.ownerId).first<Row>() as Row | null;
      const peerSellers = isObj(sellerRow) ? intOf(sellerRow.n) : 0;
      if (peerSellers >= 5) {
        const peerCounts = await peerFunnel(
          actor.db, country, categoryId, scope.ownerId, now - span, now);
        peers = {
          basis: 'same_category_other_sellers',
          sellers: peerSellers,
          funnel: funnelConversion(peerCounts),
        };
      } else {
        peers = {
          basis: 'same_category_other_sellers', sellers: peerSellers,
          funnel: null, gated: 'min_5_sellers',
        };
      }
    } catch { peers = null; }
  }
  return jsonNoStore({
    country_code: country,
    owner_id: scope.ownerId,
    listing_id: listingId,
    days,
    period: { from: iso(now - span), to: iso(now) },
    previous_period: { from: iso(now - 2 * span), to: iso(now - span) },
    funnel: funnelConversion(current),
    comparison: comparePeriods(current, previous),
    peers,
    definitions_ar: {
      impressions: 'ظهور الإعلان في نتائج التصفح، مرة واحدة لكل مشاهد وإعلان في اليوم، ولا يشمل إعلاناتك أنت',
      views: 'فتح صفحة الإعلان (سجل عداد المشاهدات)',
      contacts: 'كشف رقم التواصل + بدء محادثة',
      deals: 'صفقات مؤكدة من الطرفين داخل المنصة فقط',
    },
    note_ar: 'النسب مع حجم العينة وفاصل ثقة 95%؛ العينة الصغيرة موسومة ولا تُبنى عليها قرارات',
  });
}

async function peerFunnel(
  db: D1Database, country: string, categoryId: string, excludeSeller: string,
  from: number, to: number,
): Promise<Record<string, number>> {
  const one = async (sql: string): Promise<number> => {
    try {
      const row = await db.prepare(sql)
        .bind(country, categoryId, excludeSeller, from, to)
        .first<Row>() as Row | null;
      return isObj(row) ? intOf(row.n) : 0;
    } catch { return 0; }
  };
  const join = 'JOIN listings l ON l.id = %s.listing_id AND l.country_code = %s.country_code ' +
    'WHERE %s.country_code = ? AND l.category_id = ? AND l.seller_id <> ? ' +
    'AND %s.created_at >= ? AND %s.created_at < ?';
  const mk = (table: string, alias: string, extra = '') =>
    `SELECT COUNT(*) AS n FROM ${table} ${alias} ` +
    join.replaceAll('%s', alias) + extra;
  const fromDay = new Date(from).toISOString().slice(0, 10);
  const toDay = new Date(Math.max(from, to - 1)).toISOString().slice(0, 10);
  const counterImp = async (): Promise<number> => {
    try {
      const row = await db.prepare(
        'SELECT COALESCE(SUM(i.impressions), 0) AS n ' +
        'FROM listing_impression_daily i ' +
        'JOIN listings l ON l.id = i.listing_id ' +
        'AND l.country_code = i.country_code ' +
        'WHERE i.country_code = ? AND l.category_id = ? ' +
        'AND l.seller_id <> ? AND i.day >= ? AND i.day <= ?',
      ).bind(country, categoryId, excludeSeller, fromDay, toDay)
        .first<Row>() as Row | null;
      return isObj(row) ? intOf(row.n) : 0;
    } catch { return 0; }
  };
  const [impressions, counterImpressions, views, favorites, reveals,
    offers, deals] =
    await Promise.all([
      one(mk('listing_impressions', 'i')),
      counterImp(),
      one(mk('listing_counter_events', 'e', " AND e.kind = 'view'")),
      one(mk('favorites', 'f')),
      one(mk('listing_contact_reveals', 'r')),
      one(mk('listing_offers', 'o')),
      one(
        'SELECT COUNT(*) AS n FROM deal_confirmations d ' +
        'JOIN listings l ON l.id = d.listing_id AND l.country_code = d.country_code ' +
        "WHERE d.country_code = ? AND l.category_id = ? AND d.seller_id <> ? " +
        "AND d.status = 'confirmed' AND COALESCE(d.confirmed_at, d.created_at) >= ? " +
        'AND COALESCE(d.confirmed_at, d.created_at) < ?'),
    ]);
  return { impressions: impressions + counterImpressions, views,
    favorites, contacts: reveals, offers, deals };
}

// --- Listing quality ------------------------------------------------------
async function sellerQuality(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/quality');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const scope = await resolveScope(
    actor, url.searchParams.get('owner_id'), 'quality');
  if ('error' in scope) return scope.error;
  const rows = rowsOf(await actor.db.prepare(
    'SELECT l.id, l.title, l.description, l.price_minor, l.attrs_json, ' +
    'l.lat, l.lng, l.status, ' +
    '(SELECT COUNT(*) FROM media_assets m WHERE m.listing_id = l.id ' +
    "AND m.country_code = l.country_code AND m.status = 'ready' " +
    'AND m.deleted_at IS NULL) AS media_count ' +
    'FROM listings l WHERE l.seller_id = ? AND l.country_code = ? ' +
    "AND l.deleted_at IS NULL AND l.status IN ('active','pending_review','paused','expired') " +
    'ORDER BY l.sort_at DESC LIMIT 200',
  ).bind(scope.ownerId, actor.user.country_code).all());
  const items = rows
    .filter((r) => cleanId(r.id))
    .map((r) => {
      const q = listingQuality(r);
      return {
        id: r.id as string,
        title: cleanStr(r.title, 200),
        status: cleanStr(r.status, 40),
        quality_score: q.score,
        quality_grade: q.grade,
        quality_tips: q.tips,
        tips_ar: q.tips.map((t) => QUALITY_TIP_AR[t] ?? t),
      };
    })
    .sort((a, b) => a.quality_score - b.quality_score);
  const average = items.length
    ? Math.round((items.reduce((s, i) => s + i.quality_score, 0) /
      items.length) * 10) / 10
    : null;
  return jsonNoStore({
    country_code: actor.user.country_code,
    owner_id: scope.ownerId,
    average,
    scored: items.length,
    basis: 'listing_completeness',
    items,
    note_ar: 'درجة اكتمال موحدة بنفس الصيغة في اللوحة وإعلاناتي — ليست ادعاءً سوقيًا',
  });
}

// --- Bulk / scheduled renew ------------------------------------------------
async function bulkRenew(
  request: Request, env: Env,
): Promise<Response> {
  const actor = await requireActor(request, env, 'publish', '/api/seller/bulk-renew');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const scope = await resolveScope(actor, body.owner_id, 'bulk_renew');
  if ('error' in scope) return scope.error;
  const country = actor.user.country_code;
  const now = Date.now();
  let runAt: number | null = null;
  if (body.run_at !== undefined && body.run_at !== null) {
    const parsed = typeof body.run_at === 'string'
      ? Date.parse(body.run_at) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= now ||
        parsed - now > 90 * 86400000) {
      return errorJson(400, 'run_at_invalid', 'run_at_invalid');
    }
    runAt = parsed;
  }
  let ids: string[] | null = null;
  if (body.listing_ids !== undefined) {
    if (!Array.isArray(body.listing_ids) || body.listing_ids.length === 0 ||
        body.listing_ids.length > 200 ||
        body.listing_ids.some((v) => !cleanId(v))) {
      return errorJson(400, 'listing_ids_invalid', 'listing_ids_invalid');
    }
    ids = [...new Set(body.listing_ids as string[])];
  } else if (body.all_due !== true) {
    return errorJson(400, 'listing_ids_required', 'listing_ids_required');
  }
  // json_each keeps up to 200 ids to ONE bind (D1 cap is 100 bound
  // parameters; per-id binds threw on production past ~97 ids).
  const sql = 'SELECT id, status, sort_at, expires_at, moderation_flags_json ' +
    'FROM listings WHERE seller_id = ? AND country_code = ? ' +
    'AND deleted_at IS NULL' +
    (ids ? ' AND id IN (SELECT value FROM json_each(?))' : '') +
    ' ORDER BY sort_at ASC LIMIT 500';
  const idBinds = ids ? [JSON.stringify(ids)] : [];
  let rows: Row[];
  try {
    rows = rowsOf(await actor.db.prepare(sql)
      .bind(scope.ownerId, country, ...idBinds).all());
  } catch {
    // Pre-0042 DBs have no flag store.
    rows = rowsOf(await actor.db.prepare(
      sql.replace(', moderation_flags_json', ''),
    ).bind(scope.ownerId, country, ...idBinds).all());
  }
  const found = new Set(rows.map((r) => r.id as string));
  const notFound = (ids ?? []).filter((id) => !found.has(id))
    .map((id) => ({ id, reason: 'not_found' }));
  const plan = bulkRenewPlan(rows.map((r) => ({
    id: r.id, status: r.status, sort_at: r.sort_at,
    expires_at: r.expires_at,
    risk_held: hasRiskHoldFlag(
      typeof r.moderation_flags_json === 'string'
        ? r.moderation_flags_json : null),
  })), runAt ?? now);
  const done: Row[] = [];
  if (runAt !== null) {
    for (const p of plan.planned) {
      const res = await actor.db.prepare(
        'INSERT OR IGNORE INTO scheduled_renews (id, user_id, country_code, ' +
        "listing_id, run_at, status, created_at) VALUES (?, ?, ?, ?, ?, 'scheduled', ?)",
      ).bind(crypto.randomUUID(), scope.ownerId, country, p.id, runAt, now)
        .run();
      done.push({
        id: p.id,
        status: changesOf(res) === 1 ? 'scheduled' : 'already_scheduled',
        run_at: iso(runAt),
      });
    }
  } else {
    for (const p of plan.planned) {
      const res = await actor.db.prepare(
        "UPDATE listings SET status = 'active', expires_at = ?, renewed_at = ?, " +
        'sort_at = ?, renew_count = renew_count + 1, version = version + 1, ' +
        'updated_at = ? WHERE id = ? AND seller_id = ? AND country_code = ? ' +
        'AND deleted_at IS NULL',
      ).bind(nextExpiryMs(now), now, p.new_sort_at, now, p.id,
        scope.ownerId, country).run();
      done.push({
        id: p.id,
        status: changesOf(res) === 1 ? 'renewed' : 'rejected',
      });
    }
  }
  if (scope.role !== 'owner') {
    await auditTeam(actor, scope.ownerId, actor.user.id, 'bulk_renew', {
      renewed: done.length, scheduled: runAt !== null,
    });
  }
  return jsonNoStore({
    country_code: country,
    owner_id: scope.ownerId,
    mode: runAt !== null ? 'scheduled' : 'immediate',
    cap: BULK_RENEW_CAP,
    results: done,
    skipped: [...plan.skipped, ...notFound],
    note_ar: 'التجديد مجاني للجميع مرة كل 24 ساعة لكل إعلان؛ الجماعي بحد عدالة 50 في المرة والأقدم أولًا',
  });
}

async function listScheduledRenews(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/seller/scheduled-renews');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const scope = await resolveScope(
    actor, url.searchParams.get('owner_id'), 'bulk_renew');
  if ('error' in scope) return scope.error;
  const rows = rowsOf(await actor.db.prepare(
    'SELECT s.id, s.listing_id, l.title, s.run_at, s.status, s.error, s.created_at ' +
    'FROM scheduled_renews s JOIN listings l ON l.id = s.listing_id ' +
    'AND l.country_code = s.country_code ' +
    'WHERE s.user_id = ? AND s.country_code = ? ' +
    'ORDER BY s.run_at ASC, s.id ASC LIMIT 200',
  ).bind(scope.ownerId, actor.user.country_code).all());
  return jsonNoStore({
    country_code: actor.user.country_code,
    owner_id: scope.ownerId,
    items: rows.filter((r) => cleanId(r.id)).map((r) => ({
      id: r.id, listing_id: r.listing_id,
      title: cleanStr(r.title, 200),
      run_at: typeof r.run_at === 'number' ? iso(r.run_at) : null,
      status: cleanStr(r.status, 40),
      error: cleanStr(r.error, 120) || null,
    })),
  });
}

async function cancelScheduledRenew(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'publish', `/api/seller/scheduled-renew/${id}`);
  if (!isActor(actor)) return actor.error;
  const res = await actor.db.prepare(
    "UPDATE scheduled_renews SET status = 'cancelled', done_at = ? " +
    "WHERE id = ? AND user_id = ? AND country_code = ? AND status = 'scheduled'",
  ).bind(Date.now(), id, actor.user.id, actor.user.country_code).run();
  if (changesOf(res) !== 1) {
    return errorJson(404, 'scheduled_renew_not_found',
      'scheduled_renew_not_found');
  }
  return jsonNoStore({ id, status: 'cancelled' });
}

// --- Store team -------------------------------------------------------------
async function teamList(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/team');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const scope = await resolveScope(
    actor, url.searchParams.get('owner_id'), 'team_view');
  if ('error' in scope) return scope.error;
  let members: Row[];
  let memberships: Row[];
  try {
    members = rowsOf(await actor.db.prepare(
      'SELECT m.id, m.member_id, u.display_name, m.role, m.status, ' +
      'm.created_at, m.updated_at FROM seller_team_members m ' +
      'LEFT JOIN users u ON u.id = m.member_id ' +
      'WHERE m.country_code = ? AND m.owner_id = ? ORDER BY m.created_at ASC LIMIT 100',
    ).bind(actor.user.country_code, scope.ownerId).all());
    memberships = rowsOf(await actor.db.prepare(
      'SELECT m.owner_id, u.display_name AS owner_name, m.role, m.status ' +
      'FROM seller_team_members m LEFT JOIN users u ON u.id = m.owner_id ' +
      'WHERE m.country_code = ? AND m.member_id = ? LIMIT 100',
    ).bind(actor.user.country_code, actor.user.id).all());
  } catch { return migrationRequired(); }
  const shape = (r: Row) => ({
    id: r.id, member_id: r.member_id,
    display_name: cleanStr(r.display_name, 120) || null,
    role: cleanStr(r.role, 40), status: cleanStr(r.status, 40),
  });
  return jsonNoStore({
    country_code: actor.user.country_code,
    owner_id: scope.ownerId,
    role: scope.role,
    members: members.filter((r) => cleanId(r.id)).map(shape),
    my_memberships: memberships.map((r) => ({
      owner_id: r.owner_id,
      owner_name: cleanStr(r.owner_name, 120) || null,
      role: cleanStr(r.role, 40), status: cleanStr(r.status, 40),
    })),
    roles_ar: {
      manager: 'مدير: عملاء وتحليلات وجودة وتجديد واستيراد وعرض الفريق',
      editor: 'محرر: جودة وتجديد واستيراد وعرض العملاء',
      responder: 'ردود: عرض العملاء ومتابعتهم فقط',
      owner_only: 'إعدادات المتجر وحذف الإعلانات وإدارة الفريق للمالك فقط',
    },
  });
}

async function teamInvite(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/team/invite');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  // Only the owner manages the team (no owner_id delegation here).
  const memberId = cleanId(body.member_id);
  if (!memberId) return errorJson(400, 'member_id_invalid', 'member_id_invalid');
  if (memberId === actor.user.id) {
    return errorJson(400, 'member_is_owner', 'member_is_owner');
  }
  if (typeof body.role !== 'string' || !TEAM_ROLES.includes(body.role)) {
    return errorJson(400, 'role_invalid', 'role_invalid');
  }
  const country = actor.user.country_code;
  const member = await actor.db.prepare(
    "SELECT id FROM users WHERE id = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL",
  ).bind(memberId, country).first<Row>() as Row | null;
  if (!isObj(member)) return errorJson(404, 'member_not_found', 'member_not_found');
  const now = Date.now();
  const id = crypto.randomUUID();
  try {
    await actor.db.prepare(
      'INSERT INTO seller_team_members (id, country_code, owner_id, member_id, ' +
      'role, status, invited_by, created_at, updated_at) ' +
      "VALUES (?, ?, ?, ?, ?, 'invited', ?, ?, ?) " +
      'ON CONFLICT(country_code, owner_id, member_id) DO UPDATE SET ' +
      "role = excluded.role, status = 'invited', invited_by = excluded.invited_by, " +
      'updated_at = excluded.updated_at',
    ).bind(id, country, actor.user.id, memberId, body.role, actor.user.id,
      now, now).run();
  } catch { return migrationRequired(); }
  await auditTeam(actor, actor.user.id, memberId, 'team.invite',
    { role: body.role });
  return jsonNoStore({
    member_id: memberId, role: body.role, status: 'invited',
    note_ar: 'الدعوة مجانية؛ لا صلاحية قبل قبول العضو',
  }, 201);
}

async function teamAccept(request: Request, env: Env): Promise<Response> {
  const actor = await requireActor(request, env, 'personal', '/api/seller/team/accept');
  if (!isActor(actor)) return actor.error;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
  const guard = guardBody(actor, body);
  if (guard) return guard;
  const ownerId = cleanId(body.owner_id);
  if (!ownerId) return errorJson(400, 'owner_id_invalid', 'owner_id_invalid');
  let res: unknown;
  try {
    res = await actor.db.prepare(
      "UPDATE seller_team_members SET status = 'active', updated_at = ? " +
      'WHERE country_code = ? AND owner_id = ? AND member_id = ? ' +
      "AND status = 'invited'",
    ).bind(Date.now(), actor.user.country_code, ownerId, actor.user.id).run();
  } catch { return migrationRequired(); }
  if (changesOf(res) !== 1) {
    return errorJson(404, 'invitation_not_found', 'invitation_not_found');
  }
  await auditTeam(actor, ownerId, actor.user.id, 'team.accept', {});
  return jsonNoStore({ owner_id: ownerId, status: 'active' });
}

async function teamUpdate(
  request: Request, env: Env, memberId: string, method: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/seller/team/${memberId}`);
  if (!isActor(actor)) return actor.error;
  const country = actor.user.country_code;
  const now = Date.now();
  try {
    if (method === 'DELETE') {
      const res = await actor.db.prepare(
        "UPDATE seller_team_members SET status = 'revoked', updated_at = ? " +
        'WHERE country_code = ? AND owner_id = ? AND member_id = ? ' +
        "AND status <> 'revoked'",
      ).bind(now, country, actor.user.id, memberId).run();
      if (changesOf(res) !== 1) {
        return errorJson(404, 'member_not_found', 'member_not_found');
      }
      await auditTeam(actor, actor.user.id, memberId, 'team.revoke', {});
      return jsonNoStore({ member_id: memberId, status: 'revoked' });
    }
    const body = await readBody(request);
    if (!body) return errorJson(400, 'body_invalid', 'body_invalid');
    const guard = guardBody(actor, body);
    if (guard) return guard;
    if (typeof body.role !== 'string' || !TEAM_ROLES.includes(body.role)) {
      return errorJson(400, 'role_invalid', 'role_invalid');
    }
    const res = await actor.db.prepare(
      'UPDATE seller_team_members SET role = ?, updated_at = ? ' +
      'WHERE country_code = ? AND owner_id = ? AND member_id = ? ' +
      "AND status <> 'revoked'",
    ).bind(body.role, now, country, actor.user.id, memberId).run();
    if (changesOf(res) !== 1) {
      return errorJson(404, 'member_not_found', 'member_not_found');
    }
    await auditTeam(actor, actor.user.id, memberId, 'team.role',
      { role: body.role });
    return jsonNoStore({ member_id: memberId, role: body.role });
  } catch { return migrationRequired(); }
}

async function teamAudit(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/seller/team/audit');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const scope = await resolveScope(
    actor, url.searchParams.get('owner_id'), 'team_view');
  if ('error' in scope) return scope.error;
  let rows: Row[];
  try {
    rows = rowsOf(await actor.db.prepare(
      'SELECT id, actor_id, member_id, action, detail_json, created_at ' +
      'FROM seller_team_audit WHERE country_code = ? AND owner_id = ? ' +
      'ORDER BY created_at DESC, id DESC LIMIT 200',
    ).bind(actor.user.country_code, scope.ownerId).all());
  } catch { return migrationRequired(); }
  return jsonNoStore({
    country_code: actor.user.country_code,
    owner_id: scope.ownerId,
    items: rows.map((r) => ({
      id: r.id, actor_id: r.actor_id, member_id: r.member_id,
      action: cleanStr(r.action, 64),
      detail: (() => {
        try {
          const p: unknown = JSON.parse(String(r.detail_json ?? '{}'));
          return isObj(p) ? p : {};
        } catch { return {}; }
      })(),
      created_at: typeof r.created_at === 'number' ? iso(r.created_at) : null,
    })),
  });
}

// --- Store slug / share ------------------------------------------------------
async function resolveStoreSlug(
  request: Request, env: Env, url: URL, slug: string,
): Promise<Response> {
  const resolved = resolveRequestCountry(request, url, env);
  if ('error' in resolved) return resolved.error;
  const { country, explicit } = resolved;
  const db = dbForCountry(env, country);
  if (!db) return errorJson(503, 'db_not_configured', 'db_not_configured');
  const notFound = () =>
    errorJson(404, 'store_not_found', 'store_not_found');
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{1,119}$/u.test(slug)) return notFound();
  const current = await db.prepare(
    'SELECT us.user_id, us.store_slug, us.store_name FROM user_storefronts us ' +
    'JOIN users u ON u.id = us.user_id AND u.country_code = us.country_code ' +
    "WHERE us.country_code = ? AND us.store_slug = ? AND u.status = 'active' " +
    'AND u.deleted_at IS NULL',
  ).bind(country, slug).first<Row>() as Row | null;
  if (isObj(current) && cleanId(current.user_id)) {
    return json({
      country_code: country,
      seller_id: current.user_id,
      store_slug: slug,
      store_name: cleanStr(current.store_name, 120) || null,
      canonical_path: `/${country.toLowerCase()}/store/${encodeURIComponent(slug)}`,
      seller_path: `/seller/${current.user_id as string}`,
      redirected_from_old_slug: false,
    }, 200, publicCacheHeaders(country, explicit));
  }
  // Old slug: resolve to the seller's CURRENT slug (redirect target).
  let old: Row | null = null;
  try {
    old = await db.prepare(
      'SELECT h.user_id, us.store_slug AS current_slug FROM store_slug_history h ' +
      'LEFT JOIN user_storefronts us ON us.user_id = h.user_id ' +
      'AND us.country_code = h.country_code ' +
      'JOIN users u ON u.id = h.user_id AND u.country_code = h.country_code ' +
      "WHERE h.country_code = ? AND h.slug = ? AND u.status = 'active' " +
      'AND u.deleted_at IS NULL',
    ).bind(country, slug).first<Row>() as Row | null;
  } catch { old = null; }
  if (isObj(old) && cleanId(old.user_id)) {
    const cur = typeof old.current_slug === 'string' ? old.current_slug : null;
    return json({
      country_code: country,
      seller_id: old.user_id,
      store_slug: cur,
      canonical_path: cur ? `/${country.toLowerCase()}/store/${encodeURIComponent(cur)}` : null,
      seller_path: `/seller/${old.user_id as string}`,
      redirected_from_old_slug: true,
    }, 200, publicCacheHeaders(country, explicit));
  }
  return notFound();
}

async function storeShare(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/seller/store-share');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  const country = actor.user.country_code;
  const row = await actor.db.prepare(
    'SELECT store_name, store_slug FROM user_storefronts ' +
    'WHERE user_id = ? AND country_code = ?',
  ).bind(actor.user.id, country).first<Row>() as Row | null;
  const slug = isObj(row) && typeof row.store_slug === 'string' &&
    /^[\p{L}\p{N}][\p{L}\p{N}_-]{1,119}$/u.test(row.store_slug)
    ? row.store_slug : null;
  const path = slug
    ? `/${country.toLowerCase()}/store/${encodeURIComponent(slug)}`
    : `/seller/${actor.user.id}`;
  const origin = new URL(request.url).origin;
  const shareUrl = `${origin}${path}`;
  return jsonNoStore({
    country_code: country,
    seller_id: actor.user.id,
    store_name: isObj(row) ? cleanStr(row.store_name, 120) || null : null,
    store_slug: slug,
    path,
    url: shareUrl,
    qr_payload: shareUrl,
    note_ar: slug
      ? 'رابط متجرك الدائم — اطبع رمز QR وشاركه مجانًا'
      : 'أكمل إعدادات المتجر ليحصل على رابط باسم خاص ورمز QR',
  });
}

// --- Import runs -------------------------------------------------------------
async function importRuns(
  request: Request, env: Env, url: URL,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', '/api/seller/import-runs');
  if (!isActor(actor)) return actor.error;
  const guard = guardQuery(actor, url);
  if (guard) return guard;
  let rows: Row[];
  try {
    rows = rowsOf(await actor.db.prepare(
      'SELECT id, mode, total, valid, invalid, created_n, updated_n, ' +
      'deleted_n, rejected_n, created_at FROM seller_import_runs ' +
      'WHERE country_code = ? AND seller_id = ? ' +
      'ORDER BY created_at DESC LIMIT 50',
    ).bind(actor.user.country_code, actor.user.id).all());
  } catch { return migrationRequired(); }
  return jsonNoStore({
    country_code: actor.user.country_code,
    items: rows.map((r) => ({
      id: r.id, mode: r.mode, total: intOf(r.total),
      valid: intOf(r.valid), invalid: intOf(r.invalid),
      created: intOf(r.created_n), updated: intOf(r.updated_n),
      deleted: intOf(r.deleted_n), rejected: intOf(r.rejected_n),
      created_at: typeof r.created_at === 'number' ? iso(r.created_at) : null,
      report_path: `/api/seller/import-runs/${r.id as string}/report`,
    })),
    template_csv:
      'external_id,title,description,price,category,subcategory,city,district,images\n' +
      'SKU-1,عنوان الإعلان,وصف تفصيلي للحالة والمواصفات,1000,cars,,cairo,,"https://example.com/1.jpg|https://example.com/2.jpg"',
    note_ar: 'حتى 200 صف في المرة؛ الصور روابط HTTPS وتظهر بعد إشراف الإعلان؛ التقرير يحفظ أخطاء كل صف',
  });
}

async function importRunReport(
  request: Request, env: Env, id: string,
): Promise<Response> {
  const actor = await requireActor(
    request, env, 'personal', `/api/seller/import-runs/${id}/report`);
  if (!isActor(actor)) return actor.error;
  let row: Row | null = null;
  try {
    row = await actor.db.prepare(
      'SELECT id, mode, total, valid, invalid, created_n, updated_n, ' +
      'deleted_n, rejected_n, report_json, created_at FROM seller_import_runs ' +
      'WHERE id = ? AND country_code = ? AND seller_id = ?',
    ).bind(id, actor.user.country_code, actor.user.id)
      .first<Row>() as Row | null;
  } catch { return migrationRequired(); }
  if (!isObj(row)) {
    return errorJson(404, 'import_run_not_found', 'import_run_not_found');
  }
  let report: unknown = [];
  try { report = JSON.parse(String(row.report_json ?? '[]')); } catch { report = []; }
  return jsonNoStore({
    id: row.id, mode: row.mode, total: intOf(row.total),
    valid: intOf(row.valid), invalid: intOf(row.invalid),
    created: intOf(row.created_n), updated: intOf(row.updated_n),
    deleted: intOf(row.deleted_n), rejected: intOf(row.rejected_n),
    created_at: typeof row.created_at === 'number' ? iso(row.created_at) : null,
    rows: Array.isArray(report) ? report.slice(0, 200) : [],
  });
}

// --- Dispatcher ---------------------------------------------------------------
export async function handleS20Route(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  try {
    return await dispatch(request, env, url);
  } catch {
    return internalError();
  }
}

async function dispatch(
  request: Request, env: Env, url: URL,
): Promise<Response | null> {
  const { pathname } = url;
  const rawMethod = request.method.toUpperCase();
  const method = rawMethod === 'HEAD' ? 'GET' : rawMethod;
  const gated = economyGate(pathname);
  if (gated) return gated;
  const route = (
    path: string, methods: string[],
    fn: () => Promise<Response>,
  ): Promise<Response> | null => {
    if (pathname !== path) return null;
    if (!methods.includes(method)) return Promise.resolve(methodNotAllowed(methods));
    return fn();
  };
  let out: Promise<Response> | null;
  out = route('/api/seller/leads', ['GET'],
    () => sellerLeads(request, env, url));
  if (out) return out;
  out = route('/api/seller/leads/state', ['PUT'],
    () => leadState(request, env));
  if (out) return out;
  out = route('/api/seller/conversion', ['GET'],
    () => sellerConversion(request, env, url));
  if (out) return out;
  out = route('/api/seller/quality', ['GET'],
    () => sellerQuality(request, env, url));
  if (out) return out;
  out = route('/api/seller/bulk-renew', ['POST'],
    () => bulkRenew(request, env));
  if (out) return out;
  out = route('/api/seller/scheduled-renews', ['GET'],
    () => listScheduledRenews(request, env, url));
  if (out) return out;
  out = route('/api/seller/team', ['GET'],
    () => teamList(request, env, url));
  if (out) return out;
  out = route('/api/seller/team/invite', ['POST'],
    () => teamInvite(request, env));
  if (out) return out;
  out = route('/api/seller/team/accept', ['POST'],
    () => teamAccept(request, env));
  if (out) return out;
  out = route('/api/seller/team/audit', ['GET'],
    () => teamAudit(request, env, url));
  if (out) return out;
  out = route('/api/seller/store-share', ['GET'],
    () => storeShare(request, env, url));
  if (out) return out;
  out = route('/api/seller/import-runs', ['GET'],
    () => importRuns(request, env, url));
  if (out) return out;
  const cancel = pathname.match(/^\/api\/seller\/scheduled-renew\/([^/]+)$/);
  if (cancel) {
    if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
    const id = safeDecodeId(cancel[1]!);
    if (!id) {
      return errorJson(404, 'scheduled_renew_not_found',
        'scheduled_renew_not_found');
    }
    return cancelScheduledRenew(request, env, id);
  }
  const teamMember = pathname.match(/^\/api\/seller\/team\/([^/]+)$/);
  if (teamMember && !['invite', 'accept', 'audit'].includes(teamMember[1]!)) {
    if (method !== 'PUT' && method !== 'DELETE') {
      return methodNotAllowed(['PUT', 'DELETE']);
    }
    const id = safeDecodeId(teamMember[1]!);
    if (!id) return errorJson(404, 'member_not_found', 'member_not_found');
    return teamUpdate(request, env, id, method);
  }
  const report = pathname.match(/^\/api\/seller\/import-runs\/([^/]+)\/report$/);
  if (report) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const id = safeDecodeId(report[1]!);
    if (!id) {
      return errorJson(404, 'import_run_not_found', 'import_run_not_found');
    }
    return importRunReport(request, env, id);
  }
  const store = pathname.match(/^\/api\/stores\/([^/]+)$/);
  if (store) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    let slug = '';
    try { slug = decodeURIComponent(store[1]!).toLowerCase(); } catch { slug = ''; }
    return resolveStoreSlug(request, env, url, slug);
  }
  return null;
}
