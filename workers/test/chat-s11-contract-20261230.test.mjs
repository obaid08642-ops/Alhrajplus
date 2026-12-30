// S11 chat contract (2026-12-30): two accounts through the exact
// client payloads web/mobile now send — open conversation (real cv_
// id), list shape, latest-first history + before_seq paging, receipts
// watermark, typing/edit events, live location, block/report with
// server reasons, private signed media invalidated on delete, and
// the unified 4000-char text cap. Real SQLite + migrations + DO shim
// (harness mirrored from chat.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { handleRequest } from '../src/index.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { doName, normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  OFFLINE_QUEUE,
  checkChatBlock,
  detectSafetyWarnings,
  guardianCheck,
  nextCallState,
  nextRetryDelayMs,
  parseIceServers,
  shouldRetrySend,
  validateBid,
  validateSend,
} from '../src/chat.mjs';

const KEY = 'test-signing-key-phase4-chat-suite';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
      },
      async first() {
        const row = stmt.get(...values.map((v) => v ?? null));
        return row ? { ...row } : null;
      },
      async run() {
        const info = stmt.run(...values.map((v) => v ?? null));
        return { meta: { changes: Number(info.changes) } };
      },
      _sql: sql,
      _values: values,
    });
    return wrap([]);
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}

/** DO namespace shim: one real DO instance per name, with hibernation-
 *  shaped state (storage map, acceptWebSocket, tags). */
function doNamespace(Klass, envRef) {
  const instances = new Map();
  return {
    instances,
    idFromName: (name) => name,
    get(name) {
      if (!instances.has(name)) {
        const storage = new Map();
        const tags = new Map();
        const state = {
          storage: {
            get: async (k) => storage.get(k),
            put: async (k, v) => { storage.set(k, v); },
          },
          acceptWebSocket: (ws, wsTags) => { tags.set(ws, wsTags ?? []); },
          getWebSockets: () => [...tags.keys()],
          getTags: (ws) => tags.get(ws) ?? [],
        };
        instances.set(name, new Klass(state, envRef.env));
      }
      const instance = instances.get(name);
      return { fetch: (request) => instance.fetch(request) };
    },
  };
}

function makeEnv(db) {
  const envRef = { env: null };
  const objects = new Map();
  const env = {
    DB: d1Shim(db),
    MEDIA: {
      objects,
      async get(key, opts) {
        const bytes = objects.get(key);
        if (!bytes) return null;
        const slice = opts?.range
          ? bytes.slice(opts.range.offset,
            opts.range.offset + (opts.range.length ?? bytes.length))
          : bytes;
        return { body: new Response(slice).body };
      },
      async delete(keys) {
        for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
      },
    },
    SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef),
  };
  envRef.env = env;
  return env;
}

