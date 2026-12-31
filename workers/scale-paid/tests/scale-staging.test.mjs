import test from "node:test"; import assert from "node:assert/strict";
import { readFileSync } from "node:fs"; import { fileURLToPath } from "node:url"; import { dirname, join } from "node:path";
import { validateEnv, SHARDS } from "../src/env-guard.mjs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

test("wrangler staging+production: 26 D1, 3 queue consumers+DLQ, ratelimits, no secrets", () => {
  for (const env of ["staging", "production"]) {
    const t = read(`config/wrangler.${env}.example.toml`);
    assert.equal((t.match(/\[\[d1_databases\]\]/g) || []).length, 26, env);
    assert.equal((t.match(/\[\[queues\.consumers\]\]/g) || []).length, 3, env);
    assert.equal((t.match(/dead_letter_queue/g) || []).length, 3, env);
    assert.equal((t.match(/\[\[ratelimits\]\]/g) || []).length, 6, env);
    for (const [cc, n] of Object.entries(SHARDS))
      for (let i = 0; i < n; i++) assert.ok(t.includes(`binding = "DB_${cc}_${i}"`), `${env} DB_${cc}_${i}`);
    assert.ok(!/secret\s*=\s*"/i.test(t) && !t.includes("sk-"), "no secret values");
    const code = t.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    assert.ok(!/payment|escrow|stripe|checkout/i.test(code), "direct classifieds only (no such bindings/vars)");
  }
  assert.ok(read("config/wrangler.staging.example.toml").includes("-staging"));
});

const fullEnv = () => {
  const e = { APP_ENV: "staging", CACHE_VERSION: "v3", COUNTRIES: "EG,SA,AE,KW,QA,BH,OM",
    SHARD_COUNTS: "EG:8,SA:4,AE:2,KW:1,QA:1,BH:1,OM:1", PUBLIC_BASE_URL: "https://staging.example.com",
    MEDIA_BASE_URL: "https://media-staging.example.com", AUTH_JWT_SECRET: "x", TURNSTILE_SECRET_KEY: "y",
    FEATURE_CALLS: "off", FEATURE_PUSH: "off" };
  for (const b of ["DB_GLOBAL","CONFIG","MEDIA","MEDIA_ARCHIVE","CHAT","AUCTION","RATE_LIMIT","Q_INDEX","Q_NOTIFY","Q_MEDIA",
                   "RL_SEARCH","RL_PUBLISH","RL_CHAT","RL_AUTH","RL_BID","RL_UPLOAD"]) e[b] = {};
  for (const [cc, n] of Object.entries(SHARDS)) { for (let i = 0; i < n; i++) e[`DB_${cc}_${i}`] = {}; e[`DB_SEARCH_${cc}`] = {}; }
  return e;
};
test("env-guard fail-closed", () => {
  assert.equal(validateEnv(fullEnv()).ok, true);
  const a = fullEnv(); delete a.AUTH_JWT_SECRET; assert.throws(() => validateEnv(a), /AUTH_JWT_SECRET/);
  const b = fullEnv(); b.PUBLIC_BASE_URL = "REPLACE_PUBLIC_BASE_URL"; assert.throws(() => validateEnv(b), /PUBLIC_BASE_URL/);
  const c = fullEnv(); c.FEATURE_CALLS = "on"; assert.throws(() => validateEnv(c), /TURN_API_TOKEN/);
  const d = fullEnv(); delete d.DB_EG_7; assert.throws(() => validateEnv(d), /DB_EG_7/);
  const e = fullEnv(); e.PUBLIC_BASE_URL = "https://shaary.net"; assert.throws(() => validateEnv(e), /production/);
});

test("k6 scripts: staging guard + 2x peak tiers + thresholds", () => {
  const k = read("load/k6-2x-peak.js");
  // S33A: shared hard guard, production refused with NO override
  // (the old ALLOW_NON_STAGING escape hatch must stay gone).
  assert.doesNotMatch(k, /ALLOW_NON_STAGING|ALLOW_PROD/);
  assert.match(k, /assertLoadTarget/);
  assert.match(k, /peakRps \* 2/);
  assert.match(k, /"100k": 2\.4, "1m": 24, "10m": 240/);
  assert.match(k, /http_req_failed.*0\.01/); assert.match(k, /constant-arrival-rate/);
  assert.match(read("load/k6-ws-chat.js"), /Hibernation/);
});
test("runbook + env docs present with rollback and owner steps", () => {
  const r = read("docs/05-staging-runbook-ar.md");
  for (const s of ["Workers Paid", "Rollback", "Time Travel", "Spend Management", "k6"]) assert.ok(r.includes(s), s);
  assert.ok(read("docs/06-env-vars-ar.md").includes("AUTH_JWT_SECRET"));
  assert.ok(read("docs/07-cost-table-ar.md").includes("10,000,000"));
});
