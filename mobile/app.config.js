const base = require("./app.json");
const deeplinks = require("./app.config.deeplinks");
const pkg = require("./package.json");

function mergePlugins(...groups) {
  const unique = new Map();
  for (const plugin of groups.flat()) {
    if (!plugin) continue;
    const name = Array.isArray(plugin) ? plugin[0] : plugin;
    if (typeof name === "string") unique.set(name, plugin);
  }
  return [...unique.values()];
}

// S26 honest release config: identifiers come from the owner's real
// accounts or they stay absent. A placeholder projectId/DSN baked into
// a build fails on device and lies to reviewers, so anything that is
// not shaped like the real thing is dropped here, and the dependent
// feature (push registration, OTA, crash reporting) stays off with a
// named blocker instead of pretending to work.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function easProjectId(env = process.env) {
  const fromEnv = typeof env.EXPO_PUBLIC_EAS_PROJECT_ID === "string"
    ? env.EXPO_PUBLIC_EAS_PROJECT_ID.trim() : "";
  if (UUID_RE.test(fromEnv)) return fromEnv;
  const committed = base.expo.extra?.eas?.projectId;
  return typeof committed === "string" && UUID_RE.test(committed.trim())
    ? committed.trim() : null;
}
// OTA needs all three: a real EAS project, the expo-updates package
// actually installed, and the owner explicitly opting in. Until then
// updates stay disabled in the shipped config (no dead update URL).
function otaConfig(env = process.env) {
  const projectId = easProjectId(env);
  const installed = Boolean(pkg.dependencies?.["expo-updates"]);
  const optedIn = env.EXPO_PUBLIC_OTA_ENABLED === "1";
  if (projectId && installed && optedIn) {
    return {
      enabled: true,
      checkAutomatically: "ON_LOAD",
      fallbackToCacheTimeout: 0,
      url: `https://u.expo.dev/${projectId}`,
    };
  }
  return { enabled: false, checkAutomatically: "NEVER", fallbackToCacheTimeout: 0 };
}
// A Sentry DSN is a public project identifier (not a secret), but an
// invented one would silently swallow crash reports. Only a real
// https DSN shape is passed through; absent = crash reporting off.
function crashDsn(env = process.env) {
  const raw = typeof env.EXPO_PUBLIC_SENTRY_DSN === "string"
    ? env.EXPO_PUBLIC_SENTRY_DSN.trim() : "";
  return /^https:\/\/[0-9a-f]{16,}@[a-z0-9.-]+\/\d+$/i.test(raw) ? raw : "";
}

// Placeholder hosts (example.com and subdomains, e.g. a copied
// .env.example value like your-backend.example.com) must never bake
// into a build as a backend or store URL: the app would ship pointing
// at a domain that serves nothing. Such values are dropped to the
// honest fallback (real default backend / empty store URL).
function isPlaceholderUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const host = new URL(raw.trim()).hostname.toLowerCase();
    return host === "example.com" || host.endsWith(".example.com");
  } catch {
    return /(^|[/.@])example\.com(?::\d+)?(?:\/|$)/i.test(raw.trim());
  }
}
function cleanUrl(raw, fallback = "") {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value && !isPlaceholderUrl(value) ? value : fallback;
}
function backendUrl(env = process.env) {
  const raw = typeof env.EXPO_PUBLIC_BACKEND_URL === "string"
    ? env.EXPO_PUBLIC_BACKEND_URL.trim() : "";
  // Same retired-Render guard as mobile/src/api.js, plus placeholders:
  // a stale/placeholder EXPO_PUBLIC_BACKEND_URL must not bake a dead
  // backend into extra.backendUrl.
  if (!raw || isPlaceholderUrl(raw)
    || /\.onrender\.com(?::\d+)?(?:\/|$)/.test(raw)) {
    return base.expo.extra.backendUrl;
  }
  return raw;
}

module.exports = ({ config }) => {
  const projectId = easProjectId();
  return {
    ...base.expo,
    ...config,
    updates: otaConfig(),
    // Universal/App Links derive from the chosen domain shaary.net
    // (EXPO_PUBLIC_SITE_URL overrides at build time). AASA/assetlinks
    // must be live on that domain for verification to pass.
    ios: {
      ...(base.expo.ios || {}),
      ...(config?.ios || {}),
      associatedDomains: deeplinks.associatedDomains(),
    },
    android: {
      ...(base.expo.android || {}),
      ...(config?.android || {}),
      intentFilters: deeplinks.intentFilters(),
    },
    // react-native-webrtc brings native iOS/Android code and therefore requires
    // a development or production build rather than Expo Go. Keep the plugin in
    // the effective dynamic config, not only app.json, so prebuild sees it.
    plugins: mergePlugins(
      base.expo.plugins || [],
      config?.plugins || [],
      [["@config-plugins/react-native-webrtc", {
        microphonePermission: "يستخدم التطبيق الميكروفون لإجراء المكالمات الصوتية والرسائل الصوتية"
      }]],
      ["./plugins/withCallKeepBranding"],
      ["./plugins/withE2eAndroidArch"],
      ["@config-plugins/react-native-callkeep"],
      ["@maplibre/maplibre-react-native"]
    ),
    extra: {
      ...(base.expo.extra || {}),
      ...(config?.extra || {}),
      // Absent (not placeholder) until the owner creates the EAS
      // project: push registration checks this and skips honestly.
      ...(projectId ? { eas: { projectId } } : { eas: {} }),
      crashReportingDsn: crashDsn(),
      backendUrl: backendUrl(),
      appStoreUrl: cleanUrl(process.env.EXPO_PUBLIC_APPSTORE_URL),
      playStoreUrl: cleanUrl(process.env.EXPO_PUBLIC_PLAYSTORE_URL),
      appGalleryUrl: cleanUrl(process.env.EXPO_PUBLIC_APPGALLERY_URL),
    },
  };
};
module.exports.easProjectId = easProjectId;
module.exports.otaConfig = otaConfig;
module.exports.crashDsn = crashDsn;
module.exports.isPlaceholderUrl = isPlaceholderUrl;
module.exports.cleanUrl = cleanUrl;
module.exports.backendUrl = backendUrl;

// Build-time variables (all optional; absent = feature honestly off):
// EXPO_PUBLIC_EAS_PROJECT_ID  real EAS project UUID (owner: eas init)
// EXPO_PUBLIC_OTA_ENABLED=1   only with projectId + expo-updates installed
// EXPO_PUBLIC_SENTRY_DSN      real crash-reporting DSN (owner account)
// EXPO_PUBLIC_SITE_URL        defaults to https://www.shaary.net
// EXPO_PUBLIC_BACKEND_URL     placeholder/retired hosts rejected
// EXPO_PUBLIC_APPSTORE_URL / EXPO_PUBLIC_PLAYSTORE_URL /
// EXPO_PUBLIC_APPGALLERY_URL  empty until the store listings are live
