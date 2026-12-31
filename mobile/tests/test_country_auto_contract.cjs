const fs = require("fs");
const path = require("path");
const assert = require("assert");
const root = path.join(__dirname, "..", "..");
const ctx = fs.readFileSync(path.join(root, "mobile/src/CountryContext.js"), "utf8");
const api = fs.readFileSync(path.join(root, "mobile/src/api.js"), "utf8");

// Manual flag separate from auto marker; manual wins, auto re-detects.
assert.match(ctx, /hp_country_manual/);
assert.match(ctx, /hp_country_auto/);
assert.match(ctx, /if \(manual && supportedCodes\.includes\(normalizedStored\)\)/);
// Unsupported source falls through: pick() gates every source.
assert.match(ctx, /const pick = \(v\) => \{ const c = normalizeCountryCode\(v\); return supportedCodes\.includes\(c\) \? c : ""; \}/);
assert.match(ctx, /const gps = pick\(await detectCountryByGPS\(\)\)/);
// Exactly 7 isolation regardless of API list.
assert.match(ctx, /\.filter\(\(code\) => FALLBACK_COUNTRY_CODES\.includes\(code\)\)/);
assert.match(ctx, /\["SA", "AE", "KW", "QA", "BH", "OM", "EG"\]/);
// setCountry marks manual and clears auto.
assert.match(ctx, /setItem\(MANUAL_KEY, "1"\)/);
assert.match(ctx, /removeItem\(AUTO_KEY\)/);
// Interceptor never sends unsupported country filter.
assert.match(api, /\/\^\(SA\|AE\|KW\|QA\|BH\|OM\|EG\)\$\/i/);
console.log("country auto contract PASS");
