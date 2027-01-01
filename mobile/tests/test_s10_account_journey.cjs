// S10 mobile account journey contract (U-119/U-120): provider
// capabilities fail closed, three-way session, multi-country
// registration payload, Arabic error mapping, guest return-to-action,
// browse-vs-account country split, resend-verification body, and
// account-settings surface. Pure modules are executed; screens are
// checked for the wiring that carries the behaviour.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (a, b, msg) => { checks += 1; assert.deepStrictEqual(a, b, msg); };

function loadPure(rel, names) {
  const src = read(rel)
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  const mod = { exports: {} };
  new Function("module", "exports", "require",
    `${src}\nmodule.exports = { ${names.join(", ")} };`)(
    mod, mod.exports, require);
  return mod.exports;
}

const aj = loadPure("src/accountJourney.js", [
  "normalizeProviders", "anySignInMethod", "classifySession",
  "arabicErrorKey", "buildRegisterPayload", "resendOutcome", "maskEmail",
  "normalizeDeletionStatus", "normalizeCountryCode",
]);
const gg = loadPure("src/guestGate.js", [
  "guestGate", "createPendingAction", "pendingActionRoute", "parsePendingAction",
]);

// --- Provider capabilities: unconfigured = no dead button/form ---
eq(aj.normalizeProviders({}), {
  google: false, apple: false, appleNative: false, x: false, snapchat: false,
  telegram: false, emailOtp: false, password: false,
  passwordLogin: false, passwordRegister: false, passwordReset: false,
  stagingTestLogin: false,
}, "empty providers all closed");
eq(aj.normalizeProviders({ password_optional: true }).password, false,
  "password_optional never resurrects dead password form");
eq(aj.normalizeProviders({ password: true, email_otp: true, telegram_otp: true }),
  { google: false, apple: false, appleNative: false, x: false, snapchat: false, telegram: true, emailOtp: true, password: true, passwordLogin: true, passwordRegister: true, passwordReset: false, stagingTestLogin: false },
  "explicit capabilities open");
eq(aj.normalizeProviders({ password_auth: true }).passwordLogin, true,
  "password_auth opens login");
eq(aj.normalizeProviders({ password_login: false, password_auth: true })
  .passwordLogin, false, "present false wins over alias");
eq(aj.normalizeProviders({ password_login: true, password_register: false })
  .passwordRegister, false, "register can close independently");
eq(aj.normalizeProviders({ password_auth: true, password_reset: true })
  .passwordReset, true, "password_reset opens forgot");
eq(aj.normalizeProviders({ google: "yes", apple: 1 }).google, false,
  "truthy non-boolean stays closed");
ok(!aj.anySignInMethod(aj.normalizeProviders({})), "no method detected");
ok(aj.anySignInMethod(aj.normalizeProviders({ email_otp: true })), "email otp is a method");

// --- Three-way session: offline is unverified, never false guest ---
eq(aj.classifySession({ hasStoredCredential: false, status: null }), "guest");
eq(aj.classifySession({ hasStoredCredential: true, status: 200 }), "authenticated");
eq(aj.classifySession({ hasStoredCredential: true, status: 401 }), "guest");
eq(aj.classifySession({ hasStoredCredential: true, status: 403 }), "guest");
eq(aj.classifySession({ hasStoredCredential: true, status: null }), "unverified", "offline not guest");
eq(aj.classifySession({ hasStoredCredential: true, status: 503 }), "unverified", "5xx not guest");
eq(aj.classifySession({ hasStoredCredential: true, status: 429 }), "unverified");

// --- Arabic errors: codes translated, English detail never raw ---
ok(/[\u0600-\u06FF]/.test(aj.arabicErrorKey({ code: "invalid_credentials" })), "code -> Arabic");
ok(/[\u0600-\u06FF]/.test(aj.arabicErrorKey({ detail: "password_auth_not_enabled" })), "snake detail -> Arabic");
eq(aj.arabicErrorKey({ detail: "رسالة عربية من الخادم" }), "رسالة عربية من الخادم", "Arabic detail passes");
ok(!aj.arabicErrorKey({ detail: "Some English failure" }).includes("English"), "English detail hidden");
ok(/[\u0600-\u06FF]/.test(aj.arabicErrorKey({ kind: "network_unavailable" })), "kind -> Arabic");

// --- Registration: EG/AE/SA keep country/city/referral/language ---
for (const cc of ["EG", "AE", "SA"]) {
  const payload = aj.buildRegisterPayload({
    name: "أحمد", email: "A@Example.com", password: "secret123",
    phone: "1012345678", country_code: cc, city: "القاهرة",
    language: "en", referral_code: "REF_123",
  });
  eq(payload.country_code, cc, `${cc} country kept`);
  eq(payload.city, "القاهرة", "city kept");
  eq(payload.referral_code, "REF_123", "referral kept");
  eq(payload.language, "en", "language kept");
  eq(payload.locale, "en", "locale kept");
}
eq(aj.buildRegisterPayload({ country_code: "FR" }).country_code, "SA",
  "unsupported country never sent as-is");
ok(!("phone" in aj.buildRegisterPayload({ phone: "" })), "optional phone omitted when empty");
ok(!("referral_code" in aj.buildRegisterPayload({ referral_code: "bad code!" })),
  "malformed referral omitted");

// --- Resend outcome + masked destination ---
eq(aj.resendOutcome({ success: true, message: "if_account_exists_email_sent" }), "sent");
eq(aj.resendOutcome({ already_verified: true }), "already_verified");
eq(aj.resendOutcome({ sent: false }), "not_sent");
eq(aj.maskEmail("ahmed@example.com"), "ah•••@example.com");
eq(aj.normalizeDeletionStatus(null).canCancel, false, "no cancel promise without contract");
eq(aj.normalizeDeletionStatus({ requested: true, can_cancel: true }).canCancel, true);

