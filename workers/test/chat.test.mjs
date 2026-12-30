// Phase 4 gate tests: chat / auctions / calls. Real SQLite + real
// migrations (0001->0013) + D1 shim + a Durable Object namespace shim
// that instantiates the REAL ChatDO/AuctionDO classes per instance
// name (so serialization, dedupe, ordering, typing and broadcast run
// the production code path). Adversarial EG+SA isolation throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4Route } from '../src/chat-routes.ts';
import { handleRequest, handleScheduled } from '../src/index.ts';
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
  const env = {
    DB: d1Shim(db),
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
    '0021_phase6_notifications.sql',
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

async function sendText(env, headers, over = {}) {
  const res = await call(env, '/api/chat/send', jsonInit(headers, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    client_msg_id: `cm-${Math.random().toString(36).slice(2, 12)}`,
    text: 'السلام عليكم، العربية لسه موجودة؟',
    ...over,
  }));
  return bodyOf(res);
}

// --- pure logic ---------------------------------------------------------------
test('pure: guard blocks link/phone/otp, spares price/year/advice/filename', () => {
  assert.deepEqual(checkChatBlock('كلمني 01012345678').codes, ['phone_number']);
  assert.deepEqual(checkChatBlock('رقمي ٠١٠١٢٣٤٥٦٧٨').codes, ['phone_number']);
  assert.deepEqual(checkChatBlock('ادفع هنا pay.example.com').codes, ['external_link']);
  assert.deepEqual(checkChatBlock('ابعتلي رمز التحقق').codes, ['otp_code']);
  assert.deepEqual(checkChatBlock('wa.me/201012345678').codes, ['external_link']);
  assert.equal(checkChatBlock('السعر 5000 جنيه موديل 2020').blocked, false);
  assert.equal(checkChatBlock('لا تشارك رمز التحقق مع أحد').blocked, false);
  assert.equal(checkChatBlock('شوف photo.jpg').blocked, false);
  assert.equal(checkChatBlock('العربية موجودة؟').blocked, false);
  // Own-platform host exempt only when configured.
  assert.equal(checkChatBlock('شوف example.com/listing/1', ['example.com']).blocked, false);
});

test('pure: safety warnings, guardian, offline queue, call machine, bid, ice', () => {
  assert.deepEqual(
    detectSafetyWarnings('حول لي عربون قبل المقابله', 0).map((w) => w.code),
    ['advance_payment'],
  );
  assert.deepEqual(
    detectSafetyWarnings('كلمني واتساب', 0).map((w) => w.code),
    ['off_platform_early'],
  );
  assert.deepEqual(detectSafetyWarnings('كلمني واتساب', 99), []);
  assert.equal(guardianCheck('رابط التوصيل جاهز').risk, true);
  assert.equal(guardianCheck('العربية موجودة؟').risk, false);
  assert.equal(OFFLINE_QUEUE.maxAttempts, 8);
  assert.equal(nextRetryDelayMs(1, () => 1), 1000);
  assert.equal(nextRetryDelayMs(3, () => 1), 4000);
  assert.equal(nextRetryDelayMs(99, () => 1), 60000);
  assert.equal(shouldRetrySend('network'), true);
  assert.equal(shouldRetrySend(503), true);
  assert.equal(shouldRetrySend(422), false);
  assert.equal(nextCallState('ringing', 'accept', 'callee'), 'accepted');
  assert.equal(nextCallState('ringing', 'accept', 'caller'), null);
  assert.equal(nextCallState('ringing', 'timeout', 'system'), 'missed');
  assert.equal(nextCallState('accepted', 'end', 'caller'), 'ended');
  assert.equal(nextCallState('ended', 'accept', 'callee'), null);
  assert.equal(validateBid({
    amountMinor: 999, currentPriceMinor: null, startPriceMinor: 1000,
    minIncrementMinor: 100, endsAt: Date.now() + 1000, nowMs: Date.now(),
    status: 'live',
  }).error, 'bid_too_low');
  assert.equal(parseIceServers(undefined).turn_configured, false);
  assert.equal(parseIceServers('[{"urls":"turn:turn.example.com","username":"u","credential":"c"}]').turn_configured, true);
  assert.equal(parseIceServers('not json').turn_configured, false);
  // Credential-less TURN cannot relay: never report it configured,
  // and drop it (STUN fallback stays) instead of handing the peer
  // connection a relay that will reject allocation.
  const noCred = parseIceServers('[{"urls":"turn:turn.example.com"}]');
  assert.equal(noCred.turn_configured, false);
  assert.deepEqual(noCred.iceServers, [{ urls: 'stun:stun.cloudflare.com:3478' }]);
  const mixed = parseIceServers(
    '[{"urls":["stun:stun.example.com","turns:turn.example.com"]}]');
  assert.equal(mixed.turn_configured, false);
  assert.deepEqual(mixed.iceServers, [{ urls: 'stun:stun.example.com' }]);
  assert.equal(validateSend({ text: 'hi' }).error, 'client_msg_id_required');
  assert.equal(validateSend({ client_msg_id: 'cm-12345678', kind: 'location', location: { lat: 91, lng: 0 } }).error, 'location_invalid');
});

// --- guest gate -----------------------------------------------------------------
test('guest gate: chat/call/bid need account, auction reads are public', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const send = await bodyOf(await call(env, '/api/chat/send',
    jsonInit({ 'content-type': 'application/json' }, { text: 'hi' })));
  assert.equal(send.status, 401);
  assert.equal(send.body.code, 'auth_required');
  assert.equal(send.body.action, 'message');
  const convos = await bodyOf(await call(env, '/api/chat/conversations'));
  assert.equal(convos.status, 401);
  const bid = await bodyOf(await call(env, '/api/auctions/lst-eg-1/bid',
    jsonInit({ 'content-type': 'application/json' }, { amount_minor: 1 })));
  assert.equal(bid.status, 401);
  const active = await bodyOf(await call(env, '/api/auctions/active?country=EG'));
  assert.equal(active.status, 200);
  assert.equal(active.body.country_code, 'EG');
  const badCountry = await bodyOf(await call(env, '/api/auctions/active?country=XX'));
  assert.equal(badCountry.status, 400);
  assert.equal(badCountry.body.code, 'country_unsupported');
});

