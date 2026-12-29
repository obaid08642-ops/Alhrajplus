import translations from "../auto_translations.json";
import en from "../i18n/auto_en.json";
import fr from "../i18n/auto_fr.json";
import hi from "../i18n/auto_hi.json";
import ur from "../i18n/auto_ur.json";
import bn from "../i18n/auto_bn.json";

// Opt-in email notification channel (2026-12-29 lane B): the two new
// panel strings must exist in every locale dictionary (web table +
// flat per-language files), never falling back to Arabic silently.
const KEYS = [
  "إشعارات البريد الإلكتروني", // i18n-data: Arabic source key looked up in locale dictionaries
  "تصل إلى بريدك الموثّق فقط، للعروض وحالة إعلاناتك والبحث المحفوظ.", // i18n-data: Arabic source key looked up in locale dictionaries
];

describe("email notification i18n", () => {
  test("keys present in all 5 translated locales", () => {
    for (const key of KEYS) {
      for (const locale of ["en", "ur", "hi", "bn", "fr"]) {
        expect(translations[key]?.[locale]).toBeTruthy();
        expect(translations[key][locale]).not.toBe(key);
      }
    }
  });

  test("flat per-language dictionaries carry the same keys", () => {
    for (const dict of [en, fr, hi, ur, bn]) {
      for (const key of KEYS) expect(dict[key]).toBeTruthy();
    }
  });
});
