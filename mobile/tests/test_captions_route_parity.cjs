// Captions + mobile route parity (phases 5-8 partials, 2026-12-31).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

function loadPure(rel, names) {
  const src = read(rel)
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ")
    .replace(/export async function /g, "async function ");
  const mod = { exports: {} };
  new Function("module", "exports",
    `${src}\nmodule.exports = { ${names.join(", ")} };`)(mod, mod.exports);
  return mod.exports;
}

const cap = loadPure("src/captions.js",
  ["sanitizeCaptionUrl", "parseWebVtt", "cueAt"]);
assert.strictEqual(cap.sanitizeCaptionUrl("https://x.example/a.vtt"),
  "https://x.example/a.vtt");
assert.strictEqual(cap.sanitizeCaptionUrl("http://x.example/a.vtt"), null);
assert.strictEqual(cap.sanitizeCaptionUrl("https://x.example/a.mp4"), null);
const cues = cap.parseWebVtt(
  "WEBVTT\n\nNOTE ignore me\n\n00:00.500 --> 00:02.000\n<b>مرحبا</b>\n\n"
  + "00:02.000 --> 00:03.500 align:center\nالثانية\n");
assert.strictEqual(cues.length, 2);
assert.strictEqual(cues[0].text, "مرحبا");
assert.strictEqual(cap.cueAt(cues, 1).text, "مرحبا");
assert.strictEqual(cap.cueAt(cues, 2).text, "الثانية");
assert.strictEqual(cap.cueAt(cues, 9), null);
assert.deepStrictEqual(cap.parseWebVtt("not vtt"), []);

const parity = loadPure("src/routeParity.js", [
  "reportGuestSearchEvent", "reportShareOpen", "fetchBoostQuote",
  "fetchMyTrustBadges", "withdrawJobApplication",
]);
(async () => {
  const calls = [];
  const api = {
    post: async (url, body) => { calls.push(["POST", url, body]); return { data: {} }; },
    get: async (url) => {
      calls.push(["GET", url]);
      if (url.includes("boost/quote")) {
        return { data: { balance: 40, is_boosted: true, boosted_until: "2027-01-01" } };
      }
      return { data: { tier: "trusted", score: 88, badges: [
        { key: "phone", label_ar: "جوال", earned: true }, { key: "" }] } };
    },
  };
  assert.strictEqual(await parity.reportGuestSearchEvent(api, "سيارة", "eg"), true);
  assert.strictEqual(await parity.reportGuestSearchEvent(api, "x", "EG"), false);
  assert.strictEqual(await parity.reportShareOpen(api, "sh_1"), true);
  assert.strictEqual(await parity.reportShareOpen(api, "../evil"), false);
  assert.deepStrictEqual(await parity.fetchBoostQuote(api, "l1"),
    { balance: 40, isBoosted: true, boostedUntil: "2027-01-01" });
  const badges = await parity.fetchMyTrustBadges(api);
  assert.strictEqual(badges.score, 88);
  assert.strictEqual(badges.badges.length, 1);
  assert.strictEqual(await parity.withdrawJobApplication(api, "a1"), true);
  assert.deepStrictEqual(calls.map((c) => `${c[0]} ${c[1]}`), [
    "POST /search/event",
    "POST /shares/sh_1/open",
    "GET /listings/l1/boost/quote",
    "GET /trust/badges/me",
    "POST /job-applications/a1/withdraw",
  ]);
  assert.deepStrictEqual(calls[0][2], { q: "سيارة", country_code: "EG" });

  // Wiring: helpers are actually called from real screens.
  // Guest search signal now rides the coalesced searchLog queue
  // (guest event only for guests, user event only signed-in).
  assert.ok(read("src/screens/SearchScreen.js").includes("queueSearchLog(api"));
  assert.ok(read("src/screens/ListingDetailScreen.js").includes("reportShareOpen(api"));
  assert.ok(read("src/components/EarnedCoinsUpgradeModal.js").includes("fetchBoostQuote(api"));
  assert.ok(read("src/components/MyTrustDataPanelMobile.js").includes("fetchMyTrustBadges(api"));
  assert.ok(read("src/screens/JobsScreens.js").includes("withdrawJobApplication(api"));
  assert.ok(read("src/screens/ReelsScreen.js").includes("CaptionOverlay"));
  assert.ok(read("src/screens/ChatScreen.js").includes("CaptionOverlay"));
  console.log("captions+route-parity contract OK");
})().catch((e) => { console.error(e); process.exit(1); });
