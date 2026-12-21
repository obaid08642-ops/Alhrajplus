// Final sweep B trust-sweep helpers: possession badge only while
// fresh, declared licence never labelled verified.
import {
    VERIFICATION_STATUS_LABELS, labelOf, possessionFresh,
} from "../lib/trustSweep";

describe("trust sweep helpers", () => {
    test("possession badge dies at expiry", () => {
        const future = new Date(Date.now() + 3600e3).toISOString();
        const past = new Date(Date.now() - 3600e3).toISOString();
        expect(possessionFresh({
            possession: { badge_expires_at: future },
        })).toBe(true);
        expect(possessionFresh({
            possession: { badge_expires_at: past },
        })).toBe(false);
        expect(possessionFresh({})).toBe(false);
        expect(possessionFresh(null)).toBe(false);
    });

    test("declared is a distinct label from verified", () => {
        expect(labelOf(VERIFICATION_STATUS_LABELS, "declared"))
            .not.toBe(labelOf(VERIFICATION_STATUS_LABELS, "verified"));
        expect(labelOf(VERIFICATION_STATUS_LABELS, "bogus")).toBeNull();
    });

    test("malformed codes/expiry never invent a badge or label", () => {
        expect(labelOf(VERIFICATION_STATUS_LABELS, "toString")).toBeNull();
        expect(labelOf(VERIFICATION_STATUS_LABELS, "__proto__")).toBeNull();
        expect(labelOf(null, "verified")).toBeNull();
        expect(labelOf(VERIFICATION_STATUS_LABELS, 42)).toBeNull();
        expect(possessionFresh({
            possession: { badge_expires_at: true },
        }, 0)).toBe(false);
        expect(possessionFresh({
            possession: { badge_expires_at: Date.now() + 3600e3 },
        })).toBe(false);
        expect(possessionFresh({
            possession: {
                badge_expires_at: new Date(Date.now() + 3600e3).toISOString(),
            },
        }, "garbage")).toBe(false);
    });
});
