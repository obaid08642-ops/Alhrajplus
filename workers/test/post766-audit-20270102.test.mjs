// Post-766 audit: two more dead admin controls of the site-controls
// class. (1) ai_config was saved by AIProvidersPanel and read by no
// AI call site -- disabling AI, reordering providers, primary,
// rotation/fallback and per-provider enabled all silently did
// nothing; env alone governed. (2) notification_templates CRUD
// rows were read by no sender/inbox render -- editing or
// deactivating a template silently did nothing; built-ins always
// rendered. Also: ThemePanel site_name/tagline_ar saved and
// displayed nowhere (frontend test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  aiCandidateOrder, aiProviderStatusWithConfig, loadAiConfig,
  resolveAiProviderForCountry, resolveAiProviderKeyWithConfig,
} from '../src/ai-provider.mjs';
import {
  loadStoredTemplates, renderNotificationText,
} from '../src/phase6-notifications.ts';

const ENV = { GEMINI_API_KEY: 'g-key', EMERGENT_LLM_KEY: 'e-key' };

test('ai_config enabled=false disables every provider', () => {
  assert.equal(resolveAiProviderKeyWithConfig(ENV, { enabled: false }), null);
  const st = aiProviderStatusWithConfig(ENV, { enabled: false });
  assert.equal(st.configured, false);
  assert.equal(st.admin_disabled, true);
  assert.equal(st.gemini_key_present, true);
});

test('stored order overrides env order; unknown names ignored', () => {
  assert.equal(resolveAiProviderKeyWithConfig(ENV,
    { order: ['emergent', 'gemini'] }).source, 'emergent');
  assert.deepEqual(aiCandidateOrder(ENV, { order: ['grok'] }),
    ['gemini', 'emergent']);
  assert.deepEqual(aiCandidateOrder(
    { ...ENV, AI_PROVIDER_ORDER: 'emergent,gemini' }, null),
    ['emergent', 'gemini']);
});

test('manual/priority primary goes first; automatic keeps order', () => {
  assert.equal(resolveAiProviderKeyWithConfig(ENV,
    { mode: 'manual', primary: 'emergent' }).source, 'emergent');
  assert.equal(resolveAiProviderKeyWithConfig(ENV,
    { mode: 'automatic', primary: 'emergent' }).source, 'gemini');
});

test('per-provider enabled=false skips that provider', () => {
  assert.equal(resolveAiProviderKeyWithConfig(ENV,
    { providers: { gemini: { enabled: false } } }).source, 'emergent');
  assert.equal(resolveAiProviderKeyWithConfig(ENV,
    { providers: { gemini: { enabled: false },
      emergent: { enabled: false } } }), null);
});

test('rotation/fallback off pins to head, no key fallthrough', () => {
  const onlyEmergent = { EMERGENT_LLM_KEY: 'e-key' };
  assert.equal(resolveAiProviderKeyWithConfig(onlyEmergent,
    { fallback_enabled: false }), null);
  assert.equal(resolveAiProviderKeyWithConfig(onlyEmergent,
    { rotation_enabled: false }), null);
  assert.equal(resolveAiProviderKeyWithConfig(onlyEmergent, {})
    .source, 'emergent');
});

test('loadAiConfig reads the country row, fails open on garbage', async () => {
  const mk = (row) => ({ prepare: () => ({
    bind: () => ({ first: async () => row }) }) });
  assert.deepEqual(await loadAiConfig(
    mk({ value_json: '{"enabled":false}' }), 'EG'), { enabled: false });
  assert.equal(await loadAiConfig(mk({ value_json: 'nope' }), 'EG'), null);
  assert.equal(await loadAiConfig(mk(null), 'EG'), null);
  assert.equal(await loadAiConfig(null, 'EG'), null);
  const resolved = await resolveAiProviderForCountry(
    ENV, mk({ value_json: '{"order":["emergent"]}' }), 'EG');
  assert.equal(resolved.source, 'emergent');
});

test('every AI call site resolves through the stored config', () => {
  for (const f of ['discovery-routes.ts', 'groupb-routes.ts',
    'listings-routes.ts', 'phase4-assist.ts']) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(src.includes('resolveAiProviderForCountry'), f);
    assert.ok(!src.includes('resolveAiProviderKey(env)'), f);
  }
});

test('stored template overlays builtin, locale then ar fallback', () => {
  const stored = new Map([
    ['listing_approved:ar', ['عنوان مخصص {title}', 'نص مخصص']],
  ]);
  const ar = renderNotificationText('listing_approved',
    'notifications.listing_approved.title', { title: 'سيارة' }, 'ar', stored);
  assert.equal(ar.title, 'عنوان مخصص سيارة');
  assert.equal(ar.body, 'نص مخصص');
  const en = renderNotificationText('listing_approved', null, {}, 'en', stored);
  assert.equal(en.title, 'عنوان مخصص ');
  const plain = renderNotificationText('listing_approved', null, {}, 'ar', null);
  assert.notEqual(plain.title, ar.title);
});

test('loadStoredTemplates keeps only active valid country rows', async () => {
  const rows = [
    { key: 'listing_approved', locale: 'ar', title: 'مخصص', body: 'نص' },
    { key: 'bad key!', locale: 'ar', title: 'x', body: 'y' },
    { key: 'listing_rejected', locale: 'xx', title: 'x', body: 'y' },
  ];
  let seenSql = '';
  const db = { prepare: (sql) => { seenSql = sql; return {
    bind: () => ({ all: async () => ({ results: rows }) }) }; } };
  const map = await loadStoredTemplates(db, 'EG');
  assert.match(seenSql, /active = 1/);
  assert.deepEqual([...map.keys()], ['listing_approved:ar']);
  assert.equal((await loadStoredTemplates(null, 'EG')).size, 0);
});
