// Phase 5 Group C gate tests: admin/cron/meta/health against real SQLite
// with every real migration applied in order and a thin D1-shaped shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute, runPhase5Cron } from '../src/phase5-admin.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase5-admin-admin-suite';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  let phoneSeq = 0;
  for (const [id, cc, email, role] of [
    ['admin-eg', 'EG', 'admin@eg.test', 'admin'],
    ['mod-eg', 'EG', 'mod@eg.test', 'moderator'],
    ['u-eg', 'EG', 'user@eg.test', 'user'],
    ['u-eg2', 'EG', 'user2@eg.test', 'user'],
    ['u-eg3', 'EG', 'user3@eg.test', 'user'],
    ['u-eg4', 'EG', 'user4@eg.test', 'user'],
    ['u-sa', 'SA', 'user@sa.test', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, email, `+2010000000${phoneSeq++}`, role, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg', status: 'active',
    expires_at: now + 3_600_000, boosted_until: null, is_demo: 0, ...over,
  };
  const cc = row.country_code.toLowerCase();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,boosted_until,is_demo,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, `cat-${cc}`, `city-${cc}`, row.id,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, row.country_code === 'EG' ? 'EGP' : 'SAR', row.status, now, now,
    row.expires_at, row.boosted_until, row.is_demo, now, now);
  return row;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}
const adminTok = () => token('admin-eg', 'EG', 'admin');
const modTok = () => token('mod-eg', 'EG', 'moderator');
const userTok = () => token('u-eg', 'EG', 'user');