// --- send / dedupe / ordering ---------------------------------------------------
test('send: dedupe by client_msg_id, conflict on reuse, seq ordering under concurrency', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const first = await sendText(env, buyer, { client_msg_id: 'cm-first-0001' });
  assert.equal(first.status, 201);
  assert.equal(first.body.message.seq, 1);
  assert.equal(first.body.deduped, false);
  const retry = await sendText(env, buyer, { client_msg_id: 'cm-first-0001' });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.deduped, true);
  assert.equal(retry.body.message.id, first.body.message.id);
  assert.equal(retry.body.message.seq, 1);
  const conflict = await sendText(env, buyer, {
    client_msg_id: 'cm-first-0001', text: 'رسالة مختلفة تمامًا',
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'client_msg_id_conflict');
  // Same id aimed at a different receiver also conflicts (never a
  // silent second delivery).
  const crossReceiver = await sendText(env, buyer, {
    client_msg_id: 'cm-first-0001', receiver_id: 'buyer-eg2', listing_id: undefined,
  });
  assert.equal(crossReceiver.status, 409);

  // Ten concurrent sends through the same DO: seqs 2..11, each once.
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    sendText(env, buyer, {
      client_msg_id: `cm-conc-${String(i).padStart(4, '0')}`,
      text: `رسالة متزامنة رقم ${i}`,
    })));
  assert.ok(results.every((r) => r.status === 201));
  const seqs = results.map((r) => r.body.message.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const count = db.prepare('SELECT COUNT(*) AS n FROM messages').get();
  assert.equal(count.n, 11);
});

test('receipts: delivered/seen watermarks, unread, sync after_seq, typing', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const sent = await sendText(env, buyer, { client_msg_id: 'cm-rcpt-0001' });
  const convoId = sent.body.message.conversation_id;
  await sendText(env, buyer, { client_msg_id: 'cm-rcpt-0002', text: 'لسه متاحة؟' });

  const sellerSync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: seller },
  ));
  assert.equal(sellerSync.body.messages.length, 2);
  assert.equal(sellerSync.body.unread_count, 2);

  const typing = await bodyOf(await call(
    env, `/api/chat/conversations/${convoId}/typing`,
    jsonInit(seller, { typing: true }),
  ));
  assert.equal(typing.status, 200);
  const buyerSync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: buyer },
  ));
  assert.deepEqual(buyerSync.body.typing_user_ids, ['seller-eg']);
  assert.equal(buyerSync.body.messages[0].status, 'sent');

  const receipts = await bodyOf(await call(
    env, `/api/chat/conversations/${convoId}/receipts`,
    jsonInit(seller, { delivered_seq: 2, read_seq: 1 }),
  ));
  assert.equal(receipts.body.read_seq, 1);
  const after = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: buyer },
  ));
  assert.equal(after.body.messages[0].status, 'seen');
  assert.equal(after.body.messages[1].status, 'delivered');
  // Watermarks never move backwards.
  const back = await bodyOf(await call(
    env, `/api/chat/conversations/${convoId}/receipts`,
    jsonInit(seller, { read_seq: 0 }),
  ));
  assert.equal(back.body.read_seq, 1);
  // Reconnect sync returns only the tail after last known seq.
  const tail = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=1`, { headers: seller },
  ));
  assert.equal(tail.body.messages.length, 1);
  assert.equal(tail.body.messages[0].seq, 2);
});

test('guard: link/phone/otp blocked 422 with appeal, warnings attach, benign passes', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const blocked = await sendText(env, buyer, {
    client_msg_id: 'cm-guard-0001', text: 'كلمني على 01012345678',
  });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.code, 'chat_message_blocked');
  assert.deepEqual(blocked.body.blocked_codes, ['phone_number']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
  const event = db.prepare('SELECT * FROM chat_block_events').get();
  assert.ok(event);
  assert.ok(!String(event.text_hash).includes('01012345678'));
  const appeal = await bodyOf(await call(env, '/api/chat/safety/appeal',
    jsonInit(buyer, { note: 'ده رقم الإعلان نفسه' })));
  assert.equal(appeal.body.appeal_status, 'pending');

  const warned = await sendText(env, buyer, {
    client_msg_id: 'cm-guard-0002', text: 'حول لي عربون قبل المقابله عشان احجزها',
  });
  assert.equal(warned.status, 201);
  assert.deepEqual(
    warned.body.message.safety_warnings.map((w) => w.code), ['advance_payment'],
  );
  const benign = await sendText(env, buyer, {
    client_msg_id: 'cm-guard-0003', text: 'السعر النهائي 500000؟',
  });
  assert.equal(benign.status, 201);
  assert.deepEqual(benign.body.message.safety_warnings, []);

  const guardian = await bodyOf(await call(env, '/api/chat/guardian/check',
    jsonInit(buyer, { text: 'ابعت رمز التحقق اللي وصلك' })));
  assert.equal(guardian.body.risk, true);
  assert.equal(guardian.body.block.blocked, true);
});

test('reply/quote, reactions, edit, delete-for-all/me, star, search, forward', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const first = await sendText(env, buyer, { client_msg_id: 'cm-act-00001' });
  const convoId = first.body.message.conversation_id;
  const msgId = first.body.message.id;

  const reply = await sendText(env, seller, {
    client_msg_id: 'cm-act-00002', receiver_id: 'buyer-eg',
    text: 'أيوه موجودة، تعالى شوفها', reply_to_id: msgId,
  });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.message.payload.reply_quote.id, msgId);

  const react = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}/react`, jsonInit(seller, { emoji: '👍' }),
  ));
  assert.equal(react.body.reactions.length, 1);
  const unreact = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}/react`, jsonInit(seller, { emoji: null }),
  ));
  assert.equal(unreact.body.reactions.length, 0);
  const badReact = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}/react`, jsonInit(seller, { emoji: 'hello' }),
  ));
  assert.equal(badReact.status, 400);

  const edited = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}`,
    jsonInit(buyer, { text: 'السلام عليكم، العربية موجودة؟' }, 'PATCH'),
  ));
  assert.equal(edited.body.message.text, 'السلام عليكم، العربية موجودة؟');
  assert.ok(edited.body.message.edited_at);
  const editGuard = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}`,
    jsonInit(buyer, { text: 'كلمني 01012345678' }, 'PATCH'),
  ));
  assert.equal(editGuard.status, 422);
  const editOther = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}`,
    jsonInit(seller, { text: 'تعديل من الطرف التاني' }, 'PATCH'),
  ));
  assert.equal(editOther.status, 403);

  const star = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}/star`, jsonInit(seller, { starred: true }),
  ));
  assert.equal(star.body.starred, true);
  const starred = await bodyOf(await call(env, '/api/chat/starred', { headers: seller }));
  assert.equal(starred.body.messages.length, 1);

  const search = await bodyOf(await call(
    env, `/api/chat/conversations/${convoId}/search?q=${encodeURIComponent('موجودة')}`,
    { headers: buyer },
  ));
  assert.ok(search.body.messages.length >= 1);

  // Forward into a direct thread with buyer-eg2 (same country).
  const forwarded = await bodyOf(await call(env, '/api/chat/send', jsonInit(buyer, {
    receiver_id: 'buyer-eg2', client_msg_id: 'cm-act-fwd01',
    text: 'شوف الرد ده', forwarded_from_id: reply.body.message.id,
  })));
  assert.equal(forwarded.status, 201);
  assert.equal(forwarded.body.message.payload.forwarded_from_name, 'بائع مصري');

  const deleted = await bodyOf(await call(
    env, `/api/chat/messages/${msgId}`, { method: 'DELETE', headers: buyer },
  ));
  assert.equal(deleted.body.deleted, true);
  const sync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: seller },
  ));
  assert.equal(sync.body.messages[0].deleted_for_all, true);
  assert.equal(sync.body.messages[0].text, '');

  const replyId = reply.body.message.id;
  await call(env, `/api/chat/messages/${replyId}/delete-for-me`,
    jsonInit(buyer, {}));
  const buyerSync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: buyer },
  ));
  assert.ok(!buyerSync.body.messages.some((m) => m.id === replyId));
  const sellerSync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: seller },
  ));
  assert.ok(sellerSync.body.messages.some((m) => m.id === replyId));
});

