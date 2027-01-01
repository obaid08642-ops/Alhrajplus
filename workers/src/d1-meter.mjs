// D1 usage meter (capacity audit 2027-01-01).
//
// Why: the account exhausted the Workers Free D1 allowance
// (5M rows read/day, account-wide across production + staging)
// with zero instrumentation in the codebase -- nothing read
// meta.rows_read anywhere, so "where did the reads go" could only
// be modelled from code, never measured. This wrapper accumulates
// the real D1 meta counters (rows_read / rows_written, which count
// rows SCANNED, not rows returned) for one bounded unit of work
// (a cron tick today; the module is deliberately caller-agnostic).
//
// Transparency contract: the wrapped binding behaves exactly like
// the real one for prepare/bind/all/first/run/raw/batch/exec and
// withSession. batch() unwraps statements back to the raw
// D1PreparedStatement objects (the real binding rejects foreign
// statement objects). Metering is fail-soft: a malformed meta or a
// missing method degrades to "unmetered", never to a thrown error
// or a changed result. first() returns a row without meta in D1,
// so those statements count as unmetered -- the snapshot says so
// instead of pretending full coverage.

function cleanCount(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
    ? v : null;
}

export function createD1Meter() {
  const totals = {
    statements: 0, rows_read: 0, rows_written: 0, unmetered: 0,
  };
  return {
    record(result) {
      totals.statements += 1;
      const meta = result && typeof result === 'object'
        ? result.meta : null;
      const read = meta && typeof meta === 'object'
        ? cleanCount(meta.rows_read) : null;
      const written = meta && typeof meta === 'object'
        ? cleanCount(meta.rows_written) : null;
      if (read === null && written === null) {
        totals.unmetered += 1;
        return;
      }
      if (read !== null) totals.rows_read += read;
      if (written !== null) totals.rows_written += written;
    },
    recordUnmetered() {
      totals.statements += 1;
      totals.unmetered += 1;
    },
    snapshot() {
      return { ...totals };
    },
  };
}

const rawOf = new WeakMap();

function wrapStatement(stmt, meter) {
  if (!stmt || typeof stmt !== 'object') return stmt;
  const wrapped = {
    bind(...args) {
      return wrapStatement(stmt.bind(...args), meter);
    },
    async all(...args) {
      const res = await stmt.all(...args);
      meter.record(res);
      return res;
    },
    async run(...args) {
      const res = await stmt.run(...args);
      meter.record(res);
      return res;
    },
    async first(...args) {
      const res = await stmt.first(...args);
      // D1 first() returns the row only; no meta exists to read.
      meter.recordUnmetered();
      return res;
    },
    async raw(...args) {
      const res = await stmt.raw(...args);
      meter.recordUnmetered();
      return res;
    },
  };
  rawOf.set(wrapped, stmt);
  return wrapped;
}

export function wrapD1(db, meter) {
  if (!db || typeof db !== 'object'
      || typeof db.prepare !== 'function' || !meter) return db;
  const wrapped = {
    prepare(sql) {
      return wrapStatement(db.prepare(sql), meter);
    },
    async batch(statements) {
      const raw = (Array.isArray(statements) ? statements : [])
        .map((s) => rawOf.get(s) ?? s);
      const res = await db.batch(raw);
      if (Array.isArray(res) && res.length > 0) {
        for (const entry of res) meter.record(entry);
      } else {
        meter.recordUnmetered();
      }
      return res;
    },
  };
  if (typeof db.exec === 'function') {
    wrapped.exec = async (sql) => {
      const res = await db.exec(sql);
      meter.record(res);
      return res;
    };
  }
  if (typeof db.withSession === 'function') {
    wrapped.withSession = (...args) => wrapD1(db.withSession(...args), meter);
  }
  if (typeof db.dump === 'function') {
    wrapped.dump = (...args) => db.dump(...args);
  }
  return wrapped;
}