function envWith(db, extra = {}) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra };
}
async function call(db, path, { method = 'GET', tok = null, body = null, headers = {}, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...headers,
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase5AdminRoute(req, envWith(db, envExtra), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('role gates + country isolation: user 403, moderator subset, cross-country 404, admin explicit country', async () => {
  const db = makeDb();
  seedListing(db);
  seedListing(db, { id: 'l-sa-1', country_code: 'SA', seller_id: 'u-sa' });
  assert.equal((await call(db, '/api/admin/overview')).status, 401);
  assert.equal((await call(db, '/api/admin/overview', { tok: await userTok() })).status, 403);
  const mod = await modTok();
  assert.equal((await call(db, '/api/admin/overview', { tok: mod })).status, 403);
  assert.equal((await call(db, '/api/admin/listings', { tok: mod })).status, 200);
  assert.equal((await call(db, '/api/admin/reports', { tok: mod })).status, 200);
  assert.equal((await call(db, '/api/admin/listings?country=SA', { tok: mod })).status, 404);
  const admin = await adminTok();
  const sa = await call(db, '/api/admin/listings?country=SA', { tok: admin });
  assert.equal(sa.status, 200);
  assert.deepEqual(sa.json.items.map((i) => i.id), ['l-sa-1']);
  assert.equal((await call(db, '/api/admin/listings?country=XX', { tok: admin })).status, 400);
  assert.equal((await call(db, '/api/admin/listings?limit=abc', { tok: admin })).status, 400);
  // Moderator deciding a foreign listing: 404, unchanged.
  const foreign = await call(db, '/api/admin/listings/l-sa-1/reject', { method: 'POST', tok: mod, body: {} });
  assert.equal(foreign.status, 404);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-sa-1'").get().status, 'active');
});

test('owned meta returns null; unowned meta/banner/health serve honestly', async () => {
  const db = makeDb();
  for (const p of ['/api/meta/countries', '/api/meta/categories', '/api/meta/car-models',
    '/api/meta/car-trims', '/api/meta/phone-models', '/api/meta/phone-variants',
    '/api/meta/lifecycle', '/api/meta/taxonomy-legacy-map']) {
    assert.equal((await call(db, p)).status, null, p);
  }
  const flags = await call(db, '/api/meta/feature-flags?country=EG');
  assert.equal(flags.json.feature_flags.kyc, false);
  // Earned coins/referrals on; stakes/ads forced off, no premium nav.
  assert.equal(flags.json.feature_flags.coins, true);
  assert.equal(flags.json.feature_flags.referrals, true);
  for (const k of ['meetup_stakes', 'ads']) {
    assert.equal(flags.json.feature_flags[k], false, k);
  }
  const contract = await call(db, '/api/meta/client-contract');
  assert.equal(contract.json.payments, false);
  assert.equal(contract.json.coins, 'earned_referral_only');
  assert.equal(contract.json.wallet, false);
  assert.equal(contract.json.boost, 'earned_coins_only');
  assert.equal(contract.json.affiliate, false);
  assert.equal(contract.json.paid_banners, false);
  assert.equal((await call(db, '/api/meta/theme?country=EG')).json.configured, false);
  assert.equal((await call(db, '/api/site/banner?country=EG')).json.banner, null);
  const ready = await call(db, '/api/health/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.status, 'ready');
});

test('ads removed (410); banned-words CRUD, audited', async () => {
  const db = makeDb();
  const admin = await adminTok();
  // S06: no paid banners/ads admin at all.
  for (const [method, path] of [
    ['POST', '/api/admin/ads'], ['GET', '/api/admin/ads'],
    ['PUT', '/api/admin/ads/ad-1'], ['DELETE', '/api/admin/ads/ad-1'],
  ]) {
    const res = await call(db, path, {
      method, tok: admin,
      body: method === 'GET' || method === 'DELETE' ? undefined
        : { title: 'إعلان', placement: 'home' },
    });
    assert.equal(res.status, 410, `${method} ${path}`);
  }
  assert.equal((await call(db, '/api/admin/banned-words', {
    method: 'POST', tok: admin, body: { word: 'ممنوع' },
  })).status, 201);
  const list = await call(db, '/api/admin/banned-words', { tok: admin });
  assert.equal(list.json.items.length, 1);
  assert.equal((await call(db, `/api/admin/banned-words/${encodeURIComponent('ممنوع')}`, {
    method: 'DELETE', tok: admin,
  })).status, 200);
  const audits = db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'admin.banned_words.%'").get().n;
  assert.ok(audits >= 2);
});

test('coins grant + finance removed: 410, ledger untouched (S06)', async () => {
  const db = makeDb();
  const admin = await adminTok();
  for (const body of [
    { user_id: 'u-eg', amount: 25, reason: 'community reward', idempotency_key: 'g1' },
    { user_id: 'u-eg', amount: 10 },
    {},
  ]) {
    const res = await call(db, '/api/admin/coins/grant',
      { method: 'POST', tok: admin, body });
    assert.equal(res.status, 410);
    assert.equal(res.json.code, 'feature_removed');
  }
  assert.equal(db.prepare('SELECT COALESCE(SUM(delta),0) n FROM coins_ledger').get().n, 0);
  const finance = await call(db, '/api/admin/finance/summary', { tok: admin });
  assert.equal(finance.status, 410);
});

test('config: flags cannot enable KYC/ads; economy config referral-only', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const flags = await call(db, '/api/admin/feature-flags', {
    method: 'PUT', tok: admin,
    body: { feature_flags: { kyc: true, auctions: false, coins: true, ads: true } },
  });
  assert.equal(flags.json.feature_flags.kyc, false);
  assert.equal(flags.json.feature_flags.auctions, false);
  assert.equal(flags.json.feature_flags.coins, true, 'earned coins stay on');
  assert.equal(flags.json.feature_flags.ads, false, 'economy flag forced off');
  assert.ok([400, 422].includes((await call(db, '/api/admin/economy/config', {
    method: 'PUT', tok: admin, body: { config: { coin_price: 10 } },
  })).status), 'money key rejected');
  assert.equal((await call(db, '/api/admin/economy/config', {
    method: 'PUT', tok: admin, body: { config: { coins_expiry_days: 180 } },
  })).status, 200, 'referral-era expiry key accepted');
  assert.equal((await call(db, '/api/admin/controls/economy_config', {
    method: 'PUT', tok: admin, body: { value: { coins_expiry_days: 1 } },
  })).status, 410);
  assert.equal((await call(db, '/api/admin/controls/site_banner', {
    method: 'PUT', tok: admin, body: { value: { text: 'مرحباً', is_active: true } },
  })).status, 200);
  assert.equal((await call(db, '/api/site/banner?country=EG')).json.banner.text, 'مرحباً');
  assert.equal((await call(db, '/api/admin/theme', {
    method: 'POST', tok: admin, body: { theme: { primary_color: '#112233', mode: 'dark' } },
  })).status, 200);
  assert.equal((await call(db, '/api/meta/theme?country=EG')).json.theme.primary_color, '#112233');
  assert.equal((await call(db, '/api/admin/ai/config', {
    method: 'PUT', tok: admin, body: { config: { enabled: true, provider_order: ['gemini'] } },
  })).status, 200);
  const usage = await call(db, '/api/admin/ai/usage-report', { tok: admin });
  assert.equal(usage.json.prices_configured, false);
  assert.equal(usage.json.estimated_cost, null);
});

test('listings/reports/questions moderation + bulk-delete confirm + demo cleanup', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, { id: 'l-pending', status: 'pending_review' });
  seedListing(db, { id: 'l-demo', is_demo: 1 });
  seedListing(db, { id: 'l-real' });
  db.prepare('INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,reason,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('r1', 'EG', 'u-eg2', 'listing', 'l-real', 'spam', now);
  db.prepare('INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,moderation_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('q1', 'l-real', 'EG', 'u-eg2', 'متاح؟', 'pending', now, now);
  const mod = await modTok();
  assert.equal((await call(db, '/api/admin/listings/pending', { tok: mod })).json.items.length, 1);
  assert.equal((await call(db, '/api/admin/listings/l-pending/approve', {
    method: 'POST', tok: mod, body: { reason: 'ok' },
  })).json.status, 'active');
  assert.equal((await call(db, '/api/admin/listing-questions/pending', { tok: mod })).json.items.length, 1);
  assert.equal((await call(db, '/api/admin/listing-questions/q1/approve', {
    method: 'POST', tok: mod, body: {},
  })).status, 200);
  assert.equal((await call(db, '/api/admin/reports/r1/status', {
    method: 'POST', tok: mod, body: { status: 'actioned', reason: 'handled' },
  })).json.status, 'actioned');
  const bulkPreview = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: mod, body: { ids: ['l-real'], reason: 'spam wave' },
  });
  assert.equal(bulkPreview.status, 200); // dry_run defaults true
  assert.equal(bulkPreview.json.dry_run, true);
  assert.equal(bulkPreview.json.matched, 1);
  assert.equal(db.prepare(
    "SELECT deleted_at FROM listings WHERE id = 'l-real'").get().deleted_at,
    null);
  const bulk = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: mod, body: { ids: ['l-real'], reason: 'spam wave', confirm: true },
  });
  assert.equal(bulk.json.deleted, 1);
  const admin = await adminTok();
  assert.equal((await call(db, '/api/admin/demo-listings', { method: 'DELETE', tok: admin })).status, 400);
  const demo = await call(db, '/api/admin/demo-listings?confirm=true', { method: 'DELETE', tok: admin });
  assert.equal(demo.json.deleted, 1);
  assert.equal(db.prepare("SELECT deleted_at FROM listings WHERE id='l-pending'").get().deleted_at, null);
});

