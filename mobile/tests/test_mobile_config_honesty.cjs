// Mobile config/store honesty contract: effective config (not only
// app.json) declares what the app actually does — privacy types,
// background modes, plugin props, scheme hosts, placeholder guards,
// babel worklets, and docs that do not lie about login/OTA/Node.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const cfg = require(path.join(root, "app.config.js"));
const effective = cfg({ config: {} });

// Privacy manifest: name + precise location + audio, linked.
const collected = new Map(
  effective.ios.privacyManifests.NSPrivacyCollectedDataTypes
    .map((e) => [e.NSPrivacyCollectedDataType, e]));
for (const type of ["Name", "PreciseLocation", "AudioData"]) {
  const entry = collected.get(`NSPrivacyCollectedDataType${type}`);
  assert.ok(entry, `privacy manifest missing ${type}`);
  assert.equal(entry.NSPrivacyCollectedDataTypeLinked, true, type);
  assert.equal(entry.NSPrivacyCollectedDataTypeTracking, false, type);
}

// No voip background mode without PushKit; audio/remote stay.
const bg = effective.ios.infoPlist.UIBackgroundModes;
assert.ok(!bg.includes("voip"), "voip declared without PushKit");
assert.ok(bg.includes("audio") && bg.includes("remote-notification"));

// Plugin props in effective config.
const props = new Map((effective.plugins || []).map((p) =>
  [Array.isArray(p) ? p[0] : p, Array.isArray(p) ? (p[1] || {}) : {}]));
assert.equal(props.get("expo-camera").recordAudioAndroid, false,
  "expo-camera is QR-only and must not claim the mic");
const ARABIC = /[\u0600-\u06FF]/;
for (const [plugin, prop] of [
  ["expo-camera", "cameraPermission"],
  ["expo-image-picker", "photosPermission"],
  ["expo-image-picker", "cameraPermission"],
  ["expo-image-picker", "microphonePermission"],
  ["expo-audio", "microphonePermission"],
  ["expo-location", "locationWhenInUsePermission"],
]) {
  assert.ok(ARABIC.test(props.get(plugin)?.[prop] || ""),
    `${plugin} ${prop} must be explicit Arabic`);
}
assert.equal(props.get("expo-location").locationAlwaysAndWhenInUsePermission, false);
assert.equal(props.get("expo-location").isAndroidBackgroundLocationEnabled, false);
assert.equal(props.get("expo-audio").enableBackgroundRecording, false);
assert.equal(effective.ios.usesAppleSignIn, true);
assert.ok(props.has("expo-apple-authentication"));

// Scheme hosts cover every resolver section + countries + auth.
const deeplinks = require(path.join(root, "app.config.deeplinks.js"));
const schemeData = effective.android.intentFilters
  .flatMap((f) => f.data || [])
  .filter((d) => d.scheme === "shaary");
const hosts = new Set(schemeData.map((d) => d.host));
const sectionsBlock = read("src/deepLink.js")
  .match(/DEEP_LINK_SECTIONS = \[([\s\S]*?)\];/)[1];
for (const m of sectionsBlock.matchAll(/"([a-z0-9-]+)"/g)) {
  assert.ok(hosts.has(m[1]), `missing shaary://${m[1]} intent host`);
}
for (const cc of deeplinks.COUNTRIES) assert.ok(hosts.has(cc), cc);
assert.ok(schemeData.some((d) => d.host === "auth" && d.pathPrefix === "/callback"));
// https App Links never claim account pages.
const httpsPrefixes = new Set(effective.android.intentFilters
  .flatMap((f) => f.data || [])
  .filter((d) => d.scheme === "https").map((d) => d.pathPrefix));
for (const p of ["/login", "/post", "/chat"]) assert.ok(!httpsPrefixes.has(p), p);

// Placeholder hosts never bake: backend, store URLs, site hosts.
assert.equal(cfg.isPlaceholderUrl("https://your-backend.example.com"), true);
assert.equal(cfg.isPlaceholderUrl("https://api.shaary.net"), false);
assert.equal(
  cfg.backendUrl({ EXPO_PUBLIC_BACKEND_URL: "https://your-backend.example.com" }),
  "https://api.shaary.net");
assert.equal(cfg.cleanUrl("https://example.com/app"), "");
assert.deepEqual(
  deeplinks.hostsFromEnv({ EXPO_PUBLIC_SITE_URL: "https://example.com" }),
  [...deeplinks.DEFAULT_HOSTS, ...deeplinks.LEGACY_HOSTS]);
assert.ok(!JSON.stringify(effective).includes("example.com"));

// .env.example documents every used variable, no placeholder values.
const envExample = read(".env.example");
const envKeys = new Set([...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)]
  .map((m) => m[1]));
for (const line of envExample.split("\n")) {
  const m = line.match(/^[A-Z][A-Z0-9_]*=(.*)$/);
  if (m) assert.ok(!/example\.com/.test(m[1]), line);
}
for (const key of ["EXPO_PUBLIC_APP_ENV", "EXPO_PUBLIC_BACKEND_URL",
  "EXPO_PUBLIC_SITE_URL", "EXPO_PUBLIC_EAS_PROJECT_ID",
  "EXPO_PUBLIC_OTA_ENABLED", "EXPO_PUBLIC_SENTRY_DSN",
  "EXPO_PUBLIC_APPSTORE_URL", "EXPO_PUBLIC_PLAYSTORE_URL",
  "EXPO_PUBLIC_APPGALLERY_URL"]) {
  assert.ok(envKeys.has(key), `.env.example missing ${key}`);
}

// Babel: preset registers worklets; no explicit duplicate.
const babel = read("babel.config.js");
assert.ok(!/["']react-native-worklets\/plugin["']/.test(babel));
assert.ok(babel.includes("react-native-worklets-core/plugin"));
assert.ok(babel.includes("babel-preset-expo"));

// Docs tell the truth and carry no plaintext review credentials.
const deploy = read("DEPLOY_MOBILE.md");
assert.ok(!/^\s*-\s*(Email|Password)\s*:\s*\S/m.test(deploy),
  "DEPLOY_MOBILE.md must not carry credential lines");
assert.ok(deploy.includes("Node.js 22"));
assert.ok(!deploy.includes("Node.js 18"));
assert.ok(!deploy.includes("without restrictions"));
assert.ok(!deploy.includes("Sign In with Apple (اختياري)"));
assert.ok(deploy.includes("OTA Updates معطّلة"));
assert.ok(!deploy.includes("eas update --channel"));
assert.ok(!/مضبوطة في Render/.test(deploy));
const readme = read("README.md");
assert.ok(readme.includes("Development Client"));
assert.ok(readme.includes("Expo Go"));
assert.ok(!readme.includes("REACT_APP_BACKEND_URL"));
assert.ok(!readme.includes("react-native-maps"));
assert.ok(!readme.includes("/app/mobile"));

// Release guard passes on effective config, owner gaps blocked.
const { checkReleaseConfig } = require(
  path.join(root, "scripts", "check-release-config.cjs"));
const guard = checkReleaseConfig();
assert.deepEqual(guard.failures, []);
assert.ok(guard.blocked.some((b) => /PushKit/.test(b)));

console.log("mobile config honesty contract ok");
