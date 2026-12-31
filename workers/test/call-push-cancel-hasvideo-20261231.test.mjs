// Server call push contract (2026-12-31): incoming-call push carries
// an explicit boolean hasVideo (mobile CallKit path reads it), and a
// ringing call cancelled/rejected by a peer pushes call_cancelled so
// the other device dismisses its native ringing UI. Real SQLite +
// real migrations, Expo fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pushIncomingCall, pushCallCancelled } from '../src/phase6-notifications.ts';
import { callView } from '../src/chat-engine.ts';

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
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  let seq = 0;
  for (const id of ['caller-eg', 'callee-eg']) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000003${seq++}`, now, now);
    ins('INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)',
      `sub-${id}`, id, 'EG', 'android', `ExponentPushToken[token-${id}-abcdefghij]`, now, now);
  }
  return db;
}

async function withExpoStub(fn) {
  const sent = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ data: { status: 'ok' } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(sent); } finally { globalThis.fetch = origFetch; }
}

test('incoming video call push carries hasVideo=true + call_kind', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  await withExpoStub(async (sent) => {
    const r = await pushIncomingCall({ DB: shim }, shim, {
      callId: 'call-v1', conversationId: 'conv-1', callerId: 'caller-eg',
      calleeId: 'callee-eg', country: 'EG', kind: 'video',
    });
    assert.equal(r.sent, 1);
    const expo = sent.find((s) => s.url.includes('exp.host'));
    assert.ok(expo, 'expo push sent');
    assert.equal(expo.body.data.type, 'incoming_call');
    assert.equal(expo.body.data.hasVideo, true);
    assert.equal(expo.body.data.call_kind, 'video');
    assert.equal(expo.body.data.call_id, 'call-v1');
    assert.ok(String(expo.body.data.deep_link).includes('video=1'));
  });
});

test('incoming audio call push carries hasVideo=false', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  await withExpoStub(async (sent) => {
    await pushIncomingCall({ DB: shim }, shim, {
      callId: 'call-a1', conversationId: 'conv-1', callerId: 'caller-eg',
      calleeId: 'callee-eg', country: 'EG', kind: 'audio',
    });
    const expo = sent.find((s) => s.url.includes('exp.host'));
    assert.equal(expo.body.data.hasVideo, false);
    assert.equal(expo.body.data.call_kind, 'audio');
  });
});

test('call cancel push reaches the ringing peer as call_cancelled', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  await withExpoStub(async (sent) => {
    const r = await pushCallCancelled({ DB: shim }, shim, {
      callId: 'call-v1', conversationId: 'conv-1', fromUserId: 'caller-eg',
      toUserId: 'callee-eg', country: 'EG', kind: 'video', state: 'cancelled',
    });
    assert.equal(r.sent, 1);
    const expo = sent.find((s) => s.url.includes('exp.host'));
    assert.ok(expo.body.to.includes('token-callee-eg'));
    assert.equal(expo.body.data.type, 'call_cancelled');
    assert.equal(expo.body.data.call_id, 'call-v1');
    assert.equal(expo.body.data.state, 'cancelled');
    assert.equal(expo.body.data.hasVideo, true);
    // No call_id in the deep link: tapping must not re-ring a dead call.
    assert.ok(!String(expo.body.data.deep_link).includes('call_id'));
  });
});

test('callView exposes hasVideo for WS/HTTP call payloads', () => {
  const base = {
    id: 'c1', country_code: 'EG', conversation_id: 'conv-1',
    caller_id: 'caller-eg', callee_id: 'callee-eg', state: 'ringing',
    created_at: 1,
  };
  assert.equal(callView({ ...base, kind: 'video' }, 'callee-eg').hasVideo, true);
  assert.equal(callView({ ...base, kind: 'audio' }, 'callee-eg').hasVideo, false);
});

test('cancel push refuses cross-country / self / malformed input', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  await withExpoStub(async (sent) => {
    const bad = await pushCallCancelled({ DB: shim }, shim, {
      callId: 'call-v1', conversationId: 'conv-1', fromUserId: 'caller-eg',
      toUserId: 'caller-eg', country: 'EG', kind: 'video', state: 'cancelled',
    });
    assert.equal(bad.sent, 0);
    const badCountry = await pushCallCancelled({ DB: shim }, shim, {
      callId: 'call-v1', conversationId: 'conv-1', fromUserId: 'caller-eg',
      toUserId: 'callee-eg', country: 'US', kind: 'video', state: 'cancelled',
    });
    assert.equal(badCountry.sent, 0);
    assert.equal(sent.length, 0);
  });
});
