#!/usr/bin/env node
// Hooks-order guard: flag any hook call (useX) that sits after a
// conditional early return, or inside a top-level if/loop, in any
// function under mobile/src. That exact defect crashed Categories
// (flow 02) and ListingDetail for real users: the loading render
// called fewer hooks than the loaded render and React threw
// "Rendered more hooks than during the previous render", replacing
// the app with the root ErrorBoundary (fixed in PR #174). This
// guard keeps the class from returning. Run after yarn install:
//   node mobile/scripts/check-hooks-order.js
// Exit 1 with file:line list on any violation, 0 when clean.
const fs = require("fs");
const path = require("path");
let parser;
try {
  parser = require("@babel/parser");
} catch (_) {
  console.error("check-hooks-order: @babel/parser not resolvable; run yarn install in mobile/ first");
  process.exit(2);
}
const root = path.join(__dirname, "..", "src");
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.js$/.test(e.name)) files.push(p);
  }
})(root);
const HOOK = /^use[A-Z]/;
function hookCalls(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.type === "CallExpression" && node.callee.type === "Identifier" && HOOK.test(node.callee.name)) out.push(node);
  for (const k in node) {
    if (k === "loc" || k === "start" || k === "end") continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => { if (c && typeof c === "object" && !/Function/.test(c.type || "")) hookCalls(c, out); });
    else if (v && typeof v === "object" && !/Function/.test(v.type || "")) hookCalls(v, out);
  }
  return out;
}
function hasReturn(node) {
  if (!node || typeof node !== "object") return false;
  if (node.type === "ReturnStatement") return true;
  for (const k in node) {
    if (k === "loc") continue;
    const v = node[k];
    if (Array.isArray(v)) { if (v.some((c) => c && typeof c === "object" && !/Function/.test(c.type || "") && hasReturn(c))) return true; }
    else if (v && typeof v === "object" && !/Function/.test(v.type || "") && hasReturn(v)) return true;
  }
  return false;
}
let issues = 0;
for (const f of files) {
  let ast;
  try {
    ast = parser.parse(fs.readFileSync(f, "utf8"), { sourceType: "module", plugins: ["jsx"] });
  } catch (e) {
    issues++;
    console.log(`${path.relative(root, f)}: PARSE FAIL ${e.message.split("\n")[0]}`);
    continue;
  }
  const fns = [];
  (function collect(n) {
    if (!n || typeof n !== "object") return;
    if (/Function(Declaration|Expression)$|ArrowFunctionExpression/.test(n.type || "")) fns.push(n);
    for (const k in n) {
      if (k === "loc") continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach(collect);
      else if (v && typeof v === "object") collect(v);
    }
  })(ast.program);
  for (const fn of fns) {
    if (!fn.body || fn.body.type !== "BlockStatement") continue;
    let conditionalReturnSeen = false;
    for (const st of fn.body.body) {
      const hooks = hookCalls(st);
      if (hooks.length && conditionalReturnSeen) {
        issues++;
        console.log(`${path.relative(root, f)}:${st.loc.start.line} ${fn.id ? fn.id.name : "(anon)"} hook(s) ${hooks.map((h) => h.callee.name).join(",")} AFTER conditional return`);
      }
      if ((st.type === "IfStatement" || /For|While/.test(st.type)) && hooks.length) {
        issues++;
        console.log(`${path.relative(root, f)}:${st.loc.start.line} ${fn.id ? fn.id.name : "(anon)"} CONDITIONAL hook(s) ${hooks.map((h) => h.callee.name).join(",")}`);
      }
      if ((st.type === "IfStatement" && hasReturn(st)) || st.type === "SwitchStatement") conditionalReturnSeen = true;
    }
  }
}
console.log(`check-hooks-order: parsed ${files.length} files, ${issues} violation(s)`);
process.exit(issues ? 1 : 0);
