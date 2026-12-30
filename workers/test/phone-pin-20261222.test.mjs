// Urgent gap fix 2026-12-22: (1) guest/auth listing payloads must not
// carry contact_phone/seller phone anywhere (attrs included) -- reveal
// only via authenticated audited endpoint; (2) message-pin backend
// endpoint (group B client was client-only). Real SQLite + migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { publicListing, stripContactAttrs } from '../src/listings.mjs';

const KEY = 'test-signing-key-phonepin-phone-pin-suite';
const SECRET = '+201099988877';
let currentDb = null;
async function mint(sub, country) {
  const sid = crypto.randomUUID(); const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
function d1(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (v) => ({
        bind: (...m) => wrap([...v, ...m]),
        async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; },
      });
      return wrap([]);
    },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:'); currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of ['0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql', '0005_phase2_engagement.sql',
    '0006_phase2_discovery.sql', '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql', '0011_phase2_groupc.sql',
    '0012_gap_review.sql', '0013_phase3_media.sql', '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql', '0016_phase4_trade.sql', '0017_phase4_assist.sql',
    '0018_phase5_coins.sql', '0019_phase5_trust.sql', '0020_phase5_admin.sql',
    '0021_phase6_notifications.sql', '0022_phase7_seo.sql', '0023_groupc57_indexes.sql',
    '0024_gapfix_country_password_kyc.sql', '0025_groupc57_share_dedupe.sql',
    '0026_locations_completeness.sql', '0027_groupa_auth_search.sql',
    '0027_scale_indexes.sql', '0028_message_pins.sql',
    '0036_listing_detail_stamps.sql', '0031_boost_rank_scale.sql', '0037_listing_trust_snapshot.sql',
    '0051_referral_coins.sql',
    '0038_saved_search_alerts_risk_signal.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  ins("INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES ('cat-eg','EG','cars','سيارات',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES ('city-cairo','EG','adm2','cairo','القاهرة',?,?)", now, now);
  for (const [id, cc, phone] of [['seller-eg', 'EG', '+201000000001'], ['buyer-eg', 'EG', '+201000000002'],
    ['buyer-eg2', 'EG', '+201000000003'], ['buyer-sa', 'SA', '+966500000002']]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, id, phone, now, now);
  }
  const attrs = JSON.stringify({
    contact_phone: SECRET, contact_phone_source: 'draft', color: 'red',
    custom_fields: { whatsapp: SECRET, phone_model: 'Galaxy', nested: [{ email: 's@example.invalid' }] },
  });
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-cairo', 'lst-eg-1', 'سيارة للبيع', 'وصف',
    normalizeArabic('سيارة للبيع'), 'وصف', 5000000, 'EGP', 'fixed', 'active', attrs, 0, 1,
    now, now, now + 86400000, now, now);
  return { db, env: { DB: d1(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' } };
}

test('stripContactAttrs recursive, keeps legit keys', () => {
  const out = stripContactAttrs({ contact_phone: SECRET, Phone: SECRET, color: 'red', a: [{ whatsapp: SECRET, phone_model: 'x' }] });
  assert.deepEqual(out, { color: 'red', a: [{ phone_model: 'x' }] });
  const pub = publicListing({ id: 'x', attrs_json: JSON.stringify({ contact_phone: SECRET }) });
  assert.ok(!JSON.stringify(pub).includes(SECRET));
});

test('guest + auth detail/list/search payloads carry no phone; reveal audited only', async () => {
  const { db, env } = makeDb();
  for (const path of ['/api/listings/lst-eg-1?country=EG', '/api/listings?country=EG',
'/api/listings/by-slug/lst-eg-1?country=EG']) {
    const res = await handleRequest(req(path), env);
    assert.equal(res.status, 200, path);
    const text = await res.text();
    assert.ok(!text.includes(SECRET), `guest leak ${path}`);
    assert.ok(!text.includes('contact_phone'), `guest key ${path}`);
    assert.ok(!text.includes('+201000000001'), `account phone leak ${path}`);
  }
  // S15: recent is personal — guest gets 401, never a public feed.
  const recentGuest = await handleRequest(req('/api/listings/recent?country=EG'), env);
  assert.equal(recentGuest.status, 401);
  const buyer = await mint('buyer-eg', 'EG');
  const detail = await handleRequest(req('/api/listings/lst-eg-1?country=EG', { headers: buyer }), env);
  assert.ok(!(await detail.text()).includes(SECRET), 'auth detail must not carry phone either');
  // guest reveal denied
  let res = await handleRequest(req('/api/listings/lst-eg-1/reveal-contact?country=EG', { method: 'POST' }), env);
  assert.equal(res.status, 401);
  // foreign-country reveal indistinguishable 404
  const sa = await mint('buyer-sa', 'SA');
  res = await handleRequest(req('/api/listings/lst-eg-1/reveal-contact?country=SA', { method: 'POST', headers: sa }), env);
  assert.equal(res.status, 404);
  // auth reveal returns per-listing number + audit row
  res = await handleRequest(req('/api/listings/lst-eg-1/reveal-contact?country=EG', { method: 'POST', headers: buyer }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).phone, SECRET);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listing_contact_reveals').get().n, 1);
});

test('message pin: participant-only, cap 5, unpin, country isolation, list', async () => {
  const { db, env } = makeDb();
  const buyer = await mint('buyer-eg', 'EG');
  const outsider = await mint('buyer-eg2', 'EG');
  const sa = await mint('buyer-sa', 'SA');
  const now = Date.now(); const convo = 'convo-eg-1';
  db.prepare("INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,created_at,updated_at) VALUES (?,?,?,'direct',6,?,?)")
    .run(convo, 'EG', 'lst-eg-1', now, now);
  for (const u of ['buyer-eg', 'seller-eg']) {
    db.prepare('INSERT INTO conversation_participants (conversation_id,user_id,joined_at) VALUES (?,?,?)')
      .run(convo, u, now);
  }
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const id = `msg-pin-${i}`; ids.push(id);
    db.prepare('INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, convo, 'EG', 'buyer-eg', `cm-pin-${i}-abcdef`, i + 1, 'text', `رسالة ${i}`, now + i);
  }
  const pin = (headers, id, pinned) => handleRequest(req(`/api/chat/messages/${id}/pin`, {
    method: 'POST', headers, body: JSON.stringify({ pinned }),
  }), env);
  // outsider + foreign country: 404
  assert.equal((await pin(outsider, ids[0], true)).status, 404);
  assert.equal((await pin(sa, ids[0], true)).status, 404);
  for (let i = 0; i < 5; i++) {
    const res = await pin(buyer, ids[i], true);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await res.json()).pinned_message_ids.length, i + 1);
  }
  const over = await pin(buyer, ids[5], true);
  assert.equal(over.status, 409);
  assert.equal((await over.json()).error ?? 'pin_limit', 'pin_limit');
  // list pinned
  let res = await handleRequest(req(`/api/chat/conversations/${convo}/pinned`, { headers: buyer }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).pinned_message_ids.length, 5);
  res = await handleRequest(req(`/api/chat/conversations/${convo}/pinned`, { headers: outsider }), env);
  assert.equal(res.status, 404);
  // unpin frees a slot
  res = await pin(buyer, ids[0], false);
  assert.equal((await res.json()).pinned_message_ids.length, 4);
  res = await pin(buyer, ids[5], true);
  assert.equal(res.status, 200);
  // DB trigger: foreign-country pin row aborts
  assert.throws(() => db.prepare('INSERT INTO message_pins VALUES (?,?,?,?,?)')
    .run(ids[0], convo, 'SA', 'buyer-sa', Date.now()));
});
