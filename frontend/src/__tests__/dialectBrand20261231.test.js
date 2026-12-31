// Design/words/dialect audit (2026-12-31): per-country dialect layer,
// old-brand purge from translations, dead wallet/payment/
// flight/boost wording removal, and identity chat-bg parity.
import fs from "fs";
import path from "path";
import canon from "../auto_translations.json";
import { dialectize } from "../i18n/dialect";

describe("dialect per country", () => {
  test("want-verb differs by Gulf country", () => {
    expect(dialectize("هل تريد تبيع؟", "SA")).toBe("تبغى تبيع؟");
    expect(dialectize("هل تريد تبيع؟", "AE")).toBe("تبغي تبيع؟");
    for (const cc of ["KW", "QA", "BH"]) {
      expect(dialectize("هل تريد تبيع؟", cc)).toBe("تبي تبيع؟");
    }
    expect(dialectize("هل تريد تبيع؟", "OM")).toBe("تريد تبيع؟");
  });
  test("Egypt terms, and استراحة is not renamed to شاليه", () => {
    expect(dialectize("رقم الهاتف", "EG")).toBe("رقم الموبايل");
    expect(dialectize("صيانة وكالة", "EG")).toBe("صيانة توكيل");
    expect(dialectize("محل للتقبيل", "EG")).toBe("محل للتنازل");
    expect(dialectize("الراتب الشهري", "EG")).toBe("المرتب الشهري");
    expect(dialectize("استراحة للإيجار", "EG")).toBe("استراحة للإيجار");
    expect(dialectize("المرتب الشهري", "SA")).toBe("الراتب الشهري");
  });
  test("unknown country stays neutral, brand survives", () => {
    expect(dialectize("عايز جوال", "XX")).toBe("عايز جوال");
    expect(dialectize("شاري", "EG")).toBe("شاري");
  });
});

describe("old brand / dead payment wording", () => {
  test("no old brand in any translation value", () => {
    for (const [key, entry] of Object.entries(canon)) {
      for (const [lang, value] of Object.entries(entry)) {
        expect(`${key}:${lang}:${value}`).not.toMatch(new RegExp(["हरा"+"ज", "হারাগ"+" প্লাস", "Hara"+"j Plus"].join("|")));
      }
    }
  });
  test("wallet/payment/flight/boost/stake keys are gone", () => {
    for (const key of [
      "محفظتي", "رصيد محفظتك", "قريباً عبر بوابة الدفع", "ال"+"ح"+"راج",
      "عزّز إعلاناً", "ابدأ الدوران", "تأكيد استرداد الرهان",
      "تاريخ الذهاب", "ذهاب وعودة", "5 ر.س / أسبوع",
    ]) {
      expect(canon).not.toHaveProperty(key);
    }
  });
  test("استرداد means recover (data), not refund", () => {
    expect(canon["استرداد"].en).toBe("Recover");
  });
  test("public chat-bg matches identity src version", () => {
    const pub = fs.readFileSync(path.join(__dirname, "../../public/chat-bg.svg"), "utf8");
    const src = fs.readFileSync(path.join(__dirname, "../styles/chat-bg.svg"), "utf8");
    expect(pub).toBe(src);
    expect(pub).not.toMatch(/#c8a97a|#f9f6f1/i);
  });
});
