// Arabic dialect by country (owner 2026-12-31): Egypt Egyptian,
// Saudi/Gulf Gulf, each Gulf market its own words; country switch
// must reach the dialect layer inside the session, not next restart.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// Load the ESM dialect module by stripping export keywords.
function loadDialect(file) {
  const src = read(file).replace(/^export /gm, "");
  const fn = new Function(`${src}; return { dialectize };`);
  return fn();
}
const mobile = loadDialect("mobile/src/dialect.js");
const web = loadDialect("frontend/src/i18n/dialect.js");

const sentence =
  "ابحث عن سيارة الآن، هل تريد جوال؟ لا توجد نتائج. اختر المدينة وأدخل الرمز. وظيفة براتب جيد ومكيف وثلاجة وغرفة ومصعد وأثاث وملابس اليوم كثير";

for (const [name, d] of [["mobile", mobile], ["web", web]]) {
  const eg = d.dialectize(sentence, "EG");
  assert(eg.includes("دوّر على عربية دلوقتي"), `${name} EG search/car/now`);
  assert(eg.includes("عايز موبايل؟"), `${name} EG want/phone`);
  assert(eg.includes("مفيش نتائج"), `${name} EG no results`);
  assert(eg.includes("بمرتب كويس وتكييف وتلاجة وأوضة وأسانسير وعفش وهدوم النهاردة كتير"), `${name} EG nouns`);
  const sa = d.dialectize(sentence, "SA");
  assert(sa.includes("سيارة الحين") && sa.includes("تبغى جوال؟") && sa.includes("ما فيه نتائج"), `${name} SA gulf`);
  assert(!sa.includes("موبايل") && !sa.includes("دلوقتي"), `${name} SA no Egyptian`);
  assert(d.dialectize("هل تريد كثير", "AE").includes("تبغي"), `${name} AE`);
  assert(d.dialectize("هل تريد كثير", "KW").includes("تبي"), `${name} KW`);
  assert(d.dialectize("هل تريد كثير", "QA").includes("تبي"), `${name} QA`);
  assert(d.dialectize("هل تريد كثير", "BH").includes("تبي"), `${name} BH`);
  assert(d.dialectize("هل تريد كثير الآن", "OM").includes("تريد"), `${name} OM`);
  assert(d.dialectize("متاح الآن، جوال؟ سيارة؛", "EG") === "متاح دلوقتي، موبايل؟ عربية؛", `${name} arabic punctuation boundary`);
  assert(d.dialectize("اللغة العربية ورسوم التأكيد وشاري", "EG") === "اللغة العربية ورسوم التأكيد وشاري", `${name} protected`);
  assert(d.dialectize(sentence, "FR") === sentence, `${name} unknown neutral`);
  // Web and mobile dictionaries must not drift apart.
  for (const cc of ["SA", "AE", "KW", "QA", "BH", "OM", "EG"]) {
    assert(mobile.dialectize(sentence, cc) === web.dialectize(sentence, cc), `parity ${cc}`);
  }
}

// Wiring: country resolution/switch notifies dialect; I18n repaints.
const countryCtx = read("mobile/src/CountryContext.js");
assert(countryCtx.includes("setDialectCountry(country)"), "mobile country drives dialect");
const i18nCtx = read("mobile/src/I18nContext.js");
assert(i18nCtx.includes("_dialectListeners"), "mobile dialect listeners");
assert(i18nCtx.includes("[lang, dialectCountry]"), "mobile t depends on dialect country");
const webCountry = read("frontend/src/contexts/CountryContext.js");
assert(webCountry.includes("hp:country-changed"), "web country broadcast");
const webI18n = read("frontend/src/contexts/I18nContext.js");
assert(webI18n.includes("hp:country-changed"), "web i18n listens");
assert(webI18n.includes("[lang, dialectCountry]"), "web t depends on dialect country");

// Possessive phone words: mobile dictionary parity + per-market
// overrides (AE موبايلك, KW/QA/BH/OM هاتفك, SA جوالك, EG موبايلك).
for (const [name, d] of [["mobile", mobile], ["web", web]]) {
  const src = "رقم جوالك وهاتفك وموبايلك وموبايله";
  assert(d.dialectize(src, "EG") === "رقم موبايلك وموبايلك وموبايلك وموبايله", `${name} EG possessive`);
  assert(d.dialectize(src, "SA") === "رقم جوالك وهاتفك وجوالك وجواله", `${name} SA possessive`);
  assert(d.dialectize(src, "AE") === "رقم موبايلك وهاتفك وموبايلك وموبايله", `${name} AE possessive`);
  for (const cc of ["KW", "QA", "BH", "OM"]) {
    assert(d.dialectize(src, cc) === "رقم هاتفك وهاتفك وهاتفك وهاتفه", `${name} ${cc} possessive`);
  }
}

console.log("dialect country contract PASS");
