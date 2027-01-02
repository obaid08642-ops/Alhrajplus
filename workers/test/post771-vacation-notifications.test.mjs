// Post-770 audit: the vacation "pause non-essential notifications"
// checkbox (web AdjacentPage + mobile AdjacentScreens) stored
// user_vacation_modes.pause_notifications and echoed it back, but no
// delivery path ever read it -- notifyUser, chat push, the chat
// inbox insert and the coins insert all landed during vacation.
// Legacy semantics (backend/adjacent_features.py vacation_suppresses):
// active vacation + toggle on suppresses non-essential kinds
// entirely; security/moderation/account kinds always pass; the gate
// fails open. Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  notifyUser, pushChatMessage, vacationEssentialKind,
  vacationPausesNotifications,
} from '../src/phase6-notifications.ts';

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

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,email_verified_at,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'u-eg', 'EG', 'u-eg', 'u-eg@test.invalid', now, '+201000000199',
    'user', 'active', now, now);
  return db;
}

function setVacation(db, { active = 1, pause = 1, endsInMs = 7 * 86_400_000 } = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO user_vacation_modes (user_id,country_code,active,starts_at,ends_at,message,pause_notifications,paused_count,ended_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ' +
    'ON CONFLICT(user_id,country_code) DO UPDATE SET active=excluded.active, ends_at=excluded.ends_at, pause_notifications=excluded.pause_notifications, updated_at=excluded.updated_at',
  ).run('u-eg', 'EG', active, now, now + endsInMs, '', pause, 0, null, now, now);
}

const envFor = (db) => ({ DB: d1Shim(db), DEFAULT_COUNTRY: 'EG' });
const inboxCount = (db, kind) => db.prepare(
  'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = ?',
).get('u-eg', kind).n;

test('essential markers mirror the legacy vacation gate', () => {
  for (const kind of ['account_banned', 'account_unbanned',
    'moderation_flagged', 'ai_moderation_flagged', 'listing_appeal_decided',
    'account_ban_appeal_decided', 'verification_expired']) {
    assert.equal(vacationEssentialKind(kind), true, kind);
  }
  for (const kind of ['chat_message', 'listing_offer', 'price_drop',
    'broadcast', 'digest', 'coins_earned_referral', 'missed_call',
    'saved_search_match', 'listing_approved']) {
    assert.equal(vacationEssentialKind(kind), false, kind);
  }
  assert.equal(vacationEssentialKind(null), false);
  assert.equal(vacationEssentialKind(42), false);
});

test('notifyUser suppresses non-essential kinds during vacation pause', async () => {
  const db = makeDb();
  setVacation(db);
  const shim = d1Shim(db);
  assert.equal(
    await vacationPausesNotifications(shim, 'u-eg', 'EG', Date.now()), true);
  for (const [kind, category] of [
    ['listing_offer', 'offer'], ['price_drop', 'saved_search'],
    ['broadcast', 'broadcast'], ['chat_message', 'chat'],
  ]) {
    const r = await notifyUser(envFor(db), shim, {
      userId: 'u-eg', country: 'EG', kind, category,
      dedupeKey: `vac:${kind}`,
    });
    assert.equal(r.status, 'vacation_paused', kind);
    assert.equal(r.id, null, kind);
    assert.equal(inboxCount(db, kind), 0, `${kind} inbox must not land`);
  }
  const skipped = db.prepare(
    "SELECT COUNT(*) AS n FROM notification_deliveries WHERE user_id = ? AND status = 'skipped_pref' AND error = 'vacation_paused'",
  ).get('u-eg').n;
  assert.equal(skipped, 4);
});

test('essential kinds still land during vacation pause', async () => {
  const db = makeDb();
  setVacation(db);
  const shim = d1Shim(db);
  for (const [kind, category] of [
    ['account_banned', 'support'], ['moderation_flagged', 'system'],
    ['listing_appeal_decided', 'transactional'],
  ]) {
    const r = await notifyUser(envFor(db), shim, {
      userId: 'u-eg', country: 'EG', kind, category,
      dedupeKey: `vac-essential:${kind}`, push: false,
    });
    assert.equal(r.status, 'sent', kind);
    assert.equal(inboxCount(db, kind), 1, kind);
  }
});

test('toggle off, expired, or inactive vacation never suppresses', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  setVacation(db, { pause: 0 });
  let r = await notifyUser(envFor(db), shim, {
    userId: 'u-eg', country: 'EG', kind: 'listing_offer',
    category: 'offer', dedupeKey: 'vac:toggle-off', push: false,
  });
  assert.equal(r.status, 'sent');
  setVacation(db, { endsInMs: -1000 });
  r = await notifyUser(envFor(db), shim, {
    userId: 'u-eg', country: 'EG', kind: 'price_drop',
    category: 'saved_search', dedupeKey: 'vac:expired', push: false,
  });
  assert.equal(r.status, 'sent');
  setVacation(db, { active: 0 });
  r = await notifyUser(envFor(db), shim, {
    userId: 'u-eg', country: 'EG', kind: 'broadcast',
    category: 'broadcast', dedupeKey: 'vac:inactive', push: false,
  });
  assert.equal(r.status, 'sent');
});

test('chat push is skipped during vacation pause', async () => {
  const db = makeDb();
  setVacation(db);
  const now = Date.now();
  db.prepare(
    'INSERT INTO notifications (id,user_id,country_code,kind,title_key,body_key,params_json,deep_link,dedupe_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('n-vac-1', 'u-eg', 'EG', 'chat_message',
    'notifications.chat_message.title', 'notifications.chat_message.body',
    JSON.stringify({ conversation_id: 'c1', from_user_id: 'u-other', message_id: 'm-vac-1' }),
    '/chat?convo=c1', 'chat-msg:m-vac-1:u-eg', now);
  const r = await pushChatMessage(envFor(db), d1Shim(db), {
    messageId: 'm-vac-1', conversationId: 'c1',
    fromUserId: 'u-other', country: 'EG',
  });
  assert.equal(r.pushed, 0);
  assert.equal(r.skipped, 1);
  const delivery = db.prepare(
    "SELECT status, error FROM notification_deliveries WHERE notification_id = 'n-vac-1' AND channel = 'push'",
  ).get();
  assert.equal(delivery.status, 'skipped_pref');
  assert.equal(delivery.error, 'vacation_paused');
});

test('direct-insert paths carry the same vacation gate in SQL', () => {
  // chat-engine (chat inbox + missed-call/auction fallback) and
  // phase5-coins insert notification rows directly, bypassing
  // notifyUser; both must gate on the same vacation condition or
  // the toggle stays dead for those kinds.
  for (const file of ['../src/chat-engine.ts', '../src/phase5-coins.ts']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(src, /NOT EXISTS \(\s*'?\s*\+?\s*'SELECT 1 FROM user_vacation_modes/,
      `${file} must gate its direct notification insert`);
    assert.match(src, /pause_notifications = 1/, file);
  }
  const chat = readFileSync(
    new URL('../src/chat-engine.ts', import.meta.url), 'utf8');
  assert.equal(
    (chat.match(/FROM user_vacation_modes/g) || []).length, 3,
    'all three chat-engine inserts gated (chat inbox, missed-call/'
    + 'auction fallback, seller auto-reply buyer notification)');
});
