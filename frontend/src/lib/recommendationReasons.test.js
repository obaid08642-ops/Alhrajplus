import {
    firstReasonLabel, recommendationReasonLabel,
} from "./recommendationReasons";

const tr = (key) => key;

describe("recommendation reason labels", () => {
    test("known codes localize, unknown codes render nothing", () => {
        expect(recommendationReasonLabel("followed_seller", tr))
            .toBe("لأنك تتابع هذا البائع");
        expect(recommendationReasonLabel("same_model", tr))
            .toBe("نفس الموديل");
        expect(recommendationReasonLabel("paid_boost", tr)).toBe("");
        expect(recommendationReasonLabel(null, tr)).toBe("");
        expect(recommendationReasonLabel("trending", null)).toBe("");
    });
    test("first known reason wins, malformed payloads are safe", () => {
        expect(firstReasonLabel(
            { recommended_reasons: ["nope", "your_city"] }, tr))
            .toBe("في مدينتك");
        expect(firstReasonLabel(
            { similar_reasons: ["nearby"] }, tr, "similar_reasons"))
            .toBe("قريب منك");
        expect(firstReasonLabel(null, tr)).toBe("");
        expect(firstReasonLabel({ recommended_reasons: "x" }, tr)).toBe("");
    });
});
