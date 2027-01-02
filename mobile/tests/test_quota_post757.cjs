// Quota audit post-757 mobile contracts: adaptive auction fallback
// poll, home-probe + search-panel caches (shared web copies), and
// source pins for the cadence fixes that have no pure core.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const root = path.join(__dirname, "..");
  const bid = await import(
    pathToFileURL(path.join(root, "src", "bidGuard.js")).href);
  const now = 1700000000000;
  assert.equal(bid.auctionPollMs(true, now + 60000, now), 30000);
  assert.equal(bid.auctionPollMs(false, now + 60 * 60000, now), 30000);
  assert.equal(bid.auctionPollMs(false, now + 5 * 60000, now), 10000);
  assert.equal(bid.auctionPollMs(false, now + 60000, now), 4000);
  assert.equal(bid.auctionPollMs(false, "", now), 15000);
  assert.equal(
    bid.auctionPollMs(false, new Date(now + 3600000).toISOString(), now),
    30000);
  // Epoch seconds tolerated.
  assert.equal(bid.auctionPollMs(false, now / 1000 + 60, now), 4000);

  const probes = await import(
    pathToFileURL(path.join(root, "src", "homeProbes.js")).href);
  let calls = 0;
  const api = {
    get: async (url) => {
      calls += 1;
      return { data: { items: url === "/deals/today" ? [{}] : [] } };
    },
  };
  probes.clearHomeProbesCache();
  assert.deepEqual(await probes.fetchHomeProbes(api, "EG"),
    { hasDeals: true, hasAuctions: false });
  await probes.fetchHomeProbes(api, "EG");
  assert.equal(calls, 2, "repeat probes inside TTL are free");
  await probes.fetchHomeProbes(api, "SA");
  assert.equal(calls, 4, "country switch re-probes");

  // Source pins: cadences with no pure core.
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  const chat = read("src/screens/ChatScreen.js");
  assert.ok(chat.includes("setInterval(beat, 45000)"),
    "chat presence beat 45s");
  assert.ok(chat.includes("loadConvos();\n    }, 15000)"),
    "inbox poll 15s");
  assert.ok(chat.includes("8000 * 2 ** outboxFailRef.current"),
    "outbox failure backoff");
  const reels = read("src/screens/ReelsScreen.js");
  assert.ok(reels.includes("}, 1500);"), "reel view dwell gate");
  const notif = read("src/notifications.js");
  assert.ok(notif.includes("hp_expo_push_registered_at"),
    "push register weekly skip");
  const country = read("src/CountryContext.js");
  assert.ok(country.includes("hp_geo_detect_cache"), "geo detect cache");
  const suggest = read("src/searchSuggest.js");
  assert.ok(suggest.includes("fetchSearchPanel")
    && suggest.includes("HISTORY_TTL_MS = 60 * 1000"),
    "search panel cache present (logic covered by web jest)");
  const analytics = read("src/analytics.js");
  assert.ok(analytics.includes("ANALYTICS_FLUSH_MS = 30000"),
    "analytics flush 30s");

  console.log("quota post-757 mobile contracts ok");
})().catch((e) => { console.error(e); process.exit(1); });
