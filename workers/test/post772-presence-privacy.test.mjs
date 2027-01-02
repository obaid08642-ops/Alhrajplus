// Post-771 audit: presence broadcasts leaked past the privacy
// switches both clients expose. Connect checked only
// online_visible (presence_visibility='nobody' still broadcast
// online:true); disconnect checked neither, broadcasting
// online:false + exact last_seen for a fully hidden user.
// presenceBroadcastAllowed is now the single gate for both paths.
// Also: 13 BUILTIN_TEMPLATES kinds were missing from the web
// NotificationsPage KNOWN_TYPES, rendering generic-bell rows that
// lost their type. Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { presenceBroadcastAllowed } from '../src/chat-do.ts';

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
      });
      return wrap([]);
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)")
    .run(now, now);
  db.prepare('INSERT INTO users (id,country_code,display_name,email,email_verified_at,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('u-eg', 'EG', 'u-eg', 'u-eg@test.invalid', now,
      '+201000000199', 'user', 'active', now, now);
  return db;
}

const setPrivacy = (db, ov, pv) => db.prepare(
  'UPDATE users SET online_visible = ?, presence_visibility = ? WHERE id = ?',
).run(ov, pv, 'u-eg');

test('visible user broadcasts presence', async () => {
  const db = makeDb();
  setPrivacy(db, 1, 'everyone');
  assert.equal(await presenceBroadcastAllowed(d1Shim(db), 'u-eg'), true);
});

test('contacts visibility still passes (peer is a contact)', async () => {
  const db = makeDb();
  setPrivacy(db, 1, 'contacts');
  assert.equal(await presenceBroadcastAllowed(d1Shim(db), 'u-eg'), true);
});

test('online_visible=0 silences presence', async () => {
  const db = makeDb();
  setPrivacy(db, 0, 'everyone');
  assert.equal(await presenceBroadcastAllowed(d1Shim(db), 'u-eg'), false);
});

test("presence_visibility='nobody' silences presence", async () => {
  const db = makeDb();
  setPrivacy(db, 1, 'nobody');
  assert.equal(await presenceBroadcastAllowed(d1Shim(db), 'u-eg'), false);
});

test('both switches off silences presence', async () => {
  const db = makeDb();
  setPrivacy(db, 0, 'nobody');
  assert.equal(await presenceBroadcastAllowed(d1Shim(db), 'u-eg'), false);
});

test('unknown user fails open to old behaviour', async () => {
  const db = makeDb();
  assert.equal(await presenceBroadcastAllowed(d1Shim(db), 'ghost'), true);
});

test('web KNOWN_TYPES covers every BUILTIN_TEMPLATES kind', () => {
  const server = readFileSync(
    new URL('../src/phase6-notifications.ts', import.meta.url), 'utf8');
  const seg = server.slice(server.indexOf('BUILTIN_TEMPLATES'));
  const kinds = [...seg.matchAll(/\n  ([a-z_]+): \{ ar:/g)]
    .map((m) => m[1]);
  assert.ok(kinds.length >= 100, `templates parsed: ${kinds.length}`);
  const page = readFileSync(new URL(
    '../../frontend/src/pages/NotificationsPage.js', import.meta.url),
  'utf8');
  const known = new Set([...page
    .split('KNOWN_TYPES = new Set([')[1].split('])')[0]
    .matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));
  assert.deepEqual(kinds.filter((k) => !known.has(k)), []);
});
