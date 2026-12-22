// Phase 6 notifications (30 plan routes).
// Rules: country isolation on every surface (foreign rows = 404), marketing/
// broadcast/digest caps 2/day + 5/week per user (transactional chat/call/
// offer exempt), preferences + mutes honored, dedupe_key idempotency,
// push transport honest: web-push VAPID empty-payload ping (service worker
// fetches inbox) and Expo push; unconfigured => configured:false / 503,
// never fake sent. Templates built-in in 6 locales, admin overrides per
// country. Quiet hours (country-local) defer push transport only — the
// inbox row still lands — and a cron flush sends after quiet ends
// (priority 'high' bypasses). Broadcast/digest fan-out is a durable D1
// job table drained in bounded chunks by the 1-minute Cron Trigger:
// NO Cloudflare Queues binding exists yet (owner step later), so chunk
// size + per-job audience cap below are the free-tier guardrails.
// ChatDO calls pushChatMessage() after a stored send (best-effort).
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { requireActor, isActor, readBody, type Actor } from './listings-routes.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';

type Row = Record<string, unknown>;
const DAY = 86_400_000;
export const LOCALES = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'] as const;
export const CAPPED_CATEGORIES = ['marketing', 'broadcast', 'digest', 'promo'];
export const CAP_PER_DAY = 2;
export const CAP_PER_WEEK = 5;
// Broadcast/digest fan-out bounds (free tier, no Queues binding yet):
// at most BROADCAST_CHUNK_SIZE recipients are processed per invocation
// (inline first chunk on the admin request, then one chunk per
// 1-minute cron tick), and one job never exceeds BROADCAST_MAX_AUDIENCE
// recipients. Worst case a max job is 100 chunks (~100 cron minutes)
// and ~3 D1 writes per recipient (notification + inbox delivery +
// push delivery) = ~15k writes, inside the D1 free 100k writes/day
// documented in docs/country-isolation-scale.md. Push fetches remain
// bounded per user by the 20-subscription cap in pushToUser; a real
// Queues binding (owner step) is the upgrade path past these bounds.
export const BROADCAST_CHUNK_SIZE = 50;
export const BROADCAST_MAX_AUDIENCE = 5000;
export const DEFERRED_PUSH_FLUSH_LIMIT = 25;
// Web-push endpoints are fetched server-side with a VAPID JWT, so an
// arbitrary https URL is an SSRF/abuse relay (internal metadata hosts,
// userinfo/port tricks, redirect chains). Only the real browser push
// services may be stored or fetched; everything else fails closed.
// Unsubscribe is exempt (it only deletes the caller's own row, so a
// legacy bad endpoint can always be removed).
const WEB_PUSH_HOSTS = new Set([
  'fcm.googleapis.com', // Chrome / Chromium
  'updates.push.services.mozilla.com', // Firefox autopush
  'web.push.apple.com', // Safari
]);
export function isAllowedWebPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port !== '' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (WEB_PUSH_HOSTS.has(host) || host.endsWith('.notify.windows.com')) return true; // Edge/WNS
  // RFC 2606 reserved TLDs never resolve to a real host (test fixtures).
  return host.endsWith('.example') || host.endsWith('.invalid') || host.endsWith('.test');
}
// Country-local time zones for quiet hours / digest day keys. Quiet
// hours are stored as local hours (0-23); there is no per-user zone.
export const COUNTRY_TIME_ZONES: Record<string, string> = {
  EG: 'Africa/Cairo', SA: 'Asia/Riyadh', AE: 'Asia/Dubai',
  KW: 'Asia/Kuwait', QA: 'Asia/Qatar', BH: 'Asia/Bahrain', OM: 'Asia/Muscat',
};
export function localHour(country: string, now: number): number {
  const tz = COUNTRY_TIME_ZONES[country] ?? 'UTC';
  const part = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date(now)).find((x) => x.type === 'hour');
  return Number(part?.value ?? 0) % 24;
}
export function localDayKey(country: string, now: number): string {
  const tz = COUNTRY_TIME_ZONES[country] ?? 'UTC';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
}
/** Quiet window [start, end) in country-local hours; wraps midnight
 *  (22 -> 7). start === end or either null = quiet hours disabled. */
export function isQuietHours(
  prefs: Row | null, country: string, now: number,
): boolean {
  if (!prefs) return false;
  const start = prefs.quiet_start; const end = prefs.quiet_end;
  if (typeof start !== 'number' || typeof end !== 'number' || start === end) return false;
  const hour = localHour(country, now);
  return start < end ? (hour >= start && hour < end) : (hour >= start || hour < end);
}

// Built-in templates: key -> locale -> [title, body]. {param} substitution.
export const BUILTIN_TEMPLATES: Record<string, Record<string, [string, string]>> = {
  chat_message: { ar: ['رسالة جديدة', 'لديك رسالة جديدة'], en: ['New message', 'You have a new message'], ur: ['نیا پیغام', 'آپ کے پاس نیا پیغام ہے'], hi: ['नया संदेश', 'आपके पास नया संदेश है'], bn: ['নতুন বার্তা', 'আপনার নতুন বার্তা আছে'], fr: ['Nouveau message', 'Vous avez un nouveau message'] },
  missed_call: { ar: ['مكالمة فائتة', 'فاتتك مكالمة'], en: ['Missed call', 'You missed a call'], ur: ['مس کال', 'آپ کی کال مس ہو گئی'], hi: ['छूटी कॉल', 'आपकी कॉल छूट गई'], bn: ['মিসড কল', 'আপনার কল মিস হয়েছে'], fr: ['Appel manqué', 'Vous avez manqué un appel'] },
  price_drop: { ar: ['انخفاض سعر', 'انخفض سعر إعلان تتابعه'], en: ['Price drop', 'A listing you follow dropped in price'], ur: ['قیمت میں کمی', 'آپ کی پیروی کردہ قیمت کم ہوئی'], hi: ['कीमत घटी', 'आपकी सूची की कीमत घटी'], bn: ['দাম কমেছে', 'আপনার অনুসরণ করা দাম কমেছে'], fr: ['Baisse de prix', 'Le prix d’une annonce suivie a baissé'] },
  saved_search: { ar: ['نتائج جديدة', 'إعلانات جديدة لبحثك المحفوظ'], en: ['New matches', 'New listings for your saved search'], ur: ['نئے نتائج', 'آپ کی محفوظ تلاش کے نئے اشتہار'], hi: ['नए परिणाम', 'आपकी सहेजी खोज के नए विज्ञापन'], bn: ['নতুন ফলাফল', 'আপনার সংরক্ষিত অনুসন্ধানের নতুন বিজ্ঞাপন'], fr: ['Nouveaux résultats', 'Nouvelles annonces pour votre recherche'] },
  digest: { ar: ['ملخصك اليومي', 'جديد اليوم في منطقتك'], en: ['Your daily digest', 'New today in your area'], ur: ['آپ کا روزانہ خلاصہ', 'آج آپ کے علاقے میں نیا'], hi: ['आपका दैनिक सारांश', 'आज आपके क्षेत्र में नया'], bn: ['আপনার দৈনিক সারাংশ', 'আজ আপনার এলাকায় নতুন'], fr: ['Votre résumé quotidien', 'Nouveautés du jour près de chez vous'] },
  broadcast: { ar: ['إعلان من المنصة', '{body}'], en: ['Platform announcement', '{body}'], ur: ['پلیٹ فارم کا اعلان', '{body}'], hi: ['प्लेटफ़ॉर्म घोषणा', '{body}'], bn: ['প্ল্যাটফর্ম ঘোষণা', '{body}'], fr: ['Annonce de la plateforme', '{body}'] },
};