test('users: ban needs reason + revokes sessions, verification badge gated by KYC env, team guards', async () => {
  const db = makeDb();
  const admin = await adminTok();
  await token('u-eg', 'EG', 'user');
  assert.equal((await call(db, '/api/admin/users/u-eg/ban', {
    method: 'POST', tok: admin, body: {},
  })).status, 400);
  assert.equal((await call(db, '/api/admin/users/admin-eg/ban', {
    method: 'POST', tok: admin, body: { reason: 'x' },
  })).status, 400); // self
  assert.equal((await call(db, '/api/admin/users/u-eg/ban', {
    method: 'POST', tok: admin, body: { reason: 'scam reports' },
  })).json.status, 'banned');
  assert.ok(db.prepare("SELECT revoked_at FROM sessions WHERE user_id='u-eg'").get().revoked_at !== null);
  assert.equal((await call(db, '/api/admin/users/u-eg/unban', {
    method: 'POST', tok: admin, body: {},
  })).json.status, 'active');

  const review = await call(db, '/api/admin/users/u-eg/identity-verification', {
    method: 'PUT', tok: admin, body: { status: 'approved', reason: 'docs checked' },
  });
  assert.equal(review.status, 403);
  assert.equal(review.json.code, 'identity_badge_legally_blocked');
  assert.equal(db.prepare("SELECT identity_verified_at FROM users WHERE id='u-eg'").get().identity_verified_at, null);
  const noEvidence = await call(db, '/api/admin/users/u-eg/licence-verification', {
    method: 'PUT', tok: admin, body: { status: 'approved' },
  });
  assert.equal(noEvidence.status, 400);
  const nowMs = Date.now();
  db.prepare("INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at) VALUES ('admin2-eg','EG','admin2','admin2@eg.test','admin',?,?)")
    .run(nowMs, nowMs);
  db.prepare(`INSERT INTO licence_declarations (user_id,country_code,licence_type,number_masked,number_hash,declared_expires_at,declared_at,updated_at)
    VALUES ('u-eg','EG','commercial','***456',?, ?, ?, ?)`)
    .run('a'.repeat(64), nowMs + 300 * 86400000, nowMs, nowMs);
  const reviewOn = await call(db, '/api/admin/users/u-eg/licence-verification', {
    method: 'PUT', tok: admin,
    body: { status: 'approved', reason: 'registry checked',
      evidence_ref: 'CR-1010-123456', second_reviewer_id: 'admin2-eg',
      expires_at: nowMs + 200 * 86400000 },
  });
  assert.equal(reviewOn.status, 200, JSON.stringify(reviewOn.json));
  assert.equal(reviewOn.json.badge_visible, true);
  const licenceList = await call(db, '/api/admin/licence-verifications', { tok: admin });
  assert.equal(licenceList.json.items.length, 1);

  assert.equal((await call(db, '/api/admin/team/grant-by-email', {
    method: 'POST', tok: admin, body: { email: 'user2@eg.test', role: 'moderator', confirm: true, reason: 'trusted reviewer' },
  })).json.role, 'moderator');
  assert.equal((await call(db, '/api/admin/team/admin-eg/role', {
    method: 'POST', tok: admin, body: { role: 'user' },
  })).status, 400); // self-demote / last admin
  const users = await call(db, '/api/admin/users', { tok: admin });
  assert.ok(users.json.items.every((u) => !u.email || u.email.includes('***')));
});

