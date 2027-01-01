// Journeys slice 2027-01-01 (mobile parity): banned password login
// navigates to BanAppeal like OTP/social already did; the referral
// field stays clearable (seeded in form state, no ?ref= fallback).
// Run from repo root: node mobile/tests/test_journeys_auth_post_20270101.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = process.env.REPO_ROOT || process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const auth = read("mobile/src/screens/AuthScreens.js");

const appealNavs = auth.match(/navigation\.navigate\("BanAppeal"\)/g) || [];
assert.ok(appealNavs.length >= 2,
  `password + OTP login both reach BanAppeal (${appealNavs.length})`);
assert.ok(auth.includes("referral_code: initialRef"),
  "referral seeded in form state");
assert.ok(!auth.includes("referral_code || initialRef"),
  "referral must stay clearable");
console.log("journeys auth/post mobile parity: ok");
