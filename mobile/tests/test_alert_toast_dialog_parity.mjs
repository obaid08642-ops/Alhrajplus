// Alert -> Toast/Dialog conversion + web-only route parity contract.
// Behavior: feedbackStore classification/queue semantics (confirmations
// must never degrade to a toast). Static: zero native Alert call sites
// left in mobile, host mounted once, and each formerly web-only route
// has a real mobile surface.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    classifyFeedback, showFeedback, getFeedbackState,
    pressDialogButton, dismissDialog, dismissToast,
    __resetFeedbackForTests,
} from "../src/feedbackStore.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// --- classification -------------------------------------------------
assert.equal(classifyFeedback("تم", "تم الحفظ").kind, "toast");
assert.equal(classifyFeedback("خطأ", "تعذر الحفظ").tone, "danger");
assert.equal(classifyFeedback("تم الحفظ").tone, "success");
assert.equal(
    classifyFeedback("حذف؟", "متابعة؟", [
        { text: "إلغاء", style: "cancel" },
        { text: "حذف", style: "destructive", onPress: () => {} },
    ]).kind, "dialog", "confirmation stays a dialog");
assert.equal(
    classifyFeedback("تم", "افتح", [{ text: "فتح", onPress: () => {} }]).kind,
    "dialog", "single action button is never lost to a toast");
assert.equal(
    classifyFeedback("تنبيه", "x".repeat(200)).kind, "dialog",
    "long text is a dialog");
assert.equal(
    classifyFeedback("خيارات", "", [
        { text: "أ", onPress: () => {} },
        { text: "ب", onPress: () => {} },
        { text: "إلغاء", style: "cancel" },
    ]).buttons.length, 3, "choice sheets keep every button");

// --- queue semantics --------------------------------------------------
__resetFeedbackForTests();
const calls = [];
showFeedback("حذف؟", "", [
    { text: "إلغاء", style: "cancel", onPress: () => calls.push("cancel") },
    { text: "حذف", style: "destructive", onPress: () => {
        calls.push("delete");
        showFeedback("تم الحذف");
    } },
], { onDismiss: () => calls.push("dismiss") });
assert.equal(getFeedbackState().dialogs.length, 1);
assert.equal(pressDialogButton(1), true);
assert.deepEqual(calls, ["delete"], "button press does not fire onDismiss");
assert.equal(getFeedbackState().dialogs.length, 0);
assert.equal(getFeedbackState().toasts.length, 1, "nested feedback queues");
dismissToast(getFeedbackState().toasts[0].id);
assert.equal(getFeedbackState().toasts.length, 0);

__resetFeedbackForTests();
let dismissed = 0;
showFeedback("اختر", "", [
    { text: "كاميرا", onPress: () => {} },
    { text: "إلغاء", style: "cancel", onPress: () => { dismissed += 10; } },
], { cancelable: true, onDismiss: () => { dismissed += 1; } });
assert.equal(dismissDialog(), true);
assert.equal(dismissed, 1, "backdrop runs onDismiss, not cancel onPress");

__resetFeedbackForTests();
let cancelled = 0;
showFeedback("تأكيد", "", [
    { text: "إلغاء", style: "cancel", onPress: () => { cancelled += 1; } },
    { text: "موافق", onPress: () => {} },
]);
assert.equal(dismissDialog(), true);
assert.equal(cancelled, 1, "backdrop without onDismiss acts as cancel");

__resetFeedbackForTests();
showFeedback("إلزامي", "", [{ text: "موافق", onPress: () => {} },
    { text: "إلغاء", style: "cancel" }], { cancelable: false });
assert.equal(dismissDialog(), false, "cancelable:false blocks dismissal");
assert.equal(getFeedbackState().dialogs.length, 1);
__resetFeedbackForTests();

// --- zero native Alert sites + host mounted ---------------------------
function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === "i18n") continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, out);
        else if (/\.js$/.test(e.name)) out.push(full);
    }
    return out;
}
const files = [path.join(root, "App.js"), ...walk(path.join(root, "src"))];
let feedbackSites = 0;
for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    assert.ok(!/\bAlert\.alert\s*\(/.test(src), `${rel}: native Alert.alert left`);
    assert.ok(!/safeGet\(Alert, "alert"\)|field\(Alert, "alert"\)/.test(src),
        `${rel}: indirect Alert helper left`);
    assert.ok(!/import \{[^}]*\bAlert\b[^}]*\} from "react-native"/.test(src),
        `${rel}: Alert still imported from react-native`);
    feedbackSites += (src.match(/showFeedback\(/g) || []).length;
}
assert.ok(feedbackSites >= 229,
    `expected >=229 converted sites, saw ${feedbackSites}`);
assert.ok(read("App.js").includes("<FeedbackHost />"), "host mounted in App");
const host = read("src/components/ui/feedback.js");
assert.ok(host.includes("export function FeedbackHost"), "host exported");
assert.ok(host.includes("feedback-dialog"), "dialog testID");
assert.ok(host.includes("feedback-toast"), "toast testID");

// --- web-only route parity surfaces ------------------------------------
const reaudit = read("src/screens/ReauditGapsScreen.js");
for (const needle of [
    'api.get(`/collections/${encodeURIComponent(collectionId)}`)',
    "/invite`, {})", "/leave`, {})", "/items/${encodeURIComponent(itemId)}",
    "/members/${encodeURIComponent(mid)}",
    'api.get("/seller/import-runs")', "/seller/import-runs/${encodeURIComponent(runId)}/report",
    'api.get("/seller/scheduled-renews")',
    "api.delete(`/seller/scheduled-renew/${encodeURIComponent(renewId)}`)",
    'testID="collection-detail"', 'testID="import-runs"',
    'testID="scheduled-renews"',
]) assert.ok(reaudit.includes(needle), `ReauditGaps missing ${needle}`);

assert.ok(read("src/components/HomeDiscovery.js")
    .includes('fetchData("/discovery/listings", 10)'), "discovery latest rail");
assert.ok(read("src/components/HomeDiscovery.js").includes('testID="home-latest"'));

const picker = read("src/components/LocationPicker.js");
assert.ok(picker.includes("`/locations/get/${encodeURIComponent(cleanId)}`"),
    "locations/get detail");
assert.ok(picker.includes('testID="location-detail"'));

const caps = read("src/components/MediaStorageCapsMobile.js");
assert.ok(caps.includes('api.get("/media/storage/status")'), "media storage caps");
assert.ok(read("src/screens/PostScreen.js").includes("<MediaStorageCapsMobile />"),
    "caps mounted in post flow");

const notif = read("src/screens/MoreScreens.js");
assert.ok(notif.includes('api.get("/push/preferences")'), "push prefs load");
assert.ok(notif.includes('api.put("/push/preferences"'), "push prefs save");
assert.ok(notif.includes("{ channels: { email: next } }"),
    "email toggle uses channels.email on push/preferences");
assert.ok(!notif.includes("/users/me/notifications/settings"),
    "old alias endpoint fully replaced");

const journey = read("src/screens/JourneyScreens.js");
assert.ok(journey.includes('api.get("/auth/session/verify")'), "session verify");
assert.ok(journey.includes('testID="session-verify"'));

console.log(`alert->toast/dialog + route parity ok (${feedbackSites} showFeedback sites)`);
