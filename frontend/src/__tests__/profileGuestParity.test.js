import translations from "../auto_translations.json";

// Guest-profile parity (web = mobile ProfileScreen guest view): the
// Arabic source strings ProfilePage renders via tr() for a guest must
// have a translation in every supported locale, or non-Arabic guests
// fall back to Arabic. Values are copied from the mobile dictionaries.
describe("profile guest i18n parity", () => {
  test("guest welcome strings translated in every locale", () => {
    const keys = [
      "مرحباً بك في شاري", // i18n-data: translation key under test
      "تصفح بحرية، وسجّل دخولك فقط عند النشر أو التواصل أو التعليق أو إظهار رقم.", // i18n-data: translation key under test
      "تسجيل الدخول", // i18n-data: translation key under test
      "حساب جديد", // i18n-data: translation key under test
    ];
    ["en", "ur", "hi", "bn", "fr"].forEach((locale) => {
      keys.forEach((key) => {
        expect(translations[key]?.[locale]).toBeTruthy();
      });
    });
  });
});
