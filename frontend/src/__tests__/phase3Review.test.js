// Phase 3 review closures: quick replies + draft + counter (U-121/U-026),
// story viewer with view recording (U-122), honest services label
// (U-122), personalization opt-out (U-109).
import fs from "fs";
import path from "path";
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", "..", "..", rel), "utf8");
const chat = read("frontend/src/pages/ChatPage.js");
const mChat = read("mobile/src/screens/ChatScreen.js");
const home = read("frontend/src/components/discovery/HomeDiscovery.js");
const mHome = read("mobile/src/components/HomeDiscovery.js");
const detail = read("frontend/src/pages/ListingDetail.js");
const mDetail = read("mobile/src/screens/ListingDetailScreen.js");

describe("phase3 review chat", () => {
  test("quick replies insert editable text, never auto-send (web+mobile)", () => {
    for (const src of [chat, mChat]) {
      expect(src).toContain("chat-quick-replies");
      expect(src).toContain("هل ما زال هذا الإعلان متاحًا؟");
    }
    expect(chat).toContain("setInput(q); persistDraft(q)");
    expect(mChat).toContain("setInput(q); persistDraft(q)");
  });
  test("per-conversation draft persists and restores (web+mobile)", () => {
    expect(chat).toContain("hp_chat_draft_");
    expect(chat).toContain("localStorage.setItem(draftKey");
    expect(mChat).toContain("hp_chat_draft_");
    expect(mChat).toContain("AsyncStorage.setItem(draftKey");
  });
  test("near-limit char counter (web+mobile)", () => {
    expect(chat).toContain("chat-char-counter");
    expect(mChat).toContain("chat-char-counter");
  });
  test("mobile camera capture with settings exit on denial", () => {
    expect(mChat).toContain("launchCameraAsync");
    expect(mChat).toContain("chat-camera-btn");
    expect(mChat).toContain("Linking.openSettings()");
  });
});
describe("phase3 review stories/services/personalization", () => {
  test("story viewer records view, no media-less card (web+mobile)", () => {
    for (const src of [home, mHome]) {
      expect(src).toContain("story-viewer");
      expect(src).toContain("/listings/stories/");
      expect(src).toContain("/view");
    }
    expect(home).toContain("if (!image) continue");
    expect(mHome).toContain("discoveryCoverUriOf(item))");
  });
  test("services button is honest contact, not a fake request flow", () => {
    expect(detail).not.toContain("اطلب الخدمة");
    expect(mDetail).not.toContain("اطلب الخدمة");
  });
  test("personalization opt-out toggle (web+mobile)", () => {
    for (const src of [home, mHome]) {
      expect(src).toContain("recommended-personalize-toggle");
      expect(src).toContain("hp_personalize");
      expect(src).toContain('personalize: "0"');
    }
  });
});
