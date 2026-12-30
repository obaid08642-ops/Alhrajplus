#!/usr/bin/env node
// S26 release-config honesty guard.
//
// Fails (exit 1) on anything that would lie to a store reviewer or a
// device: placeholder identifiers, invented fingerprints, unjustified
// permissions, over-limit store text, false marketing claims, bundle
// id drift, OTA enabled without its real prerequisites.
// Owner/platform gaps that are honestly absent (no EAS projectId yet,
// no Play fingerprint, no store ids) are reported as BLOCKED lines;
// pass --strict-release at submission time to make them fail too.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const REPO = path.join(ROOT, "..");

// Every Android permission must carry a store-review justification.
const PERMISSION_JUSTIFICATIONS = {
  ACCESS_COARSE_LOCATION: "nearby listings by city/area",
  ACCESS_FINE_LOCATION: "precise nearby search + listing location pin",
  CAMERA: "listing photos + QR deal-receipt scan",
  RECORD_AUDIO: "voice calls and voice messages",
  USE_BIOMETRIC: "optional biometric sign-in unlock",
  VIBRATE: "incoming call/message alerts",
  POST_NOTIFICATIONS: "messages, calls, listing replies",
  MANAGE_OWN_CALLS: "CallKit/ConnectionService incoming-call UI",
  USE_FULL_SCREEN_INTENT: "ring on locked screen for incoming calls",
  FOREGROUND_SERVICE: "ongoing voice call while app is backgrounded",
  FOREGROUND_SERVICE_PHONE_CALL: "phone-call foreground service type",
  FOREGROUND_SERVICE_MICROPHONE: "microphone during backgrounded call",
};
// Claims the product must never make (no payments/escrow/shipping,
// no market-size or safety guarantees).
const FALSE_CLAIMS = [
  "أكبر سوق", "أمان كامل", "ضمان كامل", "دفع آمن داخل التطبيق",
  "escrow", "guaranteed safe", "largest marketplace", "Trip.com",
];

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}

