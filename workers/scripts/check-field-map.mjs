// Phase 0 gate check: every schema-map collection is field-mapped
// (core or remaining), and every migration table is named in the docs.
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const schema = read('docs/schema-map.md');
const core = read('docs/field-map-core.md');
const remaining = read('docs/field-map-remaining.md');
const collections = [...schema.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
const missing = collections.filter(
  (c) => !remaining.includes('## `' + c + '`') && !core.includes('## ' + c + ' '));
const migrations = readdirSync(new URL('migrations/', root))
  .filter((f) => f.endsWith('.sql')).sort()
  .map((f) => read('migrations/' + f)).join('\n');
const tables = [...migrations.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? ([a-z0-9_]+)/g)]
  .map((m) => m[1]);
const docs = schema + core + remaining + read('docs/country-isolation-scale.md') +
  read('docs/phase0-2-closure-2026-12-22.md');
// *_new are migration rebuild temporaries (renamed over the original
// in the same migration), not live tables.
const undocumented = [...new Set(tables)]
  .filter((t) => !t.endsWith('_new') && !docs.includes(t));
console.log(JSON.stringify({
  collections: collections.length, missing,
  tables: [...new Set(tables)].length, undocumented,
}, null, 2));
if (missing.length || undocumented.length) process.exit(1);