// --- Guest gate: browse free, account only for gated actions ---
for (const free of ["browse", "search", "view_listing", "view_profile", "view_category"]) {
  ok(gg.guestGate(free, null).allowed, `${free} free for guest`);
}
for (const gated of ["publish", "contact", "message", "comment", "reveal_number"]) {
  const gate = gg.guestGate(gated, null, { listingId: "L1", sellerId: "S1" });
  ok(!gate.allowed && gate.requiresAuth, `${gated} requires account`);
  ok(gg.guestGate(gated, { id: "u1" }).allowed, `${gated} allowed signed in`);
}
// Return to the same action/screen after sign-in.
const user = { id: "u1" };
eq(gg.pendingActionRoute(
  gg.createPendingAction("contact", { listingId: "L1", sellerId: "S1" }), user),
  { name: "Chat", params: { to: "S1", seller_id: "S1", listing_id: "L1" } },
  "contact resumes in seller chat");
eq(gg.pendingActionRoute(
  gg.createPendingAction("comment", { listingId: "L1" }), user),
  { name: "ListingDetail", params: { id: "L1", resume: "comment" } },
  "comment resumes on listing with resume=comment");
eq(gg.pendingActionRoute(
  gg.createPendingAction("reveal_number", { listingId: "L1" }), user),
  { name: "ListingDetail", params: { id: "L1", resume: "reveal_number" } },
  "reveal resumes showing number");
eq(gg.pendingActionRoute(gg.createPendingAction("publish", {}), user),
  { name: "Post", params: {} }, "publish resumes on post screen");
eq(gg.pendingActionRoute(gg.createPendingAction("comment", { listingId: "L1" }), null),
  null, "pending never resumes for guest");

// --- Screen wiring ---
const auth = read("src/screens/AuthScreens.js");
// Capabilities come from the single normalizeProviders mapping
// (fail-closed, password aliases); hand-rolling dropped
// passwordLogin/passwordRegister and hid the password form.
ok(auth.includes("setProviders(normalizeProviders(data))"), "providers via normalizeProviders");
ok(auth.includes("providers.passwordLogin === true"), "password login capability read");
ok(auth.includes("providers.passwordRegister === true"), "password register capability read");
ok(auth.includes("passwordAvailable && !otpMode"), "password form gated");
ok(auth.includes("emailOtpAvailable && otpMode"), "otp form gated");
ok(auth.includes("register-country-picker"), "multi-country register picker");
ok(auth.includes("register-city-input"), "register city field");
ok(auth.includes("buildRegisterPayload"), "register payload builder used");
ok(auth.includes("resendOtp") && auth.includes("otpCooldown"), "otp resend with countdown");
ok(!auth.includes("if (referral_code) {\n        // Signed-in open"),
  "undefined referral_code crash removed");

const ctx = read("src/AuthContext.js");
ok(ctx.includes('"unverified"'), "tri-state session in context");
ok(ctx.includes("hp_cached_user"), "cached profile for offline");
ok(ctx.includes("disableBiometric()"), "logout wipes biometric");

const country = read("src/CountryContext.js");
const setCountryBody = country.slice(country.indexOf("const setCountry"),
  country.indexOf("const moveAccountCountry"));
ok(!setCountryBody.includes('api.put("/users/me"'),
  "browse country switch never writes account");
ok(country.includes("moveAccountCountry"), "explicit account move exists");

const verify = read("src/screens/PasswordReset.js");
ok(verify.includes('api.post("/auth/resend-verification", { email: target })'),
  "verify screen resend sends email");
ok(verify.includes("verify-email-resend-btn"), "expired link has resend exit");

const profile = read("src/screens/ProfileScreen.js");
ok(profile.includes('"/auth/resend-verification", { email: accountEmail }'),
  "profile resend sends email (was 400 always)");

const settings = read("src/screens/AccountSettingsScreen.js");
for (const id of ["account-name-save", "account-photo-change", "account-email-confirm",
  "account-mfa", "account-biometric-toggle", "account-export", "account-delete",
  "account-browse-country-", "account-country-"]) {
  ok(settings.includes(id), `account settings has ${id}`);
}
ok(settings.includes("/auth/me/identities"), "identities listed");
ok(settings.includes("/auth/me/unlink-identity"), "identity unlink wired");
ok(settings.includes("last") || settings.includes("length <= 1"),
  "last login method protected in UI");
ok(settings.includes("/auth/me/link-contact"), "email change OTP-proven");
ok(!settings.includes("confirm_email"), "deletion sends no confirm_email");
ok(settings.includes("body.current_password = deletePassword"),
  "deletion sends password re-auth proof");
ok(settings.includes("body.mfa_code = deleteMfaCode.trim()"),
  "deletion sends MFA re-auth proof");
ok(settings.includes("body.code = deleteCode.trim()"),
  "deletion sends OTP/email code re-auth proof");
ok(settings.includes("confirmation_required"),
  "social-only emailed confirmation handled");
ok(settings.includes("/auth/me/cancel-deletion"), "single cancel path");
ok(settings.includes("/auth/me/deletion-status"), "deletion status wired");

const app = read("App.js");
ok(app.includes("AccountSettings"), "account settings route registered");
ok(app.includes("session-unverified-banner"), "unverified banner mounted");

const listing = read("src/screens/ListingDetailScreen.js");
ok(listing.includes("resumeDoneRef"), "listing resume consumer");
ok(listing.includes('resume: action'), "gate carries resume action");

console.log(`PASS s10 account journey: ${checks} checks`);
