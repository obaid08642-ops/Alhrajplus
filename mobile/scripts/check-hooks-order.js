#!/usr/bin/env node
// Hooks-order guard: flag any hook call (useX) that sits after a
// conditional early return, or inside a top-level if/loop, in any
// function under mobile/src. That exact defect crashed Categories
// (flow 02) and ListingDetail for real users: the loading render
// called fewer hooks than the loaded render and React threw
// "Rendered more hooks than during the previous render", replacing
// the app with the root ErrorBoundary (fixed in PR #174). This
// guard keeps the class from returning. S27: also flag hook calls
// inside a nested non-component callback (e.g. TABS.map((tab) => {
// useThemeMode() }) in FloatingTabBar) — hook count then depends on
// array length. Components (Capitalised) and custom hooks (useX)
// may call hooks; any other nested function may not. Also flag
// hookOf(useX)/tryCall(() => useX()) indirection and the TDZ class
// `const s = makeStyles_s(palette)` before `const palette = ...`
// (32 crash-on-render sites found in S27).
// Run after yarn install:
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
  (function collect(n, parentFn, assignedName) {
    if (!n || typeof n !== "object") return;
    const isFn = /Function(Declaration|Expression)$|ArrowFunctionExpression/.test(n.type || "");
    if (isFn) {
      n.__parentFn = parentFn || null;
      n.__assignedName = assignedName || null;
      fns.push(n);
    }
    for (const k in n) {
      if (k === "loc" || k === "__parentFn" || k === "__assignedName") continue;
      const v = n[k];
      const childName = (n.type === "VariableDeclarator" && k === "init" && n.id.type === "Identifier")
        ? n.id.name
        : (n.type === "AssignmentExpression" && k === "right" && n.left.type === "Identifier")
          ? n.left.name : null;
      if (Array.isArray(v)) v.forEach((c) => collect(c, isFn ? n : parentFn, null));
      else if (v && typeof v === "object") collect(v, isFn ? n : parentFn, childName);
    }
  })(ast.program, null, null);
  for (const fn of fns) {
    if (!fn.__parentFn || !fn.body) continue;
    const name = (fn.id && fn.id.name) || fn.__assignedName || "";
    if (/^[A-Z]/.test(name) || HOOK.test(name)) continue;
    const hooks = fn.body.type === "BlockStatement"
      ? fn.body.body.flatMap((st) => hookCalls(st))
      : hookCalls(fn.body);
    if (hooks.length) {
      issues++;
      console.log(`${path.relative(root, f)}:${fn.loc.start.line} hook(s) ${hooks.map((h) => h.callee.name).join(",")} inside nested callback${name ? ` ${name}` : ""}`);
    }
  }
  // Indirection patterns anywhere in the file.
  const text = fs.readFileSync(f, "utf8");
  text.split("\n").forEach((ln, i) => {
    if (/\bhookOf\(use[A-Z]/.test(ln) || /tryCall\(\(\)\s*=>\s*use[A-Z]/.test(ln)) {
      issues++;
      console.log(`${path.relative(root, f)}:${i + 1} hook indirection (hookOf/tryCall) — call the hook directly`);
    }
  });
  for (const fn of fns) {
    if (!fn.body || fn.body.type !== "BlockStatement") continue;
    // TDZ: makeStyles*(palette) before palette is declared.
    let paletteAt = -1, stylesAt = -1;
    fn.body.body.forEach((st, idx) => {
      if (st.type !== "VariableDeclaration") return;
      for (const d of st.declarations) {
        const names = [];
        (function ids(n) {
          if (!n || typeof n !== "object") return;
          if (n.type === "Identifier") names.push(n.name);
          for (const k in n) { const v = n[k]; if (Array.isArray(v)) v.forEach(ids); else if (v && typeof v === "object") ids(v); }
        })(d.id);
        if (names.includes("palette") && paletteAt < 0) paletteAt = idx;
        if (d.init && d.init.type === "CallExpression" && /makeStyles/.test(d.init.callee.name || "")
            && d.init.arguments.some((a) => a.type === "Identifier" && a.name === "palette")) stylesAt = idx;
      }
    });
    if (stylesAt >= 0 && paletteAt > stylesAt) {
      issues++;
      console.log(`${path.relative(root, f)}:${fn.body.body[stylesAt].loc.start.line} ${fn.id ? fn.id.name : "(anon)"} TDZ makeStyles(palette) before palette declaration`);
    }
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
