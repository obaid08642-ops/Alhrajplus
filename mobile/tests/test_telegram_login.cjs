// Node checks for the mobile Telegram one-tap client (no RN runtime).
// Same logic as frontend/src/lib/telegramLogin.js (web parity).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "..", "src/telegramLogin.js"), "utf8")
  .replace(/export const /g, "const ")
  .replace(/export async function /g, "async function ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  src + "\nmodule.exports = { cleanTelegramStart, classifyTelegramStatus,"
  + " isTelegramEnabled, runTelegramOneTap, telegramPollDelayMs };")(
  mod, mod.exports, require);
const { cleanTelegramStart, classifyTelegramStatus, isTelegramEnabled,
  runTelegramOneTap, telegramPollDelayMs } = mod.exports;

const NONCE = "AbC_123-xyzABC_123-xyzABC_123-xyzAB";
const START = {
  ok: true, nonce: NONCE,
  bot_url: `https://t.me/ShaaryOtpBot?start=${NONCE}`,
  telegram_bot_username: "ShaaryOtpBot", expires_in_seconds: 300,
};

assert.strictEqual(isTelegramEnabled({ telegram_otp: true }), true);
assert.strictEqual(isTelegramEnabled({ telegram_otp: "true" }), false);
assert.strictEqual(isTelegramEnabled(null), false);
assert.deepStrictEqual(cleanTelegramStart(START), {
  nonce: NONCE, botUrl: START.bot_url, botUsername: "ShaaryOtpBot", expiresIn: 300,
});
assert.strictEqual(cleanTelegramStart({
  ...START, bot_url: `https://t.me.evil.example/ShaaryOtpBot?start=${NONCE}`,
}), null);
assert.strictEqual(classifyTelegramStatus({ ok: true, status: "pending" }), "pending");
assert.strictEqual(classifyTelegramStatus({ user: { id: "u1" } }), "done");
assert.strictEqual(classifyTelegramStatus({ mfa_required: true }), "mfa");
assert.strictEqual(classifyTelegramStatus({}), "invalid");
assert.strictEqual(telegramPollDelayMs(0), 2000);
assert.strictEqual(telegramPollDelayMs(99), 5000);
assert.strictEqual(telegramPollDelayMs(99, false), 10000);

(async () => {
  const opened = [];
  let polls = 0;
  const post = async (p, body) => {
    if (p === "/auth/telegram/start") {
      assert.deepStrictEqual(body, { country: "SA" });
      return START;
    }
    assert.deepStrictEqual(body, { nonce: NONCE, platform: "android" });
    polls += 1;
    return polls < 2 ? { ok: true, status: "pending" } : { user: { id: "u1" } };
  };
  const out = await runTelegramOneTap({
    post, country: "SA", platform: "android", sleep: async () => {},
    openUrl: (u) => { opened.push(u); },
  });
  assert.strictEqual(out.user.id, "u1");
  assert.deepStrictEqual(opened, [START.bot_url]);

  const expired = async (p) => {
    if (p.endsWith("/start")) return START;
    const e = new Error("gone"); e.response = { status: 410 }; throw e;
  };
  await assert.rejects(
    runTelegramOneTap({ post: expired, sleep: async () => {} }),
    (e) => e.code === "expired");
  console.log("telegram login mobile: all checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