// Real sessions only (main #337): sid claim backed by a live
// sessions row, exactly like login; ghost users fail closed.
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok),
      await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = (headers, body, method = 'POST') => ({
  method, headers, body: JSON.stringify(body),
});
const call = (env, path, init) =>
  handlePhase4Route(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    // Unified missed_call/auction_outbid push path (2026-12-29)
    // needs the Phase 6 notification columns/tables.
    '0021_phase6_notifications.sql', '0019_phase5_trust.sql',
    '0035_chat_privacy_legacy.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug] of [
    ['cat-eg-cars', 'EG', 'cars'], ['cat-sa-cars', 'SA', 'cars'],
  ]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, slug, 'سيارات', now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'], ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  const users = [
    ['seller-eg', 'EG', 'بائع مصري'], ['buyer-eg', 'EG', 'مشتري مصري'],
    ['buyer-eg2', 'EG', 'مشتري ثان'], ['seller-sa', 'SA', 'بائع سعودي'],
    ['buyer-sa', 'SA', 'مشتري سعودي'],
  ];
  users.forEach(([id, cc, name], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`, `+20100000030${i}`, now, now, now);
  });
  const listing = (id, cc, seller, cat, city, title, currency) => {
    ins(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
      'attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, seller, cat, city, id, title, 'وصف', normalizeArabic(title), 'وصف',
      50000000, currency, 'fixed', 'active', '{}', now, now,
      now + 86400_000, now, now,
    );
  };
  listing('lst-eg-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'النترا مصرية', 'EGP');
  listing('lst-eg-2', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'سيراتو مصرية', 'EGP');
  listing('lst-sa-1', 'SA', 'seller-sa', 'cat-sa-cars', 'city-riyadh', 'كامري سعودية', 'SAR');
  // Chat media owned by buyer-eg (EG, ready) + a foreign-scope trap.
  const media = (id, cc, owner, kind, scope, status) => {
    ins(
      'INSERT INTO media_assets (id,country_code,owner_id,kind,scope,r2_key,mime_type,' +
      'size_bytes,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, cc, owner, kind, scope,
      `${cc.toLowerCase()}/media/${scope}/${owner}/${id}-main.jpg`,
      kind === 'audio' ? 'audio/ogg' : 'image/jpeg', 12345, status, now,
    );
  };
  media('med-eg-img', 'EG', 'buyer-eg', 'image', 'chat', 'ready');
  media('med-eg-voice', 'EG', 'buyer-eg', 'audio', 'chat', 'ready');
  media('med-eg-listing', 'EG', 'buyer-eg', 'image', 'listing', 'ready');
  media('med-sa-img', 'SA', 'buyer-sa', 'image', 'chat', 'ready');
  return db;
}

const send = async (env, headers, body) =>
  bodyOf(await call(env, '/api/chat/send', jsonInit(headers, body)));
let cmSeq = 0;
const cm = () => `cm-s11-${++cmSeq}-${Math.random().toString(36).slice(2, 8)}`;

test('S11 open/list: real cv_ id, name/text/unread in list shape', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const opened = await bodyOf(await call(env, '/api/chat/conversations',
    jsonInit(buyer, { receiver_id: 'seller-eg', listing_id: 'lst-eg-1' })));
  assert.equal(opened.status, 200);
  assert.match(opened.body.conversation_id, /^cv_[0-9a-f]{32}$/);
  assert.equal(opened.body.other_user_id, 'seller-eg');
  assert.equal(opened.body.other_name, 'بائع مصري');
  assert.equal(opened.body.listing_title, 'النترا مصرية');
  const convoId = opened.body.conversation_id;
  // Re-open is idempotent: same id, no duplicate conversation.
  const again = await bodyOf(await call(env, '/api/chat/conversations',
    jsonInit(seller, { receiver_id: 'buyer-eg', listing_id: 'lst-eg-1' })));
  assert.equal(again.body.conversation_id, convoId);
  // Opening alone sends nothing (no auto-message in the user's name).
  const empty = await bodyOf(await call(env, `/api/chat/messages/${convoId}`,
    { headers: seller }));
  assert.equal(empty.body.messages.length, 0);
  const sent = await send(env, buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: cm(), text: 'العربية لسه موجودة؟',
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.message.conversation_id, convoId);
  const list = await bodyOf(await call(env, '/api/chat/conversations',
    { headers: seller }));
  assert.equal(list.status, 200);
  const row = list.body.conversations.find((c) => c.id === convoId);
  assert.ok(row, 'conversation in seller list');
  assert.equal(row.other_user_id, 'buyer-eg');
  assert.equal(row.other_name, 'مشتري مصري');
  assert.equal(row.last_message.text, 'العربية لسه موجودة؟');
  assert.equal(row.unread_count, 1);
});

test('S11 history: latest page first, before_seq pages older, receipts advance', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const opened = await bodyOf(await call(env, '/api/chat/conversations',
    jsonInit(buyer, { receiver_id: 'seller-eg', listing_id: 'lst-eg-1' })));
  const convoId = opened.body.conversation_id;
  for (let i = 1; i <= 5; i += 1) {
    const r = await send(env, buyer, {
      receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
      client_msg_id: cm(), text: `رسالة ${i}`,
    });
    assert.equal(r.status, 201);
  }
  const latest = await bodyOf(await call(env,
    `/api/chat/messages/${convoId}?limit=2`, { headers: seller }));
  assert.deepEqual(latest.body.messages.map((m) => m.seq), [4, 5]);
  assert.equal(latest.body.has_more, true);
  assert.equal(latest.body.unread_count, 5);
  const older = await bodyOf(await call(env,
    `/api/chat/messages/${convoId}?before_seq=4&limit=2`, { headers: seller }));
  assert.deepEqual(older.body.messages.map((m) => m.seq), [2, 3]);
  // Receipts via the exact REST body both clients send.
  const receipts = await bodyOf(await call(env,
    `/api/chat/conversations/${convoId}/state`,
    jsonInit(seller, { delivered_seq: 5, read_seq: 5 }, 'PUT')));
  assert.equal(receipts.status, 200);
  const after = await bodyOf(await call(env, `/api/chat/messages/${convoId}`,
    { headers: seller }));
  assert.equal(after.body.unread_count, 0);
  const buyerView = await bodyOf(await call(env, `/api/chat/messages/${convoId}`,
    { headers: buyer }));
  assert.equal(buyerView.body.other_read_seq, 5);
  assert.equal(buyerView.body.messages.at(-1).status, 'seen');
  // Watermark never goes backwards.
  await bodyOf(await call(env, `/api/chat/conversations/${convoId}/receipts`,
    jsonInit(seller, { read_seq: 2 })));
  const still = await bodyOf(await call(env, `/api/chat/messages/${convoId}`,
    { headers: buyer }));
  assert.equal(still.body.other_read_seq, 5);
});

test('S11 typing/edit/text cap 4000', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const opened = await bodyOf(await call(env, '/api/chat/conversations',
    jsonInit(buyer, { receiver_id: 'seller-eg', listing_id: 'lst-eg-1' })));
  const convoId = opened.body.conversation_id;
  const typing = await bodyOf(await call(env,
    `/api/chat/conversations/${convoId}/typing`,
    jsonInit(buyer, { typing: true })));
  assert.equal(typing.status, 200);
  const ok4000 = await send(env, buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: cm(), text: 'أ'.repeat(4000),
  });
  assert.equal(ok4000.status, 201);
  const tooLong = await send(env, buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: cm(), text: 'أ'.repeat(4001),
  });
  assert.equal(tooLong.status, 400);
  const edited = await bodyOf(await call(env,
    `/api/chat/messages/${ok4000.body.message.id}`,
    jsonInit(buyer, { text: 'نص معدّل' }, 'PATCH')));
  assert.equal(edited.status, 200);
  assert.equal(edited.body.message.text, 'نص معدّل');
  assert.ok(edited.body.message.edited_at > 0);
});

test('S11 live location: client body accepted, share id in message payload', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const created = await bodyOf(await call(env, '/api/chat/location-share',
    jsonInit(buyer, {
      receiver_id: 'seller-eg', listing_id: 'lst-eg-1', kind: 'location',
      live: true, lat: 30.05, lng: 31.25, duration_ms: 900000,
      client_msg_id: cm(),
    })));
  assert.equal(created.status, 201);
  assert.ok(created.body.share_id);
  assert.equal(created.body.message.payload.live_share_id,
    created.body.share_id);
  assert.ok(created.body.message.payload.expires_at > Date.now());
  const got = await bodyOf(await call(env,
    `/api/chat/location-share/${created.body.share_id}`,
    { headers: seller }));
  assert.equal(got.status, 200);
  assert.equal(got.body.share.lat, 30.05);
  assert.equal(got.body.share.live, 1);
  const stopped = await bodyOf(await call(env,
    `/api/chat/location-share/${created.body.share_id}/stop`,
    jsonInit(buyer, {})));
  assert.equal(stopped.status, 200);
  assert.ok(stopped.body.share.stopped_at > 0);
});

test('S11 block/report with server reasons; blocked send refused both ways', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const sent = await send(env, buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: cm(), text: 'رسالة للاختبار',
  });
  const msgId = sent.body.message.id;
  const badReason = await bodyOf(await call(env,
    `/api/chat/messages/${msgId}/report`,
    jsonInit(seller, { reason: 'totally_bogus_reason' })));
  assert.equal(badReason.status, 400);
  const reported = await bodyOf(await call(env,
    `/api/chat/messages/${msgId}/report`,
    jsonInit(seller, { reason: 'scam', details: 'طلب تحويل مقدم' })));
  assert.equal(reported.status, 200);
  assert.equal(reported.body.reported, true);
  const blocked = await bodyOf(await call(env, '/api/blocks/buyer-eg',
    jsonInit(seller, {})));
  assert.equal(blocked.status, 200);
  const status = await bodyOf(await call(env, '/api/blocks/buyer-eg/status',
    { headers: seller }));
  assert.equal(status.body.blocked_by_me, true);
  const refused = await send(env, buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: cm(), text: 'محاولة بعد الحظر',
  });
  assert.ok(refused.status >= 400, `blocked send refused (${refused.status})`);
  const unblocked = await bodyOf(await call(env, '/api/blocks/buyer-eg',
    { method: 'DELETE', headers: seller }));
  assert.equal(unblocked.status, 200);
  const status2 = await bodyOf(await call(env, '/api/blocks/buyer-eg/status',
    { headers: seller }));
  assert.equal(status2.body.blocked_by_me, false);
});

test('S11 private media: signed short URL serves, delete-for-all invalidates', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const key = 'eg/media/chat/buyer-eg/med-eg-img-main.jpg';
  env.MEDIA.objects.set(key, new TextEncoder().encode('fake-jpeg-bytes'));
  const sent = await send(env, buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: cm(), kind: 'image', media_id: 'med-eg-img', text: '',
  });
  assert.equal(sent.status, 201);
  const url = sent.body.message.media.url;
  assert.match(url, /^\/api\/chat\/media\/med-eg-img\?v=main&c=EG&exp=\d+&sig=/);
  assert.ok(!url.includes('media.shaary.net'), 'never a public R2 link');
  const served = await call(env, url, {});
  assert.equal(served.status, 200);
  assert.equal(await served.text(), 'fake-jpeg-bytes');
  assert.equal(served.headers.get('cache-control'), 'private, no-store');
  const tampered = await call(env, url.replace(/sig=[^&]+/, 'sig=AAAAAAAAAAAAAAAAAAAAAAAA'), {});
  assert.equal(tampered.status, 404);
  // Delete-for-all: link dies immediately and bytes are retired.
  const deleted = await bodyOf(await call(env,
    `/api/chat/messages/${sent.body.message.id}`,
    { method: 'DELETE', headers: buyer }));
  assert.equal(deleted.status, 200);
  const afterDelete = await call(env, url, {});
  assert.equal(afterDelete.status, 404);
  assert.equal(env.MEDIA.objects.has(key), false);
  const row = db.prepare(
    'SELECT deleted_at FROM media_assets WHERE id = ?').get('med-eg-img');
  assert.ok(row.deleted_at > 0);
  void seller;
});

test('S11 presence privacy: online_visible=0 hides online/last-seen', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  await bodyOf(await call(env, '/api/chat/presence', jsonInit(seller, {})));
  const visible = await bodyOf(await call(env, '/api/chat/presence/seller-eg',
    { headers: buyer }));
  assert.equal(visible.body.online, true);
  db.prepare('UPDATE users SET online_visible = 0 WHERE id = ?')
    .run('seller-eg');
  const hidden = await bodyOf(await call(env, '/api/chat/presence/seller-eg',
    { headers: buyer }));
  assert.equal(hidden.body.online, false);
  assert.equal(hidden.body.last_seen, null);
});
