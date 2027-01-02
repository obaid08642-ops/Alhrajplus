// Post-761 audit (2027-01-02): Tailwind 3.4 emits NO rule for
// var-opacity classes (bg-[var(--x)]/NN) or shadow-<token>/NN, so
// 561 call sites in 104 files rendered with no tint/border/ring
// and 8 shadow sites with no shadow. Explicit color-mix rules in
// index.css restore the written intent; the design guard fails if
// a new var-opacity class appears without a rule.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "__tests__") walk(p, out); }
    else if (/\.(js|jsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("var-opacity utilities actually render (post-761)", () => {
  const css = read("frontend/src/index.css");
  const files = walk(path.join(ROOT, "frontend/src"));

  test("every distinct var-opacity class has a color-mix rule", () => {
    const used = new Set();
    for (const f of files) {
      const s = fs.readFileSync(f, "utf8");
      for (const m of s.matchAll(
        /((?:[a-z-]+:)*)(?:bg|border|ring|text)-\[var\(--[a-z0-9-]+\)\]\/\d+/g)) {
        used.add(m[0]);
      }
    }
    expect(used.size).toBeGreaterThanOrEqual(98);
    const esc = (c) => "." + c.replace(/[:[\]()\/]/g, (ch) => "\\" + ch);
    const missing = [...used].filter((c) => !css.includes(esc(c)));
    expect(missing).toEqual([]);
  });

  test("no shadow-<token>/NN dead classes remain", () => {
    for (const f of files) {
      expect(fs.readFileSync(f, "utf8"))
        .not.toMatch(/shadow-(card|raised|sheet|dialog)\/\d+/);
    }
  });

  test("spot rules carry the written percentages", () => {
    expect(css).toContain(
      "background-color: color-mix(in srgb, var(--primary) 10%, transparent)");
    expect(css).toContain(
      "border-color: color-mix(in srgb, var(--danger) 40%, transparent)");
    expect(css).toContain(
      "--tw-ring-color: color-mix(in srgb, var(--focus-ring) 30%, transparent)");
  });
});