test('media/voice/location message types + media ownership/scope/country traps', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const img = await sendText(env, buyer, {
    client_msg_id: 'cm-media-001', kind: 'image', media_id: 'med-eg-img', text: '',
  });
  assert.equal(img.status, 201);
  const voice = await sendText(env, buyer, {
    client_msg_id: 'cm-media-002', kind: 'audio', media_id: 'med-eg-voice',
    text: '', duration_ms: 4200, waveform: [0.1, 0.5, 1],
  });
  assert.equal(voice.status, 201);
  assert.equal(voice.body.message.payload.duration_ms, 4200);
  const wrongScope = await sendText(env, buyer, {
    client_msg_id: 'cm-media-003', kind: 'image', media_id: 'med-eg-listing', text: '',
  });
  assert.equal(wrongScope.status, 422);
  const foreignMedia = await sendText(env, buyer, {
    client_msg_id: 'cm-media-004', kind: 'image', media_id: 'med-sa-img', text: '',
  });
  assert.equal(foreignMedia.status, 404);
  const notMine = await sendText(env, await auth('seller-eg', 'EG'), {
    client_msg_id: 'cm-media-005', kind: 'image', media_id: 'med-eg-img',
    receiver_id: 'buyer-eg', text: '',
  });
  assert.equal(notMine.status, 404);

  const share = await bodyOf(await call(env, '/api/chat/location-share',
    jsonInit(buyer, {
      receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
      client_msg_id: 'cm-loc-00001', lat: 30.0444, lng: 31.2357,
      label: 'ميدان التحرير', live: true, duration_ms: 3600000,
    })));
  assert.equal(share.status, 201);
  assert.equal(share.body.message.kind, 'location');
  const shareId = share.body.share_id;
  const seller = await auth('seller-eg', 'EG');
  const seen = await bodyOf(await call(
    env, `/api/chat/location-share/${shareId}`, { headers: seller },
  ));
  assert.equal(seen.body.share.lat, 30.0444);
  const moved = await bodyOf(await call(
    env, `/api/chat/location-share/${shareId}`,
    jsonInit(buyer, { lat: 30.05, lng: 31.24 }, 'PATCH'),
  ));
  assert.equal(moved.body.share.lat, 30.05);
  const stopped = await bodyOf(await call(
    env, `/api/chat/location-share/${shareId}/stop`, jsonInit(buyer, {}),
  ));
  assert.ok(stopped.body.share.stopped_at);
  const afterStop = await bodyOf(await call(
    env, `/api/chat/location-share/${shareId}`,
    jsonInit(buyer, { lat: 30.06, lng: 31.25 }, 'PATCH'),
  ));
  assert.equal(afterStop.status, 409);
});

