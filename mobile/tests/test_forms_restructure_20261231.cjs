// Forms restructure contract (2026-12-31): one working picker
// pattern everywhere, auto-advance after decisive choices, no red
// before touch/submit, one error per field, optional folded,
// >=44pt targets on form controls, competitor hierarchy in posting.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const primitives = read("src/components/ui/primitives.js");
const feedback = read("src/components/ui/feedback.js");
const taxonomy = read("src/components/TaxonomyFieldsMobile.js");
const filters = read("src/components/TaxonomyFiltersMobile.js");
const catalogCache = read("src/catalogCache.js");
const location = read("src/components/LocationPicker.js");
const post = read("src/screens/PostScreen.js");
const auth = read("src/screens/AuthScreens.js");
const phone = read("src/screens/PhoneVerificationScreen.js");
const country = read("src/components/CountrySwitcher.js");
const more = read("src/screens/MoreScreens.js");
const search = read("src/screens/SearchScreen.js");

// 1. One real picker: Select opens OptionSheet itself; backdrop is
// a sibling, never a touchable wrapping the list; search, check on
// selected, loading/empty/error+retry, disabled reason.
for (const marker of ["export function OptionSheet", "export function Select",
  "export function CollapsibleSection", "disabledReason", "autoOpen",
  "initialScrollIndex", "minHeight: 52", "useVisibleError"]) {
  assert(primitives.includes(marker), `primitives: ${marker}`);
}
assert(!primitives.includes("options open in a BottomSheet\n *  supplied by the caller"),
  "Select is no longer caller-supplied/dead");
for (const [name, src] of [["feedback", feedback], ["country", country],
  ["more", more], ["auth", auth]]) {
  assert(!/<(TouchableOpacity|Pressable)[^>]*onPress=\{[^}]*\}[^>]*style=\{[^}]*sheetBg/.test(src)
    && !src.includes('accessibilityLabel="close"'),
    `${name}: no wrapping backdrop / English close label`);
}
assert(feedback.includes('position: "absolute"'), "sheet backdrop is a sibling");

// 2. Taxonomy picker never degrades to free text or a dead box;
// failed catalogs are evicted (retryable), cascade auto-opens,
// date fields use the native picker, chips are >=44.
assert(!taxonomy.includes("function PickerCell"), "old PickerCell gone");
// One shared catalog cache for posting + filters (request budget
// 2027-01-01): both surfaces import it, failed catalogs evict there.
assert(taxonomy.includes('from "../catalogCache"'),
  "posting uses the shared catalog cache");
assert(filters.includes('from "../catalogCache"'),
  "filters use the shared catalog cache");
assert(catalogCache.includes("catalogCache.delete(cacheKey)"),
  "failed catalog not cached for the session");
assert(taxonomy.includes('openNext("model")'), "brand advances to model");
assert(taxonomy.includes('openNext("trim")'), "model advances to trim");
assert(taxonomy.includes('setAutoOpenKey("year")'), "model/trim advances to year");
assert(taxonomy.includes("DateTimePicker"), "native date picker");
assert(!taxonomy.includes('placeholder={type === "date" ? "YYYY-MM-DD"'),
  "no YYYY-MM-DD typing test");
assert(taxonomy.includes("اختر الماركة أولًا"), "disabled reason shown");
assert(/chip: \{[^}]*minHeight: 48/.test(taxonomy), "multi chips >=48");
assert(filters.includes("<Select"), "filters use the shared picker");
assert(primitives.includes('name="chevronDown"'), "picker has a chevron");
assert(filters.includes("onRetry={retryPickers}"), "filter picker retry state");

// 3. Posting hierarchy + advance: category first, chosen category
// folds to a summary, AI/drafts below, advance after each choice,
// one error per field (no sticky summary duplicate, no Step2 repeat),
// no live red while first typing, safety copy out of the sticky bar.
assert(post.includes('testID="post-category-chosen"'), "chosen category summary");
assert(post.includes('testID="post-category-edit"'), "change category affordance");
// Union order: photos+AI section renders first, category folds,
// drafts folded inside the category step (source order differs
// because MediaSection is defined after Step1).
assert(post.includes('testID="post-ai-entry"'), "AI entry present once with photos");
assert(post.indexOf('testID="post-category-search"')
  < post.indexOf('testID="post-draft-list"'), "drafts folded after category choice");
assert(post.includes("nextAfterCategory"), "category advance target computed");
assert(post.includes("advanceToSection"), "auto-advance scroll");
assert(!post.includes("setErr(Object.values(errors)[0])"),
  "no duplicate error summary in sticky bar");
assert.strictEqual(post.split("errors.subcategory &&").length - 1, 1,
  "subcategory error rendered once");
assert(post.includes("er.title ? { ...er, title:"), "title not red before submit");
assert(post.includes("er.price ? { ...er, price:"), "price not red before submit");
const stickyAt = post.indexOf('testID="post-publish-btn"');
assert(post.indexOf('testID="posting-safety-notice"') < stickyAt
  && post.indexOf("posting-safety-notice") > post.indexOf("<Step2"),
  "safety notice in form flow, not sticky bar");
assert(!post.includes("function SelectInput") && !post.includes("function PickerModal"),
  "dead duplicate pickers removed");

// 4. Location cascade advances level to level and reports completion.
assert(location.includes("setOpenLevel(nextLevel)"), "location auto-advance");
assert(location.includes("onComplete"), "location completion callback");
assert(location.includes('testID="location-picker-retry"'), "location retry");

// 5. OTP/focus: code fields focus on arrival and submit themselves;
// email -> password chains; forgot-password sits under the password.
assert(phone.includes("autoFocus") && phone.includes("phone-verification-resend"),
  "phone OTP focus + resend");
assert(auth.includes("otpRef") && auth.includes("passwordRef.current?.focus()"),
  "auth focus chain");
assert(auth.indexOf('testID="mobile-forgot-link"')
  < auth.indexOf('testID="mobile-otp-toggle"'),
  "forgot password near the password field");
assert(auth.indexOf('testID="register-password-input"')
  < auth.indexOf('testID="register-optional-toggle"'),
  "register basics before optional fold");

// 6. Country/language pickers use the shared sheet with search.
assert(country.includes("OptionSheet"), "country picker shared sheet");
assert(more.includes("OptionSheet"), "more pickers shared sheet");
assert(auth.includes("OptionSheet"), "auth language shared sheet");

// 7. Search filters: trust folded, category advances to subcategory.
assert(search.includes('testID="filter-trust-toggle"'), "trust filters folded");
assert(search.includes("subSectionY"), "category advances to subcategory");

console.log("PASS forms restructure contract");
