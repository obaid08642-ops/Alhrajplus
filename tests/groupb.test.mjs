import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../frontend/src/lib/chatClientState.js";
import { createScreenQueue, queueStorageKey } from "../frontend/src/lib/chatQueueWiring.js";
import { resizeImageAsset, mediaKeys, manipulatorAvailable } from "../mobile/src/mediaResize.js";

test("country normalization fail-closed", () => {
  assert.equal(S.normalizeCountry("eg"), "EG");
  assert.equal(S.normalizeCountry("XX"), null);
  assert.equal(S.normalizeCountry(null), null);
  assert.equal(queueStorageKey("EG", "c1", "u1"), "hp_chat_outbox_eg_uu1_c1");
  assert.equal(queueStorageKey("XX", "c1", "u1"), null);
  // No user id = fail closed: an unattributed queue never flushes.
  assert.equal(queueStorageKey("EG", "c1"), null);
});

test("honest TURN status", () => {
  assert.equal(S.turnStatus({ ice_servers: [{ urls: "stun:x" }] }).configured, false);
  assert.equal(S.turnStatus({ ice_servers: [{ urls: "turn:x", username: "u", credential: "p" }] }).configured, true);
  assert.equal(S.turnStatus({ ice_servers: [{ urls: "turn:x" }] }).configured, false);
});

test("offline queue wiring: failure enqueues same id, flush dedupes", async () => {
  let online = false; const sent = [];
  const sq = createScreenQueue({ storage: undefined, countryCode: "EG", convoId: "c1", userId: "u1",
    isOnline: () => online,
    send: async (p) => { sent.push(p.client_message_id); return true; } });
  const r = await sq.sendOrQueue({ receiver_id: "u2", text: "hi", client_message_id: "cm_test123" });
  assert.equal(r.queued, true);
  await sq.sendOrQueue({ receiver_id: "u2", text: "hi", client_message_id: "cm_test123" });
  assert.equal((await sq.pending()).length, 1); // dedupe
  online = true;
  const f = await sq.flush();
  assert.equal(f.sent, 1); assert.deepEqual(sent, ["cm_test123"]);
  assert.equal(createScreenQueue({ countryCode: "XX", convoId: "c", userId: "u1", send: async () => true }), null);
  assert.equal(createScreenQueue({ countryCode: "EG", convoId: "c", send: async () => true }), null);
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
