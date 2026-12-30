#!/usr/bin/env node
// S25 env/secrets disposition checker (names only, never values).
//
// Cross-checks three name sources that drift apart silently:
//   1. workers/src/env.ts        -- every declared Env field
//   2. workers/wrangler.toml     -- plain [vars] actually planted
//   3. workers/docs/env-disposition.md -- keep/rename/drop classification
// Fails (exit 1) when an Env field has no disposition row and is not a
// binding, or when a wrangler var is not declared in env.ts. Bindings
// (D1/KV/R2/Queue/DO) are classified by type, not by the legacy table.
// Secret-vs-var comes from the disposition table; a name that looks
// secret-bearing but is planted as a plain wrangler var is flagged.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workers = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const envTs = readFileSync(join(workers, 'src', 'env.ts'), 'utf8');
const wrangler = readFileSync(join(workers, 'wrangler.toml'), 'utf8');
const disposition = readFileSync(
  join(workers, 'docs', 'env-disposition.md'), 'utf8');

const BINDING_TYPES = ['D1Database', 'R2Bucket', 'KVNamespace', 'Queue',
  'DurableObjectNamespace'];
const fields = [];
for (const match of envTs.matchAll(/^\s{2}([A-Z][A-Z0-9_]*)\??:\s*([A-Za-z0-9]+)/gm)) {
  fields.push({
    name: match[1],
    binding: BINDING_TYPES.includes(match[2]),
  });
}
const classified = new Map();
for (const match of disposition.matchAll(
  /^\| `([A-Z][A-Z0-9_]*)` \| (keep|rename|drop) \| [^|]*\| ([^|]*)\|/gm)) {
  classified.set(match[1], { disposition: match[2], kind: match[3].trim() });
}
// Names added after the legacy table (Workers-new) are documented in
// the disposition doc's S25 addendum section as `NAME` -- secret|var.
for (const match of disposition.matchAll(
  /^- `([A-Z][A-Z0-9_]*)` — (secret|var|binding)\b/gm)) {
  if (!classified.has(match[1])) {
    classified.set(match[1], { disposition: 'keep', kind: match[2] });
  }
}
const plantedVars = new Set();
let inVars = false;
for (const line of wrangler.split('\n')) {
  if (/^\[(env\.staging\.)?vars\]/.test(line)) { inVars = true; continue; }
  if (/^\[/.test(line)) inVars = false;
  if (inVars) {
    const m = line.match(/^([A-Z][A-Z0-9_]*)\s*=/);
    if (m) plantedVars.add(m[1]);
  }
}
const SECRET_HINT = /(SECRET|TOKEN|KEY|PASSWORD|PRIVATE|DSN)/;
const problems = [];
for (const field of fields) {
  if (field.binding) continue;
  if (!classified.has(field.name)) {
    problems.push(`env.ts field without disposition: ${field.name}`);
  }
}
const declared = new Set(fields.map((f) => f.name));
for (const name of plantedVars) {
  if (!declared.has(name)) {
    problems.push(`wrangler var not declared in env.ts: ${name}`);
  }
  const row = classified.get(name);
  if ((row && row.kind === 'secret') ||
      (!row && SECRET_HINT.test(name))) {
    problems.push(`secret-bearing name planted as plain var: ${name}`);
  }
}
const summary = {
  env_fields: fields.length,
  bindings: fields.filter((f) => f.binding).length,
  classified_names: classified.size,
  planted_plain_vars: [...plantedVars].sort(),
  problems,
};
console.log(JSON.stringify(summary, null, 2));
process.exit(problems.length ? 1 : 0);
