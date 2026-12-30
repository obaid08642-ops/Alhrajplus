// U-096 surface-decision guard (2026-12-30).
//
// Every adjacent/novel surface has a recorded decision (keep /
// removed / deferred-owner) in docs/u096-surface-registry.json with
// route/table/web/mobile evidence. This guard fails when:
//   * a NEW /api route family, /api/listings/{id}/<action>, or D1
//     table appears in code/migrations without a registry decision
//     (add it to a surface or to the core lists with its register
//     item -- never silently);
//   * a removed surface (wager/showcase/missions/wallet/payments...)
//     regains a handler route literal outside the no-payments gate
//     and the public-cache deny list;
//   * registry evidence paths stop existing, or a keep surface loses
//     its web/mobile evidence;
//   * the no-payments gate stops naming a removed family.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
const registry = JSON.parse(read('docs/u096-surface-registry.json'));

function scanCode() {
  const families = new Map(); // family -> files
  const actions = new Set();
  const srcDir = new URL('workers/src/', root);
  for (const name of readdirSync(srcDir)) {
    if (!/\.(ts|mjs)$/.test(name)) continue;
    const text = readFileSync(new URL(name, srcDir), 'utf8');
    for (const m of text.matchAll(/['"`](\/api\/[a-z0-9/_:.\-{}]+)['"`]/g)) {
      const parts = m[1].split('/').filter((x) => x && x !== 'api');
      if (parts.length) {
        if (!families.has(parts[0])) families.set(parts[0], new Set());
        families.get(parts[0]).add(name);
      }
    }
    for (const m of text.matchAll(/\\\/api\\\/listings\\\/\(\[\^\/\]\+\)\\\/\(([^)]+)\)/g)) {
      for (const alt of m[1].split('|')) actions.add(alt.replaceAll('\\/', '/'));
    }
    for (const m of text.matchAll(
      /\/api\/listings\/(?:\[\^\/\]\+|\\\[\\\^\/\\\]\\\+|\$\{[^}]+\}|\{[^}]+\})\/([a-z][a-z0-9\-/]*)/g,
    )) actions.add(m[1].replace(/\/$/, ''));
    for (const m of text.matchAll(/\\\/api\\\/listings\\\/\[\^\/\]\+\\\/\(([a-z0-9\-|/\\]+)\)/g)) {
      for (const alt of m[1].split('|')) actions.add(alt.replaceAll('\\/', '/'));
    }
  }
  const tables = new Set();
  const migDir = new URL('workers/migrations/', root);
  for (const name of readdirSync(migDir)) {
    if (!name.endsWith('.sql')) continue;
    const text = readFileSync(new URL(name, migDir), 'utf8');
    for (const m of text.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+"?([a-z0-9_]+)/gi)) {
      tables.add(m[1]);
    }
  }
  return { families, actions, tables };
}

const owned = (key) => new Set(registry.surfaces.flatMap((s) => s[key] ?? []));

test('U-096: every route family has a decision or a core registration', () => {
  const { families } = scanCode();
  const registered = new Set([...owned('families'), ...registry.core_families]);
  const unregistered = [...families.keys()].filter((f) => !registered.has(f));
  assert.deepEqual(unregistered, [],
    'new /api family without a U-096 decision: ' + unregistered.join(', '));
});

test('U-096: every listings/{id} action has a decision or core registration', () => {
  const { actions } = scanCode();
  const registered = new Set(
    [...owned('listing_actions'), ...registry.core_listing_actions]);
  const unregistered = [...actions].filter((a) => !registered.has(a));
  assert.deepEqual(unregistered, [],
    'new listing action without a U-096 decision: ' + unregistered.join(', '));
});

test('U-096: every D1 table has a decision or core registration', () => {
  const { tables } = scanCode();
  const registered = new Set([...owned('tables'), ...registry.core_tables]);
  const unregistered = [...tables].filter((t) => !registered.has(t));
  assert.deepEqual(unregistered, [],
    'new table without a U-096 decision: ' + unregistered.join(', '));
});

test('U-096: removed surfaces have no handler outside the 410 gate', () => {
  const { families } = scanCode();
  const gateFiles = new Set(['no-payments.ts', 'public-cache.mjs']);
  for (const surface of registry.surfaces.filter((s) => s.decision === 'removed')) {
    for (const family of surface.families) {
      const files = [...(families.get(family) ?? [])]
        .filter((f) => !gateFiles.has(f));
      assert.deepEqual(files, [],
        `removed surface ${surface.id} family /api/${family} reappeared in ${files}`);
    }
  }
  const gate = read('workers/src/no-payments.ts');
  for (const token of ['wallet', 'missions', 'showcase', 'wager', 'stake',
    'checkout', 'billing', 'premium', 'affiliate', 'topup']) {
    assert.ok(gate.includes(token), 'no-payments gate lost token: ' + token);
  }
});

test('U-096: decisions are complete and evidence paths exist', () => {
  const ids = new Set();
  for (const s of registry.surfaces) {
    assert.ok(!ids.has(s.id), 'duplicate surface id ' + s.id);
    ids.add(s.id);
    assert.ok(['keep', 'removed', 'deferred-owner'].includes(s.decision), s.id);
    assert.ok(s.routes.length > 0, s.id + ' has no route evidence');
    assert.ok(s.note_ar && s.note_ar.length > 3, s.id + ' has no note');
    if (s.decision === 'keep') {
      assert.ok(s.web.length > 0 && s.mobile.length > 0,
        s.id + ' keep without web+mobile evidence');
    }
    for (const p of [...s.web, ...s.mobile]) {
      const path = p.split(' (')[0];
      assert.ok(existsSync(new URL(path, root)),
        `${s.id} evidence path missing: ${path}`);
    }
  }
  // The register named ~35 surfaces; the inventory found 43.
  assert.ok(registry.surfaces.length >= 35);
  const counts = {};
  for (const s of registry.surfaces) counts[s.decision] = (counts[s.decision] ?? 0) + 1;
  assert.ok(counts.removed >= 4 && counts.keep >= 30);
});

test('U-096: Python stays retired (no surface depends on backend/)', () => {
  assert.match(read('backend/RETIRED.md'), /RETIRED/);
  for (const s of registry.surfaces) {
    for (const p of [...s.web, ...s.mobile]) {
      assert.ok(!p.startsWith('backend/'), s.id + ' evidence in retired Python');
    }
  }
});
