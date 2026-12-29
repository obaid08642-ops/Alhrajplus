// Notification completeness (2026-12-29 lane B audit):
// 1. Every kind the offers/trade/auction paths emit had no builtin
//    template, so buyer offers, viewing requests, deal confirmations
//    and outbids all rendered as the generic "new notification".
// 2. Admin approve/reject/delete never notified the seller: an
//    approved listing went live silently and a rejected/removed one
//    vanished with no signal but a my-listings status card.
// Real SQLite, all real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import {
  BUILTIN_TEMPLATES, LOCALES, renderNotificationText,
} from '../src/phase6-notifications.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-notification-completeness';
let currentDb = null;

// Kinds emitted by phase4-offers / phase4-trade / chat-engine /
// phase6 itself, enumerated from the notify() call sites.
const EMITTED_KINDS = [
  'listing_offer', 'listing_offer_update', 'seller_offer',
  'seller_offer_update', 'follower_offer', 'viewing',
  'deal_confirmation', 'delivery_pin', 'delivery_confirmed',
  'blind_rating_submitted', 'blind_rating_revealed', 'deal_receipt',
  'inspection_checklist', 'buy_request_response', 'bundle_offer',
  'bundle_update', 'rental_update', 'reservation_update',
  'auction_outbid', 'test',
  'listing_approved', 'listing_rejected', 'listing_removed',
];

test('every emitted kind has a specific template in all locales', () => {
  // S06: economy kinds have no template and are never emitted.
  for (const kind of ['coins_granted', 'viewing_stake']) {
    assert.equal(BUILTIN_TEMPLATES[kind], undefined, kind);
  }
  for (const kind of EMITTED_KINDS) {
    const tpl = BUILTIN_TEMPLATES[kind];
    assert.ok(tpl, `missing template for ${kind}`);
    for (const loc of LOCALES) {
      const pair = tpl[loc];
      assert.ok(Array.isArray(pair) && pair[0] && pair[1],
        `${kind}/${loc} incomplete`);
      const rendered = renderNotificationText(
        kind, `notifications.${kind}.title`,
        { title: 'سيارة للبيع' }, loc);
      assert.ok(rendered.title && rendered.body, `${kind}/${loc} blank`);
      assert.notEqual(rendered.title,
        renderNotificationText('no_such_kind_xyz', null, {}, loc).title,
        `${kind}/${loc} still generic`);
      assert.ok(!/\{\w+\}/.test(rendered.title + rendered.body),
        `${kind}/${loc} leaves a raw placeholder`);
    }
  }
});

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
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', now, now);
  let seq = 0;
  for (const [id, role] of [['mod-eg', 'moderator'], ['u-eg', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000000${seq++}`, role, now, now);
  }
  return db;
}

function seedListing(db, id, status) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, 'EGP', status, now, now, now + 86_400_000, now, now);
}

async function token(sub, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, tok, body = {}, method = 'POST') {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
    body: JSON.stringify(body),
  });
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    PUBLIC_SITE_URL: 'https://example.test', INDEXNOW_KEY: 'testkey123456',
  };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('admin approve/reject/delete notify the seller once each', async () => {
  const db = makeDb();
  seedListing(db, 'l-pending', 'pending_review');
  seedListing(db, 'l-active', 'active');
  seedListing(db, 'l-doomed', 'active');
  const mod = await token('mod-eg', 'moderator');
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200 });
  try {
    assert.equal((await call(db, '/api/admin/listings/l-pending/approve',
      mod, { reason: 'ok' })).status, 200);
    // Idempotent re-approve must not notify again.
    const again = await call(db, '/api/admin/listings/l-pending/approve',
      mod, { reason: 'ok' });
    assert.equal(again.status, 200);
    assert.equal(again.json.already_approved, true);
    assert.equal((await call(db, '/api/admin/listings/l-active/reject',
      mod, { reason: 'bad' })).status, 200);
    assert.equal((await call(db, '/api/admin/listings/l-doomed',
      mod, { reason: 'spam' }, 'DELETE')).status, 200);
  } finally {
    globalThis.fetch = origFetch;
  }
  const rows = db.prepare(
    'SELECT kind, deep_link, params_json FROM notifications ' +
    "WHERE user_id = 'u-eg' ORDER BY kind").all().map((r) => ({ ...r }));
  assert.deepEqual(rows.map((r) => r.kind),
    ['listing_approved', 'listing_rejected', 'listing_removed']);
  assert.equal(rows[0].deep_link, '/listing/l-pending');
  assert.equal(rows[1].deep_link, '/my-listings');
  assert.equal(rows[2].deep_link, '/my-listings');
  for (const row of rows) {
    const params = JSON.parse(row.params_json);
    assert.equal(params.title, 'سيارة للبيع');
    const rendered = renderNotificationText(
      row.kind, `notifications.${row.kind}.title`, params, 'ar');
    assert.ok(rendered.body.includes('سيارة للبيع'),
      `${row.kind} body must name the listing`);
  }
});
