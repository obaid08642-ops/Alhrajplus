// Contract tests: Telegram one-tap sign-in UI (web + mobile parity)
// against the backend contract merged in #648
// (POST /api/auth/telegram/start -> {nonce, poll_token, bot_url,
//  expires_in_seconds}, POST /api/auth/telegram/status
//  {nonce, poll_token, platform} -> pending | session). The poll
// token is the split-secret claim binding: without it the server
// answers 400 invalid_nonce to every mobile poll (no cookie jar).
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
assert.ok(social.includes("data?.poll_token"), "mobile reads poll_token from start");
assert.ok(social.includes("poll_token: pollToken"), "mobile presents poll_token on status poll");
assert.ok(social.includes("saveBanAppealToken(appealToken)"), "mobile telegram ban appeal token kept");
assert.ok(social.includes("saveToken(access, refresh)"), "mobile saves session token");
assert.ok(social.includes("mfa_required"), "mobile MFA challenge passthrough");

// Mobile UI: fail-closed button, shown only when telegram_otp === true.
const screens = read("mobile/src/screens/AuthScreens.js");
assert.ok(screens.includes("signInWithTelegram"), "mobile button wired");
assert.ok(screens.includes("normalizeProviders(data)"), "mobile providers via single capability mapping");
assert.ok(screens.includes('mfaScreen="Login"'), "mobile register telegram MFA lands on Login form");
assert.ok(screens.includes('navigateOf(navigation, "BanAppeal")'), "mobile telegram ban appeal navigates");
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
assert.ok(auth.includes('data-testid="telegram-bot-link"'), "web bot-link fallback when popup blocked");
assert.ok(ctx.includes("poll_token: pollToken"), "web presents poll_token on status poll");

// Country-prefixed publish route parity: SPA route + edge classifier.
const app = read("frontend/src/App.js");
assert.ok(app.includes("path={`/${cc}/post`}"), "web /{cc}/post route");
const mw = read("frontend/functions/_middleware.js");
assert.ok(mw.includes('Object.hasOwn(NOINDEX_TITLES, `/${section}`)'),
  "edge /{cc}/post classification (post-746 generalized)");
assert.ok(mw.includes("profileExists"), "edge seller/company existence check");

// Static assets bypass the Pages Function so the CDN can cache-HIT them.
const routes = JSON.parse(read("frontend/public/_routes.json"));
assert.ok(routes.exclude.includes("/static/*"), "static assets excluded from function");
assert.ok(routes.include.includes("/*"), "everything else still hits function");

console.log("telegram one-tap + country-post + static-cache contracts OK");
