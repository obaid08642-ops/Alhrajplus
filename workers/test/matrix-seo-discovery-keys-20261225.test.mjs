// watch-1427-next: phase7-seo discovery parity 36 keys / 12 routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route } from '../src/phase7-seo.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
const KEY = 'test-signing-key-watch1427-seo-suite';
function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
}
function makeEnv(extra = {}) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-EG', 'EG', 'vehicles', 'vehicles', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'region', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-EG', 'EG', 'region-EG', 'capital', 'capital', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-EG', 'EG', 'u', 'u@eg.test', '+201000000001', 'user', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-EG', 'EG', 'a', 'a@eg.test', '+201000000009', 'admin', now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-EG', 'EG', 'u-EG', 'cat-EG', 'city-EG', 'car-eg', 'car', 'desc',
    normalizeArabic('car'), normalizeArabic('desc'), 500000, 'EGP', 'active', now, now, now + 86400000, now, now);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, PUBLIC_SITE_URL: 'https://example.test', ...extra };
  return { db, env };
}
const call = (env, path, opts = {}) => {
  const req = new Request(`https://example.test${path}`, opts);
  return handlePhase7Route(req, env, new URL(req.url));
};
async function adminHead(db) {
  const sid = crypto.randomUUID(); const now = Date.now();
  const tok = await signSessionJwt({ sub: 'admin-EG', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, 'admin-EG', await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}

test('discovery documents: server-card/did/openapi/agent-skills/mcp initialize', async () => {
  const { env } = makeEnv({ RATE_LIMIT_AGENT: '42' });
  const card = await (await call(env, '/.well-known/mcp/server-card.json?country=EG')).json();
  assert.equal(card.protocolVersion, '2025-06-18');
  assert.deepEqual(card.serverInfo, { name: 'shaary', version: '1.0.0' });
  assert.deepEqual(card.transport, { type: 'streamable-http', url: 'https://example.test/api/mcp' });
  assert.deepEqual(card.capabilities, { tools: { listChanged: false } });
  assert.equal(card.authentication.required, false);
  assert.match(card.description, /Read-only discovery/);
  assert.deepEqual(card.tools, ['search_listings']);
  const did = await (await call(env, '/.well-known/did.json?country=EG')).json();
  assert.deepEqual(did.alsoKnownAs, ['https://example.test']);
  assert.equal(did.service.length, 2);
  assert.equal(did.service[1].serviceEndpoint, 'https://example.test/api/mcp');
  for (const p of ['/openapi.json?country=EG', '/.well-known/public-openapi.json?country=EG']) {
    const doc = await (await call(env, p)).json();
    assert.equal(doc['x-rate-limit'].agent_search_and_mcp_per_ip_per_minute, 42);
    assert.equal(doc['x-service-info'].docs.llms, 'https://example.test/llms.txt');
    assert.deepEqual(doc['x-service-info'].categories, ['search', 'data']);
  }
  const idx = await (await call(env, '/.well-known/agent-skills/index.json?country=EG')).json();
  assert.equal(idx.$schema, 'https://schemas.agentskills.io/discovery/0.2.0/schema.json');
  const skill = await (await call(env, '/.well-known/agent-skills/public-listing-search/SKILL.md?country=EG')).text();
  assert.equal(idx.skills[0].digest,
    `sha256:${createHash('sha256').update(skill).digest('hex')}`);
  assert.equal(idx.skills[0].type, 'skill-md');
  const init = await (await call(env, '/api/mcp?country=EG', { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'initialize' }) })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'shaary');
});

test('season/deep-links/indexing-layers parity keys', async () => {
  const { env } = makeEnv();
  const season = await (await call(env, '/api/market/season?country=EG')).json();
  assert.equal(season.source, 'gregorian_fixed');
  assert.deepEqual(season.templates,
    ['back_to_school', 'ramadan_eid', 'summer', 'winter', 'year_end']);
  assert.ok('key' in season && 'categories' in season && 'label_ar' in season);
  assert.equal(season.country_code, 'EG');
  const dl = await (await call(env, '/api/seo/deep-links?country=EG')).json();
  assert.equal(dl.android_app_links_configured, false);
  assert.equal(dl.ios_universal_links_configured, false);
  assert.ok(dl.missing_env.includes('ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS'));
  assert.equal(dl.routes.length, 10);
  assert.equal(dl.routes[0].app_screen, 'ListingDetail');
  assert.match(dl.final_domain_blocked, /shaary\.net serves them over HTTPS/);
  const layers = await (await call(env, '/api/seo/indexing-layers?country=EG')).json();
  assert.equal(layers.note,
    'configured means an env key exists; submission acceptance is not indexing');
});

test('indexnow key/resubmit + admin/seo parity keys', async () => {
  const { db, env } = makeEnv({ INDEXNOW_KEY: 'abcdef0123456789' });
  const head = await adminHead(db);
  const key = await (await call(env, '/api/seo/indexnow/key?country=EG&format=json')).json();
  assert.equal(key.verification_url, 'https://example.test/abcdef0123456789.txt');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 202 });
  try {
    const res = await (await call(env, '/api/seo/indexnow/resubmit-all',
      { method: 'POST', headers: head, body: JSON.stringify({ country: 'EG' }) })).json();
    assert.equal(res.total, 1); assert.equal(res.total_listings, 1);
    assert.equal(res.truncated, false); assert.equal(res.google, 'sitemap_only');
    assert.ok(typeof res.indexnow_event_id === 'string' && res.indexnow_event_id.length > 0);
    const row = db.prepare('SELECT id FROM indexnow_submissions WHERE id = ?')
      .get(res.indexnow_event_id);
    assert.ok(row, 'event id is a real submission row');
  } finally { globalThis.fetch = realFetch; }
  db.prepare('INSERT INTO seo_settings (country_code, settings_json, updated_by, updated_at) VALUES (?,?,?,?)')
    .run('EG', JSON.stringify({ site_title: 'Custom', evil: 'x' }), 'admin-EG', Date.now());
  const seo = await (await call(env, '/api/admin/seo', { headers: head })).json();
  assert.equal(seo.site_title, 'Custom');
  assert.match(seo.og_image, /^\/og-image\.png\?v=[0-9a-f]{12}$/); // stamped (post-753)
  db.prepare('DELETE FROM seo_settings WHERE country_code = ?').run('EG');
  const seoDefault = await (await call(env, '/api/admin/seo', { headers: head })).json();
  assert.ok(seoDefault.site_title.startsWith('شاري'));
  assert.ok(!seoDefault.site_description.includes('الخليج'));
  assert.ok(seo.site_description.length > 0 && seo.meta_keywords.length > 0);
  assert.match(seo.robots_txt, /User-agent: \*/);
  assert.equal(seo.evil, undefined);
});
