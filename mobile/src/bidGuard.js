// P4 bid safety guard (pure, shared contract with web
// lib/bidGuard.js): every bid is confirmed with a summary, and a bid
// at or above ten times the current price gets a second, explicit
// confirmation — the classic extra-zero typo (1,000 -> 10,000).
// Reference is the current/top price; before any bid it is the
// starting price, falling back to the minimum required bid.

export const TENFOLD_FACTOR = 10;

const positive = (v) => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

export function bidReference({ current, starting, minRequired } = {}) {
    return positive(current) || positive(starting) || positive(minRequired);
}

export function isTenfoldBid(amount, reference) {
    const a = positive(amount);
    const r = positive(reference);
    return a > 0 && r > 0 && a >= r * TENFOLD_FACTOR;
}

export function bidSummary({ amount, current, starting, minRequired } = {}) {
    const a = positive(amount);
    const reference = bidReference({ current, starting, minRequired });
    return {
        amount: a,
        reference,
        increase: reference > 0 && a > reference ? a - reference : 0,
        ratio: reference > 0 && a > 0 ? a / reference : 0,
        tenfold: isTenfoldBid(a, reference),
    };
}

// Mobile-only: promise wrapper over showFeedback's Alert-shaped
// buttons (same pattern as OffersScreen counter warnings), so bid
// and offer-accept confirmations await an explicit tap.
export function confirmWith(showFeedback, t, title, message, confirmLabel) {
    return new Promise((resolve) => {
        try {
            showFeedback(title, message, [
                { text: t("إلغاء"), style: "cancel", onPress: () => resolve(false) },
                { text: confirmLabel, onPress: () => resolve(true) },
            ], { cancelable: true, onDismiss: () => resolve(false) });
        } catch (_) { resolve(false); }
    });
}