test('fraud: derived signals never auto-ban, trace needs reason + no PII, appeal lift is explicit', async () => {
  const db = makeDb();
  const now = Date.now();
  for (const [i, reporter] of ['u-eg2', 'u-eg3', 'u-eg4'].entries()) {
    db.prepare('INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,reason,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(`fr${i}`, 'EG', reporter, 'user', 'u-eg', 'scam', now);
  }
  db.prepare("UPDATE users SET status='banned', banned_reason='fraud' WHERE id='u-eg'").run();
  db.prepare('INSERT INTO admin_appeals (id,country_code,kind,user_id,status,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('ap1', 'EG', 'fraud', 'u-eg', 'pending', 'not me', now, now);
  const admin = await adminTok();
  const alerts = await call(db, '/api/admin/fraud/alerts', { tok: admin });
  assert.equal(alerts.json.derived_signals.length, 1);
  assert.equal(alerts.json.derived_signals[0].auto_action, 'none');
  assert.equal((await call(db, '/api/admin/fraud/users/u-eg/trace', { tok: admin })).status, 400);
  const trace = await call(db, '/api/admin/fraud/users/u-eg/trace?access_reason=appeal+review', { tok: admin });
  assert.equal(trace.status, 200);
  assert.equal(trace.json.email, undefined);
  assert.equal(trace.json.phone_e164, undefined);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='admin.fraud.trace'").get().n >= 1);
  const decide = await call(db, '/api/admin/fraud/appeals/ap1/decide', {
    method: 'POST', tok: admin, body: { decision: 'approve', reason: 'evidence weak' },
  });
  assert.equal(decide.json.status, 'approved');
  // No lift_ban flag: ban stays. Human must opt in explicitly.
  assert.equal(db.prepare("SELECT status FROM users WHERE id='u-eg'").get().status, 'banned');
});

test('data-integrity: dry-run default, confirm to apply, rollback restores', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, { id: 'l-expired', expires_at: now - 1000, boosted_until: now - 1000 });
  const admin = await adminTok();
  const check = await call(db, '/api/admin/data-integrity', { tok: admin });
  assert.equal(check.json.findings.expired_active_listings, 1);
  const dry = await call(db, '/api/admin/data-integrity/repair', {
    method: 'POST', tok: admin, body: {},
  });
  assert.equal(dry.json.dry_run, true);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-expired'").get().status, 'active');
  assert.equal((await call(db, '/api/admin/data-integrity/repair', {
    method: 'POST', tok: admin, body: { dry_run: false },
  })).status, 400); // confirm required
  const applied = await call(db, '/api/admin/data-integrity/repair', {
    method: 'POST', tok: admin, body: { dry_run: false, confirm: true, reason: 'cleanup' },
  });
  assert.equal(applied.json.applied.expired_ids.length, 1);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-expired'").get().status, 'expired');
  const rollback = await call(db, '/api/admin/data-integrity/rollback', {
    method: 'POST', tok: admin,
    body: { dry_run: false, confirm: true, run_id: applied.json.id, reason: 'undo' },
  });
  assert.equal(rollback.json.applied.restored_listings, 1);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-expired'").get().status, 'active');
  // Server run ledger: rollback target survives a panel reload.
  const after = await call(db, '/api/admin/data-integrity', { tok: admin });
  assert.ok(Array.isArray(after.json.recent_runs));
  assert.ok(after.json.recent_runs.some((r) => r.id === applied.json.id
    && r.dry_run === false && r.rollback_of === null));
  assert.ok(after.json.recent_runs.some((r) => r.rollback_of === applied.json.id));
});

