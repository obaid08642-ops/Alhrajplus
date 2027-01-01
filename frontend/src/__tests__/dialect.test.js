import { dialectize } from "../i18n/dialect";

// Owner 2026-12-31: Arabic wording follows the selected country —
// Egypt Egyptian, Saudi/Gulf Gulf, each Gulf market its own words.
describe("Arabic dialect by country", () => {
  const sentence =
    "ابحث عن سيارة الآن، هل تريد جوال؟ لا توجد نتائج. اختر المدينة وأدخل الرمز. وظيفة براتب جيد ومكيف وثلاجة وغرفة ومصعد وأثاث وملابس اليوم كثير";

  test("Egypt reads Egyptian", () => {
    const out = dialectize(sentence, "EG");
    expect(out).toContain("دوّر على عربية دلوقتي");
    expect(out).toContain("عايز موبايل؟");
    expect(out).toContain("مفيش نتائج");
    expect(out).toContain("اختار المدينة واكتب الكود");
    expect(out).toContain("بمرتب كويس وتكييف وتلاجة وأوضة وأسانسير وعفش وهدوم النهاردة كتير");
    expect(out).not.toContain("جوال");
  });

  test("Saudi reads Saudi Gulf", () => {
    const out = dialectize(sentence, "SA");
    expect(out).toContain("سيارة الحين");
    expect(out).toContain("تبغى جوال؟");
    expect(out).toContain("ما فيه نتائج");
    expect(out).not.toContain("موبايل");
    expect(out).not.toContain("دلوقتي");
  });

  test("each Gulf market keeps its own words", () => {
    expect(dialectize("هل تريد كثير", "AE")).toContain("تبغي");
    expect(dialectize("هل تريد كثير", "AE")).toContain("وايد");
    expect(dialectize("هل تريد كثير", "KW")).toContain("تبي");
    expect(dialectize("هل تريد كثير", "QA")).toContain("تبي");
    expect(dialectize("هل تريد كثير", "BH")).toContain("تبي");
    expect(dialectize("هل تريد كثير الآن", "OM")).toContain("تريد");
    expect(dialectize("هل تريد كثير الآن", "OM")).toContain("واجد");
    expect(dialectize("هل تريد كثير الآن", "OM")).toContain("تو");
  });

  test("Egyptian source converts back to Gulf", () => {
    const out = dialectize("عايز موبايل دلوقتي، كده كويس؟ مفيش نتائج، هدوم وعفش وترابيزة", "SA");
    expect(out).toContain("أبغى جوال الحين");
    expect(out).toContain("كذا جيد؟");
    expect(out).toContain("ما فيه نتائج");
    expect(out).toContain("ملابس وأثاث وطاولة");
  });

  test("words before Arabic punctuation convert", () => {
    // ،؟؛ live inside U+0600-06FF; the old boundary class treated
    // them as letters and nothing before them ever converted.
    expect(dialectize("متاح الآن، جوال؟ سيارة؛", "EG")).toBe("متاح دلوقتي، موبايل؟ عربية؛");
    expect(dialectize("متاح الآن، جوال؟ سيارة؛", "SA")).toBe("متاح الحين، جوال؟ سيارة؛");
  });

  test("brand, language name and substrings survive", () => {
    expect(dialectize("اللغة العربية ورسوم التأكيد وشاري", "EG")).toBe("اللغة العربية ورسوم التأكيد وشاري");
    expect(dialectize("اللغة العربية ورسوم التأكيد وشاري", "SA")).toBe("اللغة العربية ورسوم التأكيد وشاري");
  });

  test("phrase containing the brand name still fires (EG keywords)", () => {
    // Protecting the brand before the phrase pass made this rule
    // unmatchable; phrases run first, protection guards words only.
    expect(dialectize("شاري, بيع, شراء, السعودية, الخليج, إعلانات", "EG"))
      .toBe("شاري, بيع, شراء, مصر, إعلانات");
  });

  test("possessive phone words follow each market (web/mobile parity)", () => {
    // Mobile lacked جواله/هاتفك/موبايلك rules and AE/KW/QA/BH/OM
    // overrides never matched possessives, so AE read جوالك and
    // KW read جوالك instead of موبايلك/هاتفك.
    const src = "رقم جوالك وهاتفك وموبايلك وموبايله";
    expect(dialectize(src, "EG")).toBe("رقم موبايلك وموبايلك وموبايلك وموبايله");
    expect(dialectize(src, "SA")).toBe("رقم جوالك وهاتفك وجوالك وجواله");
    expect(dialectize(src, "AE")).toBe("رقم موبايلك وهاتفك وموبايلك وموبايله");
    for (const cc of ["KW", "QA", "BH", "OM"]) {
      expect(dialectize(src, cc)).toBe("رقم هاتفك وهاتفك وهاتفك وهاتفه");
    }
  });

  test("unknown country stays neutral, other input untouched", () => {
    expect(dialectize(sentence, "FR")).toBe(sentence);
    expect(dialectize(sentence, "")).toBe(sentence);
    expect(dialectize(null, "EG")).toBe(null);
    expect(dialectize(42, "EG")).toBe(42);
  });
});
