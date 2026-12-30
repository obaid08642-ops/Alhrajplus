// Slice A launch gaps 2026-12-29: listing auto-approve decision,
// TURN guard status (no minting), global chat search.
// Real SQLite + every real migration; provider fetch is fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { autoApproveDecision } from '../src/auto-approve.mjs';
import { maybeAutoApprove } from '../src/listings-routes.ts';
import { createIceResolver } from '../src/turn.mjs';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-slicea-20261229';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(
          ...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
  };
  return {
    prepare: wrapStmt,
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function doNamespace(Cls, envRef) {
  const instances = new Map();
  return {
    idFromName: (name) => name,
    get(id) {
      if (!instances.has(id)) {
        const storage = new Map();
        instances.set(id, new Cls({
          storage: {
            async get(k) { return storage.get(k); },
            async put(k, v) { storage.set(k, v); },
            async delete(k) { storage.delete(k); },
          },
          getWebSockets: () => [],
          acceptWebSocket: () => {},
        }, envRef.env));
      }
      const inst = instances.get(id);
      return { fetch: (req) => inst.fetch(req) };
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
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  ['seller-eg', 'buyer-eg', 'other-eg'].forEach((id, i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000050${i}`,
      now, now, now);
  });
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'lst-1',
    'كنبة', 'وصف كافٍ', normalizeArabic('كنبة'), 'وصف',
    100000, 'EGP', 'pending_review', now, now, now);
  return { db, now };
}

test('auto-approve decision is fail-closed', () => {
  const clean = { envValue: 'on', status: 'pending_review',
    riskLevel: 'low', flags: [], contentChecked: true,
    aiStatus: 'clean', aiScore: 0.1 };
  assert.equal(autoApproveDecision(clean).approve, true);
  for (const patch of [
    { envValue: undefined }, { envValue: 'off' },
    { status: 'draft' }, { status: 'rejected' },
    { riskLevel: 'medium' }, { riskLevel: null },
    { flags: ['risk_high'] }, { flags: null },
    { flags: ['banned_word:حشيش'] },
    { flags: ['external_link'] }, { flags: ['bank_request'] },
    { flags: ['offsite_contact'] },
    // S08-A: absent/incomplete deterministic content scan
    // holds even with clean AI.
    { contentChecked: false }, { contentChecked: undefined },
    { aiStatus: 'skipped', aiScore: null },
    { aiStatus: 'flagged', aiScore: 0.9 },
    { aiScore: 0.6 }, { aiScore: Number.NaN },
  ]) {
    assert.equal(autoApproveDecision({ ...clean, ...patch })
      .approve, false, JSON.stringify(patch));
  }
});

test('maybeAutoApprove activates clean listing once, holds dirty',
  async () => {
    const { db } = makeDb();
    const env = { DB: d1Shim(db), LISTING_AUTO_APPROVE: 'on',
      SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
    const input = { id: 'lst-1', country: 'EG',
      sellerId: 'seller-eg', status: 'pending_review',
      riskLevel: 'low', flagsJson: null, contentChecked: true,
      ai: { status: 'clean', score: 0.05 } };
    assert.equal(await maybeAutoApprove(env, env.DB, input), true);
    const row = db.prepare(
      'SELECT status, published_at, expires_at, ' +
      'moderation_flags_json f FROM listings WHERE id = ?',
    ).get('lst-1');
    assert.equal(row.status, 'active');
    assert.ok(row.published_at > 0 && row.expires_at > row.published_at);
    assert.deepEqual(JSON.parse(row.f), ['auto_approved']);
    // Second call: status guard makes it a no-op.
    assert.equal(await maybeAutoApprove(env, env.DB,
      { ...input, status: 'pending_review' }), false);
  });

test('maybeAutoApprove holds when AI skipped or env off', async () => {
  const { db } = makeDb();
  const base = { id: 'lst-1', country: 'EG', sellerId: 'seller-eg',
    status: 'pending_review', riskLevel: 'low', flagsJson: null,
    ai: { status: 'skipped', score: null } };
  const envOn = { DB: d1Shim(db), LISTING_AUTO_APPROVE: 'on' };
  assert.equal(await maybeAutoApprove(envOn, envOn.DB, base), false);
  const envOff = { DB: d1Shim(db) };
  assert.equal(await maybeAutoApprove(envOff, envOff.DB,
    { ...base, ai: { status: 'clean', score: 0 } }), false);
  assert.equal(db.prepare(
    "SELECT status FROM listings WHERE id = 'lst-1'").get().status,
  'pending_review');
});

test('turn guardStatus reads usage without minting', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    assert.ok(String(url).includes('/graphql'), String(url));
    return { ok: true, async text() {
      return JSON.stringify({ data: { viewer: { accounts: [{
        callsTurnUsageAdaptiveGroups: [
          { sum: { egressBytes: 12345 } }],
      }] } } });
    } };
  };
  const resolver = createIceResolver({ fetchImpl });
  const env = {
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    TURN_ANALYTICS_API_TOKEN: 'analytics-token-value',
    TURN_KEY_ID: 'key-id-123456',
    TURN_KEY_API_TOKEN: 'turn-key-secret-value',
  };
  const st = await resolver.guardStatus(env);
  assert.equal(st.guard_state, 'ok');
  assert.equal(st.usage_bytes, 12345);
  assert.equal(st.limit_bytes, 995_000_000_000);
  assert.equal(st.dynamic_configured, true);
  assert.equal(st.account_id_set, true);
  assert.equal(st.analytics_token_set, true);
  assert.equal(calls, 1);
  const inactive = await createIceResolver({ fetchImpl })
    .guardStatus({});
  assert.equal(inactive.guard_state, 'inactive');
  assert.equal(inactive.dynamic_configured, false);
});

async function auth(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY,
    { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}` };
}

test('global chat search spans own conversations only', async () => {
  const { db, now } = makeDb();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const [cid, a, b] of [
    ['conv-1', 'seller-eg', 'buyer-eg'],
    ['conv-2', 'buyer-eg', 'other-eg'],
  ]) {
    ins('INSERT INTO conversations (id,country_code,listing_id,created_at,updated_at) VALUES (?,?,?,?,?)',
      cid, 'EG', 'lst-1', now, now);
    for (const uid of [a, b]) {
      ins('INSERT INTO conversation_participants (conversation_id,user_id,joined_at) VALUES (?,?,?)',
        cid, uid, now);
    }
  }
  const msg = (id, cid, sender, seq, body, at) => ins(
    'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, cid, 'EG', sender, `client-${id}-padding`, seq, 'text',
    body, at);
  msg('m-1', 'conv-1', 'buyer-eg', 1, 'هل الكنبة متاحة؟', now + 1);
  msg('m-2', 'conv-2', 'other-eg', 1, 'الكنبة عندي أرخص', now + 2);
  msg('m-3', 'conv-1', 'seller-eg', 2, 'نعم متاحة اليوم', now + 3);
  const envRef = {};
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef) };
  envRef.env = env;
  const headers = await auth('seller-eg');
  const url = new URL(
    'https://api.shaary.net/api/chat/search?q=' +
    encodeURIComponent('الكنبه'));
  const res = await handlePhase4Route(
    new Request(url, { headers }), env, url);
  assert.equal(res.status, 200);
  const body = await res.json();
  // Normalized query matches conv-1 only; conv-2 is not seller's.
  assert.deepEqual(body.messages.map((m) => m.id), ['m-1']);
  assert.equal(body.messages[0].conversation_id, 'conv-1');
  assert.equal(body.truncated, false);
  const unauth = await handlePhase4Route(
    new Request(url), env, url);
  assert.equal(unauth.status, 401);
});
