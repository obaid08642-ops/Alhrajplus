// Fraud account linkage on Workers (2026-12-31): D1-available
// signals only (shared phone / canonical e-mail HMAC, identical
// listing fingerprint, shared photos), human review queue (0073),
// reason + fail-closed audit on the three admin routes the panel
// calls. Pins: no raw phone/e-mail or hash value ever leaves, and
// enqueue/decide never ban or otherwise touch either account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import {
  canonicalPhone, canonicalEmail, signalHash, linkAccounts,
  enqueueLinkReviews,
} from '../src/fraud-linkage.mjs';
import { hashBands } from '../src/dhash.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-fraud-linkage-suite';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return {
            results: stmt.all(...values.map((v) => v ?? null))
              .map((r) => ({ ...r })),
          };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          const info = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(info.changes) } };
        },
      });
      return wrap([]);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  // target + twin: same canonical gmail (dots/+tag/googlemail) and
  // same phone in trunk form. copier: identical listing + photos.
  // photo-only: one near-duplicate dHash, nothing else (25 = queue
  // threshold). clean: nothing. sa-twin: same contact signals but
  // another country -- must never link across the border.
  for (const [id, cc, email, phone, role] of [
    ['admin-eg', 'EG', 'admin@eg.test', '+201000000001', 'admin'],
    ['mod-eg', 'EG', 'mod@eg.test', '+201000000002', 'moderator'],
    ['target', 'EG', 'ahmed.saleh+shop@gmail.com', '+201012345678', 'user'],
    ['twin', 'EG', 'ahmedsaleh@googlemail.com', '01012345678', 'user'],
    ['copier', 'EG', 'copier@outlook.com', '+201098765432', 'user'],
    ['photo-only', 'EG', 'photo@outlook.com', '+201011112222', 'user'],
    ['clean', 'EG', 'clean@outlook.com', '+201033334444', 'user'],
    ['sa-twin', 'SA', 'ahmedsaleh@gmail.com', '+201012345679', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, email, phone, role, now, now);
  }
  const listing = (id, seller, title, desc, price) => {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', seller, 'cat-eg', 'city-eg', id, title, desc,
      normalizeArabic(title), normalizeArabic(desc), price, 'EGP',
      'active', now, now, now, now);
  };
  listing('own1', 'target', 'تويوتا كامري 2022', 'سيارة نظيفة جدا', 9000000);
  listing('copy1', 'copier', 'تويوتا كامري 2022', 'سيارة نظيفة جدا', 9000000);
  listing('photo1', 'photo-only', 'هيونداي النترا 2020', 'حالة جيدة', 4500000);
  listing('clean1', 'clean', 'شقة في المعادي', 'ثلاث غرف', 300000000);
  const urlHash = 'a'.repeat(64);
  const sha = 'b'.repeat(64);
  for (const lid of ['own1', 'copy1']) {
    ins('INSERT INTO listing_media_url_hashes (country_code,url_hash,listing_id,created_at) VALUES (?,?,?,?)',
      'EG', urlHash, lid, now);
  }
  const media = (id, owner, lid, contentSha, dhash) => {
    ins('INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,status,content_sha256,dhash,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', owner, lid, 'image', `eg/media/${id}`, 'image/jpeg', 1000,
      'ready', contentSha, dhash, now);
    if (dhash) {
      for (const band of hashBands(dhash)) {
        ins('INSERT INTO media_dhash_bands (country_code,band,media_id) VALUES (?,?,?)',
          'EG', band, id);
      }
    }
  };
  media('m-own', 'target', 'own1', sha, 'ff00ff00ff00ff00');
  media('m-copy', 'copier', 'copy1', sha, 'ff00ff00ff00ff00');
  // Near-duplicate of the target photo (Hamming 2), nothing exact.
  media('m-photo', 'photo-only', 'photo1', 'c'.repeat(64), 'fe00ff00ff00ff01');
  media('m-clean', 'clean', 'clean1', 'd'.repeat(64), '0f0f0f0f0f0f0f0f');
  return db;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY,
    { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}
