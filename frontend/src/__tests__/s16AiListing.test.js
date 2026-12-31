// S16 web AI contract wiring: compressed EXIF-stripped copy to the
// provider (never the original), privacy disclosure, manual fallback
// on no-provider/quota, one video frame one call, price days object.
import fs from "fs";
import path from "path";

const post = fs.readFileSync(
    path.join(__dirname, "..", "pages", "PostListing.js"), "utf8");

test("sellWithAI sends compressed copy with quality + idempotency", () => {
    expect(post).toContain("reader.readAsDataURL(compressed)");
    expect(post).not.toContain("reader.readAsDataURL(file)");
    expect(post).toContain("image_quality: quality");
    expect(post).toContain('idempotency_key: makeClientId("ai")');
    expect(post).toContain('data-testid="ai-privacy-disclosure"');
    expect(post).toContain("data.configured !== true");
});

test("video AI uses one frame and one provider call", () => {
    // Both image and video go through the single privacy-ack helper;
    // the endpoint literal lives only inside it (initial send + the
    // explicit-ack resend), never as a second direct call site.
    const video = post.slice(post.indexOf("const sellWithAIVideo"));
    const calls = video.slice(0, video.indexOf("Phase 3 (3F)"))
        .match(/postAutofillWithPrivacyAck\(/g) || [];
    expect(calls.length).toBe(1);
    const literals = post.match(/\/ai\/listing-autofill/g) || [];
    expect(literals.length).toBe(2);
    expect(post).toContain("privacy_ack: true");
});

test("valuation expected days reads the object contract", () => {
    expect(post).toContain("daysRaw.median_days");
    expect(post).toContain("custom_fields: cleanCfForm(form.custom_fields, true)");
});
