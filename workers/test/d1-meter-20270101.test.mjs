// D1 meter (capacity audit 2027-01-01): the wrapper must be
// transparent (same results, batch unwraps to raw statements)
// while accumulating real meta.rows_read/rows_written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createD1Meter, wrapD1 } from '../src/d1-meter.mjs';
import { handleScheduled } from '../src/index.ts';

function fakeDb() {
  const seen = { batchRaw: null };
  const stmt = (sql, binds = []) => ({
    sql, binds,
    bind(...args) { return stmt(sql, args); },
    async all() {
      return { results: [{ sql }], meta: { rows_read: 20000, rows_written: 0 } };
    },
    async run() {
      return { meta: { changes: 1, rows_read: 3, rows_written: 1 } };
    },
    async first() { return { id: 'x' }; },
    async raw() { return [['x']]; },
  });
  return {
    seen,
    prepare(sql) { return stmt(sql); },
    async batch(statements) {
      seen.batchRaw = statements;
      return statements.map(() => ({ meta: { rows_read: 5, rows_written: 2 } }));
    },
  };
}

test('meter accumulates rows_read/written and counts unmetered first()', async () => {
  const meter = createD1Meter();
  const db = wrapD1(fakeDb(), meter);
  const all = await db.prepare('SELECT big').bind('EG').all();
  assert.equal(all.results[0].sql, 'SELECT big');
  await db.prepare('UPDATE t').bind(1).run();
  const row = await db.prepare('SELECT one').bind('x').first();
  assert.equal(row.id, 'x');
  assert.deepEqual(meter.snapshot(), {
    statements: 3, rows_read: 20003, rows_written: 1, unmetered: 1,
  });
});

test('batch unwraps statements to raw objects for the real binding', async () => {
  const meter = createD1Meter();
  const raw = fakeDb();
  const db = wrapD1(raw, meter);
  const res = await db.batch([
    db.prepare('INSERT a').bind(1),
    db.prepare('INSERT b').bind(2),
  ]);
  assert.equal(res.length, 2);
  // Raw statements carry sql/binds; wrapped ones do not.
  assert.equal(raw.seen.batchRaw[0].sql, 'INSERT a');
  assert.deepEqual(raw.seen.batchRaw[1].binds, [2]);
  assert.deepEqual(meter.snapshot(), {
    statements: 2, rows_read: 10, rows_written: 4, unmetered: 0,
  });
});

test('malformed meta degrades to unmetered, never throws', async () => {
  const meter = createD1Meter();
  const db = wrapD1({
    prepare: () => ({
      bind() { return this; },
      async all() { return { results: [], meta: { rows_read: 'lots' } }; },
    }),
  }, meter);
  await db.prepare('SELECT ?').bind(1).all();
  assert.deepEqual(meter.snapshot(), {
    statements: 1, rows_read: 0, rows_written: 0, unmetered: 1,
  });
  assert.equal(wrapD1(null, meter), null);
  assert.equal(wrapD1({ prepare: 42 }, meter).prepare, 42);
});

test('cron tick summary carries measured d1 counters', async () => {
  const summary = await handleScheduled({ DB: fakeDb() }, '* * * * *');
  assert.equal(summary.minute_tick, true);
  assert.ok(summary.d1.statements > 0);
  assert.ok(summary.d1.rows_read > 0);
});
