// In-app confirm/prompt dialogs replacing window.confirm/window.prompt
// (audit 2026-12-22): native dialogs block the thread, ignore app
// theme/RTL/i18n, and are untestable. Imperative promise API so call
// sites stay one-line: `if (!(await confirmDialog(msg))) return;`
// Labels default to Arabic canonical copy; callers may pass translated
// confirmLabel/cancelLabel. Fails closed (false/null) without a DOM.

let openDialog = null;

// Caller/server text is never trusted at face value: bound it and strip
// control / bidi-override characters before it reaches the DOM, and a
// throwing toString degrades to empty instead of rejecting the dialog.
function cleanText(value, max) {
    let text;
    try {
        text = value == null ? "" : String(value);
    } catch (_) {
        return "";
    }
    return text
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
        .slice(0, max);
}

function cleanLabel(value) {
    return cleanText(value, 80).replace(/\s+/g, " ").trim();
}

// Only labels may come from caller opts: isPrompt/message/defaultValue
// in opts must never override the dialog the caller actually asked for,
// and a throwing getter degrades to the canonical labels.
function pickLabels(opts) {
    try {
        if (!opts || typeof opts !== "object") return {};
        return { confirmLabel: opts.confirmLabel, cancelLabel: opts.cancelLabel };
    } catch (_) {
        return {};
    }
}

function buildDialog(args) {
    return new Promise((resolve) => {
        try {
            buildDialogInner(args, resolve);
        } catch (_) {
            // Any DOM failure fails closed, never an unhandled rejection.
            resolve(args?.isPrompt ? null : false);
        }
    });
}

function buildDialogInner({ message, defaultValue, isPrompt, confirmLabel, cancelLabel }, resolve) {
    {
        const safeMessage = cleanText(message, 1000);
        const safeDefault = cleanText(defaultValue, 1000);
        const safeConfirmLabel = cleanLabel(confirmLabel);
        const safeCancelLabel = cleanLabel(cancelLabel);
        if (typeof document === "undefined" || !document.body) {
            resolve(isPrompt ? null : false);
            return;
        }
        // One dialog at a time: a second request cancels the first
        // (fail closed) instead of stacking overlays.
        if (openDialog) openDialog.cancel();

        let previouslyFocused = null;
        try { previouslyFocused = document.activeElement; } catch (_) {}
        const overlay = document.createElement("div");
        overlay.setAttribute("data-testid", "app-dialog-overlay");
        overlay.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.55)";
        const box = document.createElement("div");
        box.setAttribute("role", "alertdialog");
        box.setAttribute("aria-modal", "true");
        box.setAttribute("aria-label", safeMessage);
        box.style.cssText = "background:var(--surface,#fff);color:var(--text,#111);border:1px solid var(--border,#ddd);border-radius:16px;padding:20px;max-width:420px;width:100%;box-shadow:0 20px 50px rgba(0,0,0,.3)";
        const text = document.createElement("p");
        text.textContent = safeMessage;
        text.style.cssText = "margin:0 0 16px;font-size:15px;line-height:1.6;white-space:pre-wrap;word-break:break-word";
        box.appendChild(text);

        let input = null;
        if (isPrompt) {
            input = document.createElement("input");
            input.type = "text";
            input.value = safeDefault;
            input.maxLength = 1000;
            input.setAttribute("data-testid", "app-dialog-input");
            input.setAttribute("aria-label", safeMessage);
            input.style.cssText = "width:100%;box-sizing:border-box;margin:0 0 16px;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#ccc);background:var(--surface-elevated,#f6f6f6);color:var(--text,#111);font-size:15px";
            box.appendChild(input);
        }

        const row = document.createElement("div");
        row.style.cssText = "display:flex;gap:10px;justify-content:flex-end";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = safeCancelLabel || "إلغاء"; // i18n-data: canonical copy, caller may override translated
        cancelBtn.setAttribute("data-testid", "app-dialog-cancel");
        cancelBtn.style.cssText = "padding:10px 18px;border-radius:10px;border:1px solid var(--border,#ccc);background:transparent;color:var(--text,#111);font-weight:700;cursor:pointer;min-height:44px";
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.textContent = safeConfirmLabel || "تأكيد"; // i18n-data: canonical copy, caller may override translated
        confirmBtn.setAttribute("data-testid", "app-dialog-confirm");
        confirmBtn.style.cssText = "padding:10px 18px;border-radius:10px;border:0;background:var(--primary,#0a7);color:var(--primary-fg,#fff);font-weight:700;cursor:pointer;min-height:44px";
        row.append(cancelBtn, confirmBtn);
        box.appendChild(row);
        overlay.appendChild(box);

        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            if (openDialog?.finish === finish) openDialog = null;
            try { document.removeEventListener("keydown", onKey, true); } catch (_) {}
            try { overlay.remove(); } catch (_) {}
            if (previouslyFocused?.focus) { try { previouslyFocused.focus(); } catch (_) {} }
            resolve(value);
        };
        const confirmValue = () => (isPrompt ? input.value : true);
        const cancelValue = () => (isPrompt ? null : false);
        // Cancelling a superseded dialog uses ITS OWN cancel value
        // (prompt -> null, confirm -> false), not the new dialog's type.
        openDialog = { finish, cancel: () => finish(cancelValue()) };
        confirmBtn.addEventListener("click", () => finish(confirmValue()));
        cancelBtn.addEventListener("click", () => finish(cancelValue()));
        overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) finish(cancelValue()); });
        const onKey = (e) => {
            const key = (() => { try { return e?.key; } catch (_) { return ""; } })();
            if (key === "Escape") { e.preventDefault(); finish(cancelValue()); }
            else if (key === "Enter" && isPrompt && document.activeElement === input) {
                e.preventDefault(); finish(confirmValue());
            } else if (key === "Tab") {
                // Keep focus inside the modal.
                const focusables = [input, cancelBtn, confirmBtn].filter(Boolean);
                const idx = focusables.indexOf(document.activeElement);
                e.preventDefault();
                const next = e.shiftKey
                    ? focusables[(idx <= 0 ? focusables.length : idx) - 1]
                    : focusables[(idx + 1) % focusables.length];
                try { next?.focus(); } catch (_) {}
            }
        };
        document.addEventListener("keydown", onKey, true);
        document.body.appendChild(overlay);
        try { (input || cancelBtn).focus(); } catch (_) {}
        if (input) { try { input.select(); } catch (_) {} }
    }
}

export function confirmDialog(message, opts = {}) {
    return buildDialog({ message, isPrompt: false, ...pickLabels(opts) });
}

export function promptDialog(message, defaultValue = "", opts = {}) {
    return buildDialog({ message, defaultValue, isPrompt: true, ...pickLabels(opts) });
}
