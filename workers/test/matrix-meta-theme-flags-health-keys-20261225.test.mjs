// Matrix parity 2026-12-25: meta/theme + admin/theme flat 13 keys,
// meta/admin feature-flags rollout keys, client-contract payload,
// health/ready service/version/time/checks (phase5-admin.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-meta-theme-flags-health';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)").run(now, now);
  db.prepare('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('admin-eg', 'EG', 'admin-eg', 'admin@eg.test', '+20100000000', 'admin', now, now);
  return db;
}

async function adminTok() {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'admin-eg', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'admin-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...envExtra };
  const res = await handlePhase5AdminRoute(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

const THEME_KEYS = ['primary_color', 'primary_hover', 'secondary_color',
  'accent_color', 'font_arabic_heading', 'font_arabic_body',
  'font_latin_heading', 'font_latin_body', 'logo_text', 'logo_suffix',
  'site_name', 'tagline_ar', 'tagline_en'];

test('meta/theme flat defaults + admin/theme merge round-trip', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const before = await call(db, '/api/meta/theme?country=EG');
  assert.equal(before.status, 200);
  for (const k of THEME_KEYS) assert.equal(typeof before.json[k], 'string', k);
  assert.equal(before.json.primary_color, '#FF6A00');
  assert.equal(before.json.font_arabic_body,
    "-apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans Arabic', sans-serif");
  assert.equal(before.json.tagline_en, 'We bring the seller closer to the buyer');
  assert.equal(before.json.tagline_ar, 'بنقرب البايع بالشاري');
  assert.equal(before.json.configured, false);
  assert.equal(before.json.theme.primary_color, '#FF6A00');

  const posted = await call(db, '/api/admin/theme', {
    method: 'POST', tok: admin,
    body: { primary_color: '#112233', secondary_color: '#445566', mode: 'dark' },
  });
  assert.equal(posted.status, 200);
  for (const k of THEME_KEYS) assert.equal(typeof posted.json[k], 'string', k);
  assert.equal(posted.json.primary_color, '#112233');
  assert.equal(posted.json.value.mode, 'dark');

  // Partial update merges: primary survives a later accent-only post.
  const again = await call(db, '/api/admin/theme', {
    method: 'POST', tok: admin, body: { theme: { accent_color: '#AABBCC' } },
  });
  assert.equal(again.json.primary_color, '#112233');
  assert.equal(again.json.accent_color, '#AABBCC');
  const after = await call(db, '/api/meta/theme?country=EG');
  assert.equal(after.json.primary_color, '#112233');
  assert.equal(after.json.secondary_color, '#445566');
  assert.equal(after.json.theme.primary_color, '#112233');
  assert.equal(after.json.theme.mode, 'dark');
  assert.equal(after.json.configured, true);

  // Backend validation: bad color / CSS-injection font / empty site_name.
  // Batch 1 identity guard: legacy palette/fonts/names are rejected
  // on write and never re-served over the Shaary identity.
  for (const body of [{ primary_color: '#89CFF0' },
    { accent_color: '#D4AF37' }, { secondary_color: '#0A1128' },
    { font_arabic_body: 'Tajawal' },
    { site_name: '\u0627\u0644\u062d\u0631\u0627\u062c \u0628\u0644\u0633' },
    { primary_color: 'url(evil)' },
    { primary_color: '#12345' },
    { font_arabic_body: 'x; } body { display:none' },
    { site_name: '   ' }, { site_name: '<b>x</b>' }]) {
    assert.equal((await call(db, '/api/admin/theme',
      { method: 'POST', tok: admin, body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(db, '/api/meta/theme?country=EG')).json.primary_color,
    '#112233');
});

test('feature-flags rollout keys: meta + admin get/put, env override wins', async () => {
  const db = makeDb();
  const admin = await adminTok();
  const meta = await call(db, '/api/meta/feature-flags?country=EG');
  assert.equal(meta.json.version, '2026.08.19.1');
  assert.deepEqual(meta.json.flags, {
    // S14: image_search defaults off (no free provider, no promise).
    image_search: false, voice_search: true, pwa_install: true,
    premium_navigation: false, kyc_identity_verification: false,
  });
  assert.equal(meta.json.updated_at, null);
  assert.equal(meta.json.feature_flags.kyc, false);

  const put = await call(db, '/api/admin/feature-flags', {
    method: 'PUT', tok: admin, body: { flags: { image_search: false } },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.flags.image_search, false);
  assert.equal(put.json.changed, true);
  assert.deepEqual(put.json.env_overrides, []);
  assert.match(put.json.updated_at, /^\d{4}-\d{2}-\d{2}T.*\+00:00$/);

  const putAgain = await call(db, '/api/admin/feature-flags', {
    method: 'PUT', tok: admin, body: { flags: { image_search: false } },
  });
  assert.equal(putAgain.json.changed, false);

  const adminGet = await call(db, '/api/admin/feature-flags', {
    tok: admin, envExtra: { FEATURE_FLAG_IMAGE_SEARCH: 'on' },
  });
  assert.equal(adminGet.json.flags.image_search, true);
  assert.deepEqual(adminGet.json.env_overrides, ['image_search']);
  assert.match(adminGet.json.updated_at, /\+00:00$/);

  const metaAfter = await call(db, '/api/meta/feature-flags?country=EG');
  assert.equal(metaAfter.json.flags.image_search, false);
  assert.match(metaAfter.json.updated_at, /\+00:00$/);
});

test('client-contract backend payload + health/ready parity keys', async () => {
  const db = makeDb();
  const contract = await call(db, '/api/meta/client-contract');
  assert.equal(contract.json.version, '2026.08.19.1');
  assert.deepEqual(contract.json.supported_languages,
    ['ar', 'en', 'ur', 'hi', 'bn', 'fr']);
  assert.equal(contract.json.defaults.language, 'ar');
  assert.equal(contract.json.request_context.country_query, 'country_code');
  assert.equal(contract.json.capabilities.public_discovery.read_only, true);
  assert.equal(contract.json.coins, 'earned_referral_only');
  assert.equal(contract.json.payments, false);
  assert.equal(contract.json.wallet, false);
  assert.equal(contract.json.classifieds.payments, false);

  const ready = await call(db, '/api/health/ready',
    { envExtra: { GIT_SHA: 'abcdef0123456789' } });
  assert.equal(ready.status, 200);
  assert.equal(ready.json.status, 'ready');
  assert.equal(ready.json.service, 'shaary-workers');
  assert.equal(ready.json.version, 'abcdef012345');
  assert.match(ready.json.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.deepEqual(ready.json.checks,
    { db: 'ok', admin_controls_table: 'ok' });

  const noVersion = await call(db, '/api/health/ready',
    { envExtra: { GIT_SHA: 'not a sha!!' } });
  assert.equal(noVersion.json.version, 'unknown');
});
