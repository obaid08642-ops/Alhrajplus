// Global feedback store (mobile): the single imperative entry point
// that replaced every native Alert.alert call site.
//
// showFeedback(title, message, buttons, options) keeps the exact
// Alert.alert argument shape so confirmations keep their buttons,
// onPress handlers, cancel/destructive styles and onDismiss, while
// the presentation is ours:
//   - 0/1 button with no onPress and short text  -> Toast (auto-dismiss)
//   - >=2 buttons (confirmations, choices)       -> Dialog, queued FIFO
//   - 1 button WITH onPress (navigation/action)  -> Dialog (never lost
//     to a toast timeout)
//   - long text                                  -> Dialog (readable,
//     dismissed explicitly)
// Backdrop / Android-back on a dialog runs options.onDismiss when
// present, otherwise the cancel button's onPress (mirroring how a
// dismissed native alert releases double-tap guards); pressing a
// button never also fires onDismiss. options.cancelable === false
// blocks backdrop/back dismissal entirely.
//
// Pure module (no react-native imports) so node contract tests can
// import it directly. The rendering host is FeedbackHost in
// components/ui/feedback.js, mounted once in App.js; feedback raised
// before the host mounts stays queued in state and renders on mount.

let seq = 0;
let state = { toasts: [], dialogs: [] };
const listeners = new Set();

function emit() {
    for (const fn of [...listeners]) {
        try { fn(state); } catch (_) { /* a bad listener never breaks feedback */ }
    }
}

function textOf(v, max = 2000) {
    if (typeof v === "string") return v.slice(0, max);
    if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
    return "";
}

function normButtons(buttons) {
    if (!Array.isArray(buttons)) return [];
    const out = [];
    for (const b of buttons.slice(0, 8)) {
        if (!b || typeof b !== "object" || Array.isArray(b)) continue;
        out.push({
            text: textOf(b.text, 120) || "OK",
            style: ["cancel", "destructive", "default"].includes(b.style)
                ? b.style : "default",
            onPress: typeof b.onPress === "function" ? b.onPress : null,
        });
    }
    return out;
}

const DANGER_RE = /خطأ|فشل|تعذر|تعذّر|مرفوض|error|failed|failure/i; // i18n-data: tone-classification patterns, not UI copy
const SUCCESS_RE = /تم |تمّ|نجاح|أُرسل|أرسل|success|saved|done/i; // i18n-data: tone-classification patterns, not UI copy

export function classifyFeedback(title, message, buttons, options) {
    const titleText = textOf(title, 300);
    const messageText = textOf(message, 2000);
    const btns = normButtons(buttons);
    const opts = options && typeof options === "object" && !Array.isArray(options)
        ? options : {};
    const combined = [titleText, messageText].filter(Boolean).join(": ");
    const tone = DANGER_RE.test(titleText) || DANGER_RE.test(messageText.slice(0, 80))
        ? "danger"
        : SUCCESS_RE.test(titleText) || SUCCESS_RE.test(messageText.slice(0, 80))
            ? "success" : "info";
    const needsDialog = btns.length >= 2
        || (btns.length === 1 && !!btns[0].onPress)
        || combined.length > 120;
    if (needsDialog) {
        return {
            kind: "dialog",
            title: titleText,
            message: messageText,
            buttons: btns.length ? btns : [{ text: "OK", style: "default", onPress: null }],
            cancelable: opts.cancelable !== false,
            onDismiss: typeof opts.onDismiss === "function" ? opts.onDismiss : null,
            tone,
        };
    }
    return {
        kind: "toast",
        message: combined,
        tone,
        duration: tone === "danger" ? 6500 : combined.length > 80 ? 6000 : 4200,
    };
}

export function showFeedback(title, message, buttons, options) {
    const entry = classifyFeedback(title, message, buttons, options);
    if (!entry.message && entry.kind === "toast") return null;
    seq += 1;
    const id = `feedback-${seq}`;
    if (entry.kind === "toast") {
        // Cap the stack: newest three, older toasts drop silently.
        state = { ...state, toasts: [...state.toasts.slice(-2), { ...entry, id }] };
    } else {
        state = { ...state, dialogs: [...state.dialogs, { ...entry, id }] };
    }
    emit();
    return id;
}

export function subscribeFeedback(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    try { fn(state); } catch (_) { /* see emit */ }
    return () => { listeners.delete(fn); };
}

export function getFeedbackState() {
    return state;
}

export function dismissToast(id) {
    if (!state.toasts.some((t) => t.id === id)) return;
    state = { ...state, toasts: state.toasts.filter((t) => t.id !== id) };
    emit();
}

function runHandler(fn) {
    if (typeof fn !== "function") return;
    try {
        const r = fn();
        if (r && typeof r.catch === "function") r.catch(() => {});
    } catch (_) { /* button handlers own their errors; host stays alive */ }
}

/** Press button `index` of the front dialog: close first, then run
 *  onPress, so a handler that raises another dialog queues behind
 *  nothing and renders immediately. */
export function pressDialogButton(index) {
    const [front, ...rest] = state.dialogs;
    if (!front) return false;
    const button = front.buttons[index];
    if (!button) return false;
    state = { ...state, dialogs: rest };
    emit();
    runHandler(button.onPress);
    return true;
}

/** Backdrop / Android-back dismissal of the front dialog. */
export function dismissDialog() {
    const [front, ...rest] = state.dialogs;
    if (!front || front.cancelable === false) return false;
    state = { ...state, dialogs: rest };
    emit();
    if (front.onDismiss) runHandler(front.onDismiss);
    else {
        const cancel = front.buttons.find((b) => b.style === "cancel");
        if (cancel) runHandler(cancel.onPress);
    }
    return true;
}

export function __resetFeedbackForTests() {
    state = { toasts: [], dialogs: [] };
    emit();
}