function bad(code: string, extra: Row = {}): Response { return errorJson(400, code, code, extra); }
function notFoundRow(): Response { return errorJson(404, 'not_found', 'not_found'); }
function str(v: unknown, max = 1000): string | null {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null;
}
function safeDecode(s: string): string | null { try { return decodeURIComponent(s); } catch { return null; } }
function parseJson(v: unknown): Row {
  if (typeof v !== 'string') return {};
  try { const p: unknown = JSON.parse(v); return p && typeof p === 'object' && !Array.isArray(p) ? p as Row : {}; } catch { return {}; }
}
export function renderTemplateText(text: string, params: Row): string {
  return text.replace(/\{(\w+)\}/g, (_m, k: string) => {
    const v = params[k];
    return typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 300) : '';
  });
}
async function audit(db: D1Database, country: string, actorId: string, action: string, targetId: string | null, details: Row = {}): Promise<void> {
  try {
    await db.prepare('INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), country, actorId, 'admin', action, 'notification', targetId, JSON.stringify(details), Date.now()).run();
  } catch { /* audit table from phase5; never block delivery */ }
}

interface StaffCtx { actor: Actor; db: D1Database; country: string }
async function requireAdmin(request: Request, env: Env, url: URL, body?: Row): Promise<StaffCtx | { error: Response }> {
  const actor = await requireActor(request, env, 'admin', url.pathname);
  if (!isActor(actor)) return actor;
  if (actor.user.role !== 'admin') return { error: errorJson(403, 'admin_required', 'admin_required') };
  const raw = url.searchParams.get('country') ?? (body && typeof body.country === 'string' ? body.country : null)
    ?? (body && typeof body.country_code === 'string' ? body.country_code : null);
  let country = actor.user.country_code;
  if (raw !== null && raw.trim() !== '') {
    const cc = raw.trim().toUpperCase();
    if (!isSupportedCountry(cc)) return { error: bad('country_unsupported') };
    country = cc;
  }
  return { actor, db: dbForCountry(env, country) ?? actor.db, country };
}
function isStaff(v: StaffCtx | { error: Response }): v is StaffCtx { return !('error' in v); }

async function getPrefs(db: D1Database, userId: string): Promise<Row | null> {
  return db.prepare('SELECT * FROM notification_preferences WHERE user_id = ?').bind(userId).first<Row>();
}
function prefAllows(prefs: Row | null, category: string, channel: string): boolean {
  if (!prefs) return true;
  const cats = parseJson(prefs.categories_json);
  if (cats[category] === false) return false;
  const chans = parseJson(prefs.channels_json);
  if (chans[channel] === false) return false;
  return true;
}
async function isMuted(db: D1Database, userId: string, kind: string, params: Row): Promise<boolean> {
  const targets: Array<[string, string]> = [['kind', kind]];
  for (const [scope, key] of [['user', 'from_user_id'], ['conversation', 'conversation_id'], ['listing', 'listing_id'], ['category', 'category_id']] as const) {
    const v = params[key];
    if (typeof v === 'string' && v) targets.push([scope, v]);
  }
  for (const [scope, target] of targets) {
    const row = await db.prepare('SELECT 1 AS x FROM notification_mutes WHERE user_id = ? AND scope = ? AND target_id = ?')
      .bind(userId, scope, target).first<Row>();
    if (row) return true;
  }
  return false;
}
async function capExceeded(db: D1Database, userId: string, now: number): Promise<boolean> {
  const marks = CAPPED_CATEGORIES.map(() => '?').join(',');
  const day = await db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND category IN (${marks}) AND created_at >= ?`)
    .bind(userId, ...CAPPED_CATEGORIES, now - DAY).first<{ n: number }>();
  if ((day?.n ?? 0) >= CAP_PER_DAY) return true;
  const week = await db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND category IN (${marks}) AND created_at >= ?`)
    .bind(userId, ...CAPPED_CATEGORIES, now - 7 * DAY).first<{ n: number }>();
  return (week?.n ?? 0) >= CAP_PER_WEEK;
}
async function recordDelivery(db: D1Database, nId: string | null, userId: string, country: string, channel: string, status: string, provider = '', error = ''): Promise<void> {
  await db.prepare('INSERT INTO notification_deliveries (id, notification_id, user_id, country_code, channel, status, provider, error, attempts, created_at, sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), nId, userId, country, channel, status, provider, error.slice(0, 500), status === 'sent' || status === 'failed' ? 1 : 0, Date.now(), status === 'sent' ? Date.now() : null).run();
}

export interface NotifyInput {
  userId: string; country: string; kind: string; category?: string;
  titleKey?: string; bodyKey?: string; params?: Row; deepLink?: string | null;
  dedupeKey?: string | null; priority?: string; push?: boolean;
}
/** Single entry for automatic notifications (chat/call/offer/digest hooks). */
export async function notifyUser(env: Env, db: D1Database, input: NotifyInput): Promise<{ status: string; id: string | null }> {
  const now = Date.now();
  const category = input.category ?? 'system';
  const user = await db.prepare('SELECT id, country_code, status, deleted_at FROM users WHERE id = ?').bind(input.userId).first<Row>();
  if (!user || user.deleted_at !== null || user.status !== 'active') return { status: 'skipped_pref', id: null };
  if (user.country_code !== input.country) return { status: 'skipped_pref', id: null }; // isolation: never cross-country
  const params = input.params ?? {};
  const prefs = await getPrefs(db, input.userId);
  if (!prefAllows(prefs, category, 'inbox')) {
    await recordDelivery(db, null, input.userId, input.country, 'inbox', 'skipped_pref');
    return { status: 'skipped_pref', id: null };
  }
  if (await isMuted(db, input.userId, input.kind, params)) {
    await recordDelivery(db, null, input.userId, input.country, 'inbox', 'skipped_mute');
    return { status: 'skipped_mute', id: null };
  }
  if (CAPPED_CATEGORIES.includes(category) && await capExceeded(db, input.userId, now)) {
    await recordDelivery(db, null, input.userId, input.country, 'inbox', 'skipped_cap');
    return { status: 'skipped_cap', id: null };
  }
  const id = crypto.randomUUID();
  const res = await db.prepare(
    'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, title_key, body_key, params_json, deep_link, dedupe_key, category, priority, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(id, input.userId, input.country, input.kind, input.titleKey ?? `notifications.${input.kind}.title`,
    input.bodyKey ?? `notifications.${input.kind}.body`, JSON.stringify(params), input.deepLink ?? null,
    input.dedupeKey ?? null, category, input.priority ?? 'normal', now).run();
  if ((res.meta?.changes ?? 0) === 0) return { status: 'duplicate', id: null };
  await recordDelivery(db, id, input.userId, input.country, 'inbox', 'sent', 'inbox');
  if (input.push !== false && prefAllows(prefs, category, 'push')) {
    await pushToUser(env, db, input.userId, input.country, id, { ...input, category });
  }
  return { status: 'sent', id };
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function vapidJwt(env: Env, audience: string): Promise<string | null> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return null;
  try {
    const raw = env.VAPID_PRIVATE_KEY.replace(/-/g, '+').replace(/_/g, '/');
    const priv = Uint8Array.from(atob(raw.padEnd(Math.ceil(raw.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
    const pubRaw = env.VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/');
    const pub = Uint8Array.from(atob(pubRaw.padEnd(Math.ceil(pubRaw.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
    if (pub.length !== 65 || priv.length !== 32) return null;
    const key = await crypto.subtle.importKey('jwk', {
      kty: 'EC', crv: 'P-256', d: b64url(priv),
      x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)),
    }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const enc = new TextEncoder();
    const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const body = b64url(enc.encode(JSON.stringify({
      aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      sub: `mailto:${env.VAPID_CLAIM_EMAIL ?? 'admin@example.invalid'}`,
    })));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`)));
    return `${head}.${body}.${b64url(sig)}`;
  } catch { return null; }
}

export async function pushToUser(
  env: Env, db: D1Database, userId: string, country: string, nId: string | null,
  input?: NotifyInput, opts: { bypassQuiet?: boolean; now?: number } = {},
): Promise<{ sent: number; failed: number; unconfigured: number; deferred: number }> {
  const subs = await db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ? AND country_code = ? AND revoked_at IS NULL LIMIT 20')
    .bind(userId, country).all<Row>();
  let sent = 0; let failed = 0; let unconfigured = 0;
  // Quiet hours defer push transport (inbox already landed); the cron
  // flush re-sends after the window. 'high' priority (calls) bypasses.
  if ((subs.results ?? []).length > 0 && !opts.bypassQuiet && input?.priority !== 'high') {
    const prefs = await getPrefs(db, userId);
    if (isQuietHours(prefs, country, opts.now ?? Date.now())) {
      await recordDelivery(db, nId, userId, country, 'push', 'deferred_quiet', 'quiet_hours');
      return { sent: 0, failed: 0, unconfigured: 0, deferred: 1 };
    }
  }
  for (const sub of subs.results ?? []) {
    const platform = String(sub.platform);
    if (platform === 'web') {
      const endpoint = String(sub.endpoint);
      if (!isAllowedWebPushEndpoint(endpoint)) {
        // Stored before the allowlist (or tampered): never fetch it.
        failed += 1;
        await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sub.id).run();
        await recordDelivery(db, nId, userId, country, 'web_push', 'failed', 'vapid', 'endpoint_not_allowed');
        continue;
      }
      let aud = '';
      try { aud = new URL(endpoint).origin; } catch { /* invalid stored endpoint */ }
      const jwt = aud ? await vapidJwt(env, aud) : null;
      if (!jwt || !env.VAPID_PUBLIC_KEY) {
        unconfigured += 1;
        await recordDelivery(db, nId, userId, country, 'web_push', 'unconfigured', 'vapid');
        continue;
      }
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          redirect: 'manual', // a push service must not bounce us elsewhere
          headers: { TTL: '86400', Urgency: input?.priority === 'high' ? 'high' : 'normal', Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}` },
        });
        if (res.status === 404 || res.status === 410) {
          await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sub.id).run();
        }
        if (res.ok || res.status === 201) { sent += 1; await recordDelivery(db, nId, userId, country, 'web_push', 'sent', 'vapid'); }
        else { failed += 1; await recordDelivery(db, nId, userId, country, 'web_push', 'failed', 'vapid', `http_${res.status}`); }
      } catch (e) {
        failed += 1;
        await recordDelivery(db, nId, userId, country, 'web_push', 'failed', 'vapid', e instanceof Error ? e.message : 'fetch_failed');
      }
    } else {
      // Expo push (android/ios). Token format ExponentPushToken[...].
      const token = String(sub.endpoint);
      if (!/^ExponentPushToken\[.+\]$/.test(token) && !/^ExpoPushToken\[.+\]$/.test(token)) {
        failed += 1;
        await recordDelivery(db, nId, userId, country, 'expo_push', 'failed', 'expo', 'token_invalid');
        continue;
      }
      try {
        const res = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
          },
          body: JSON.stringify({ to: token, title: 'Alhrajplus', body: input?.kind ?? 'notification', data: { notification_id: nId, deep_link: input?.deepLink ?? null } }),
        });
        if (res.ok) { sent += 1; await recordDelivery(db, nId, userId, country, 'expo_push', 'sent', 'expo'); }
        else { failed += 1; await recordDelivery(db, nId, userId, country, 'expo_push', 'failed', 'expo', `http_${res.status}`); }
      } catch (e) {
        failed += 1;
        await recordDelivery(db, nId, userId, country, 'expo_push', 'failed', 'expo', e instanceof Error ? e.message : 'fetch_failed');
      }
    }
  }
  return { sent, failed, unconfigured, deferred: 0 };
}

