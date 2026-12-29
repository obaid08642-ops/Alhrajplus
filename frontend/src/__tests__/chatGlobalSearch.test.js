import { readFileSync } from "fs";
import { join } from "path";
import translations from "../auto_translations.json";

// Global chat search (2026-12-29): web entry must call the
// cross-conversation endpoint with cursor pagination, and every
// copy key it uses must already be translated in all locales
// (no new untranslated copy).
const src = readFileSync(
  join(__dirname, "..", "pages", "ChatPage.js"), "utf8");

describe("chat global search web wiring", () => {
  test("calls /chat/search with limit and cursor, renders results", () => {
    expect(src).toContain('api.get("/chat/search"');
    expect(src).toContain("before_at");
    expect(src).toContain("before_id");
    expect(src).toContain('data-testid="chat-global-search-input"');
    expect(src).toContain('data-testid="chat-global-search-results"');
    expect(src).toContain('data-testid="chat-global-search-more"');
  });

  test("all copy keys are translated in every locale", () => {
    const keys = [
      "بحث في المحادثة", // i18n-data: tr() key, translated in all locales
      "نتائج البحث", // i18n-data: tr() key, translated in all locales
      "لا نتائج — جرّب كلمة أخرى", // i18n-data: tr() key, translated in all locales
      "عرض المزيد", // i18n-data: tr() key, translated in all locales
      "إلغاء", // i18n-data: tr() key, translated in all locales
      "جاري التحميل...", // i18n-data: tr() key, translated in all locales
      "محادثة", // i18n-data: tr() key, translated in all locales
    ];
    for (const key of keys) {
      expect(src).toContain(`tr("${key}")`);
      for (const locale of ["en", "ur", "hi", "bn", "fr"]) {
        expect(translations[key]?.[locale]).toBeTruthy();
      }
    }
  });
});
