// Monitoring alert delivery-proof contract (2026-12-29 lane B): the
// backend test-alert endpoint existed but neither admin panel called
// it, so delivery could never be proven from the UI. Both panels must
// POST it, surface sent/not_configured/failed honestly, and carry the
// strings in all 5 non-Arabic mobile dictionaries (Arabic is source).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const mobile = fs.readFileSync(
  path.join(root, "src", "components", "AdminMonitoringPanel.js"), "utf8");
const web = fs.readFileSync(
  path.join(root, "..", "frontend", "src", "components", "admin",
    "MonitoringPanel.js"), "utf8");

for (const [name, src] of [["mobile", mobile], ["web", web]]) {
  assert.ok(src.includes('api.post("/admin/ops/monitoring-test-alert")'),
    `${name} posts the test-alert endpoint`);
  assert.ok(src.includes("admin-monitoring-test-alert"),
    `${name} exposes the test-alert control`);
  assert.ok(src.includes("admin-monitoring-test-alert-result"),
    `${name} surfaces the result`);
  for (const status of ['"sent"', '"not_configured"']) {
    assert.ok(src.includes(status), `${name} handles ${status}`);
  }
  assert.ok(!src.includes("MONITORING_ALERT_EMAIL"),
    `${name} never references the alert address`);
}

const keys = ["إرسال", "اختبار", "جاري الإرسال...", "تم الإرسال",
  "غير مهيأ", "تعذر الإرسال"];
for (const key of keys) {
  assert.ok(mobile.includes(`t("${key}")`), `mobile uses t(${key})`);
  assert.ok(web.includes(`tr("${key}")`), `web uses tr(${key})`);
  for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
    const dict = require(path.join(root, "src", "i18n", `${lang}.js`));
    assert.ok(dict[key], `${key} missing in mobile ${lang}`);
  }
}
console.log("monitoring alert contract ok");