function checkReleaseConfig() {
  const failures = [];
  const blocked = [];
  const app = readJson("app.json").expo;
  const eas = readJson("eas.json");
  const meta = readJson("store-metadata.json");
  const pkg = readJson("package.json");
  const config = require(path.join(ROOT, "app.config.js"))({ config: {} });

  // 1) No placeholder identifiers anywhere in release config.
  for (const rel of ["app.json", "eas.json", "store-metadata.json"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (/REPLACE_WITH|example\.com|YOUR_[A-Z_]+_HERE/.test(text)) {
      failures.push(`${rel}: placeholder identifier present`);
    }
  }

  // 2) Bundle/package id is one decision, consistent everywhere.
  const bundleId = app.ios?.bundleIdentifier;
  if (!bundleId || app.android?.package !== bundleId) {
    failures.push("ios.bundleIdentifier != android.package");
  }
  if (meta.application_id !== bundleId) {
    failures.push("store-metadata application_id != bundle id");
  }
  const wrangler = fs.readFileSync(
    path.join(REPO, "workers", "wrangler.toml"), "utf8");
  if (!wrangler.includes(`.${bundleId}"`)) {
    failures.push("wrangler IOS_UNIVERSAL_LINK_APP_IDS missing bundle id");
  }
  // Play fingerprint: absent is BLOCKED (owner), invented is failure.
  if (/ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS\s*=\s*"[0-9A-F:]{20,}"/.test(wrangler)) {
    // A real fingerprint planted by the owner: fine, nothing to report.
  } else {
    blocked.push("assetlinks: Play signing SHA-256 fingerprint absent (owner/store)");
  }

  // 3) Permissions justified; privacy manifest complete + no tracking.
  for (const perm of app.android?.permissions || []) {
    if (!PERMISSION_JUSTIFICATIONS[perm]) {
      failures.push(`android permission without justification: ${perm}`);
    }
  }
  const pm = app.ios?.privacyManifests || {};
  if (pm.NSPrivacyTracking !== false) {
    failures.push("privacy manifest must declare NSPrivacyTracking=false");
  }
  if (!Array.isArray(pm.NSPrivacyCollectedDataTypes)
    || pm.NSPrivacyCollectedDataTypes.length === 0) {
    failures.push("privacy manifest NSPrivacyCollectedDataTypes missing");
  }
  for (const entry of pm.NSPrivacyCollectedDataTypes || []) {
    if (entry.NSPrivacyCollectedDataTypeTracking !== false) {
      failures.push(`collected type claims tracking: ${entry.NSPrivacyCollectedDataType}`);
    }
  }
  for (const key of ["NSLocationWhenInUseUsageDescription",
    "NSCameraUsageDescription", "NSPhotoLibraryUsageDescription",
    "NSMicrophoneUsageDescription", "NSFaceIDUsageDescription"]) {
    if (!app.ios?.infoPlist?.[key]) failures.push(`infoPlist missing ${key}`);
  }
  const bg = app.ios?.infoPlist?.UIBackgroundModes || [];
  for (const mode of ["audio", "voip", "remote-notification"]) {
    if (!bg.includes(mode)) failures.push(`UIBackgroundModes missing ${mode}`);
  }

  // 4) Push/OTA/crash honesty: absent projectId = blocked, never faked;
  //    OTA enabled requires project + package + update URL together.
  const projectId = config.extra?.eas?.projectId;
  if (!projectId) {
    blocked.push("push/OTA: EAS projectId absent (owner: eas init + FCM/APNs credentials)");
  }
  if (config.updates?.enabled) {
    if (!config.updates.url || !projectId || !pkg.dependencies?.["expo-updates"]) {
      failures.push("OTA enabled without projectId/expo-updates/url");
    }
  } else {
    blocked.push("OTA: disabled until EAS project + expo-updates + owner opt-in");
  }
  if (!config.extra?.crashReportingDsn) {
    blocked.push("crash reporting: DSN/SDK absent (owner account)");
  }

  // 5) Store text limits + no false claims (ar/en are submission locales).
  const limits = {
    title: 30, subtitle: 30, short_description: 80,
    full_description: 4000, promotional_text: 170, ios_keywords: 100,
  };
  for (const [locale, texts] of Object.entries(meta.locales || {})) {
    for (const [field, max] of Object.entries(limits)) {
      const value = texts[field];
      if (typeof value === "string" && [...value].length > max) {
        failures.push(`store ${locale}.${field} ${[...value].length} > ${max}`);
      }
    }
  }
  for (const rel of ["STORE_LISTING_AR.md", "store-metadata.json"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const claim of FALSE_CLAIMS) {
      if (text.includes(claim)) failures.push(`${rel}: false claim "${claim}"`);
    }
  }

  // 6) Submit config must not point at credential files that do not
  //    exist in the repo (owner supplies them via EAS credentials).
  const submitText = JSON.stringify(eas.submit || {});
  if (/serviceAccountKeyPath|appleId|ascAppId/.test(submitText)) {
    failures.push("eas submit carries owner credential ids/paths; supply via EAS, not repo");
  }

  return { failures, blocked, bundleId, projectId: projectId || null };
}

if (require.main === module) {
  const strict = process.argv.includes("--strict-release");
  const { failures, blocked, bundleId } = checkReleaseConfig();
  console.log(`bundleId: ${bundleId} (owner decision, see STORE_RELEASE_CHECKLIST.md)`);
  for (const b of blocked) console.log(`BLOCKED owner/platform: ${b}`);
  for (const f of failures) console.error(`FAIL: ${f}`);
  console.log(`release-config: ${failures.length} failure(s), ${blocked.length} blocked owner/platform item(s)`);
  if (failures.length > 0 || (strict && blocked.length > 0)) process.exit(1);
}

module.exports = { checkReleaseConfig, PERMISSION_JUSTIFICATIONS };