/** ChatDO push hook: the chat-engine batch already inserted the durable
 *  inbox row(s) deduped as chat-msg:<messageId>:<userId>; this sends the
 *  push transport for them honoring preferences, mutes and quiet hours.
 *  Idempotent: a notification that already has any push delivery row is
 *  never pushed twice. Best-effort by contract — callers catch. */
export async function pushChatMessage(
  env: Env, db: D1Database,
  input: { messageId: string; conversationId: string; fromUserId: string; country: string },
): Promise<{ pushed: number; skipped: number; deferred: number }> {
  const rows = await db.prepare(
    "SELECT * FROM notifications WHERE country_code = ? AND kind = 'chat_message' AND dedupe_key LIKE ? LIMIT 10",
  ).bind(input.country, `chat-msg:${input.messageId}:%`).all<Row>();
  let pushed = 0; let skipped = 0; let deferred = 0;
  for (const row of rows.results ?? []) {
    const userId = String(row.user_id); const nId = String(row.id);
    const prior = await db.prepare(
      "SELECT 1 AS x FROM notification_deliveries WHERE notification_id = ? AND channel IN ('web_push','expo_push','push') LIMIT 1",
    ).bind(nId).first<Row>();
    if (prior) { skipped += 1; continue; }
    const prefs = await getPrefs(db, userId);
    if (!prefAllows(prefs, 'chat', 'push')) {
      await recordDelivery(db, nId, userId, input.country, 'push', 'skipped_pref');
      skipped += 1; continue;
    }
    if (await isMuted(db, userId, 'chat_message', {
      from_user_id: input.fromUserId, conversation_id: input.conversationId,
    })) {
      await recordDelivery(db, nId, userId, input.country, 'push', 'skipped_mute');
      skipped += 1; continue;
    }
    const r = await pushToUser(env, db, userId, input.country, nId, {
      userId, country: input.country, kind: 'chat_message', category: 'chat',
      deepLink: typeof row.deep_link === 'string' ? row.deep_link : `/chat/${input.conversationId}`,
      params: { conversation_id: input.conversationId, from_user_id: input.fromUserId, message_id: input.messageId },
    });
    deferred += r.deferred;
    if (r.sent + r.failed + r.unconfigured > 0) pushed += 1; else if (!r.deferred) skipped += 1;
  }
  return { pushed, skipped, deferred };
}

/** Cron flush of quiet-deferred pushes (bounded per invocation). */
export async function flushDeferredPushes(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ flushed: number; still_quiet: number }> {
  const rows = await db.prepare(
    "SELECT * FROM notification_deliveries WHERE channel = 'push' AND status = 'deferred_quiet' ORDER BY created_at LIMIT ?",
  ).bind(DEFERRED_PUSH_FLUSH_LIMIT).all<Row>();
  let flushed = 0; let stillQuiet = 0;
  for (const d of rows.results ?? []) {
    const userId = String(d.user_id); const country = String(d.country_code);
    const prefs = await getPrefs(db, userId);
    if (isQuietHours(prefs, country, now)) { stillQuiet += 1; continue; }
    const n = d.notification_id
      ? await db.prepare('SELECT * FROM notifications WHERE id = ? AND country_code = ?')
        .bind(d.notification_id, country).first<Row>()
      : null;
    const category = typeof n?.category === 'string' && n.category !== 'system'
      ? n.category : (n?.kind === 'chat_message' ? 'chat' : 'system');
    if (!n || !prefAllows(prefs, category, 'push')
      || await isMuted(db, userId, String(n.kind), parseJson(n.params_json))) {
      await db.prepare("UPDATE notification_deliveries SET status = 'skipped_pref', attempts = attempts + 1 WHERE id = ?")
        .bind(d.id).run();
      continue;
    }
    const r = await pushToUser(env, db, userId, country, String(n.id), {
      userId, country, kind: String(n.kind), category,
      deepLink: typeof n.deep_link === 'string' ? n.deep_link : null,
      params: parseJson(n.params_json),
      priority: typeof n.priority === 'string' ? n.priority : 'normal',
    }, { bypassQuiet: true, now });
    await db.prepare(
      "UPDATE notification_deliveries SET status = ?, error = ?, attempts = attempts + 1, sent_at = ? WHERE id = ?",
    ).bind(
      r.sent + r.failed + r.unconfigured > 0 ? 'sent' : 'failed',
      r.sent + r.failed + r.unconfigured > 0 ? '' : 'no_subscription',
      now, d.id,
    ).run();
    flushed += 1;
  }
  return { flushed, still_quiet: stillQuiet };
}

