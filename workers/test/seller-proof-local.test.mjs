// Seller proof, local staging substitute (2026-12-29).
//
// No staging host exists yet and production must not be touched by a
// proof run, so this exercises the FULL seller lane against the real
// Worker code (src/index.ts handleRequest) on a real SQLite database
// with every real migration applied in order, a fake R2 bucket, and a
// stubbed outbound fetch (Resend OTP capture + presigned PUT landing
// in the fake bucket; every other external call is recorded and
// answered locally, never sent). The driver is the same
// scripts/seller-e2e.mjs used against staging, so a green run here
// proves the script's steps match the real routes/shapes; the only
// things it cannot prove are live DNS/TLS, real R2 signing against
// Cloudflare, and real email delivery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { runSellerE2e, requestOtp } from '../scripts/seller-e2e.mjs';

const KEY = 'local-seller-proof-signing-key-20261229';
const BUILD = '44e2890997cdea0361c2fcf5de360b18cebd2e4d';

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          const rows = stmt.all(...values.map((v) => v ?? null));
          return { results: rows.map((r) => ({ ...r })), success: true };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          const info = stmt.run(...values.map((v) => v ?? null));
          return { success: true, meta: { changes: Number(info.changes) } };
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
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'cat-eg-vehicles', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-cairo', 'EG', 'region-cairo', 'القاهرة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-cairo', 'cairo', 'القاهرة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-eg', 'EG', 'مشرف الإثبات', 'admin-proof@example.invalid', 'admin', 'active', now, now);
  return { db, migrationCount: files.length };
}

async function mintSession(db, sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid, type: 'access' }, KEY, { nowMs: now });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return tok;
}

