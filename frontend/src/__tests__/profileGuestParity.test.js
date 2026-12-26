import translations from "../auto_translations.json";

// Guest-profile parity (web = mobile ProfileScreen guest view): the
// Arabic source strings ProfilePage renders via tr() for a guest must
// have a translation in every supported locale, or non-Arabic guests
// fall back to Arabic. Values are copied from the mobile dictionaries.
describe("profile guest i18n parity", () => {
  test("guest welcome strings translated in every locale", () => {
    const keys = [
      "مرحباً بك في الحراج بلس",
      "سجّل دخولك لإدارة إعلاناتك ومحفظتك",
      "تسجيل الدخول",
      "حساب جديد",
    ];
    ["en", "ur", "hi", "bn", "fr"].forEach((locale) => {
      keys.forEach((key) => {
        expect(translations[key]?.[locale]).toBeTruthy();
      });
    });
  });
});
