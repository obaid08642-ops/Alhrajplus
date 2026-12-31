#!/usr/bin/env node
// S26 release-config honesty guard.
//
// Fails (exit 1) on anything that would lie to a store reviewer or a
// device: placeholder identifiers, invented fingerprints, unjustified
// permissions, over-limit store text, false marketing claims, bundle
// id drift, OTA enabled without its real prerequisites.
//
// The guard checks the EFFECTIVE config (app.config.js output, what
// prebuild/EAS actually consume) wherever possible, not only the
// static app.json it merges: intentFilters, associatedDomains,
// plugins, updates and extra only exist in final form there. app.json
// is still read for raw placeholder scanning and drift against the
// effective values. Plugin mods that run inside prebuild (writing
// Info.plist/AndroidManifest) are not simulated here; their inputs
// (plugin props) are checked instead.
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

  // 1) No placeholder identifiers anywhere in release config,
  //    including the effective config a build would bake and the
  //    values (not comments) in .env.example.
  for (const rel of ["app.json", "eas.json", "store-metadata.json"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (/REPLACE_WITH|example\.com|YOUR_[A-Z_]+_HERE/.test(text)) {
      failures.push(`${rel}: placeholder identifier present`);
    }
  }
  if (/REPLACE_WITH|example\.com|YOUR_[A-Z_]+_HERE/.test(JSON.stringify(config))) {
    failures.push("effective app.config.js output: placeholder identifier present");
  }
  const envExample = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
  const envExampleKeys = new Set();
  for (const line of envExample.split("\n")) {
    const m = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!m) continue;
    envExampleKeys.add(m[1]);
    if (/example\.com|REPLACE_WITH/.test(m[2])) {
      failures.push(`.env.example ${m[1]}: placeholder value would bake into a build`);
    }
  }
  // Every EXPO_PUBLIC_* the code/eas profiles read must be documented
  // in .env.example, or the next builder invents it.
  const usedEnv = new Set();
  const scanEnv = (rel) => {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const m of text.matchAll(/EXPO_PUBLIC_[A-Z_]+/g)) usedEnv.add(m[0]);
  };
  scanEnv("app.config.js"); scanEnv("app.config.deeplinks.js");
  scanEnv("eas.json"); scanEnv("App.js");
  const walkSrc = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkSrc(full);
      else if (/\.jsx?$/.test(e.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(/EXPO_PUBLIC_[A-Z_]+/g)) usedEnv.add(m[0]);
      }
    }
  };
  walkSrc(path.join(ROOT, "src"));
  for (const key of usedEnv) {
    if (!envExampleKeys.has(key)) {
      failures.push(`.env.example missing documented variable ${key}`);
    }
  }
  // Review-account credentials live in store consoles only, never in
  // the repo docs (a plaintext pair shipped in DEPLOY_MOBILE.md once).
  const deploy = fs.readFileSync(path.join(ROOT, "DEPLOY_MOBILE.md"), "utf8");
  if (/^\s*-\s*(Email|Password)\s*:\s*\S/m.test(deploy)) {
    failures.push("DEPLOY_MOBILE.md carries a plaintext credential line; store consoles only");
  }

  // 2) Bundle/package id is one decision, consistent everywhere.
  //    Effective config is authoritative; app.json must not drift.
  const bundleId = config.ios?.bundleIdentifier;
  if (!bundleId || config.android?.package !== bundleId) {
    failures.push("effective ios.bundleIdentifier != android.package");
  }
  if (app.ios?.bundleIdentifier !== bundleId
    || app.android?.package !== bundleId) {
    failures.push("app.json bundle/package drifted from effective config");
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
  //    All from the effective config.
  for (const perm of config.android?.permissions || []) {
    if (!PERMISSION_JUSTIFICATIONS[perm]) {
      failures.push(`android permission without justification: ${perm}`);
    }
  }
  const pm = config.ios?.privacyManifests || {};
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
  // Honest collection, matching actual use: display name on the
  // account, precise location (listing pin + live chat share, sent
  // authenticated) and recorded audio (uploaded voice messages) are
  // collected linked to the user; omitting them under-declares.
  const collected = new Map((pm.NSPrivacyCollectedDataTypes || [])
    .map((e) => [e.NSPrivacyCollectedDataType, e]));
  for (const type of ["Name", "PreciseLocation", "AudioData"]) {
    const entry = collected.get(`NSPrivacyCollectedDataType${type}`);
    if (!entry) {
      failures.push(`privacy manifest missing NSPrivacyCollectedDataType${type}`);
    } else if (entry.NSPrivacyCollectedDataTypeLinked !== true) {
      failures.push(`privacy manifest ${type} must be linked (account-bound use)`);
    }
  }
  for (const key of ["NSLocationWhenInUseUsageDescription",
    "NSCameraUsageDescription", "NSPhotoLibraryUsageDescription",
    "NSMicrophoneUsageDescription", "NSFaceIDUsageDescription"]) {
    if (!config.ios?.infoPlist?.[key]) failures.push(`infoPlist missing ${key}`);
  }
  const bg = config.ios?.infoPlist?.UIBackgroundModes || [];
  for (const mode of ["audio", "remote-notification"]) {
    if (!bg.includes(mode)) failures.push(`UIBackgroundModes missing ${mode}`);
  }
  // "voip" without a native PushKit module is an unused background
  // mode and an App Store rejection risk: forbidden until PushKit
  // lands (then re-add it in that same change).
  const hasPushKit = Object.keys(pkg.dependencies || {})
    .some((d) => /pushkit|voip-push/i.test(d));
  if (bg.includes("voip") && !hasPushKit) {
    failures.push("UIBackgroundModes voip declared without a PushKit native module");
  }
  if (!hasPushKit) {
    blocked.push("VoIP PushKit: native module + APNs VoIP credentials absent; voip background mode intentionally undeclared");
  }

  // 3b) Effective plugin props: Arabic purpose strings explicit, and
  //     each plugin claims only what it uses (expo-camera is QR-scan
  //     only, so it must not claim the microphone on Android; the mic
  //     belongs to calls/voice messages/video capture).
  const pluginProps = new Map();
  for (const plugin of config.plugins || []) {
    const name = Array.isArray(plugin) ? plugin[0] : plugin;
    if (typeof name === "string") {
      pluginProps.set(name, Array.isArray(plugin) ? (plugin[1] || {}) : {});
    }
  }
  const ARABIC = /[\u0600-\u06FF]/;
  const expectArabic = (plugin, prop) => {
    const value = pluginProps.get(plugin)?.[prop];
    if (typeof value !== "string" || !ARABIC.test(value)) {
      failures.push(`${plugin} ${prop} must be an explicit Arabic purpose string`);
    }
  };
  if (pluginProps.get("expo-camera")?.recordAudioAndroid !== false) {
    failures.push("expo-camera recordAudioAndroid must be false (QR scan only, no mic)");
  }
  expectArabic("expo-camera", "cameraPermission");
  expectArabic("expo-image-picker", "photosPermission");
  expectArabic("expo-image-picker", "cameraPermission");
  expectArabic("expo-image-picker", "microphonePermission");
  expectArabic("expo-audio", "microphonePermission");
  if (pluginProps.get("expo-audio")?.enableBackgroundRecording !== false) {
    failures.push("expo-audio enableBackgroundRecording must be explicit false");
  }
  expectArabic("expo-location", "locationWhenInUsePermission");
  const locProps = pluginProps.get("expo-location") || {};
  if (locProps.locationAlwaysAndWhenInUsePermission !== false
    || locProps.isIosBackgroundLocationEnabled !== false
    || locProps.isAndroidBackgroundLocationEnabled !== false) {
    failures.push("expo-location must not claim always/background location (foreground only)");
  }
  // Sign in with Apple is a mandatory capability while the effective
  // config enables it; the plugin must be present to match.
  if (config.ios?.usesAppleSignIn && !pluginProps.has("expo-apple-authentication")) {
    failures.push("usesAppleSignIn=true without expo-apple-authentication plugin");
  }

  // 3c) Effective Android intent filters: every first segment the
  //     deep-link resolver owns must be a claimed shaary:// host, or
  //     the link never reaches the app; https App Links stay public.
  const filters = config.android?.intentFilters || [];
  const schemeHosts = new Set();
  const httpsPrefixes = new Set();
  let authCallback = false;
  for (const f of filters) {
    for (const d of f.data || []) {
      if (d.scheme === "shaary" && d.host) schemeHosts.add(d.host);
      if (d.scheme === "shaary" && d.host === "auth"
        && d.pathPrefix === "/callback") authCallback = true;
      if (d.scheme === "https" && d.pathPrefix) httpsPrefixes.add(d.pathPrefix);
    }
  }
  const deepLinkSrc = fs.readFileSync(
    path.join(ROOT, "src", "deepLink.js"), "utf8");
  const sectionsBlock = deepLinkSrc.match(
    /DEEP_LINK_SECTIONS = \[([\s\S]*?)\];/);
  const sections = sectionsBlock
    ? [...sectionsBlock[1].matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1])
    : [];
  if (sections.length === 0) {
    failures.push("could not parse DEEP_LINK_SECTIONS from src/deepLink.js");
  }
  for (const section of sections) {
    if (!schemeHosts.has(section)) {
      failures.push(`intentFilters missing shaary://${section} host (resolver owns it)`);
    }
  }
  for (const cc of ["sa", "ae", "kw", "qa", "bh", "om", "eg"]) {
    if (!schemeHosts.has(cc)) {
      failures.push(`intentFilters missing shaary://${cc}/ country host`);
    }
  }
  if (!authCallback) {
    failures.push("intentFilters missing shaary://auth/callback");
  }
  for (const p of ["/login", "/post", "/chat", "/notifications"]) {
    if (httpsPrefixes.has(p)) {
      failures.push(`https App Links must not claim account page ${p}`);
    }
  }

  // 3d) Babel: babel-preset-expo (SDK 54) registers the worklets
  //     plugin itself; an explicit copy duplicates it and breaks the
  //     worklets-last rule when other plugins follow.
  const babel = fs.readFileSync(path.join(ROOT, "babel.config.js"), "utf8");
  if (/["']react-native-worklets\/plugin["']/.test(babel)) {
    failures.push("babel.config.js duplicates react-native-worklets/plugin (preset registers it)");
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
