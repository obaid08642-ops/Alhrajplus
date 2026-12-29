// Global chat search (2026-12-29): mobile entry must call the
// cross-conversation endpoint with cursor pagination, and every
// copy key it uses must already exist in all mobile dictionaries
// (no new untranslated copy).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(
  path.join(root, "src", "screens", "ChatScreen.js"), "utf8");

assert.ok(src.includes('api.get("/chat/search"'), "calls /chat/search");
assert.ok(src.includes("before_at"), "cursor before_at");
assert.ok(src.includes("before_id"), "cursor before_id");
assert.ok(src.includes('testID="chat-global-search-results"'));
assert.ok(src.includes('testID="chat-global-search-more"'));

const keys = ["نتائج البحث", "عرض المزيد", "لا نتائج", "محادثة",
  "ابحث عن محادثة..."];
for (const key of keys) {
  assert.ok(src.includes(`t("${key}")`), `uses t(${key})`);
  for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
    const dict = require(path.join(root, "src", "i18n", `${lang}.js`));
    assert.ok(dict[key], `${key} missing in mobile ${lang}`);
  }
}
console.log("chat global search mobile wiring ok");
