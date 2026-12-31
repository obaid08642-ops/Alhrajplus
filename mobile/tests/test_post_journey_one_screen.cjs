// 8-step posting journey contract (owner directive 2027-01-01,
// supersedes one-screen): photos, category, brand/model/year,
// condition/specs, price, location, description/defects,
// review/publish. Media asked once, fields partitioned with no
// duplication, back/continue, draft autosave + wizard restore.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const post = fs.readFileSync(
  path.join(__dirname, "..", "src", "screens", "PostScreen.js"), "utf8");
const count = (needle) => post.split(needle).length - 1;

for (const present of [
  "post-progress", "post-next-btn", "post-back-btn",
  "POST_STEP_KEYS", "wizardStep",
]) assert(count(present) > 0, `${present} must exist`);
assert(post.includes('stepPart={wizardStep === 2 ? "identity"'),
  "taxonomy partitioned by step");
assert(post.includes("wizardStep === 7 && <Pressable onPress={submit}"),
  "publish only on review step");

// Category block and details block render in the same scroll view,
// details revealed inline once a category (or media/edit) exists.
assert(post.includes("<Step1"), "category block renders");
assert(post.includes("wizardStep >= 2 ? <Step2"), "details steps render");
assert(post.includes("post-pick-category-hint"), "pick-category hint");
assert.strictEqual(count("<ScrollView ref={scrollRef}"), 1,
  "exactly one journey scroll view");

// Media is asked exactly once (the rich strip: cover/reorder/remove).
for (const id of ["post-stage1-camera", "post-stage1-gallery",
  "post-pick-video-btn", "post-ai-entry", "post-ai-video-entry"]) {
  assert.strictEqual(count(`testID="${id}"`), 1, `${id} exactly once`);
}
// Cover/reorder strip moved to the shared SortableImages component
// (drag reorder, 2026-12-31); same testIDs via the post-image prefix.
const sortable = fs.readFileSync(
  path.join(__dirname, "..", "src", "components", "ui", "SortableImages.js"), "utf8");
assert(post.includes("<SortableImages"), "sortable strip mounted once in journey");
assert(sortable.includes("-cover-"), "cover picker kept");
assert(sortable.includes("-left-"), "reorder kept");
assert(sortable.includes('"post-image"'), "post-image testID prefix kept");

// Every required surface survives: category, subcategory, intent,
// taxonomy, title, description, price, location, contact, disclosure.
for (const id of ["post-category-search", "post-intent-panel",
  "post-title-input", "post-description-input", "post-price-input",
  "post-location-summary", "post-contact-summary",
  "post-publish-btn", "post-preview-btn"]) {
  assert(post.includes(`testID="${id}"`) || post.includes(`testID={\`${id}`),
    `${id} kept`);
}
assert(post.includes("<TaxonomyFieldsMobile"), "taxonomy fields kept");
assert(post.includes("errors.subcategory"), "subcategory error kept");
assert(post.includes("collectErrors"), "validation kept");

// Required disclosure is NOT inside the folded optional block:
// it renders before the optional toggle in source order.
const disclosureAt = post.indexOf("<DisclosureFieldMobile");
const optionalToggleAt = post.indexOf('testID="post-readiness-more-toggle"');
const optionalBodyAt = post.indexOf("{readinessMoreOpen && <>");
assert(disclosureAt > 0 && disclosureAt < optionalToggleAt,
  "disclosure visible before optional fold");
assert(optionalBodyAt > optionalToggleAt, "optional body after toggle");

// Optional extras stay folded: 3D model, quality, identifier, risk.
for (const marker of ["post-pick-model-3d-btn", "<QualityScorePanelMobile",
  "<IdentifierFieldMobile", "<RiskPreviewMobile"]) {
  assert(post.indexOf(marker) > optionalBodyAt, `${marker} folded optional`);
}
// Price extras have their own single fold, outside the optional block.
const priceMoreAt = post.indexOf('testID="post-price-more-toggle"');
assert(priceMoreAt > 0 && priceMoreAt < optionalToggleAt,
  "price extras one fold, not nested");

// Location/contact panels auto-open when their required error fires.
assert(post.includes("if (errors.location) setLocationOpen(true)"));
assert(post.includes("if (errors.contact) setContactOpen(true)"));

// Readiness items jump to their wizard step.
assert(post.includes("post-readiness-item-"), "readiness scroll targets");

// Draft storage step is derived, never UI state.
assert(post.includes("const step = form.category || editId ? 2 : 1;"));

console.log("PASS post journey 8-step contract");