test('full seller proof locally: account -> photo listing -> reject -> appeal -> approve -> cleanup', async () => {
  const { db, migrationCount } = makeDb();
  assert.ok(migrationCount >= 45, 'migrations applied: ' + migrationCount);

  // Fake R2 bucket (binding surface the media routes use).
  const objects = new Map();
  const bucket = {
    async head(key) {
      const o = objects.get(key);
      return o ? { size: o.bytes.length, etag: 'local-etag',
        httpMetadata: { contentType: o.contentType } } : null;
    },
    async get(key) {
      const o = objects.get(key);
      return o ? { arrayBuffer: async () => o.bytes.buffer.slice(
        o.bytes.byteOffset, o.bytes.byteOffset + o.bytes.byteLength) } : null;
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
    async put(key, bytes, opts) {
      objects.set(key, { bytes: Buffer.from(bytes),
        contentType: opts?.httpMetadata?.contentType || 'application/octet-stream' });
    },
  };

  const env = {
    DB: d1Shim(db),
    MEDIA: bucket,
    ENVIRONMENT: 'staging',
    BUILD_SHA: BUILD,
    DEFAULT_COUNTRY: 'EG',
    SESSION_SIGNING_KEY: KEY,
    EMAIL_OTP_FROM: 'no-reply@example.invalid',
    RESEND_API_KEY: 'local-proof-not-a-real-key',
    R2_ACCOUNT_ID: 'a'.repeat(32),
    R2_BUCKET: 'shaary-media',
    R2_ACCESS_KEY_ID: 'local-proof-access',
    R2_SECRET_ACCESS_KEY: 'local-proof-secret',
    R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
  };

  // Stub every outbound fetch the Worker attempts: capture the OTP
  // code from the fake Resend call, answer the rest locally.
  const external = [];
  let otpCode = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    external.push(u.split('?')[0]);
    if (u.startsWith('https://api.resend.com/')) {
      const body = JSON.parse(init.body || '{}');
      const m = String(body.text || body.html || '').match(/\b(\d{6})\b/);
      otpCode = m ? m[1] : null;
      return new Response(JSON.stringify({ id: 'local-proof' }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const adminToken = await mintSession(db, 'admin-eg', 'EG', 'admin');

  // fetchImpl adapter: script calls -> real Worker; presigned PUT ->
  // fake bucket (key parsed from the signed URL path).
  const adapter = async (base, method, path, token, body, raw) => {
    if (/^https?:\/\//.test(path)) {
      const u = new URL(path);
      const key = u.pathname.split('/').slice(2).map(decodeURIComponent).join('/');
      assert.equal(method, 'PUT');
      objects.set(key, { bytes: Buffer.from(raw.bytes),
        contentType: raw.headers['content-type'] });
      return { status: 200, json: null };
    }
    const res = await handleRequest(new Request('https://staging.example.invalid' + path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }), env, { waitUntil() {}, passThroughOnException() {} });
    let json = null;
    try { json = await res.clone().json(); } catch { /* non-JSON */ }
    // Public/active detail must never leak moderation internals.
    if (method === 'GET' && /^\/api\/listings\/[^/]+$/.test(path)
        && json?.status === 'active') {
      assert.ok(!('moderation_reason' in json),
        'active detail leaks moderation_reason');
    }
    return { status: res.status, json };
  };

  try {
    const email = 'seller-proof@example.invalid';
    const otpReq = await requestOtp(
      { BASE: 'https://staging.example.invalid', E2E_SELLER_EMAIL: email, E2E_COUNTRY: 'EG' },
      adapter);
    assert.equal(otpReq.status, 200, JSON.stringify(otpReq.json));
    assert.ok(otpCode, 'OTP code captured from fake Resend call');
    const loginCode = otpCode;
    // Step past the 60s OTP resend cooldown (same identifier).
    db.prepare('UPDATE otp_challenges SET created_at = created_at - 120000').run();
    // S10 deletion re-auth: a fresh verify_contact code for the
    // same inbox, requested before the run like the login code.
    const delReq = await requestOtp(
      { BASE: 'https://staging.example.invalid', E2E_SELLER_EMAIL: email, E2E_COUNTRY: 'EG' },
      adapter, 'verify_contact');
    assert.equal(delReq.status, 200, JSON.stringify(delReq.json));
    assert.ok(otpCode && otpCode !== loginCode, 'delete OTP captured');

    const report = await runSellerE2e({
      BASE: 'https://staging.example.invalid',
      E2E_COUNTRY: 'EG',
      E2E_SELLER_EMAIL: email,
      E2E_OTP_CODE: loginCode,
      E2E_DELETE_OTP_CODE: otpCode,
      E2E_DELETE_ACCOUNT: '1',
      ADMIN_TOKEN: adminToken,
      E2E_CATEGORY_ID: 'cat-eg-vehicles',
      E2E_CITY_ID: 'city-cairo',
      EXPECT_BUILD: BUILD,
    }, adapter);

    for (const r of report.results) {
      console.log(r.status.toUpperCase().padEnd(7) + r.id + ' ' + r.detail);
    }
    console.log('migrations=' + migrationCount
      + ' external_calls_stubbed=' + external.length
      + ' ' + JSON.stringify([...new Set(external)]));
    assert.equal(report.failed, 0, JSON.stringify(report.results));
    assert.equal(report.skipped, 0, JSON.stringify(report.results));
    assert.equal(report.exitCode, 0);
    assert.equal(report.passed, report.results.length);

    // Cleanup really cleaned: listing soft-deleted, media deleted,
    // seller account deletion requested, bucket object gone.
    const listing = db.prepare('SELECT status, deleted_at FROM listings WHERE id = ?')
      .get(report.listingId);
    assert.ok(listing.deleted_at !== null, 'listing deleted_at set');
    const media = db.prepare('SELECT status, deleted_at FROM media_assets WHERE id = ?')
      .get(report.mediaId);
    assert.ok(media.status === 'deleted' || media.deleted_at !== null,
      'media deleted: ' + JSON.stringify(media));
    assert.equal(objects.size, 0, 'bucket empty after cleanup');
    const seller = db.prepare('SELECT status, deleted_at FROM users WHERE email = ?')
      .get(email);
    assert.ok(seller && (seller.deleted_at !== null || seller.status !== 'active'),
      'seller account deletion recorded: ' + JSON.stringify(seller));
    const counts = db.prepare(
      "SELECT (SELECT COUNT(*) FROM listings WHERE deleted_at IS NULL) AS live_listings, "
      + "(SELECT COUNT(*) FROM listing_appeals WHERE status = 'approved') AS approved_appeals",
    ).get();
    assert.equal(counts.live_listings, 0);
    assert.equal(counts.approved_appeals, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