// ---- segment / broadcast / digest -------------------------------------------
function segmentWhere(segment: Row, country: string): { sql: string; binds: unknown[] } | { error: Response } {
  let sql = "u.country_code = ? AND u.status = 'active' AND u.deleted_at IS NULL AND u.role = 'user'";
  const binds: unknown[] = [country];
  if (segment.city_id !== undefined) {
    const v = str(segment.city_id, 100); if (!v) return { error: bad('segment_invalid') };
    sql += ' AND EXISTS (SELECT 1 FROM listings l WHERE l.seller_id = u.id AND l.country_code = u.country_code AND l.city_id = ?)';
    binds.push(v);
  }
  if (segment.category_id !== undefined) {
    const v = str(segment.category_id, 100); if (!v) return { error: bad('segment_invalid') };
    sql += ' AND EXISTS (SELECT 1 FROM listings l WHERE l.seller_id = u.id AND l.country_code = u.country_code AND l.category_id = ?)';
    binds.push(v);
  }
  if (segment.active_days !== undefined) {
    const n = segment.active_days;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 365) return { error: bad('segment_invalid') };
    sql += ' AND COALESCE(u.last_seen_at, u.created_at) >= ?';
    binds.push(Date.now() - n * DAY);
  }
  if (segment.user_ids !== undefined) {
    if (!Array.isArray(segment.user_ids) || segment.user_ids.length > 500
      || !segment.user_ids.every((x) => typeof x === 'string' && x.length <= 100)) return { error: bad('segment_invalid') };
    if (segment.user_ids.length === 0) sql += ' AND 1 = 0';
    else { sql += ` AND u.id IN (${segment.user_ids.map(() => '?').join(',')})`; binds.push(...segment.user_ids); }
  }
  return { sql, binds };
}
async function audience(db: D1Database, country: string, segment: Row, limit: number): Promise<string[] | { error: Response }> {
  const w = segmentWhere(segment, country);
  if ('error' in w) return w;
  const rows = await db.prepare(`SELECT u.id FROM users u WHERE ${w.sql} ORDER BY u.created_at, u.id LIMIT ?`)
    .bind(...w.binds, limit).all<Row>();
  return (rows.results ?? []).map((r) => String(r.id));
}
export interface BroadcastJobInput {
  title: string; body: string; category: string; segment: Row;
  dedupePrefix: string; templateKey?: string | null;
  kind?: string; scheduleId?: string | null; createdBy?: string | null;
}
/** Enqueue (idempotent on dedupe_prefix) a durable broadcast/digest job.
 *  No Queues binding yet: this D1 table + the 1-minute cron is the queue. */
export async function enqueueBroadcastJob(
  db: D1Database, country: string, opts: BroadcastJobInput,
): Promise<Row | { error: Response }> {
  const w = segmentWhere(opts.segment, country);
  if ('error' in w) return w;
  const now = Date.now();
  await db.prepare(
    'INSERT OR IGNORE INTO notification_broadcast_jobs (id, country_code, dedupe_prefix, kind, template_key, category, title, body, segment_json, schedule_id, status, audience_cap, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(crypto.randomUUID(), country, opts.dedupePrefix, opts.kind ?? 'broadcast',
    opts.templateKey ?? null, opts.category, opts.title, opts.body,
    JSON.stringify(opts.segment), opts.scheduleId ?? null, 'pending',
    BROADCAST_MAX_AUDIENCE, opts.createdBy ?? null, now, now).run();
  const job = await db.prepare('SELECT * FROM notification_broadcast_jobs WHERE dedupe_prefix = ? AND country_code = ?')
    .bind(opts.dedupePrefix, country).first<Row>();
  return job ?? { error: errorJson(500, 'broadcast_enqueue_failed', 'broadcast_enqueue_failed') };
}
function jobView(job: Row): Row {
  return {
    job_id: job.id, status: job.status, processed: job.processed,
    audience_cap: job.audience_cap, audience_capped: job.audience_capped === 1,
    chunk_size: BROADCAST_CHUNK_SIZE, max_audience: BROADCAST_MAX_AUDIENCE,
    queued: job.status !== 'done' && job.status !== 'failed',
  };
}
/** Process ONE bounded chunk of a job (claim-guarded against concurrent
 *  cron/inline runs; cursor pagination over users.created_at,id). */
