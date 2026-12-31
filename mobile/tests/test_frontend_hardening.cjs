// Frontend hardening contract (mobile, 2026-12-31): privacy_ack
// warning/ack wiring, honest OCR-501 message, and user-action
// failures that must surface instead of failing silently.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

async function main() {
  const { privacyRegionsOf, isOcrProviderUnavailable } =
    await import("../src/privacyAck.js");

  assert.deepStrictEqual(privacyRegionsOf({ response: {
    status: 422,
    data: { code: "privacy_regions_detected",
      privacy_check: { faces: [{}], plates: [{}, {}] } },
  } }), { faces: 1, plates: 2 });
  assert.strictEqual(privacyRegionsOf({ response: {
    status: 429, data: { code: "quota_exceeded" } } }), null);
  assert.strictEqual(privacyRegionsOf(null), null);
  assert.strictEqual(isOcrProviderUnavailable({ response: {
    status: 501,
    data: { code: "not_implemented",
      feature: "possession_ocr_provider" } } }), true);
  assert.strictEqual(isOcrProviderUnavailable({ response: {
    status: 501,
    data: { code: "not_implemented", feature: "other" } } }), false);

  const post = read("mobile/src/screens/PostScreen.js");
  assert.ok(post.includes("postAutofillWithPrivacyAck"),
    "PostScreen autofill goes through the privacy-ack helper");
  assert.ok(post.includes("privacy_ack: true"),
    "explicit ack resends with privacy_ack");
  assert.strictEqual(
    (post.match(/\/ai\/listing-autofill/g) || []).length, 2,
    "endpoint literal only inside the helper (send + ack resend)");

  const trust = read("mobile/src/components/TrustSweepBitsMobile.js");
  assert.ok(trust.includes("isOcrProviderUnavailable(e)"),
    "possession complete surfaces the OCR 501 honestly");

  // Recently-viewed clear/stop must not claim success on failure.
  const discovery = read("mobile/src/components/HomeDiscovery.js");
  assert.ok(!discovery.includes(
    'catch (_) {} setRecentCleared(true)'),
    "recent clear/stop no longer hides failure behind cleared UI");
  assert.ok(discovery.includes('showFeedback(tr("تعذر تنفيذ الإجراء"))'),
    "recent clear/stop failure is shown");

  const chat = read("mobile/src/screens/ChatScreen.js");
  assert.ok(chat.includes('testID="msg-action-star"'));
  const more = read("mobile/src/screens/MoreScreens.js");
  assert.ok(more.includes(
    'showFeedback(t("خطأ"), t("تعذر تنفيذ الإجراء"))'),
    "saved-search actions surface failure");

  console.log("frontend hardening mobile contract: ok");
}

main().catch((e) => { console.error(e); process.exit(1); });
