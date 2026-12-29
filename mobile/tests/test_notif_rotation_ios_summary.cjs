// Lane D: push-token rotation + badge clear + iOS Maestro failure
// summary parity. Run from repo root:
//   node mobile/tests/test_notif_rotation_ios_summary.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const { execFileSync } = require("child_process");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const notif = read("mobile/src/notifications.js");
// Token rotation listener exists, is session-gated and logout-safe.
assert.ok(notif.includes("addPushTokenListener"), "rotation listener");
assert.ok(notif.includes("if (!current || current === rotated) return;"),
  "rotation only re-binds an already-registered device");
assert.ok(notif.includes("if (gen !== pushGeneration) return; // logout raced us"),
  "rotation respects logout generation");
assert.ok(notif.includes('await api.post("/push/register", {\n                    expo_token: rotated,'),
  "rotated token re-registered with backend");
// Badge cleared when a notification tap opens the app.
assert.ok(notif.includes("Notifications.setBadgeCountAsync?.(0)"), "badge clear on tap");

// iOS runner writes the named failure summary like Android (#639).
const ios = read("mobile/scripts/run-maestro-ios.sh");
assert.ok(ios.includes("maestro-output/failure-summary.md"), "ios failure summary file");
assert.ok(ios.includes('cat maestro-output/failure-summary.md >> "$GITHUB_STEP_SUMMARY"'),
  "ios summary appended to job summary");

// Behaviour: extract annotate_failure and run it against a fake
// console; the summary must name the failed flow and reach
// GITHUB_STEP_SUMMARY. xcrun is absent on Linux: the screenshot
// line is best-effort (|| true) by design.
const fn = ios.match(/annotate_failure\(\) \{[\s\S]*?\n\}/)[0];
const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "ios-summary-"));
fs.mkdirSync(path.join(tmp, "maestro-output"));
fs.writeFileSync(path.join(tmp, "console.txt"),
  "[Passed] 01-home-browse\n[Failed] 03-listing-detail (Assertion failed)\nFlows Failed: 1\n");
const script = `cd ${JSON.stringify(tmp)}\n${fn}\nannotate_failure 1 console.txt flows\n`;
execFileSync("bash", ["-c", script], {
  env: { ...process.env, GITHUB_STEP_SUMMARY: path.join(tmp, "summary.md") },
  stdio: "pipe",
});
const summary = fs.readFileSync(path.join(tmp, "maestro-output/failure-summary.md"), "utf8");
assert.ok(summary.includes("Maestro iOS flows failed (exit 1)"), "summary header");
assert.ok(summary.includes("failed_flows=1"), "summary count");
assert.ok(summary.includes("[Failed] 03-listing-detail"), "summary names the flow");
const jobSummary = fs.readFileSync(path.join(tmp, "summary.md"), "utf8");
assert.ok(jobSummary.includes("[Failed] 03-listing-detail"), "job summary names the flow");
console.log("test_notif_rotation_ios_summary: all assertions passed");
