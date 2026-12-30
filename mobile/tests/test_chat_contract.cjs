// S11 chat contract (mobile mirror): the pure translation layer must
// speak Workers shapes, and ChatScreen must use it (real cv_ id via
// POST /chat/conversations, no invented sort().join("_") id, no
// auto-send intro, 4000 composer cap).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const root = path.join(__dirname, "..");
  const contract = await import(
    pathToFileURL(path.join(root, "src", "chatContract.js")).href);
  const row = contract.normalizeConversation({
    id: "cv_abc", other_user_id: "u2", other_name: "سارة",
    last_message: { kind: "text", text: "أهلاً", sender_id: "u2" },
    last_message_at: 1700000000000, unread_count: 2, last_seq: 5,
  });
  assert.equal(row.other_id, "u2");
  assert.equal(row.other_name, "سارة");
  assert.equal(row.last_message, "أهلاً");
  assert.equal(row.unread, 2);
  assert.equal(contract.CHAT_TEXT_MAX, 4000);
  assert.deepEqual(contract.receiptsSocketFrame(5),
    { op: "receipts", delivered_seq: 5, read_seq: 5 });
  assert.equal(contract.translateServerChatEvent({
    type: "typing", conversation_id: "cv_1", user_id: "u2", typing: true,
  }).is_typing, true);
  assert.equal(contract.liveLocationBody({
    receiverId: "u2", lat: 1, lng: 2, clientMsgId: "cm1",
  }).duration_ms, 900000);

  const src = fs.readFileSync(
    path.join(root, "src", "screens", "ChatScreen.js"), "utf8");
  assert.ok(!src.includes('sort().join("_")'),
    "no invented conversation id");
  assert.ok(src.includes('"/chat/conversations"'),
    "opens conversation via server");
  assert.ok(!src.includes("_intro_"), "no auto-send intro message");
  assert.ok(src.includes("maxLength={4000}"), "composer cap 4000");
  assert.ok(!src.includes("duration_minutes"), "live location contract");
  console.log("chat contract mobile wiring ok");
})().catch((e) => { console.error(e); process.exit(1); });
