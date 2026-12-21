#!/usr/bin/env node
// Validates contracts/routes.json (Phase 0 route->phase map).
// Usage: node scripts/check-route-map.mjs [path-to-routes.json]
// Exit 0 = valid, 1 = any violation (all violations listed).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, "..", "contracts", "routes.json");
const EXPECTED_COUNT = 583;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "API_ROUTE", "WEBSOCKET"]);

const errors = [];
let doc;
try {
  doc = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`FAIL: cannot read/parse ${file}: ${e.message}`);
  process.exit(1);
}
const routes = Array.isArray(doc) ? doc : doc.routes;
if (!Array.isArray(routes)) {
  console.error("FAIL: routes.json has no routes array");
  process.exit(1);
}
if (routes.length !== EXPECTED_COUNT)
  errors.push(`count ${routes.length} != expected ${EXPECTED_COUNT}`);
if (!Array.isArray(doc) && doc.count !== undefined && doc.count !== routes.length)
  errors.push(`declared count ${doc.count} != routes length ${routes.length}`);

const seen = new Map();
const perPhase = new Map();
const perMethod = new Map();
routes.forEach((r, i) => {
  const where = `routes[${i}] ${r?.method} ${r?.path}`;
  if (!METHODS.has(r?.method)) errors.push(`${where}: unknown method`);
  if (typeof r?.path !== "string" || !r.path.startsWith("/"))
    errors.push(`${where}: path must be a string starting with /`);
  if (!Number.isInteger(r?.phase) || r.phase < 1 || r.phase > 7)
    errors.push(`${where}: phase must be an integer 1-7, got ${r?.phase}`);
  if (r?.plan_phase !== undefined &&
      (!Number.isInteger(r.plan_phase) || r.plan_phase < 1 || r.plan_phase > 7))
    errors.push(`${where}: plan_phase must be an integer 1-7`);
  const key = `${r?.method} ${r?.path}`;
  if (seen.has(key)) errors.push(`${where}: duplicate of routes[${seen.get(key)}]`);
  else seen.set(key, i);
  perPhase.set(r?.phase, (perPhase.get(r?.phase) ?? 0) + 1);
  perMethod.set(r?.method, (perMethod.get(r?.method) ?? 0) + 1);
});
for (let p = 1; p <= 7; p++)
  if (!perPhase.get(p)) errors.push(`phase ${p} has zero routes`);

if (errors.length) {
  console.error(`FAIL: ${errors.length} violation(s) in ${file}`);
  for (const e of errors) console.error(` - ${e}`);
  process.exit(1);
}
const fmt = (m) => [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(" ");
console.log(`OK: ${routes.length} routes, 0 duplicates, 0 unmapped`);
console.log(`per phase: ${fmt(perPhase)}`);
console.log(`per method: ${fmt(perMethod)}`);