test('cron fail-closed; expires listings, clears legacy markers, legacy coins frozen', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, { id: 'l-old', expires_at: now - 1000, boosted_until: now - 1000 });
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('c-old', 'u-eg', 'EG', 50, 50, 'welcome_bonus', 'welcome:u-eg', now - 400 * 86_400_000);

  assert.equal((await call(db, '/api/cron/counters', { method: 'POST' })).status, 503);
  assert.equal((await call(db, '/api/cron/counters', {
    method: 'POST', headers: { 'x-cron-secret': 'wrong' }, envExtra: { CRON_SECRET: 's3cret' },
  })).status, 401);
  const counters = await call(db, '/api/cron/counters', {
    method: 'POST', headers: { 'x-cron-secret': 's3cret' }, envExtra: { CRON_SECRET: 's3cret' },
  });
  assert.equal(counters.status, 200);

  const summary = await runPhase5Cron(envWith(db), now);
  assert.equal(summary.countries.EG.listings_expired, 1);
  assert.equal(summary.countries.EG.legacy_boost_markers_cleared, 1);
  assert.equal(summary.countries.EG.coins_expired, 0, 'legacy lot never expires');
  assert.equal(summary.countries.EG.monitoring_snapshot, true);
  // Legacy balance is frozen: a 400-day-old grant is NOT expired away.
  assert.equal(db.prepare('SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE user_id=?').get('u-eg').n, 50);
  const again = await runPhase5Cron(envWith(db), now);
  assert.equal(again.countries.EG.listings_expired, 0);
  assert.equal(again.countries.EG.legacy_boost_markers_cleared, 0);
  assert.equal(db.prepare('SELECT COALESCE(SUM(delta),0) n FROM coins_ledger WHERE user_id=?').get('u-eg').n, 50);
  const mon = await call(db, '/api/cron/monitoring', {
    headers: { 'x-cron-secret': 's3cret' }, envExtra: { CRON_SECRET: 's3cret' },
  });
  assert.equal(mon.status, 200);
  assert.ok(mon.json.items.find((i) => i.country === 'EG').latest);
});

test('aggregates + metrics (admin only); S24 debug endpoints removed', async () => {
  const db = makeDb();
  seedListing(db);
  const admin = await adminTok();
  for (const p of ['/api/admin/overview', '/api/admin/stats', '/api/admin/country-overview',
    '/api/admin/analytics/overview', '/api/admin/analytics/breakdown', '/api/admin/analytics/visitors',
    '/api/admin/live-infra',
    '/api/admin/reports/center', '/api/admin/reports/funnel', '/api/admin/reports/search',
    '/api/admin/reports/keyword-evidence', '/api/admin/reports/listing-quality',
    '/api/admin/listings/lifecycle', '/api/admin/listings/appeals',
    '/api/admin/seriousness-appeals', '/api/admin/meetup-stake-disputes', '/api/_metrics']) {
    const res = await call(db, p, { tok: admin });
    assert.equal(res.status, 200, p);
  }
  assert.equal((await call(db, '/api/admin/referrals', { tok: admin })).status, 200);
  for (const p of ['/api/admin/referrals/config',
    '/api/admin/finance/summary', '/api/admin/ads']) {
    assert.equal((await call(db, p, { tok: admin })).status, 410, p);
  }
  assert.equal((await call(db, '/api/admin/monitoring/run', { method: 'POST', tok: admin })).status, 200);
  assert.equal((await call(db, '/api/admin/monitoring', { tok: admin })).json.items.length, 1);
  // S24/U-064: debug endpoints removed even for admins.
  assert.equal((await call(db, '/api/debug/listings-raw', { tok: admin })).status, null);
  assert.equal((await call(db, '/api/debug/db-check', { tok: admin })).status, null);
  const mod = await modTok();
  assert.equal((await call(db, '/api/_metrics', { tok: mod })).status, 403);
  // Unknown admin paths fall through (null) to later dispatchers / the
  // router tail, which answers 404 — returning a 404 here swallowed
  // Phase 6/7 admin routes (broken-routes audit 2026-12-22).
  assert.equal((await call(db, '/api/admin/unknown-thing', { tok: admin })).status, null);
  assert.equal((await call(db, '/api/coins/me', { tok: admin })).status, null,
    'coins/me owned by phase5-coins, not admin');
});
