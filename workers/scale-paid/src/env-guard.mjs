// Fail-closed environment validation — Alhrajplus paid scale (direct classifieds only).
// Call at Worker startup / first request. Missing or placeholder config THROWS;
// a feature flag switched on without its secrets THROWS (feature never half-works).
// No secret VALUES are ever included in error messages.
export const REQUIRED_VARS = ["APP_ENV", "CACHE_VERSION", "COUNTRIES", "SHARD_COUNTS", "PUBLIC_BASE_URL", "MEDIA_BASE_URL"];
export const REQUIRED_SECRETS = ["AUTH_JWT_SECRET", "TURNSTILE_SECRET_KEY"];
export const FEATURE_SECRETS = {
  FEATURE_CALLS: ["TURN_KEY_ID", "TURN_API_TOKEN"],
  FEATURE_PUSH: ["WEB_PUSH_VAPID_PRIVATE_KEY"],
};
export const REQUIRED_BINDINGS = [
  "DB_GLOBAL", "CONFIG", "MEDIA", "MEDIA_ARCHIVE", "CHAT", "AUCTION", "RATE_LIMIT",
  "Q_INDEX", "Q_NOTIFY", "Q_MEDIA",
  "RL_SEARCH", "RL_PUBLISH", "RL_CHAT", "RL_AUTH", "RL_BID", "RL_UPLOAD",
];
export const SHARDS = { EG: 8, SA: 4, AE: 2, KW: 1, QA: 1, BH: 1, OM: 1 };

const bad = (v) => v === undefined || v === null || String(v).trim() === "" || String(v).startsWith("REPLACE_");

export function validateEnv(env) {
  const problems = [];
  if (!env || typeof env !== "object") throw new Error("env-guard: env object missing (fail-closed)");
  for (const k of REQUIRED_VARS) if (bad(env[k])) problems.push(`missing/placeholder var ${k}`);
  for (const k of REQUIRED_SECRETS) if (bad(env[k])) problems.push(`missing secret ${k}`);
  if (!["staging", "production"].includes(env.APP_ENV)) problems.push(`APP_ENV must be staging|production, got ${JSON.stringify(env.APP_ENV)}`);
  for (const [flag, secrets] of Object.entries(FEATURE_SECRETS)) {
    if (env[flag] === "on") for (const s of secrets) if (bad(env[s])) problems.push(`${flag}=on but secret ${s} missing`);
    else if (env[flag] !== undefined && env[flag] !== "off") problems.push(`${flag} must be on|off`);
  }
  for (const b of REQUIRED_BINDINGS) if (!env[b]) problems.push(`missing binding ${b}`);
  for (const [cc, n] of Object.entries(SHARDS)) {
    for (let i = 0; i < n; i++) if (!env[`DB_${cc}_${i}`]) problems.push(`missing binding DB_${cc}_${i}`);
    if (!env[`DB_SEARCH_${cc}`]) problems.push(`missing binding DB_SEARCH_${cc}`);
  }
  // Staging must never point at production URLs (and vice versa the name must be explicit).
  if (env.APP_ENV === "staging" && /^(https?:\/\/)?(www\.)?alhrajplus\./i.test(String(env.PUBLIC_BASE_URL || "")))
    problems.push("staging PUBLIC_BASE_URL looks like production domain");
  if (problems.length) throw new Error(`env-guard fail-closed (${problems.length}): ${problems.join("; ")}`);
  return { ok: true, appEnv: env.APP_ENV, d1Bindings: 26 };
}
