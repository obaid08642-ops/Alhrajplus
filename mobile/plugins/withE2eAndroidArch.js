const fs = require("fs");
const path = require("path");
const {
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
} = require("@expo/config-plugins");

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
 * project execution, bounded Kotlin daemon. Run 49637013402 (2026-12-15)
 * then failed in :app:createBundleReleaseJsAndAssets itself — the Metro
 * node process — so heap is cut further (Gradle 2GB, Kotlin 512MB) to
 * leave room for Metro, and the annotation now walks the full cause
 * chain plus free disk / MemAvailable (the first annotation only showed
 * the wrapper exception). Run 49648681793 then proved the point: bundle
 * node exited 1 with diskFreeGB=74.7 and MemAvailable 10.9GB — the
 * system was fine, Metro hit Node's own default heap limit. So the
 * bundle node gets --max-old-space-size=6144 via react.nodeExecutableAndArgs.
 * Run 49657261181 (#148) still failed the same task with MemAvailable
 * ~11.1GB, so either that arg never reached the bundle process or Metro
 * died for another reason its stdout would name. Now also: NODE_OPTIONS
 * heap + CI=true on the bundle Exec tasks themselves, Metro capped to a
 * single transform worker (extraPackagerArgs --max-workers 1, each extra
 * worker is another heap), and bundle stdout/stderr tee'd to
 * app/build/e2e-bundle.log whose tail the failure annotation prints.
 * Slower but survivable;
 * a finished build beats a fast dead one.
 *
 * Gated on GITHUB_ACTIONS, which GitHub sets and EAS/local builds do not:
 * production, preview and local prebuilds keep the default ABIs and heap.
 */
module.exports = function withE2eAndroidArch(config) {
  if (process.env.GITHUB_ACTIONS !== "true") {
    return config;
  }
  config = withGradleProperties(config, (gradleConfig) => {
    const overrides = {
      reactNativeArchitectures: "x86_64",
      "org.gradle.jvmargs": "-Xmx2048m -XX:MaxMetaspaceSize=384m",
      "org.gradle.workers.max": "1",
      "org.gradle.parallel": "false",
      "kotlin.daemon.jvmargs": "-Xmx512m",
      "org.gradle.caching": "false",
      "android.enablePngCrunchInReleaseBuilds": "false",
      "android.enableMinifyInReleaseBuilds": "false",
      "android.enableShrinkResourcesInReleaseBuilds": "false",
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
  config = withAppBuildGradle(config, (gradleConfig) => {
    gradleConfig.modResults.contents += [
      "",
      "// e2e Metro heap (GHA only, appended by withE2eAndroidArch):",
      "// createBundleReleaseJsAndAssets node died at Node's default heap",
      "// limit while the runner still had ~10.9GB MemAvailable (run",
      "// 49648681793). Raise only the bundle node's old-space cap.",
      "react {",
      '    nodeExecutableAndArgs = ["node", "--max-old-space-size=6144"]',
      '    extraPackagerArgs = ["--max-workers", "1"]',
      "}",
      "// Run 49657261181 still died in createBundleReleaseJsAndAssets with",
      "// ~11.1GB MemAvailable, so set the heap on the Exec task env too",
      "// (covers the case nodeExecutableAndArgs never reaches the process)",
      "// and tee bundle output to a log the failure annotation can quote.",
      "tasks.configureEach { t ->",
      "    if (t.name.contains('createBundle')) {",
      "        t.environment 'NODE_OPTIONS', '--max-old-space-size=6144'",
      "        t.environment 'CI', 'true'",
      "        t.doFirst {",
      "            def logFile = new File(t.project.layout.buildDirectory.get().asFile, 'e2e-bundle.log')",
      "            logFile.parentFile.mkdirs()",
      "            def stream = new java.io.FileOutputStream(logFile)",
      "            t.standardOutput = stream",
      "            t.errorOutput = stream",
      "        }",
      "    }",
      "}",
      "",
    ].join("\n");
    return gradleConfig;
  });
  config = withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const buildGradle = path.join(
        modConfig.modRequest.projectRoot,
        "android",
        "build.gradle"
      );
      const hook = [
        "",
        "// e2e failure surfacing (GHA only, appended by withE2eAndroidArch):",
        "// print the Gradle failure as a workflow-command annotation so it",
        "// is readable via the public check-runs annotations API.",
        "gradle.buildFinished { result ->",
        "    if (result.failure != null) {",
        "        def chain = []",
        "        def cur = result.failure",
        "        while (cur != null && chain.size() < 6) { chain << cur.toString().replaceAll(/\\s+/, ' '); cur = cur.cause }",
        "        def diskGb = new File('/').usableSpace / 1073741824",
        "        def mem = ''",
        "        try { mem = new File('/proc/meminfo').readLines().find { it.startsWith('MemAvailable') } ?: '' } catch (Exception ignored) {}",
        "        def bundleTail = ''",
        "        try { def bf = new File(rootDir, 'app/build/e2e-bundle.log'); if (bf.exists()) { def lines = bf.readLines().findAll { it.trim() }; bundleTail = ' | bundleTail: ' + lines.takeRight(6).join(' ;; ').replaceAll(/\\s+/, ' ') } } catch (Exception ignored) {}",
        "        println '::error title=Gradle build failure::' + (chain.join(' | cause: ') + ' | diskFreeGB=' + diskGb.round(1) + ' | ' + mem + bundleTail).take(1900)",
        "    }",
        "}",
        "",
      ].join("\n");
      fs.appendFileSync(buildGradle, hook);
      return modConfig;
    },
  ]);
  return config;
};