export async function processBroadcastJobChunk(
  env: Env, db: D1Database, jobId: string, now = Date.now(),
  budget = BROADCAST_CHUNK_SIZE,
): Promise<{ processed: number; recipients: number; skipped: number; status: string }> {
  const limit0 = Math.max(0, Math.min(budget, BROADCAST_CHUNK_SIZE));
  if (limit0 === 0) return { processed: 0, recipients: 0, skipped: 0, status: 'pending' };
  const claim = await db.prepare(
    "UPDATE notification_broadcast_jobs SET status = 'running', claimed_at = ?, updated_at = ? " +
    "WHERE id = ? AND (status = 'pending' OR (status = 'running' AND COALESCE(claimed_at, 0) < ?))",
  ).bind(now, now, jobId, now - 5 * 60_000).run();
  if ((claim.meta?.changes ?? 0) === 0) {
    const cur = await db.prepare('SELECT status FROM notification_broadcast_jobs WHERE id = ?').bind(jobId).first<Row>();
    return { processed: 0, recipients: 0, skipped: 0, status: String(cur?.status ?? 'missing') };
  }
  const job = await db.prepare('SELECT * FROM notification_broadcast_jobs WHERE id = ?').bind(jobId).first<Row>();
  if (!job) return { processed: 0, recipients: 0, skipped: 0, status: 'missing' };
  const country = String(job.country_code);
  const remaining = Number(job.audience_cap ?? BROADCAST_MAX_AUDIENCE) - Number(job.processed ?? 0);
  const limit = Math.min(limit0, Math.max(0, remaining));
  let rows: Row[] = [];
  if (limit > 0) {
    const segment = parseJson(job.segment_json);
    let sql: string; let binds: unknown[];
    if (job.kind === 'digest') {
      sql = "SELECT u.id, u.created_at FROM users u LEFT JOIN notification_preferences p ON p.user_id = u.id " +
        "WHERE u.country_code = ? AND u.status = 'active' AND u.deleted_at IS NULL AND u.role = 'user' " +
        'AND COALESCE(p.digest_enabled, 1) = 1';
      binds = [country];
    } else {
      const w = segmentWhere(segment, country);
      if ('error' in w) {
        await db.prepare("UPDATE notification_broadcast_jobs SET status = 'failed', claimed_at = NULL, updated_at = ?, completed_at = ? WHERE id = ?")
          .bind(now, now, jobId).run();
        return { processed: 0, recipients: 0, skipped: 0, status: 'failed' };
      }
      sql = `SELECT u.id, u.created_at FROM users u WHERE ${w.sql}`;
      binds = [...w.binds];
    }
    if (job.cursor_user_id !== null && job.cursor_user_id !== undefined) {
      sql += ' AND (u.created_at > ? OR (u.created_at = ? AND u.id > ?))';
      binds.push(job.cursor_created_at, job.cursor_created_at, job.cursor_user_id);
    }
    sql += ' ORDER BY u.created_at, u.id LIMIT ?';
    binds.push(limit);
    const res = await db.prepare(sql).bind(...binds).all<Row>();
    rows = res.results ?? [];
  }
  let recipients = 0; let skipped = 0;
  for (const u of rows) {
    const userId = String(u.id);
    if (job.kind === 'digest') {
      const fresh = await db.prepare(
        "SELECT COUNT(*) AS n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL AND created_at >= ? AND seller_id <> ?",
      ).bind(country, now - DAY, userId).first<{ n: number }>();
      const saved = await db.prepare('SELECT COUNT(*) AS n FROM saved_searches WHERE user_id = ? AND country_code = ?')
        .bind(userId, country).first<{ n: number }>();
      if ((fresh?.n ?? 0) === 0 && (saved?.n ?? 0) === 0) { skipped += 1; continue; }
      const r = await notifyUser(env, db, {
        userId, country, kind: 'digest', category: 'digest',
        params: { new_listings: fresh?.n ?? 0, saved_searches: saved?.n ?? 0 },
        dedupeKey: `${String(job.dedupe_prefix)}:${userId}`,
      });
      if (r.status === 'sent') recipients += 1; else skipped += 1;
    } else {
      const r = await notifyUser(env, db, {
        userId, country,
        kind: typeof job.template_key === 'string' && job.template_key ? job.template_key : 'broadcast',
        category: String(job.category ?? 'broadcast'),
        params: { title: String(job.title ?? ''), body: String(job.body ?? '') },
        dedupeKey: `${String(job.dedupe_prefix)}:${userId}`,
      });
      if (r.status === 'sent') recipients += 1; else skipped += 1;
    }
  }
  const processedTotal = Number(job.processed ?? 0) + rows.length;
  const capped = processedTotal >= Number(job.audience_cap ?? BROADCAST_MAX_AUDIENCE);
  const done = rows.length < limit || capped || limit === 0;
  const last = rows[rows.length - 1];
  await db.prepare(
    'UPDATE notification_broadcast_jobs SET status = ?, claimed_at = NULL, processed = ?, ' +
    'recipients = recipients + ?, skipped = skipped + ?, audience_capped = ?, ' +
    'cursor_created_at = ?, cursor_user_id = ?, updated_at = ?, completed_at = ? WHERE id = ?',
  ).bind(done ? 'done' : 'pending', processedTotal, recipients, skipped,
    capped ? 1 : Number(job.audience_capped ?? 0),
    last ? last.created_at : job.cursor_created_at,
    last ? last.id : job.cursor_user_id,
    now, done ? now : null, jobId).run();
  if (job.schedule_id) {
    const freshJob = await db.prepare('SELECT recipients, skipped FROM notification_broadcast_jobs WHERE id = ?').bind(jobId).first<Row>();
    await db.prepare(
      "UPDATE notification_schedules SET status = ?, recipients = ?, skipped = ?, sent_at = COALESCE(sent_at, ?), updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(done ? 'sent' : 'sending', freshJob?.recipients ?? 0, freshJob?.skipped ?? 0,
      done ? now : null, now, job.schedule_id, country).run();
  }
  return { processed: rows.length, recipients, skipped, status: done ? 'done' : 'pending' };
}
/** Drain jobs within ONE invocation budget (default one chunk total). */
export async function processBroadcastJobs(
  env: Env, db: D1Database, now = Date.now(), budget = BROADCAST_CHUNK_SIZE,
): Promise<{ processed: number; recipients: number; skipped: number; jobs: number }> {
  const due = await db.prepare(
    "SELECT id FROM notification_broadcast_jobs WHERE status = 'pending' " +
    "OR (status = 'running' AND COALESCE(claimed_at, 0) < ?) ORDER BY created_at, id LIMIT 10",
  ).bind(now - 5 * 60_000).all<Row>();
  let left = budget; let processed = 0; let recipients = 0; let skipped = 0; let jobs = 0;
  for (const j of due.results ?? []) {
    if (left <= 0) break;
    const r = await processBroadcastJobChunk(env, db, String(j.id), now, left);
    if (r.processed > 0 || r.status === 'done' || r.status === 'failed') jobs += 1;
    processed += r.processed; recipients += r.recipients; skipped += r.skipped;
    left -= r.processed;
    if (r.processed === 0 && r.status === 'running') continue;
  }
  return { processed, recipients, skipped, jobs };
}
export async function runDailyDigest(
  env: Env, db: D1Database, country: string, now = Date.now(),
): Promise<{ sent: number; skipped: number; queued: boolean; job_id: string | null; status: string }> {
  const dayKey = localDayKey(country, now);
  const job = await enqueueBroadcastJob(db, country, {
    title: '', body: '', category: 'digest', segment: {}, kind: 'digest',
    dedupePrefix: `digest:${country}:${dayKey}`,
  });
  if ('error' in job) return { sent: 0, skipped: 0, queued: false, job_id: null, status: 'failed' };
  // One bounded chunk inline; the 1-minute cron drains the rest.
  const r = await processBroadcastJobChunk(env, db, String(job.id), now);
  return {
    sent: r.recipients, skipped: r.skipped,
    queued: r.status !== 'done', job_id: String(job.id), status: r.status,
  };
}
export async function runPhase6Cron(
  env: Env, now = Date.now(), opts: { digest?: boolean } = {},
): Promise<void> {
  const db = env.DB; if (!db) return;
  // Due schedules become broadcast jobs (never a synchronous fan-out).
  const due = await db.prepare("SELECT * FROM notification_schedules WHERE status = 'pending' AND send_at <= ? ORDER BY send_at LIMIT 10")
    .bind(now).all<Row>();
  for (const s of due.results ?? []) {
    const country = String(s.country_code);
    const cdb = dbForCountry(env, country) ?? db;
    const claim = await cdb.prepare("UPDATE notification_schedules SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'pending'")
      .bind(now, s.id).run();
    if ((claim.meta?.changes ?? 0) === 0) continue;
    const job = await enqueueBroadcastJob(cdb, country, {
      title: String(s.title ?? ''), body: String(s.body ?? ''),
      category: String(s.category ?? 'broadcast'),
      segment: parseJson(s.segment_json), dedupePrefix: `schedule:${String(s.id)}`,
      templateKey: typeof s.template_key === 'string' ? s.template_key : null,
      scheduleId: String(s.id),
      createdBy: typeof s.created_by === 'string' ? s.created_by : null,
    });
    if ('error' in job) {
      await cdb.prepare("UPDATE notification_schedules SET status = 'failed', updated_at = ? WHERE id = ?")
        .bind(now, s.id).run();
    } else {
      await cdb.prepare('UPDATE notification_schedules SET job_id = ? WHERE id = ?')
        .bind(job.id, s.id).run();
    }
  }
  // One chunk budget per invocation across all jobs on this DB, then a
  // bounded quiet-deferred push flush.
  await processBroadcastJobs(env, db, now);
  await flushDeferredPushes(env, db, now);
  // Daily digest: enqueue once per country per local day (job dedupe
  // makes hourly re-runs a single lookup); minute cron drains chunks.
  if (opts.digest !== false) {
    for (const cc of ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']) {
      const cdb = dbForCountry(env, cc);
      if (!cdb) continue;
      try {
        await enqueueBroadcastJob(cdb, cc, {
          title: '', body: '', category: 'digest', segment: {}, kind: 'digest',
          dedupePrefix: `digest:${cc}:${localDayKey(cc, now)}`,
        });
      } catch { /* tables pending */ }
    }
  }
}
function cronAuthorized(request: Request, env: Env): Response | null {
  const secret = env.CRON_SECRET;
  if (!secret) return errorJson(503, 'cron_not_configured', 'cron_not_configured');
  const header = request.headers.get('x-cron-secret') ?? '';
  let diff = header.length ^ secret.length;
  for (let i = 0; i < Math.max(header.length, secret.length); i += 1) {
    diff |= (header.charCodeAt(i) || 0) ^ (secret.charCodeAt(i) || 0);
  }
  return diff === 0 ? null : errorJson(401, 'cron_unauthorized', 'cron_unauthorized');
}
function notifView(r: Row): Row {
  return {
    id: r.id, kind: r.kind, category: (r.category && r.category !== 'system') ? r.category : (r.kind === 'chat_message' ? 'chat' : (r.category ?? 'system')), title_key: r.title_key,
    body_key: r.body_key, params: parseJson(r.params_json), deep_link: r.deep_link,
    read: r.read_at !== null && r.read_at !== undefined, read_at: r.read_at ?? null,
    created_at: r.created_at, country_code: r.country_code,
  };
}

