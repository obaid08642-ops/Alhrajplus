// Contract tests: Telegram one-tap sign-in UI (web + mobile parity)
// against the backend contract merged in #648
// (POST /api/auth/telegram/start -> {nonce, bot_url, expires_in_seconds},
//  POST /api/auth/telegram/status {nonce, platform} -> pending | session).
// Run from repo root: node mobile/tests/test_telegram_login.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// Mobile: helper exists, validates the bot URL host, polls, saves token.
const social = read("mobile/src/socialAuth.js");
assert.ok(social.includes("export async function signInWithTelegram"), "mobile helper exported");
assert.ok(social.includes('"/auth/telegram/start"'), "mobile start endpoint");
assert.ok(social.includes('"/auth/telegram/status"'), "mobile status endpoint");
assert.ok(social.includes('parsedBot.hostname !== "t.me"'), "mobile bot host allowlist");
assert.ok(social.includes("Linking.openURL(botUrl)"), "mobile opens bot deep link");
assert.ok(social.includes('statusData.status === "pending"'), "mobile polls while pending");
assert.ok(social.includes("saveToken(access, refresh)"), "mobile saves session token");
assert.ok(social.includes("mfa_required"), "mobile MFA challenge passthrough");

// Mobile UI: fail-closed button, shown only when telegram_otp === true.
const screens = read("mobile/src/screens/AuthScreens.js");
assert.ok(screens.includes("signInWithTelegram"), "mobile button wired");
assert.ok(screens.includes('field(data, "telegram_otp") === true'), "mobile fail-closed provider flag");
assert.ok(screens.includes('"mobile-telegram-btn"'), "mobile button testID");

// Web: AuthContext poll flow + button, same contract.
const ctx = read("frontend/src/contexts/AuthContext.js");
assert.ok(ctx.includes("loginWithTelegram"), "web context helper");
assert.ok(ctx.includes('"/auth/telegram/start"'), "web start endpoint");
assert.ok(ctx.includes('"/auth/telegram/status"'), "web status endpoint");
assert.ok(ctx.includes('parsedBot.hostname !== "t.me"'), "web bot host allowlist");
assert.ok(ctx.includes('platform: "web"'), "web platform tag");

const auth = read("frontend/src/pages/Auth.js");
assert.ok(auth.includes('data-testid="telegram-login-btn"'), "web button testID");
assert.ok(auth.includes("safeProviders.telegram"), "web fail-closed provider flag");
assert.ok(auth.includes("loginWithTelegram(startCountry"), "web button calls helper with country");

// Country-prefixed publish route parity: SPA route + edge classifier.
const app = read("frontend/src/App.js");
assert.ok(app.includes("path={`/${cc}/post`}"), "web /{cc}/post route");
const mw = read("frontend/functions/_middleware.js");
assert.ok(mw.includes('parts[1] === "post"'), "edge /{cc}/post classification");
assert.ok(mw.includes("profileExists"), "edge seller/company existence check");

// Static assets bypass the Pages Function so the CDN can cache-HIT them.
const routes = JSON.parse(read("frontend/public/_routes.json"));
assert.ok(routes.exclude.includes("/static/*"), "static assets excluded from function");
assert.ok(routes.include.includes("/*"), "everything else still hits function");

console.log("telegram one-tap + country-post + static-cache contracts OK");
