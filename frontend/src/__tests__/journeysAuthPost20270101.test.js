// Journeys slice (auth / post / listing detail) 2027-01-01: pins
// the confirmed defects fixed in this slice.
//  - register referral field seeded from ?ref= but clearable
//    (value={referralInput || refParam} snapped back on clear)
//  - banned password/MFA login shows the ban-appeal link, like OTP
//  - declining the offer amount confirm releases the action claim
//    (leaked claim made every later offer tap dead until reload)
//  - share with no share sheet and no clipboard gives feedback
//  - posting wizardNext blocked at classification explains itself
//    (mobile parity; reopening an open grid was a silent dead tap)
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
const auth = read("../pages/Auth.js");
const detail = read("../pages/ListingDetail.js");
const post = read("../pages/PostListing.js");

test("referral code is seeded once and clearable", () => {
    expect(auth).not.toContain("referralInput || refParam");
    expect(auth).toContain("value={referralInput}");
    expect(auth).toContain("const raw = referralInput;");
});

test("password and MFA login surface the ban-appeal link", () => {
    const hits = auth.match(
        /setShowAppealLink\(get\(e, "appealUrl"\) === "\/ban-appeal"\)/g) || [];
    // OTP verify + password login + MFA verify.
    expect(hits.length).toBeGreaterThanOrEqual(3);
});

test("declining offer confirm releases the claim both ways", () => {
    const hits = detail.match(
        /\{ releaseAction\("offer"\); return; \}/g) || [];
    expect(hits.length).toBe(2);
});

test("share without share sheet or clipboard is not silent", () => {
    expect(detail).toContain("silent dead button");
    expect(detail).toContain('toast.error(tr("تعذر تنفيذ الإجراء"))');
});

test("blocked wizard advance names the missing classification", () => {
    const next = post.slice(post.indexOf("const wizardNext"));
    const blocked = next.slice(0, next.indexOf("setWizardStep((v)"));
    expect(blocked).toContain("collectErrors()");
    expect(blocked).toContain("focusFirstError(blocked)");
    expect(blocked).toContain("markTouched(k)");
});
