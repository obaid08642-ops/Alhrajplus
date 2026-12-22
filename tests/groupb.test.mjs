import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../frontend/src/lib/chatClientState.js";
import { createScreenQueue, queueStorageKey } from "../frontend/src/lib/chatQueueWiring.js";
import { resizeImageAsset, mediaKeys, manipulatorAvailable } from "../mobile/src/mediaResize.js";

test("country isolation fail-closed", () => {
  assert.equal(S.belongsToCountry({ country_code: "EG" }, "EG"), true);
  assert.equal(S.belongsToCountry({ country_code: "SA" }, "EG"), false);
  assert.equal(S.belongsToCountry({}, "EG"), false);
  assert.equal(S.belongsToCountry({ country_code: "EG" }, "XX"), false);
  assert.equal(queueStorageKey("EG", "c1"), "hp_chat_outbox_eg_c1");
  assert.equal(queueStorageKey("XX", "c1"), null);
});

test("dedupe merge by client_message_id, state never regresses", () => {
  const local = [{ id: "tmp1", client_message_id: "cm_1", text: "hi", pending: true }];
  const server = [{ id: "m1", client_message_id: "cm_1", text: "hi", read_at: 5, seq: 1 }];
  const merged = S.mergeMessages(local, server);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "m1");
  assert.equal(merged[0].pending, false);
  assert.equal(S.advanceState("seen", "sent"), "seen");
  assert.equal(S.advanceState("failed", "queued"), "queued");
});

test("reply quote, typing expiry, pin cap", () => {
  assert.equal(S.replyQuote({ id: "m1", text: "x".repeat(300) }).quote_text.length, 200);
  assert.deepEqual(S.typingUsers([{ user_id: "u2", at: 1000 }], 2000, "me"), ["u2"]);
  assert.deepEqual(S.typingUsers([{ user_id: "u2", at: 1000 }], 99999, "me"), []);
  let pinned = [];
  for (let i = 0; i < 5; i++) pinned = S.togglePinned(pinned, `m${i}`).pinned;
  assert.equal(S.togglePinned(pinned, "m9").error, "pin_limit");
  assert.equal(S.togglePinned(pinned, "m0").pinned.length, 4);
});

test("upload preview lifecycle", () => {
  const p = S.createUploadPreview({ name: "a.jpg", size: 10, uri: "file://a" });
  assert.equal(p.status, "staged");
  assert.equal(S.advancePreview(p, "ready").status, "staged"); // illegal jump
  const up = S.advancePreview(p, "uploading", { progress: 0.5 });
  assert.equal(S.advancePreview(up, "ready").progress, 1);
  assert.equal(S.advancePreview(up, "cancelled").status, "cancelled");
});

test("call state machine + honest TURN", () => {
  let c = S.createCallState({ video: true });
  c = S.transitionCall(c, "connected"); assert.equal(c.status, "idle"); // illegal
  c = S.transitionCall(c, "outgoing");
  c = S.transitionCall(c, "connecting");
  c = S.transitionCall(c, "connected");
  c = S.transitionCall(c, "reconnecting");
  c = S.transitionCall(c, "connected");
  assert.equal(S.switchCamera(c).facing, "environment");
  assert.equal(S.toggleCallMedia(c, "muted").muted, true);
  assert.equal(S.turnStatus({ ice_servers: [{ urls: "stun:x" }] }).configured, false);
  assert.equal(S.turnStatus({ ice_servers: [{ urls: "turn:x", username: "u", credential: "p" }] }).configured, true);
  assert.equal(S.turnStatus({ ice_servers: [{ urls: "turn:x" }] }).configured, false);
});

test("offline queue wiring: failure enqueues same id, flush dedupes", async () => {
  let online = false; const sent = [];
  const sq = createScreenQueue({ storage: undefined, countryCode: "EG", convoId: "c1",
    isOnline: () => online,
    send: async (p) => { sent.push(p.client_message_id); return true; } });
  const r = await sq.sendOrQueue({ receiver_id: "u2", text: "hi", client_message_id: "cm_test123" });
  assert.equal(r.queued, true);
  await sq.sendOrQueue({ receiver_id: "u2", text: "hi", client_message_id: "cm_test123" });
  assert.equal((await sq.pending()).length, 1); // dedupe
  online = true;
  const f = await sq.flush();
  assert.equal(f.sent, 1); assert.deepEqual(sent, ["cm_test123"]);
  assert.equal(createScreenQueue({ countryCode: "XX", convoId: "c", send: async () => true }), null);
});

test("media resize: degraded without native module, WebP plan with it", async () => {
  const asset = { uri: "file://a.jpg", width: 4000, height: 3000, fileSize: 5e6, mimeType: "image/jpeg" };
  const degraded = await resizeImageAsset(asset, { manipulator: null });
  assert.equal(degraded.ok, false); assert.equal(degraded.degraded, true);
  assert.equal(degraded.planned.main.width, 1600); assert.equal(degraded.planned.thumb.width, 400);
  const fake = { SaveFormat: { WEBP: "webp" }, ImageManipulator: { manipulate: (uri) => ({
    resize() {}, renderAsync: async () => ({ saveAsync: async () => ({ uri: uri + ".webp", width: 1600, height: 1200 }), release() {} }),
    release() {} }) } };
  assert.equal(manipulatorAvailable(fake), true);
  const ok = await resizeImageAsset(asset, { manipulator: fake });
  assert.equal(ok.ok, true); assert.ok(ok.main.uri.endsWith(".webp")); assert.ok(ok.thumb);
  const svg = await resizeImageAsset({ ...asset, mimeType: "image/svg+xml" }, { manipulator: fake });
  assert.equal(svg.error, "svg_not_allowed");
  assert.deepEqual(mediaKeys("EG", "chat", "m1"), { main: "eg/chat/m1/main.webp", thumb: "eg/chat/m1/thumb.webp" });
  assert.equal(mediaKeys("XX", "chat", "m1"), null);
});
