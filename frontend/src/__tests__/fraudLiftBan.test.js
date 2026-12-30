// S08 review gap 3: FraudPanel fraud-appeal approval carries
// lift_ban:true ONLY when the admin explicitly ticks the
// lift-ban box; otherwise the field is omitted entirely so the
// backend default (ban stays) applies. Source contract, same
// style as the other panel contract tests.
import fs from "fs";
import path from "path";

const src = fs.readFileSync(
  path.join(__dirname, "..", "components", "admin", "FraudPanel.js"),
  "utf8",
);

describe("FraudPanel lift_ban opt-in", () => {
  test("explicit per-appeal checkbox exists, fraud appeals only", () => {
    expect(src).toContain('type="checkbox"');
    expect(src).toContain("fraud-lift-ban-");
    expect(src).toContain("liftBan[a.id] === true");
    // Chat-block appeals share this list; lift_ban is meaningless
    // there, so the box renders only for kind === "fraud".
    expect(src).toContain('a.kind === "fraud"');
    expect(src).toContain("kind:safeText(a.kind,32)");
  });
  test("lift_ban:true sent only on approve + ticked box", () => {
    expect(src).toContain(
      'decision === "approve" && liftBan[id] === true');
    expect(src).toContain("{ lift_ban: true }");
  });
  test("never sends lift_ban:false (field omitted by default)", () => {
    expect(src).not.toContain("lift_ban: false");
    expect(src).not.toContain("lift_ban: liftBan");
  });
});
