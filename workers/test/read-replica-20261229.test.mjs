// D1 read-replica session layer (2026-12-29): off by default, public
// GETs only (router gate), fail-open to the primary binding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readReplicaEnabled, replicaEnv, sessionDb,
} from '../src/read-replica.mjs';

function fakeDb() {
  const calls = [];
  const session = {
    prepare: (sql) => { calls.push(['session.prepare', sql]); return { sql }; },
    batch: async (stmts) => { calls.push(['session.batch', stmts.length]); return []; },
  };
  return {
    calls,
    withSession: (mode) => { calls.push(['withSession', mode]); return session; },
    prepare: (sql) => { calls.push(['primary.prepare', sql]); return { sql }; },
    batch: async () => { calls.push(['primary.batch']); return []; },
    exec: async () => { calls.push(['primary.exec']); return {}; },
  };
}

test('enabled only on exact "on"', () => {
  assert.equal(readReplicaEnabled({ D1_READ_REPLICA: 'on' }), true);
  for (const v of ['off', 'ON', '1', 'true', '', undefined, null]) {
    assert.equal(readReplicaEnabled({ D1_READ_REPLICA: v }), false);
  }
  assert.equal(readReplicaEnabled(null), false);
  assert.equal(readReplicaEnabled(undefined), false);
});

test('disabled: replicaEnv returns the same env object, no session opened', () => {
  const db = fakeDb();
  const env = { DB: db };
  assert.equal(replicaEnv(env, false), env);
  assert.deepEqual(db.calls, []);
});

test('enabled: prepare/batch go to the session, exec stays primary', async () => {
  const db = fakeDb();
  const env = replicaEnv({ DB: db, OTHER: 1 }, true);
  assert.notEqual(env.DB, db);
  assert.equal(env.OTHER, 1);
  env.DB.prepare('SELECT 1');
  await env.DB.batch([{}, {}]);
  await env.DB.exec('PRAGMA foreign_keys=ON');
  assert.deepEqual(db.calls, [
    ['withSession', 'first-unconstrained'],
    ['session.prepare', 'SELECT 1'],
    ['session.batch', 2],
    ['primary.exec'],
  ]);
});

test('per-country bindings wrap too; absent bindings are skipped', () => {
  const eg = fakeDb();
  const env = replicaEnv({ DB_EG: eg }, true);
  env.DB_EG.prepare('SELECT 2');
  assert.deepEqual(eg.calls[1], ['session.prepare', 'SELECT 2']);
  assert.equal('DB' in env, false);
});

test('fail-open: no withSession, throwing withSession, bad session', () => {
  const plain = { prepare: () => ({}) };
  assert.equal(sessionDb(plain), plain);
  const throwing = { withSession() { throw new Error('nope'); } };
  assert.equal(sessionDb(throwing), throwing);
  const badSession = { withSession: () => ({}) };
  assert.equal(sessionDb(badSession), badSession);
  assert.equal(sessionDb(null), null);
  assert.equal(sessionDb(undefined), undefined);
  const env = { DB: plain };
  assert.equal(replicaEnv(env, true), env); // nothing wrapped, same object
});