const adminTok = () => token('admin-eg', 'EG', 'admin');
const modTok = () => token('mod-eg', 'EG', 'moderator');

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase5AdminRoute(req,
    { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' },
    new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}
const REASON = 'fraud linkage review case';

test('canonical phone/e-mail + domain-separated keyed hash (Python parity)', async () => {
  assert.equal(canonicalPhone('+966 55 123 4567', 'SA'), '966551234567');
  assert.equal(canonicalPhone('00966551234567', 'SA'), '966551234567');
  assert.equal(canonicalPhone('0551234567', 'SA'), '966551234567');
  assert.equal(canonicalPhone('+9660551234567', 'SA'), '966551234567');
  assert.equal(canonicalPhone('٠٥٥١٢٣٤٥٦٧', 'SA'), '966551234567');
  assert.equal(canonicalPhone('01012345678', 'EG'), '201012345678');
  assert.equal(canonicalPhone('123', 'SA'), null);
  assert.equal(canonicalPhone(null, 'SA'), null);
  assert.equal(canonicalEmail('Ahmed.Saleh+shop@GoogleMail.com'),
    'ahmedsaleh@gmail.com');
  assert.equal(canonicalEmail('User+tag@Outlook.com'), 'user@outlook.com');
  assert.equal(canonicalEmail('user.name@outlook.com'),
    'user.name@outlook.com');
  assert.equal(canonicalEmail('x_123@x.local'), null);
  assert.equal(canonicalEmail('a@@b.com'), null);
  const a = await signalHash('phone', '966551234567', 'test-key-1');
  assert.equal(a, await signalHash('phone', '966551234567', 'test-key-1'));
  assert.notEqual(a, await signalHash('email', '966551234567', 'test-key-1'));
  assert.notEqual(a, await signalHash('phone', '966551234567', 'test-key-2'));
  assert.ok(!a.includes('966551234567'));
});

test('linkage signals: twin/copier/photo-only, clean + foreign out, no PII/hash out', async () => {
  const db = makeDb();
  const out = await linkAccounts(d1Shim(db),
    { country: 'EG', userId: 'target' });
  assert.equal(out.auto_ban, false);
  assert.equal(out.action, 'human_review_only');
  const byId = Object.fromEntries(out.items.map((i) => [i.user_id, i]));
  assert.deepEqual(Object.keys(byId).sort(),
    ['copier', 'photo-only', 'twin']);
  assert.deepEqual(byId.twin.signals.map((s) => s.code).sort(),
    ['shared_canonical_email', 'shared_phone']);
  assert.equal(byId.twin.score, 75);
  assert.equal(byId.twin.level, 'critical');
  assert.deepEqual(byId.copier.signals.map((s) => s.code).sort(),
    ['listing_fingerprint', 'media_overlap']);
  assert.equal(byId.copier.score, 60);
  assert.equal(byId.copier.best_similarity, 1);
  assert.equal(byId.copier.listing_pairs[0].other_listing_id, 'copy1');
  assert.deepEqual(byId['photo-only'].signals.map((s) => s.code),
    ['media_overlap']);
  assert.equal(byId['photo-only'].score, 25);
  // Honest scope: Python-only signals are named, not claimed.
  assert.ok(out.signals_not_computed.includes('shared_device_hash'));
  assert.ok(out.signals_not_computed.includes('deep_similarity'));
  const blob = JSON.stringify(out);
  for (const raw of ['ahmedsaleh', 'ahmed.saleh', '201012345678',
    '01012345678', 'a'.repeat(64), 'b'.repeat(64), 'ff00ff00']) {
    assert.ok(!blob.includes(raw), `leaked ${raw}`);
  }
  assert.equal(await linkAccounts(d1Shim(db),
    { country: 'EG', userId: 'sa-twin' }), null);
  assert.equal(await linkAccounts(d1Shim(db),
    { country: 'EG', userId: 'missing' }), null);
});

test('trace carries linked_accounts; reason >= 5 enforced', async () => {
  const db = makeDb();
  const admin = await adminTok();
  assert.equal((await call(db,
    '/api/admin/fraud/users/target/trace?reason=abc',
    { tok: admin })).status, 400);
  const trace = await call(db,
    `/api/admin/fraud/users/target/trace?reason=${encodeURIComponent(REASON)}`,
    { tok: admin });
  assert.equal(trace.status, 200, JSON.stringify(trace.json));
  assert.equal(trace.json.linked_accounts.total, 3);
  assert.equal(trace.json.email, undefined);
  assert.equal(trace.json.phone_e164, undefined);
});

test('enqueue/list/decide: reason, idempotent, human only, never bans', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const mod = await modTok();
  // Role gates: moderator/user/anonymous never reach linkage.
  assert.equal((await call(db,
    '/api/admin/fraud/users/target/links/enqueue',
    { method: 'POST', tok: mod, body: { reason: REASON } })).status, 403);
  assert.equal((await call(db, '/api/admin/fraud/link-reviews',
    { tok: mod })).status, 403);
  assert.equal((await call(db,
    `/api/admin/fraud/link-reviews?reason=${encodeURIComponent(REASON)}`,
  )).status, 401);
  // Reason law: short/missing reason queues nothing.
  assert.equal((await call(db,
    '/api/admin/fraud/users/target/links/enqueue',
    { method: 'POST', tok: admin, body: { reason: 'abc' } })).status, 400);
  assert.equal(db.prepare(
    'SELECT COUNT(*) n FROM fraud_link_reviews').get().n, 0);
  const enq = await call(db,
    '/api/admin/fraud/users/target/links/enqueue',
    { method: 'POST', tok: admin, body: { reason: REASON } });
  assert.equal(enq.status, 200, JSON.stringify(enq.json));
  assert.equal(enq.json.created, 3);
  assert.equal(enq.json.linked_total, 3);
  assert.equal(enq.json.auto_ban, false);
  const again = await call(db,
    '/api/admin/fraud/users/target/links/enqueue',
    { method: 'POST', tok: admin, body: { reason: REASON } });
  assert.equal(again.json.created, 0);
  assert.equal(again.json.updated, 3);
  // Nobody was banned/restricted by queueing.
  assert.deepEqual(db.prepare(
    "SELECT DISTINCT status FROM users WHERE id IN ('target','twin','copier')",
  ).all().map((r) => r.status), ['active']);
  // Audit rows exist for the accesses.
  assert.ok(db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action='admin.fraud.links_enqueue'",
  ).get().n >= 2);
  // List: reason + status validation, then the queue.
  assert.equal((await call(db, '/api/admin/fraud/link-reviews',
    { tok: admin })).status, 400);
  assert.equal((await call(db,
    `/api/admin/fraud/link-reviews?status=bogus&reason=${encodeURIComponent(REASON)}`,
    { tok: admin })).status, 400);
  const list = await call(db,
    `/api/admin/fraud/link-reviews?status=open&reason=${encodeURIComponent(REASON)}`,
    { tok: admin });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.equal(list.json.total, 3);
  assert.equal(list.json.items[0].linked_user_id, 'twin');
  assert.ok(list.json.items.every((i) => i.auto_ban === false));
  const blob = JSON.stringify(list.json);
  assert.ok(!blob.includes('ahmedsaleh') && !blob.includes('201012345678'));
  // Decide: dismiss twin, confirm copier; re-decide is 404.
  const twinReview = list.json.items
    .find((i) => i.linked_user_id === 'twin');
  const copierReview = list.json.items
    .find((i) => i.linked_user_id === 'copier');
  assert.equal((await call(db,
    `/api/admin/fraud/link-reviews/${twinReview.id}/decide`,
    { method: 'POST', tok: admin,
      body: { decision: 'ban_them', reason: REASON } })).status, 400);
  const dismissed = await call(db,
    `/api/admin/fraud/link-reviews/${twinReview.id}/decide`,
    { method: 'POST', tok: admin,
      body: { decision: 'dismissed', reason: REASON } });
  assert.equal(dismissed.status, 200, JSON.stringify(dismissed.json));
  assert.equal(dismissed.json.status, 'dismissed');
  assert.equal((await call(db,
    `/api/admin/fraud/link-reviews/${twinReview.id}/decide`,
    { method: 'POST', tok: admin,
      body: { decision: 'confirmed_link', reason: REASON } })).status, 404);
  const confirmed = await call(db,
    `/api/admin/fraud/link-reviews/${copierReview.id}/decide`,
    { method: 'POST', tok: admin,
      body: { decision: 'confirmed_link', reason: REASON } });
  assert.equal(confirmed.json.status, 'confirmed_link');
  // Confirming a link bans nobody.
  assert.equal(db.prepare(
    "SELECT status FROM users WHERE id='copier'").get().status, 'active');
  const open = await call(db,
    `/api/admin/fraud/link-reviews?status=open&reason=${encodeURIComponent(REASON)}`,
    { tok: admin });
  assert.equal(open.json.total, 1);
  // Dismissed pair at the same score does not reopen on re-enqueue.
  const reEnq = await call(db,
    '/api/admin/fraud/users/target/links/enqueue',
    { method: 'POST', tok: admin, body: { reason: REASON } });
  assert.equal(reEnq.json.skipped, 1);
  assert.equal(db.prepare(
    "SELECT status FROM fraud_link_reviews WHERE id=?",
  ).get(twinReview.id).status, 'dismissed');
  // Cross-country: foreign target 404, foreign decide 404.
  assert.equal((await call(db,
    '/api/admin/fraud/users/sa-twin/links/enqueue',
    { method: 'POST', tok: admin, body: { reason: REASON } })).status, 404);
  assert.equal((await call(db,
    `/api/admin/fraud/link-reviews/${copierReview.id}/decide?country=SA`,
    { method: 'POST', tok: admin,
      body: { decision: 'dismissed', reason: REASON } })).status, 404);
});

