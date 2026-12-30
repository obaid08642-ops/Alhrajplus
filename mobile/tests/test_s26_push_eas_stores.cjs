// S26 push/EAS/stores contract: honest config (no placeholder ids),
// permission priming decision, VoIP wake payload validation, release
// guard, and backend token_kind separation.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const repo = path.join(root, "..");

function loadPure(rel, names) {
  let src = fs.readFileSync(path.join(root, rel), "utf8");
  src = src.replace(/^import[\s\S]*?;$/gm, "")
    .replace(/export const/g, "const")
    .replace(/export function/g, "function")
    .replace(/export async function/g, "async function");
  const mod = { exports: {} };
  const fn = new Function("module", "exports", "Platform", "api",
    "showIncomingNativeCall", "Constants",
    `${src}\nmodule.exports = { ${names.join(",")} };`);
  fn(mod, mod.exports, { OS: "ios" }, { post: async () => {} },
    async () => {}, { expoConfig: { extra: {} } });
  return mod.exports;
}

// Priming decision matrix
const { decidePushPriming, PUSH_PRIMING_REASK_MS } =
  loadPure("src/pushPriming.js", ["decidePushPriming", "PUSH_PRIMING_REASK_MS"]);
const now = 1_800_000_000_000;
assert.equal(decidePushPriming({ signedIn: false, permissionStatus: "undetermined" }).show, false);
assert.equal(decidePushPriming({ signedIn: true, isDevice: false, permissionStatus: "undetermined" }).reason, "simulator");
assert.equal(decidePushPriming({ signedIn: true, permissionStatus: "granted" }).show, false);
assert.equal(decidePushPriming({ signedIn: true, permissionStatus: "denied", canAskAgain: false }).reason, "denied_hard");
assert.equal(decidePushPriming({ signedIn: true, permissionStatus: "undetermined", dismissedAt: now - 1000, now }).reason, "dismissed_recently");
assert.equal(decidePushPriming({ signedIn: true, permissionStatus: "undetermined", dismissedAt: now - PUSH_PRIMING_REASK_MS - 1, now }).show, true);
assert.equal(decidePushPriming({ signedIn: true, permissionStatus: "undetermined", now }).show, true);

// VoIP wake payload validation
const { parseIncomingCallWake } =
  loadPure("src/calls/voipPush.js", ["parseIncomingCallWake"]);
assert.equal(parseIncomingCallWake(null), null);
assert.equal(parseIncomingCallWake({ type: "chat_message", call_id: "c1" }), null);
assert.equal(parseIncomingCallWake({ type: "incoming_call", call_id: "has space" }), null);
const wake = parseIncomingCallWake({
  type: "incoming_call", call_id: "call_1", caller_name: "أحمد",
  caller_id: "u1", conversation_id: "cv_1", call_kind: "video",
});
assert.equal(wake.callId, "call_1");
assert.equal(wake.hasVideo, true);
assert.equal(wake.payload.convo_id, "cv_1");

// Crash seam: unconfigured reports honestly, never fakes success
const { captureException, crashReportingState } =
  loadPure("src/crashReporting.js", ["captureException", "crashReportingState"]);
assert.equal(crashReportingState().configured, false);
assert.equal(captureException(new Error("x")).reported, false);

// Honest config: no placeholders, OTA off without prerequisites,
// projectId only from a real UUID
const appJson = fs.readFileSync(path.join(root, "app.json"), "utf8");
const easJson = fs.readFileSync(path.join(root, "eas.json"), "utf8");
assert.ok(!/REPLACE_WITH|example\.com/.test(appJson + easJson), "no placeholder ids");
const cfg = require(path.join(root, "app.config.js"));
assert.equal(cfg.easProjectId({}), null);
assert.equal(cfg.easProjectId({ EXPO_PUBLIC_EAS_PROJECT_ID: "REPLACE_WITH_X" }), null);
const uuid = "123e4567-e89b-12d3-a456-426614174000";
assert.equal(cfg.easProjectId({ EXPO_PUBLIC_EAS_PROJECT_ID: uuid }), uuid);
assert.equal(cfg.otaConfig({ EXPO_PUBLIC_EAS_PROJECT_ID: uuid, EXPO_PUBLIC_OTA_ENABLED: "1" }).enabled,
  false, "OTA stays off while expo-updates is not installed");
assert.equal(cfg.crashDsn({ EXPO_PUBLIC_SENTRY_DSN: "not-a-dsn" }), "");
const effective = cfg({ config: {} });
assert.equal(effective.updates.enabled, false);
assert.deepEqual(effective.extra.eas, {});

// Release guard: zero failures, owner gaps named as blocked
const { checkReleaseConfig } = require(path.join(root, "scripts", "check-release-config.cjs"));
const guard = checkReleaseConfig();
assert.deepEqual(guard.failures, []);
assert.ok(guard.blocked.length >= 3, "owner blockers named");
assert.equal(guard.bundleId, "com.harajplus.app");

// Notifications: OS prompt only on explicit user action
const notif = fs.readFileSync(path.join(root, "src", "notifications.js"), "utf8");
assert.ok(notif.includes("requestPushPermissionAndRegister"), "explicit request path");
assert.ok(notif.includes("mayRequest"), "cold prompt gated");
assert.ok(notif.includes('token_kind: "expo"'), "expo token kind registered");

// Backend: token_kind migration + sender never routes voip/fcm to Expo
const migration = fs.readFileSync(
  path.join(repo, "workers", "migrations", "0066_s26_push_token_kind.sql"), "utf8");
assert.ok(migration.includes("token_kind"), "migration adds token_kind");
const sender = fs.readFileSync(
  path.join(repo, "workers", "src", "phase6-notifications.ts"), "utf8");
assert.ok(sender.includes("transport_credentials_absent"), "voip/fcm unconfigured honestly");
const register = fs.readFileSync(
  path.join(repo, "workers", "src", "remaining-routes.ts"), "utf8");
assert.ok(register.includes("token_kind_invalid"), "mismatched token kind rejected");

console.log("s26 push/eas/stores contract ok");
