// Phase 3 review mobile contracts (U-121/U-122/U-109).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const chat = read("src", "screens", "ChatScreen.js");
const home = read("src", "components", "HomeDiscovery.js");
const detail = read("src", "screens", "ListingDetailScreen.js");
for (const needle of ["chat-quick-replies", "hp_chat_draft_", "chat-char-counter",
  "launchCameraAsync", "chat-camera-btn", "Linking.openSettings()"]) {
  assert.ok(chat.includes(needle), `ChatScreen missing ${needle}`);
}
for (const needle of ["story-viewer", "/listings/stories/", "recommended-personalize-toggle", "hp_personalize"]) {
  assert.ok(home.includes(needle), `HomeDiscovery missing ${needle}`);
}
assert.ok(!detail.includes("اطلب الخدمة"), "services label must stay honest");
console.log("phase3 review mobile contracts ok");
