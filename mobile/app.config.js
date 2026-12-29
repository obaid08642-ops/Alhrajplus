const base = require("./app.json");
const deeplinks = require("./app.config.deeplinks");

function mergePlugins(...groups) {
  const unique = new Map();
  for (const plugin of groups.flat()) {
    if (!plugin) continue;
    const name = Array.isArray(plugin) ? plugin[0] : plugin;
    if (typeof name === "string") unique.set(name, plugin);
  }
  return [...unique.values()];
}

module.exports = ({ config }) => ({
  ...base.expo,
  ...config,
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
    // Same retired-Render guard as mobile/src/api.js: a stale
    // EXPO_PUBLIC_BACKEND_URL must not bake the old backend into
    // extra.backendUrl; api.js then falls through to api.shaary.net.
    backendUrl: /\.onrender\.com(?::\d+)?(?:\/|$)/.test(process.env.EXPO_PUBLIC_BACKEND_URL || "")
      ? base.expo.extra.backendUrl
      : process.env.EXPO_PUBLIC_BACKEND_URL || base.expo.extra.backendUrl,
    appStoreUrl: process.env.EXPO_PUBLIC_APPSTORE_URL || "",
    playStoreUrl: process.env.EXPO_PUBLIC_PLAYSTORE_URL || "",
    appGalleryUrl: process.env.EXPO_PUBLIC_APPGALLERY_URL || "",
  },
});

// Required build-time variables:
// EXPO_PUBLIC_SITE_URL (defaults to https://www.shaary.net)
// EXPO_PUBLIC_BACKEND_URL
// EXPO_PUBLIC_APPSTORE_URL
// EXPO_PUBLIC_PLAYSTORE_URL
// EXPO_PUBLIC_APPGALLERY_URL
//
// The store URLs intentionally default to empty: the UI remains usable and
// displays a disabled CTA until the real published-store links are supplied.
