const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { transformSync } = require("@babel/core");

const apiPath = path.join(__dirname, "..", "src", "api.js");
const source = fs.readFileSync(apiPath, "utf8");
const transformed = transformSync(source, {
  filename: apiPath,
  presets: [require.resolve("babel-preset-expo")],
}).code;

const storage = { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };
const secureStore = { isAvailableAsync: async () => false, getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} };
const axiosClient = {
  interceptors: { request: { use: () => {} }, response: { use: () => {} } },
  get: async () => ({ data: {} }), post: async () => ({ data: {} }),
};
const axios = { create: () => axiosClient };

// Relative src modules (e.g. ./accountJourney, added by S10) are
// loaded for real through the same Babel transform, recursively,
// so a new pure import in api.js cannot silently break this guard
// with MODULE_NOT_FOUND (that is exactly how it rotted). Native /
// context modules stay mocked above by name.
const relativeCache = {};
function loadRelative(id) {
  if (relativeCache[id]) return relativeCache[id].exports;
  const file = path.join(__dirname, "..", "src", `${id.slice(2)}.js`);
  const code = transformSync(fs.readFileSync(file, "utf8"), {
    filename: file,
    presets: [require.resolve("babel-preset-expo")],
  }).code;
  const mod = { exports: {} };
  relativeCache[id] = mod;
  new Function("require", "module", "exports", code)(mockedRequire, mod, mod.exports);
  return mod.exports;
}

function mockedRequire(id) {
  if (id === "axios") return { __esModule: true, default: axios };
  if (id === "expo-constants") return { __esModule: true, default: {} };
  if (id === "@react-native-async-storage/async-storage") return { __esModule: true, default: storage };
  if (id === "expo-secure-store") return secureStore;
  if (id === "./I18nContext") return { tr: (key) => key };
  if (id.startsWith("./")) return loadRelative(id);
  return require(id);
}

const moduleUnderTest = { exports: {} };
new Function("require", "module", "exports", transformed)(mockedRequire, moduleUnderTest, moduleUnderTest.exports);
const { getApiErrorContract, formatApiError } = moduleUnderTest.exports;

const payment = getApiErrorContract({ response: { status: 402, data: { offer: "must-not-be-displayed" }, headers: {} } });
assert.equal(payment.kind, "payment_required");
assert.equal(payment.paymentRequired, true);
assert.equal(payment.retryable, false);
assert.equal(formatApiError({ response: { status: 402, data: { offer: "must-not-be-displayed" }, headers: {} } }), "هذه العملية غير متاحة — كل ميزات شاري مجانية ولا توجد مدفوعات داخل المنصة.");

const auth = getApiErrorContract({ response: { status: 401, data: {}, headers: { "www-authenticate": "Bearer realm=haraj" } } });
assert.equal(auth.kind, "authentication_required");
assert.equal(auth.requiresSignIn, true);

const throttled = getApiErrorContract({ response: { status: 429, data: {}, headers: { "retry-after": "30" } } });
assert.equal(throttled.kind, "rate_limited");
assert.equal(throttled.retryable, true);
assert.equal(throttled.retryAfterSeconds, 30);

const offline = getApiErrorContract(new Error("offline"));
assert.equal(offline.kind, "network_unavailable");
assert.equal(offline.retryable, true);

// Dictionaries were split out of I18nContext.js into src/i18n/<lang>.js;
// this guard kept reading only I18nContext.js and reported every key
// missing (audit 04). Assert each key in EACH dictionary: stronger
// than the old single-file presence check.
const i18nContext = fs.readFileSync(path.join(__dirname, "..", "src", "I18nContext.js"), "utf8");
const ERROR_KEYS = [
  "هذه العملية غير متاحة — كل ميزات شاري مجانية ولا توجد مدفوعات داخل المنصة.",
  "انتهت جلسة الدخول. سجل الدخول ثم أعد المحاولة.",
  "ليس لديك صلاحية لإتمام هذه العملية.",
  "تمت محاولات كثيرة. أعد المحاولة بعد قليل.",
  "الخدمة غير متاحة مؤقتًا. أعد المحاولة لاحقًا.",
  "تعذر الاتصال بالخدمة. تحقق من الإنترنت ثم أعد المحاولة.",
];
for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
  assert.ok(i18nContext.includes(`./i18n/${lang}`), `I18nContext does not load ${lang} dictionary`);
  const dict = fs.readFileSync(path.join(__dirname, "..", "src", "i18n", `${lang}.js`), "utf8");
  for (const key of ERROR_KEYS) {
    assert.ok(dict.includes(`"${key}"`), `missing ${lang} translation key: ${key}`);
  }
}

console.log("Mobile API error contract: all assertions passed.");