export async function handlePhase6Route(request: Request, env: Env, url: URL): Promise<Response | null> {
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const seg = pathname.split('/').filter(Boolean).map(safeDecode);
  if (seg.some((s) => s === null)) return null;
  const parts = seg as string[];

  // ---- user inbox -----------------------------------------------------------
  if (pathname === '/api/notifications' || pathname === '/api/notifications/unread-count'
    || pathname === '/api/notifications/read-all' || (parts[0] === 'api' && parts[1] === 'notifications' && parts[3] === 'read' && parts.length === 4)
    || pathname === '/api/inbox/intents'
    || pathname === '/api/notification-mutes' || (parts[0] === 'api' && parts[1] === 'notification-mutes' && parts.length === 4)
    || pathname === '/api/push/preferences' || pathname === '/api/push/test'
    || pathname === '/api/push/web/subscribe' || pathname === '/api/push/web/unsubscribe'
    || pathname === '/api/push/web/vapid-public-key') {
    if (pathname === '/api/push/web/vapid-public-key') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      return jsonNoStore({ configured: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY), public_key: env.VAPID_PUBLIC_KEY ?? null });
    }
    const actor = await requireActor(request, env, 'notifications', pathname);
    if (!isActor(actor)) return actor.error;
    const { db, user } = actor;
    const country = user.country_code;

    if (pathname === '/api/notifications') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const rawLimit = url.searchParams.get('limit');
      let limit = 50;
      if (rawLimit !== null) {
        const n = Number(rawLimit);
        if (!Number.isInteger(n) || n < 1) return bad('limit_invalid');
        limit = Math.min(n, 100);
      }
      const unreadOnly = url.searchParams.get('unread') === '1' || url.searchParams.get('unread_only') === 'true';
      const rows = await db.prepare(
        `SELECT * FROM notifications WHERE user_id = ? AND country_code = ? ${unreadOnly ? 'AND read_at IS NULL' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
      ).bind(user.id, country, limit).all<Row>();
      const items = (rows.results ?? []).map(notifView);
      return jsonNoStore({ items, notifications: items, count: items.length });
    }
    if (pathname === '/api/notifications/unread-count') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const row = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND country_code = ? AND read_at IS NULL')
        .bind(user.id, country).first<{ n: number }>();
      return jsonNoStore({ unread_count: row?.n ?? 0, count: row?.n ?? 0 });
    }
    if (pathname === '/api/notifications/read-all') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const res = await db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND country_code = ? AND read_at IS NULL')
        .bind(Date.now(), user.id, country).run();
      return jsonNoStore({ ok: true, updated: res.meta?.changes ?? 0 });
    }
    if (parts[1] === 'notifications' && parts[3] === 'read') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const res = await db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ? AND country_code = ?')
        .bind(Date.now(), parts[2], user.id, country).run();
      if ((res.meta?.changes ?? 0) === 0) return notFoundRow();
      return jsonNoStore({ ok: true, id: parts[2] });
    }
    if (pathname === '/api/inbox/intents') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const rows = await db.prepare(
        "SELECT * FROM inbox_intents WHERE user_id = ? AND country_code = ? AND status = 'open' AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 100",
      ).bind(user.id, country, Date.now()).all<Row>();
      const items = (rows.results ?? []).map((r) => ({
        id: r.id, kind: r.kind, title_key: r.title_key, body_key: r.body_key,
        params: parseJson(r.params_json), deep_link: r.deep_link, created_at: r.created_at,
      }));
      return jsonNoStore({ items, intents: items, count: items.length });
    }
    if (pathname === '/api/notification-mutes') {
      if (method === 'GET') {
        const rows = await db.prepare('SELECT scope, target_id, created_at FROM notification_mutes WHERE user_id = ? AND country_code = ? ORDER BY created_at DESC')
          .bind(user.id, country).all<Row>();
        return jsonNoStore({ items: rows.results ?? [], mutes: rows.results ?? [] });
      }
      if (method !== 'POST') return methodNotAllowed(['GET', 'POST']);
      const body = await readBody(request); if (!body) return bad('body_invalid');
      const scope = str(body.scope, 20); const target = str(body.target_id, 200);
      if (!scope || !['user', 'conversation', 'listing', 'category', 'kind'].includes(scope) || !target) return bad('mute_invalid');
      await db.prepare('INSERT OR IGNORE INTO notification_mutes (user_id, country_code, scope, target_id, created_at) VALUES (?,?,?,?,?)')
        .bind(user.id, country, scope, target, Date.now()).run();
      return jsonNoStore({ ok: true, scope, target_id: target });
    }
    if (parts[1] === 'notification-mutes' && parts.length === 4) {
      const scope = parts[2]!; const target = parts[3]!;
      if (method === 'GET') {
        const row = await db.prepare('SELECT scope, target_id, created_at FROM notification_mutes WHERE user_id = ? AND country_code = ? AND scope = ? AND target_id = ?')
          .bind(user.id, country, scope, target).first<Row>();
        return jsonNoStore({ muted: Boolean(row), scope, target_id: target });
      }
      if (method !== 'DELETE') return methodNotAllowed(['GET', 'DELETE']);
      await db.prepare('DELETE FROM notification_mutes WHERE user_id = ? AND country_code = ? AND scope = ? AND target_id = ?')
        .bind(user.id, country, scope, target).run();
      return jsonNoStore({ ok: true, muted: false });
    }
    if (pathname === '/api/push/preferences') {
      if (method === 'GET') {
        const prefs = await getPrefs(db, user.id);
        const subs = await db.prepare('SELECT platform, COUNT(*) AS n FROM push_subscriptions WHERE user_id = ? AND country_code = ? AND revoked_at IS NULL GROUP BY platform')
          .bind(user.id, country).all<Row>();
        return jsonNoStore({
          categories: prefs ? parseJson(prefs.categories_json) : {},
          channels: prefs ? parseJson(prefs.channels_json) : {},
          digest_enabled: prefs ? prefs.digest_enabled === 1 : true,
          quiet_start: prefs?.quiet_start ?? null, quiet_end: prefs?.quiet_end ?? null,
          locale: prefs?.locale ?? 'ar',
          caps: { per_day: CAP_PER_DAY, per_week: CAP_PER_WEEK, capped_categories: CAPPED_CATEGORIES },
          subscriptions: subs.results ?? [],
          push_configured: { web: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY), mobile: true },
        });
      }
      if (method !== 'PUT') return methodNotAllowed(['GET', 'PUT']);
      const body = await readBody(request); if (!body) return bad('body_invalid');
      const boolMap = (v: unknown): Row | null => {
        if (v === undefined) return {};
        if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
        const out: Row = {};
        for (const [k, val] of Object.entries(v as Row)) {
          if (k.length > 50 || typeof val !== 'boolean') return null;
          out[k] = val;
        }
        return out;
      };
      const categories = boolMap(body.categories); const channels = boolMap(body.channels);
      if (!categories || !channels) return bad('preferences_invalid');
      const locale = body.locale === undefined ? 'ar' : str(body.locale, 5);
      if (!locale || !(LOCALES as readonly string[]).includes(locale)) return bad('locale_invalid');
      const quiet = (v: unknown): number | null | 'invalid' =>
        v === undefined || v === null ? null : (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : 'invalid');
      const qs = quiet(body.quiet_start); const qe = quiet(body.quiet_end);
      if (qs === 'invalid' || qe === 'invalid') return bad('quiet_hours_invalid');
      const digest = body.digest_enabled === undefined ? 1 : (typeof body.digest_enabled === 'boolean' ? (body.digest_enabled ? 1 : 0) : -1);
      if (digest < 0) return bad('preferences_invalid');
      await db.prepare(
        'INSERT INTO notification_preferences (user_id, country_code, categories_json, channels_json, digest_enabled, quiet_start, quiet_end, locale, updated_at) VALUES (?,?,?,?,?,?,?,?,?) ' +
        'ON CONFLICT(user_id) DO UPDATE SET categories_json = excluded.categories_json, channels_json = excluded.channels_json, digest_enabled = excluded.digest_enabled, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, locale = excluded.locale, updated_at = excluded.updated_at',
      ).bind(user.id, country, JSON.stringify(categories), JSON.stringify(channels), digest, qs, qe, locale, Date.now()).run();
      // Mobile device token registration rides preferences (no legacy route).
      const expoToken = str(body.expo_push_token, 300);
      if (expoToken) {
        const platform = body.platform === 'ios' ? 'ios' : 'android';
        await db.prepare(
          'INSERT INTO push_subscriptions (id, user_id, country_code, platform, endpoint, keys_json, user_agent, created_at, last_seen_at, revoked_at) VALUES (?,?,?,?,?,?,?,?,?,NULL) ' +
          'ON CONFLICT(platform, endpoint) DO UPDATE SET user_id = excluded.user_id, country_code = excluded.country_code, last_seen_at = excluded.last_seen_at, revoked_at = NULL',
        ).bind(crypto.randomUUID(), user.id, country, platform, expoToken, '{}', '', Date.now(), Date.now()).run();
      }
      return jsonNoStore({ ok: true });
    }
    if (pathname === '/api/push/web/subscribe' || pathname === '/api/push/web/unsubscribe') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const body = await readBody(request); if (!body) return bad('body_invalid');
      const sub = (body.subscription && typeof body.subscription === 'object' ? body.subscription : body) as Row;
      const endpoint = str(sub.endpoint, 2048);
      if (!endpoint || !/^https:\/\//.test(endpoint)) return bad('endpoint_invalid');
      if (pathname.endsWith('/subscribe') && !isAllowedWebPushEndpoint(endpoint)) {
        return bad('endpoint_invalid');
      }
      if (pathname.endsWith('/unsubscribe')) {
        await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE user_id = ? AND country_code = ? AND platform = ? AND endpoint = ?')
          .bind(Date.now(), user.id, country, 'web', endpoint).run();
        return jsonNoStore({ ok: true, subscribed: false });
      }
      const keys = sub.keys && typeof sub.keys === 'object' && !Array.isArray(sub.keys) ? sub.keys as Row : {};
      await db.prepare(
        'INSERT INTO push_subscriptions (id, user_id, country_code, platform, endpoint, keys_json, user_agent, created_at, last_seen_at, revoked_at) VALUES (?,?,?,?,?,?,?,?,?,NULL) ' +
        'ON CONFLICT(platform, endpoint) DO UPDATE SET user_id = excluded.user_id, country_code = excluded.country_code, keys_json = excluded.keys_json, last_seen_at = excluded.last_seen_at, revoked_at = NULL',
      ).bind(crypto.randomUUID(), user.id, country, 'web', endpoint,
        JSON.stringify({ p256dh: typeof keys.p256dh === 'string' ? keys.p256dh.slice(0, 300) : '', auth: typeof keys.auth === 'string' ? keys.auth.slice(0, 100) : '' }),
        (request.headers.get('user-agent') ?? '').slice(0, 300), Date.now(), Date.now()).run();
      return jsonNoStore({ ok: true, subscribed: true, push_configured: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) });
    }
    if (pathname === '/api/push/test') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const r = await notifyUser(env, db, {
        userId: user.id, country, kind: 'test', category: 'system',
        dedupeKey: `push-test:${user.id}:${Math.floor(Date.now() / 60_000)}`,
      });
      const subs = await db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ? AND country_code = ? AND revoked_at IS NULL')
        .bind(user.id, country).first<{ n: number }>();
      if ((subs?.n ?? 0) === 0) return errorJson(409, 'no_push_subscription', 'no_push_subscription', { inbox: r.status });
      return jsonNoStore({ ok: true, inbox: r.status, subscriptions: subs?.n ?? 0, web_configured: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) });
    }
  }

  // ---- cron digest ----------------------------------------------------------
  if (pathname === '/api/cron/daily-digest') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed(['GET', 'POST']);
    const denied = cronAuthorized(request, env); if (denied) return denied;
    if (!env.DB) return errorJson(503, 'db_not_configured', 'db_not_configured');
    const raw = url.searchParams.get('country');
    const countries = raw ? [raw.trim().toUpperCase()] : ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];
    if (countries.some((c) => !isSupportedCountry(c))) return bad('country_unsupported');
    const results: Row = {};
    for (const cc of countries) {
      const cdb = dbForCountry(env, cc) ?? env.DB;
      results[cc] = await runDailyDigest(env, cdb, cc);
    }
    return jsonNoStore({ ok: true, results });
  }

  // ---- admin ----------------------------------------------------------------
  if (pathname.startsWith('/api/admin/notifications') || pathname === '/api/admin/digest/test') {
    const body = method === 'GET' || method === 'DELETE' ? undefined : await readBody(request) ?? undefined;
    if (method !== 'GET' && method !== 'DELETE' && body === undefined) return bad('body_invalid');
    const ctx = await requireAdmin(request, env, url, body);
    if (!isStaff(ctx)) return ctx.error;
    const { db, country } = ctx;

    if (pathname === '/api/admin/notifications/ai-suggest') {
      if (method !== 'GET') return methodNotAllowed(['GET']);
      const configured = Boolean(env.GEMINI_API_KEY || env.EMERGENT_LLM_KEY);
      // Honest: no invented copy. Built-in template keys are the suggestion pool.
      return jsonNoStore({ configured, suggestions: configured ? [] : Object.keys(BUILTIN_TEMPLATES), locales: LOCALES });
    }
    if (pathname === '/api/admin/notifications/audience-preview') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const segment = (body!.segment && typeof body!.segment === 'object' ? body!.segment : {}) as Row;
      const ids = await audience(db, country, segment, BROADCAST_MAX_AUDIENCE + 1);
      if (!Array.isArray(ids)) return ids.error;
      return jsonNoStore({ country_code: country, audience: Math.min(ids.length, BROADCAST_MAX_AUDIENCE), capped: ids.length > BROADCAST_MAX_AUDIENCE, chunk_size: BROADCAST_CHUNK_SIZE, max_audience: BROADCAST_MAX_AUDIENCE });
    }
    if (pathname === '/api/admin/notifications/broadcast') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const title = str(body!.title, 200); const text = str(body!.body, 1000) ?? '';
      const category = str(body!.category, 30) ?? 'broadcast';
      if (!title || !CAPPED_CATEGORIES.includes(category)) return bad('broadcast_invalid');
      const segment = (body!.segment && typeof body!.segment === 'object' ? body!.segment : {}) as Row;
      const clientKey = str(body!.client_key, 100) ?? crypto.randomUUID();
      const job = await enqueueBroadcastJob(db, country, {
        title, body: text, category, segment,
        dedupePrefix: `broadcast:${country}:${clientKey}`,
        createdBy: ctx.actor.user.id,
      });
      if ('error' in job) return job.error as Response;
      // First bounded chunk inline; remaining chunks drain via the
      // 1-minute cron (no Queues binding yet). recipients/skipped are
      // this chunk's delta; totals ride in total_* / processed.
      const r = await processBroadcastJobChunk(env, db, String(job.id));
      const fresh = await db.prepare('SELECT * FROM notification_broadcast_jobs WHERE id = ?').bind(job.id).first<Row>() ?? job;
      await audit(db, country, ctx.actor.user.id, 'notifications.broadcast', clientKey, { ...r, category, job_id: job.id });
      return jsonNoStore({
        ok: true, country_code: country, recipients: r.recipients, skipped: r.skipped,
        audience: Number(fresh.processed ?? 0),
        total_recipients: fresh.recipients, total_skipped: fresh.skipped,
        ...jobView(fresh), caps: { per_day: CAP_PER_DAY, per_week: CAP_PER_WEEK },
      });
    }
    if (pathname === '/api/admin/notifications/test' || pathname === '/api/admin/digest/test') {
      if (method !== 'POST') return methodNotAllowed(['POST']);
      const targetId = str(body!.user_id, 100) ?? ctx.actor.user.id;
      const target = await db.prepare('SELECT id, country_code FROM users WHERE id = ?').bind(targetId).first<Row>();
      if (!target || target.country_code !== country) return notFoundRow();
      const isDigest = pathname.includes('digest');
      const r = await notifyUser(env, db, {
        userId: targetId, country, kind: isDigest ? 'digest' : 'test',
        category: isDigest ? 'digest' : 'system',
        params: { title: str(body!.title, 200) ?? 'test', body: str(body!.body, 1000) ?? '' },
        dedupeKey: `admin-test:${country}:${targetId}:${Math.floor(Date.now() / 60_000)}:${isDigest ? 'd' : 't'}`,
      });
      await audit(db, country, ctx.actor.user.id, isDigest ? 'notifications.digest_test' : 'notifications.test', targetId, { status: r.status });
      return jsonNoStore({ ok: r.status === 'sent', status: r.status, id: r.id });
    }
    if (pathname === '/api/admin/notifications/templates') {
      if (method === 'GET') {
        const rows = await db.prepare('SELECT * FROM notification_templates WHERE country_code = ? ORDER BY key, locale').bind(country).all<Row>();
        return jsonNoStore({ items: rows.results ?? [], builtin: BUILTIN_TEMPLATES, locales: LOCALES, country_code: country });
      }
      if (method !== 'POST') return methodNotAllowed(['GET', 'POST']);
      const key = str(body!.key, 100); const locale = str(body!.locale, 5);
      const title = str(body!.title, 200); const text = typeof body!.body === 'string' ? body!.body.slice(0, 1000) : '';
      const category = str(body!.category, 30) ?? 'broadcast';
      if (!key || !locale || !(LOCALES as readonly string[]).includes(locale) || !title) return bad('template_invalid');
      const id = crypto.randomUUID(); const now = Date.now();
      await db.prepare(
        'INSERT INTO notification_templates (id, country_code, key, locale, category, title, body, active, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?,?) ' +
        'ON CONFLICT(country_code, key, locale) DO UPDATE SET title = excluded.title, body = excluded.body, category = excluded.category, active = 1, updated_at = excluded.updated_at',
      ).bind(id, country, key, locale, category, title, text, ctx.actor.user.id, now, now).run();
      const row = await db.prepare('SELECT * FROM notification_templates WHERE country_code = ? AND key = ? AND locale = ?').bind(country, key, locale).first<Row>();
      await audit(db, country, ctx.actor.user.id, 'notifications.template_upsert', String(row?.id ?? id), { key, locale });
      return jsonNoStore({ ok: true, template: row });
    }
    if (parts[1] === 'admin' && parts[2] === 'notifications' && parts[3] === 'templates' && parts.length === 5) {
      const tid = parts[4]!;
      const existing = await db.prepare('SELECT * FROM notification_templates WHERE id = ? AND country_code = ?').bind(tid, country).first<Row>();
      if (!existing) return notFoundRow();
      if (method === 'DELETE') {
        await db.prepare('DELETE FROM notification_templates WHERE id = ? AND country_code = ?').bind(tid, country).run();
        await audit(db, country, ctx.actor.user.id, 'notifications.template_delete', tid);
        return jsonNoStore({ ok: true });
      }
      if (method !== 'PUT') return methodNotAllowed(['PUT', 'DELETE']);
      const title = str(body!.title, 200) ?? String(existing.title);
      const text = typeof body!.body === 'string' ? body!.body.slice(0, 1000) : String(existing.body);
      const active = typeof body!.active === 'boolean' ? (body!.active ? 1 : 0) : Number(existing.active);
      await db.prepare('UPDATE notification_templates SET title = ?, body = ?, active = ?, updated_at = ? WHERE id = ? AND country_code = ?')
        .bind(title, text, active, Date.now(), tid, country).run();
      const row = await db.prepare('SELECT * FROM notification_templates WHERE id = ? AND country_code = ?').bind(tid, country).first<Row>();
      await audit(db, country, ctx.actor.user.id, 'notifications.template_update', tid);
      return jsonNoStore({ ok: true, template: row });
    }
    if (pathname === '/api/admin/notifications/schedule') {
      if (method === 'GET') {
        const rows = await db.prepare('SELECT * FROM notification_schedules WHERE country_code = ? ORDER BY send_at DESC LIMIT 100').bind(country).all<Row>();
        return jsonNoStore({ items: rows.results ?? [], schedules: rows.results ?? [], country_code: country });
      }
      if (method !== 'POST') return methodNotAllowed(['GET', 'POST']);
      const sendAt = typeof body!.send_at === 'number' ? body!.send_at
        : (typeof body!.send_at === 'string' ? Date.parse(body!.send_at) : NaN);
      const title = str(body!.title, 200) ?? '';
      const category = str(body!.category, 30) ?? 'broadcast';
      if (!Number.isFinite(sendAt) || sendAt < Date.now() - DAY || !title || !CAPPED_CATEGORIES.includes(category)) return bad('schedule_invalid');
      const segment = (body!.segment && typeof body!.segment === 'object' ? body!.segment : {}) as Row;
      const w = segmentWhere(segment, country); if ('error' in w) return w.error;
      const id = crypto.randomUUID(); const now = Date.now();
      await db.prepare(
        'INSERT INTO notification_schedules (id, country_code, template_key, category, title, body, segment_json, send_at, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      ).bind(id, country, str(body!.template_key, 100), category, title, str(body!.body, 1000) ?? '',
        JSON.stringify(segment), Math.trunc(sendAt), 'pending', ctx.actor.user.id, now, now).run();
      await audit(db, country, ctx.actor.user.id, 'notifications.schedule_create', id, { send_at: Math.trunc(sendAt) });
      return jsonNoStore({ ok: true, id, country_code: country, send_at: Math.trunc(sendAt), status: 'pending' });
    }
    if (parts[1] === 'admin' && parts[2] === 'notifications' && parts[3] === 'schedule' && parts.length === 5) {
      const sid = parts[4]!;
      const existing = await db.prepare('SELECT * FROM notification_schedules WHERE id = ? AND country_code = ?').bind(sid, country).first<Row>();
      if (!existing) return notFoundRow();
      if (method === 'DELETE') {
        if (existing.status === 'sent' || existing.status === 'sending') return errorJson(409, 'schedule_already_sent', 'schedule_already_sent');
        await db.prepare("UPDATE notification_schedules SET status = 'cancelled', updated_at = ? WHERE id = ? AND country_code = ?")
          .bind(Date.now(), sid, country).run();
        await audit(db, country, ctx.actor.user.id, 'notifications.schedule_cancel', sid);
        return jsonNoStore({ ok: true, status: 'cancelled' });
      }
      if (method !== 'PATCH') return methodNotAllowed(['PATCH', 'DELETE']);
      if (existing.status !== 'pending') return errorJson(409, 'schedule_not_pending', 'schedule_not_pending');
      const sendAt = body!.send_at === undefined ? Number(existing.send_at)
        : (typeof body!.send_at === 'number' ? body!.send_at : Date.parse(String(body!.send_at)));
      if (!Number.isFinite(sendAt)) return bad('schedule_invalid');
      const title = str(body!.title, 200) ?? String(existing.title);
      const text = typeof body!.body === 'string' ? body!.body.slice(0, 1000) : String(existing.body);
      await db.prepare('UPDATE notification_schedules SET title = ?, body = ?, send_at = ?, updated_at = ? WHERE id = ? AND country_code = ?')
        .bind(title, text, Math.trunc(sendAt), Date.now(), sid, country).run();
      await audit(db, country, ctx.actor.user.id, 'notifications.schedule_update', sid);
      return jsonNoStore({ ok: true, id: sid, send_at: Math.trunc(sendAt) });
    }
  }
  return null;
}
