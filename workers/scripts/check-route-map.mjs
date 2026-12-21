#!/usr/bin/env node
// Validates contracts/routes.json (Phase 0 route->phase map) AND diffs it
// against contracts/backend-routes.json (AST-extracted backend route list),
// so a backend route missing from the phase map — or a mapped route that no
// longer exists in the backend — fails instead of passing silently.
// Usage: node scripts/check-route-map.mjs [path-to-routes.json] [path-to-backend-routes.json]
// Exit 0 = valid, 1 = any violation (all violations listed).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, "..", "contracts", "routes.json");
const backendFile =
  process.argv[3] ?? join(here, "..", "contracts", "backend-routes.json");
const METHODS = new Set([
  "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "API_ROUTE", "WEBSOCKET",
]);

const errors = [];
function load(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`FAIL: cannot read/parse ${label} ${path}: ${e.message}`);
    process.exit(1);
  }
}
const doc = load(file, "routes.json");
const backendDoc = load(backendFile, "backend-routes.json");
const routes = Array.isArray(doc) ? doc : doc.routes;
const backendRoutes = Array.isArray(backendDoc) ? backendDoc : backendDoc.routes;
if (!Array.isArray(routes)) {
  console.error("FAIL: routes.json has no routes array");
  process.exit(1);
}
if (!Array.isArray(backendRoutes) || backendRoutes.length === 0) {
  console.error("FAIL: backend-routes.json has no routes array");
  process.exit(1);
}
// No hardcoded expected count: the backend extraction is the denominator.
if (!Array.isArray(doc) && doc.count !== undefined && doc.count !== routes.length)
  errors.push(`declared count ${doc.count} != routes length ${routes.length}`);
if (!Array.isArray(backendDoc) && backendDoc.count !== undefined &&
    backendDoc.count !== backendRoutes.length)
  errors.push(
    `backend declared count ${backendDoc.count} != backend routes length ${backendRoutes.length}`);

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

// Backend drift diff: exact set equality on method+path, both directions.
const backendSeen = new Map();
backendRoutes.forEach((r, i) => {
  const key = `${r?.method} ${r?.path}`;
  if (!METHODS.has(r?.method))
    errors.push(`backend-routes[${i}] ${key}: unknown method`);
  if (backendSeen.has(key))
    errors.push(`backend-routes[${i}] ${key}: duplicate of backend-routes[${backendSeen.get(key)}]`);
  else backendSeen.set(key, i);
});
for (const key of backendSeen.keys())
  if (!seen.has(key)) errors.push(`missing from routes.json (in backend): ${key}`);
for (const key of seen.keys())
  if (!backendSeen.has(key)) errors.push(`extra in routes.json (not in backend): ${key}`);

if (errors.length) {
  console.error(`FAIL: ${errors.length} violation(s)`);
  for (const e of errors) console.error(` - ${e}`);
  process.exit(1);
}
const fmt = (m) => [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join(" ");
console.log(
  `OK: ${routes.length} routes, 0 duplicates, 0 unmapped, exact match with backend-routes.json (${backendRoutes.length})`);
console.log(`per phase: ${fmt(perPhase)}`);
console.log(`per method: ${fmt(perMethod)}`);
