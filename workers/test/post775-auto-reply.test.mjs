// Post-774 audit: the web+mobile seller auto-reply toggle saved
// seller_auto_replies (CRUD + preview) but no send path ever read
// it, so an enabled seller never auto-replied to an availability
// question -- the legacy _maybe_auto_reply hook was lost in the
// Workers port. Legacy semantics: opt-in only, availability
// questions on a listing conversation, 24h cooldown, marked
// auto_reply, template through the same hard link/phone guard as a
// manual send. Real SQLite + real migrations + real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sendMessage } from '../src/chat-engine.ts';
import { normalizeArabic } from '../src/logic.mjs';

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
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

const TEMPLATE = 'أهلًا، {title} لسه متاح بسعر {price} في {city}';

function makeDb({ enabled = 1, template = TEMPLATE } = {}) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  for (const [id, phone] of [['u-buyer', '+201000000501'],
    ['u-seller', '+201000000502']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, 'user', 'active',
      now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'u-seller', 'cat-eg', 'city-eg', 'lst-1',
    'عربية للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('عربية للبيع'),
    'وصف', 50000000, 'EGP', 'active', now, now, now);
  ins("INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,created_at,updated_at) VALUES ('c-1','EG','lst-1','direct',0,?,?)",
    now, now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,last_delivered_seq,last_read_seq,joined_at) VALUES ('c-1','u-buyer','buyer',0,0,?)",
    now);
  ins("INSERT INTO conversation_participants (conversation_id,user_id,role,last_delivered_seq,last_read_seq,joined_at) VALUES ('c-1','u-seller','seller',0,0,?)",
    now);
  ins('INSERT INTO seller_auto_replies (user_id,country_code,enabled,template,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'u-seller', 'EG', enabled, template, now, now);
  return { db, now };
}

const send = (db, now, clientId, text, actorId = 'u-buyer', payload = {}) =>
  sendMessage({
    db: d1Shim(db), country: 'EG', actorId, conversationId: 'c-1',
    now, allowedHosts: [],
  }, {
    client_msg_id: clientId, kind: 'text', text,
    media_id: null, reply_to_id: null, forwarded_from_id: null, payload,
  }, null);

const autoRows = (db) => db.prepare(
  "SELECT * FROM messages WHERE json_extract(payload_json, '$.auto_reply') = 1",
).all();
const notifCount = (db, userId) => db.prepare(
  'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?',
).get(userId).n;

test('enabled + availability question: marked auto-reply lands',
  async () => {
    const { db, now } = makeDb();
    const res = await send(db, now, 'cm-auto-0001', 'لسه متاح؟');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const rows = autoRows(db);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sender_id, 'u-seller');
    assert.equal(rows[0].seq, 2);
    assert.match(rows[0].body, /عربية للبيع/);
    assert.match(rows[0].body, /500000/);
    assert.match(rows[0].body, /القاهرة/);
    assert.equal(res.body.auto_reply_message.id, rows[0].id);
    assert.equal(res.events.length, 2);
    // Seller notified of the question, buyer of the auto-reply.
    assert.equal(notifCount(db, 'u-seller'), 1);
    assert.equal(notifCount(db, 'u-buyer'), 1);
    const convo = db.prepare(
      "SELECT last_seq FROM conversations WHERE id = 'c-1'").get();
    assert.equal(convo.last_seq, 2);
  });

test('disabled auto-reply: nothing extra lands (control)', async () => {
  const { db, now } = makeDb({ enabled: 0 });
  const res = await send(db, now, 'cm-auto-0002', 'لسه متاح؟');
  assert.equal(res.status, 201);
  assert.equal(autoRows(db).length, 0);
  assert.equal(res.body.auto_reply_message, undefined);
});

test('non-availability text: no auto-reply (control)', async () => {
  const { db, now } = makeDb();
  const res = await send(db, now, 'cm-auto-0003', 'آخر سعر كام؟');
  assert.equal(res.status, 201);
  assert.equal(autoRows(db).length, 0);
});

test('24h cooldown: second availability question gets no second reply',
  async () => {
    const { db, now } = makeDb();
    await send(db, now, 'cm-auto-0004', 'متاح؟');
    const res = await send(db, now + 60_000, 'cm-auto-0005', 'لسه موجود؟');
    assert.equal(res.status, 201);
    assert.equal(autoRows(db).length, 1);
    assert.equal(res.body.auto_reply_message, undefined);
  });

test('template with a phone number is guard-blocked, never sent',
  async () => {
    const { db, now } = makeDb({
      template: 'كلمني على 01001234567 وأنا أرد عليك',
    });
    const res = await send(db, now, 'cm-auto-0006', 'متاح؟');
    assert.equal(res.status, 201);
    assert.equal(autoRows(db).length, 0);
  });

test('buyer cannot spoof auto_reply payload or poison the cooldown',
  async () => {
    const { db, now } = makeDb();
    const spoof = await send(db, now, 'cm-auto-0007', 'سلام عليكم',
      'u-buyer', { auto_reply: true });
    assert.equal(spoof.status, 201);
    assert.equal(autoRows(db).length, 0);
    const res = await send(db, now + 1000, 'cm-auto-0008', 'متاح؟');
    assert.equal(res.status, 201);
    assert.equal(autoRows(db).length, 1);
  });

test('seller asking the buyer never triggers the seller auto-reply',
  async () => {
    const { db, now } = makeDb();
    const res = await send(db, now, 'cm-auto-0009', 'لسه متاح؟', 'u-seller');
    assert.equal(res.status, 201);
    assert.equal(autoRows(db).length, 0);
  });
