const { withGradleProperties } = require("@expo/config-plugins");

/**
 * GitHub Actions emulator builds only: compile the single x86_64 ABI the
 * emulator runs instead of all four ABIs, and keep Gradle memory bounded.
 * Cold 4-ABI release builds on the free runner repeatedly died after
 * ~21-26 minutes (runs 49105298420, 49252645109) before Maestro even
 * started, and the Gradle cache is never saved when the build fails, so
 * every retry is cold again. Even single-ABI, the Build step then failed
 * 6 runs in a row after ~8-11 minutes on YAML/testID-only diffs
 * (2026-12-15, runs 49499586637..49614084420) while the same code built
 * fine intermittently that morning — the signature of the Gradle/Kotlin
 * daemons being OOM-killed under parallel native+Kotlin compilation,
 * not a code error. So: smaller heap, capped workers, no parallel
 * project execution, bounded Kotlin daemon. Slower but survivable;
 * a finished build beats a fast dead one.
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
      "org.gradle.jvmargs": "-Xmx3072m -XX:MaxMetaspaceSize=512m",
      "org.gradle.workers.max": "2",
      "org.gradle.parallel": "false",
      "kotlin.daemon.jvmargs": "-Xmx1024m",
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
