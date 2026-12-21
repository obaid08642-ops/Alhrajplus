import { declarationError, labelOf, DEFECT_LABELS } from "./trust";

test("healthy declarations stay publishable", () => {
    expect(declarationError(
        { status: "none_declared", items: [] }, true)).toBeNull();
    expect(declarationError(
        { status: "has_defects", items: [{ code: "engine_issue" }] },
        true)).toBeNull();
    expect(declarationError(
        { status: "has_defects",
          items: [{ code: "other", note: "خدش بسيط" }] }, // i18n-data: test fixture
        true)).toBeNull();
    expect(declarationError(null, false)).toBeNull();
});

test("missing or unknown status fails closed when required", () => {
    expect(declarationError(null, true)).not.toBeNull();
    expect(declarationError({ status: "garbage", items: [] }, true))
        .not.toBeNull();
    expect(declarationError({ status: "garbage", items: [] }, false))
        .not.toBeNull();
    expect(declarationError("has_defects", true)).not.toBeNull();
});

test("malformed items never crash and never pass", () => {
    expect(declarationError(
        { status: "none_declared", items: [{ code: "other" }] }, true))
        .not.toBeNull();
    expect(declarationError(
        { status: "has_defects", items: [null] }, true)).not.toBeNull();
    expect(declarationError(
        { status: "has_defects", items: [{ code: "toString" }] }, true))
        .not.toBeNull();
    expect(declarationError(
        { status: "has_defects", items: "engine_issue" }, true))
        .not.toBeNull();
    expect(declarationError(
        { status: "has_defects", items: [{ code: "other", note: {} }] },
        true)).not.toBeNull();
});

test("labelOf resolves own codes only", () => {
    expect(labelOf(DEFECT_LABELS, "engine_issue"))
        .toBe(DEFECT_LABELS.engine_issue);
    expect(labelOf(DEFECT_LABELS, "toString")).toBeNull();
    expect(labelOf(DEFECT_LABELS, "constructor")).toBeNull();
    expect(labelOf(DEFECT_LABELS, "__proto__")).toBeNull();
    expect(labelOf(DEFECT_LABELS, "unknown_code")).toBeNull();
    expect(labelOf(null, "engine_issue")).toBeNull();
});
