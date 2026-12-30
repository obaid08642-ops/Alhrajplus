// S27 seed guard: production hosts refused, seed flow idempotent
// against a mocked staging API (no network, no real credentials).
// Run: node mobile/tests/test_seed_e2e_guard.mjs
import assert from "node:assert";
import { assertStagingUrl, seed, SEED_MSG_TEXT } from "../scripts/seed-e2e-staging.mjs";

for (const bad of [
  "https://api.shaary.net/api", "https://shaary.net/api",
  "https://alhrajplus.onrender.com/api", "http://staging.example.com/api",
  "", "not a url",
]) {
  assert.throws(() => assertStagingUrl(bad), undefined, `must refuse ${bad}`);
}
assert.strictEqual(assertStagingUrl("https://staging.example.com/api/"),
  "https://staging.example.com/api");
assert.strictEqual(assertStagingUrl("http://localhost:8787/api"),
  "http://localhost:8787/api");

function mockApi({ existing = false, seeded = false } = {}) {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push(`${opts.method} ${url}`);
    const body = opts.body ? JSON.parse(opts.body) : {};
    const json = (status, data) => ({ status, json: async () => data });
    if (url.endsWith("/auth/register")) {
      return existing ? json(409, { error: "email_already_registered" })
        : json(201, { access_token: `tok-${body.email}-123456` });
    }
    if (url.endsWith("/auth/login")) return json(200, { access_token: `tok-${body.email}-123456` });
    if (url.endsWith("/auth/me")) {
      const peer = (opts.headers.authorization || "").includes("e2e-peer");
      return json(200, { id: peer ? "peer-1" : "buyer-1" });
    }
    if (url.endsWith("/chat/conversations") && opts.method === "POST") {
      assert.strictEqual(body.receiver_id, "buyer-1");
      return json(200, { conversation_id: "cv_1" });
    }
    if (url.includes("/chat/conversations?")) {
      return json(200, { conversations: seeded ? [{ last_body: SEED_MSG_TEXT }] : [] });
    }
    if (url.endsWith("/chat/send")) {
      assert.strictEqual(body.text, SEED_MSG_TEXT);
      return json(200, { id: "m1" });
    }
    return json(404, { error: "not_found" });
  };
  return { fetchFn, calls };
}

const fresh = mockApi();
const out = await seed(fresh.fetchFn, "https://staging.example.com/api", "disposable-pass-1");
assert.strictEqual(out.E2E_SELLER_ID, "peer-1");
assert.strictEqual(out.seeded_message, "sent");

const again = mockApi({ existing: true, seeded: true });
const out2 = await seed(again.fetchFn, "https://staging.example.com/api", "disposable-pass-1");
assert.strictEqual(out2.seeded_message, "already-present");
assert.ok(!again.calls.some((c) => c.includes("/chat/send")), "no duplicate seed message");

await assert.rejects(() => seed(mockApi().fetchFn, "https://staging.example.com/api", "short"),
  /E2E_SEED_PASSWORD/);
console.log("ALL PASS seed e2e guard (prod refused, idempotent seed)");
