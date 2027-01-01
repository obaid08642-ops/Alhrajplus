// Run: node test_publish_flow.mjs   (from this directory)
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, "..", "..", rel), "utf8");

// --- 1. Mobile variant resolution (extracted verbatim from patched file) ---
const tax = read("mobile/src/components/TaxonomyFieldsMobile.js");
const m = tax.match(/export function resolveFieldVariant[\s\S]*?\n}\n/);
assert(m, "resolveFieldVariant exported");
// resolveFieldVariant depends on module-scope hardening helpers
// (recOf/arrOf/idOf/fieldsOf); supply equivalents or eval throws.
const helpers = `
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, cap) : "");
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\\s/\\\\?#]/.test(s) ? s : ""; };
const rowsOf = (v, key = "id") => arrOf(v).filter((r) => r && typeof r === "object" && !Array.isArray(r)).slice(0, 500);
const fieldsOf = (v) => rowsOf(v, "key").filter((f) => idOf(f.key)).slice(0, 300);
`;
const resolveFieldVariant = eval(`${helpers}(${m[0].replace("export function", "function")})`);

// Server-merged fixture: phones brand (catalog+required for phones,
// optional text for accessories), cars model (catalog vs text vs optional).
const brand = { key: "brand", field_type: "catalog", required: true,
  subcategories: ["smartphones", "phone_accessories"],
  variants: [
    { key: "brand", field_type: "catalog", required: true, subcategories: ["smartphones"] },
    { key: "brand", field_type: "text", required: false, subcategories: ["phone_accessories"] },
  ] };
assert.equal(resolveFieldVariant(brand, "phone_accessories").required, false);
assert.equal(resolveFieldVariant(brand, "phone_accessories").field_type, "text");
assert.equal(resolveFieldVariant(brand, "smartphones").required, true);
assert.equal(resolveFieldVariant(brand, "").required, true); // merged fallback
assert.equal(resolveFieldVariant({ key: "x" }, "any").key, "x");
// Render + both missing-required paths resolve variants.
assert.equal((tax.match(/resolveFieldVariant\(/g) || []).length >= 5, true);

// --- 2. Guest gate resume ---
const post = read("mobile/src/screens/PostScreen.js");
assert(post.includes('goNav(navigation, "Login", { returnTo: "Post"'));
const authM = read("mobile/src/screens/AuthScreens.js");
// S10 generalised the single "Post" check into an allow-list of
// screens; assert the list exists, contains Post, and gates resume.
assert(authM.includes("RETURN_TO_SCREENS = [\"Post\""), "allow-listed resume only");
assert(authM.includes("RETURN_TO_SCREENS.includes(returnToName)"), "resume gated by allow-list");
assert(!authM.includes('route?.params?.returnTo === "http'), "no external resume");
const postW = read("frontend/src/pages/PostListing.js");
// Integration 2026-12-23: bcc058b already carries the returnTo guest
// gate (sanitizeReturnTo + pending action), superseding publish's
// ?next=/safeNext. The publish intent kept: ?edit=/?video=1 search is
// preserved inside returnTo. Post-741: `here` is the actual pathname
// (keeps the country prefix, e.g. /eg/post) with "/post" fallback —
// strictly stronger than the hardcoded `/post${search}`.
assert(postW.includes("safeStr(window.location.pathname, 200) : \"/post\""));
// Browserfix-login 2027-01-01: one loginUrlFor builder (sanitized,
// country-prefixed) + replace, so Back never loops into the gate.
assert(postW.includes("nav(loginUrlFor(`${here}${search}`), { replace: true })"));
const authW = read("frontend/src/pages/Auth.js");
assert(authW.includes("sanitizeReturnTo(searchParams.get(\"returnTo\"))"));
assert(authW.includes("nav(postAuthDestination(returnTo, result), { replace: true })"));
assert(authW.includes("nav(postAuthDestination(returnTo, signedIn), { replace: true })"));
assert(!authW.includes("nav(postAuthDestination(returnTo, result));"), "no back-loop nav");
assert(!authW.includes("safeNext"), "no duplicate next mechanism");

// --- 3. Story subcategory exemption + duplicate quick chips removed ---
// Mobile is one screen now (no continue gate): the exemption lives in
// collectErrors, which must not demand a subcategory for story format.
assert(post.includes("&& !form.subcategory && !isStory"));
assert(!post.includes("post-stage1-continue"), "no continue gate");
assert(postW.includes("&& !form.subcategory && cf.is_story !== true"), "web story subcategory exemption in collectErrors");
for (const s of [post, postW]) {
  assert(!s.includes("quick-jobs") && !s.includes("quick-services"),
    "jobs/services already in category grid; duplicate chips removed");
  assert(s.includes("entry-story") || s.includes("post-entry-story"));
}

// --- 4. Length caps parity (draft sanitize truncates 120/4000) ---
assert(post.includes("maxLength={120}") && post.includes("maxLength={4000}"));
assert(postW.includes('data-testid="post-description" maxLength={4000}'));
assert(postW.includes("form.description.length > 4000"));
assert(postW.includes("form.title.length > 120"));

// --- 5. Web country-switch isolation (no cross-market draft clobber) ---
assert(postW.includes("hp_post_draft:${user.id}:${activeCountryCode}:create"));
assert(postW.includes("isMeaningfulDraft(local.form)"));

console.log("ALL PUBLISH-FLOW TESTS PASSED");
