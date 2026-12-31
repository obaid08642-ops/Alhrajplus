// Regression contract for confirmed mobile crash defects (2026-12-31):
// undefined identifiers / phantom i18n key / phantom dependencies that
// only blew up at render or install time. Run from repo root:
//   node mobile/tests/test_mobile_fix_code_contract.cjs
const fs = require("fs"), path = require("path"), assert = require("assert");
const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };

// 1) ErrorBoundary: `s` must be defined (static styles), makeStyles_s gone.
{
  const src = read("mobile/src/ErrorBoundary.js");
  ok(!src.includes("makeStyles_s"), "ErrorBoundary: makeStyles_s must not return");
  const defAt = src.indexOf("const s = StyleSheet.create({");
  const classAt = src.indexOf("export default class ErrorBoundary");
  ok(defAt !== -1 && defAt < classAt, "ErrorBoundary: static `const s` defined before the class");
  ok(!/\bpalette\s*[.)]/.test(src), "ErrorBoundary: no palette dependency at render time");
  const defined = new Set([...src.slice(defAt, classAt).matchAll(/^\s{4}(\w+): \{/gm)].map((m) => m[1]));
  const used = new Set([...src.matchAll(/\bs\.(\w+)/g)].map((m) => m[1]));
  ok(used.size > 0, "ErrorBoundary: style usages found");
  for (const k of used) ok(defined.has(k), `ErrorBoundary: s.${k} used but not defined`);
}

// 2) PostScreen MarketPriceHint: confLabel derived from data.confidence
//    with i18n keys that exist in every dictionary.
{
  const src = read("mobile/src/screens/PostScreen.js");
  const fnAt = src.indexOf("function MarketPriceHint");
  const defAt = src.indexOf("const confLabel =", fnAt);
  const useAt = src.indexOf("{confLabel}", fnAt);
  ok(fnAt !== -1 && defAt > fnAt && useAt > defAt,
    "PostScreen: confLabel defined inside MarketPriceHint before use");
  const def = src.slice(defAt, useAt);
  ok(def.includes('data.confidence === "high"') && def.includes('data.confidence === "medium"'),
    "PostScreen: confLabel derived from data.confidence high/medium (else low)");
  for (const key of ["ثقة عالية", "ثقة متوسطة", "ثقة منخفضة"]) {
    ok(def.includes(`t("${key}")`), `PostScreen: confLabel uses existing key ${key}`);
    for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
      const dict = require(path.join(ROOT, "mobile/src/i18n", `${lang}.js`));
      ok(typeof dict[key] === "string" && dict[key].trim(),
        `i18n ${lang}: missing confidence key ${key}`);
    }
  }
}

// 3) MoreScreens MFA: Linking/Share imported from react-native.
{
  const src = read("mobile/src/screens/MoreScreens.js");
  const imp = src.match(/import \{([^}]*)\} from "react-native";/);
  ok(imp, "MoreScreens: react-native import found");
  for (const name of ["Linking", "Share"]) {
    ok(new RegExp(`\\b${name}\\b`).test(imp[1]),
      `MoreScreens: ${name} must be imported from react-native`);
    ok(new RegExp(`\\b${name}\\.`).test(src), `MoreScreens: ${name} usage present`);
  }
}

// 4) ParityScreens: no phantom disclaimer_text key anywhere in mobile/src;
//    the Arabic canonical disclaimer exists in all five dictionaries.
{
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk("mobile/src").filter((f) => f.endsWith(".js"))) {
    ok(!read(f).includes('"disclaimer_text"'), `${f}: phantom disclaimer_text key`);
  }
  const src = read("mobile/src/screens/ParityScreens.js");
  const m = src.match(/t\("(شاري وسيط فقط[^"]*)"\)/);
  ok(m, "ParityScreens: Arabic canonical disclaimer key used");
  for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
    const dict = require(path.join(ROOT, "mobile/src/i18n", `${lang}.js`));
    ok(typeof dict[m[1]] === "string" && dict[m[1]].trim(),
      `i18n ${lang}: missing disclaimer translation`);
  }
}

// 5) Auctions/Jobs: formatApiError imported from ../api (typeof guard on an
//    undeclared name silently fell back to raw detail text).
for (const f of ["mobile/src/screens/AuctionsScreen.js", "mobile/src/screens/JobsScreens.js"]) {
  const src = read(f);
  ok(/import api, \{[^}]*\bformatApiError\b[^}]*\} from "\.\.\/api";/.test(src),
    `${f}: formatApiError must be imported from ../api`);
  ok(/\bformatApiError\(/.test(src), `${f}: formatApiError usage present`);
}

// 6) Phantom dependencies: directly required packages must be declared,
//    with a specifier already resolved in yarn.lock (no lock churn).
{
  const pkg = JSON.parse(read("mobile/package.json"));
  const lock = read("mobile/yarn.lock");
  const declared = { ...pkg.dependencies, ...pkg.devDependencies };
  const direct = [
    ["@babel/parser", "mobile/scripts/check-hooks-order.js"],
    ["@expo/config-plugins", "mobile/plugins/withCallKeepBranding.js"],
    ["@expo/config-plugins", "mobile/plugins/withE2eAndroidArch.js"],
  ];
  for (const [name, user] of direct) {
    ok(read(user).includes(`require("${name}")`), `${user}: direct require of ${name}`);
    ok(pkg.devDependencies && pkg.devDependencies[name],
      `package.json: ${name} must be a declared devDependency`);
    const spec = declared[name];
    const lockEntry = new RegExp(
      `"${name.replace("/", "\\/")}@${spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^:]*:\\s*\\n\\s+version "([^"]+)"`);
    const m = lock.match(lockEntry);
    ok(m, `yarn.lock: no resolved entry for ${name}@${spec}`);
    console.log(`  ${name}@${spec} -> yarn.lock ${m[1]}`);
  }
}

console.log(`PASS mobile-fix-code contract: ${checks} checks`);