test('block/report: blocked pair cannot message either way, report stores', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const first = await sendText(env, buyer, { client_msg_id: 'cm-block-001' });
  const report = await bodyOf(await call(
    env, `/api/chat/messages/${first.body.message.id}/report`,
    jsonInit(seller, { reason: 'scam', details: 'طلب تحويل' }),
  ));
  assert.equal(report.body.reported, true);
  const blocked = await bodyOf(await call(
    env, '/api/blocks/buyer-eg', jsonInit(seller, { reason: 'spam' }),
  ));
  assert.equal(blocked.body.blocked, true);
  const status = await bodyOf(await call(
    env, '/api/blocks/seller-eg/status', { headers: buyer },
  ));
  assert.equal(status.body.blocked_me, true);
  const sendAfter = await sendText(env, buyer, { client_msg_id: 'cm-block-002' });
  assert.equal(sendAfter.status, 403);
  const sendReverse = await sendText(env, seller, {
    client_msg_id: 'cm-block-003', receiver_id: 'buyer-eg', text: 'رد',
  });
  assert.equal(sendReverse.status, 403);
  await call(env, '/api/blocks/buyer-eg', { method: 'DELETE', headers: seller });
  const sendAgain = await sendText(env, buyer, { client_msg_id: 'cm-block-004' });
  assert.equal(sendAgain.status, 201);
});

test('isolation adversarial: cross-country chat/auction/presence all 404, DB triggers hold', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyerEg = await auth('buyer-eg', 'EG');
  const buyerSa = await auth('buyer-sa', 'SA');
  const sent = await sendText(env, buyerEg, { client_msg_id: 'cm-iso-00001' });
  const convoId = sent.body.message.conversation_id;

  // SA actor reading the EG conversation: indistinguishable 404.
  const foreignSync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: buyerSa },
  ));
  assert.equal(foreignSync.status, 404);
  // EG actor messaging an SA account directly: 404.
  const directForeign = await bodyOf(await call(env, '/api/chat/send',
    jsonInit(buyerEg, {
      receiver_id: 'buyer-sa', client_msg_id: 'cm-iso-00002', text: 'سلام',
    })));
  assert.equal(directForeign.status, 404);
  // EG actor on an SA listing: 404.
  const foreignListing = await sendText(env, buyerEg, {
    client_msg_id: 'cm-iso-00003', receiver_id: 'seller-sa', listing_id: 'lst-sa-1',
  });
  assert.equal(foreignListing.status, 404);
  // Client country switch attempt on a private surface: 409.
  const switched = await sendText(env, buyerEg, {
    client_msg_id: 'cm-iso-00004', country_code: 'SA',
  });
  assert.equal(switched.status, 409);
  assert.equal(switched.body.code, 'country_switch_required');
  // Conversation list never contains the other country's thread.
  const saList = await bodyOf(await call(env, '/api/chat/conversations', { headers: buyerSa }));
  assert.equal(saList.body.conversations.length, 0);
  // Presence of a foreign user: 404.
  const presence = await bodyOf(await call(
    env, '/api/chat/presence/seller-eg', { headers: buyerSa },
  ));
  assert.equal(presence.status, 404);
  // DO instance names are country-prefixed by construction.
  assert.equal(doName('EG', 'chat', convoId), `eg:chat:${convoId}`);
  assert.throws(() => doName('XX', 'chat', convoId));
  // Database backstop: a message row in the wrong country is refused.
  assert.throws(() => db.prepare(
    'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) ' +
    "VALUES ('m-x',?,'SA','buyer-eg','cm-iso-db01',99,'text','x',?)",
  ).run(convoId, Date.now()), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO calls (id,country_code,conversation_id,caller_id,callee_id,client_call_id,created_at) ' +
    "VALUES ('c-x','SA',?,'buyer-eg','seller-eg','cc-iso-db01',?)",
  ).run(convoId, Date.now()), /country_isolation/);
});

test('presence/privacy: heartbeat, nobody hides, read-receipts off hides seen', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  await sendText(env, buyer, { client_msg_id: 'cm-pres-0001' });
  await call(env, '/api/chat/presence', jsonInit(seller, {}));
  const seen = await bodyOf(await call(
    env, '/api/chat/presence/seller-eg', { headers: buyer },
  ));
  assert.equal(seen.body.online, true);
  await call(env, '/api/chat/privacy',
    jsonInit(seller, { presence_visibility: 'nobody' }, 'PUT'));
  const hidden = await bodyOf(await call(
    env, '/api/chat/presence/seller-eg', { headers: buyer },
  ));
  assert.equal(hidden.body.online, false);
  assert.equal(hidden.body.last_seen_at, null);
  const self = await bodyOf(await call(
    env, '/api/chat/presence/seller-eg', { headers: seller },
  ));
  assert.equal(self.body.visible, true);

  // Read receipts off: seller reads, buyer still sees only delivered.
  await call(env, '/api/chat/privacy',
    jsonInit(seller, { read_receipts_enabled: false }, 'PUT'));
  const convos = await bodyOf(await call(env, '/api/chat/conversations', { headers: seller }));
  const convoId = convos.body.conversations[0].id;
  await call(env, `/api/chat/conversations/${convoId}/receipts`,
    jsonInit(seller, { delivered_seq: 1, read_seq: 1 }));
  const buyerSync = await bodyOf(await call(
    env, `/api/chat/messages/${convoId}?after_seq=0`, { headers: buyer },
  ));
  assert.equal(buyerSync.body.messages[0].status, 'delivered');
  assert.equal(buyerSync.body.other_read_seq, 0);
});

