// i18n-sync guard (2026-12-29): every Arabic tr()/t() source string in
// mobile App.js + src must exist in all five locale dictionaries, so
// non-Arabic users never silently fall back to Arabic.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const LANGS = ["en", "ur", "hi", "bn", "fr"];
const dicts = {};
for (const lang of LANGS) dicts[lang] = require(path.join(ROOT, "src", "i18n", `${lang}.js`));

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = [path.join(ROOT, "App.js"), ...walk(path.join(ROOT, "src"))];
const re = /\b(?:tr|t)\(\s*(["'`])((?:\\.|(?!\1).)*?)\1\s*[,)]/gs;
const keys = new Map();
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(re)) {
    const raw = m[2];
    if (raw.includes("${")) continue;
    const key = raw.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
    if (/[\u0600-\u06ff]/.test(key) && !keys.has(key)) keys.set(key, path.relative(ROOT, file));
  }
}

let failed = 0;
if (keys.size <= 1000) {
  console.error(`FAIL corpus too small: ${keys.size} keys`);
  failed++;
}
const missing = [];
for (const [key, file] of keys) {
  for (const lang of LANGS) {
    if (!dicts[lang][key] || !String(dicts[lang][key]).trim()) {
      missing.push(`${key} (${file}) missing ${lang}`);
    }
  }
}
if (missing.length) {
  console.error(`FAIL ${missing.length} missing entries:\n` + missing.slice(0, 40).join("\n"));
  failed++;
}
if (failed) process.exit(1);
console.log(`PASS i18n sync: ${keys.size} Arabic tr()/t() keys present in all 5 mobile dictionaries`);
