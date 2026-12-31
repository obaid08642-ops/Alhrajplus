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
assert.ok(notif.includes("if (!current) return; // signed out: next login registers"),
  "rotation only re-binds an already-registered device");
// The rotation event carries the RAW device token: it must never be
// registered as an Expo token; the Expo token is re-fetched and the
// stored key overwritten only after the backend accepts it.
assert.ok(!notif.includes("expo_token: rotated"),
  "raw device token never registered as expo");
const rotStart = notif.indexOf("addPushTokenListener");
const rot = notif.slice(rotStart, notif.indexOf("_listenersAttached = true", rotStart));
assert.ok(rot.indexOf("getExpoPushTokenAsync") > -1
  && rot.indexOf("getExpoPushTokenAsync") < rot.indexOf('api.post("/push/register"')
  && rot.indexOf('api.post("/push/register"') < rot.indexOf("AsyncStorage.setItem(PUSH_TOKEN_KEY, expoToken)"),
  "rotation: re-fetch Expo token, register, then overwrite stored key");
assert.ok(notif.includes("if (gen !== pushGeneration) return; // logout raced us"),
  "rotation respects logout generation");
assert.ok(rot.includes("expo_token: expoToken"),
  "rotated Expo token re-registered with backend");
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