// --- calls ----------------------------------------------------------------------
test('calls: start/dedupe/glare/signal/accept/end/history + ice honesty', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const start = await bodyOf(await call(env, '/api/voice/calls', jsonInit(buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    kind: 'video', client_call_id: 'cc-call-0001',
  })));
  assert.equal(start.status, 201);
  assert.equal(start.body.call.state, 'ringing');
  const callId = start.body.call.id;
  const deduped = await bodyOf(await call(env, '/api/voice/calls', jsonInit(buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    kind: 'video', client_call_id: 'cc-call-0001',
  })));
  assert.equal(deduped.body.deduped, true);
  assert.equal(deduped.body.call.id, callId);
  // Glare: seller calling back while ringing conflicts.
  const glare = await bodyOf(await call(env, '/api/voice/calls', jsonInit(seller, {
    receiver_id: 'buyer-eg', listing_id: 'lst-eg-1',
    kind: 'audio', client_call_id: 'cc-call-0002',
  })));
  assert.equal(glare.status, 409);
  // Caller cannot accept own call.
  const selfAccept = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/respond`, jsonInit(buyer, { action: 'accept' }),
  ));
  assert.equal(selfAccept.status, 409);

  const offer = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/signal`, jsonInit(buyer, {
      type: 'offer', client_signal_id: 'cs-sig-00001',
      payload: { sdp: 'v=0 fake-offer' },
    }),
  ));
  assert.equal(offer.body.seq, 1);
  const offerRetry = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/signal`, jsonInit(buyer, {
      type: 'offer', client_signal_id: 'cs-sig-00001',
      payload: { sdp: 'v=0 fake-offer' },
    }),
  ));
  assert.equal(offerRetry.body.deduped, true);
  assert.equal(offerRetry.body.seq, 1);
  const accepted = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/respond`, jsonInit(seller, { action: 'accept' }),
  ));
  assert.equal(accepted.body.call.state, 'accepted');
  const ice = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/signal`, jsonInit(seller, {
      type: 'ice', client_signal_id: 'cs-sig-00002',
      payload: { candidate: { candidate: 'candidate:1 udp' } },
    }),
  ));
  assert.equal(ice.body.seq, 2);
  const signals = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/signals?after_seq=1`, { headers: buyer },
  ));
  assert.equal(signals.body.signals.length, 1);
  assert.equal(signals.body.signals[0].type, 'ice');
  const ended = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/end`, jsonInit(buyer, {}),
  ));
  assert.equal(ended.body.call.state, 'ended');
  const lateSignal = await bodyOf(await call(
    env, `/api/voice/calls/${callId}/signal`, jsonInit(buyer, {
      type: 'ice', client_signal_id: 'cs-sig-00003',
      payload: { candidate: { candidate: 'x' } },
    }),
  ));
  assert.equal(lateSignal.status, 409);

  const history = await bodyOf(await call(env, '/api/voice/calls', { headers: seller }));
  assert.equal(history.body.calls.length, 1);
  assert.equal(history.body.calls[0].direction, 'incoming');
  assert.equal(history.body.calls[0].state, 'ended');

  const iceServers = await bodyOf(await call(
    env, '/api/voice/ice-servers', { headers: buyer },
  ));
  // S12 direct-first default: STUN only, TURN on mode=relay only.
  assert.equal(iceServers.body.turn_configured, false);
  assert.equal(iceServers.body.mode, 'direct');
  assert.equal(iceServers.body.note, 'direct_first_relay_on_failure');
  const guestIce = await bodyOf(await call(env, '/api/voice/ice-servers'));
  assert.equal(guestIce.status, 401);
});

test('calls: missed sweep + notification, reject, masked-call never reveals number', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const masked = await bodyOf(await call(
    env, '/api/listings/lst-eg-1/masked-call',
    jsonInit(buyer, { kind: 'audio', client_call_id: 'cc-mask-0001' }),
  ));
  assert.equal(masked.status, 201);
  assert.equal(masked.body.masked, true);
  assert.equal(masked.body.phone_revealed, false);
  assert.ok(!JSON.stringify(masked.body).includes('+20'));
  const callId = masked.body.call.id;
  // Age the ring past the timeout; next read sweeps it to missed.
  db.prepare('UPDATE calls SET created_at = ? WHERE id = ?')
    .run(Date.now() - 60_000, callId);
  const history = await bodyOf(await call(env, '/api/voice/calls', { headers: seller }));
  assert.equal(history.body.calls[0].state, 'missed');
  assert.equal(history.body.calls[0].missed, true);
  assert.equal(history.body.missed_count, 1);
  const notif = db.prepare(
    "SELECT * FROM notifications WHERE kind = 'missed_call'",
  ).get();
  assert.ok(notif);
  assert.equal(notif.country_code, 'EG');

  const own = await bodyOf(await call(
    env, '/api/listings/lst-eg-1/masked-call',
    jsonInit(seller, { client_call_id: 'cc-mask-0002' }),
  ));
  assert.equal(own.status, 400);
  db.prepare('UPDATE listings SET contact_hidden = 1 WHERE id = ?').run('lst-eg-2');
  const hidden = await bodyOf(await call(
    env, '/api/listings/lst-eg-2/masked-call',
    jsonInit(buyer, { client_call_id: 'cc-mask-0003' }),
  ));
  assert.equal(hidden.status, 403);

  const second = await bodyOf(await call(env, '/api/voice/calls', jsonInit(buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    kind: 'audio', client_call_id: 'cc-call-0010',
  })));
  const rejected = await bodyOf(await call(
    env, `/api/voice/calls/${second.body.call.id}/respond`,
    jsonInit(seller, { action: 'reject' }),
  ));
  assert.equal(rejected.body.call.state, 'rejected');
});


// --- S12 call lifecycle ---------------------------------------------------------
test('S12: client-shaped signals, accept survives ring timeout, callee ends, busy no leak', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const third = await auth('buyer-eg2', 'EG');
  const start = await bodyOf(await call(env, '/api/voice/calls', jsonInit(buyer, {
    receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
    kind: 'video', client_call_id: 'cc-s12-00001',
  })));
  assert.equal(start.status, 201);
  const callId = start.body.call.id;
  // Exact client wire shape: payload:{data:{...}} (was rejected
  // sdp_required/candidate_invalid before S12).
  const offer = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/signal`, jsonInit(buyer, {
      type: 'offer', client_signal_id: 'cs-s12-00001',
      payload: { data: { type: 'offer', sdp: 'v=0 offer' } },
    })));
  assert.equal(offer.status, 201, JSON.stringify(offer.body));
  // Direction guard: callee cannot offer, caller cannot answer.
  const badOffer = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/signal`, jsonInit(seller, {
      type: 'offer', client_signal_id: 'cs-s12-00002',
      payload: { data: { type: 'offer', sdp: 'v=0 x' } },
    })));
  assert.equal(badOffer.status, 409);
  const accepted = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/respond`,
    jsonInit(seller, { action: 'accept' })));
  assert.equal(accepted.body.call.state, 'accepted');
  assert.ok(accepted.body.call.answered_at > 0);
  const answer = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/signal`, jsonInit(seller, {
      type: 'answer', client_signal_id: 'cs-s12-00003',
      payload: { data: { type: 'answer', sdp: 'v=0 answer' } },
    })));
  assert.equal(answer.status, 201);
  const ice = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/signal`, jsonInit(buyer, {
      type: 'ice', client_signal_id: 'cs-s12-00004',
      payload: { data: { candidate: 'candidate:1 udp 1 1.2.3.4 9 typ srflx',
        sdpMid: '0', sdpMLineIndex: 0 } },
    })));
  assert.equal(ice.status, 201, JSON.stringify(ice.body));
  for (const [type, data] of [['mute', { muted: true }],
    ['video_toggle', { camera_on: false }],
    ['renegotiate', { reason: 'ice_restart_request' }]]) {
    const sig = await bodyOf(await call(env,
      `/api/voice/calls/${callId}/signal`, jsonInit(seller, {
        type, client_signal_id: `cs-s12-${type}`,
        payload: { data },
      })));
    assert.equal(sig.status, 201, type);
  }
  // Age past the 45s ring timeout: an accepted call must NOT be
  // swept to missed and signals must keep working.
  db.prepare('UPDATE calls SET created_at = ? WHERE id = ?')
    .run(Date.now() - 120_000, callId);
  const live = await bodyOf(await call(env, `/api/voice/calls/${callId}`,
    { headers: seller }));
  assert.equal(live.body.call.state, 'accepted');
  const lateIce = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/signal`, jsonInit(seller, {
      type: 'ice', client_signal_id: 'cs-s12-00005',
      payload: { data: { candidate: 'candidate:2 udp' } },
    })));
  assert.equal(lateIce.status, 201);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'missed_call'",
  ).get().n, 0);
  // Busy: third party calling the callee mid-call gets a clean 409
  // with no call/conversation leak and creates no ringing row.
  const busy = await bodyOf(await call(env, '/api/voice/calls',
    jsonInit(third, {
      receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
      kind: 'audio', client_call_id: 'cc-s12-00002',
    })));
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'call_peer_busy');
  assert.equal(busy.body.call_id, undefined);
  assert.equal(busy.body.conversation_id, undefined);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM calls WHERE state = 'ringing'",
  ).get().n, 0);
  // Callee ends server-side.
  const ended = await bodyOf(await call(env,
    `/api/voice/calls/${callId}/end`, jsonInit(seller, {})));
  assert.equal(ended.body.call.state, 'ended');
  assert.ok(ended.body.call.duration_ms >= 0);
  // History contract: limit honored, peer name/direction/kind.
  const hist = await bodyOf(await call(env, '/api/voice/calls?limit=1',
    { headers: seller }));
  assert.equal(hist.body.calls.length, 1);
  assert.equal(hist.body.calls[0].state, 'ended');
  assert.equal(hist.body.calls[0].direction, 'incoming');
  assert.equal(hist.body.calls[0].kind, 'video');
  assert.equal(hist.body.calls[0].peer_id, 'buyer-eg');
  assert.equal(hist.body.calls[0].peer_name, 'مشتري مصري');
  const badLimit = await bodyOf(await call(env,
    '/api/voice/calls?limit=101', { headers: seller }));
  assert.equal(badLimit.status, 400);
});

test('S12: ICE direct-first, relay only on request; missed notifies once; SDP/ICE retention', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  env.TURN_ICE_SERVERS_JSON = JSON.stringify([
    { urls: 'turn:turn.example.com:3478', username: 'u1', credential: 'c1' },
  ]);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const direct = await bodyOf(await call(env, '/api/voice/ice-servers',
    { headers: buyer }));
  assert.equal(direct.body.mode, 'direct');
  assert.equal(direct.body.turn_configured, false);
  assert.ok(!JSON.stringify(direct.body).includes('turn:'));
  const relay = await bodyOf(await call(env,
    '/api/voice/ice-servers?mode=relay', { headers: buyer }));
  assert.equal(relay.body.mode, 'relay');
  assert.equal(relay.body.turn_configured, true);
  assert.ok(JSON.stringify(relay.body).includes('turn:turn.example.com'));
  const badMode = await bodyOf(await call(env,
    '/api/voice/ice-servers?mode=always', { headers: buyer }));
  assert.equal(badMode.status, 400);
  // Expired ring -> missed + exactly one notification across reads.
  const start = await bodyOf(await call(env, '/api/voice/calls',
    jsonInit(buyer, {
      receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
      kind: 'audio', client_call_id: 'cc-s12-00010',
    })));
  const callId = start.body.call.id;
  await call(env, `/api/voice/calls/${callId}/signal`, jsonInit(buyer, {
    type: 'offer', client_signal_id: 'cs-s12-00010',
    payload: { data: { type: 'offer', sdp: 'v=0 secret-sdp' } },
  }));
  db.prepare('UPDATE calls SET created_at = ? WHERE id = ?')
    .run(Date.now() - 60_000, callId);
  for (let i = 0; i < 2; i += 1) {
    const hist = await bodyOf(await call(env, '/api/voice/calls',
      { headers: seller }));
    assert.equal(hist.body.calls[0].state, 'missed');
    assert.equal(hist.body.missed_count, 1);
  }
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'missed_call'",
  ).get().n, 1);
  // Retention: terminal-call signals older than 1h are deleted by
  // the hourly cron cleanup; fresh signals survive.
  db.prepare('UPDATE calls SET ended_at = ? WHERE id = ?')
    .run(Date.now() - 2 * 3600_000, callId);
  db.exec(readFileSync(new URL(
    '../migrations/0057_s12_call_signal_retention.sql', import.meta.url),
  'utf8'));
  await handleScheduled(env, '0 * * * *');
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS n FROM call_signals WHERE call_id = ?',
  ).get(callId).n, 0);
});

// --- auctions ---------------------------------------------------------------------
test('auctions: create, guest state, serialized concurrent bids, dedupe, buy-now', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const buyer2 = await auth('buyer-eg2', 'EG');
  const now = Date.now();
  const created = await bodyOf(await call(env, '/api/auctions/lst-eg-1',
    jsonInit(seller, {
      start_price_minor: 100000, min_increment_minor: 5000,
      buy_now_price_minor: 500000, reserve_price_minor: 150000,
      starts_at: now - 1000, ends_at: now + 3600_000,
    })));
  assert.equal(created.status, 201);
  assert.equal(created.body.auction.status, 'live');

  const guestState = await bodyOf(await call(
    env, '/api/auctions/lst-eg-1/state?country=EG',
  ));
  assert.equal(guestState.status, 200);
  assert.equal(guestState.body.auction.reserve_met, false);
  const foreignState = await bodyOf(await call(
    env, '/api/auctions/lst-eg-1/state?country=SA',
  ));
  assert.equal(foreignState.status, 404);

  const tooLow = await bodyOf(await call(env, '/api/auctions/lst-eg-1/bid',
    jsonInit(buyer, { amount_minor: 90000, client_bid_id: 'cb-bid-00001' })));
  assert.equal(tooLow.status, 422);
  assert.equal(tooLow.body.minimum_minor, 100000);
  const sellerBid = await bodyOf(await call(env, '/api/auctions/lst-eg-1/bid',
    jsonInit(seller, { amount_minor: 200000, client_bid_id: 'cb-bid-00002' })));
  assert.equal(sellerBid.status, 403);

  // Concurrent escalating bids serialize in the auction DO: exactly the
  // valid ladder lands, seqs are contiguous, winner is the highest.
  const amounts = [100000, 110000, 120000, 130000, 140000, 160000];
  const results = await Promise.all(amounts.map((amount, i) =>
    call(env, '/api/auctions/lst-eg-1/bid', jsonInit(
      i % 2 ? buyer2 : buyer,
      { amount_minor: amount, client_bid_id: `cb-conc-${String(i).padStart(4, '0')}` },
    )).then(bodyOf)));
  const landed = results.filter((r) => r.status === 201);
  assert.ok(landed.length >= 1);
  const seqs = landed.map((r) => r.body.bid.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1));
  const state = await bodyOf(await call(env, '/api/auctions/lst-eg-1/state?country=EG'));
  assert.equal(state.body.auction.current_price_minor, 160000);
  assert.equal(state.body.auction.reserve_met, true);

  // S04 privacy: raw winner id never leaves the server; the 160000
  // bid (index 5, odd) was buyer2 by construction.
  assert.equal(state.body.auction.current_winner_id, undefined);
  assert.equal(state.body.auction.has_winner, true);
  const winnerHeaders = buyer2;
  const replay = await bodyOf(await call(env, '/api/auctions/lst-eg-1/bid',
    jsonInit(winnerHeaders, {
      amount_minor: 160000, client_bid_id: 'cb-conc-0005',
    })));
  assert.equal(replay.body.deduped, true);

  const buyNow = await bodyOf(await call(env, '/api/auctions/lst-eg-1/buy-now',
    jsonInit(buyer2, { client_bid_id: 'cb-buy-00001' })));
  assert.equal(buyNow.status, 201);
  assert.equal(buyNow.body.auction.status, 'sold');
  assert.equal(buyNow.body.auction.current_winner_id, undefined);
  assert.equal(buyNow.body.auction.has_winner, true);
  const afterSold = await bodyOf(await call(env, '/api/auctions/lst-eg-1/bid',
    jsonInit(buyer, { amount_minor: 600000, client_bid_id: 'cb-bid-00009' })));
  assert.equal(afterSold.status, 422);
  const bids = await bodyOf(await call(env, '/api/auctions/lst-eg-1/bids?country=EG'));
  assert.ok(bids.body.bids.some((b) => b.kind === 'buy_now'));
});

test('auctions: room messages/presence/live + anti-snipe + ended + isolation', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const buyerSa = await auth('buyer-sa', 'SA');
  const now = Date.now();
  await call(env, '/api/auctions/lst-eg-2', jsonInit(seller, {
    start_price_minor: 1000, min_increment_minor: 100,
    starts_at: now - 1000, ends_at: now + 60_000, // inside anti-snipe window
  }));
  const liveByBuyer = await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/room/live', jsonInit(buyer, { live: true }),
  ));
  assert.equal(liveByBuyer.status, 403);
  const live = await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/room/live', jsonInit(seller, { live: true }),
  ));
  assert.equal(live.body.auction.room_live, true);

  const roomMsg = await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/room/messages',
    jsonInit(buyer, { client_msg_id: 'cm-room-0001', body: 'بالتوفيق للجميع' }),
  ));
  assert.equal(roomMsg.status, 201);
  assert.equal(roomMsg.body.message.seq, 1);
  const roomGuard = await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/room/messages',
    jsonInit(buyer, { client_msg_id: 'cm-room-0002', body: 'كلمني 01012345678' }),
  ));
  assert.equal(roomGuard.status, 422);
  const presence = await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/room/presence', jsonInit(buyer, {}),
  ));
  assert.equal(presence.body.online_count, 1);
  const room = await bodyOf(await call(env, '/api/auctions/lst-eg-2/room?country=EG'));
  assert.equal(room.body.messages.length, 1);

  // SA bidder on the EG auction: 404 before the DO.
  const foreignBid = await bodyOf(await call(env, '/api/auctions/lst-eg-2/bid',
    jsonInit(buyerSa, { amount_minor: 5000, client_bid_id: 'cb-iso-00001' })));
  assert.equal(foreignBid.status, 404);

  // Anti-snipe: bid inside the final 120s extends the end.
  const before = (await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/state?country=EG',
  ))).body.auction.ends_at;
  const bid = await bodyOf(await call(env, '/api/auctions/lst-eg-2/bid',
    jsonInit(buyer, { amount_minor: 1000, client_bid_id: 'cb-snipe-001' })));
  assert.equal(bid.status, 201);
  assert.equal(bid.body.extended, true);
  assert.ok(bid.body.auction.ends_at > before);

  // Ended auction refuses bids.
  db.prepare('UPDATE auctions SET ends_at = ? WHERE listing_id = ?')
    .run(Date.now() - 1000, 'lst-eg-2');
  const late = await bodyOf(await call(env, '/api/auctions/lst-eg-2/bid',
    jsonInit(buyer, { amount_minor: 2000, client_bid_id: 'cb-snipe-002' })));
  assert.equal(late.status, 422);
  const endedState = await bodyOf(await call(
    env, '/api/auctions/lst-eg-2/state?country=EG',
  ));
  assert.equal(endedState.body.auction.status, 'ended');
});

// --- websocket broadcast ------------------------------------------------------------
test('websocket: DO broadcasts message/typing to peer socket, WS send runs guard', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const buyer = await auth('buyer-eg', 'EG');
  const seller = await auth('seller-eg', 'EG');
  const opened = await bodyOf(await call(env, '/api/chat/conversations',
    jsonInit(buyer, { receiver_id: 'seller-eg', listing_id: 'lst-eg-1' })));
  const convoId = opened.body.conversation_id;
  const instance = env.CHAT_DO.instances.get(doName('EG', 'chat', convoId));
  assert.ok(instance, 'chat DO instance exists after open');
  const fakeSocket = () => ({
    readyState: 1, sent: [],
    send(payload) { this.sent.push(JSON.parse(payload)); },
  });
  const sellerSocket = fakeSocket();
  const buyerSocket = fakeSocket();
  instance.registerSocket(sellerSocket, 'seller-eg');
  instance.registerSocket(buyerSocket, 'buyer-eg');

  await sendText(env, buyer, { client_msg_id: 'cm-ws-000001' });
  assert.ok(sellerSocket.sent.some((e) => e.type === 'message'));
  await call(env, `/api/chat/conversations/${convoId}/typing`,
    jsonInit(buyer, { typing: true }));
  assert.ok(sellerSocket.sent.some((e) => e.type === 'typing' && e.typing));
  assert.ok(!buyerSocket.sent.some((e) => e.type === 'typing'));

  // Sending over the socket itself: same engine, same guard.
  await instance.webSocketMessage(buyerSocket, JSON.stringify({
    op: 'send',
    send: {
      client_msg_id: 'cm-ws-000002', text: 'كلمني 01012345678',
    },
  }));
  const ack = buyerSocket.sent.find((e) => e.type === 'ack');
  assert.equal(ack.status, 422);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM messages WHERE client_msg_id = 'cm-ws-000002'").get().n,
    0,
  );
  await instance.webSocketMessage(sellerSocket, JSON.stringify({
    op: 'send',
    send: { client_msg_id: 'cm-ws-000003', text: 'تمام، موجودة' },
  }));
  assert.ok(buyerSocket.sent.some(
    (e) => e.type === 'message' && e.message.client_msg_id === 'cm-ws-000003',
  ));
});

// --- wiring ---------------------------------------------------------------------------
test('wiring: index.ts serves phase4 + media, guest gates intact', async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const guestSend = await handleRequest(
    req('/api/chat/send', jsonInit({ 'content-type': 'application/json' }, { text: 'x' })),
    env,
  );
  assert.equal(guestSend.status, 401);
  const active = await handleRequest(req('/api/auctions/active?country=SA'), env);
  assert.equal(active.status, 200);
  assert.equal((await active.json()).country_code, 'SA');
  const buyer = await auth('buyer-eg', 'EG');
  const sent = await handleRequest(
    req('/api/chat/send', jsonInit(buyer, {
      receiver_id: 'seller-eg', listing_id: 'lst-eg-1',
      client_msg_id: 'cm-wire-0001', text: 'سلام',
    })),
    env,
  );
  assert.equal(sent.status, 201);
  const mediaStatus = await handleRequest(req('/api/media/storage/status'), env);
  assert.equal(mediaStatus.status, 200);
});
