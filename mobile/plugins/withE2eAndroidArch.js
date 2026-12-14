const { withGradleProperties } = require("@expo/config-plugins");

/**
 * GitHub Actions emulator builds only: compile the single x86_64 ABI the
 * emulator runs instead of all four ABIs, and give Gradle a larger heap.
 * Cold 4-ABI release builds on the free runner repeatedly died after
 * ~21-26 minutes (runs 49105298420, 49252645109) before Maestro even
 * started, and the Gradle cache is never saved when the build fails, so
 * every retry is cold again.
 *
 * Gated on GITHUB_ACTIONS, which GitHub sets and EAS/local builds do not:
 * production, preview and local prebuilds keep the default ABIs and heap.
 */
module.exports = function withE2eAndroidArch(config) {
  if (process.env.GITHUB_ACTIONS !== "true") {
    return config;
  }
  return withGradleProperties(config, (gradleConfig) => {
    const overrides = {
      reactNativeArchitectures: "x86_64",
      "org.gradle.jvmargs": "-Xmx4096m -XX:MaxMetaspaceSize=1024m",
    };
    for (const [key, value] of Object.entries(overrides)) {
      const existing = gradleConfig.modResults.find(
        (item) => item.type === "property" && item.key === key
      );
      if (existing) {
        existing.value = value;
      } else {
        gradleConfig.modResults.push({ type: "property", key, value });
      }
    }
    return gradleConfig;
  });
};