test('dismissed pair reopens only on materially stronger evidence (+16)', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const linkage = (score) => ({
    user_id: 'target',
    items: [{
      user_id: 'twin', score, level: 'medium',
      signals: [{ code: 'shared_phone', points: 40, count: 1,
        label_ar: 'x', label_en: 'y' }],
      listing_pairs: [],
    }],
  });
  await enqueueLinkReviews(shim, linkage(40),
    { country: 'EG', createdBy: 'admin-eg' });
  db.prepare("UPDATE fraud_link_reviews SET status='dismissed'").run();
  const weak = await enqueueLinkReviews(shim, linkage(55),
    { country: 'EG', createdBy: 'admin-eg' });
  assert.equal(weak.skipped, 1);
  const strong = await enqueueLinkReviews(shim, linkage(56),
    { country: 'EG', createdBy: 'admin-eg' });
  assert.equal(strong.updated, 1);
  assert.equal(db.prepare(
    'SELECT status FROM fraud_link_reviews').get().status, 'open');
});

test('audit fail-closed: failed audit insert = 503, no read/queue/decide', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const enq = await call(db,
    '/api/admin/fraud/users/target/links/enqueue',
    { method: 'POST', tok: admin, body: { reason: REASON } });
  assert.equal(enq.json.created, 3);
  const reviewId = db.prepare(
    'SELECT id FROM fraud_link_reviews LIMIT 1').get().id;
  db.exec('DROP TABLE audit_log');
  const list = await call(db,
    `/api/admin/fraud/link-reviews?reason=${encodeURIComponent(REASON)}`,
    { tok: admin });
  assert.equal(list.status, 503);
  assert.equal(list.json.items, undefined);
  const decide = await call(db,
    `/api/admin/fraud/link-reviews/${reviewId}/decide`,
    { method: 'POST', tok: admin,
      body: { decision: 'dismissed', reason: REASON } });
  assert.equal(decide.status, 503);
  assert.equal(db.prepare(
    'SELECT status FROM fraud_link_reviews WHERE id=?',
  ).get(reviewId).status, 'open');
  const trace = await call(db,
    `/api/admin/fraud/users/target/trace?reason=${encodeURIComponent(REASON)}`,
    { tok: admin });
  assert.equal(trace.status, 503);
  assert.equal(trace.json.linked_accounts, undefined);
});

test('pre-0073 D1: honest 503, never a fabricated empty queue', async () => {
  const db = makeDb();
  const admin = await adminTok();
  db.exec('DROP TABLE fraud_link_reviews');
  for (const res of [
    await call(db,
      `/api/admin/fraud/link-reviews?reason=${encodeURIComponent(REASON)}`,
      { tok: admin }),
    await call(db, '/api/admin/fraud/users/target/links/enqueue',
      { method: 'POST', tok: admin, body: { reason: REASON } }),
    await call(db, '/api/admin/fraud/link-reviews/some-id/decide',
      { method: 'POST', tok: admin,
        body: { decision: 'dismissed', reason: REASON } }),
  ]) {
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.json.error ?? res.json.code,
      'fraud_link_reviews_not_migrated');
  }
});
